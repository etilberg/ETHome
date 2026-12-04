#!/usr/bin/env python3
"""ChargePoint Home Flex -> Adafruit IO, for the ETHome dashboard.

Every few minutes this reads the charger and the current charging session
from ChargePoint (through the unofficial python-chargepoint library) and
publishes two small JSON values to Adafruit IO, which the dashboard reads:

  ev-live   current state: plugged in / charging, power, this session's
            energy and cost, and any error (e.g. the login needs renewing)
  ev-daily  energy (kWh) and cost per day for the last 30 days

ChargePoint has no "history" call that the library exposes, so the daily
totals are built here from each session's own energy timeline and kept in
state.json next to this file.

Settings come from config.env (see install.sh); nothing secret is in this
file. Run directly to test:  ./venv/bin/python ev_charger.py --once
"""
import argparse
import asyncio
import json
import logging
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
CONFIG_PATH = HERE / "config.env"
STATE_PATH = HERE / "state.json"

LOCAL_TZ = ZoneInfo("America/Chicago")
POLL_SECONDS = 5 * 60
DAILY_PUBLISH_SECONDS = 60 * 60     # ev-daily also goes out whenever a day changes
DAYS_KEPT = 30
AIO_MAX_VALUE_BYTES = 1000          # stay well inside Adafruit IO's per-value limit
PASSWORD_RETRY_SECONDS = 6 * 3600   # don't hammer ChargePoint's bot protection

log = logging.getLogger("ev_charger")


# ---------------------------------------------------------------- config / state

def load_config():
    cfg = {}
    if CONFIG_PATH.exists():
        for line in CONFIG_PATH.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            cfg[key.strip()] = value
    missing = [k for k in ("CP_USERNAME", "AIO_USERNAME", "AIO_KEY") if not cfg.get(k)]
    if missing:
        sys.exit(f"config.env is missing: {', '.join(missing)}. Run install.sh again.")
    if not cfg.get("CP_COULOMB_TOKEN") and not cfg.get("CP_PASSWORD"):
        sys.exit("config.env needs CP_COULOMB_TOKEN or CP_PASSWORD. Run install.sh again.")
    return cfg


def save_token(token):
    """Keep a renewed session token in config.env for the next restart."""
    lines = CONFIG_PATH.read_text().splitlines() if CONFIG_PATH.exists() else []
    lines = [l for l in lines if not l.startswith("CP_COULOMB_TOKEN=")]
    lines.append(f'CP_COULOMB_TOKEN="{token}"')
    tmp = CONFIG_PATH.with_suffix(".tmp")
    tmp.write_text("\n".join(lines) + "\n")
    os.chmod(tmp, 0o600)
    tmp.replace(CONFIG_PATH)


def load_state():
    try:
        return json.loads(STATE_PATH.read_text())
    except (FileNotFoundError, ValueError):
        return {"sessions": {}, "open": None}


def save_state(state):
    tmp = STATE_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(state))
    tmp.replace(STATE_PATH)


# ---------------------------------------------------------------- daily totals

def local_day(dt):
    return dt.astimezone(LOCAL_TZ).strftime("%Y-%m-%d")


def add_span(days, start, end, kwh):
    """Credit kwh used between start and end to local days, by time overlap."""
    if kwh <= 0:
        return
    if end <= start:
        key = local_day(end)
        days[key] = days.get(key, 0.0) + kwh
        return
    total = (end - start).total_seconds()
    cursor = start
    while cursor < end:
        local = cursor.astimezone(LOCAL_TZ)
        next_midnight = (local + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
        piece_end = min(end, next_midnight.astimezone(timezone.utc))
        key = local_day(cursor)
        days[key] = days.get(key, 0.0) + kwh * (piece_end - cursor).total_seconds() / total
        cursor = piece_end


def per_day_energy(session):
    """Splits a session's energy across local days using its energy timeline.

    ChargePoint's update_data is a list of (timestamp, cumulative kWh). The
    energy added between two readings is spread over that interval by time,
    so a session running past midnight lands on both days. With no timeline,
    everything goes to the start day.
    """
    days = {}
    updates = sorted(session.update_data or [], key=lambda u: u.timestamp)
    previous_kwh = 0.0
    previous_t = session.start_time or (updates[0].timestamp if updates else None)
    for u in updates:
        kwh = u.energy_kwh or 0.0
        add_span(days, previous_t or u.timestamp, u.timestamp, kwh - previous_kwh)
        previous_kwh = max(previous_kwh, kwh)
        previous_t = u.timestamp
    # Whatever the timeline hasn't caught up with yet goes to the latest day.
    remainder = max(0.0, (session.energy_kwh or 0.0) - previous_kwh)
    if remainder:
        last = updates[-1].timestamp if updates else (session.start_time or datetime.now(timezone.utc))
        key = local_day(last)
        days[key] = days.get(key, 0.0) + remainder
    return days


def record_session(state, session):
    state["sessions"][str(session.session_id)] = {
        "start": session.start_time.isoformat() if session.start_time else None,
        "kwh": round(session.energy_kwh or 0.0, 3),
        "cost": round(session.total_amount or 0.0, 2),
        "currency": str(session.currency_iso_code or ""),
        "days": {d: round(k, 3) for d, k in per_day_energy(session).items()},
    }


def daily_series(state):
    today = datetime.now(LOCAL_TZ).date()
    keys = [(today - timedelta(days=i)).strftime("%Y-%m-%d") for i in range(DAYS_KEPT - 1, -1, -1)]
    kwh = {k: 0.0 for k in keys}
    cost = {k: 0.0 for k in keys}
    for s in state["sessions"].values():
        total = sum(s["days"].values()) or 0.0
        for day, k in s["days"].items():
            if day in kwh:
                kwh[day] += k
                # Session cost split in proportion to that day's share of the energy.
                if total > 0:
                    cost[day] += s["cost"] * k / total
    return [[k[5:], round(kwh[k], 2), round(cost[k], 2)] for k in keys]


def prune_sessions(state):
    cutoff = (datetime.now(LOCAL_TZ).date() - timedelta(days=DAYS_KEPT + 5)).strftime("%Y-%m-%d")
    for sid in list(state["sessions"]):
        days = state["sessions"][sid]["days"]
        if days and max(days) < cutoff:
            del state["sessions"][sid]


# ---------------------------------------------------------------- Adafruit IO

class AdafruitIO:
    def __init__(self, username, key):
        self.base = f"https://io.adafruit.com/api/v2/{username}"
        self.key = key

    def _call(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(
            self.base + path, data=data, method=method,
            headers={"X-AIO-Key": self.key, "Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.load(resp)

    def ensure_public_feed(self, key, name, description):
        try:
            self._call("GET", f"/feeds/{key}")
            return
        except urllib.error.HTTPError as err:
            if err.code != 404:
                raise
        log.info("Creating Adafruit IO feed %s", key)
        self._call("POST", "/feeds", {"feed": {
            "name": name, "key": key, "description": description, "visibility": "public",
        }})

    def send(self, feed, value):
        text = json.dumps(value, separators=(",", ":"))
        self._call("POST", f"/feeds/{feed}/data", {"value": text})


def compact_daily(series):
    """Drop the oldest days until the JSON fits in one Adafruit IO value."""
    while len(json.dumps(series, separators=(",", ":"))) > AIO_MAX_VALUE_BYTES and len(series) > 1:
        series = series[1:]
    return series


# ---------------------------------------------------------------- ChargePoint

class ChargePointReader:
    def __init__(self, cfg):
        self.cfg = cfg
        self.client = None
        self.charger_id = None
        self.last_password_try = 0.0

    async def _connect(self):
        from python_chargepoint import ChargePoint

        token = self.cfg.get("CP_COULOMB_TOKEN")
        if token and token.startswith("eyJ"):
            # An auth-session JWT from the browser (the fallback when the
            # coulomb_sess cookie isn't visible): exchange it once for a
            # coulomb_sess token and keep that instead.
            client = await ChargePoint.create(username=self.cfg["CP_USERNAME"])
            try:
                await client.login_with_sso_session(token)
            except Exception:
                await client.close()
                raise RuntimeError("The auth-session token was refused (expired?): copy a fresh one and run install.sh")
            self.cfg["CP_COULOMB_TOKEN"] = client.coulomb_token
            save_token(client.coulomb_token)
            return client
        if token:
            try:
                client = await ChargePoint.create(username=self.cfg["CP_USERNAME"], coulomb_token=token)
                await client.get_home_chargers()      # proves the token still works
                return client
            except Exception as err:
                log.warning("Saved session token was refused (%s)", err)
                try:
                    await client.close()
                except Exception:
                    pass

        password = self.cfg.get("CP_PASSWORD")
        if not password:
            raise RuntimeError("Session token expired: paste a new coulomb_sess token (run install.sh)")
        if time.time() - self.last_password_try < PASSWORD_RETRY_SECONDS:
            raise RuntimeError("Login failed; waiting before trying the password again")
        self.last_password_try = time.time()
        client = await ChargePoint.create(username=self.cfg["CP_USERNAME"])
        try:
            await client.login_with_password(password)
        except Exception:
            await client.close()
            raise RuntimeError("ChargePoint refused the login (bot protection?): paste a coulomb_sess token (run install.sh)")
        if client.coulomb_token:
            self.cfg["CP_COULOMB_TOKEN"] = client.coulomb_token
            save_token(client.coulomb_token)
        return client

    async def ensure_client(self):
        if self.client is None:
            self.client = await self._connect()
            chargers = await self.client.get_home_chargers()
            if not chargers:
                raise RuntimeError("No home charger on this ChargePoint account")
            self.charger_id = chargers[0]
        return self.client

    async def reset(self):
        if self.client is not None:
            try:
                await self.client.close()
            except Exception:
                pass
        self.client = None

    async def read(self, state):
        """Returns the ev-live dict and updates `state` with session data."""
        client = await self.ensure_client()
        home = await client.get_home_charger_status(self.charger_id)
        # ChargePoint renews the session token on every response; keep the
        # newest one so a restart picks up where this left off.
        if client.coulomb_token and client.coulomb_token != self.cfg.get("CP_COULOMB_TOKEN"):
            self.cfg["CP_COULOMB_TOKEN"] = client.coulomb_token
            save_token(client.coulomb_token)
        charging = await client.get_user_charging_status()

        live = {
            "t": int(time.time()),
            "status": home.charging_status or "",
            "plugged": bool(home.is_plugged_in),
            "online": bool(home.is_connected),
            "amps": home.amperage_limit or None,
            "kw": 0.0,
            "error": None,
        }

        session_id = charging.session_id if charging and charging.session_id else None
        # A session that just ended is no longer "current"; read it once more
        # so its final energy and cost are recorded.
        ids = [i for i in {session_id, state.get("open")} if i]
        for sid in ids:
            from python_chargepoint.session import ChargingSession
            session = ChargingSession(session_id=sid)
            session._client = client
            try:
                await session.async_refresh()
            except Exception as err:
                log.warning("Couldn't read session %s: %s", sid, err)
                continue
            record_session(state, session)
            if sid == session_id:
                live.update({
                    "kw": round(session.power_kw or 0.0, 2),
                    "state": session.charging_state or (charging.state if charging else ""),
                    "session_kwh": round(session.energy_kwh or 0.0, 2),
                    "session_cost": round(session.total_amount or 0.0, 2),
                    "currency": str(session.currency_iso_code or ""),
                    "session_start": int(session.start_time.timestamp()) if session.start_time else None,
                })
        if not session_id and state.get("open"):
            last = state["sessions"].get(str(state["open"]))
            if last:
                live["last_session"] = {"kwh": last["kwh"], "cost": last["cost"], "start": last["start"]}
        state["open"] = session_id
        if not session_id:
            # Keep the most recent finished session visible on the dashboard.
            recent = sorted(state["sessions"].values(), key=lambda s: s.get("start") or "", reverse=True)
            if recent:
                live.setdefault("last_session", {"kwh": recent[0]["kwh"], "cost": recent[0]["cost"], "start": recent[0]["start"]})
        return live


# ---------------------------------------------------------------- main loop

async def run(once=False):
    cfg = load_config()
    aio = AdafruitIO(cfg["AIO_USERNAME"], cfg["AIO_KEY"])
    aio.ensure_public_feed("ev-live", "EV Live", "ChargePoint Home Flex: current state (JSON)")
    aio.ensure_public_feed("ev-daily", "EV Daily", "ChargePoint Home Flex: kWh and cost per day (JSON)")

    reader = ChargePointReader(cfg)
    state = load_state()
    last_daily_sent = 0.0
    last_daily_value = None

    while True:
        try:
            live = await reader.read(state)
        except Exception as err:
            log.error("ChargePoint read failed: %s", err)
            await reader.reset()
            live = {"t": int(time.time()), "error": str(err)[:200]}
        prune_sessions(state)
        save_state(state)

        try:
            aio.send("ev-live", live)
            daily = compact_daily(daily_series(state))
            if daily != last_daily_value or time.time() - last_daily_sent > DAILY_PUBLISH_SECONDS:
                aio.send("ev-daily", daily)
                last_daily_sent = time.time()
                last_daily_value = daily
            log.info("Published: %s", {k: live.get(k) for k in ("status", "kw", "session_kwh", "error")})
        except Exception as err:
            log.error("Adafruit IO publish failed: %s", err)

        if once:
            await reader.reset()
            return 1 if live.get("error") else 0
        await asyncio.sleep(POLL_SECONDS)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--once", action="store_true", help="read and publish once, then exit")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    sys.exit(asyncio.run(run(once=args.once)) or 0)


if __name__ == "__main__":
    main()
