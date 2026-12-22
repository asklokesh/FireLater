"""Exercise a disposable native release database and measure representative local reads."""

from concurrent.futures import ThreadPoolExecutor
import json
import math
import secrets
import subprocess
import time
from urllib.request import Request, urlopen


def verify_recovery(base_url, database, pg, pg_env, folder):
    def call(path, body=None, token=None):
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        data = json.dumps(body).encode() if body is not None else None
        with urlopen(Request(base_url + path, data=data, headers=headers), timeout=15) as response:
            return json.load(response)

    suffix = secrets.token_hex(6)
    slug = "drill-" + suffix
    account = call(
        "/v1/auth/register",
        {
            "tenantSlug": slug,
            "tenantName": "Recovery exercise",
            "adminName": "Fixture operator",
            "adminEmail": "operator@example.test",
            "adminPassword": secrets.token_hex(24) + "Aa1!",
        },
    )
    token, user = account["accessToken"], account["user"]["id"]
    marker = "Recovery exercise " + suffix
    created = call("/v1/issues", {"title": marker, "assignedTo": user}, token)
    issue_id = created.get("issue", created)["id"]
    # Keep this representative read sample within the normal account rate limit.
    routes = [
        "/v1/issues?limit=10",
        "/v1/issues/" + issue_id,
        "/v1/my-work",
        "/v1/reports/dashboard/overview",
    ]

    def read(index):
        start = time.perf_counter()
        call(routes[index % len(routes)], token=token)
        return time.perf_counter() - start

    for route in routes:
        call(route, token=token)
    samples = 160
    start = time.perf_counter()
    with ThreadPoolExecutor(max_workers=16) as executor:
        durations = sorted(executor.map(read, range(samples)))
    elapsed = time.perf_counter() - start
    print(
        f"Local reads: {samples}/{samples} successful at 16 concurrent workers, "
        f"{samples / elapsed:.1f} requests/s, p95 {durations[math.ceil(0.95 * samples) - 1] * 1000:.1f} ms.",
        flush=True,
    )

    archive = folder / "restore-fixture.dump"
    destination = "restore_" + secrets.token_hex(8)

    def command(*args):
        subprocess.run([str(a) for a in args], env=pg_env, check=True)

    command(pg / "pg_dump", "--format=custom", "--no-owner", "--file", archive, database)
    command(pg / "createdb", "--template=template0", destination)
    try:
        command(pg / "pg_restore", "--exit-on-error", "--no-owner", "--dbname", destination, archive)
        schema = "tenant_drill_" + suffix

        def snapshot(db):
            sql = (
                f"SELECT u.email,i.title,i.assigned_to,(SELECT count(*) FROM public.migrations) "
                f"FROM {schema}.issues i JOIN {schema}.users u ON u.id=i.assigned_to "
                f"WHERE i.id='{issue_id}'"
            )
            return subprocess.check_output(
                [pg / "psql", "-XAt", "-v", "ON_ERROR_STOP=1", "--dbname", db, "-c", sql],
                env=pg_env,
                text=True,
            ).strip()

        original = snapshot(database)
        if (
            not original.startswith(f"operator@example.test|{marker}|{user}|")
            or snapshot(destination) != original
        ):
            raise RuntimeError("The restored database differs from the source workspace.")
        print(
            "Recovery: fresh database restored; migration count, tenant user, issue data and assignment verified.",
            flush=True,
        )
    finally:
        command(pg / "dropdb", "--force", destination)
