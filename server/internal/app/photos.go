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
	"math"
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
	ownerCookieName     = "bettsy_album_owner"
	pinCookieMaxAgeSecs = 30 * 24 * 60 * 60 // 30 days persistent across browser restarts
	maxUploadBodyBytes  = 80 << 20          // 80 MiB per request (supports phone videos)
	maxSingleFileBytes  = 12 << 20          // 12 MiB per image
	maxSingleVideoBytes = 50 << 20          // 50 MiB per video
	maxFilesPerRequest  = 8
	maxStoredPhotos     = 500
	maxImagePixels      = 36_000_000 // ~6000x6000 anti-decompression-bomb guard
	maxNameRunes        = 40
	maxMessageRunes     = 280
	maxPhotoEdits       = 3
)

var safePhotoFilenameRe = regexp.MustCompile(`^[a-zA-Z0-9_-]+\.(jpg|mp4|webm|mov)$`)

func inferMediaTypeFromFilename(name string) string {
	ext := strings.ToLower(filepath.Ext(name))
	switch ext {
	case ".mp4", ".webm", ".mov":
		return "video"
	default:
		return "image"
	}
}

func contentTypeForUpload(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".mp4":
		return "video/mp4"
	case ".webm":
		return "video/webm"
	case ".mov":
		return "video/quicktime"
	default:
		return "image/jpeg"
	}
}

func detectSafeVideo(header []byte) (string, bool) {
	// ISO BMFF container (MP4, M4V, MOV, 3GP) — explicitly excludes HEIC/AVIF still images
	if len(header) >= 12 && string(header[4:8]) == "ftyp" {
		brand := string(header[8:12])
		switch brand {
		case "qt  ":
			return ".mov", true
		case "isom", "iso2", "iso3", "iso4", "iso5", "iso6",
			"mp41", "mp42", "M4V ", "M4VH", "M4VP", "avc1",
			"3gp4", "3gp5", "3gp6", "3gp7", "3g2a", "dash", "MSNV", "f4v ", "XAVC":
			return ".mp4", true
		}
		return "", false
	}
	// EBML / WebM container
	if len(header) >= 16 &&
		header[0] == 0x1A && header[1] == 0x45 && header[2] == 0xDF && header[3] == 0xA3 {
		checkLen := len(header)
		if checkLen > 64 {
			checkLen = 64
		}
		if bytes.Contains(bytes.ToLower(header[:checkLen]), []byte("webm")) {
			return ".webm", true
		}
	}
	return "", false
}

// GuestPhoto represents a validated photo or video persisted in photos.json.
type GuestPhoto struct {
	ID         string  `json:"id"`
	FirstName  string  `json:"firstName"`
	LastName   string  `json:"lastName"`
	Message    string  `json:"message,omitempty"`
	MediaType  string  `json:"mediaType,omitempty"`
	CropX      float64 `json:"cropX"`
	CropY      float64 `json:"cropY"`
	CropZoom   float64 `json:"cropZoom"`
	OwnerHash  string  `json:"ownerHash,omitempty"`
	EditCount  int     `json:"editCount,omitempty"`
	Filename   string  `json:"-"`
	URL        string  `json:"url"`
	Width      int     `json:"width"`
	Height     int     `json:"height"`
	UploadedAt string  `json:"uploadedAt"`
}

// GuestPhotoView is the sanitized API response per request (never exposes OwnerHash).
type GuestPhotoView struct {
	ID         string  `json:"id"`
	FirstName  string  `json:"firstName"`
	LastName   string  `json:"lastName"`
	Message    string  `json:"message,omitempty"`
	MediaType  string  `json:"mediaType"`
	CropX      float64 `json:"cropX"`
	CropY      float64 `json:"cropY"`
	CropZoom   float64 `json:"cropZoom"`
	URL        string  `json:"url"`
	Width      int     `json:"width"`
	Height     int     `json:"height"`
	UploadedAt string  `json:"uploadedAt"`
	CanEdit    bool    `json:"canEdit"`
	EditsLeft  int     `json:"editsLeft,omitempty"`
	CanDelete  bool    `json:"canDelete"`
	Edited     bool    `json:"edited,omitempty"`
}

type photoCrop struct {
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	Zoom float64 `json:"zoom"`
}

func sanitizeCrop(x, y, zoom float64) (float64, float64, float64) {
	if math.IsNaN(x) || math.IsInf(x, 0) {
		x = 50
	}
	if math.IsNaN(y) || math.IsInf(y, 0) {
		y = 22
	}
	if math.IsNaN(zoom) || math.IsInf(zoom, 0) {
		zoom = 1
	}
	if x < 0 {
		x = 0
	} else if x > 100 {
		x = 100
	}
	if y < 0 {
		y = 0
	} else if y > 100 {
		y = 100
	}
	if zoom < 1 {
		zoom = 1
	} else if zoom > 2.5 {
		zoom = 2.5
	}
	return math.Round(x*10) / 10, math.Round(y*10) / 10, math.Round(zoom*100) / 100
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
		if p.MediaType == "" {
			p.MediaType = inferMediaTypeFromFilename(fname)
		}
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

func (ps *photoStore) hashOwnerToken(raw string) string {
	clean := strings.TrimSpace(raw)
	if len(clean) < 16 {
		return ""
	}
	mac := hmac.New(sha256.New, ps.sessionKey)
	_, _ = mac.Write([]byte("owner-v1:" + clean))
	return hex.EncodeToString(mac.Sum(nil))
}

func (ps *photoStore) requestOwnerHash(r *http.Request) string {
	if ps == nil {
		return ""
	}
	c, err := r.Cookie(ownerCookieName)
	if err != nil || c.Value == "" {
		return ""
	}
	return ps.hashOwnerToken(c.Value)
}

func (ps *photoStore) ensureOwnerCookie(w http.ResponseWriter, r *http.Request) string {
	if existing := ps.requestOwnerHash(r); existing != "" {
		return existing
	}
	rawToken := randomHex(16)
	http.SetCookie(w, &http.Cookie{
		Name:     ownerCookieName,
		Value:    rawToken,
		Path:     "/",
		MaxAge:   pinCookieMaxAgeSecs,
		HttpOnly: true,
		Secure:   isHTTPSRequest(r),
		SameSite: http.SameSiteLaxMode,
	})
	return ps.hashOwnerToken(rawToken)
}

func canManageWith(unlocked bool, ownerHash string, p GuestPhoto) bool {
	if !unlocked || p.OwnerHash == "" || ownerHash == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(ownerHash), []byte(p.OwnerHash)) == 1
}

func toPhotoView(p GuestPhoto, unlocked bool, ownerHash string) GuestPhotoView {
	manage := canManageWith(unlocked, ownerHash, p)
	editsLeft := 0
	if manage && p.EditCount < maxPhotoEdits {
		editsLeft = maxPhotoEdits - p.EditCount
	}
	cx, cy, cz := p.CropX, p.CropY, p.CropZoom
	if cz < 1 {
		cx, cy, cz = 50, 22, 1
	} else {
		cx, cy, cz = sanitizeCrop(cx, cy, cz)
	}
	mediaType := p.MediaType
	if mediaType == "" {
		mediaType = inferMediaTypeFromFilename(p.Filename)
	}
	return GuestPhotoView{
		ID:         p.ID,
		FirstName:  p.FirstName,
		LastName:   p.LastName,
		Message:    p.Message,
		MediaType:  mediaType,
		CropX:      cx,
		CropY:      cy,
		CropZoom:   cz,
		URL:        p.URL,
		Width:      p.Width,
		Height:     p.Height,
		UploadedAt: p.UploadedAt,
		CanEdit:    editsLeft > 0,
		EditsLeft:  editsLeft,
		CanDelete:  manage,
		Edited:     p.EditCount > 0,
	}
}

func (ps *photoStore) listPhotoViews(unlocked bool, ownerHash string) []GuestPhotoView {
	if ps == nil {
		return []GuestPhotoView{}
	}
	ps.mu.RLock()
	defer ps.mu.RUnlock()
	out := make([]GuestPhotoView, len(ps.photos))
	for i, p := range ps.photos {
		out[i] = toPhotoView(p, unlocked, ownerHash)
	}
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
	unlocked := ps.hasValidPinCookie(r)
	ownerHash := ps.requestOwnerHash(r)
	writeJSON(w, http.StatusOK, map[string]any{
		"uploadEnabled": ps.uploadEnabled(),
		"unlocked":      unlocked,
		"photos":        ps.listPhotoViews(unlocked, ownerHash),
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
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{
			"error": "El envío supera el límite permitido (máx. 80 MB en total y 50 MB por video).",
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
			"error": "Selecciona al menos una foto o video para subir.",
		})
		return
	}
	if len(files) > maxFilesPerRequest {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": fmt.Sprintf("Puedes subir hasta %d archivos por vez.", maxFilesPerRequest),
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

	ownerHash := ps.ensureOwnerCookie(w, r)

	var submittedCrops []photoCrop
	if rawCrops := strings.TrimSpace(r.FormValue("crops")); rawCrops != "" {
		_ = json.Unmarshal([]byte(rawCrops), &submittedCrops)
	}

	type preparedMedia struct {
		meta     GuestPhoto
		bytes    []byte
		tempPath string
	}
	prepared := make([]preparedMedia, 0, len(files))
	cleanupTemps := func() {
		for _, item := range prepared {
			if item.tempPath != "" {
				_ = os.Remove(item.tempPath)
			}
		}
	}

	now := time.Now().UTC()
	stamp := now.Format("20060102_150405")
	lastSlug := slugifyASCII(lastName)
	firstSlug := slugifyASCII(firstName)

	for idx, fh := range files {
		f, err := fh.Open()
		if err != nil {
			cleanupTemps()
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "No se pudo leer uno de los archivos seleccionados.",
			})
			return
		}

		sniff := make([]byte, 512)
		nSniff, sniffErr := io.ReadFull(f, sniff)
		if sniffErr != nil && !errors.Is(sniffErr, io.EOF) && !errors.Is(sniffErr, io.ErrUnexpectedEOF) {
			_ = f.Close()
			cleanupTemps()
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": fmt.Sprintf("No se pudo leer el archivo #%d.", idx+1),
			})
			return
		}
		sniff = sniff[:nSniff]

		token := randomHex(4)
		id := fmt.Sprintf("%s_%s_%s_%s", stamp, lastSlug, firstSlug, token)

		if videoExt, isVideo := detectSafeVideo(sniff); isVideo {
			if fh.Size > maxSingleVideoBytes {
				_ = f.Close()
				cleanupTemps()
				writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{
					"error": fmt.Sprintf("El video #%d supera los 50 MB permitidos.", idx+1),
				})
				return
			}
			tmpPath := filepath.Join(ps.photosDir, ".tmp_"+id+videoExt)
			outFile, createErr := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
			if createErr != nil {
				_ = f.Close()
				cleanupTemps()
				writeJSON(w, http.StatusInternalServerError, map[string]string{
					"error": "No se pudo guardar el video en el servidor.",
				})
				return
			}
			combined := io.MultiReader(bytes.NewReader(sniff), f)
			written, copyErr := io.Copy(outFile, io.LimitReader(combined, maxSingleVideoBytes+1))
			closeOutErr := outFile.Close()
			_ = f.Close()
			if copyErr != nil || closeOutErr != nil || written <= 0 {
				_ = os.Remove(tmpPath)
				cleanupTemps()
				writeJSON(w, http.StatusBadRequest, map[string]string{
					"error": fmt.Sprintf("No se pudo procesar el video #%d.", idx+1),
				})
				return
			}
			if written > maxSingleVideoBytes {
				_ = os.Remove(tmpPath)
				cleanupTemps()
				writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{
					"error": fmt.Sprintf("El video #%d supera los 50 MB permitidos.", idx+1),
				})
				return
			}
			filename := id + videoExt
			prepared = append(prepared, preparedMedia{
				tempPath: tmpPath,
				meta: GuestPhoto{
					ID:         id,
					FirstName:  firstName,
					LastName:   lastName,
					Message:    message,
					MediaType:  "video",
					CropX:      50,
					CropY:      50,
					CropZoom:   1,
					OwnerHash:  ownerHash,
					Filename:   filename,
					URL:        "/uploads/" + filename,
					Width:      0,
					Height:     0,
					UploadedAt: now.Add(time.Duration(idx) * time.Millisecond).Format(time.RFC3339),
				},
			})
			continue
		}

		if fh.Size > maxSingleFileBytes {
			_ = f.Close()
			cleanupTemps()
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{
				"error": fmt.Sprintf("La foto #%d supera los 12 MB permitidos.", idx+1),
			})
			return
		}
		restBytes, readErr := io.ReadAll(io.LimitReader(f, maxSingleFileBytes-int64(len(sniff))+1))
		_ = f.Close()
		if readErr != nil || int64(len(sniff)+len(restBytes)) > maxSingleFileBytes {
			cleanupTemps()
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{
				"error": fmt.Sprintf("La foto #%d supera el tamaño máximo permitido.", idx+1),
			})
			return
		}
		rawBytes := make([]byte, len(sniff)+len(restBytes))
		copy(rawBytes, sniff)
		copy(rawBytes[len(sniff):], restBytes)

		cleanJPEG, wPx, hPx, imgErr := decodeAndSanitizeJPEG(rawBytes)
		if imgErr != nil {
			cleanupTemps()
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": fmt.Sprintf("Archivo #%d: formato no compatible (usa JPG, PNG, MP4, MOV o WebM).", idx+1),
			})
			return
		}

		cropX, cropY, cropZoom := 50.0, 22.0, 1.0
		if idx < len(submittedCrops) {
			cropX, cropY, cropZoom = sanitizeCrop(submittedCrops[idx].X, submittedCrops[idx].Y, submittedCrops[idx].Zoom)
		}

		filename := id + ".jpg"
		prepared = append(prepared, preparedMedia{
			bytes: cleanJPEG,
			meta: GuestPhoto{
				ID:         id,
				FirstName:  firstName,
				LastName:   lastName,
				Message:    message,
				MediaType:  "image",
				CropX:      cropX,
				CropY:      cropY,
				CropZoom:   cropZoom,
				OwnerHash:  ownerHash,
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
		var commitErr error
		if item.tempPath != "" {
			commitErr = os.Rename(item.tempPath, fullPath)
		} else {
			commitErr = os.WriteFile(fullPath, item.bytes, 0o640)
		}
		if commitErr != nil {
			for _, p := range writtenFiles {
				_ = os.Remove(p)
			}
			cleanupTemps()
			writeJSON(w, http.StatusInternalServerError, map[string]string{
				"error": "No se pudo guardar el archivo en el servidor.",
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
	addedViews := make([]GuestPhotoView, len(added))
	for i, p := range added {
		addedViews[i] = toPhotoView(p, true, ownerHash)
	}
	allViews := make([]GuestPhotoView, len(ps.photos))
	for i, p := range ps.photos {
		allViews[i] = toPhotoView(p, true, ownerHash)
	}
	ps.mu.Unlock()

	if saveErr != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{
			"error": "Se guardó el archivo pero falló el índice del álbum.",
		})
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"unlocked": true,
		"added":    addedViews,
		"photos":   allViews,
	})
}

func (ps *photoStore) handleEditPhoto(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")

	if !ps.uploadEnabled() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error": "La edición de fotos no está habilitada en este entorno.",
		})
		return
	}
	if !ps.uploadLimit.allow(clientIP(r)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{
			"error": "Demasiadas solicitudes seguidas. Espera un minuto.",
		})
		return
	}
	if !ps.hasValidPinCookie(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]string{
			"error": "Tu sesión de PIN no está activa en este navegador.",
		})
		return
	}

	photoID := strings.TrimSpace(r.PathValue("id"))
	if photoID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Foto no especificada."})
		return
	}

	var rawMessage string
	var hasCrop bool
	var reqCropX, reqCropY, reqCropZoom float64

	// Only message and 4:5 crop are editable (author name and uploaded photo file are immutable)
	ct := strings.ToLower(r.Header.Get("Content-Type"))
	if strings.HasPrefix(ct, "multipart/form-data") {
		r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "Datos de edición inválidos.",
			})
			return
		}
		defer func() {
			if r.MultipartForm != nil {
				_ = r.MultipartForm.RemoveAll()
			}
		}()
		rawMessage = r.FormValue("message")
		if cxStr := strings.TrimSpace(r.FormValue("cropX")); cxStr != "" {
			if cx, errX := strconv.ParseFloat(cxStr, 64); errX == nil {
				cy, _ := strconv.ParseFloat(strings.TrimSpace(r.FormValue("cropY")), 64)
				cz, errZ := strconv.ParseFloat(strings.TrimSpace(r.FormValue("cropZoom")), 64)
				if errZ != nil || cz <= 0 {
					cz = 1
				}
				reqCropX, reqCropY, reqCropZoom = sanitizeCrop(cx, cy, cz)
				hasCrop = true
			}
		}
	} else {
		r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
		var body struct {
			Message  string   `json:"message"`
			CropX    *float64 `json:"cropX"`
			CropY    *float64 `json:"cropY"`
			CropZoom *float64 `json:"cropZoom"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Datos de edición inválidos."})
			return
		}
		rawMessage = body.Message
		if body.CropX != nil && body.CropY != nil {
			cz := 1.0
			if body.CropZoom != nil {
				cz = *body.CropZoom
			}
			reqCropX, reqCropY, reqCropZoom = sanitizeCrop(*body.CropX, *body.CropY, cz)
			hasCrop = true
		}
	}

	// Author FirstName, LastName, and photo file are immutable after upload
	message := sanitizeGuestMessage(rawMessage)
	ownerHash := ps.requestOwnerHash(r)

	ps.mu.Lock()
	idx := -1
	for i, p := range ps.photos {
		if p.ID == photoID {
			idx = i
			break
		}
	}
	if idx == -1 {
		ps.mu.Unlock()
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "No se encontró esa fotografía."})
		return
	}
	target := ps.photos[idx]
	if !canManageWith(true, ownerHash, target) {
		ps.mu.Unlock()
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Solo quien subió esta foto puede editarla."})
		return
	}
	if target.EditCount >= maxPhotoEdits {
		ps.mu.Unlock()
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Esta foto ya usó sus 3 ediciones permitidas."})
		return
	}

	target.Message = message
	if hasCrop && inferMediaTypeFromFilename(target.Filename) != "video" {
		target.CropX = reqCropX
		target.CropY = reqCropY
		target.CropZoom = reqCropZoom
	}
	target.EditCount++
	ps.photos[idx] = target

	saveErr := ps.saveIndexLocked()
	updatedView := toPhotoView(target, true, ownerHash)
	allViews := make([]GuestPhotoView, len(ps.photos))
	for i, p := range ps.photos {
		allViews[i] = toPhotoView(p, true, ownerHash)
	}
	ps.mu.Unlock()

	if saveErr != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "No se pudieron guardar los cambios."})
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"photo":  updatedView,
		"photos": allViews,
	})
}

func (ps *photoStore) handleDeletePhoto(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")

	if !ps.uploadEnabled() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error": "La gestión de fotos no está habilitada en este entorno.",
		})
		return
	}
	if !ps.uploadLimit.allow(clientIP(r)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{
			"error": "Demasiadas solicitudes seguidas. Espera un minuto.",
		})
		return
	}
	if !ps.hasValidPinCookie(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]string{
			"error": "Tu sesión de PIN no está activa en este navegador.",
		})
		return
	}

	photoID := strings.TrimSpace(r.PathValue("id"))
	if photoID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Foto no especificada."})
		return
	}
	ownerHash := ps.requestOwnerHash(r)

	ps.mu.Lock()
	idx := -1
	for i, p := range ps.photos {
		if p.ID == photoID {
			idx = i
			break
		}
	}
	if idx == -1 {
		ps.mu.Unlock()
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "No se encontró esa fotografía."})
		return
	}
	target := ps.photos[idx]
	if !canManageWith(true, ownerHash, target) {
		ps.mu.Unlock()
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Solo quien subió esta foto puede eliminarla."})
		return
	}

	ps.photos = append(ps.photos[:idx], ps.photos[idx+1:]...)
	saveErr := ps.saveIndexLocked()
	allViews := make([]GuestPhotoView, len(ps.photos))
	for i, p := range ps.photos {
		allViews[i] = toPhotoView(p, true, ownerHash)
	}
	ps.mu.Unlock()

	if saveErr != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "No se pudo actualizar el álbum."})
		return
	}
	if safePhotoFilenameRe.MatchString(target.Filename) {
		_ = os.Remove(filepath.Join(ps.photosDir, target.Filename))
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"deletedId": photoID,
		"photos":    allViews,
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
	w.Header().Set("Content-Type", contentTypeForUpload(name))
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("Content-Disposition", "inline")
	http.ServeFile(w, r, target)
}
