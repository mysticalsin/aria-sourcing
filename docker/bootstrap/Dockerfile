# One-shot jobs image, built from the repository root:
#   docker build -f docker/bootstrap/Dockerfile .
# Self-contained: it carries the app migrations and the role reconciliation SQL,
# so a deployment host needs no repository checkout. Two jobs use it:
#   - db-init (entrypoint db-init.sh): give each database role its own password;
#   - supabase-bootstrap (default entrypoint run.sh): apply the migrations, seed
#     the first admin, prove the API gateway contract. Runs once per `up`.
# psql applies the SQL; curl and jq talk to the GoTrue admin API.
FROM postgres:17-bookworm@sha256:5530681ea5d3e2ed4ce396f9b5cb443efbac6baf2a8a19c0c0635e40ae7eadce
LABEL org.opencontainers.image.title="aria-sourcing-bootstrap" \
      org.opencontainers.image.description="ARIA database role reconciliation, migrations and first-admin seed (one-shot jobs)"
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates jq \
  && rm -rf /var/lib/apt/lists/*
COPY docker/bootstrap/run.sh /usr/local/bin/run.sh
COPY docker/bootstrap/migrate.sh /usr/local/bin/migrate.sh
COPY docker/bootstrap/db-init.sh /usr/local/bin/db-init.sh
COPY docker/bootstrap/gateway-check.sh /usr/local/bin/gateway-check.sh
COPY docker/bootstrap/supabase-admin-reconciliation.sql /opt/aria/supabase-admin-reconciliation.sql
COPY supabase/migrations /migrations
RUN chmod 0755 /usr/local/bin/run.sh /usr/local/bin/migrate.sh /usr/local/bin/db-init.sh /usr/local/bin/gateway-check.sh \
  && chmod -R a+rX,go-w /opt/aria /migrations
USER postgres
ENTRYPOINT ["/usr/local/bin/run.sh"]
