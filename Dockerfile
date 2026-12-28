FROM node:24-alpine AS web-build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY web-app ./web-app
RUN npm run check:web-app

FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4319 \
    CHROME_PATH=/usr/bin/chromium-browser \
    MUSIC_LIKES_SYNC_BROWSER_PATH=/usr/bin/chromium-browser \
    PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true

COPY package.json package-lock.json ./
# Keep `apk add --no-cache ffmpeg` prefix for scripts/docker-smoke.mjs compatibility.
RUN apk add --no-cache ffmpeg chromium nss freetype harfbuzz ca-certificates ttf-freefont
RUN npm ci --omit=dev

COPY src ./src
COPY --from=web-build /app/web-app/dist ./web-app/dist

RUN mkdir -p /app/data /app/reports
VOLUME ["/app/data", "/app/reports"]

EXPOSE 4319
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1:4319/healthz || exit 1

# Intentionally run as root to preserve write access on existing k3s root-owned PVCs (/app/data, /app/reports).
CMD ["node", "src/server.js"]
