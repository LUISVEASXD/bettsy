# Bettsy · Edición Especial de Cumpleaños

Sitio-invitación editorial en estilo revista digital para el cumpleaños de **Bettsy** (**Sábado 5 de diciembre de 2026, 8:00 p. m.** en **Santa Birra, Guayaquil**). Incluye tres ediciones completas comparables desde el selector inicial:

- **Selector (`/`)**: portada comparativa entre las tres ediciones.
- **V1 Noir (`/v1/`)**: estética editorial negro y marfil con tríptico en Salinas e invitación con foto sentada en el sofá.
- **V2 Bordeaux (`/v2/`)**: póster editorial burdeos y tonos nude con recorte transparente superpuesto al titular gigante `BETTSY`, datos directos y quiz interactivo.
- **V3 Revista (`/v3/`)**: edición revista en papel marfil con pase nocturno de invitación, galería limpia de `imgUSAR` y quiz interactivo paso a paso.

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
│   ├── index.html              # Selector de ediciones
│   ├── v1/index.html           # Edición V1 Noir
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

## Cómo editar contenido (WhatsApp, quiz, horarios)

Toda la información vive en [`content/event.json`](content/event.json):

1. **Número de WhatsApp**: reemplaza `rsvp.whatsapp` (`593900000000`) por el número real en formato internacional sin `+` (ej. `593991234567`) y cambia `rsvp.placeholder` a `false`.
2. **Preguntas del quiz**: revisa las marcadas con `"todo": true` (preguntas 4 y 5) y ajusta `options` o `answer` (índice base 0).
3. **Dress code y timeline**: edita `event.dressCode` y los pasos de `timeline` (usados en V2 Bordeaux).
4. **Fotos**: si agregas o cambias archivos en `img/`, actualiza el arreglo `photos` y regenera los assets.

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
