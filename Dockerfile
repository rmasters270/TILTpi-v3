FROM node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS web-build
WORKDIR /build/web
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS server-deps
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ libbluetooth-dev libudev-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build/server
COPY server/package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS runtime
ENV NODE_ENV=production \
    TZ=UTC \
    TILTPI_DATA_DIR=/data \
    TILTPI_BOOT_DIR=/data/boot \
    TILTPI_DOCKER=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends libbluetooth3 libudev1 libcap2-bin \
    && setcap 'cap_net_raw,cap_net_admin+eip' /usr/local/bin/node \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=server-deps --chown=node:node /build/server/node_modules ./server/node_modules
COPY --chown=node:node server/src ./server/src
COPY --from=web-build --chown=node:node /build/web/dist ./web/dist
RUN mkdir -p /data/boot && chown -R node:node /data
USER node
EXPOSE 1880
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:1880/tiltscan').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "/app/server/src/index.js"]
