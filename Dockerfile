# Multi-stage production build for Hybrid RFID/BLE Location and Flow Analytics
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
COPY server.ts ./
COPY server ./server

RUN npm run build

FROM node:22-alpine AS runtime

WORKDIR /app

RUN apk add --no-cache curl ca-certificates

ENV NODE_ENV=production \
    PORT=3000 \
    DISABLE_HMR=true \
    AIOT_DB_PATH=/app/data/aiot_platform.db

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/server ./server
COPY --from=builder /app/tsconfig.json ./tsconfig.json

RUN mkdir -p /app/data && chown -R node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD curl -fsS http://127.0.0.1:3000/api/system/health || exit 1

CMD ["npm", "start"]
