"""Run release acceptance against a fresh PostgreSQL database and private Redis."""

import argparse
import os
from pathlib import Path
import secrets
import socket
import shutil
import subprocess
import sys
import tempfile
import signal

from verify_recovery import verify_recovery
from local import PG_BIN, PG_PORT, ROOT, STATE, config, infrastructure, request_ok, wait_ready


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def check(args, cwd, env):
    subprocess.run(args, cwd=cwd, env=env, check=True)


def stop(process):
    if process and process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def main(stage, compiled):
    os.umask(0o077)
    STATE.mkdir(mode=0o700, exist_ok=True)
    keys = config()
    infrastructure(keys)
    database = "acceptance_" + secrets.token_hex(8)
    pg_env = {
        **os.environ,
        "PGPASSWORD": keys["database"],
        "PGHOST": "127.0.0.1",
        "PGPORT": str(PG_PORT),
        "PGUSER": "firelater",
        "PGDATABASE": "postgres",
    }
    pg = Path(PG_BIN)
    backend = ROOT / "backend"
    check([pg / "createdb", database], ROOT, pg_env)
    redis_process = api = web = None
    try:
        with tempfile.TemporaryDirectory(prefix="acceptance-", dir=STATE) as tmp:
            temp = Path(tmp)
            ports = set()
            while len(ports) < 4:
                ports.add(free_port())
            redis_port, api_port, web_port, idp_port = ports
            redis_key = secrets.token_hex(24)
            db_url = f"postgres://firelater:{keys['database']}@127.0.0.1:{PG_PORT}/{database}"
            redis_url = f"redis://:{redis_key}@127.0.0.1:{redis_port}/0"
            base_url = f"http://127.0.0.1:{api_port}"
            env = {
                **pg_env,
                "DATABASE_URL": db_url,
                "REDIS_URL": redis_url,
                "JWT_SECRET": secrets.token_hex(32),
                "ENCRYPTION_KEY": secrets.token_hex(32),
                "RELEASE_TEST_DATABASE_URL": db_url,
                "RELEASE_TEST_REDIS_URL": redis_url,
                "ONCALL_IT_DATABASE_URL": db_url,
                "ONCALL_IT_REDIS_URL": redis_url,
                "AUDIT_DB_TEST_URL": db_url,
                "AUTH_DB_TEST_URL": db_url,
                "SSO_IT_DATABASE_URL": db_url,
                "SSO_IT_REDIS_URL": redis_url,
                "API_BASE_URL": base_url,
                "API_URL": base_url,
                "HOST": "127.0.0.1",
                "CORS_ORIGIN": f"http://127.0.0.1:{web_port}",
                "APP_BASE_URL": f"http://127.0.0.1:{web_port}",
                "SSO_TRUSTED_IDP_ORIGINS": f"http://127.0.0.1:{idp_port}",
                "FIXTURE_IDP_PORT": str(idp_port),
                "LOCAL_STORAGE_DIR": str(temp / "uploads"),
                "PORT": str(api_port),
                "NODE_ENV": "test",
                "LOG_LEVEL": os.environ.get("QA_LOG_LEVEL", "error"),
                "PLAYWRIGHT_HTML_OPEN": "never",
                "PLAYWRIGHT_OUTPUT_DIR": str(temp / "playwright-results"),
            }
            # Delivery tests use local fixtures. Keep the acceptance environment independent of live connections.
            for name in (
                "SENDGRID_API_KEY",
                "SLACK_DEFAULT_WEBHOOK_URL",
                "TEAMS_DEFAULT_WEBHOOK_URL",
                "S3_ACCESS_KEY",
                "S3_SECRET_KEY",
                "S3_BUCKET",
            ):
                env.pop(name, None)
            conf = temp / "redis.conf"
            conf.write_text(
                f'bind 127.0.0.1\nport {redis_port}\nrequirepass {redis_key}\nsave ""\nappendonly no\n'
            )
            with (temp / "redis.log").open("w") as log:
                redis_process = subprocess.Popen(["redis-server", conf], cwd=temp, stdout=log, stderr=log)
            wait_ready(
                lambda: (
                    subprocess.run(
                        ["redis-cli", "-p", str(redis_port), "ping"],
                        env={**env, "REDISCLI_AUTH": redis_key},
                        capture_output=True,
                    ).stdout.strip()
                    == b"PONG"
                ),
                "QA Redis",
            )
            check(["npm", "run", "migrate"], backend, env)
            if stage in ("coverage", "performance"):
                # Every database suite's variable, so none of them skips itself.
                suite_env = {
                    **env,
                    **{
                        name: db_url
                        for name in ("APPROVAL_IT_DATABASE_URL", "AUTH_DB_TEST_URL")
                    },
                }
                # These configure a running server, not the Vitest suites.
                for name in ("API_BASE_URL", "API_URL", "HOST", "PORT", "LOG_LEVEL"):
                    suite_env.pop(name, None)
                script = "test:coverage" if stage == "coverage" else "test:perf"
                check(["npm", "run", script], backend, suite_env)
            if stage in ("all", "database"):
                specs = sorted(
                    str(path.relative_to(backend)) for path in (backend / "tests").rglob("*.db.test.ts")
                )
                specs.extend(
                    "tests/" + name + ".test.ts"
                    for name in [
                        "integration/oncall-alerts",
                        "integration/sla-business-hours",
                        "integration/request-approval-race",
                        "unit/asset-batch-loading",
                        "unit/asset-batch-queries",
                        "unit/performance-indexes",
                    ]
                )
                if stage == "database" and os.environ.get("QA_DATABASE_MATCH"):
                    specs = [spec for spec in specs if os.environ["QA_DATABASE_MATCH"] in spec]
                    if not specs:
                        raise ValueError("No database tests matched QA_DATABASE_MATCH")
                check(["npx", "vitest", "run", "--no-file-parallelism", *specs], backend, env)
            if stage in ("all", "http", "browser", "recovery", "capacity"):
                log_tag = stage + "-" + (os.environ.get("QA_BROWSER_MATCH") or "full").replace("/", "_")
                runtime_env = env
                api_command = ["node", "--import", "tsx", "src/index.ts"]
                if compiled:
                    log_tag += "-compiled"
                    output = temp / "compiled-api"
                    check(["npm", "run", "build", "--", "--outDir", output], backend, env)
                    (temp / "node_modules").symlink_to(backend / "node_modules", target_is_directory=True)
                    api_command = ["node", output / "index.js"]
                    runtime_env = {**env, "NODE_ENV": "production", "DISABLE_SECURE_COOKIES": "true"}
                with (STATE / ("acceptance-api-" + log_tag + ".log")).open("w") as log:
                    api = subprocess.Popen(api_command, cwd=backend, env=runtime_env, stdout=log, stderr=log)
                wait_ready(lambda: request_ok(base_url + "/ready"), "QA API")
                if stage == "capacity":
                    check(["node", "scripts/capacity-sample.mjs"], backend, env)
                if stage in ("all", "recovery"):
                    verify_recovery(base_url, database, pg, pg_env, temp)
                if stage in ("all", "http"):
                    check(
                        ["npx", "playwright", "test", "--project=api", "--workers=1", "--reporter=list"],
                        backend,
                        env,
                    )
                if stage in ("all", "browser"):
                    # An isolated Next project keeps development and release build artifacts on the live app untouched.
                    ui = temp / "web"
                    shutil.copytree(
                        ROOT / "frontend",
                        ui,
                        ignore=shutil.ignore_patterns(
                            "node_modules",
                            ".next",
                            "*.tsbuildinfo",
                            ".env*",
                            "coverage",
                            "test-results",
                            "playwright-report",
                            ".git",
                        ),
                    )
                    web_env = {
                        **env,
                        "NEXT_PUBLIC_API_URL": base_url,
                        "NEXT_TELEMETRY_DISABLED": "1",
                        "NODE_ENV": "production" if compiled else "development",
                    }
                    if compiled:
                        # Turbopack resolves its dependencies within the project root. Hard links keep this copy isolated and small.
                        shutil.copytree(
                            ROOT / "frontend/node_modules",
                            ui / "node_modules",
                            symlinks=True,
                            copy_function=os.link,
                            ignore=shutil.ignore_patterns(".cache"),
                        )
                        check(["npm", "run", "build"], ui, web_env)
                        command = ["start"]
                    else:
                        (ui / "node_modules").symlink_to(
                            ROOT / "frontend/node_modules", target_is_directory=True
                        )
                        command = ["dev", "--webpack"]
                    with (STATE / ("acceptance-web-" + log_tag + ".log")).open("w") as log:
                        web = subprocess.Popen(
                            [
                                "node",
                                ui / "node_modules/next/dist/bin/next",
                                *command,
                                "-H",
                                "127.0.0.1",
                                "-p",
                                str(web_port),
                            ],
                            cwd=ui,
                            env=web_env,
                            stdout=log,
                            stderr=log,
                            start_new_session=True,
                        )
                    web_url = f"http://127.0.0.1:{web_port}"
                    try:
                        wait_ready(lambda: request_ok(web_url + "/login"), "QA web")
                        selector = (
                            ["--grep", os.environ["QA_BROWSER_MATCH"]]
                            if os.environ.get("QA_BROWSER_MATCH")
                            else []
                        )
                        check(
                            [
                                "npx",
                                "playwright",
                                "test",
                                "--project=browser",
                                "--workers=1",
                                "--reporter=list",
                                *selector,
                            ],
                            backend,
                            {**env, "WEB_BASE_URL": web_url},
                        )
                    finally:
                        if web.poll() is None:
                            os.killpg(web.pid, signal.SIGTERM)
                            try:
                                web.wait(timeout=6)
                            except subprocess.TimeoutExpired:
                                os.killpg(web.pid, signal.SIGKILL)
                                web.wait()
    finally:
        stop(api)
        stop(redis_process)
        check([pg / "dropdb", "--force", database], ROOT, pg_env)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "stage",
        choices=["all", "database", "http", "browser", "recovery", "capacity", "coverage", "performance"],
        nargs="?",
        default="all",
    )
    parser.add_argument(
        "--compiled", action="store_true", help="Build and exercise the production API and web bundles."
    )
    args = parser.parse_args()
    try:
        main(args.stage, args.compiled)
    except (RuntimeError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
