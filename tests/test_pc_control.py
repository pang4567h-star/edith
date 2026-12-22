"""Doing things on the user's PC: the rules on the hands, the tool server, and
the run that carries it. Nothing here touches a real mouse, screen or claude."""
import asyncio
import importlib
import json

import pytest

import pc_control
import pc_mcp
from pc_control import Controller, PCError, View, match_app, parse_keys, to_screen


class Fake:
    def __init__(self):
        self.at = (500, 500)
        self.front = "notepad.exe"
        self.under = "notepad.exe"
        self.did = []

    def pointer(self): return self.at
    def foreground_process(self): return self.front
    def process_at(self, x, y): return self.under
    def foreground_title(self): return "제목 없음 - 메모장"
    def windows(self): return ["메모장: 제목 없음 (front)"]
    def apps(self): return [("메모장", "Notepad!App"), ("그림판", "Paint!App"),
                            ("명령 프롬프트", r"{X}\cmd.exe")]
    def capture(self, display): return b"png", View((0, 0, 2560, 1440), 1280, 720)
    def focus(self, title): return "메모장" if title == "메모장" else ""

    def click(self, x, y, button, count):
        self.did.append(("click", x, y, button, count))
        self.at = (x, y)

    def __getattr__(self, name):
        return lambda *a: self.did.append((name, *a))


@pytest.fixture
def pc():
    fake, state = Fake(), {"gaming": False}
    c = Controller(fake, lambda: state["gaming"], sleep=lambda s: None)
    c.fake, c.state = fake, state
    c.screenshot()
    return c


def test_a_click_lands_where_the_picture_said(pc):
    pc.click(640, 360)
    assert pc.fake.did == [("click", 1281, 721, "left", 1)]


def test_a_second_monitor_is_offset_and_edges_are_refused():
    view = View((2560, 0, 4480, 1080), 1280, 720)
    assert to_screen(view, 0, 0) == (2560, 0)
    for x, y in ((-1, 0), (1280, 5), (5, 720)):
        with pytest.raises(PCError):
            to_screen(view, x, y)


def test_nothing_is_clicked_before_a_picture():
    with pytest.raises(PCError, match="screenshot"):
        Controller(Fake(), lambda: False).click(1, 1)


ACTIONS = [lambda c: c.click(5, 5), lambda c: c.drag(5, 5, 9, 9), lambda c: c.scroll(5, 5, 1),
           lambda c: c.type_text("a"), lambda c: c.press("enter"), lambda c: c.open_app("메모장"),
           lambda c: c.open_url("https://example.com"), lambda c: c.focus_window("메모장")]


@pytest.mark.parametrize("act", ACTIONS)
def test_no_action_reaches_a_game(pc, act):
    pc.state["gaming"] = True
    with pytest.raises(PCError, match="game"):
        act(pc)
    assert pc.fake.did == []


@pytest.mark.parametrize("act", ACTIONS)
def test_the_user_taking_the_mouse_stops_everything_for_good(pc, act):
    pc.click(100, 100)
    pc.fake.did.clear()
    back = pc.fake.at
    pc.fake.at = (back[0] + 200, back[1])
    with pytest.raises(PCError, match="STOP"):
        act(pc)
    pc.fake.at = back                       # putting it back does not resume
    with pytest.raises(PCError, match="STOP"):
        act(pc)
    assert pc.fake.did == []


def test_a_nudge_is_not_a_takeover(pc):
    pc.click(100, 100)
    pc.fake.at = (pc.fake.at[0] + 5, pc.fake.at[1])
    pc.type_text("안녕")
    assert ("type_text", "안녕") in pc.fake.did


@pytest.mark.parametrize("process", ["WindowsTerminal.exe", "powershell.exe", "claude.exe",
                                     "electron.exe", "SearchHost.exe"])
def test_off_limits_windows(pc, process):
    pc.fake.front = pc.fake.under = process
    for act in (lambda: pc.click(5, 5), lambda: pc.type_text("dir"), lambda: pc.press("enter")):
        with pytest.raises(PCError, match="off limits"):
            act()
    assert pc.fake.did == []


def test_apps_are_matched_by_name_and_a_shell_is_refused(pc):
    assert pc.open_app("메모장") == "메모장"
    assert ("launch_app", "Notepad!App") in pc.fake.did
    with pytest.raises(PCError, match="off limits"):
        pc.open_app("명령 프롬프트")
    with pytest.raises(PCError, match="several"):
        match_app("chrome", [("Chrome A", "a"), ("Chrome B", "b")])
    assert match_app("chrome", [("Google Chrome", "a"), ("Chrome", "b")])[1] == "b"


@pytest.mark.parametrize("url", ["file:///c:/x.exe", "calc.exe", "javascript:alert(1)",
                                 "https://a.b\nc", "ms-settings:", ""])
def test_only_web_addresses_open(pc, url):
    with pytest.raises(PCError):
        pc.open_url(url)
    assert pc.fake.did == []


def test_keys():
    assert parse_keys("Ctrl+Shift+S") == [0x11, 0x10, ord("S")]
    assert parse_keys("ctrl++") == [0x11, 0xBB]
    assert parse_keys("f12") == [0x7B]
    for bad in ("win", "win+r", "win+x", "win+l", "ctrl+esc", "ctrl+shift+esc", "a+b", "nope", ""):
        with pytest.raises(PCError):
            parse_keys(bad)


# -- the tool server --------------------------------------------------------

def _call(pc, name, **arguments):
    return pc_mcp.handle({"id": 1, "method": "tools/call",
                          "params": {"name": name, "arguments": arguments}}, pc)["result"]


def test_every_action_answers_with_a_picture(pc):
    out = _call(pc, "type_text", text="안녕")
    assert not out["isError"]
    assert out["content"][1]["type"] == "image"


def test_a_refusal_is_an_error_with_its_reason(pc):
    pc.state["gaming"] = True
    out = _call(pc, "click", x=5, y=5)
    assert out["isError"] and "game" in out["content"][0]["text"]


def test_a_lost_picture_does_not_deny_the_action(pc):
    def gone(_display):
        raise PCError("locked")
    pc.fake.capture = gone
    out = _call(pc, "press", keys="enter")
    assert not out["isError"] and "Done." in out["content"][0]["text"]


def test_every_offered_tool_is_handled(pc):
    for spec in pc_mcp.TOOL_SPECS:
        out = _call(pc, spec["name"])
        assert "unknown tool" not in out["content"][0]["text"]
    assert "unknown tool" in _call(pc, "shell")["content"][0]["text"]


# -- the run ----------------------------------------------------------------

@pytest.fixture
def server(monkeypatch, tmp_path):
    monkeypatch.setenv("EDITH_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("EDITH_BRAIN_AUTOSTART", "0")
    import data_paths
    importlib.reload(data_paths)
    import run_store
    importlib.reload(run_store)
    import server as s
    importlib.reload(s)
    run_store.init_db()

    class Executor:
        spawned, cancelled = [], []

        async def spawn(self, prompt, name, path, origin, resume_from=None,
                        timeout_sec=0, model=None, extra_args=None):
            rid = run_store.create_run(prompt, name, path, origin, resume_from)
            self.spawned.append({"prompt": prompt, "origin": origin,
                                 "resume_from": resume_from, "extra": extra_args})
            return rid

        async def cancel(self, rid):
            self.cancelled.append(rid)
            run_store.update_run(rid, status=run_store.RunStatus.CANCELLED)
            return True

    class Speech:
        said = []

        async def say(self, line, priority=None):
            self.said.append(line)

    ex, sp = Executor(), Speech()
    ex.spawned, ex.cancelled, sp.said = [], [], []
    monkeypatch.setattr(s, "run_executor_instance", ex)
    monkeypatch.setattr(s, "speech", sp)
    monkeypatch.setattr(s.sys, "platform", "win32")
    monkeypatch.setattr(s.game_watch, "gaming", lambda: False)
    return s


def test_a_task_gets_the_pc_tools_and_nothing_else(server):
    asyncio.run(server.tool_control_pc({"task": "메모장 열어"}))
    (run,) = server.run_executor_instance.spawned
    assert run["prompt"] == "메모장 열어" and run["origin"] == "pc"
    extra = run["extra"]
    assert extra[extra.index("--tools") + 1] == ""
    assert "--strict-mcp-config" in extra
    assert list(json.loads(extra[extra.index("--mcp-config") + 1])["mcpServers"]) == ["pc"]
    assert "control_pc" in server.ACTING_TOOLS


def test_one_task_at_a_time_and_none_in_a_game(server, monkeypatch):
    asyncio.run(server.tool_control_pc({"task": "a"}))
    assert "still on" in asyncio.run(server.tool_control_pc({"task": "b"}))
    asyncio.run(server._stop_pc_task())
    monkeypatch.setattr(server.game_watch, "gaming", lambda: True)
    assert "game" in asyncio.run(server.tool_control_pc({"task": "c"}))
    assert len(server.run_executor_instance.spawned) == 1


def test_an_answer_resumes_the_task_that_asked(server):
    asyncio.run(server.tool_control_pc({"task": "메일 써줘"}))
    first = server._active_pc_run()["id"]
    server.run_store.update_run(first, status="succeeded", result_text="보낼까요?")
    asyncio.run(server.tool_control_pc({"task": "응, 보내", "resume": True}))
    assert server.run_executor_instance.spawned[1]["resume_from"] == first


def test_the_result_is_spoken_and_reaches_the_brain_only_in_a_block(server):
    run = {"id": "x", "origin": "pc", "project_name": "PC", "status": "succeeded",
           "result_text": "**메모장**에 적었어요."}
    asyncio.run(server._announce_pc_task(run))
    assert server.speech.said == ["메모장에 적었어요."]
    header, _, block = server._describe_run(run, with_reason=True).partition("\n")
    assert "메모장" not in header and "메모장" in block


def test_stop_words(server):
    for yes in ("멈춰", "그만!", "이디스 멈춰줘", "이디스, 중지해", "작업 취소해", "stop"):
        assert server._is_pc_stop_command(yes), yes
    for no in ("음악 멈춰줘", "그만두고 싶다는 메일 써줘", "예약 취소해줘", ""):
        assert not server._is_pc_stop_command(no), no
    asyncio.run(server.tool_control_pc({"task": "a"}))
    asyncio.run(server._stop_pc_task())
    assert len(server.run_executor_instance.cancelled) == 1
    assert server._active_pc_run() is None


def test_the_dashboard_cannot_retry_it_with_a_shell(server):
    rid = server.run_store.create_run("a", "PC", "x", "pc")
    server.run_store.update_run(rid, status="succeeded")
    assert asyncio.run(server.api_retry_run(rid)).status_code == 409
    assert server.run_executor_instance.spawned == []


def test_pictures_are_blanked_before_an_event_is_stored():
    import stream_parser
    event = {"message": {"content": [{"type": "tool_result", "content": [
        {"type": "text", "text": "data"},
        {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "AAAA"}}]}]},
        "tool_use_result": [{"type": "image", "data": "BBBB", "mimeType": "image/png"}]}
    assert stream_parser.drop_images(event)
    assert "AAAA" not in str(event) and "BBBB" not in str(event)
    assert not stream_parser.drop_images({"text": "x", "data": "kept"})


def test_extra_args_go_last_on_the_command_line():
    import run_executor
    cmd = run_executor.RunExecutor(None, claude_path="claude")._command("id", None, None, ["--tools", ""])
    assert cmd[-2:] == ["--tools", ""]
