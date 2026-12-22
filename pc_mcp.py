#!/usr/bin/env python3
"""The tool server of a PC task: `pc_control`, over stdio MCP.

A PC task is a run like any other (`RunExecutor`), except that this server is
ALL its Claude Code process gets: no shell, no files, no web, and none of
EDITH's own tools. It has to read a screen full of strangers' text to work, so
it is kept apart from everything that text could reach through the brain.

It acts from inside the run's own process tree, so cancelling the run stops
the hands with it. Every action answers with a fresh picture, which saves the
model a second call to see what happened.
"""
from __future__ import annotations

import base64
import json
import sys

from edith_mcp import PROTOCOL_VERSION, _error, _result
from pc_control import Controller, PCError, windows_controller

_XY = {"x": {"type": "number"}, "y": {"type": "number"}}


def _tool(name: str, description: str, properties: dict, required: list[str]) -> dict:
    return {"name": name, "description": description,
            "inputSchema": {"type": "object", "properties": properties, "required": required}}


TOOL_SPECS = [
    _tool("screenshot", "See a display. x and y everywhere else are pixels of the "
          "latest picture. Display 1 is the main one.",
          {"display": {"type": "integer"}}, []),
    _tool("windows", "The open windows by name, front one marked.", {}, []),
    _tool("open_app", "Start a program from the Start menu by name.",
          {"name": {"type": "string"}}, ["name"]),
    _tool("open_url", "Open a web address in the user's browser.",
          {"url": {"type": "string"}}, ["url"]),
    _tool("focus_window", "Bring forward the open window whose title contains this.",
          {"title": {"type": "string"}}, ["title"]),
    _tool("click", "Click. count 2 is a double click.",
          {**_XY, "button": {"type": "string", "enum": ["left", "right", "middle"]},
           "count": {"type": "integer"}}, ["x", "y"]),
    _tool("drag", "Press at x,y and release at to_x,to_y.",
          {**_XY, "to_x": {"type": "number"}, "to_y": {"type": "number"}},
          ["x", "y", "to_x", "to_y"]),
    _tool("scroll", "Turn the wheel over a point. Positive is up, negative is down.",
          {**_XY, "amount": {"type": "integer"}}, ["x", "y", "amount"]),
    _tool("type_text", "Type text where the cursor is, Korean included. A line break "
          "presses Enter, which SENDS the message in most chat apps.",
          {"text": {"type": "string"}}, ["text"]),
    _tool("press", "Press a key or shortcut: enter, ctrl+s, alt+f4.",
          {"keys": {"type": "string"}}, ["keys"]),
    _tool("wait", "Wait up to 5 seconds for something to load.",
          {"seconds": {"type": "number"}}, ["seconds"]),
]


def call(pc: Controller, name: str, a: dict) -> tuple[str, bytes | None]:
    """(text, picture). Raises PCError with the reason when refused."""
    said = "Done."
    if name == "screenshot":
        png, seen = pc.screenshot(a.get("display"))
        return seen, png
    if name == "windows":
        return pc.windows(), None
    if name == "open_app":
        said = f"Opened {pc.open_app(str(a.get('name') or ''))}."
    elif name == "open_url":
        pc.open_url(str(a.get("url") or ""))
    elif name == "focus_window":
        said = f"In front: {pc.focus_window(str(a.get('title') or ''))}."
    elif name == "click":
        pc.click(a.get("x"), a.get("y"), a.get("button") or "left", a.get("count") or 1)
    elif name == "drag":
        pc.drag(a.get("x"), a.get("y"), a.get("to_x"), a.get("to_y"))
    elif name == "scroll":
        pc.scroll(a.get("x"), a.get("y"), a.get("amount") or 0)
    elif name == "type_text":
        pc.type_text(str(a.get("text") or ""))
    elif name == "press":
        pc.press(str(a.get("keys") or ""))
    elif name == "wait":
        pc.wait(a.get("seconds") or 1)
    else:
        raise PCError(f"unknown tool {name}")
    try:
        png, seen = pc.after()
    except PCError as e:
        # The action DID happen; losing the picture must not read as failure.
        return f"{said} But no picture came back: {e}", None
    return f"{said} {seen}", png


def handle(msg: dict, pc: Controller) -> dict | None:
    if "id" not in msg:
        return None                       # a notification gets no reply
    rid, method = msg["id"], msg.get("method")
    if method == "initialize":
        return {"jsonrpc": "2.0", "id": rid, "result": {
            "protocolVersion": PROTOCOL_VERSION, "capabilities": {"tools": {}},
            "serverInfo": {"name": "pc", "version": "1.0.0"}}}
    if method == "ping":
        return {"jsonrpc": "2.0", "id": rid, "result": {}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": rid, "result": {"tools": TOOL_SPECS}}
    if method != "tools/call":
        return _error(rid, -32601, f"Unknown method: {method}")
    params = msg.get("params") or {}
    try:
        text, png = call(pc, params.get("name", ""), params.get("arguments") or {})
    except PCError as e:
        return _result(rid, False, f"Refused: {e}.")
    except Exception as e:
        return _result(rid, False, f"That failed: {type(e).__name__}: {e}")
    image = {"type": "image", "data": base64.b64encode(png).decode(),
             "mimeType": "image/png"} if png else None
    return _result(rid, True, text, image)


def main() -> None:
    pc = windows_controller()
    for line in sys.stdin:
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if not isinstance(msg, dict):
            continue
        reply = handle(msg, pc)
        if reply is not None:
            sys.stdout.write(json.dumps(reply) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
