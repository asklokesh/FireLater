"""Choose an installed iPhone simulator with iOS 17+, creating a device when needed."""

import json
import subprocess


def listing(kind):
    result = subprocess.check_output(["xcrun", "simctl", "list", kind, "--json"], text=True)
    return json.loads(result)[kind]


def select():
    runtimes = [
        runtime for runtime in listing("runtimes")
        if runtime["isAvailable"] and runtime["name"].startswith("iOS ")
        and int(runtime["version"].split(".")[0]) >= 17
    ]
    if not runtimes:
        raise SystemExit("Install an iOS 17 or newer Simulator runtime in Xcode.")
    devices = listing("devices")
    for runtime in sorted(runtimes, key=lambda item: tuple(map(int, item["version"].split("."))), reverse=True):
        for device in devices.get(runtime["identifier"], []):
            if device["isAvailable"] and "SimDeviceType.iPhone" in device.get("deviceTypeIdentifier", ""):
                return device["udid"]
        for kind in runtime.get("supportedDeviceTypes", []):
            if kind.get("productFamily") == "iPhone":
                return subprocess.check_output(
                    ["xcrun", "simctl", "create", "FireLater CI", kind["identifier"], runtime["identifier"]],
                    text=True,
                ).strip()
    raise SystemExit("No compatible iPhone simulator device type was found.")


if __name__ == "__main__":
    print(select())
