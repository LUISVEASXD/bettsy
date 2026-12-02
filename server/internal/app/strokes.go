package app

import (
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
	maxStrokes         = 600
	maxStrokePoints    = 600
	maxStrokeBodyBytes = 64 << 10
)

var validStrokePages = map[string]bool{
	"selector": true, "v1": true, "v2": true, "v3": true,
}

// StrokePoint represents a normalized coordinate over an edition frame.
type StrokePoint struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// Stroke represents a freehand pencil drawing stroke persisted on the server.
type Stroke struct {
	ID        string        `json:"id"`
	Page      string        `json:"page"`
	Author    string        `json:"author"`
	Color     string        `json:"color"`
	Width     float64       `json:"width"`
	Points    []StrokePoint `json:"points"`
	CreatedAt string        `json:"createdAt"`
}

// StrokeStore persists freehand pencil strokes safely to a JSON file.
type StrokeStore struct {
	mu       sync.RWMutex
	filePath string
	items    []Stroke
}

// NewStrokeStore loads existing strokes from filePath if present.
func NewStrokeStore(filePath string) (*StrokeStore, error) {
	store := &StrokeStore{
		filePath: filePath,
		items:    []Stroke{},
	}
	if filePath == "" {
		return store, nil
	}
	raw, err := os.ReadFile(filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return store, nil
		}
		return nil, fmt.Errorf("read strokes file %s: %w", filePath, err)
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return store, nil
	}
	var loaded []Stroke
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return nil, fmt.Errorf("parse strokes file %s: %w", filePath, err)
	}
	if loaded != nil {
		store.items = loaded
	}
	return store, nil
}

func (s *StrokeStore) saveLocked() error {
	if s.filePath == "" {
		return nil
	}
	dir := filepath.Dir(s.filePath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("mkdir strokes dir: %w", err)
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

func isValidHexColor(c string) bool {
	if len(c) != 7 || c[0] != '#' {
		return false
	}
	for i := 1; i < 7; i++ {
		ch := c[i]
		isHex := (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')
		if !isHex {
			return false
		}
	}
	return true
}

func (s *StrokeStore) List() []Stroke {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Stroke, len(s.items))
	copy(out, s.items)
	return out
}

type createStrokeRequest struct {
	Page   string        `json:"page"`
	Author string        `json:"author"`
	Color  string        `json:"color"`
	Width  float64       `json:"width"`
	Points []StrokePoint `json:"points"`
}

func (s *StrokeStore) Create(req createStrokeRequest) (Stroke, error) {
	if len(req.Points) == 0 || len(req.Points) > maxStrokePoints {
		return Stroke{}, fmt.Errorf("el trazo debe tener entre 1 y %d puntos", maxStrokePoints)
	}
	page := strings.ToLower(strings.TrimSpace(req.Page))
	if !validStrokePages[page] {
		page = "v1"
	}
	author := strings.TrimSpace(req.Author)
	if author == "" {
		author = "Invitado"
	}
	if runes := []rune(author); len(runes) > maxAuthorLength {
		author = string(runes[:maxAuthorLength])
	}
	color := strings.TrimSpace(req.Color)
	if !isValidHexColor(color) {
		color = "#ff4d5e"
	}
	width := req.Width
	if width <= 0 {
		width = 5
	}
	width = clamp(width, 2, 16)

	pts := make([]StrokePoint, len(req.Points))
	for i, pt := range req.Points {
		pts[i] = StrokePoint{
			X: clamp(pt.X, 0, 1),
			Y: clamp(pt.Y, 0, 1),
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.items) >= maxStrokes {
		return Stroke{}, fmt.Errorf("límite máximo de %d trazos alcanzado", maxStrokes)
	}

	item := Stroke{
		ID:        newID(),
		Page:      page,
		Author:    author,
		Color:     color,
		Width:     width,
		Points:    pts,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}

	s.items = append(s.items, item)
	if err := s.saveLocked(); err != nil {
		s.items = s.items[:len(s.items)-1]
		return Stroke{}, err
	}
	return item, nil
}

func (s *StrokeStore) Delete(id string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	for i := range s.items {
		if s.items[i].ID != id {
			continue
		}
		prev := make([]Stroke, len(s.items))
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

func (s *StrokeStore) ClearPage(page string) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	prev := make([]Stroke, len(s.items))
	copy(prev, s.items)
	kept := make([]Stroke, 0, len(s.items))
	deleted := 0
	for _, st := range s.items {
		if st.Page == page {
			deleted++
		} else {
			kept = append(kept, st)
		}
	}
	if deleted == 0 {
		return 0, nil
	}
	s.items = kept
	if err := s.saveLocked(); err != nil {
		s.items = prev
		return 0, err
	}
	return deleted, nil
}

func registerStrokeRoutes(mux *http.ServeMux, store *StrokeStore) {
	mux.HandleFunc("GET /api/strokes", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"items": store.List()})
	})

	mux.HandleFunc("POST /api/strokes", func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, maxStrokeBodyBytes)
		var req createStrokeRequest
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

	mux.HandleFunc("DELETE /api/strokes/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		found, err := store.Delete(id)
		if !found {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "Trazo no encontrado"})
			return
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "No se pudo guardar"})
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("DELETE /api/strokes", func(w http.ResponseWriter, r *http.Request) {
		page := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("page")))
		if !validStrokePages[page] {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Parámetro page inválido"})
			return
		}
		deleted, err := store.ClearPage(page)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "No se pudo guardar"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]int{"deleted": deleted})
	})
}
