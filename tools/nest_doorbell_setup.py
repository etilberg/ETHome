#!/usr/bin/env python3
"""Adds the Nest doorbell to go2rtc on this Pi.

Run:  python3 ~/nest_doorbell_setup.py

It asks for your Google OAuth client secret (typed, not shown), shows a
Google link to open, and asks you to paste back the address you land on.
The secret and the new refresh token are written only to go2rtc.yaml on
this Pi. A backup of go2rtc.yaml is made first.
"""
import datetime
import getpass
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

PROJECT_ID = "c8083249-ed39-477e-8922-a2ee4a1eccdd"
CLIENT_ID = "406796196865-vbbfrmegqiec5lq9q8ldqn2lj1ipr7v8.apps.googleusercontent.com"
REDIRECT_URI = "https://www.google.com"
STREAM_NAME = "doorbell"

AUTH_URL = "https://nestservices.google.com/partnerconnections/{}/auth".format(PROJECT_ID)
TOKEN_URL = os.environ.get("NEST_SETUP_TOKEN_URL", "https://oauth2.googleapis.com/token")
SDM_URL = os.environ.get("NEST_SETUP_SDM_URL", "https://smartdevicemanagement.googleapis.com/v1")
GO2RTC_API = os.environ.get("NEST_SETUP_GO2RTC_API", "http://127.0.0.1:1984")


def stop(message):
    print("\nStopped: " + message)
    sys.exit(1)


def find_config():
    if os.environ.get("NEST_SETUP_CONFIG"):
        return os.environ["NEST_SETUP_CONFIG"]
    home = os.path.expanduser("~")
    patterns = [
        os.path.join(home, "go2rtc.yaml"),
        os.path.join(home, "*", "go2rtc.yaml"),
        os.path.join(home, "*", "*", "go2rtc.yaml"),
        "/etc/go2rtc/go2rtc.yaml", "/etc/go2rtc.yaml",
        "/opt/go2rtc/go2rtc.yaml", "/usr/local/etc/go2rtc.yaml",
        "/config/go2rtc.yaml",
    ]
    found = []
    for pattern in patterns:
        for path in glob.glob(pattern):
            if os.path.isfile(path) and path not in found:
                found.append(path)
    if len(found) == 1:
        print("Found go2rtc config: " + found[0])
        return found[0]
    if found:
        print("Found more than one go2rtc.yaml:")
        for i, path in enumerate(found, 1):
            print("  {}. {}".format(i, path))
        choice = input("Which one does go2rtc use? Enter the number: ").strip()
        if not choice.isdigit() or not 1 <= int(choice) <= len(found):
            stop("no valid choice made.")
        return found[int(choice) - 1]
    path = input("Couldn't find go2rtc.yaml. Enter its full path: ").strip()
    path = os.path.expanduser(path)
    if not os.path.isfile(path):
        stop("no file at " + path)
    return path


def post_form(url, fields):
    body = urllib.parse.urlencode(fields).encode()
    request = urllib.request.Request(url, data=body, method="POST",
                                     headers={"Content-Type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.load(response)
    except urllib.error.HTTPError as err:
        detail = err.read().decode(errors="replace")
        stop("Google refused the request (HTTP {}): {}".format(err.code, detail))


def get_json(url, token):
    request = urllib.request.Request(url, headers={"Authorization": "Bearer " + token})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.load(response)
    except urllib.error.HTTPError as err:
        detail = err.read().decode(errors="replace")
        stop("Google refused the device list (HTTP {}): {}".format(err.code, detail))


def code_from_pasted(text):
    text = text.strip()
    if "code=" in text:
        query = urllib.parse.urlparse(text).query or text.split("?", 1)[-1]
        values = urllib.parse.parse_qs(query).get("code")
        if values:
            return values[0]
    if text.startswith("4/"):
        return text
    return None


def device_label(device):
    for relation in device.get("parentRelations", []):
        if relation.get("displayName"):
            return relation["displayName"]
    custom = device.get("traits", {}).get("sdm.devices.traits.Info", {}).get("customName")
    return custom or device["name"].rsplit("/", 1)[-1][:12]


def update_yaml(text, line):
    lines = text.splitlines()
    # Indentation fix for tapo_sub, which was nested 4 spaces deep.
    lines = [re.sub(r"^ {3,}(tapo_sub:)", r"  \1", l) for l in lines]

    try:
        start = next(i for i, l in enumerate(lines) if re.match(r"^streams:\s*(#.*)?$", l))
    except StopIteration:
        lines.append("streams:")
        start = len(lines) - 1

    # Replace an existing entry with the same name, else insert after "streams:".
    end = start + 1
    while end < len(lines) and (lines[end].startswith(" ") or lines[end].strip() == ""):
        end += 1
    for i in range(start + 1, end):
        if re.match(r"^\s+{}:".format(STREAM_NAME), lines[i]):
            lines[i] = line
            break
    else:
        lines.insert(start + 1, line)
    return "\n".join(lines) + "\n"


def restart_go2rtc():
    def run(cmd):
        return subprocess.run(cmd, capture_output=True, text=True)

    units = run(["systemctl", "list-units", "--all", "--type=service", "--no-legend", "--plain"])
    for row in units.stdout.splitlines():
        unit = row.split()[0] if row.split() else ""
        if "go2rtc" in unit:
            print("Restarting service " + unit + " ...")
            result = run(["sudo", "systemctl", "restart", unit])
            return result.returncode == 0
    if shutil.which("docker"):
        names = run(["sudo", "docker", "ps", "--format", "{{.Names}}"]).stdout.split()
        for name in names:
            if "go2rtc" in name:
                print("Restarting Docker container " + name + " ...")
                return run(["sudo", "docker", "restart", name]).returncode == 0
    return False


def main():
    print("Nest doorbell -> go2rtc setup\n")
    config_path = find_config()
    with open(config_path) as f:
        original = f.read()

    secret = getpass.getpass("Paste your Google OAuth client secret (it won't be shown), then Enter: ").strip()
    if not secret:
        stop("no client secret entered.")

    params = {
        "redirect_uri": REDIRECT_URI, "access_type": "offline", "prompt": "consent",
        "client_id": CLIENT_ID, "response_type": "code",
        "scope": "https://www.googleapis.com/auth/sdm.service",
    }
    print("\n1. Open this link on your phone or PC and sign in:\n")
    print(AUTH_URL + "?" + urllib.parse.urlencode(params, safe=":/"))
    print("\n2. Tick BOTH the thermostat and the doorbell, then continue.")
    print("3. You'll land on google.com. Copy the WHOLE address from the address bar.")
    pasted = input("\nPaste that address here, then Enter (do this within a few minutes): ")
    code = code_from_pasted(pasted)
    if not code:
        stop("couldn't find a code in what was pasted. Run the script again.")

    tokens = post_form(TOKEN_URL, {
        "client_id": CLIENT_ID, "client_secret": secret, "code": code,
        "grant_type": "authorization_code", "redirect_uri": REDIRECT_URI,
    })
    refresh_token = tokens.get("refresh_token")
    access_token = tokens.get("access_token")
    if not refresh_token or not access_token:
        stop("Google didn't return a refresh token. Run the script again and make sure you approve access.")
    print("\nGot a refresh token.")

    devices = get_json("{}/enterprises/{}/devices".format(SDM_URL, PROJECT_ID), access_token).get("devices", [])
    print("Devices shared with the project:")
    for d in devices:
        print("  - {} ({})".format(device_label(d), d.get("type", "?").rsplit(".", 1)[-1]))

    cameras = [d for d in devices if "sdm.devices.traits.CameraLiveStream" in d.get("traits", {})]
    if not cameras:
        stop("no camera or doorbell is shared. Run again and tick the doorbell on the Google screen.")
    doorbells = [d for d in cameras if d.get("type", "").endswith("DOORBELL")] or cameras
    if len(doorbells) > 1:
        for i, d in enumerate(doorbells, 1):
            print("  {}. {}".format(i, device_label(d)))
        choice = input("Which one is the doorbell? Enter the number: ").strip()
        if not choice.isdigit() or not 1 <= int(choice) <= len(doorbells):
            stop("no valid choice made.")
        doorbell = doorbells[int(choice) - 1]
    else:
        doorbell = doorbells[0]

    protocols = doorbell["traits"]["sdm.devices.traits.CameraLiveStream"].get("supportedProtocols", [])
    device_id = doorbell["name"].rsplit("/", 1)[-1]
    print("Using: {} (streams over {})".format(device_label(doorbell), ", ".join(protocols) or "unknown"))

    source = "nest:?" + urllib.parse.urlencode({
        "client_id": CLIENT_ID, "client_secret": secret, "refresh_token": refresh_token,
        "project_id": PROJECT_ID, "device_id": device_id,
    })
    line = "  {}: '{}'".format(STREAM_NAME, source)

    backup = "{}.bak-{}".format(config_path, datetime.datetime.now().strftime("%Y%m%d-%H%M%S"))
    shutil.copy2(config_path, backup)
    with open(config_path, "w") as f:
        f.write(update_yaml(original, line))
    print("\nUpdated {} (backup saved as {}).".format(config_path, backup))

    if restart_go2rtc():
        print("go2rtc restarted.")
        try:
            import time
            time.sleep(3)
            with urllib.request.urlopen(GO2RTC_API + "/api/streams", timeout=10) as response:
                streams = json.load(response)
            if STREAM_NAME in streams:
                print("go2rtc now lists the '{}' stream.".format(STREAM_NAME))
            else:
                print("go2rtc is running but doesn't list '{}' -- check its log.".format(STREAM_NAME))
        except Exception as err:
            print("Couldn't check go2rtc afterwards ({}).".format(err))
    else:
        print("Couldn't find how go2rtc is run -- restart it the way you normally do.")

    print("\nDone. To undo: cp '{}' '{}' and restart go2rtc.".format(backup, config_path))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        stop("cancelled.")
