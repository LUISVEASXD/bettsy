package app

import (
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func setupTestHandler(t *testing.T) http.Handler {
	t.Helper()
	dir := t.TempDir()

	files := map[string]string{
		"index.html":        "<!doctype html><html><body>Selector</body></html>",
		"v1/index.html":     "<!doctype html><html><body>V1 Noir</body></html>",
		"v2/index.html":     "<!doctype html><html><body>V2 Bordeaux</body></html>",
		"v3/index.html":     "<!doctype html><html><body>V3 Revista</body></html>",
		"review/index.html": "<!doctype html><html><body>Review Studio</body></html>",
		"assets/app-123.js": "console.log('bettsy');",
		"img/test-640.webp": "RIFFFAKEWEBP",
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
			"whatsapp": "593900000000",
			"placeholder": true,
			"messageTemplate": "Hola"
		}
	}`
	if err := os.WriteFile(contentPath, []byte(eventJSON), 0o644); err != nil {
		t.Fatalf("write event.json: %v", err)
	}

	h, err := NewHandler(Config{
		StaticDir:   dir,
		ContentFile: contentPath,
		DataFile:    filepath.Join(dir, "data", "annotations.json"),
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
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "application/json") {
		t.Fatalf("unexpected Content-Type: %q", ct)
	}
	if strings.TrimSpace(rec.Body.String()) != `{"status":"ok"}` {
		t.Fatalf("unexpected body: %q", rec.Body.String())
	}
}

func TestAPIEventStripsPlaceholder(t *testing.T) {
	h := setupTestHandler(t)
	req := httptest.NewRequest(http.MethodGet, "/api/event", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "application/json") {
		t.Fatalf("unexpected Content-Type: %q", ct)
	}

	var data map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &data); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if data["name"] != "Bettsy" {
		t.Fatalf("expected name Bettsy, got %v", data["name"])
	}
	rsvp, ok := data["rsvp"].(map[string]any)
	if !ok {
		t.Fatalf("expected rsvp map")
	}
	if _, exists := rsvp["placeholder"]; exists {
		t.Fatalf("expected rsvp.placeholder to be removed")
	}
}

func TestSecurityHeadersAndCaching(t *testing.T) {
	h := setupTestHandler(t)

	// HTML -> no-cache + security headers
	req := httptest.NewRequest(http.MethodGet, "/v1/", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for /v1/, got %d", rec.Code)
	}
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("missing nosniff header, got %q", got)
	}
	if got := rec.Header().Get("Referrer-Policy"); got == "" {
		t.Fatalf("missing Referrer-Policy header")
	}
	if got := rec.Header().Get("Content-Security-Policy"); !strings.Contains(got, "https://www.google.com") {
		t.Fatalf("CSP must allow Google Maps iframe, got %q", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("expected no-cache for HTML, got %q", got)
	}

	// Immutable asset -> 1-year cache
	for _, assetPath := range []string{"/assets/app-123.js", "/img/test-640.webp"} {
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

	for _, p := range []string{"/v1", "/v2", "/v3", "/review"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusMovedPermanently {
			t.Fatalf("expected 301 for %s, got %d", p, rec.Code)
		}
		if loc := rec.Header().Get("Location"); loc != p+"/" {
			t.Fatalf("expected Location %s/, got %q", p, loc)
		}
	}

	req404 := httptest.NewRequest(http.MethodGet, "/no-existe-aqui", nil)
	rec404 := httptest.NewRecorder()
	h.ServeHTTP(rec404, req404)
	if rec404.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", rec404.Code)
	}
}

func TestAnnotationsCRUD(t *testing.T) {
	h := setupTestHandler(t)

	// POST create
	createBody := `{"page":"v2","category":"cambiar","author":"Bettsy","text":"Cambiar esta frase","xPct":42.5,"yRatio":0.25}`
	postReq := httptest.NewRequest(http.MethodPost, "/api/annotations", strings.NewReader(createBody))
	postRec := httptest.NewRecorder()
	h.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", postRec.Code, postRec.Body.String())
	}

	var created Annotation
	if err := json.Unmarshal(postRec.Body.Bytes(), &created); err != nil {
		t.Fatalf("unmarshal created: %v", err)
	}
	if created.ID == "" || created.Author != "Bettsy" || created.Category != "cambiar" {
		t.Fatalf("unexpected created annotation: %+v", created)
	}

	// GET list
	getReq := httptest.NewRequest(http.MethodGet, "/api/annotations", nil)
	getRec := httptest.NewRecorder()
	h.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", getRec.Code)
	}
	if !strings.Contains(getRec.Body.String(), created.ID) {
		t.Fatalf("expected created id in list: %s", getRec.Body.String())
	}

	// PATCH resolve + move board coords
	patchBody := `{"resolved":true,"boardX":320,"boardY":180,"category":"bien"}`
	patchReq := httptest.NewRequest(http.MethodPatch, "/api/annotations/"+created.ID, strings.NewReader(patchBody))
	patchRec := httptest.NewRecorder()
	h.ServeHTTP(patchRec, patchReq)
	if patchRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on PATCH, got %d: %s", patchRec.Code, patchRec.Body.String())
	}
	var updated Annotation
	if err := json.Unmarshal(patchRec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("unmarshal updated: %v", err)
	}
	if !updated.Resolved || updated.BoardX != 320 || updated.Category != "bien" {
		t.Fatalf("unexpected updated annotation: %+v", updated)
	}

	// DELETE
	delReq := httptest.NewRequest(http.MethodDelete, "/api/annotations/"+created.ID, nil)
	delRec := httptest.NewRecorder()
	h.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusNoContent {
		t.Fatalf("expected 204 on DELETE, got %d", delRec.Code)
	}
}

func TestStrokesCRUD(t *testing.T) {
	h := setupTestHandler(t)

	// POST create stroke
	createBody := `{"page":"v1","author":"Bettsy","color":"#ff4d5e","width":5,"points":[{"x":0.1,"y":0.2},{"x":0.4,"y":0.35}]}`
	postReq := httptest.NewRequest(http.MethodPost, "/api/strokes", strings.NewReader(createBody))
	postRec := httptest.NewRecorder()
	h.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", postRec.Code, postRec.Body.String())
	}

	var created Stroke
	if err := json.Unmarshal(postRec.Body.Bytes(), &created); err != nil {
		t.Fatalf("unmarshal created stroke: %v", err)
	}
	if created.ID == "" || created.Page != "v1" || len(created.Points) != 2 {
		t.Fatalf("unexpected created stroke: %+v", created)
	}

	// GET list
	getReq := httptest.NewRequest(http.MethodGet, "/api/strokes", nil)
	getRec := httptest.NewRecorder()
	h.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK || !strings.Contains(getRec.Body.String(), created.ID) {
		t.Fatalf("expected stroke in GET list: %d %s", getRec.Code, getRec.Body.String())
	}

	// DELETE single stroke
	delReq := httptest.NewRequest(http.MethodDelete, "/api/strokes/"+created.ID, nil)
	delRec := httptest.NewRecorder()
	h.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusNoContent {
		t.Fatalf("expected 204 on single delete, got %d", delRec.Code)
	}

	// Create two strokes on v1 and clear page
	for i := 0; i < 2; i++ {
		r := httptest.NewRequest(http.MethodPost, "/api/strokes", strings.NewReader(createBody))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusCreated {
			t.Fatalf("expected 201 for stroke %d, got %d", i, w.Code)
		}
	}

	clearReq := httptest.NewRequest(http.MethodDelete, "/api/strokes?page=v1", nil)
	clearRec := httptest.NewRecorder()
	h.ServeHTTP(clearRec, clearReq)
	if clearRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on clear page, got %d: %s", clearRec.Code, clearRec.Body.String())
	}
	if !strings.Contains(clearRec.Body.String(), `"deleted":2`) {
		t.Fatalf("expected deleted:2, got %s", clearRec.Body.String())
	}

	// Verify empty list
	finalReq := httptest.NewRequest(http.MethodGet, "/api/strokes", nil)
	finalRec := httptest.NewRecorder()
	h.ServeHTTP(finalRec, finalReq)
	if strings.TrimSpace(finalRec.Body.String()) != `{"items":[]}` {
		t.Fatalf("expected empty strokes list, got %s", finalRec.Body.String())
	}
}
