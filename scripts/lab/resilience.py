#!/usr/bin/env python3
"""Rehearse component failure and recovery only inside a fresh disposable Docker project."""

import contextlib
import hashlib
import http.client
import json
import os
import re
import secrets
import signal
import subprocess
import sys
import tempfile
import time
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = Path(__file__).resolve().parent / "resilience" / "compose.yml"
STATE = ROOT / ".firelater"
S3_SCRIPT = """
import { S3Client,GetObjectCommand,PutObjectCommand,HeadObjectCommand } from '@aws-sdk/client-s3';
const [mode,host,key]=process.argv.slice(1);
const s3=new S3Client({endpoint:'http://'+host+':8333',region:'us-east-1',forcePathStyle:true,
 credentials:{accessKeyId:process.env.S3_ACCESS_KEY,secretAccessKey:process.env.S3_SECRET_KEY}});
const input={Bucket:process.env.S3_BUCKET,Key:key};
if(mode==='backup') {
 const object=await s3.send(new GetObjectCommand(input));process.stdout.write(await object.Body.transformToByteArray());
} else if(mode==='absent'){
 try {await s3.send(new HeadObjectCommand(input));process.exitCode=2;}catch(error){if(error.$metadata?.httpStatusCode!==404)throw error;}
} else {
 const parts=[];for await(const item of process.stdin)parts.push(item);
 await s3.send(new PutObjectCommand({...input,Body:Buffer.concat(parts),ContentType:'text/plain'}));
}
"""
CREDENTIAL_SCRIPT = """
import {createHash} from 'node:crypto';
import {getCredential} from './dist/services/assistant/settings.js';
import {pool} from './dist/config/database.js';
try {const c=await getCredential({tenantId:process.argv[1],userId:process.argv[2]});
 process.stdout.write(createHash('sha256').update(c.apiKey).digest('hex'));}catch{process.exitCode=2;}finally{await pool.end();}
"""


class HttpFailure(RuntimeError):
    def __init__(self, method, path, response, raw, expected):
        self.status = response.status
        self.replica = response.getheader("X-Lab-Replica")
        self.refused = response.getheader("X-Lab-Admission") == "no-replica"
        self.code = None
        try:
            parsed = json.loads(raw)
            code = parsed.get("code") if isinstance(parsed, dict) else None
            if isinstance(code, str) and re.fullmatch(r"[A-Z_]{1,64}", code):
                self.code = code
        except (ValueError, UnicodeError):
            pass
        origin = self.replica or ("router/no-ready-replica" if self.refused else "router")
        super().__init__(f"{method} {path} returned HTTP {self.status} from {origin} ({self.code or 'no application code'}), expected {expected}")


class Lab:
    def __init__(self):
        self.project = "firelater-dr-" + secrets.token_hex(6)
        self.env = {
            **os.environ,
            "LAB_SECRET": secrets.token_hex(32),
            "LAB_JWT_SECRET": secrets.token_hex(32),
            "LAB_ENCRYPTION_KEY": secrets.token_hex(32),
        }
        self.env.pop("COMPOSE_PROJECT_NAME", None)
        self.cmd = ["docker", "compose", "-p", self.project, "-f", str(FIXTURE)]
        self.secrets = [
            self.env[k] for k in ("LAB_SECRET", "LAB_JWT_SECRET", "LAB_ENCRYPTION_KEY")
        ]
        self.port = 0
        self.token = ""
        self.records = []
        self.evidence = {}
        self.started = time.monotonic()

    def compose(self, *args, data=None, timeout=110, check=True):
        result = subprocess.run(
            self.cmd + list(args),
            input=data,
            capture_output=True,
            check=False,
            timeout=timeout,
            env=self.env,
        )
        if check and result.returncode:
            msg = (
                result.stderr.decode(errors="replace")[-2200:]
                or result.stdout.decode(errors="replace")[-1100:]
            )
            for key in self.secrets:
                msg = msg.replace(key, "[redacted]")
            raise RuntimeError("Docker Compose " + args[0] + " failed. " + msg.strip())
        return result

    def run(self, service, *args, **kwargs):
        return self.compose("exec", "-T", service, *args, **kwargs)

    def sql(self, service, sql):
        return (
            self.run(
                service,
                "psql",
                "-XAtq",
                "-v",
                "ON_ERROR_STOP=1",
                "-U",
                "firelater",
                "-d",
                "firelater",
                "-c",
                sql,
                timeout=7,
            )
            .stdout.decode()
            .strip()
        )

    def redis(self, service, *args):
        return (
            self.run(
                service,
                "sh",
                "-ec",
                'REDISCLI_AUTH="$LAB_CACHE_KEY" exec redis-cli --raw "$@"',
                "sh",
                *args,
                timeout=7,
            )
            .stdout.decode()
            .strip()
        )

    def http(
        self,
        method,
        path,
        data=None,
        content_type="application/json",
        expected=200,
        decode=True,
    ):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=12)
        body = (
            data
            if isinstance(data, bytes)
            else (json.dumps(data).encode() if data is not None else None)
        )
        headers = {"Content-Type": content_type} if body is not None else {}
        if self.token:
            headers["Authorization"] = "Bearer " + self.token
        try:
            c.request(method, path, body=body, headers=headers)
            response = c.getresponse()
            raw = response.read()
            if response.status != expected:
                raise HttpFailure(method, path, response, raw, expected)
            return (json.loads(raw) if decode else raw), response.getheader(
                "X-Lab-Replica"
            )
        except (OSError, http.client.HTTPException) as err:
            raise RuntimeError(f"{method} {path}: {type(err).__name__}") from err
        finally:
            c.close()

    def wait(self, name, fn, timeout=75):
        end = time.monotonic() + timeout
        last = None
        while time.monotonic() < end:
            try:
                result = fn()
                if result:
                    return result
            except (
                RuntimeError,
                OSError,
                subprocess.TimeoutExpired,
                http.client.HTTPException,
            ) as e:
                last = e
            time.sleep(0.35)
        raise RuntimeError(
            f"Timed out waiting for {name}" + (f" ({last})" if last else "")
        )

    @contextlib.contextmanager
    def step(self, name):
        start = time.monotonic()
        print(name, flush=True)
        yield
        self.records.append(
            {"step": name, "seconds": round(time.monotonic() - start, 3)}
        )

    def record(self, status, error=None):
        result = {
            "project": self.project,
            "recorded_at": datetime.now(UTC).isoformat(),
            "status": status,
            "elapsed_seconds": round(time.monotonic() - self.started, 3),
            "steps": self.records,
            "evidence": self.evidence,
        }
        if error:
            result["error"] = error
        path = STATE / (
            "resilience-" + self.project.removeprefix("firelater-dr-") + ".json"
        )
        path.write_text(json.dumps(result, indent=2) + "\n")
        print(f"{status}: {path}", flush=True)

    def assert_no_project_resources(self):
        for resource in ["container", "network", "volume"]:
            args = [
                "docker",
                resource,
                "ls",
                "-q",
                "--filter",
                "label=com.docker.compose.project=" + self.project,
            ]
            if resource == "container":
                args.append("-a")
            found = subprocess.run(
                args,
                capture_output=True,
                check=True,
                timeout=10,
            )
            if found.stdout.strip():
                raise RuntimeError(
                    "Existing Docker " + resource + " for " + self.project
                )

    def pin_api_image(self):
        tag = self.env.get("LAB_API_IMAGE", "firelater-api:local")
        inspected = subprocess.run(
            ["docker", "image", "inspect", "--format", "{{.Id}}", tag],
            capture_output=True, text=True, check=True, timeout=10,
        )
        image_id = inspected.stdout.strip()
        if not re.fullmatch(r"sha256:[a-f0-9]{64}", image_id):
            raise RuntimeError("Could not identify the local backend image.")
        # Recreating the surviving replica must use the same software as the
        # migration container even when the original image tag is rebuilt.
        self.env["LAB_API_IMAGE"] = image_id
        self.evidence["api_image_id"] = image_id

    def fault_stop(self, service):
        self.compose("stop", "-t", "3", service)
        rows = (
            self.compose("ps", "-a", "--format", "{{.State}}", service)
            .stdout.decode()
            .strip()
        )
        if rows != "exited":
            raise RuntimeError("Could not verify fencing of " + service)

    def smoke_write(self, stage, title, schema, database):
        """Prove exactly one row via the API and the current fenced DB primary."""
        escaped_title = title.replace("'", "''")
        query = f"SELECT id FROM {schema}.issues WHERE title='{escaped_title}' ORDER BY id"
        deadline = time.monotonic() + 75
        attempts = 0
        transient = []

        def recorded():
            ids = self.sql(database, query).splitlines()
            if len(ids) > 1:
                raise RuntimeError(f"{stage} committed {len(ids)} issues for one probe")
            return ids[0] if ids else None

        def ready():
            return self.http("GET", "/ready")[0].get("status") == "ok"

        # Only the lab router can explicitly establish that a POST was never sent
        # to an application replica. Never replay a forwarded or ambiguous write.
        key = None
        while key is None:
            self.wait("ready API for " + stage, ready, timeout=max(1, deadline - time.monotonic()))
            attempts += 1
            try:
                result, _ = self.http("POST", "/v1/issues", {"title": title}, expected=201)
                key = result.get("issue", result)["id"]
            except HttpFailure as error:
                if error.status != 503:
                    raise
                transient.append(str(error))
                if error.refused:
                    if time.monotonic() >= deadline:
                        raise
                    continue
                try:
                    key = self.wait("committed outcome for " + stage, recorded, timeout=10)
                except RuntimeError as lookup_error:
                    raise error from lookup_error
            except RuntimeError as error:
                transient.append(str(error))
                key = self.wait("outcome of disconnected write for " + stage, recorded, timeout=10)

        def readable():
            read, _ = self.http("GET", "/v1/issues/" + key)
            return read.get("issue", read).get("title") == title

        self.wait("API read after write for " + stage, readable)
        if recorded() != key:
            raise RuntimeError(f"{stage} did not persist the API's issue ID on the current database primary")
        self.evidence.setdefault("write_probes", {})[stage] = {
            "attempts": attempts, "persisted_rows": 1, "verified_via_api": True,
            "transient_responses": transient[:10],
        }
        return key

    def exercise(self, private):
        slug = "recovery-" + secrets.token_hex(4)
        schema = "tenant_" + slug.replace("-", "_")
        marker = "mark-" + secrets.token_hex(8)
        attachment = ("Recovery evidence\r\n" + secrets.token_hex(970) + "\n").encode()
        offline = private / "operator-credentials.json"
        offline.write_text(
            json.dumps(
                {k: self.env[k] for k in ["LAB_JWT_SECRET", "LAB_ENCRYPTION_KEY"]}
            )
        )
        with self.step("Start isolated services and prove both API replicas respond"):
            self.compose("up", "-d", "--wait", "--wait-timeout", "165", timeout=205)
            self.port = int(
                self.compose("port", "router", "8080")
                .stdout.decode()
                .strip()
                .rsplit(":", 1)[1]
            )
            seen = set()

            def replicas():
                _, name = self.http("GET", "/ready")
                seen.add(name)
                return seen == {"api-a", "api-b"}

            self.wait("two healthy API replicas", replicas)
            self.evidence["healthy_replicas"] = sorted(seen)
        with self.step(
            "Create a tenant, live issue, attachment and encrypted credential"
        ):
            account, _ = self.http(
                "POST",
                "/v1/auth/register",
                {
                    "tenantSlug": slug,
                    "tenantName": "Resilience exercise",
                    "adminName": "Lab operator",
                    "adminEmail": "operator@example.test",
                    "adminPassword": secrets.token_hex(20) + "Aa1!",
                },
                expected=201,
            )
            self.token = account["accessToken"]
            self.secrets.append(self.token)
            user = account["user"]["id"]
            tenant_id = self.sql(
                "primary", f"SELECT id FROM public.tenants WHERE slug='{slug}'"
            )
            issue = self.smoke_write("seed", "Recovery seed " + marker, schema, "primary")
            boundary = "form" + secrets.token_hex(14)
            body = (
                (
                    f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="proof.txt"\r\n'
                    "Content-Type: text/plain\r\n\r\n"
                ).encode()
                + attachment
                + (f"\r\n--{boundary}--\r\n").encode()
            )
            uploaded, _ = self.http(
                "POST",
                "/v1/attachments/issue/" + issue,
                body,
                "multipart/form-data; boundary=" + boundary,
                200,
            )
            attachment_id = uploaded.get("attachment", uploaded.get("data", uploaded))[
                "id"
            ]
            download = "/v1/attachments/file/" + attachment_id + "/download"
            assert self.http("GET", download, decode=False)[0] == attachment
            key = self.sql(
                "primary",
                f"SELECT storage_key FROM {schema}.attachments WHERE id='{attachment_id}'",
            )
            provider = "sk-lab-" + secrets.token_hex(24)
            self.secrets.append(provider)
            self.http(
                "PUT",
                "/v1/assistant/settings",
                {"provider": "openai", "model": "lab-fixture", "apiKey": provider},
            )
            credential_digest = hashlib.sha256(provider.encode()).hexdigest()

            def credential(check=True):
                return self.run(
                    "api-b",
                    "node",
                    "--input-type=module",
                    "-e",
                    CREDENTIAL_SCRIPT,
                    tenant_id,
                    user,
                    check=check,
                )

            assert credential().stdout.decode() == credential_digest
        with self.step(
            "Back up the S3 object and verify its digest outside both stores"
        ):
            copied = self.run(
                "api-b",
                "node",
                "--input-type=module",
                "-e",
                S3_SCRIPT,
                "backup",
                "objects-a",
                key,
            ).stdout
            assert copied == attachment
            self.evidence["attachment_bytes"] = len(copied)
            self.evidence["attachment_sha256"] = hashlib.sha256(copied).hexdigest()
            backup = private / "object.bin"
            backup.write_bytes(copied)
            self.run(
                "api-b",
                "node",
                "--input-type=module",
                "-e",
                S3_SCRIPT,
                "absent",
                "objects-b",
                key,
            )
        with self.step(
            "Confirm PostgreSQL replay, Redis replication and three voting Sentinels"
        ):
            lsn = self.sql("primary", "SELECT pg_current_wal_lsn()")
            self.wait(
                "standby replay",
                lambda: (
                    self.sql(
                        "standby",
                        f"SELECT pg_is_in_recovery() AND pg_last_wal_replay_lsn()>='{lsn}'::pg_lsn",
                    )
                    == "t"
                ),
            )
            self.wait(
                "replication streaming",
                lambda: (
                    self.sql(
                        "primary",
                        "SELECT count(*) FROM pg_stat_replication WHERE state='streaming'",
                    )
                    == "1"
                ),
            )
            assert self.redis("cache", "SET", marker, marker) == "OK"
            self.wait(
                "Redis replicated marker",
                lambda: self.redis("cache-replica", "GET", marker) == marker,
            )

            def votes():
                return [
                    self.run(
                        s,
                        "redis-cli",
                        "-p",
                        "26379",
                        "--raw",
                        "SENTINEL",
                        "ckquorum",
                        "firelater",
                    )
                    .stdout.decode()
                    .strip()
                    for s in ["sentinel-a", "sentinel-b", "sentinel-c"]
                ]

            self.wait(
                "three healthy Sentinel voters",
                lambda: all("3 usable Sentinels" in x for x in votes()),
            )
        with self.step("Stop one API replica and confirm writes through the survivor"):
            self.fault_stop("api-a")
            self.wait(
                "remaining replica", lambda: self.http("GET", "/ready")[1] == "api-b"
            )
            self.smoke_write("api_replica_loss", "Surviving API " + marker, schema, "primary")
        with self.step(
            "Fence the PostgreSQL primary, promote its streaming standby and commit a write"
        ):
            lsn = self.sql("primary", "SELECT pg_current_wal_lsn()")
            self.wait(
                "final WAL position",
                lambda: (
                    self.sql(
                        "standby", f"SELECT pg_last_wal_replay_lsn()>='{lsn}'::pg_lsn"
                    )
                    == "t"
                ),
            )
            self.evidence["confirmed_standby_wal_position"] = lsn
            self.fault_stop("primary")
            assert self.sql("standby", "SELECT pg_promote(true,30)") == "t"
            self.wait(
                "writable promoted PostgreSQL",
                lambda: self.sql("standby", "SELECT NOT pg_is_in_recovery()") == "t",
            )
            self.smoke_write("database_promotion", "Promoted database " + marker, schema, "standby")
            assert self.http("GET", download, decode=False)[0] == attachment
        with self.step(
            "Stop the Redis primary and verify Sentinel elects the replica with the original marker"
        ):
            self.fault_stop("cache")
            self.wait(
                "automatic Redis promotion",
                lambda: self.redis("cache-replica", "ROLE").splitlines()[0] == "master",
            )
            assert self.redis("cache-replica", "GET", marker) == marker
            replica_ip = (
                self.run("cache-replica", "hostname", "-i")
                .stdout.decode()
                .strip()
                .split()[0]
            )

            def agreed():
                answers = [
                    self.run(
                        s,
                        "redis-cli",
                        "-p",
                        "26379",
                        "--raw",
                        "SENTINEL",
                        "get-master-addr-by-name",
                        "firelater",
                    )
                    .stdout.decode()
                    .splitlines()
                    for s in ["sentinel-a", "sentinel-b", "sentinel-c"]
                ]
                return all(
                    len(answer) == 2
                    and answer[0] in (replica_ip, "cache-replica")
                    and answer[1] == "6379"
                    for answer in answers
                )

            self.wait("three Sentinels observing the promoted Redis leader", agreed)
            self.evidence["redis_votes"] = 3
            self.evidence["replicated_redis_marker_retained"] = True
            self.wait(
                "API readiness after Redis promotion",
                lambda: self.http("GET", "/ready")[0]["status"] == "ok",
            )
            self.smoke_write("redis_election", "Redis election " + marker, schema, "standby")
        with self.step(
            "Fence the original object store and restore verified bytes to the independent store"
        ):
            self.fault_stop("objects-a")
            self.run(
                "api-b",
                "node",
                "--input-type=module",
                "-e",
                S3_SCRIPT,
                "absent",
                "objects-b",
                key,
            )
            self.run(
                "api-b",
                "node",
                "--input-type=module",
                "-e",
                S3_SCRIPT,
                "restore",
                "objects-b",
                key,
                data=backup.read_bytes(),
            )
            self.wait(
                "restored attachment via API",
                lambda: self.http("GET", download, decode=False)[0] == attachment,
            )
        with self.step(
            "Demonstrate missing keys then recover signing and encryption from offline backup"
        ):
            self.env["LAB_JWT_SECRET"] = secrets.token_hex(32)
            self.env["LAB_ENCRYPTION_KEY"] = secrets.token_hex(32)
            self.compose("up", "-d", "--no-deps", "--force-recreate", "api-b")
            self.wait(
                "API with replacement signing key",
                lambda: self.http("GET", "/v1/auth/me", expected=401),
            )
            assert credential(check=False).returncode == 2
            self.env.update(json.loads(offline.read_text()))
            self.compose("up", "-d", "--no-deps", "--force-recreate", "api-b")
            self.wait(
                "recovered original session", lambda: self.http("GET", "/v1/auth/me")[0]
            )
            assert credential().stdout.decode() == credential_digest
            self.evidence["offline_signing_and_encryption_keys_verified"] = True
            self.smoke_write("offline_key_restore", "Recovered service " + marker, schema, "standby")
            assert self.http("GET", download, decode=False)[0] == attachment
        print(
            "Verified API reads and writes, original session, encrypted credential, and byte-identical attachment.",
            flush=True,
        )


def main():
    if not __debug__:
        raise RuntimeError("Run the rehearsal with Python assertions enabled.")
    os.umask(0o077)
    STATE.mkdir(exist_ok=True)
    lab = Lab()

    def interrupt(_signal, _frame):
        raise KeyboardInterrupt("Interrupted")

    signal.signal(signal.SIGTERM, interrupt)
    error = None
    try:
        # Generate the project name internally and confirm zero existing project containers before any destructive command.
        lab.assert_no_project_resources()
        lab.pin_api_image()
        with tempfile.TemporaryDirectory(prefix="firelater-private-recovery-") as tmp:
            try:
                lab.exercise(Path(tmp))
            except BaseException:
                observed = lab.compose(
                    "logs",
                    "--tail",
                    "20",
                    "primary",
                    "standby",
                    "router",
                    "migrate",
                    "api-b",
                    "cache-replica",
                    "sentinel-a",
                    "sentinel-b",
                    "sentinel-c",
                    check=False,
                ).stdout.decode(errors="replace")
                for key in lab.secrets:
                    observed = observed.replace(key, "[redacted]")
                (STATE / (lab.project + "-diagnostics.log")).write_text(observed)
                raise
            finally:
                with lab.step("Remove this disposable Compose project and its volumes"):
                    lab.compose(
                        "down",
                        "--volumes",
                        "--remove-orphans",
                        "--timeout",
                        "3",
                        timeout=100,
                    )
                    lab.assert_no_project_resources()
    except (
        RuntimeError,
        OSError,
        subprocess.SubprocessError,
        AssertionError,
        ValueError,
        KeyError,
        KeyboardInterrupt,
    ) as err:
        error = str(err) or type(err).__name__
    lab.record("failed" if error else "passed", error)
    if error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
