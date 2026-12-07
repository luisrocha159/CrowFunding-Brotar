#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
fail() { printf 'Brotar QA: %s\n' "$1" >&2; exit 1; }

PUBLIC_PORT=${PORT:-8080}
[[ "$PUBLIC_PORT" =~ ^[1-9][0-9]{0,4}$ ]] && (( PUBLIC_PORT <= 65535 )) || fail "PORT inválido."
API_PORT=3000
[[ "$PUBLIC_PORT" != "$API_PORT" ]] || API_PORT=3001
DB_PORT=5432
[[ "$PUBLIC_PORT" != "$DB_PORT" ]] || DB_PORT=55432
QA_USER=${QA_USER:-equipo}
QA_PASSWORD=${QA_PASSWORD:-}
[[ "$QA_USER" =~ ^[a-zA-Z0-9._-]{1,64}$ ]] || fail "QA_USER inválido."
[[ ${#QA_PASSWORD} -ge 16 && "$QA_PASSWORD" != *$'\n'* && "$QA_PASSWORD" != *$'\r'* ]] || fail "Define QA_PASSWORD con al menos 16 caracteres."
PUBLIC_WEB_ORIGIN=${PUBLIC_WEB_ORIGIN:-https://${RAILWAY_PUBLIC_DOMAIN:-}}
node -e 'const s=process.argv[1];try{const u=new URL(s);if(u.origin===s&&(u.protocol==="https:"||(u.protocol==="http:"&&["localhost","127.0.0.1"].includes(u.hostname))))process.exit(0)}catch{}process.exit(1)' "$PUBLIC_WEB_ORIGIN" || fail "Configura el dominio público HTTPS (PUBLIC_WEB_ORIGIN o RAILWAY_PUBLIC_DOMAIN)."
awk '$5 == "/data" { found=1 } END { exit !found }' /proc/self/mountinfo || fail "Monta el volumen persistente en /data antes de iniciar."

mkdir -p /run/brotar /run/brotar/nginx /run/brotar/pg /data/config /data/files /data/mail /data/review
chmod 0755 /run/brotar
chmod 0700 /data/config /data/files /data/mail /data/review
chown www-data:www-data /run/brotar/nginx
chown postgres:postgres /run/brotar/pg
chown brotar:brotar /data/files /data/mail /data/review
# Store only password hashes in the ephemeral nginx directory. App and DB
# processes get allowlisted environments, excluding the access-gate password.
hash=$(printf '%s\n' "$QA_PASSWORD" | openssl passwd -6 -stdin)
printf '%s:%s\n' "$QA_USER" "$hash" > /run/brotar/gateway.htpasswd
chown root:www-data /run/brotar/gateway.htpasswd
chmod 0640 /run/brotar/gateway.htpasswd
unset QA_PASSWORD hash
export QA_GATE_TOKEN=$(openssl rand -hex 32)

credential() {
  local file="/data/config/$1" value=${2:-}
  if [[ ! -f "$file" ]]; then
    [[ -n "$value" ]] || value=$(openssl rand -hex 32)
    [[ "$value" != *$'\n'* && "$value" != *$'\r'* ]] || fail "Credencial de BD inválida."
    printf '%s\n' "$value" > "$file.new"
    mv "$file.new" "$file"
  elif [[ -n "$value" && "$value" != "$(cat "$file")" ]]; then
    fail "La credencial de BD configurada difiere de la del volumen."
  fi
  cat "$file"
}
POSTGRES_PASSWORD=$(credential postgres-password "${POSTGRES_PASSWORD:-}")
DB_PASSWORD=$(credential app-password "${DB_PASSWORD:-}")
PGDATA=/data/postgres
pg= api= nginx= bootstrap=
cleanup() {
  trap - EXIT TERM INT
  for pid in "$nginx" "$api" "$bootstrap"; do [[ -z "$pid" ]] || kill -TERM "$pid" 2>/dev/null || true; done
  [[ -z "$pg" ]] || kill -INT "$pg" 2>/dev/null || true
  wait || true
}
trap cleanup EXIT
trap 'exit 0' TERM INT
if [[ ! -s "$PGDATA/PG_VERSION" ]]; then
  [[ ! -e "$PGDATA" ]] || fail "Directorio PostgreSQL existente sin PG_VERSION; revisa el volumen."
  staging=$(mktemp -d /data/pg-init.XXXXXX)
  chown postgres:postgres "$staging"
  printf '%s\n' "$POSTGRES_PASSWORD" > /run/brotar/pg/initial-password
  chown postgres:postgres /run/brotar/pg/initial-password
  gosu postgres env -i PATH="$PATH" LANG=C.UTF-8 initdb -D "$staging" --username=postgres \
    --pwfile=/run/brotar/pg/initial-password --auth-local=peer --auth-host=scram-sha-256 --encoding=UTF8 --locale=C
  rm /run/brotar/pg/initial-password
  mv "$staging" "$PGDATA"
fi
gosu postgres env -i PATH="$PATH" LANG=C.UTF-8 postgres -D "$PGDATA" -h 127.0.0.1 -p "$DB_PORT" \
  -k /run/brotar/pg -c shared_buffers=24MB -c max_connections=32 \
  -c min_wal_size=32MB -c max_wal_size=64MB -c checkpoint_timeout=5min -c wal_keep_size=0 &
pg=$!
for ((attempt=0; attempt<100; attempt++)); do
  kill -0 "$pg" 2>/dev/null || fail "PostgreSQL terminó durante el arranque."
  pg_isready -q -U postgres -h 127.0.0.1 -p "$DB_PORT" && break
  sleep 0.3
done
pg_isready -q -U postgres -h 127.0.0.1 -p "$DB_PORT" || fail "PostgreSQL no quedó disponible."
app_env=(env -i PATH="$PATH" HOME=/app/backend LANG=C.UTF-8 NODE_ENV=development HOST=127.0.0.1 PORT="$API_PORT"
  DATABASE_ENABLED=true DB_HOST=127.0.0.1 DB_PORT="$DB_PORT" DB_USER=brotar_app DB_NAME=brotar_db
  DB_PASSWORD="$DB_PASSWORD" DB_SSL=false PUBLIC_WEB_ORIGIN="$PUBLIC_WEB_ORIGIN" CORS_ORIGINS="$PUBLIC_WEB_ORIGIN"
  BROTAR_REVIEW_INSTALLATION=true BROTAR_REVIEW_MAILBOX=true BROTAR_REVIEW_MAIL_DIR=/data/mail FILE_STORAGE_DIR=/data/files
  DEMO_PAYMENTS_ENABLED=true CAMPAIGN_ADMIN_PUBLICATION_ENABLED=true BROTAR_RAILWAY_QA=true)
gosu brotar "${app_env[@]}" POSTGRES_PASSWORD="$POSTGRES_PASSWORD" node scripts/bootstrap-review.mjs &
bootstrap=$!
wait "$bootstrap"
bootstrap=
unset POSTGRES_PASSWORD
gosu brotar "${app_env[@]}" node --max-old-space-size=224 dist/main.js &
api=$!
export PUBLIC_PORT API_PORT
envsubst '${PUBLIC_PORT} ${API_PORT} ${QA_GATE_TOKEN}' < /app/infra/railway/nginx.conf.template > /run/brotar/nginx/nginx.conf
chown www-data:www-data /run/brotar/nginx/nginx.conf
gosu www-data env -i PATH="$PATH" nginx -c /run/brotar/nginx/nginx.conf -g 'daemon off;' &
nginx=$!
# Exit even if a child unexpectedly stops with status zero. Railway can then
# restart the entire group with the same persistent volume.
wait -n "$pg" "$api" "$nginx" || true
fail "Un servicio terminó. Reiniciando la instalación."
