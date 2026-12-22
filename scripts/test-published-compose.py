"""Verify a published frontend build and production Compose layout in a disposable HTTPS deployment."""

import json
import os
from pathlib import Path
import secrets
import socket
import ssl
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

root = Path(__file__).resolve().parents[1]
project = "firelater-package-" + secrets.token_hex(6)
env = {
    **os.environ,
    "BACKEND_IMAGE": os.environ.get("PUBLISHED_BACKEND_IMAGE", "firelater-api:local"),
    "FRONTEND_IMAGE": os.environ.get("PUBLISHED_FRONTEND_IMAGE", "firelater-published-frontend:acceptance"),
    **{key: secrets.token_hex(32) for key in ("POSTGRES_PASSWORD", "REDIS_PASSWORD", "JWT_SECRET", "ENCRYPTION_KEY")},
}
# Avoid inheriting host-level destinations or sending notifications during acceptance.
for key in ("SENDGRID_API_KEY", "TEAMS_DEFAULT_WEBHOOK_URL", "SLACK_DEFAULT_WEBHOOK_URL", "SLACK_WEBHOOK_URL"):
    env.pop(key, None)

with tempfile.TemporaryDirectory(prefix=project) as temp:
    fixture = Path(temp)
    with socket.socket() as allocator:
        allocator.bind(("127.0.0.1", 0))
        public_port = allocator.getsockname()[1]
    origin = f"https://workspace.firelater.test:{public_port}"
    env.update(APP_BASE_URL=origin, API_URL=origin, CORS_ORIGIN=origin)
    certificate, key = fixture / "proxy.crt", fixture / "proxy.key"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=workspace.firelater.test", "-addext", "subjectAltName=DNS:workspace.firelater.test,IP:127.0.0.1",
                    "-keyout", key, "-out", certificate], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, check=True)
    config = fixture / "nginx.conf"
    config.write_text((root / "nginx/nginx.conf").read_text().replace("listen 80;", """listen 443 ssl;
        ssl_certificate /etc/nginx/certs/proxy.crt;
        ssl_certificate_key /etc/nginx/certs/proxy.key;"""))
    override = fixture / "ports.yml"
    # Published installations may already be running. Isolate every name, volume and host port.
    override.write_text("""services:
  postgres: {container_name: !reset null}
  redis: {container_name: !reset null}
  backend: {container_name: !reset null, ports: !reset []}
  frontend: {container_name: !reset null, ports: !reset []}
  nginx: {container_name: !reset null, ports: !override ["127.0.0.1:PUBLIC_PORT:443"]}
""".replace("PUBLIC_PORT",str(public_port)))
    env.update(NGINX_CERTS_DIR=temp, NGINX_CONFIG=str(config))
    cmd = [
        "docker", "compose", "-p", project, "-f", str(root / "docker-compose.prod.yml"),
        "-f", str(override), "--profile", "with-nginx",
    ]

    def compose(*args, **kwargs):
        return subprocess.run([*cmd, *args], cwd=root, env=env, check=True, **kwargs)

    try:
        compose("up", "-d", "--wait", "--wait-timeout", "180")
        port = compose("port", "nginx", "443", capture_output=True, text=True).stdout.strip()
        base = "https://" + port
        trust = ssl.create_default_context(cafile=certificate)

        def call(path, payload=None, headers=None):
            req = urllib.request.Request(base + path, headers=headers or {})
            if payload is not None:
                req.add_header("Content-Type", "application/json")
                req.data = json.dumps(payload).encode()
            with urllib.request.urlopen(req, timeout=15, context=trust) as res:
                return res.read()

        for attempt in range(25):
            try:
                if json.loads(call("/ready")):
                    break
            except (urllib.error.URLError, OSError):
                if attempt == 24:
                    raise
                time.sleep(1)
        # The published web container also forwards requests when operators use their own TLS proxy.
        compose("exec", "-T", "frontend", "node", "-e", """
          (async () => {
            for (const [path,status] of [['/ready',200],['/v1/issues',401],['/csrf-token',200]]) {
              const response=await fetch('http://127.0.0.1:3000'+path);
              if (response.status !== status) throw Error(path+' returned '+response.status);
            }
          })().catch(error=>{console.error(error.message);process.exitCode=1});
        """)
        assert b"FireLater" in call("/login")
        assert json.loads(call("/ready"))
        password = secrets.token_hex(24) + "Aa1!"
        account = json.loads(call("/v1/auth/register", {
            "tenantSlug": "package-test", "tenantName": "Package test", "adminName": "Test owner",
            "adminEmail": "owner@example.test", "adminPassword": password,
        }))
        headers = {"Authorization": "Bearer " + account["accessToken"]}
        record = json.loads(call("/v1/issues", {"title": "Packaged image acceptance"}, headers))
        boundary = secrets.token_hex(16)
        content = b"Verified after backend replacement"
        upload = urllib.request.Request(
            base + "/v1/attachments/issue/" + record["id"],
            data=(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="handoff.txt"\r\n'
                  'Content-Type: text/plain\r\n\r\n').encode() + content + f"\r\n--{boundary}--\r\n".encode(),
            headers={**headers, "Content-Type": "multipart/form-data; boundary=" + boundary},
        )
        with urllib.request.urlopen(upload, timeout=15, context=trust) as res:
            attachment = json.load(res)
        compose("up", "-d", "--force-recreate", "--no-deps", "--wait", "backend")
        for attempt in range(15):
            try:
                call("/ready")
                break
            except urllib.error.HTTPError as error:
                if error.code not in (502, 503, 504) or attempt == 14:
                    raise
                time.sleep(1)
        assert call("/v1/attachments/file/" + attachment["id"] + "/download", headers=headers) == content
        assert json.loads(call("/v1/issues/" + record["id"], headers=headers))["title"] == record["title"]
        subprocess.run(["node", "scripts/published-browser.mjs"], cwd=root / "backend",
                       env={**os.environ, "PUBLISHED_WEB_ORIGIN": origin, "PUBLISHED_FIXTURE_PASSWORD": password}, check=True)
        print("Published-image migration, web, proxy, authenticated API and attachment recovery after backend recreation passed.")
    finally:
        compose("down", "--volumes", "--remove-orphans", "--timeout", "3")
