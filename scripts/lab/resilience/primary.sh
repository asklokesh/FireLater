#!/bin/sh
set -eu
echo 'host replication firelater all scram-sha-256' >> "$PGDATA/pg_hba.conf"
