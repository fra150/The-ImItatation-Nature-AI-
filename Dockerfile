# syntax=docker/dockerfile:1
# Backend The ImItatation Nature AI — Node 22 (CommonJS/Express/Sequelize).
# Multi-stage: le dipendenze native vengono compilate nello stage "deps" e
# l'immagine finale resta senza toolchain, gira non-root ed espone /health/ready.

FROM node:25-bookworm-slim AS deps
WORKDIR /app
ENV NODE_ENV=production

# Toolchain necessaria solo se un pacchetto nativo (sqlite3/bcrypt/sharp) non
# trova il prebuilt per l'ABI di Node 22.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force


FROM node:25-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3001

# ca-certificates per le API esterne (Earth Engine, Gemini, ...). Nessun
# compilatore nell'immagine finale.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 1001 app \
    && useradd --system --uid 1001 --gid app --create-home app

COPY --chown=app:app --from=deps /app/node_modules ./node_modules
COPY --chown=app:app package.json ./
COPY --chown=app:app src ./src
COPY --chown=app:app scripts ./scripts
COPY --chown=app:app migrations ./migrations

# Log e upload scrivibili dall'utente non-root (vedi src/config/logging.js).
RUN mkdir -p logs src/uploads \
    && chown -R app:app /app/logs /app/src/uploads \
    && chown app:app /app

USER app
EXPOSE 3001

# Healthcheck senza curl/wget: usa fetch nativo di Node 22.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/health/ready').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/app.js"]
