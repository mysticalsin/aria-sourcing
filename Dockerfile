# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
# The npm and Next caches survive between builds (BuildKit cache mounts), so a
# rebuild reuses downloads and compiler output instead of starting cold.
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

FROM dependencies AS development
ENV NODE_ENV=development
COPY --chown=node:node . .
RUN mkdir -p /app/config /app/.next && chown node:node /app/config /app/.next
USER node
EXPOSE 3000
CMD ["node", "scripts/container-runtime.mjs", "--development"]

# Next.js compiles every NEXT_PUBLIC_* value into the bundle: the image is built
# for one environment (its public URLs and anon key), and the runtime refuses to
# start with different ones (scripts/container-runtime.mjs). Demo switches
# (NEXT_PUBLIC_ENABLE_DEMO_LOGIN...) are deliberately not build arguments.
FROM dependencies AS builder
ARG NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_APP_URL=http://localhost:3000
ARG NEXT_PUBLIC_ALLOWED_EMAIL_DOMAIN=
ARG NEXT_PUBLIC_ENABLE_AZURE_LOGIN=false
ARG ARIA_RELEASE_SHA
ENV NODE_ENV=production \
    NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL \
    NEXT_PUBLIC_SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY \
    NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL \
    NEXT_PUBLIC_ALLOWED_EMAIL_DOMAIN=$NEXT_PUBLIC_ALLOWED_EMAIL_DOMAIN \
    NEXT_PUBLIC_ENABLE_AZURE_LOGIN=$NEXT_PUBLIC_ENABLE_AZURE_LOGIN
COPY . .
RUN --mount=type=cache,target=/app/.next/cache \
    ARIA_RELEASE_SHA="$ARIA_RELEASE_SHA" node scripts/build-container-metadata.mjs \
    && npm run build

FROM node:22-bookworm-slim AS runtime
ARG ARIA_RELEASE_SHA
LABEL org.opencontainers.image.title="aria-sourcing-app" \
      org.opencontainers.image.description="ARIA recruiting console (Next.js standalone server) and autopilot runner" \
      org.opencontainers.image.revision="${ARIA_RELEASE_SHA}"
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/build-metadata.json ./build-metadata.json
# The Chrome extension the app hands out (GET /api/extension/download).
COPY --from=builder --chown=node:node /app/extensions/linkedin-bridge ./extensions/linkedin-bridge
COPY --chown=node:node scripts/container-runtime.mjs ./scripts/container-runtime.mjs
COPY --chown=node:node scripts/agents-runner.mjs ./scripts/agents-runner.mjs
RUN mkdir -p /app/config && chown node:node /app/config
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=5 \
  CMD node -e "require('http').get('http://127.0.0.1:3000/api/ready',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
CMD ["node", "scripts/container-runtime.mjs"]
