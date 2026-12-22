#!/bin/sh
set -eu
# Monitor by address: a stopped container loses its DNS name.
primary=$(getent hosts cache | awk '{print $1; exit}')
[ -n "$primary" ]
cat > /tmp/sentinel.conf <<CONF
port 26379
bind 0.0.0.0
protected-mode no
sentinel resolve-hostnames yes
sentinel monitor firelater $primary 6379 2
sentinel auth-pass firelater $REDIS_PASSWORD
sentinel down-after-milliseconds firelater 1500
sentinel failover-timeout firelater 10000
CONF
exec redis-sentinel /tmp/sentinel.conf
