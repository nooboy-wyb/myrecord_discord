import asyncio
import contextlib
import json
import os
import re
import socket
import time
import uuid
from datetime import datetime, timedelta, timezone

from archive import Archive, utc_now
from history import parse_until, verify_message, write_json_atomic

REQUEST_TIMEOUT = 30
SAVE_TIMEOUT = 90
DISCONNECT_TIMEOUT = 10
CHANNEL_CACHE_SECONDS = 3600
RECONNECT_FAILURES = 2
NETWORK_ERRNOS = {10050, 10051, 10052, 10053, 10054, 10060, 10061, 10064, 10065, 101, 104, 110, 111, 113}


def connection_failure(failure):
    if isinstance(failure, (ConnectionError, TimeoutError, socket.gaierror, socket.herror)):
        return True
    if isinstance(failure, OSError):
        return failure.errno in NETWORK_ERRNOS or getattr(failure, "winerror", None) in NETWORK_ERRNOS
    return type(failure).__name__ in {"ServerError", "TimedOutError", "RpcCallFailError", "ReadCancelledError"}


def disconnected_failure(failure):
    return connection_failure(failure) and not isinstance(failure, TimeoutError) and type(failure).__name__ not in {
        "ServerError", "TimedOutError", "RpcCallFailError"}


class CachedChannelResolver:
    def __init__(self, resolve):
        self.resolve = resolve
        self.entries = {}

    async def __call__(self, client, peer_id):
        cached = self.entries.get(peer_id)
        if cached and time.monotonic() - cached[0] < CHANNEL_CACHE_SECONDS:
            return cached[1]
        entity = await self.resolve(client, peer_id)
        self.entries[peer_id] = (time.monotonic(), entity)
        return entity

    def invalidate(self, peer_id):
        self.entries.pop(peer_id, None)


def write_status(folder, status):
    for attempt in range(5):
        try:
            write_json_atomic(folder / "monitor-status.json", status)
            return
        except PermissionError as failure:
            if os.name != "nt" or failure.winerror not in {5, 32} or attempt == 4:
                raise
            time.sleep(0.02 * (attempt+1))


async def request(folder, status, detail, stage, operation, timeout=REQUEST_TIMEOUT):
    changed = detail.get("stage") != stage
    started = time.monotonic()
    detail.update(stage=stage, stage_started_at=utc_now())
    age = (datetime.now(timezone.utc) - parse_until(detail.get("last_progress_at", status["at"]))).total_seconds()
    if (changed and age >= 0.5) or age >= 10:
        status["at"] = detail["stage_started_at"]
        detail["last_progress_at"] = status["at"]
        write_status(folder, status)
    try:
        return await asyncio.wait_for(operation(), timeout)
    except StopAsyncIteration:
        raise
    except Exception:
        detail.update(error_stage=stage, error_elapsed_ms=round((time.monotonic()-started)*1000, 1))
        raise
    finally:
        elapsed = round((time.monotonic()-started)*1000, 1)
        timing = detail.setdefault("timings", {}).setdefault(stage, {"calls": 0, "total_ms": 0, "max_ms": 0})
        timing.update(calls=timing["calls"]+1, total_ms=round(timing["total_ms"]+elapsed, 1),
                      max_ms=max(timing["max_ms"], elapsed))


async def disconnect(client):
    if hasattr(client, "disconnect"):
        await asyncio.wait_for(client.disconnect(), timeout=DISCONNECT_TIMEOUT)


def failure_detail(failure):
    message = re.sub(r"(?:https?|socks\d?)://\S+", "[url]", str(failure))
    message = re.sub(r"(?i)(token|secret|password|api_hash|auth_key)([\s:=]+)\S+", r"\1\2[redacted]", message)
    return {"error": type(failure).__name__, "error_message": message[:500], "error_at": utc_now()}


def read_sources(file):
    configuration = json.loads(file.read_text(encoding="utf-8"))
    if not isinstance(configuration.get("sources"), list):
        raise ValueError("Invalid Telegram sources configuration")
    sources = [source for source in configuration["sources"] if source.get("enabled") is True]
    keys = set()
    for source in sources:
        topic = source.get("topic_id")
        key = (source.get("peer_id"), topic)
        if (not re.fullmatch(r"-\d+", source.get("peer_id", ""))
                or not source.get("target") or not source.get("enabled_at")
                or (topic is not None and (type(topic) is not int or topic < 1 or not source.get("topic_title")))
                or key in keys):
            raise ValueError("Invalid or duplicate Telegram source")
        parse_until(source["enabled_at"])
        keys.add(key)
    if any((source["peer_id"], None) in keys for source in sources if source.get("topic_id") is not None):
        raise ValueError("Whole-peer and topic subscriptions overlap")
    return sources


@contextlib.contextmanager
def monitor_lock(folder):
    file = (folder / "monitor.lock").open("a+b")
    try:
        file.seek(0, os.SEEK_END)
        if file.tell() == 0:
            file.write(b"0")
            file.flush()
        file.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        file.close()


async def validate_topic(client, entity, source):
    if source.get("topic_id") is None:
        return
    if not getattr(entity, "forum", False):
        raise ValueError("Selected peer is not a forum")
    from telethon import functions

    response = await client(functions.messages.GetForumTopicsByIDRequest(peer=entity, topics=[source["topic_id"]]))
    if not any(item.id == source["topic_id"] and getattr(item, "title", None) == source["topic_title"]
               for item in response.topics):
        raise ValueError("Configured topic is unavailable or was renamed")


async def monitor_round(client, folder, sources, save_message, normalize, resolve_channel,
                        topic_validator=validate_topic, until=None):
    until = until or datetime.now(timezone.utc)
    status = {"role": "telegram-collector", "at": utc_now(), "phase": "scanning",
              "round_started_at": utc_now(), "sources": [], "qq_forwarding": False}
    archive = Archive(folder)
    archive.connection.execute("""CREATE TABLE IF NOT EXISTS telegram_monitor_state (
        source_key TEXT PRIMARY KEY, scan_until TEXT NOT NULL, updated_at TEXT NOT NULL)""")
    try:
        for source in sources:
            key = f"{source['peer_id']}:{source.get('topic_id') or 'all'}:{source['enabled_at']}"
            detail = {"peer_id": source["peer_id"], "topic_id": source.get("topic_id"), "read": 0,
                      "inserted": 0, "verified": 0, "scan_complete_to_boundary": False}
            detail.update(status="scanning", started_at=utc_now(), last_progress_at=utc_now())
            status["sources"].append(detail)
            status["at"] = utc_now()
            write_status(folder, status)
            last_progress = time.monotonic()
            try:
                enabled = parse_until(source["enabled_at"])
                cursor = archive.connection.execute("SELECT scan_until FROM telegram_monitor_state WHERE source_key=?", (key,)).fetchone()
                since = max(enabled, parse_until(cursor["scan_until"])-timedelta(minutes=2)) if cursor else enabled
                detail.update(since=since.isoformat(), until=until.isoformat())
                entity = await request(folder, status, detail, "resolve_channel",
                                       lambda: resolve_channel(client, source["peer_id"]), REQUEST_TIMEOUT)
                await request(folder, status, detail, "validate_topic",
                              lambda: topic_validator(client, entity, source), REQUEST_TIMEOUT)
                options = {"limit": None, "offset_date": until}
                if source.get("topic_id") is not None:
                    options["reply_to"] = source["topic_id"]
                iterator = client.iter_messages(entity, **options).__aiter__()
                while True:
                    try:
                        message = await request(folder, status, detail, "read_messages", iterator.__anext__, REQUEST_TIMEOUT)
                    except StopAsyncIteration:
                        break
                    if message.date is None:
                        raise ValueError("Undated source message")
                    if message.date < since:
                        break
                    if message.date >= until:
                        continue
                    expected = normalize(entity, message)
                    if source.get("topic_id") is not None and expected.get("topic_id") != str(source["topic_id"]):
                        raise ValueError("Message belongs to another topic")
                    detail["inserted"] += await request(folder, status, detail, "save_message",
                                                        lambda: save_message(client, archive, entity, message), SAVE_TIMEOUT)
                    detail["read"] += 1
                    if verify_message(archive, expected)[2]:
                        raise RuntimeError("Archive or image verification failed; checkpoint retained")
                    detail["verified"] += 1
                    if time.monotonic() - last_progress >= 10:
                        status["at"] = utc_now()
                        detail["last_progress_at"] = status["at"]
                        write_status(folder, status)
                        last_progress = time.monotonic()
                with archive.connection:
                    archive.connection.execute("""INSERT INTO telegram_monitor_state VALUES (?,?,?)
                        ON CONFLICT(source_key) DO UPDATE SET scan_until=excluded.scan_until,updated_at=excluded.updated_at""",
                                               (key, until.isoformat(), utc_now()))
                detail.update(status="ok", scan_until=until.isoformat(), scan_complete_to_boundary=True)
            except Exception as failure:
                detail.update(status="error", **failure_detail(failure))
                if connection_failure(failure):
                    detail["network_error"] = True
                    status["retry_required"] = True
                    if disconnected_failure(failure):
                        status.update(reconnect_required=True, **failure_detail(failure))
                if type(failure).__name__ in {"ChannelInvalidError", "ChannelPrivateError", "PeerIdInvalidError"}:
                    if hasattr(resolve_channel, "invalidate"):
                        resolve_channel.invalidate(source["peer_id"])
            detail["finished_at"] = utc_now()
            status["at"] = utc_now()
            write_status(folder, status)
            if status.get("reconnect_required"):
                break
    finally:
        archive.close()
    status["at"] = utc_now()
    status.update(phase="idle", round_finished_at=status["at"])
    write_status(folder, status)
    return status


async def monitor(client, folder, args, save_message, normalize, resolve_channel, client_factory=None):
    file = args.config or folder / "sources.json"
    deadline = time.monotonic()+args.seconds if args.seconds else None
    recovery_file = folder / "connection-recovery.json"
    recovery = json.loads(recovery_file.read_text(encoding="utf-8")) if recovery_file.exists() else None
    failures = 0
    stalled_failures = 0
    source_failures = {}
    resolver = CachedChannelResolver(resolve_channel)
    authorized = False
    with monitor_lock(folder):
        try:
            while deadline is None or time.monotonic() < deadline:
                reconnect = False
                retry = False
                sources = []
                status = {"role": "telegram-collector", "at": utc_now(), "phase": "connecting"}
                try:
                    sources = read_sources(file)
                    if not client.is_connected():
                        authorized = False
                        await request(folder, status, status, "connect", client.connect, 25)
                    if not authorized:
                        if not await request(folder, status, status, "authorize", client.is_user_authorized, REQUEST_TIMEOUT):
                            raise PermissionError("Telegram session is unauthorized")
                        authorized = True
                    status = await monitor_round(client, folder, sources, save_message, normalize, resolver)
                    reconnect = status.get("reconnect_required", False)
                    retry = status.get("retry_required", False)
                except Exception as failure:
                    status.update(at=utc_now(), phase="idle", **failure_detail(failure))
                    retry = connection_failure(failure)
                    reconnect = disconnected_failure(failure)
                failed_sources = [item for item in status.get("sources", []) if item.get("network_error")]
                active_keys = {(item["peer_id"], item.get("topic_id")) for item in sources}
                source_failures = {key:count for key,count in source_failures.items() if key in active_keys}
                for item in status.get("sources", []):
                    key = (item["peer_id"], item.get("topic_id"))
                    source_failures[key] = source_failures.get(key, 0)+1 if item.get("network_error") else 0
                if retry:
                    failures += 1
                    successful_sources = any(item["status"] == "ok" for item in status.get("sources", []))
                    stalled_failures = 0 if successful_sources else stalled_failures+1
                    reconnect = reconnect or any(count >= RECONNECT_FAILURES for count in source_failures.values()) or (
                        stalled_failures >= RECONNECT_FAILURES)
                    status.update(retry_required=True, reconnect_required=reconnect, consecutive_failures=failures)
                    failure = failed_sources[0] if failed_sources else status
                    if not recovery or recovery["state"] == "recovered":
                        recovery = {"id": "telegram-" + str(uuid.uuid4()), "state": "retrying",
                                    "started_at": failure.get("error_at", utc_now()), "attempts": 0}
                    recovery.update(state="retrying", attempts=recovery["attempts"]+1,
                                    error=failure.get("error", "ConnectionError"), last_failure_at=utc_now(),
                                    error_stage=failure.get("error_stage"), error_elapsed_ms=failure.get("error_elapsed_ms"),
                                    peer_id=failure.get("peer_id"), topic_id=failure.get("topic_id"),
                                    reconnect_required=reconnect)
                    write_json_atomic(recovery_file, recovery)
                elif (not status.get("error") and all(item["status"] == "ok" for item in status.get("sources", []))):
                    failures = 0
                    stalled_failures = 0
                    if recovery and recovery["state"] != "recovered":
                        recovery.update(state="recovered", recovered_at=utc_now())
                        write_json_atomic(recovery_file, recovery)
                write_status(folder, status)
                print(json.dumps(status, ensure_ascii=False), flush=True)
                if reconnect:
                    await disconnect(client)
                    if client_factory:
                        client = client_factory()
                    resolver = CachedChannelResolver(resolve_channel)
                    authorized = False
                    source_failures.clear()
                    stalled_failures = 0
                if deadline is not None and time.monotonic() >= deadline:
                    break
                delay = min(60, 10 * 2 ** min(max(0, failures-1), 3))
                if any(item["status"] == "ok" for item in status.get("sources", [])):
                    delay = 10
                await asyncio.sleep(min(delay, max(0, deadline-time.monotonic())) if deadline else delay)
        finally:
            await disconnect(client)
