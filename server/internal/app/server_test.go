package app

import (
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func setupTestHandler(t *testing.T) http.Handler {
	t.Helper()
	dir := t.TempDir()

	files := map[string]string{
		"index.html":                  "<!doctype html><html><body>Redirect</body></html>",
		"v2/index.html":               "<!doctype html><html><body>V2 Bordeaux</body></html>",
		"assets/app-123.js":           "console.log('bettsy');",
		"img/test-640.webp":           "RIFFFAKEWEBP",
		"maps/santa-birra-calle.webp": "RIFFFAKEMAP",
	}
	for rel, content := range files {
		full := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", full, err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatalf("write %s: %v", full, err)
		}
	}

	contentPath := filepath.Join(dir, "event.json")
	eventJSON := `{
		"name": "Bettsy",
		"edition": "Edición cumpleaños",
		"rsvp": {
			"messageTemplate": "¡Hola Bettsy! Soy {nombre}"
		}
	}`
	if err := os.WriteFile(contentPath, []byte(eventJSON), 0o644); err != nil {
		t.Fatalf("write event.json: %v", err)
	}

	h, err := NewHandler(Config{
		StaticDir:      dir,
		ContentFile:    contentPath,
		WhatsAppNumber: "+593 90 000 0000",
	})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	return h
}

func TestHealthz(t *testing.T) {
	h := setupTestHandler(t)
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if strings.TrimSpace(rec.Body.String()) != `{"status":"ok"}` {
		t.Fatalf("unexpected body: %s", rec.Body.String())
	}
}

func TestAPIEventNeverExposesPhone(t *testing.T) {
	h := setupTestHandler(t)
	req := httptest.NewRequest(http.MethodGet, "/api/event", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	body := rec.Body.String()
	if strings.Contains(body, "593900000000") || strings.Contains(body, "whatsapp") {
		t.Fatalf("expected phone to never appear in /api/event, got %s", body)
	}

	var data map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &data); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if data["name"] != "Bettsy" {
		t.Fatalf("expected name Bettsy, got %v", data["name"])
	}
}

func TestRsvpPrivateRedirectAndValidation(t *testing.T) {
	h := setupTestHandler(t)

	// Valid RSVP message redirects 302 to api.whatsapp.com with server-side number
	msg := "¡Hola Bettsy! Soy Camila y confirmo mi asistencia."
	req := httptest.NewRequest(http.MethodGet, "/rsvp?text="+url.QueryEscape(msg), nil)
	req.RemoteAddr = "203.0.113.10:54321"
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusFound {
		t.Fatalf("expected 302, got %d: %s", rec.Code, rec.Body.String())
	}
	loc := rec.Header().Get("Location")
	if !strings.HasPrefix(loc, "https://api.whatsapp.com/send/?phone=593900000000&text=") {
		t.Fatalf("unexpected redirect Location: %q", loc)
	}
	if got := rec.Header().Get("Referrer-Policy"); got != "no-referrer" {
		t.Fatalf("expected no-referrer on /rsvp, got %q", got)
	}

	// Arbitrary phishing/spam message without greeting prefix is rejected (400)
	badReq := httptest.NewRequest(http.MethodGet, "/rsvp?text=Compra+cripto+aqui", nil)
	badReq.RemoteAddr = "203.0.113.11:54321"
	badRec := httptest.NewRecorder()
	h.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid prefix, got %d", badRec.Code)
	}

	// Rate limit check (>20 req/min from same IP returns 429)
	for i := 0; i < 20; i++ {
		r := httptest.NewRequest(http.MethodGet, "/rsvp?text="+url.QueryEscape(msg), nil)
		r.RemoteAddr = "198.51.100.77:1234"
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusFound {
			t.Fatalf("expected 302 on req %d, got %d", i, w.Code)
		}
	}
	blocked := httptest.NewRequest(http.MethodGet, "/rsvp?text="+url.QueryEscape(msg), nil)
	blocked.RemoteAddr = "198.51.100.77:1234"
	blockedRec := httptest.NewRecorder()
	h.ServeHTTP(blockedRec, blocked)
	if blockedRec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on 21st request, got %d", blockedRec.Code)
	}
}

func TestSecurityHeadersAndCaching(t *testing.T) {
	h := setupTestHandler(t)

	req := httptest.NewRequest(http.MethodGet, "/v2/", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for /v2/, got %d", rec.Code)
	}
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("missing nosniff header, got %q", got)
	}
	if got := rec.Header().Get("X-Frame-Options"); got != "DENY" {
		t.Fatalf("expected X-Frame-Options DENY, got %q", got)
	}
	if got := rec.Header().Get("Content-Security-Policy"); !strings.Contains(got, "frame-src 'none'") {
		t.Fatalf("CSP must lock down frame-src 'none', got %q", got)
	}
	if got := rec.Header().Get("Permissions-Policy"); !strings.Contains(got, "geolocation=()") {
		t.Fatalf("missing Permissions-Policy header, got %q", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("expected no-cache for HTML, got %q", got)
	}

	// Immutable assets (including self-hosted maps) -> 1-year cache
	for _, assetPath := range []string{"/assets/app-123.js", "/img/test-640.webp", "/maps/santa-birra-calle.webp"} {
		aReq := httptest.NewRequest(http.MethodGet, assetPath, nil)
		aRec := httptest.NewRecorder()
		h.ServeHTTP(aRec, aReq)
		if aRec.Code != http.StatusOK {
			t.Fatalf("expected 200 for %s, got %d", assetPath, aRec.Code)
		}
		if got := aRec.Header().Get("Cache-Control"); !strings.Contains(got, "immutable") {
			t.Fatalf("expected immutable Cache-Control for %s, got %q", assetPath, got)
		}
	}
}

func TestGzipCompression(t *testing.T) {
	h := setupTestHandler(t)
	req := httptest.NewRequest(http.MethodGet, "/api/event", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip Content-Encoding, got %q", rec.Header().Get("Content-Encoding"))
	}
	gr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	defer func() { _ = gr.Close() }()
	body, err := io.ReadAll(gr)
	if err != nil {
		t.Fatalf("read gzip body: %v", err)
	}
	if !strings.Contains(string(body), `"Bettsy"`) {
		t.Fatalf("unexpected decompressed body: %s", string(body))
	}
}

func TestVersionRedirectsAndNotFound(t *testing.T) {
	h := setupTestHandler(t)

	reqV2 := httptest.NewRequest(http.MethodGet, "/v2", nil)
	recV2 := httptest.NewRecorder()
	h.ServeHTTP(recV2, reqV2)
	if recV2.Code != http.StatusMovedPermanently {
		t.Fatalf("expected 301 for /v2, got %d", recV2.Code)
	}
	if loc := recV2.Header().Get("Location"); loc != "/v2/" {
		t.Fatalf("expected Location /v2/, got %q", loc)
	}

	for _, p := range []string{"/", "/v1", "/v1/", "/v3/", "/review", "/review/"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusFound {
			t.Fatalf("expected 302 for %s, got %d", p, rec.Code)
		}
		if loc := rec.Header().Get("Location"); loc != "/v2/" {
			t.Fatalf("expected Location /v2/ for %s, got %q", p, loc)
		}
	}

	for _, p := range []string{"/no-existe-aqui", "/api/annotations", "/api/strokes"} {
		req404 := httptest.NewRequest(http.MethodGet, p, nil)
		rec404 := httptest.NewRecorder()
		h.ServeHTTP(rec404, req404)
		if rec404.Code != http.StatusNotFound {
			t.Fatalf("expected 404 for %s, got %d", p, rec404.Code)
		}
	}
}
