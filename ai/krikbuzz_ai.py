#!/usr/bin/env python3
"""Krikbuzz AI engine process.

Krikbuzz's own small AI, written in pure Python with the standard library only.
No external LLM, no API key and no network call. The Node server starts this
script as a child process and talks to it with newline-delimited JSON:

  stdin : {"id": 1, "task": "ask", "payload": {...}}
  stdout: {"id": 1, "ok": true, "result": {...}}

Tasks:
  moderate   -> {"allowed": bool, "reason": str}
  commentary -> {"commentary": "one line for one delivery"}
  ask        -> {"answer": "grounded answer or refusal"}
  summary    -> {"summary": "...", "highlights": [3 lines]} or null
  ping       -> {"pong": true}
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from engine.answer import MatchAnswerer  # noqa: E402
from engine.commentary import CommentaryEngine  # noqa: E402
from engine.moderation import moderate  # noqa: E402
from engine.summary import SummaryWriter  # noqa: E402

VERSION = "1.0"
TASKS = ["moderate", "commentary", "ask", "summary", "ping"]

COMMENTARY = CommentaryEngine()
ANSWERER = MatchAnswerer()
SUMMARY = SummaryWriter()


def handle(task, payload):
    payload = payload if isinstance(payload, dict) else {}
    if task == "moderate":
        return moderate(payload.get("text", ""))
    if task == "commentary":
        return {"commentary": COMMENTARY.commentary(payload.get("ball") or payload)}
    if task == "ask":
        return {"answer": ANSWERER.answer(payload.get("question", ""), payload.get("facts") or {})}
    if task == "summary":
        return SUMMARY.write(payload.get("facts") or {})
    if task == "ping":
        return {"pong": True}
    raise ValueError(f"Unknown task: {task}")


def main():
    out = sys.stdout.buffer

    def emit(obj):
        line = json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n"
        out.write(line.encode("utf-8"))
        out.flush()

    emit({"type": "ready", "engine": "krikbuzz-ai", "version": VERSION, "tasks": TASKS})

    for raw in sys.stdin.buffer:
        line = raw.decode("utf-8", errors="replace").strip()
        if not line:
            continue
        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            result = handle(request.get("task"), request.get("payload"))
            emit({"id": request_id, "ok": True, "result": result})
        except Exception as exc:  # keep serving other requests
            emit({"id": request_id, "ok": False, "error": f"{type(exc).__name__}: {exc}"})


if __name__ == "__main__":
    main()
