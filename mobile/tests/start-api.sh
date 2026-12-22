#!/usr/bin/env bash
# Start the release API against this runner's disposable PostgreSQL and Redis.
set -euo pipefail
: "${DATABASE_URL:?Set the local test database URL}"
: "${REDIS_URL:?Set the local test Redis URL}"
: "${RUNNER_TEMP:?Set the test runner scratch directory}"
export HOST=127.0.0.1 PORT="${PORT:-3101}" LOG_LEVEL=warn
export API_URL="http://127.0.0.1:$PORT" DISABLE_SECURE_COOKIES=true
export LOCAL_STORAGE_DIR="$RUNNER_TEMP/mobile-uploads"
JWT_SECRET=$(openssl rand -hex 32)
ENCRYPTION_KEY=$(openssl rand -hex 32)
export JWT_SECRET ENCRYPTION_KEY
cd "$(dirname "$0")/../../backend"
npm ci
npm run build
NODE_ENV=production node dist/migrations/run.js
NODE_ENV=production nohup node dist/index.js > "$RUNNER_TEMP/firelater-api.log" 2>&1 < /dev/null &
pid=$!
printf '%s\n' "$pid" > "$RUNNER_TEMP/mobile-api.pid"
for _ in {1..60}; do
  if curl -fsS "$API_URL/ready" -o /dev/null 2>/dev/null; then
    echo "Mobile test API is ready."
    exit 0
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "The mobile test API exited during startup." >&2
    exit 1
  fi
  sleep 1
done
echo "The mobile test API did not become ready." >&2
exit 1
