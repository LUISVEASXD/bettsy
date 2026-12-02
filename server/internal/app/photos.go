package app

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	pinCookieName       = "bettsy_album_pin"
	pinCookieMaxAgeSecs = 30 * 24 * 60 * 60 // 30 days persistent across browser restarts
	maxUploadBodyBytes  = 25 << 20          // 25 MiB per request
	maxSingleFileBytes  = 12 << 20          // 12 MiB per file
	maxFilesPerRequest  = 8
	maxStoredPhotos     = 500
	maxImagePixels      = 36_000_000 // ~6000x6000 anti-decompression-bomb guard
	maxNameRunes        = 40
	maxMessageRunes     = 280
)

var safePhotoFilenameRe = regexp.MustCompile(`^[a-zA-Z0-9_-]+\.jpg$`)

// GuestPhoto represents a validated photo uploaded by an invited guest.
type GuestPhoto struct {
	ID         string `json:"id"`
	FirstName  string `json:"firstName"`
	LastName   string `json:"lastName"`
	Message    string `json:"message,omitempty"`
	Filename   string `json:"-"`
	URL        string `json:"url"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	UploadedAt string `json:"uploadedAt"`
}

type photoStore struct {
	mu           sync.RWMutex
	dir          string
	photosDir    string
	indexPath    string
	pin          string
	pinHash      string
	sessionKey   []byte
	photos       []GuestPhoto
	pinFailLimit *slidingRateLimiter
	uploadLimit  *ipRateLimiter
}

type slidingRateLimiter struct {
	mu       sync.Mutex
	window   time.Duration
	maxHits  int
	attempts map[string][]time.Time
}

func newSlidingRateLimiter(window time.Duration, maxHits int) *slidingRateLimiter {
	return &slidingRateLimiter{
		window:   window,
		maxHits:  maxHits,
		attempts: make(map[string][]time.Time),
	}
}

func (s *slidingRateLimiter) blocked(ip string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	cutoff := time.Now().Add(-s.window)
	list := s.pruneLocked(ip, cutoff)
	return len(list) >= s.maxHits
}

func (s *slidingRateLimiter) recordFailure(ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	list := s.pruneLocked(ip, now.Add(-s.window))
	s.attempts[ip] = append(list, now)
}

func (s *slidingRateLimiter) clear(ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.attempts, ip)
}

func (s *slidingRateLimiter) pruneLocked(ip string, cutoff time.Time) []time.Time {
	orig := s.attempts[ip]
	if len(orig) == 0 {
		return nil
	}
	kept := orig[:0]
	for _, ts := range orig {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	if len(kept) == 0 {
		delete(s.attempts, ip)
		return nil
	}
	s.attempts[ip] = kept
	return kept
}

func newPhotoStore(uploadDir, uploadPIN, sessionSecret string) (*photoStore, error) {
	if strings.TrimSpace(uploadDir) == "" {
		return nil, nil
	}
	absDir, err := filepath.Abs(uploadDir)
	if err != nil {
		return nil, fmt.Errorf("resolve upload dir: %w", err)
	}
	photosDir := filepath.Join(absDir, "photos")
	if err := os.MkdirAll(photosDir, 0o750); err != nil {
		return nil, fmt.Errorf("create upload photos dir: %w", err)
	}

	cleanPIN := strings.TrimSpace(uploadPIN)
	pinSum := sha256.Sum256([]byte("pin:" + cleanPIN))
	pinHash := hex.EncodeToString(pinSum[:8])

	secretMaterial := strings.TrimSpace(sessionSecret)
	if secretMaterial == "" {
		secretMaterial = "bettsy-album-session-v1:" + cleanPIN
	}
	keySum := sha256.Sum256([]byte(secretMaterial))

	ps := &photoStore{
		dir:          absDir,
		photosDir:    photosDir,
		indexPath:    filepath.Join(absDir, "photos.json"),
		pin:          cleanPIN,
		pinHash:      pinHash,
		sessionKey:   keySum[:],
		pinFailLimit: newSlidingRateLimiter(10*time.Minute, 6),
		uploadLimit:  newIPRateLimiter(20),
	}
	if err := ps.loadIndex(); err != nil {
		return nil, err
	}
	return ps, nil
}

func (ps *photoStore) uploadEnabled() bool {
	return ps != nil && ps.pin != ""
}

func (ps *photoStore) loadIndex() error {
	raw, err := os.ReadFile(ps.indexPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			ps.photos = []GuestPhoto{}
			return nil
		}
		return fmt.Errorf("read photo index: %w", err)
	}
	var list []GuestPhoto
	if err := json.Unmarshal(raw, &list); err != nil {
		return fmt.Errorf("parse photo index: %w", err)
	}
	filtered := make([]GuestPhoto, 0, len(list))
	for _, p := range list {
		fname := filepath.Base(p.URL)
		if !safePhotoFilenameRe.MatchString(fname) {
			continue
		}
		if _, statErr := os.Stat(filepath.Join(ps.photosDir, fname)); statErr != nil {
			continue
		}
		p.Filename = fname
		p.URL = "/uploads/" + fname
		filtered = append(filtered, p)
	}
	ps.photos = filtered
	return nil
}

func (ps *photoStore) saveIndexLocked() error {
	payload, err := json.MarshalIndent(ps.photos, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal photo index: %w", err)
	}
	tmpPath := ps.indexPath + ".tmp"
	if err := os.WriteFile(tmpPath, payload, 0o640); err != nil {
		return fmt.Errorf("write temp photo index: %w", err)
	}
	if err := os.Rename(tmpPath, ps.indexPath); err != nil {
		return fmt.Errorf("commit photo index: %w", err)
	}
	return nil
}

func (ps *photoStore) listPhotos() []GuestPhoto {
	if ps == nil {
		return []GuestPhoto{}
	}
	ps.mu.RLock()
	defer ps.mu.RUnlock()
	out := make([]GuestPhoto, len(ps.photos))
	copy(out, ps.photos)
	return out
}

func (ps *photoStore) signPinToken(expUnix int64) string {
	msg := fmt.Sprintf("v1:%s:%d", ps.pinHash, expUnix)
	mac := hmac.New(sha256.New, ps.sessionKey)
	_, _ = mac.Write([]byte(msg))
	sig := hex.EncodeToString(mac.Sum(nil))
	return fmt.Sprintf("%d.%s", expUnix, sig)
}

func (ps *photoStore) hasValidPinCookie(r *http.Request) bool {
	if !ps.uploadEnabled() {
		return false
	}
	c, err := r.Cookie(pinCookieName)
	if err != nil || c.Value == "" {
		return false
	}
	parts := strings.Split(c.Value, ".")
	if len(parts) != 2 {
		return false
	}
	expUnix, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil || time.Now().Unix() > expUnix {
		return false
	}
	expected := ps.signPinToken(expUnix)
	return subtle.ConstantTimeCompare([]byte(c.Value), []byte(expected)) == 1
}

func isHTTPSRequest(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	return strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https")
}

func (ps *photoStore) setPinCookie(w http.ResponseWriter, r *http.Request) {
	exp := time.Now().Add(time.Duration(pinCookieMaxAgeSecs) * time.Second).Unix()
	http.SetCookie(w, &http.Cookie{
		Name:     pinCookieName,
		Value:    ps.signPinToken(exp),
		Path:     "/",
		MaxAge:   pinCookieMaxAgeSecs,
		HttpOnly: true,
		Secure:   isHTTPSRequest(r),
		SameSite: http.SameSiteLaxMode,
	})
}

func clearPinCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     pinCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   isHTTPSRequest(r),
		SameSite: http.SameSiteLaxMode,
	})
}

func sanitizeGuestName(raw string) (string, bool) {
	if !utf8.ValidString(raw) {
		return "", false
	}
	var b strings.Builder
	for _, r := range raw {
		if r == utf8.RuneError || unicode.IsControl(r) {
			continue
		}
		if unicode.IsLetter(r) || r == ' ' || r == '-' || r == '\'' || r == '’' {
			b.WriteRune(r)
		}
	}
	cleaned := strings.Join(strings.Fields(b.String()), " ")
	runes := []rune(cleaned)
	if len(runes) < 2 || len(runes) > maxNameRunes {
		return "", false
	}
	return cleaned, true
}

func sanitizeGuestMessage(raw string) string {
	if !utf8.ValidString(raw) {
		return ""
	}
	var b strings.Builder
	for _, r := range raw {
		if r == utf8.RuneError {
			continue
		}
		if r == '\n' || r == '\r' {
			b.WriteRune(' ')
			continue
		}
		if unicode.IsControl(r) {
			continue
		}
		b.WriteRune(r)
	}
	cleaned := strings.Join(strings.Fields(b.String()), " ")
	runes := []rune(cleaned)
	if len(runes) > maxMessageRunes {
		cleaned = strings.TrimSpace(string(runes[:maxMessageRunes]))
	}
	return cleaned
}

func slugifyASCII(s string) string {
	replacer := strings.NewReplacer(
		"á", "a", "é", "e", "í", "i", "ó", "o", "ú", "u", "ü", "u", "ñ", "n",
		"Á", "a", "É", "e", "Í", "i", "Ó", "o", "Ú", "u", "Ü", "u", "Ñ", "n",
	)
	lower := strings.ToLower(replacer.Replace(s))
	var b strings.Builder
	lastDash := false
	for _, r := range lower {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			lastDash = false
		} else if !lastDash && b.Len() > 0 {
			b.WriteByte('-')
			lastDash = true
		}
		if b.Len() >= 20 {
			break
		}
	}
	res := strings.Trim(b.String(), "-")
	if res == "" {
		return "invitado"
	}
	return res
}

func randomHex(numBytes int) string {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(buf)
}

func decodeAndSanitizeJPEG(raw []byte) ([]byte, int, int, error) {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return nil, 0, 0, fmt.Errorf("formato de imagen no compatible (usa JPG o PNG)")
	}
	if cfg.Width < 16 || cfg.Height < 16 || cfg.Width*cfg.Height > maxImagePixels {
		return nil, 0, 0, fmt.Errorf("dimensiones de imagen fuera de rango permitido")
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, 0, 0, fmt.Errorf("archivo de imagen dañado o inválido")
	}
	var encoded bytes.Buffer
	if err := jpeg.Encode(&encoded, img, &jpeg.Options{Quality: 86}); err != nil {
		return nil, 0, 0, fmt.Errorf("error procesando la fotografía")
	}
	b := img.Bounds()
	return encoded.Bytes(), b.Dx(), b.Dy(), nil
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func (ps *photoStore) handleGetPhotos(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"uploadEnabled": ps.uploadEnabled(),
		"unlocked":      ps.hasValidPinCookie(r),
		"photos":        ps.listPhotos(),
	})
}

func (ps *photoStore) handleLockPin(w http.ResponseWriter, r *http.Request) {
	clearPinCookie(w, r)
	writeJSON(w, http.StatusOK, map[string]any{"unlocked": false})
}

func (ps *photoStore) handleUploadPhotos(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")

	if !ps.uploadEnabled() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error": "La subida de fotos no está habilitada en este entorno.",
		})
		return
	}

	ip := clientIP(r)
	if !ps.uploadLimit.allow(ip) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{
			"error": "Demasiadas subidas seguidas. Espera un minuto e inténtalo de nuevo.",
		})
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBodyBytes)
	if err := r.ParseMultipartForm(16 << 20); err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{
			"error": "El conjunto de fotos supera el límite permitido (máx. 25 MB por envío).",
		})
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	firstName, okFirst := sanitizeGuestName(r.FormValue("firstName"))
	if !okFirst {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "Escribe tu nombre (entre 2 y 40 letras).",
		})
		return
	}
	lastName, okLast := sanitizeGuestName(r.FormValue("lastName"))
	if !okLast {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "Escribe tu apellido (entre 2 y 40 letras).",
		})
		return
	}
	message := sanitizeGuestMessage(r.FormValue("message"))

	unlockedByCookie := ps.hasValidPinCookie(r)
	submittedPin := strings.TrimSpace(r.FormValue("pin"))

	if !unlockedByCookie || submittedPin != "" {
		if ps.pinFailLimit.blocked(ip) {
			writeJSON(w, http.StatusTooManyRequests, map[string]string{
				"error": "Demasiados intentos de PIN incorrectos. Espera 10 minutos.",
			})
			return
		}
		if submittedPin == "" {
			writeJSON(w, http.StatusUnauthorized, map[string]string{
				"error": "Ingresa el PIN de 4 dígitos de la invitación.",
			})
			return
		}
		if subtle.ConstantTimeCompare([]byte(submittedPin), []byte(ps.pin)) != 1 {
			ps.pinFailLimit.recordFailure(ip)
			writeJSON(w, http.StatusUnauthorized, map[string]string{
				"error": "PIN incorrecto. Pídeselo a Bettsy en el grupo.",
			})
			return
		}
		ps.pinFailLimit.clear(ip)
		ps.setPinCookie(w, r)
	}

	files := r.MultipartForm.File["photos"]
	if len(files) == 0 {
		files = r.MultipartForm.File["photo"]
	}
	if len(files) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "Selecciona al menos una foto para subir.",
		})
		return
	}
	if len(files) > maxFilesPerRequest {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": fmt.Sprintf("Puedes subir hasta %d fotos por vez.", maxFilesPerRequest),
		})
		return
	}

	ps.mu.RLock()
	currentCount := len(ps.photos)
	ps.mu.RUnlock()
	if currentCount+len(files) > maxStoredPhotos {
		writeJSON(w, http.StatusInsufficientStorage, map[string]string{
			"error": "El álbum alcanzó su límite de fotografías.",
		})
		return
	}

	type preparedPhoto struct {
		meta  GuestPhoto
		bytes []byte
	}
	prepared := make([]preparedPhoto, 0, len(files))
	now := time.Now().UTC()
	stamp := now.Format("20060102_150405")
	lastSlug := slugifyASCII(lastName)
	firstSlug := slugifyASCII(firstName)

	for idx, fh := range files {
		if fh.Size > maxSingleFileBytes {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{
				"error": fmt.Sprintf("La foto #%d supera los 12 MB permitidos.", idx+1),
			})
			return
		}
		f, err := fh.Open()
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "No se pudo leer una de las fotos seleccionadas.",
			})
			return
		}
		rawBytes, readErr := io.ReadAll(io.LimitReader(f, maxSingleFileBytes+1))
		_ = f.Close()
		if readErr != nil || int64(len(rawBytes)) > maxSingleFileBytes {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{
				"error": fmt.Sprintf("La foto #%d supera el tamaño máximo permitido.", idx+1),
			})
			return
		}

		cleanJPEG, wPx, hPx, imgErr := decodeAndSanitizeJPEG(rawBytes)
		if imgErr != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": fmt.Sprintf("Foto #%d: %s.", idx+1, imgErr.Error()),
			})
			return
		}

		token := randomHex(4)
		id := fmt.Sprintf("%s_%s_%s_%s", stamp, lastSlug, firstSlug, token)
		filename := id + ".jpg"
		prepared = append(prepared, preparedPhoto{
			bytes: cleanJPEG,
			meta: GuestPhoto{
				ID:         id,
				FirstName:  firstName,
				LastName:   lastName,
				Message:    message,
				Filename:   filename,
				URL:        "/uploads/" + filename,
				Width:      wPx,
				Height:     hPx,
				UploadedAt: now.Add(time.Duration(idx) * time.Millisecond).Format(time.RFC3339),
			},
		})
	}

	writtenFiles := make([]string, 0, len(prepared))
	for _, item := range prepared {
		fullPath := filepath.Join(ps.photosDir, item.meta.Filename)
		if err := os.WriteFile(fullPath, item.bytes, 0o640); err != nil {
			for _, p := range writtenFiles {
				_ = os.Remove(p)
			}
			writeJSON(w, http.StatusInternalServerError, map[string]string{
				"error": "No se pudo guardar la fotografía en el servidor.",
			})
			return
		}
		writtenFiles = append(writtenFiles, fullPath)
	}

	ps.mu.Lock()
	added := make([]GuestPhoto, 0, len(prepared))
	for i := len(prepared) - 1; i >= 0; i-- {
		added = append(added, prepared[i].meta)
	}
	// Prepend newest uploads so guests see their photos right at the start of the carousel
	ps.photos = append(added, ps.photos...)
	saveErr := ps.saveIndexLocked()
	snapshot := make([]GuestPhoto, len(ps.photos))
	copy(snapshot, ps.photos)
	ps.mu.Unlock()

	if saveErr != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{
			"error": "Se guardó el archivo pero falló el índice del álbum.",
		})
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"unlocked": true,
		"added":    added,
		"photos":   snapshot,
	})
}

func (ps *photoStore) handleServeUpload(w http.ResponseWriter, r *http.Request) {
	if ps == nil {
		http.NotFound(w, r)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/uploads/")
	if !safePhotoFilenameRe.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	target := filepath.Join(ps.photosDir, name)
	if _, err := os.Stat(target); err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("Content-Disposition", "inline")
	http.ServeFile(w, r, target)
}
