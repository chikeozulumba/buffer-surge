# Build from the repository root: docker build -f apps/worker/Dockerfile .
FROM node:24-slim
ENV NODE_ENV=production PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN npm install -g pnpm@12.14.0 && rm -rf /root/.npm
# pg_dump for the nightly backup, matching the server's major version (PostgreSQL 18).
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates postgresql-common \
  && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
  && apt-get install -y --no-install-recommends postgresql-client-18 \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# Manifests first, so dependency installs cache across code changes.
COPY --chmod=644 package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/worker/package.json apps/worker/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
COPY packages/buffer-client/package.json packages/buffer-client/
COPY packages/sources/package.json packages/sources/
RUN pnpm install --frozen-lockfile --prod --filter "@surge/worker..."

COPY tsconfig.base.json ./
COPY packages/db packages/db
COPY packages/shared packages/shared
COPY packages/buffer-client packages/buffer-client
COPY packages/sources packages/sources
COPY apps/worker apps/worker

USER node
# Node 24 runs the TypeScript sources directly (type stripping), as in dev.
CMD ["node", "apps/worker/src/index.ts"]
