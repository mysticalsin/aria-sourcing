#!/bin/sh
# One-shot owner reconciliation, before GoTrue and PostgREST start.
# The pinned Supabase Postgres image boots with one bootstrap password; this job
# signs in as supabase_admin with it (or with the target password on a later
# start) and gives every service role its own password
# (supabase-admin-reconciliation.sql). Runs on every `up`; it is idempotent.
set -eu

: "${SUPABASE_ADMIN_CURRENT_PASSWORD:?SUPABASE_ADMIN_CURRENT_PASSWORD required}"
: "${SUPABASE_ADMIN_TARGET_PASSWORD:?SUPABASE_ADMIN_TARGET_PASSWORD required}"
DB_HOST="${DB_HOST:-db}"
RECONCILIATION_SQL="${RECONCILIATION_SQL:-/opt/aria/supabase-admin-reconciliation.sql}"

can_sign_in() {
  PGPASSWORD="$1" psql -X -w -h "$DB_HOST" -U supabase_admin -d postgres \
    -v ON_ERROR_STOP=1 -qc "select 1" >/dev/null 2>&1
}

owner_password=""
attempt=0
until [ -n "$owner_password" ]; do
  if can_sign_in "$SUPABASE_ADMIN_CURRENT_PASSWORD"; then
    owner_password="$SUPABASE_ADMIN_CURRENT_PASSWORD"
  elif can_sign_in "$SUPABASE_ADMIN_TARGET_PASSWORD"; then
    owner_password="$SUPABASE_ADMIN_TARGET_PASSWORD"
  else
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 60 ]; then
      echo "[db-init] No configured owner credential works; preserve the database volume and check its credentials." >&2
      exit 1
    fi
    sleep 2
  fi
done

PGPASSWORD="$owner_password" psql -X -w -h "$DB_HOST" -U supabase_admin -d postgres \
  -v ON_ERROR_STOP=1 -q -f "$RECONCILIATION_SQL"
echo "[db-init] database roles reconciled."
