#!/bin/sh
set -eu
cat > /tmp/sentinel.conf <<CONF
port 26379
bind 0.0.0.0
protected-mode no
sentinel resolve-hostnames yes
sentinel monitor firelater cache 6379 2
sentinel auth-pass firelater $REDIS_PASSWORD
sentinel down-after-milliseconds firelater 1500
sentinel failover-timeout firelater 10000
CONF
exec redis-sentinel /tmp/sentinel.conf
