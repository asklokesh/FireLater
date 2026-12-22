#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
compose=(docker compose)
if [[ -f .firelater/docker-keys.env ]]; then compose+=(--env-file .firelater/docker-keys.env); fi
overrides=.env.docker
if [[ -f .firelater/compose-local.env ]]; then overrides=.firelater/compose-local.env; fi
if [[ -f "$overrides" ]]; then compose+=(--env-file "$overrides"); fi
"${compose[@]}" stop
