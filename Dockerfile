# syntax=docker/dockerfile:1.7
FROM node:26-slim AS build
RUN npm install -g pnpm@12.26.0
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/mcp/package.json apps/mcp/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @diversify/web build

# Production dependencies get their own stage, so pnpm and its store never reach the final image. Type declarations and
# source maps are only for editors and debuggers (Node never loads them): dropping them halves node_modules (105 -> 57 MB).
FROM node:26-slim AS deps
RUN npm install -g pnpm@12.26.0
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/shared packages/shared
COPY apps/server/package.json apps/server/
COPY apps/mcp/package.json apps/mcp/
RUN pnpm install --prod --frozen-lockfile --filter "@diversify/server..." --filter "@diversify/mcp..." \
 && find node_modules -type f \( -name "*.d.ts" -o -name "*.d.mts" -o -name "*.d.cts" -o -name "*.map" \) -delete

FROM node:26-slim AS runtime
# The second folder is where `diversify` keeps its sign-ins: a volume of its own (docker-compose.yml) takes the owner from here.
RUN mkdir -p /data /home/node/.config/diversify && chown -R node:node /data /home/node/.config && chmod 700 /home/node/.config/diversify
WORKDIR /app
ENV NODE_ENV=production DIVERSIFY_HOST=0.0.0.0 DIVERSIFY_DATA_DIR=/data
COPY --from=deps /app ./
COPY apps/server/src apps/server/src
COPY apps/mcp/src apps/mcp/src
COPY --from=build /app/apps/web/dist apps/web/dist
USER node
VOLUME /data
EXPOSE 8787
# Liveness only (the HTTP server answers). Whether the engine has caught up with the chains is /api/ready.
# start-interval: probe every 2 s while the container is starting, so `docker compose up --wait` returns as soon as it is
# up (about a second after the process starts) instead of after the first regular probe; then once a minute.
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s --start-interval=2s \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/server/src/main.ts"]
