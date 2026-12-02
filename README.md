# Bettsy · Edición Especial de Cumpleaños

Sitio-invitación editorial en estilo revista digital para el cumpleaños de **Bettsy** (**Sábado 12 de diciembre de 2026, 10:00 p. m.** en **Santa Birra, Guayaquil**). Publica una única edición, **V2 Bordeaux (`/v2/`)**, y la raíz (`/`) redirige directamente a ella:

- **V2 Bordeaux (`/v2/`)**: póster editorial burdeos y tonos nude con recorte transparente superpuesto al titular gigante `BETTSY`, datos directos y quiz interactivo.

## Arquitectura multilenguaje

```text
bettsy/
├── content/
│   ├── event.json              # Única fuente de verdad (textos, fecha, lugar, quiz, fotos, WhatsApp)
│   └── event.schema.json       # Validación JSON Schema (Draft 2020-12)
├── img/                        # 12 fotografías originales (sin modificar)
├── tools/images/               # Python 3.12: optimización sin EXIF, recorte AI y pytest + ruff
│   ├── optimize.py
│   ├── cutout.py
│   ├── requirements-dev.txt    # Ligero para CI (sin modelos ML)
│   ├── requirements.txt        # Completo (+ rembg[cpu])
│   └── tests/test_images.py
├── web/                        # TypeScript + Vite 6 multi-página + CSS moderno + Vitest + Playwright
│   ├── index.html              # Redirección a /v2/
│   ├── v2/index.html           # Edición V2 Bordeaux
│   ├── plugins/html-content.ts # Inyección estática de contenido, <picture> responsivo y metas OG
│   ├── public/img/             # Variantes WebP/JPG/PNG generadas (commiteadas para CI/Docker/Pages)
│   └── src/                    # Módulos compartidos (quiz, RSVP WhatsApp, .ics, lightbox, countdown)
├── server/                     # Go 1.22 (stdlib): servidor HTTP estático + /healthz + /api/event + gzip + CSP
├── scripts/                    # Bash: dev.sh y check.sh
├── .github/workflows/          # CI (Python + Web + Go + Playwright) y Deploy automático a GitHub Pages
├── Dockerfile                  # Build multi-stage (Node -> Go -> distroless)
├── docker-compose.yml          # Despliegue local o en servidor con healthcheck nativo
└── Makefile                    # Comandos unificados
```

## Privacidad y configuración (`.env`)

Ningún teléfono, PIN ni credencial de almacenamiento se guarda en el repositorio ni en el HTML/JS estático. El servidor Go lee los secretos desde variables de entorno privadas:

1. Copia `.env.example` a `.env` en el servidor (`.env` está excluido en `.gitignore` y `.dockerignore`):
   ```bash
   cp .env.example .env
   chmod 600 .env
   ```
2. Configura las variables privadas en `.env`:
   - `WHATSAPP_NUMBER`: dígitos internacionales del WhatsApp para el redirect privado `/rsvp?text=...`.
   - `PR_LABEL`, `PR_NAME`, `PR_PHONE`: datos del PR del local, inyectados en runtime al servir `/v2/`.
   - `UPLOAD_DIR`, `UPLOAD_PIN`, `SESSION_SECRET`: álbum de fotos de invitados (`/api/photos`) con PIN de 4 dígitos, cookie `HttpOnly` persistente, bloqueo anti-fuerza bruta y re-codificación JPEG sin EXIF.
   - Respaldo en la nube: el contenedor web **no** monta credenciales de `rclone`; un watcher `systemd` en el host sincroniza la carpeta montada hacia Google Drive de forma aislada.
3. Textos, preguntas del quiz y horarios viven en [`content/event.json`](content/event.json). Las ediciones alternativas (`web/v1/` y `web/v3/`) se conservan en el código fuente, pero la compilación de producción publica únicamente `/v2/` (usa `ALL_EDITIONS=1` si deseas compilar todas en local).

## Comandos principales

```bash
# Instalar dependencias (Python + Node)
make install

# Regenerar variantes optimizadas WebP/JPG sin EXIF (sin tocar originales)
make images

# Regenerar el recorte transparente de V2 (quitar_fondo.jpeg)
# Nota: la primera ejecución descarga el modelo birefnet-portrait (~970 MB) en ~/.rembg/
make cutout

# Desarrollo local con recarga instantánea (Vite)
make dev

# Ejecutar todas las pruebas (Python, TypeScript/Vitest, Go)
make test

# Ejecutar pruebas end-to-end con Playwright
make e2e

# Suite completa (lint + tests + builds + E2E)
make check

# Servir la versión compilada con el servidor Go
make serve
```

## Despliegue en este servidor (Docker)

```bash
docker compose up -d --build
curl http://localhost:8080/healthz
curl http://localhost:8080/api/event
```

Puedes cambiar el puerto expuesto con `PORT=8085 docker compose up -d --build`. El servidor Go incluye compresión Gzip, cabeceras de seguridad (`CSP`, `X-Content-Type-Options`, `Referrer-Policy`), caché inmutable de un año para `/assets/` e `/img/` y `/healthz` para monitoreo.

## Despliegue en GitHub Pages

1. Crea un repositorio en GitHub y sube la rama `main`.
2. En **Settings → Pages → Source**, selecciona **GitHub Actions**.
3. Cada push a `main` ejecuta `.github/workflows/pages.yml`, que compila con `BASE_PATH=/<nombre-del-repo>/` y `SITE_URL=https://<usuario>.github.io` (para que la vista previa de WhatsApp muestre la foto correctamente) y publica `web/dist/`.
