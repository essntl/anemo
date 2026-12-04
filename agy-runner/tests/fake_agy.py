#!/usr/bin/env python3
"""Fake `agy` CLI for testing agy-runner end-to-end without a Google account.

Implements the CLI surface used by agy-runner:
  - `agy --version`
  - `agy usage --output-format json`
  - `agy models`
  - `agy acp --disable-telemetry` (JSON-RPC 2.0 over stdio + real HTTP
    Streamable MCP 2025-03-26 calls to the URL in `.agents/mcp_config.json`)

Test configuration is read from `$HOME/.fake_agy_config.json` and recorded
observations/persisted sessions live in `$HOME/.fake_agy_state.json`, so this
script works cleanly even when invoked through `cli_exec.py` (which strips all
non-allowlisted environment variables except HOME, PATH, etc.).
"""

import fcntl
import json
import os
import signal
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any

HOME = Path(os.environ.get("HOME", "/tmp"))  # noqa: S108
CONFIG_PATH = HOME / ".fake_agy_config.json"
STATE_PATH = HOME / ".fake_agy_state.json"
LOCK_PATH = HOME / ".fake_agy_state.lock"


def _load_config() -> dict[str, Any]:
    if not CONFIG_PATH.is_file():
        return {}
    try:
        return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _default_state() -> dict[str, Any]:
    return {
        "env_dumps": [],
        "sessions": {},
        "session_mcp_servers": [],
        "model_calls": 0,
        "script_idx": 0,
        "permission_outcomes": [],
        "set_models": [],
        "set_configs": [],
        "mcp_tool_lists": [],
        "mcp_tool_results": [],
        "prompts_received": [],
        "mcp_session_ids": [],
        "mcp_initialized_status": [],
    }


def _update_state(fn: Any) -> Any:
    HOME.mkdir(parents=True, exist_ok=True)
    with LOCK_PATH.open("a+", encoding="utf-8") as lock_file:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        try:
            if STATE_PATH.is_file():
                try:
                    state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    state = _default_state()
            else:
                state = _default_state()
            result = fn(state)
            tmp = STATE_PATH.with_suffix(".tmp")
            tmp.write_text(json.dumps(state, indent=2), encoding="utf-8")
            tmp.replace(STATE_PATH)
            return result
        finally:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


def _mcp_post(
    url: str, payload: dict[str, Any], session_id: str | None = None, timeout: float = 30.0
) -> tuple[int, dict[str, str], Any]:
    body = json.dumps(payload).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }
    if session_id:
        headers["Mcp-Session-Id"] = session_id
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")  # noqa: S310
    with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310
        status = resp.status
        resp_headers = {k.lower(): v for k, v in resp.headers.items()}
        raw = resp.read().decode("utf-8")
        data = json.loads(raw) if raw.strip() else None
        return status, resp_headers, data


def _extract_mcp_url(mcp_servers: Any) -> str | None:
    if not isinstance(mcp_servers, list):
        return None
    for entry in mcp_servers:
        if (
            isinstance(entry, dict)
            and entry.get("name") == "anemo"
            and entry.get("type") == "http"
            and isinstance(entry.get("url"), str)
        ):
            return entry["url"]
    return None


class FakeAcpServer:
    def __init__(self, config: dict[str, Any]) -> None:
        self.config = config
        self.stdout_lock = threading.Lock()
        self.pending_lock = threading.Lock()
        self.pending_client: dict[int, tuple[threading.Event, dict[str, Any]]] = {}
        self.next_server_req_id = 1000
        self.cancel_event = threading.Event()
        self.mcp_session_id: str | None = None
        self.mcp_ready = False
        self.mcp_url: str | None = None

    def send(self, msg: dict[str, Any]) -> None:
        line = json.dumps(msg, separators=(",", ":")) + "\n"
        with self.stdout_lock:
            sys.stdout.write(line)
            sys.stdout.flush()

    def send_result(self, req_id: Any, result: dict[str, Any]) -> None:
        self.send({"jsonrpc": "2.0", "id": req_id, "result": result})

    def send_error(self, req_id: Any, code: int, message: str) -> None:
        self.send({"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}})

    def send_update(self, session_id: str, update: dict[str, Any]) -> None:
        self.send(
            {
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {"sessionId": session_id, "update": update},
            }
        )

    def request_permission(self, params: dict[str, Any]) -> dict[str, Any]:
        with self.pending_lock:
            self.next_server_req_id += 1
            req_id = self.next_server_req_id
            ev = threading.Event()
            holder: dict[str, Any] = {}
            self.pending_client[req_id] = (ev, holder)
        self.send(
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "method": "session/request_permission",
                "params": params,
            }
        )
        ev.wait(timeout=10.0)
        with self.pending_lock:
            self.pending_client.pop(req_id, None)
        return holder.get("response", {})

    def _ensure_mcp_handshake(self) -> None:
        if self.mcp_ready or not self.mcp_url:
            return
        status, headers, init_res = _mcp_post(
            self.mcp_url,
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": {"name": "fake-agy", "version": "1.5.23"},
                },
            },
        )
        assert status == 200 and init_res["result"]["protocolVersion"] == "2025-03-26"
        self.mcp_session_id = headers.get("mcp-session-id")
        notif_status, _, _ = _mcp_post(
            self.mcp_url,
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            session_id=self.mcp_session_id,
        )
        _, _, tools_res = _mcp_post(
            self.mcp_url,
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
            session_id=self.mcp_session_id,
        )

        def _rec(st: dict[str, Any]) -> None:
            st["mcp_session_ids"].append(self.mcp_session_id)
            st["mcp_initialized_status"].append(notif_status)
            st["mcp_tool_lists"].append(tools_res["result"]["tools"])

        _update_state(_rec)
        self.mcp_ready = True

    def _next_step(self) -> dict[str, Any]:
        script = self.config.get("script") or []

        def _pop(st: dict[str, Any]) -> dict[str, Any]:
            idx = st["script_idx"]
            st["script_idx"] = idx + 1
            if idx < len(script):
                return script[idx]
            return {"text": "default fake reply"}

        return _update_state(_pop)

    def _run_prompt(self, req_id: Any, params: dict[str, Any]) -> None:
        self.cancel_event.clear()
        session_id = str(params.get("sessionId") or "")
        prompt_blocks = params.get("prompt") or []

        def _record_prompt(st: dict[str, Any]) -> None:
            st["model_calls"] += 1
            st["prompts_received"].append({"sessionId": session_id, "prompt": prompt_blocks})

        _update_state(_record_prompt)
        step = self._next_step()

        if "error" in step:
            err = step["error"]
            self.send_error(req_id, err.get("code", -32000), err.get("message", "fake error"))
            return

        if "request_permission" in step:
            perm_resp = self.request_permission(step["request_permission"])

            def _rec_perm(st: dict[str, Any]) -> None:
                st["permission_outcomes"].append(perm_resp)

            _update_state(_rec_perm)

        if step.get("thinking"):
            self.send_update(
                session_id,
                {
                    "sessionUpdate": "agent_thought_chunk",
                    "content": {"type": "text", "text": step["thinking"]},
                },
            )

        if step.get("text"):
            text = str(step["text"])
            mid = max(1, len(text) // 2)
            for chunk in (text[:mid], text[mid:]):
                if chunk:
                    self.send_update(
                        session_id,
                        {
                            "sessionUpdate": "agent_message_chunk",
                            "content": {"type": "text", "text": chunk},
                        },
                    )

        if step.get("usage_update"):
            self.send_update(
                session_id,
                {"sessionUpdate": "usage_update", **step["usage_update"]},
            )

        if step.get("stall"):
            wait_s = float(step["stall"]) if isinstance(step["stall"], (int, float)) else 30.0
            if self.cancel_event.wait(timeout=wait_s):
                self.send_result(req_id, {"stopReason": "cancelled"})
                return

        tool_calls = step.get("tool_calls") or []
        if tool_calls:
            self._ensure_mcp_handshake()
            assert self.mcp_url is not None
            results: list[Any] = [None] * len(tool_calls)
            errors: list[Exception | None] = [None] * len(tool_calls)
            done_events = [threading.Event() for _ in tool_calls]

            def _call_one(idx: int, tc: dict[str, Any]) -> None:
                try:
                    _, _, resp = _mcp_post(
                        self.mcp_url,  # type: ignore[arg-type]
                        {
                            "jsonrpc": "2.0",
                            "id": 100 + idx,
                            "method": "tools/call",
                            "params": {"name": tc["name"], "arguments": tc.get("arguments") or {}},
                        },
                        session_id=self.mcp_session_id,
                        timeout=60.0,
                    )
                    results[idx] = resp.get("result") if isinstance(resp, dict) else resp
                except Exception as exc:  # noqa: BLE001
                    errors[idx] = exc
                finally:
                    done_events[idx].set()

            for i, tc in enumerate(tool_calls):
                t = threading.Thread(target=_call_one, args=(i, tc), daemon=True)
                t.start()
                if step.get("parallel_stagger_s"):
                    time.sleep(float(step["parallel_stagger_s"]))

            while not all(ev.is_set() for ev in done_events):
                if self.cancel_event.wait(timeout=0.02):
                    self.send_result(req_id, {"stopReason": "cancelled"})
                    return

            def _rec_tools(st: dict[str, Any]) -> None:
                st["mcp_tool_results"].append(results)
                st["model_calls"] += 1

            _update_state(_rec_tools)

            if step.get("after_tools_thinking"):
                self.send_update(
                    session_id,
                    {
                        "sessionUpdate": "agent_thought_chunk",
                        "content": {"type": "text", "text": step["after_tools_thinking"]},
                    },
                )
            if step.get("after_tools_text"):
                self.send_update(
                    session_id,
                    {
                        "sessionUpdate": "agent_message_chunk",
                        "content": {"type": "text", "text": step["after_tools_text"]},
                    },
                )

        result_payload: dict[str, Any] = {"stopReason": step.get("stop_reason", "end_turn")}
        if step.get("result_usage"):
            result_payload["usage"] = step["result_usage"]
        if step.get("meta_usage"):
            result_payload["_meta"] = {"usage": step["meta_usage"]}
        self.send_result(req_id, result_payload)

    def serve(self) -> None:
        # Exit cleanly on SIGTERM without touching model_calls or writing anything.
        signal.signal(signal.SIGTERM, lambda *_: os._exit(0))

        def _rec_env(st: dict[str, Any]) -> None:
            st["env_dumps"].append(dict(os.environ))

        _update_state(_rec_env)

        config_options = [
            {
                "id": "thought_level",
                "category": "thought_level",
                "name": "Thinking Effort",
                "options": [
                    {"value": "low", "name": "Low"},
                    {"value": "medium", "name": "Medium"},
                    {"value": "high", "name": "High"},
                ],
            }
        ]

        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if not isinstance(msg, dict):
                continue

            # Response to a server-to-client request (e.g. session/request_permission).
            if "id" in msg and "method" not in msg:
                req_id = msg["id"]
                with self.pending_lock:
                    entry = self.pending_client.get(req_id)
                if entry is not None:
                    ev, holder = entry
                    holder["response"] = msg
                    ev.set()
                continue

            method = msg.get("method")
            req_id = msg.get("id")
            params = msg.get("params") or {}

            if method == "initialize":
                init_err = self.config.get("init_error")
                if init_err:
                    self.send_error(req_id, init_err.get("code", -32000), init_err.get("message", "init failed"))
                else:
                    self.send_result(
                        req_id,
                        {
                            "protocolVersion": 1,
                            "agentCapabilities": {},
                            "agentInfo": {"name": "fake-agy", "version": "1.5.23"},
                        },
                    )
            elif method == "session/new":
                sid = f"agy-sess-{uuid.uuid4().hex[:12]}"
                cwd = params.get("cwd")
                mcp_servers = params.get("mcpServers") or []
                self.mcp_url = _extract_mcp_url(mcp_servers)
                self.mcp_ready = False

                def _add_sess(
                    st: dict[str, Any],
                    _sid: str = sid,
                    _cwd: Any = cwd,
                    _mcps: Any = mcp_servers,
                ) -> None:
                    st["sessions"][_sid] = {"cwd": _cwd}
                    st["session_mcp_servers"].append({"method": "session/new", "mcpServers": _mcps})

                _update_state(_add_sess)
                self.send_result(req_id, {"sessionId": sid, "configOptions": config_options})
            elif method == "session/resume":
                sid = str(params.get("sessionId") or "")
                mcp_servers = params.get("mcpServers") or []
                self.mcp_url = _extract_mcp_url(mcp_servers)
                self.mcp_ready = False

                def _has_sess(
                    st: dict[str, Any], _sid: str = sid, _mcps: Any = mcp_servers
                ) -> bool:
                    st["session_mcp_servers"].append({"method": "session/resume", "mcpServers": _mcps})
                    return _sid in st["sessions"]

                exists = _update_state(_has_sess)
                if self.config.get("fail_resume") or not exists:
                    self.send_error(req_id, -32002, f"Session not found: {sid}")
                else:
                    self.send_result(req_id, {"sessionId": sid, "configOptions": config_options})
            elif method == "session/set_model":
                model_id = params.get("modelId")
                if model_id == "bad-model":
                    self.send_error(
                        req_id, -32602, f"Model {model_id} is not recognized as a known model"
                    )
                else:
                    _update_state(lambda st, _p=params: st["set_models"].append(_p))
                    self.send_result(req_id, {})
            elif method == "session/set_config_option":
                _update_state(lambda st, _p=params: st["set_configs"].append(_p))
                self.send_result(req_id, {})
            elif method == "session/close":
                self.send_result(req_id, {})
            elif method == "session/cancel":
                self.cancel_event.set()
            elif method == "session/prompt":
                t = threading.Thread(target=self._run_prompt, args=(req_id, params), daemon=True)
                t.start()
            elif req_id is not None:
                self.send_error(req_id, -32601, f"Method not found: {method}")


def main() -> int:
    config = _load_config()
    args = sys.argv[1:]
    if not args:
        return 1
    if args[0] == "--version":
        print(config.get("version", "agy 1.5.23"))
        return 0
    if args[0] == "usage":
        if not config.get("logged_in", True):
            print("Not logged in. Please sign in with `agy acp --login`.", file=sys.stderr)
            return 1
        usage_json = config.get(
            "usage_json",
            {
                "command": {
                    "data": {
                        "groups": [
                            {"name": "gemini-pro", "remainingPercent": 85},
                            {"name": "claude", "remainingPercent": 90},
                        ]
                    }
                }
            },
        )
        print(json.dumps(usage_json))
        return 0
    if args[0] == "models":
        if not config.get("logged_in", True):
            print("Authentication required. Please sign in.", file=sys.stderr)
            return 1
        models_out = config.get(
            "models_output",
            "MODEL               NAME\n"
            "gemini-2.5-pro      Gemini 2.5 Pro\n"
            "claude-sonnet-4-5   Claude Sonnet 4.5\n",
        )
        print(models_out, end="")
        return 0
    if args[0] == "acp":
        FakeAcpServer(config).serve()
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
