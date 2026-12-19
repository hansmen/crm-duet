# syntax=docker/dockerfile:1
# Production image for the CRM API (CRM-049). Build context: the repository root.
#   docker build -t crm-api .                     # runtime image (default target)
#   docker build --target migrate -t crm-migrate . # one-shot migration job (never run at API start)
# Base image is pinned to the Node major used in CI; pin a digest in your registry pipeline for reproducible builds.

ARG NODE_IMAGE=node:24-alpine

# ---- build: install all deps, compile, prepare a production-only deployment of the API package ----
FROM ${NODE_IMAGE} AS build
# Keep in sync with "packageManager" in the root package.json.
RUN npm install --global pnpm@10.28.0
WORKDIR /app
COPY . .
# postinstall runs `prisma generate`; @prisma/engines downloads its schema engine here (needed by the migrate target).
RUN pnpm install --frozen-lockfile
RUN pnpm build
# --ignore-scripts: the Prisma client is already compiled into dist/generated; the CLI is a devDependency.
# --legacy: pnpm 10 deploy without injected workspace packages (this workspace has a single package).
RUN pnpm --filter @crm/api deploy --legacy --prod --ignore-scripts /out

# ---- migrate: one-shot `prisma migrate deploy` (full deps incl. the Prisma CLI) ----
FROM build AS migrate
WORKDIR /app/apps/api
ENV NODE_ENV=production
USER node
# DATABASE_URL must be provided at run time. Exits 0 when there is nothing to apply.
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

# ---- runtime: production dependencies + compiled code only (default target: keep this stage last) ----
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    STORAGE_LOCAL_DIR=/var/lib/crm/attachments
WORKDIR /app
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/dist ./dist
RUN mkdir -p "$STORAGE_LOCAL_DIR" && chown node:node "$STORAGE_LOCAL_DIR"
VOLUME ["/var/lib/crm/attachments"]
USER node
EXPOSE 3000
# Liveness only (/health does not touch the database); readiness is /ready.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Migrations are NOT run here: use the `migrate` target before rolling out a new version.
CMD ["node", "dist/main.js"]
