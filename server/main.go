package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/bettsy/server/internal/app"
)

func envOrDefault(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func runHealthcheck(port string) int {
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%s/healthz", port))
	if err != nil {
		return 1
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

func main() {
	port := flag.String("port", envOrDefault("PORT", "8080"), "HTTP listen port")
	staticDir := flag.String("static", envOrDefault("STATIC_DIR", "../web/dist"), "Path to built static web assets")
	contentFile := flag.String("content", envOrDefault("CONTENT_FILE", "../content/event.json"), "Path to event.json")
	healthcheck := flag.Bool("healthcheck", false, "Run local HTTP healthcheck against /healthz and exit")
	flag.Parse()

	if *healthcheck {
		os.Exit(runHealthcheck(*port))
	}

	handler, err := app.NewHandler(app.Config{
		StaticDir:      *staticDir,
		ContentFile:    *contentFile,
		WhatsAppNumber: os.Getenv("WHATSAPP_NUMBER"),
		PRLabel:        os.Getenv("PR_LABEL"),
		PRName:         os.Getenv("PR_NAME"),
		PRPhone:        os.Getenv("PR_PHONE"),
		UploadDir:      os.Getenv("UPLOAD_DIR"),
		UploadPIN:      os.Getenv("UPLOAD_PIN"),
		SessionSecret:  os.Getenv("SESSION_SECRET"),
		Logger:         log.Default(),
	})
	if err != nil {
		log.Fatalf("failed to initialize server: %v", err)
	}

	srv := &http.Server{
		Addr:              ":" + *port,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       120 * time.Second,
		WriteTimeout:      120 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("Bettsy server listening on http://0.0.0.0:%s (static=%s)", *port, *staticDir)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			errCh <- err
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)

	select {
	case err := <-errCh:
		log.Fatalf("server error: %v", err)
	case sig := <-stop:
		log.Printf("received signal %s, shutting down gracefully...", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(ctx); err != nil {
			log.Printf("graceful shutdown error: %v", err)
		}
	}
}
