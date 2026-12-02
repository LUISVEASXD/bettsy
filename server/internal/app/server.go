package app

import (
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

// Config configures the HTTP handler for the Bettsy invitation server.
type Config struct {
	StaticDir   string
	ContentFile string
	DataFile    string
	Logger      *log.Logger
}

const cspHeader = "default-src 'self'; " +
	"img-src 'self' data:; " +
	"style-src 'self' 'unsafe-inline'; " +
	"script-src 'self'; " +
	"font-src 'self' data:; " +
	"frame-src 'self' https://www.google.com https://maps.google.com; " +
	"frame-ancestors 'self'; " +
	"connect-src 'self'; " +
	"base-uri 'self'; " +
	"form-action 'self' https://wa.me https://api.whatsapp.com"

// NewHandler creates the configured HTTP handler serving the API and static files.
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
	annotations, err := NewAnnotationStore(cfg.DataFile)
	if err != nil {
		return nil, err
	}
	strokesFile := ""
	if cfg.DataFile != "" {
		strokesFile = filepath.Join(filepath.Dir(cfg.DataFile), "strokes.json")
	}
	strokes, err := NewStrokeStore(strokesFile)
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

	registerAnnotationRoutes(mux, annotations)
	registerStrokeRoutes(mux, strokes)

	mux.HandleFunc("/v1", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/v1/", http.StatusMovedPermanently)
	})
	mux.HandleFunc("/v2", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/v2/", http.StatusMovedPermanently)
	})
	mux.HandleFunc("/v3", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/v3/", http.StatusMovedPermanently)
	})
	mux.HandleFunc("/review", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/review/", http.StatusMovedPermanently)
	})

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		cleanPath := path.Clean("/" + r.URL.Path)
		if strings.HasPrefix(cleanPath, "/assets/") || strings.HasPrefix(cleanPath, "/img/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else if cleanPath == "/" || strings.HasSuffix(r.URL.Path, "/") || strings.HasSuffix(cleanPath, ".html") {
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
			if _, idxErr := os.Stat(filepath.Join(target, "index.html")); idxErr != nil {
				http.NotFound(w, r)
				return
			}
		}

		fileServer.ServeHTTP(w, r)
	})

	var h http.Handler = mux
	h = gzipMiddleware(h)
	h = securityHeadersMiddleware(h)
	h = loggingMiddleware(logger, h)
	return h, nil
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
		h.Set("X-Frame-Options", "SAMEORIGIN")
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
		if !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			next.ServeHTTP(w, r)
			return
		}
		gw := &gzipResponseWriter{ResponseWriter: w}
		defer func() { _ = gw.Close() }()
		next.ServeHTTP(gw, r)
	})
}
