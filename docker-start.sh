#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
mkdir -p .firelater
# Keep the encryption key stable across rebuilds, even with an older env file.
if [[ ! -s .firelater/docker-keys.env ]]; then
  node - <<'NODE' > .firelater/docker-keys.env
const { randomBytes } = require('node:crypto');
for (const key of ['ENCRYPTION_KEY', 'JWT_SECRET', 'POSTGRES_PASSWORD', 'REDIS_PASSWORD', 'MINIO_ROOT_PASSWORD']) {
  console.log(key + '=' + randomBytes(32).toString('hex'));
}
NODE
fi
compose=(docker compose --env-file .firelater/docker-keys.env)
overrides=.env.docker
if [[ -f .firelater/compose-local.env ]]; then overrides=.firelater/compose-local.env; fi
if [[ -f "$overrides" ]]; then compose+=(--env-file "$overrides"); fi
"${compose[@]}" up -d --build --wait
"${compose[@]}" exec -T backend node -e 'console.log("FireLater is running at " + process.env.APP_BASE_URL)'
