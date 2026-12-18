#!/usr/bin/env python3
"""Claude Code hook: deliver messages typed in Hot Swap to a running session.

Hot Swap appends messages to <data>/inbox/<session_id>.jsonl. This hook runs on:
  - PostToolUse       → the message rides along with the tool result (mid-turn)
  - Stop              → the session keeps going with the message instead of stopping
  - UserPromptSubmit  → the message is attached to your next prompt
It claims the inbox file atomically (rename), so a message is delivered once, and logs each
delivery to <data>/delivered.jsonl for Hot Swap to show. With no messages it prints nothing.

Limit guard (D50): near the plan's usage limit (Hot Swap's usage.json, from its status line, at
or past the threshold in <data>/limit-guard.json, 97% by default) a session is stopped after its
next tool call and recorded in <data>/limit-paused/<session_id>.json; Hot Swap types a resume
prompt into it once the limit resets. StopFailure (a turn cut off by an API error) records a
session that hit the limit anyway, for the same resume if Claude Code doesn't continue it itself.
A prompt you type into a paused session yourself lets it carry on until the reset.
"""
import json
import os
import sys
import time
from pathlib import Path


def data_dir() -> Path:
    if os.environ.get("HOTSWAP_DATA"):
        return Path(os.environ["HOTSWAP_DATA"])
    base = os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share")
    return Path(base) / "hotswap"


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def guard() -> dict:
    g = read_json(data_dir() / "limit-guard.json")
    g = g if isinstance(g, dict) else {}
    return {"enabled": g.get("enabled", True) is not False, "threshold": float(g.get("threshold") or 97),
            "resume_until": int(g.get("resume_until") or 0)}


def limit_hit(threshold: float):
    """(window, used %, resets_at) of the first window at or past the threshold, else None."""
    u = read_json(data_dir() / "usage.json")
    if not isinstance(u, dict):
        return None
    now = time.time()
    for name in ("five_hour", "seven_day"):
        w = u.get(name)
        if isinstance(w, dict) and float(w.get("used_percentage") or 0) >= threshold and int(w.get("resets_at") or 0) > now:
            return name, float(w["used_percentage"]), int(w["resets_at"])
    return None


def paused_path(session_id: str) -> Path:
    return data_dir() / "limit-paused" / f"{session_id}.json"


def log_event(kind: str, session_id: str, note: str) -> None:
    with open(data_dir() / "limit-events.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps({"at": int(time.time()), "kind": kind, "session_id": session_id, "note": note}) + "\n")


def record_pause(event: dict, session_id: str, why: str, window, pct, until: int) -> None:
    d = data_dir() / "limit-paused"
    d.mkdir(parents=True, exist_ok=True)
    rec = {"session_id": session_id, "cwd": str(event.get("cwd") or ""), "at": int(time.time()), "until": until,
           "why": why, "window": window, "pct": pct, "tries": 0}
    tmp = d / f"{session_id}.tmp-{os.getpid()}"
    tmp.write_text(json.dumps(rec), encoding="utf-8")
    os.replace(tmp, paused_path(session_id))


def overridden(session_id: str) -> bool:
    """You typed into this session while it was paused: it carries on until that reset."""
    v = read_json(data_dir() / "limit-paused" / f"{session_id}.override")
    return isinstance(v, (int, float)) and v > time.time()


def limit_guard(event: dict, session_id: str, name: str):
    """The hook's output if the limit guard acts on this event, else None."""
    if os.environ.get("ANTHROPIC_BASE_URL"):
        return None  # another backend (Ollama, a gateway): not the plan's usage
    g = guard()
    if name == "StopFailure":
        if str(event.get("error") or "") == "rate_limit":
            hit = limit_hit(min(g["threshold"], 99.0))
            until = hit[2] if hit else int(time.time()) + 300  # a short 429: try again soon
            record_pause(event, session_id, "limit_hit", hit and hit[0], hit and hit[1], until)
            log_event("hit", session_id, str(event.get("error_details") or "rate limit"))
        return {}
    if not g["enabled"] or g["resume_until"] > time.time():
        return None
    if name == "UserPromptSubmit":
        # Your own prompt (not one Hot Swap typed) into a paused session: let it work until the reset.
        prompt = str(event.get("prompt") or "")
        rec = read_json(paused_path(session_id))
        if isinstance(rec, dict) and not prompt.lstrip().startswith("[Hot Swap]"):
            (data_dir() / "limit-paused" / f"{session_id}.override").write_text(str(rec.get("until") or 0))
            paused_path(session_id).unlink(missing_ok=True)
            log_event("override", session_id, "you typed into the paused session")
        return None
    if name != "PostToolUse" or overridden(session_id):
        return None
    hit = limit_hit(g["threshold"])
    if not hit:
        return None
    window, pct, until = hit
    record_pause(event, session_id, "threshold", window, pct, until)
    label = "5-hour" if window == "five_hour" else "weekly"
    at = time.strftime("%a %H:%M" if until - time.time() > 86400 else "%H:%M", time.localtime(until))
    log_event("paused", session_id, f"{label} limit at {pct:.0f}%")
    return {"continue": False,
            "stopReason": f"Hot Swap paused this session: Claude usage is at {pct:.0f}% of the {label} limit. "
                          f"It will be resumed after the limit resets ({at}). Type a prompt to carry on anyway."}


def safe_id(s: str) -> bool:
    return bool(s) and len(s) <= 100 and all(c.isalnum() or c in "-_" for c in s)


def take(session_id: str) -> list:
    """Claim and read this session's pending messages."""
    inbox = data_dir() / "inbox" / f"{session_id}.jsonl"
    claimed = inbox.with_name(f"{session_id}.taking-{os.getpid()}")
    try:
        os.rename(inbox, claimed)  # atomic: a concurrent hook finds nothing
    except FileNotFoundError:
        return []
    messages = []
    for line in claimed.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            m = json.loads(line)
        except ValueError:
            continue
        if isinstance(m, dict) and str(m.get("text", "")).strip():
            messages.append(m)
    claimed.unlink(missing_ok=True)
    return messages


def log_delivery(session_id: str, event: str, messages: list) -> None:
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    with open(data_dir() / "delivered.jsonl", "a", encoding="utf-8") as f:
        for m in messages:
            f.write(json.dumps({"id": m.get("id"), "session_id": session_id, "text": m.get("text"),
                                "sent_at": m.get("at"), "delivered_at": now, "via": event}) + "\n")


def render(messages: list) -> str:
    # Just the prefix, as a tmux-typed message gets: the hotswap skill says what it means.
    return "\n".join(f"[Hot Swap] {m['text'].strip()}" for m in messages)

def main() -> None:
    try:
        event = json.load(sys.stdin)
    except ValueError:
        return
    session_id = str(event.get("session_id") or "")
    name = event.get("hook_event_name") or ""
    if not safe_id(session_id) or event.get("agent_id"):
        return  # subagents don't take the main session's mail
    try:
        stop = limit_guard(event, session_id, name)
    except OSError:
        stop = None  # never break a session over the guard's files
    if stop is not None:
        if stop:
            print(json.dumps(stop))
        return  # paused (messages wait for the resume), or StopFailure, which takes none
    messages = take(session_id)
    if not messages:
        return
    try:
        log_delivery(session_id, name, messages)
    except OSError:
        pass
    text = render(messages)
    if name == "Stop":
        out = {"decision": "block", "reason": text}
    else:
        out = {"hookSpecificOutput": {"hookEventName": name, "additionalContext": text}}
    print(json.dumps(out))


if __name__ == "__main__":
    main()
