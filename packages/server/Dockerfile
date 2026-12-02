# syntax=docker/dockerfile:1
ARG SERVER_RUNTIME=alpine

# Stage 1: Build
FROM node:18.20.8-alpine AS builder

WORKDIR /app

RUN npm install -g pnpm@9.1.2
RUN apk add --no-cache python3 build-base
ENV PYTHON=/usr/bin/python3

COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml lerna.json ./
COPY --chown=node:node packages/server/package.json ./packages/server/
COPY --chown=node:node shared ./shared

RUN HUSKY=0 pnpm install --frozen-lockfile

COPY --chown=node:node ./packages/server ./packages/server

# Build every shared runtime dependency, including the TypeScript SDK.
RUN pnpm run build:shared --skip-nx-cache && \
    pnpm --filter @bigcapital/server run build && \
    pnpm --filter @bigcapital/server exec nest build cli && \
    test -s packages/server/dist/main.js && \
    test -s packages/server/dist/cli.js

# Default runtime.
FROM node:18.20.8-alpine AS runtime-alpine
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001

# Poppler and Tesseract support local PDF/OCR processing on Linux.
RUN apk add --no-cache python3 libstdc++ tesseract-ocr tesseract-ocr-data-eng poppler-utils font-dejavu

# Staging uses glibc for the PaddlePaddle CPU wheels.
FROM node:18.20.8-bookworm-slim AS runtime-paddle
RUN groupadd --gid 1001 nodejs && \
    useradd --uid 1001 --gid nodejs --create-home nodejs && \
    apt-get update -qq && \
    apt-get install -y --no-install-recommends \
      ca-certificates fonts-dejavu-core libglib2.0-0 libgomp1 libstdc++6 \
      poppler-utils python3-venv tesseract-ocr tesseract-ocr-eng && \
    rm -rf /var/lib/apt/lists/*

ENV PACKING_PADDLE_OCR=true \
    PADDLE_PDX_CACHE_HOME=/opt/packing-paddle/cache \
    PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK=True \
    PYTHONDONTWRITEBYTECODE=1 \
    OMP_NUM_THREADS=2

# PaddleX 3.3.13 honors the opt-out of model-host probes during import.
# Keep PaddleX's dependency checks and recognize the matching headless OpenCV wheel.
RUN python3 -m venv /opt/packing-paddle/venv && \
    /opt/packing-paddle/venv/bin/python -m pip install --no-cache-dir --no-compile \
      paddlepaddle==3.2.2 paddleocr==3.3.3 paddlex==3.3.13 && \
    /opt/packing-paddle/venv/bin/python -m pip uninstall -y opencv-contrib-python && \
    /opt/packing-paddle/venv/bin/python -m pip install --no-cache-dir --no-compile \
      opencv-contrib-python-headless==4.10.0.84 && \
    sed -i 's/importlib.metadata.version(dep)/importlib.metadata.version("opencv-contrib-python-headless" if dep == "opencv-contrib-python" else dep)/' \
      /opt/packing-paddle/venv/lib/python3.11/site-packages/paddlex/utils/deps.py

WORKDIR /app
COPY --from=builder /app/packages/server/dist/modules/PackingSlips/native/packing_scan_linux.py \
    /app/packages/server/dist/modules/PackingSlips/native/packing_scan_paddle.py \
    ./packages/server/dist/modules/PackingSlips/native/
RUN /opt/packing-paddle/venv/bin/python /app/packages/server/dist/modules/PackingSlips/native/packing_scan_paddle.py preload && \
    chmod -R a+rX,go-w "$PADDLE_PDX_CACHE_HOME"

# Stage 2: Production image for the selected runtime.
FROM runtime-${SERVER_RUNTIME} AS production

WORKDIR /app

RUN npm install -g pnpm@9.1.2

COPY --chown=nodejs:nodejs package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=nodejs:nodejs packages/server/package.json ./packages/server/
COPY --chown=nodejs:nodejs shared ./shared

# Skip the root Husky prepare hook without changing manifests or the lockfile.
# Rebuild bcrypt explicitly because its native binding is required at runtime.
RUN set -e; \
    if command -v apk >/dev/null; then \
      apk add --no-cache --virtual .build-deps python3 build-base; \
    else \
      apt-get update -qq; \
      apt-get install -y --no-install-recommends g++ make; \
    fi; \
    pnpm install --prod --frozen-lockfile --ignore-scripts; \
    npm_config_build_from_source=true npm_config_nodedir=/usr/local \
      pnpm --filter @bigcapital/server rebuild bcrypt; \
    if command -v apk >/dev/null; then \
      apk del .build-deps; \
    else \
      apt-get purge -y --auto-remove g++ make; \
      rm -rf /var/lib/apt/lists/*; \
    fi; \
    pnpm --filter @bigcapital/server exec node -e "require('bcrypt').hashSync('container-build-check', 4)"

# Includes the API, standalone CLI, compiled tenant migrations and native assets.
COPY --from=builder --chown=nodejs:nodejs /app/packages/server/dist ./packages/server/dist
COPY --from=builder --chown=nodejs:nodejs /app/packages/server/src/i18n ./packages/server/dist/i18n
COPY --from=builder --chown=nodejs:nodejs /app/packages/server/public ./packages/server/public
COPY --from=builder --chown=nodejs:nodejs /app/packages/server/static ./packages/server/static
COPY --from=builder --chown=nodejs:nodejs /app/packages/server/src/database ./packages/server/src/database

# Keep production dependency links; copy only the built shared artifacts.
COPY --from=builder --chown=nodejs:nodejs /app/shared/bigcapital-utils/dist ./shared/bigcapital-utils/dist
COPY --from=builder --chown=nodejs:nodejs /app/shared/pdf-templates/dist ./shared/pdf-templates/dist
COPY --from=builder --chown=nodejs:nodejs /app/shared/email-components/dist ./shared/email-components/dist
COPY --from=builder --chown=nodejs:nodejs /app/shared/sdk-ts/dist ./shared/sdk-ts/dist

# The unprivileged API writes temporary PDFs beneath public/pdf.
RUN chown -R nodejs:nodejs /app/packages/server/public

ENV NODE_ENV=production
ENV NEW_RELIC_NO_CONFIG_FILE=true
ENV PORT=3000
ENV SYSTEM_DB_MIGRATION_DIR=/app/packages/server/dist/database/system/migrations
ENV SYSTEM_DB_SEEDS_DIR=/app/packages/server/dist/database/system/seeds

USER nodejs

RUN --network=none if [ "${PACKING_PADDLE_OCR:-}" = true ]; then \
      test ! -w "$PADDLE_PDX_CACHE_HOME" && \
        /opt/packing-paddle/venv/bin/python /app/packages/server/dist/modules/PackingSlips/native/packing_scan_paddle.py smoke; \
    fi

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=40s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/api/system_db', (r) => {process.exit(r.statusCode >= 200 && r.statusCode < 300 ? 0 : 1)}).on('error', () => process.exit(1))"

CMD [ "node", "packages/server/dist/main.js" ]
