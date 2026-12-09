# Caddy image for the two proxy roles, built with the docker/ directory as context:
#   docker build -f docker/gateway/Dockerfile docker
#   - API gateway (default): /etc/caddy/Caddyfile, the single Supabase origin
#     (/auth/v1 -> GoTrue, /rest/v1 -> PostgREST, API-key check, CORS);
#   - optional TLS edge (docker-compose.prod.yml, profile "tls"):
#     /etc/caddy/Edge.Caddyfile, HTTPS for the app and API domains.
# Both configs are baked in, so a deployment host mounts nothing.
FROM caddy:2.11.7-alpine
LABEL org.opencontainers.image.title="aria-sourcing-gateway" \
      org.opencontainers.image.description="ARIA API gateway and optional TLS edge (Caddy)"
# The upstream binary carries the file capability cap_net_bind_service, which
# the kernel refuses to exec once a container drops every capability
# (docker-compose.prod.yml: cap_drop ALL). The gateway listens on 8000 and the
# edge gets NET_BIND_SERVICE explicitly, so neither needs it.
RUN setcap -r /usr/bin/caddy
COPY Caddyfile /etc/caddy/Caddyfile
COPY edge/Caddyfile /etc/caddy/Edge.Caddyfile
