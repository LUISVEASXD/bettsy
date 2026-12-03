package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	maxStoredWords = 300
	minWordRunes   = 2
	maxWordRunes   = 20
)

// AnonymousWord stores a single completely anonymous word describing Bettsy plus optional quiz score.
type AnonymousWord struct {
	ID        string `json:"id"`
	Word      string `json:"word"`
	Score     *int   `json:"score,omitempty"`
	Total     int    `json:"total,omitempty"`
	CreatedAt string `json:"createdAt"`
}

type wordStore struct {
	mu        sync.RWMutex
	dir       string
	indexPath string
	words     []AnonymousWord
	rateLimit *ipRateLimiter
}

func newWordStore(baseDir string) (*wordStore, error) {
	ws := &wordStore{
		words:     []AnonymousWord{},
		rateLimit: newIPRateLimiter(12),
	}
	cleanDir := strings.TrimSpace(baseDir)
	if cleanDir == "" {
		return ws, nil
	}
	absDir, err := filepath.Abs(cleanDir)
	if err != nil {
		return nil, fmt.Errorf("resolve words dir: %w", err)
	}
	if err := os.MkdirAll(absDir, 0o750); err != nil {
		return nil, fmt.Errorf("create words dir: %w", err)
	}
	ws.dir = absDir
	ws.indexPath = filepath.Join(absDir, "words.json")
	if err := ws.loadIndex(); err != nil {
		return nil, err
	}
	return ws, nil
}

func (ws *wordStore) enabled() bool {
	return ws != nil && ws.indexPath != ""
}

func (ws *wordStore) loadIndex() error {
	raw, err := os.ReadFile(ws.indexPath)
	if os.IsNotExist(err) {
		ws.words = []AnonymousWord{}
		return nil
	}
	if err != nil {
		return fmt.Errorf("read words index: %w", err)
	}
	var loaded []AnonymousWord
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return fmt.Errorf("parse words index: %w", err)
	}
	clean := make([]AnonymousWord, 0, len(loaded))
	for _, item := range loaded {
		if w, ok := sanitizeOneWord(item.Word); ok && item.ID != "" {
			item.Word = w
			clean = append(clean, item)
		}
	}
	ws.words = clean
	return nil
}

func (ws *wordStore) saveIndexLocked() error {
	if ws.indexPath == "" {
		return nil
	}
	raw, err := json.MarshalIndent(ws.words, "", "  ")
	if err != nil {
		return err
	}
	tmpPath := ws.indexPath + ".tmp"
	if err := os.WriteFile(tmpPath, raw, 0o640); err != nil {
		return err
	}
	return os.Rename(tmpPath, ws.indexPath)
}

func sanitizeOneWord(raw string) (string, bool) {
	if !utf8.ValidString(raw) {
		return "", false
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", false
	}
	lower := strings.ToLower(trimmed)
	if strings.Contains(lower, "http://") || strings.Contains(lower, "https://") || strings.Contains(lower, "www.") {
		return "", false
	}

	// Reject whitespace inside (must be a single word)
	var b strings.Builder
	letterCount := 0
	prevHyphen := false
	for _, r := range trimmed {
		if r == utf8.RuneError || unicode.IsControl(r) {
			return "", false
		}
		if unicode.IsSpace(r) {
			return "", false
		}
		if unicode.IsLetter(r) {
			b.WriteRune(r)
			letterCount++
			prevHyphen = false
			continue
		}
		if r == '-' && letterCount > 0 && !prevHyphen {
			b.WriteRune(r)
			prevHyphen = true
			continue
		}
		return "", false
	}
	cleaned := strings.Trim(b.String(), "-")
	runes := []rune(cleaned)
	if letterCount < minWordRunes || len(runes) < minWordRunes || len(runes) > maxWordRunes {
		return "", false
	}
	runes[0] = unicode.ToUpper(runes[0])
	return string(runes), true
}

func (ws *wordStore) handleGetWords(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	if !ws.enabled() {
		writeJSON(w, http.StatusOK, map[string]any{
			"enabled": false,
			"words":   []AnonymousWord{},
		})
		return
	}
	ws.mu.RLock()
	out := make([]AnonymousWord, len(ws.words))
	copy(out, ws.words)
	ws.mu.RUnlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"enabled": true,
		"words":   out,
	})
}

func (ws *wordStore) handleAddWord(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	if !ws.enabled() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error": "Las respuestas anónimas no están habilitadas en este entorno.",
		})
		return
	}
	if !ws.rateLimit.allow(clientIP(r)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{
			"error": "Demasiados envíos seguidos. Espera un minuto.",
		})
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
	var body struct {
		Word  string `json:"word"`
		Score *int   `json:"score"`
		Total int    `json:"total"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "Envía una palabra válida.",
		})
		return
	}

	cleanWord, ok := sanitizeOneWord(body.Word)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "Escribe una sola palabra válida (2 a 20 letras, sin espacios).",
		})
		return
	}

	var cleanScore *int
	cleanTotal := 0
	if body.Score != nil && body.Total >= 1 && body.Total <= 20 && *body.Score >= 0 && *body.Score <= body.Total {
		s := *body.Score
		cleanScore = &s
		cleanTotal = body.Total
	}

	entry := AnonymousWord{
		ID:        fmt.Sprintf("w_%d_%s", time.Now().UTC().UnixMilli(), randomHex(4)),
		Word:      cleanWord,
		Score:     cleanScore,
		Total:     cleanTotal,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}

	ws.mu.Lock()
	if len(ws.words) >= maxStoredWords {
		ws.mu.Unlock()
		writeJSON(w, http.StatusConflict, map[string]string{
			"error": "El mural de palabras alcanzó su límite.",
		})
		return
	}
	ws.words = append([]AnonymousWord{entry}, ws.words...)
	saveErr := ws.saveIndexLocked()
	all := make([]AnonymousWord, len(ws.words))
	copy(all, ws.words)
	ws.mu.Unlock()

	if saveErr != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{
			"error": "No se pudo guardar tu palabra.",
		})
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"added": entry,
		"words": all,
	})
}
