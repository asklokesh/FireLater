"""Exercise the installed FireLater app in a disposable Android emulator and workspace."""

import html
import json
import os
import re
import subprocess
import time
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path

adb = [str(Path(os.environ["ANDROID_HOME"]) / "platform-tools/adb")]
if os.environ.get("ANDROID_SERIAL"):
    adb.extend(["-s", os.environ["ANDROID_SERIAL"]])
activity = "com.firelater.workspace/.WorkspaceActivity"
api = os.environ.get("API_BASE_URL", "http://127.0.0.1:3101")
device_api = os.environ.get("ANDROID_API_URL", "http://10.0.2.2:3101")
if urllib.parse.urlparse(api).hostname not in ("127.0.0.1", "localhost"):
    raise ValueError("Run the mobile fixture against a local API")


def shell(*args):
    return subprocess.check_output([*adb, "shell", *args], text=True)


def screen():
    shell("uiautomator", "dump", "/sdcard/firelater-lab.xml")
    return list(ET.fromstring(shell("cat", "/sdcard/firelater-lab.xml")).iter("node"))


def tap(label, kind=None):
    timeout = time.monotonic() + 60  # cold starts on hosted emulators are slow
    while time.monotonic() < timeout:
        nodes = screen()
        hits = [
            n
            for n in nodes
            if (n.get("text") == label or n.get("content-desc") == label)
            and (not kind or n.get("class").endswith(kind))
        ]
        if hits:
            x1, y1, x2, y2 = map(int, re.findall(r"\d+", hits[-1].get("bounds")))
            shell("input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2))
            return
    raise RuntimeError("Missing Android control " + label)


def enter(label, value):
    tap(label, "EditText")
    shell("input", "keycombination", "113", "29")
    shell("input", "text", value.replace(" ", "%s"))
    if "mInputShown=true" in shell("dumpsys", "input_method"):
        shell("input", "keyevent", "4")


def request(path, payload=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(
        api + path,
        headers=headers,
        data=json.dumps(payload).encode() if payload is not None else None,
    )
    with urllib.request.urlopen(req, timeout=20) as response:
        return json.load(response)


slug = "android-" + uuid.uuid4().hex[:10]
email, password = "android@example.test", uuid.uuid4().hex + "Ab9"
user = request(
    "/v1/auth/register",
    {
        "tenantSlug": slug,
        "tenantName": "Native test",
        "adminName": "Operator",
        "adminEmail": email,
        "adminPassword": password,
    },
)
token = user["accessToken"]
title = "Native mobile acceptance"
issue = request("/v1/issues", {
    "title": title, "assignedTo": user["user"]["id"],
    "description": "<p>Deploy <strong>safely</strong> at 2 &lt; 3</p>",
}, token)
record = issue.get("issue", issue)
shell("am", "start", "-n", activity)
enter("Organization", slug)
enter("Email address", email)
enter("Password", password)
enter("API origin", device_api)
tap("Sign in", "Button")
tap(title)
tap("Deploy safely at 2 < 3", "TextView")
enter("Add a comment", "Verified from Android")
tap("Post comment", "Button")
deadline = time.monotonic() + 20
while time.monotonic() < deadline:
    if any(
        html.unescape(re.sub("<[^>]*>", "", c.get("content", ""))).strip()
        == "Verified from Android"
        for c in request("/v1/issues/" + record["id"] + "/comments", token=token)[
            "data"
        ]
    ):
        break
    time.sleep(0.4)
else:
    raise RuntimeError("The mobile comment was not persisted")
tap("Ask FireLater", "Button")
tap("Provider settings", "Button")
shell("am", "force-stop", "com.firelater.workspace")
shell("am", "start", "-n", activity)
tap(title)
print(
    "Android emulator verified login, queue, detail, persisted comment, assistant settings and restored session."
)
