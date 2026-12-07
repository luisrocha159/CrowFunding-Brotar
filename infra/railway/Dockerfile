FROM oven/bun:1.4.2 AS bun
FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS web
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY index.html vite.config.ts tsconfig*.json ./
COPY src ./src
COPY backend/src ./backend/src
RUN VITE_QA_HTTP_AUTH=true bun run build

FROM node:24.13.0-alpine AS api
WORKDIR /app
COPY backend/package.json backend/pnpm-lock.yaml ./
RUN corepack pnpm install --frozen-lockfile
COPY backend/tsconfig*.json ./
COPY backend/src ./src
RUN corepack pnpm run build && corepack pnpm prune --prod

FROM postgres:18.6
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends nginx-light tini gettext-base \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system brotar && useradd --system --gid brotar --home-dir /app/backend brotar
COPY --from=web /usr/local/bin/node /usr/local/bin/node
COPY --from=api /app/node_modules /app/backend/node_modules
COPY --from=api /app/dist /app/backend/dist
COPY --from=web /app/dist /srv/www
COPY backend/package.json /app/backend/package.json
COPY backend/scripts /app/backend/scripts
COPY backend/review /app/backend/review
COPY scripts/review-config.mjs /app/scripts/review-config.mjs
COPY infra/postgres-v2/*.sql infra/postgres-v2/baseline.json /app/infra/postgres-v2/
COPY infra/postgres/verify.sql /app/infra/postgres/verify.sql
COPY infra/railway/start.sh infra/railway/nginx.conf.template infra/railway/access.html /app/infra/railway/
RUN chmod 755 /app/infra/railway/start.sh
WORKDIR /app/backend
ENV PORT=8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
    CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/app/infra/railway/start.sh"]
CMD []
