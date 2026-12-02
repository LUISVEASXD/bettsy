package app

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	maxAnnotations  = 500
	maxTextLength   = 600
	maxAuthorLength = 40
	maxBodyBytes    = 16 << 10
)

var (
	validPages = map[string]bool{
		"selector": true, "v1": true, "v2": true, "v3": true, "board": true,
	}
	validCategories = map[string]bool{
		"bien": true, "cambiar": true, "quitar": true, "idea": true,
	}
)

// Annotation represents a review pin on V1/V2/V3 or a sticky note on the Miro board.
type Annotation struct {
	ID        string  `json:"id"`
	Page      string  `json:"page"`
	Category  string  `json:"category"`
	Author    string  `json:"author"`
	Text      string  `json:"text"`
	XPct      float64 `json:"xPct"`
	YRatio    float64 `json:"yRatio"`
	BoardX    float64 `json:"boardX"`
	BoardY    float64 `json:"boardY"`
	Resolved  bool    `json:"resolved"`
	CreatedAt string  `json:"createdAt"`
}

// AnnotationStore persists annotations safely to a JSON file.
type AnnotationStore struct {
	mu       sync.RWMutex
	filePath string
	items    []Annotation
}

// NewAnnotationStore loads existing annotations from filePath if present.
func NewAnnotationStore(filePath string) (*AnnotationStore, error) {
	store := &AnnotationStore{
		filePath: filePath,
		items:    []Annotation{},
	}
	if filePath == "" {
		return store, nil
	}
	raw, err := os.ReadFile(filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return store, nil
		}
		return nil, fmt.Errorf("read annotations file %s: %w", filePath, err)
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return store, nil
	}
	var loaded []Annotation
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return nil, fmt.Errorf("parse annotations file %s: %w", filePath, err)
	}
	if loaded != nil {
		store.items = loaded
	}
	return store, nil
}

func (s *AnnotationStore) saveLocked() error {
	if s.filePath == "" {
		return nil
	}
	dir := filepath.Dir(s.filePath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("mkdir annotations dir: %w", err)
	}
	payload, err := json.MarshalIndent(s.items, "", "  ")
	if err != nil {
		return err
	}
	payload = append(payload, '\n')

	tmp := s.filePath + ".tmp"
	if err := os.WriteFile(tmp, payload, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.filePath); err != nil {
		_ = os.Remove(tmp)
		return os.WriteFile(s.filePath, payload, 0o644)
	}
	return nil
}

func newID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b[:])
}

func clamp(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func (s *AnnotationStore) List() []Annotation {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Annotation, len(s.items))
	copy(out, s.items)
	return out
}

type createAnnotationRequest struct {
	Page     string   `json:"page"`
	Category string   `json:"category"`
	Author   string   `json:"author"`
	Text     string   `json:"text"`
	XPct     float64  `json:"xPct"`
	YRatio   float64  `json:"yRatio"`
	BoardX   *float64 `json:"boardX"`
	BoardY   *float64 `json:"boardY"`
}

func defaultBoardPosition(category string, count int) (float64, float64) {
	col := 0
	switch category {
	case "bien":
		col = 0
	case "cambiar":
		col = 1
	case "quitar":
		col = 2
	default:
		col = 3
	}
	row := count % 5
	x := float64(24 + col*300 + (count%2)*8)
	y := float64(74 + row*210)
	return x, y
}

func (s *AnnotationStore) Create(req createAnnotationRequest) (Annotation, error) {
	text := strings.TrimSpace(req.Text)
	if text == "" || len([]rune(text)) > maxTextLength {
		return Annotation{}, fmt.Errorf("el texto debe tener entre 1 y %d caracteres", maxTextLength)
	}
	page := strings.ToLower(strings.TrimSpace(req.Page))
	if !validPages[page] {
		page = "board"
	}
	cat := strings.ToLower(strings.TrimSpace(req.Category))
	if !validCategories[cat] {
		cat = "cambiar"
	}
	author := strings.TrimSpace(req.Author)
	if author == "" {
		author = "Invitado"
	}
	if runes := []rune(author); len(runes) > maxAuthorLength {
		author = string(runes[:maxAuthorLength])
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.items) >= maxAnnotations {
		return Annotation{}, fmt.Errorf("límite máximo de %d notas alcanzado", maxAnnotations)
	}

	bx, by := defaultBoardPosition(cat, len(s.items))
	if req.BoardX != nil {
		bx = clamp(*req.BoardX, 0, 2400)
	}
	if req.BoardY != nil {
		by = clamp(*req.BoardY, 0, 2400)
	}

	item := Annotation{
		ID:        newID(),
		Page:      page,
		Category:  cat,
		Author:    author,
		Text:      text,
		XPct:      clamp(req.XPct, 0, 100),
		YRatio:    clamp(req.YRatio, 0, 1),
		BoardX:    bx,
		BoardY:    by,
		Resolved:  false,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}

	s.items = append(s.items, item)
	if err := s.saveLocked(); err != nil {
		s.items = s.items[:len(s.items)-1]
		return Annotation{}, err
	}
	return item, nil
}

type patchAnnotationRequest struct {
	Text     *string  `json:"text"`
	Category *string  `json:"category"`
	Resolved *bool    `json:"resolved"`
	BoardX   *float64 `json:"boardX"`
	BoardY   *float64 `json:"boardY"`
}

func (s *AnnotationStore) Update(id string, req patchAnnotationRequest) (Annotation, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	for i := range s.items {
		if s.items[i].ID != id {
			continue
		}
		updated := s.items[i]
		if req.Text != nil {
			t := strings.TrimSpace(*req.Text)
			if t == "" || len([]rune(t)) > maxTextLength {
				return Annotation{}, true, fmt.Errorf("texto inválido")
			}
			updated.Text = t
		}
		if req.Category != nil {
			c := strings.ToLower(strings.TrimSpace(*req.Category))
			if !validCategories[c] {
				return Annotation{}, true, fmt.Errorf("categoría inválida")
			}
			updated.Category = c
		}
		if req.Resolved != nil {
			updated.Resolved = *req.Resolved
		}
		if req.BoardX != nil {
			updated.BoardX = clamp(*req.BoardX, 0, 2400)
		}
		if req.BoardY != nil {
			updated.BoardY = clamp(*req.BoardY, 0, 2400)
		}

		prev := s.items[i]
		s.items[i] = updated
		if err := s.saveLocked(); err != nil {
			s.items[i] = prev
			return Annotation{}, true, err
		}
		return updated, true, nil
	}
	return Annotation{}, false, nil
}

func (s *AnnotationStore) Delete(id string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	for i := range s.items {
		if s.items[i].ID != id {
			continue
		}
		prev := make([]Annotation, len(s.items))
		copy(prev, s.items)
		s.items = append(s.items[:i], s.items[i+1:]...)
		if err := s.saveLocked(); err != nil {
			s.items = prev
			return true, err
		}
		return true, nil
	}
	return false, nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func registerAnnotationRoutes(mux *http.ServeMux, store *AnnotationStore) {
	mux.HandleFunc("GET /api/annotations", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"items": store.List()})
	})

	mux.HandleFunc("POST /api/annotations", func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
		var req createAnnotationRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "JSON inválido"})
			return
		}
		created, err := store.Create(req)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusCreated, created)
	})

	mux.HandleFunc("PATCH /api/annotations/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
		var req patchAnnotationRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "JSON inválido"})
			return
		}
		updated, found, err := store.Update(id, req)
		if !found {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "Nota no encontrada"})
			return
		}
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, updated)
	})

	mux.HandleFunc("DELETE /api/annotations/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		found, err := store.Delete(id)
		if !found {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "Nota no encontrada"})
			return
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "No se pudo guardar"})
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}
