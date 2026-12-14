# Shared base with pnpm available (build-time only)
FROM node:22-alpine AS base
WORKDIR /app
ENV CI=true
RUN corepack enable && corepack prepare pnpm@11.2.2 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./

# Build stage: full dependency tree (dev tools included)
FROM base AS builder
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build

# Runtime dependencies only: no drizzle-kit, vite-pwa or other dev tooling
FROM base AS prod-deps
RUN pnpm install --prod --frozen-lockfile \
    # esbuild is a build-time compiler; the SSR server never executes it.
    # Drop its Go binaries so the runtime image ships no Go stdlib.
    && find node_modules/.pnpm -path '*/@esbuild/*/bin/esbuild' -type f -delete

# Production stage
FROM node:22-alpine AS runner
WORKDIR /app

# Patch Alpine system packages and remove package managers bundled in the
# base image (npm, corepack, yarn): the app only needs the node binary.
RUN apk upgrade --no-cache \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
        /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
        /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4321

COPY --from=builder /app/dist ./dist
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/scripts ./scripts

EXPOSE 4321

CMD ["node", "./dist/server/entry.mjs"]
