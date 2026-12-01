.PHONY: install images cutout dev build build-pages test test-py test-web test-go e2e lint lint-py lint-go serve docker check

PY_DIR := tools/images
PY_BIN := $(PY_DIR)/.venv/bin
WEB_DIR := web
SERVER_DIR := server
PORT ?= 8080

install:
	python3 -m venv $(PY_DIR)/.venv
	$(PY_BIN)/pip install --upgrade pip
	$(PY_BIN)/pip install -r $(PY_DIR)/requirements.txt
	cd $(WEB_DIR) && npm ci

images:
	cd $(PY_DIR) && .venv/bin/python optimize.py

cutout:
	cd $(PY_DIR) && .venv/bin/python cutout.py --model birefnet-portrait

dev:
	./scripts/dev.sh

build:
	cd $(WEB_DIR) && npm run build

build-pages:
	cd $(WEB_DIR) && BASE_PATH=/bettsy/ npm run build

test-py:
	cd $(PY_DIR) && .venv/bin/pytest

test-web:
	cd $(WEB_DIR) && npx tsc --noEmit && npm test

test-go:
	cd $(SERVER_DIR) && go test -v ./...

test: test-py test-web test-go

e2e: build
	cd $(WEB_DIR) && npx playwright test

lint-py:
	cd $(PY_DIR) && .venv/bin/ruff check .

lint-go:
	cd $(SERVER_DIR) && test -z "$$(gofmt -l .)" && go vet ./...

lint: lint-py lint-go
	cd $(WEB_DIR) && npx tsc --noEmit

serve: build
	cd $(SERVER_DIR) && PORT=$(PORT) STATIC_DIR=../web/dist CONTENT_FILE=../content/event.json go run .

docker:
	docker build -t bettsy .

check:
	./scripts/check.sh
