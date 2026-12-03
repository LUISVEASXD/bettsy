package app

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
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
	uploadDir := t.TempDir()

	files := map[string]string{
		"index.html":        "<!doctype html><html><body>Redirect</body></html>",
		"v2/index.html":     "<!doctype html><html><body>V2 <!--BETTSY_PR_BLOCK--></body></html>",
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
		PRLabel:        "Reservas e información",
		PRName:         "PR Prueba",
		PRPhone:        "0900000001",
		UploadDir:      uploadDir,
		UploadPIN:      "4242",
		SessionSecret:  "test-secret-key",
	})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	return h
}

func makeTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: 110, G: 27, B: 39, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func buildPhotoUploadReq(
	t *testing.T,
	firstName, lastName, pin, message string,
	files map[string][]byte,
	cookies []*http.Cookie,
	remoteIP string,
) *http.Request {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	if firstName != "" {
		_ = mw.WriteField("firstName", firstName)
	}
	if lastName != "" {
		_ = mw.WriteField("lastName", lastName)
	}
	if pin != "" {
		_ = mw.WriteField("pin", pin)
	}
	if message != "" {
		_ = mw.WriteField("message", message)
	}
	for name, data := range files {
		part, err := mw.CreateFormFile("photos", name)
		if err != nil {
			t.Fatalf("create form file: %v", err)
		}
		if _, err := part.Write(data); err != nil {
			t.Fatalf("write form file: %v", err)
		}
	}
	if err := mw.Close(); err != nil {
		t.Fatalf("close multipart: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/photos", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.RemoteAddr = remoteIP + ":55555"
	for _, c := range cookies {
		req.AddCookie(c)
	}
	return req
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
	if got := rec.Header().Get("Content-Security-Policy"); !strings.Contains(got, "https://www.google.com") {
		t.Fatalf("CSP must allow Google Maps iframe, got %q", got)
	}
	if got := rec.Header().Get("Permissions-Policy"); !strings.Contains(got, "geolocation=()") {
		t.Fatalf("missing Permissions-Policy header, got %q", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("expected no-cache for HTML, got %q", got)
	}

	// Immutable assets -> 1-year cache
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

func TestPRBlockServerInjection(t *testing.T) {
	h := setupTestHandler(t)
	req := httptest.NewRequest(http.MethodGet, "/v2/", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	body := rec.Body.String()
	if strings.Contains(body, prBlockMarker) {
		t.Fatalf("expected marker to be replaced, still present in %s", body)
	}
	if !strings.Contains(body, "PR: PR Prueba") || !strings.Contains(body, `href="tel:0900000001"`) {
		t.Fatalf("expected PR block in /v2/, got %s", body)
	}
}

func TestPhotosUploadPinCookiePersistenceAndRateLimit(t *testing.T) {
	h := setupTestHandler(t)

	// 1) Initial empty gallery
	getReq := httptest.NewRequest(http.MethodGet, "/api/photos", nil)
	getRec := httptest.NewRecorder()
	h.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", getRec.Code)
	}
	var initial struct {
		UploadEnabled bool         `json:"uploadEnabled"`
		Unlocked      bool         `json:"unlocked"`
		Photos        []GuestPhoto `json:"photos"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &initial); err != nil {
		t.Fatalf("unmarshal initial photos: %v", err)
	}
	if !initial.UploadEnabled || initial.Unlocked || len(initial.Photos) != 0 {
		t.Fatalf("unexpected initial state: %+v", initial)
	}

	pngBytes := makeTestPNG(t, 48, 64)

	// 2) Wrong PIN rejected (401)
	badPinReq := buildPhotoUploadReq(t, "Camila", "Torres", "9999", "", map[string][]byte{"a.png": pngBytes}, nil, "203.0.113.20")
	badPinRec := httptest.NewRecorder()
	h.ServeHTTP(badPinRec, badPinReq)
	if badPinRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on wrong PIN, got %d: %s", badPinRec.Code, badPinRec.Body.String())
	}

	// 3) Fake image rejected (400)
	fakeImgReq := buildPhotoUploadReq(t, "Camila", "Torres", "4242", "", map[string][]byte{"fake.jpg": []byte("not-an-image")}, nil, "203.0.113.20")
	fakeImgRec := httptest.NewRecorder()
	h.ServeHTTP(fakeImgRec, fakeImgReq)
	if fakeImgRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on fake image, got %d: %s", fakeImgRec.Code, fakeImgRec.Body.String())
	}

	// 4) Valid multi-photo upload (2 images) with PIN & optional message -> 201 + persistent HttpOnly cookie
	okReq := buildPhotoUploadReq(t, "Camila", "Torres", "4242", "¡Feliz cumple Bettsy!\nNos vemos en Santa Birra.", map[string][]byte{
		"one.png": pngBytes,
		"two.png": pngBytes,
	}, nil, "203.0.113.21")
	okRec := httptest.NewRecorder()
	h.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 on valid upload, got %d: %s", okRec.Code, okRec.Body.String())
	}
	resCookies := okRec.Result().Cookies()
	var pinCookie *http.Cookie
	for _, c := range resCookies {
		if c.Name == pinCookieName {
			pinCookie = c
		}
	}
	if pinCookie == nil || !pinCookie.HttpOnly || pinCookie.MaxAge != pinCookieMaxAgeSecs {
		t.Fatalf("expected persistent HttpOnly PIN cookie, got %+v", pinCookie)
	}

	var uploadResp struct {
		Unlocked bool         `json:"unlocked"`
		Added    []GuestPhoto `json:"added"`
		Photos   []GuestPhoto `json:"photos"`
	}
	if err := json.Unmarshal(okRec.Body.Bytes(), &uploadResp); err != nil {
		t.Fatalf("unmarshal upload response: %v", err)
	}
	if !uploadResp.Unlocked || len(uploadResp.Added) != 2 || len(uploadResp.Photos) != 2 {
		t.Fatalf("unexpected upload response: %+v", uploadResp)
	}
	if uploadResp.Added[0].Message != "¡Feliz cumple Bettsy! Nos vemos en Santa Birra." {
		t.Fatalf("expected sanitized guest message, got %q", uploadResp.Added[0].Message)
	}

	// 5) Served JPEG image + path traversal blocked
	imgReq := httptest.NewRequest(http.MethodGet, uploadResp.Added[0].URL, nil)
	imgRec := httptest.NewRecorder()
	h.ServeHTTP(imgRec, imgReq)
	if imgRec.Code != http.StatusOK || imgRec.Header().Get("Content-Type") != "image/jpeg" {
		t.Fatalf("expected 200 image/jpeg for uploaded photo, got %d %q", imgRec.Code, imgRec.Header().Get("Content-Type"))
	}

	for _, badPath := range []string{"/uploads/nested/a.jpg", "/uploads/bad.json", "/uploads/..jpg"} {
		travReq := httptest.NewRequest(http.MethodGet, badPath, nil)
		travRec := httptest.NewRecorder()
		h.ServeHTTP(travRec, travReq)
		if travRec.Code != http.StatusNotFound {
			t.Fatalf("expected 404 for %s, got %d", badPath, travRec.Code)
		}
	}

	// 6) Follow-up upload WITHOUT pin field using only remembered cookie succeeds (201)
	againReq := buildPhotoUploadReq(t, "Camila", "Torres", "", "", map[string][]byte{"three.png": pngBytes}, []*http.Cookie{pinCookie}, "203.0.113.21")
	againRec := httptest.NewRecorder()
	h.ServeHTTP(againRec, againReq)
	if againRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 with remembered cookie, got %d: %s", againRec.Code, againRec.Body.String())
	}

	// 7) Lock endpoint clears cookie
	lockReq := httptest.NewRequest(http.MethodPost, "/api/photos/lock", nil)
	lockReq.AddCookie(pinCookie)
	lockRec := httptest.NewRecorder()
	h.ServeHTTP(lockRec, lockReq)
	if lockRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on lock, got %d", lockRec.Code)
	}

	// 8) PIN brute-force rate limit (6 failed attempts -> 7th returns 429)
	for i := 0; i < 6; i++ {
		r := buildPhotoUploadReq(t, "Test", "User", "0000", "", map[string][]byte{"a.png": pngBytes}, nil, "198.51.100.88")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d: expected 401, got %d", i+1, w.Code)
		}
	}
	lockedReq := buildPhotoUploadReq(t, "Test", "User", "4242", "", map[string][]byte{"a.png": pngBytes}, nil, "198.51.100.88")
	lockedRec := httptest.NewRecorder()
	h.ServeHTTP(lockedRec, lockedReq)
	if lockedRec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 after 6 failed PIN attempts, got %d", lockedRec.Code)
	}
}

func TestPhotoThreeEditsOwnershipAndDelete(t *testing.T) {
	h := setupTestHandler(t)
	pngBytes := makeTestPNG(t, 48, 64)

	// Guest A uploads a photo -> gets pin + owner cookies + 3 edits remaining
	upReq := buildPhotoUploadReq(t, "Camila", "Torres", "4242", "Primera frase", map[string][]byte{"a.png": pngBytes}, nil, "203.0.113.50")
	upRec := httptest.NewRecorder()
	h.ServeHTTP(upRec, upReq)
	if upRec.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", upRec.Code, upRec.Body.String())
	}
	guestACookies := upRec.Result().Cookies()

	var upResp struct {
		Added []GuestPhotoView `json:"added"`
	}
	if err := json.Unmarshal(upRec.Body.Bytes(), &upResp); err != nil {
		t.Fatalf("unmarshal upload: %v", err)
	}
	if len(upResp.Added) != 1 || !upResp.Added[0].CanEdit || upResp.Added[0].EditsLeft != 3 || !upResp.Added[0].CanDelete {
		t.Fatalf("expected uploader to have canEdit (3 left) & canDelete, got %+v", upResp.Added)
	}
	photoID := upResp.Added[0].ID
	origURL := upResp.Added[0].URL

	// Guest B uploads their own photo -> gets a different owner cookie
	upB := buildPhotoUploadReq(t, "Mateo", "Ruiz", "4242", "Hola", map[string][]byte{"b.png": pngBytes}, nil, "203.0.113.51")
	recB := httptest.NewRecorder()
	h.ServeHTTP(recB, upB)
	guestBCookies := recB.Result().Cookies()

	// Guest B CANNOT edit or delete Guest A's photo (403)
	forbidEdit := httptest.NewRequest(http.MethodPatch, "/api/photos/"+photoID, strings.NewReader(`{"firstName":"Hacker","lastName":"Uno","message":"No"}`))
	forbidEdit.Header.Set("Content-Type", "application/json")
	forbidEdit.RemoteAddr = "203.0.113.51:1234"
	for _, c := range guestBCookies {
		forbidEdit.AddCookie(c)
	}
	forbidEditRec := httptest.NewRecorder()
	h.ServeHTTP(forbidEditRec, forbidEdit)
	if forbidEditRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-owner edit, got %d: %s", forbidEditRec.Code, forbidEditRec.Body.String())
	}

	forbidDel := httptest.NewRequest(http.MethodDelete, "/api/photos/"+photoID, nil)
	forbidDel.RemoteAddr = "203.0.113.51:1234"
	for _, c := range guestBCookies {
		forbidDel.AddCookie(c)
	}
	forbidDelRec := httptest.NewRecorder()
	h.ServeHTTP(forbidDelRec, forbidDel)
	if forbidDelRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-owner delete, got %d", forbidDelRec.Code)
	}

	// Edit #1 (200): message & crop updated, author name & photo URL stay IMMUTABLE, editsLeft=2
	edit1 := httptest.NewRequest(http.MethodPatch, "/api/photos/"+photoID, strings.NewReader(`{"firstName":"OtroNombre","lastName":"OtroApellido","message":"Edicion 1","cropX":35,"cropY":60,"cropZoom":1.4}`))
	edit1.Header.Set("Content-Type", "application/json")
	edit1.RemoteAddr = "203.0.113.50:1234"
	for _, c := range guestACookies {
		edit1.AddCookie(c)
	}
	rec1 := httptest.NewRecorder()
	h.ServeHTTP(rec1, edit1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("expected 200 on edit 1, got %d: %s", rec1.Code, rec1.Body.String())
	}
	var resp1 struct {
		Photo GuestPhotoView `json:"photo"`
	}
	if err := json.Unmarshal(rec1.Body.Bytes(), &resp1); err != nil {
		t.Fatalf("unmarshal edit 1: %v", err)
	}
	if resp1.Photo.FirstName != "Camila" || resp1.Photo.LastName != "Torres" || resp1.Photo.URL != origURL {
		t.Fatalf("expected name & photo URL immutable, got %+v", resp1.Photo)
	}
	if resp1.Photo.Message != "Edicion 1" || resp1.Photo.CropX != 35 || resp1.Photo.CropY != 60 || resp1.Photo.CropZoom != 1.4 || !resp1.Photo.CanEdit || resp1.Photo.EditsLeft != 2 {
		t.Fatalf("unexpected photo after edit 1: %+v", resp1.Photo)
	}

	// Edit #2 (200) via multipart trying to attach a replacement photo -> photo file MUST be ignored (URL unchanged), editsLeft=1
	var mpBuf bytes.Buffer
	mw := multipart.NewWriter(&mpBuf)
	_ = mw.WriteField("message", "Edicion 2")
	_ = mw.WriteField("cropX", "40")
	_ = mw.WriteField("cropY", "30")
	_ = mw.WriteField("cropZoom", "1.2")
	part, _ := mw.CreateFormFile("photo", "other.png")
	_, _ = part.Write(makeTestPNG(t, 80, 80))
	_ = mw.Close()
	edit2 := httptest.NewRequest(http.MethodPatch, "/api/photos/"+photoID, &mpBuf)
	edit2.Header.Set("Content-Type", mw.FormDataContentType())
	edit2.RemoteAddr = "203.0.113.50:1234"
	for _, c := range guestACookies {
		edit2.AddCookie(c)
	}
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, edit2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200 on edit 2, got %d: %s", rec2.Code, rec2.Body.String())
	}
	var resp2 struct {
		Photo GuestPhotoView `json:"photo"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &resp2); err != nil {
		t.Fatalf("unmarshal edit 2: %v", err)
	}
	if resp2.Photo.URL != origURL || resp2.Photo.EditsLeft != 1 || !resp2.Photo.CanEdit {
		t.Fatalf("expected photo URL immutable and editsLeft=1 after edit 2, got %+v", resp2.Photo)
	}

	// Edit #3 (200) -> last allowed edit, canEdit becomes false & editsLeft=0
	edit3 := httptest.NewRequest(http.MethodPatch, "/api/photos/"+photoID, strings.NewReader(`{"message":"Edicion 3"}`))
	edit3.Header.Set("Content-Type", "application/json")
	edit3.RemoteAddr = "203.0.113.50:1234"
	for _, c := range guestACookies {
		edit3.AddCookie(c)
	}
	rec3 := httptest.NewRecorder()
	h.ServeHTTP(rec3, edit3)
	if rec3.Code != http.StatusOK {
		t.Fatalf("expected 200 on edit 3, got %d: %s", rec3.Code, rec3.Body.String())
	}
	var resp3 struct {
		Photo GuestPhotoView `json:"photo"`
	}
	if err := json.Unmarshal(rec3.Body.Bytes(), &resp3); err != nil {
		t.Fatalf("unmarshal edit 3: %v", err)
	}
	if resp3.Photo.CanEdit || resp3.Photo.EditsLeft != 0 || !resp3.Photo.Edited || !resp3.Photo.CanDelete {
		t.Fatalf("expected canEdit=false & editsLeft=0 after 3rd edit, got %+v", resp3.Photo)
	}

	// Edit #4 -> rejected (409 Conflict)
	edit4 := httptest.NewRequest(http.MethodPatch, "/api/photos/"+photoID, strings.NewReader(`{"message":"Cuarto intento"}`))
	edit4.Header.Set("Content-Type", "application/json")
	edit4.RemoteAddr = "203.0.113.50:1234"
	for _, c := range guestACookies {
		edit4.AddCookie(c)
	}
	rec4 := httptest.NewRecorder()
	h.ServeHTTP(rec4, edit4)
	if rec4.Code != http.StatusConflict {
		t.Fatalf("expected 409 on 4th edit, got %d: %s", rec4.Code, rec4.Body.String())
	}

	// Guest A deletes their photo -> 200 and /uploads/<file> returns 404
	delReq := httptest.NewRequest(http.MethodDelete, "/api/photos/"+photoID, nil)
	delReq.RemoteAddr = "203.0.113.50:1234"
	for _, c := range guestACookies {
		delReq.AddCookie(c)
	}
	delRec := httptest.NewRecorder()
	h.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on owner delete, got %d: %s", delRec.Code, delRec.Body.String())
	}

	goneReq := httptest.NewRequest(http.MethodGet, origURL, nil)
	goneRec := httptest.NewRecorder()
	h.ServeHTTP(goneRec, goneReq)
	if goneRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after deleting photo, got %d", goneRec.Code)
	}
}

func TestAnonymousWordsPersistenceAndValidation(t *testing.T) {
	h := setupTestHandler(t)

	// 1) Initial empty list
	getReq := httptest.NewRequest(http.MethodGet, "/api/words", nil)
	getRec := httptest.NewRecorder()
	h.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on GET /api/words, got %d", getRec.Code)
	}
	var initial struct {
		Enabled bool            `json:"enabled"`
		Words   []AnonymousWord `json:"words"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &initial); err != nil {
		t.Fatalf("unmarshal initial words: %v", err)
	}
	if !initial.Enabled || len(initial.Words) != 0 {
		t.Fatalf("unexpected initial words state: %+v", initial)
	}

	// 2) Reject multi-word, single-letter, >20 chars, numeric, or URL inputs (400)
	for _, bad := range []string{"dos palabras", "a", "1234", "https://spam.test", "hola!", "supercalifragilistico"} {
		req := httptest.NewRequest(http.MethodPost, "/api/words", strings.NewReader(`{"word":"`+bad+`"}`))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "203.0.113.70:1234"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for %q, got %d: %s", bad, rec.Code, rec.Body.String())
		}
	}

	// 3) Accept valid single Spanish word with quiz score (capitalized cleanly & strictly anonymous)
	postReq := httptest.NewRequest(http.MethodPost, "/api/words", strings.NewReader(`{"word":"  auténtica  ","score":7,"total":8}`))
	postReq.Header.Set("Content-Type", "application/json")
	postReq.RemoteAddr = "203.0.113.71:1234"
	postRec := httptest.NewRecorder()
	h.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 on valid word, got %d: %s", postRec.Code, postRec.Body.String())
	}
	if strings.Contains(postRec.Body.String(), "203.0.113.71") || strings.Contains(postRec.Body.String(), "owner") {
		t.Fatalf("expected strictly anonymous word payload, got %s", postRec.Body.String())
	}
	var created struct {
		Added AnonymousWord   `json:"added"`
		Words []AnonymousWord `json:"words"`
	}
	if err := json.Unmarshal(postRec.Body.Bytes(), &created); err != nil {
		t.Fatalf("unmarshal created word: %v", err)
	}
	if created.Added.Word != "Auténtica" || created.Added.Score == nil || *created.Added.Score != 7 || created.Added.Total != 8 || len(created.Words) != 1 {
		t.Fatalf("unexpected created word payload: %+v", created)
	}

	// 4) Subsequent GET returns the saved anonymous word
	get2 := httptest.NewRequest(http.MethodGet, "/api/words", nil)
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, get2)
	if !strings.Contains(rec2.Body.String(), `"Auténtica"`) {
		t.Fatalf("expected persisted word in GET /api/words, got %s", rec2.Body.String())
	}
}

func TestVideoUploadRangeServingAndRejection(t *testing.T) {
	h := setupTestHandler(t)

	// Minimal valid ISO BMFF MP4 header + payload and EBML WebM header
	fakeMP4 := []byte{
		0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm',
		0x00, 0x00, 0x02, 0x00, 'i', 's', 'o', 'm', 'm', 'p', '4', '1',
		0x00, 0x00, 0x00, 0x08, 'f', 'r', 'e', 'e',
	}
	fakeWebM := []byte{
		0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84,
		'w', 'e', 'b', 'm', 0x42, 0x87, 0x81, 0x02,
	}

	// 1) Reject spoofed .mp4 containing HTML/script payload
	spoofReq := buildPhotoUploadReq(t, "Camila", "Torres", "4242", "", map[string][]byte{
		"bad.mp4": []byte("<script>alert(1)</script>"),
	}, nil, "203.0.113.90")
	spoofRec := httptest.NewRecorder()
	h.ServeHTTP(spoofRec, spoofReq)
	if spoofRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for spoofed mp4, got %d: %s", spoofRec.Code, spoofRec.Body.String())
	}

	// 2) Upload valid MP4 + WebM videos
	upReq := buildPhotoUploadReq(t, "Camila", "Torres", "4242", "Recuerdo en video", map[string][]byte{
		"clip.mp4":  fakeMP4,
		"clip.webm": fakeWebM,
	}, nil, "203.0.113.91")
	upRec := httptest.NewRecorder()
	h.ServeHTTP(upRec, upReq)
	if upRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for valid video upload, got %d: %s", upRec.Code, upRec.Body.String())
	}
	cookies := upRec.Result().Cookies()

	var resp struct {
		Added []GuestPhotoView `json:"added"`
	}
	if err := json.Unmarshal(upRec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal video upload: %v", err)
	}
	if len(resp.Added) != 2 {
		t.Fatalf("expected 2 uploaded videos, got %d", len(resp.Added))
	}
	var mp4Item GuestPhotoView
	for _, item := range resp.Added {
		if item.MediaType != "video" {
			t.Fatalf("expected mediaType video, got %+v", item)
		}
		if strings.HasSuffix(item.URL, ".mp4") {
			mp4Item = item
		}
	}
	if mp4Item.URL == "" {
		t.Fatalf("expected an .mp4 upload in %+v", resp.Added)
	}

	// 3) Serve video with HTTP Range request (206 Partial Content, video/mp4, no gzip)
	rangeReq := httptest.NewRequest(http.MethodGet, mp4Item.URL, nil)
	rangeReq.Header.Set("Range", "bytes=0-11")
	rangeReq.Header.Set("Accept-Encoding", "gzip")
	rangeRec := httptest.NewRecorder()
	h.ServeHTTP(rangeRec, rangeReq)
	if rangeRec.Code != http.StatusPartialContent {
		t.Fatalf("expected 206 Partial Content for video range request, got %d", rangeRec.Code)
	}
	if ct := rangeRec.Header().Get("Content-Type"); ct != "video/mp4" {
		t.Fatalf("expected video/mp4 Content-Type, got %q", ct)
	}
	if ce := rangeRec.Header().Get("Content-Encoding"); ce != "" {
		t.Fatalf("expected uncompressed video stream, got Content-Encoding=%q", ce)
	}
	if rangeRec.Body.Len() != 12 {
		t.Fatalf("expected 12 bytes in range response, got %d", rangeRec.Body.Len())
	}

	// 4) Owner can edit video message and delete the video file
	editReq := httptest.NewRequest(http.MethodPatch, "/api/photos/"+mp4Item.ID, strings.NewReader(`{"message":"Nuevo mensaje de video"}`))
	editReq.Header.Set("Content-Type", "application/json")
	editReq.RemoteAddr = "203.0.113.91:1234"
	for _, c := range cookies {
		editReq.AddCookie(c)
	}
	editRec := httptest.NewRecorder()
	h.ServeHTTP(editRec, editReq)
	if editRec.Code != http.StatusOK {
		t.Fatalf("expected 200 editing video message, got %d: %s", editRec.Code, editRec.Body.String())
	}

	delReq := httptest.NewRequest(http.MethodDelete, "/api/photos/"+mp4Item.ID, nil)
	delReq.RemoteAddr = "203.0.113.91:1234"
	for _, c := range cookies {
		delReq.AddCookie(c)
	}
	delRec := httptest.NewRecorder()
	h.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("expected 200 deleting video, got %d: %s", delRec.Code, delRec.Body.String())
	}

	goneReq := httptest.NewRequest(http.MethodGet, mp4Item.URL, nil)
	goneRec := httptest.NewRecorder()
	h.ServeHTTP(goneRec, goneReq)
	if goneRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after deleting video, got %d", goneRec.Code)
	}
}
