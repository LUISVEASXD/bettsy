# Stage 1: Build static multi-page web bundle (Vite + TypeScript)
FROM node:20-alpine AS web-builder
WORKDIR /app

COPY content ./content
COPY web/package.json web/package-lock.json ./web/
RUN cd web && npm ci

COPY web ./web
ARG BASE_PATH=/
ARG SITE_URL=
ENV BASE_PATH=${BASE_PATH}
ENV SITE_URL=${SITE_URL}
RUN cd web && npm run build

# Stage 2: Compile static Go HTTP server
FROM golang:1.22-alpine AS server-builder
WORKDIR /app/server

COPY server/go.mod ./
COPY server ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /bettsy-server . && mkdir -p /data

# Stage 3: Minimal distroless runtime
FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /srv

COPY --from=server-builder /bettsy-server /srv/bettsy-server
COPY --from=server-builder --chown=65532:65532 /data /srv/data
COPY --from=web-builder /app/web/dist /srv/dist
COPY content/event.json /srv/content/event.json

ENV PORT=8080
ENV STATIC_DIR=/srv/dist
ENV CONTENT_FILE=/srv/content/event.json
ENV DATA_FILE=/srv/data/annotations.json

EXPOSE 8080
ENTRYPOINT ["/srv/bettsy-server"]
