"""Start an isolated loopback FireLater stack. Preserve database and credentials across restarts."""
import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.request
import fcntl

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / ".firelater"
API_PORT, WEB_PORT, PG_PORT, REDIS_PORT = 3001, 3000, 55432, 56379
PG_BIN = os.environ.get("PG_BIN") or (Path(shutil.which("pg_ctl")).parent if shutil.which("pg_ctl") else None)
if not PG_BIN and shutil.which("brew"):
    for version in ["18", "17", "16", "15"]:
        directory = Path(shutil.which("brew")).parent.parent / "opt" / f"postgresql@{version}" / "bin"
        if (directory / "pg_ctl").exists():
            PG_BIN = directory
            break

def run(args, **kwargs):
    return subprocess.run([str(a) for a in args], check=True, **kwargs)

def wait_ready(check, label, timeout=90):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        try:
            if check():
                return
        except (OSError, ValueError):
            pass
        time.sleep(.4)
    raise RuntimeError(f"{label} did not become ready. See logs in {STATE}.")

def request_ok(url):
    with urllib.request.urlopen(url, timeout=3) as response:
        return response.status == 200

def stamp(pid):
    status = subprocess.run(["ps", "-p", str(pid), "-o", "lstart="], capture_output=True, text=True)
    return status.stdout.strip()

def pid_for(name):
    path = STATE / f"{name}.pid.json"
    if path.exists():
        pid, started = json.loads(path.read_text())
        if started and stamp(pid) == started:
            return pid
    return None

def assert_free(port):
    with socket.socket() as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind(("127.0.0.1", port))
        except OSError:
            raise RuntimeError(f"Port {port} is already in use by another service.") from None

def launch(name, args, cwd, env, port):
    if pid_for(name):
        return
    assert_free(port)
    with (STATE / f"{name}.log").open("ab") as logs:
        proc = subprocess.Popen([str(a) for a in args], cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                stdout=logs, stderr=logs, start_new_session=True)
    (STATE / f"{name}.pid.json").write_text(json.dumps([proc.pid, stamp(proc.pid)]))

def config():
    file = STATE / "secrets.json"
    if not file.exists():
        file.write_text(json.dumps({k: secrets.token_hex(32) for k in ["database", "redis", "jwt", "encryption", "admin"]}))
    return json.loads(file.read_text())

def infrastructure(keys):
    if not PG_BIN or not shutil.which("redis-server"):
        raise RuntimeError("Install PostgreSQL 15+ and Redis, or run ./docker-start.sh. Set PG_BIN if needed.")
    binpath = Path(PG_BIN)
    data = STATE / "postgres"
    if not (data / "PG_VERSION").exists():
        run([binpath / "initdb", "-D", data, "-U", "firelater", "--encoding=UTF8", "--locale=C",
             "--auth-local=scram-sha-256", "--auth-host=scram-sha-256", "--pwfile=/dev/stdin"],
            input=keys["database"]+"\n", text=True, stdout=subprocess.DEVNULL)
    if subprocess.run([binpath / "pg_ctl", "-D", data, "status"], stdout=subprocess.DEVNULL).returncode != 0:
        assert_free(PG_PORT)
        run([binpath / "pg_ctl", "-D", data, "-l", STATE / "postgres.log", "-o",
             f"-h 127.0.0.1 -p {PG_PORT} -k '{STATE}'", "-w", "start"])
    redis_dir = STATE / "redis"
    redis_dir.mkdir(exist_ok=True)
    redis_conf = STATE / "redis.conf"
    redis_conf.write_text(f'bind 127.0.0.1\nport {REDIS_PORT}\nrequirepass {keys["redis"]}\n'
                          f'dir "{redis_dir}"\nappendonly yes\nmaxmemory-policy noeviction\n')
    launch("redis", ["redis-server", redis_conf], STATE, os.environ, REDIS_PORT)
    wait_ready(lambda: subprocess.run(["redis-cli", "-p", str(REDIS_PORT), "ping"],
               env={**os.environ, "REDISCLI_AUTH": keys["redis"]}, capture_output=True).stdout.strip() == b"PONG", "Redis")

def start(args):
    version = subprocess.check_output(["node", "-p", "process.versions.node"], text=True).strip()
    if tuple(map(int, version.split(".")[:2])) < (22, 12):
        raise RuntimeError("FireLater requires Node 22.12 or newer. Node 24 LTS is recommended.")
    keys = config()
    infrastructure(keys)
    env = {**os.environ, "DATABASE_URL": f"postgres://firelater:{keys['database']}@127.0.0.1:{PG_PORT}/postgres",
           "REDIS_URL": f"redis://:{keys['redis']}@127.0.0.1:{REDIS_PORT}", "JWT_SECRET": keys["jwt"],
           "ENCRYPTION_KEY": keys["encryption"], "HOST": "127.0.0.1", "PORT": str(API_PORT),
           "CORS_ORIGIN": f"http://localhost:{WEB_PORT},http://127.0.0.1:{WEB_PORT}",
           "APP_BASE_URL": f"http://localhost:{WEB_PORT}", "API_URL": f"http://localhost:{API_PORT}", "NODE_ENV": "development",
           "NEXT_PUBLIC_API_URL": f"http://localhost:{API_PORT}", "NEXT_TELEMETRY_DISABLED": "1"}
    # Keep all services on loopback. Sample account credentials are written to an owner-only file.
    if args.infra_only:
        return
    for name in ("backend", "frontend"):
        if not (ROOT / name / "node_modules" / ".bin" / ("tsx" if name == "backend" else "next")).exists():
            run(["npm", "ci", "--include=dev"], cwd=ROOT / name)
    backend, frontend = ROOT / "backend", ROOT / "frontend"
    run(["npm", "run", "migrate"], cwd=backend, env=env)
    run([backend / "node_modules/.bin/tsx", "scripts/seed-workspace.ts"], cwd=backend,
        env={**env, "LOCAL_WORKSPACE_PASSWORD": keys["admin"]})
    (STATE / "workspace-login.txt").write_text("Organization: northstar\nEmail: operator@northstar.example\nPassword: "+keys["admin"]+"\n")
    if args.production_build:
        run(["npm", "run", "build"], cwd=backend, env=env)
        run(["npm", "run", "build"], cwd=frontend, env={**env, "NODE_ENV": "production"})
        stop_servers(("web", "api"))
    production = args.production_build
    backend_cmd = ["node", "dist/index.js"] if production else [backend / "node_modules/.bin/tsx", "watch", "src/index.ts"]
    api_env = {**env, "NODE_ENV": "production", "DISABLE_SECURE_COOKIES": "true"} if production else env
    launch("api", backend_cmd, backend, api_env, API_PORT)
    wait_ready(lambda: request_ok(f"http://127.0.0.1:{API_PORT}/ready"), "API")
    launch("web", ["node", frontend / "node_modules/next/dist/bin/next", "start" if production else "dev",
                   "-H", "127.0.0.1", "-p", str(WEB_PORT)], frontend,
           {**env, "NODE_ENV": "production" if production else "development"}, WEB_PORT)
    wait_ready(lambda: request_ok(f"http://127.0.0.1:{WEB_PORT}/login"), "Web")
    print(f"FireLater is running at http://localhost:{WEB_PORT}\nSample workspace credentials: {STATE / 'workspace-login.txt'}")

def stop_servers(names):
    for name in names:
        pid = pid_for(name)
        if pid:
            os.killpg(pid, signal.SIGTERM)
            try:
                wait_ready(lambda: not pid_for(name), name+" shutdown", timeout=8 if name == "web" else 30)
            except RuntimeError:
                # Next's HTTP server may drain long-lived browser connections after closing its listener.
                if name != "web" or pid_for(name) != pid or os.getpgid(pid) != pid:
                    raise
                os.killpg(pid, signal.SIGKILL)
                wait_ready(lambda: not pid_for(name), name+" shutdown", timeout=5)
        (STATE / f"{name}.pid.json").unlink(missing_ok=True)
def stop():
    stop_servers(("web", "api", "redis"))
    data = STATE / "postgres"
    if PG_BIN and (data / "postmaster.pid").exists():
        run([Path(PG_BIN) / "pg_ctl", "-D", data, "-m", "fast", "-w", "stop"])

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["start", "stop"])
    parser.add_argument("--infra-only", action="store_true")
    parser.add_argument("--production-build", action="store_true", help="Build and serve the release bundles")
    args = parser.parse_args()
    os.umask(0o077)
    STATE.mkdir(mode=0o700, exist_ok=True)
    with (STATE / "launcher.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            start(args) if args.action == "start" else stop()
        except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
            sys.exit(str(error))
