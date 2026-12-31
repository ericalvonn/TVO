# The nightly backup to Backblaze B2 (Phase 10 part 3): a Railway cron service.
# Build context: the repository root.
#
# The official Postgres image supplies pg_dump and pg_restore of the database
# server's own major version (change PG_MAJOR when the server is upgraded;
# the job refuses tools newer than the server). Node comes from the official
# Node image. No packages are installed at build time.
ARG PG_MAJOR=18
FROM node:22-bookworm-slim AS node
FROM postgres:${PG_MAJOR}
ARG PG_MAJOR
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack \
 && ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && corepack enable
ENV PG_BIN=/usr/lib/postgresql/${PG_MAJOR}/bin \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

WORKDIR /app
# Only what the job runs: the db and providers packages and the workspace files.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/db packages/db
COPY packages/providers packages/providers
RUN pnpm install --frozen-lockfile --filter @pb/db... && chown -R postgres:postgres /app

# The image's unprivileged user; the job needs no root.
USER postgres
CMD ["pnpm", "--filter", "@pb/db", "backup"]
