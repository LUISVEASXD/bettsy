package app

import (
	"compress/gzip"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

// Config configures the HTTP handler for the Bettsy invitation server.
type Config struct {
	StaticDir      string
	ContentFile    string
	WhatsAppNumber string
	PRLabel        string
	PRName         string
	PRPhone        string
	UploadDir      string
	UploadPIN      string
	SessionSecret  string
	Logger         *log.Logger
}

const cspHeader = "default-src 'self'; " +
	"img-src 'self' data: blob:; " +
	"media-src 'self' blob:; " +
	"style-src 'self' 'unsafe-inline'; " +
	"script-src 'self'; " +
	"font-src 'self' data:; " +
	"frame-src https://www.google.com https://maps.google.com; " +
	"object-src 'none'; " +
	"frame-ancestors 'none'; " +
	"connect-src 'self'; " +
	"base-uri 'none'; " +
	"form-action 'self'"

const prBlockMarker = "<!--BETTSY_PR_BLOCK-->"

type ipRateLimiter struct {
	mu      sync.Mutex
	window  time.Time
	counts  map[string]int
	maxReqs int
}

func newIPRateLimiter(maxPerMin int) *ipRateLimiter {
	return &ipRateLimiter{
		window:  time.Now().Truncate(time.Minute),
		counts:  make(map[string]int),
		maxReqs: maxPerMin,
	}
}

func (rl *ipRateLimiter) allow(ip string) bool {
	rl.mu.Lock()
	defer rl.mu.Unlock()
	nowWin := time.Now().Truncate(time.Minute)
	if !nowWin.Equal(rl.window) {
		rl.window = nowWin
		rl.counts = make(map[string]int)
	}
	if rl.counts[ip] >= rl.maxReqs {
		return false
	}
	rl.counts[ip]++
	return true
}

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if host == "127.0.0.1" || host == "::1" {
		if xrip := strings.TrimSpace(r.Header.Get("X-Real-IP")); xrip != "" {
			return xrip
		}
	}
	return host
}

func sanitizePhoneDigits(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	digits := b.String()
	if len(digits) < 8 || len(digits) > 15 {
		return ""
	}
	return digits
}

func sanitizeRsvpText(raw string) (string, bool) {
	if !utf8.ValidString(raw) {
		return "", false
	}
	var b strings.Builder
	for _, r := range raw {
		if r == utf8.RuneError || unicode.IsControl(r) {
			continue
		}
		b.WriteRune(r)
	}
	cleaned := strings.Join(strings.Fields(b.String()), " ")
	runes := []rune(cleaned)
	if len(runes) < 10 || len(runes) > 500 {
		return "", false
	}
	if !strings.HasPrefix(cleaned, "¡Hola Bettsy!") {
		return "", false
	}
	return cleaned, true
}

// NewHandler creates the configured HTTP handler serving the API, private RSVP redirect, and static files.
func NewHandler(cfg Config) (http.Handler, error) {
	if cfg.StaticDir == "" {
		return nil, fmt.Errorf("StaticDir is required")
	}
	if cfg.ContentFile == "" {
		return nil, fmt.Errorf("ContentFile is required")
	}
	eventBytes, err := loadSanitizedEvent(cfg.ContentFile)
	if err != nil {
		return nil, err
	}
	waDigits := sanitizePhoneDigits(cfg.WhatsAppNumber)
	rsvpLimiter := newIPRateLimiter(20)
	prBlockHTML := renderPRBlockHTML(cfg.PRLabel, cfg.PRName, cfg.PRPhone)

	photos, err := newPhotoStore(cfg.UploadDir, cfg.UploadPIN, cfg.SessionSecret)
	if err != nil {
		return nil, err
	}
	words, err := newWordStore(cfg.UploadDir)
	if err != nil {
		return nil, err
	}

	logger := cfg.Logger
	if logger == nil {
		logger = log.New(io.Discard, "", 0)
	}

	absStatic, err := filepath.Abs(cfg.StaticDir)
	if err != nil {
		return nil, fmt.Errorf("resolve static dir: %w", err)
	}
	fileServer := http.FileServer(http.Dir(absStatic))

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})

	mux.HandleFunc("GET /api/event", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		_, _ = w.Write(eventBytes)
	})

	mux.HandleFunc("GET /api/photos", func(w http.ResponseWriter, r *http.Request) {
		photos.handleGetPhotos(w, r)
	})
	mux.HandleFunc("POST /api/photos", func(w http.ResponseWriter, r *http.Request) {
		photos.handleUploadPhotos(w, r)
	})
	mux.HandleFunc("PATCH /api/photos/{id}", func(w http.ResponseWriter, r *http.Request) {
		photos.handleEditPhoto(w, r)
	})
	mux.HandleFunc("DELETE /api/photos/{id}", func(w http.ResponseWriter, r *http.Request) {
		photos.handleDeletePhoto(w, r)
	})
	mux.HandleFunc("POST /api/photos/lock", func(w http.ResponseWriter, r *http.Request) {
		photos.handleLockPin(w, r)
	})
	mux.HandleFunc("GET /uploads/", func(w http.ResponseWriter, r *http.Request) {
		photos.handleServeUpload(w, r)
	})

	mux.HandleFunc("GET /api/words", func(w http.ResponseWriter, r *http.Request) {
		words.handleGetWords(w, r)
	})
	mux.HandleFunc("POST /api/words", func(w http.ResponseWriter, r *http.Request) {
		words.handleAddWord(w, r)
	})

	mux.HandleFunc("GET /rsvp", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Robots-Tag", "noindex, nofollow")

		if !rsvpLimiter.allow(clientIP(r)) {
			http.Error(w, "Demasiados intentos. Espera un minuto.", http.StatusTooManyRequests)
			return
		}
		if waDigits == "" {
			http.Error(w, "Confirmación por WhatsApp no configurada en este entorno.", http.StatusServiceUnavailable)
			return
		}
		cleanText, ok := sanitizeRsvpText(r.URL.Query().Get("text"))
		if !ok {
			http.Error(w, "Mensaje de confirmación inválido.", http.StatusBadRequest)
			return
		}
		target := "https://api.whatsapp.com/send/?phone=" + waDigits + "&text=" + url.QueryEscape(cleanText)
		http.Redirect(w, r, target, http.StatusFound)
	})

	mux.HandleFunc("/v2", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/v2/", http.StatusMovedPermanently)
	})
	redirectToV2 := func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/v2/", http.StatusFound)
	}
	for _, legacyPath := range []string{"/v1", "/v1/", "/v3", "/v3/", "/review", "/review/"} {
		mux.HandleFunc(legacyPath, redirectToV2)
	}

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			http.Redirect(w, r, "/v2/", http.StatusFound)
			return
		}
		cleanPath := path.Clean("/" + r.URL.Path)
		if strings.HasPrefix(cleanPath, "/assets/") ||
			strings.HasPrefix(cleanPath, "/img/") ||
			strings.HasPrefix(cleanPath, "/media/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else if strings.HasSuffix(r.URL.Path, "/") || strings.HasSuffix(cleanPath, ".html") {
			w.Header().Set("Cache-Control", "no-cache")
		}

		// Verify target exists to prevent directory listing on unknown paths
		target := filepath.Join(absStatic, filepath.FromSlash(strings.TrimPrefix(cleanPath, "/")))
		info, statErr := os.Stat(target)
		if statErr != nil {
			http.NotFound(w, r)
			return
		}
		if info.IsDir() {
			indexFile := filepath.Join(target, "index.html")
			if _, idxErr := os.Stat(indexFile); idxErr != nil {
				http.NotFound(w, r)
				return
			}
			if prBlockHTML != "" && (cleanPath == "/v2" || strings.HasSuffix(cleanPath, "/v2")) {
				serveInjectedHTML(w, r, indexFile, prBlockHTML)
				return
			}
		} else if prBlockHTML != "" && cleanPath == "/v2/index.html" {
			serveInjectedHTML(w, r, target, prBlockHTML)
			return
		}

		fileServer.ServeHTTP(w, r)
	})

	var h http.Handler = mux
	h = gzipMiddleware(h)
	h = securityHeadersMiddleware(h)
	h = loggingMiddleware(logger, h)
	return h, nil
}

func renderPRBlockHTML(label, name, phone string) string {
	cleanName := strings.TrimSpace(name)
	cleanPhone := strings.TrimSpace(phone)
	if cleanName == "" && cleanPhone == "" {
		return ""
	}
	cleanLabel := strings.TrimSpace(label)
	if cleanLabel == "" {
		cleanLabel = "Reservas e información"
	}
	digits := sanitizePhoneDigits(cleanPhone)
	var b strings.Builder
	b.WriteString(`<div class="bx-pr-compact" data-pr-card>`)
	b.WriteString(`<span class="bx-pr-compact-label">` + html.EscapeString(cleanLabel) + `</span>`)
	b.WriteString(`<span class="bx-pr-compact-row">`)
	if cleanName != "" {
		b.WriteString(`<span>PR: ` + html.EscapeString(cleanName) + `</span>`)
	}
	if cleanName != "" && cleanPhone != "" {
		b.WriteString(`<span class="bx-pr-sep" aria-hidden="true">·</span>`)
	}
	if cleanPhone != "" {
		if digits != "" {
			b.WriteString(`<a class="bx-pr-compact-phone" href="tel:` + html.EscapeString(digits) + `">` + html.EscapeString(cleanPhone) + `</a>`)
		} else {
			b.WriteString(`<span class="bx-pr-compact-phone">` + html.EscapeString(cleanPhone) + `</span>`)
		}
	}
	b.WriteString(`</span></div>`)
	return b.String()
}

func serveInjectedHTML(w http.ResponseWriter, r *http.Request, filePath, prBlockHTML string) {
	raw, err := os.ReadFile(filePath)
	if err != nil {
		http.Error(w, "Not found", http.StatusNotFound)
		return
	}
	rendered := strings.Replace(string(raw), prBlockMarker, prBlockHTML, 1)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}
	_, _ = io.WriteString(w, rendered)
}

func loadSanitizedEvent(contentFile string) ([]byte, error) {
	raw, err := os.ReadFile(contentFile)
	if err != nil {
		return nil, fmt.Errorf("read content file %s: %w", contentFile, err)
	}
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, fmt.Errorf("parse content file %s: %w", contentFile, err)
	}
	if rsvp, ok := payload["rsvp"].(map[string]any); ok {
		delete(rsvp, "whatsapp")
		delete(rsvp, "placeholder")
	}
	sanitized, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal sanitized event: %w", err)
	}
	return sanitized, nil
}

func securityHeadersMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		h.Set("Permissions-Policy", "camera=(), geolocation=(), microphone=()")
		h.Set("X-Robots-Tag", "noindex, nofollow, noarchive")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Content-Security-Policy", cspHeader)
		next.ServeHTTP(w, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.status = code
	sr.ResponseWriter.WriteHeader(code)
}

func loggingMiddleware(logger *log.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		logger.Printf("%s %s %d %s", r.Method, r.URL.Path, rec.status, time.Since(start).Round(time.Microsecond))
	})
}

type gzipResponseWriter struct {
	http.ResponseWriter
	gz          *gzip.Writer
	wroteHeader bool
	shouldGzip  bool
}

func isCompressible(contentType string) bool {
	ct := strings.ToLower(strings.Split(contentType, ";")[0])
	ct = strings.TrimSpace(ct)
	if strings.HasPrefix(ct, "text/") {
		return true
	}
	switch ct {
	case "application/javascript", "application/json", "image/svg+xml":
		return true
	default:
		return false
	}
}

func (gw *gzipResponseWriter) decide(sniff []byte) {
	if gw.wroteHeader {
		return
	}
	ct := gw.Header().Get("Content-Type")
	if ct == "" && len(sniff) > 0 {
		ct = http.DetectContentType(sniff)
		gw.Header().Set("Content-Type", ct)
	}
	if isCompressible(ct) && gw.Header().Get("Content-Encoding") == "" {
		gw.shouldGzip = true
		gw.Header().Del("Content-Length")
		gw.Header().Set("Content-Encoding", "gzip")
		gw.Header().Add("Vary", "Accept-Encoding")
		gw.gz = gzip.NewWriter(gw.ResponseWriter)
	}
}

func (gw *gzipResponseWriter) WriteHeader(code int) {
	if gw.wroteHeader {
		return
	}
	if code == http.StatusNoContent || code == http.StatusNotModified {
		gw.wroteHeader = true
		gw.ResponseWriter.WriteHeader(code)
		return
	}
	gw.decide(nil)
	gw.wroteHeader = true
	gw.ResponseWriter.WriteHeader(code)
}

func (gw *gzipResponseWriter) Write(p []byte) (int, error) {
	if !gw.wroteHeader {
		gw.decide(p)
		gw.wroteHeader = true
		gw.ResponseWriter.WriteHeader(http.StatusOK)
	}
	if gw.shouldGzip && gw.gz != nil {
		return gw.gz.Write(p)
	}
	return gw.ResponseWriter.Write(p)
}

func (gw *gzipResponseWriter) Close() error {
	if gw.gz != nil {
		return gw.gz.Close()
	}
	return nil
}

func gzipMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Range") != "" ||
			strings.HasPrefix(r.URL.Path, "/uploads/") ||
			strings.HasPrefix(r.URL.Path, "/media/") ||
			!strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			next.ServeHTTP(w, r)
			return
		}
		gw := &gzipResponseWriter{ResponseWriter: w}
		defer func() { _ = gw.Close() }()
		next.ServeHTTP(gw, r)
	})
}
