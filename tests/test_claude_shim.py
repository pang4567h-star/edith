"""npm's claude.cmd goes through cmd.exe, which cuts a command at a newline."""
import claude_env
from brain import Brain, BrainConfig


def _npm(tmp_path, with_exe=True):
    shim = tmp_path / "claude.CMD"
    shim.write_text("@echo off")
    exe = tmp_path / "node_modules" / "@anthropic-ai" / "claude-code" / "bin" / "claude.exe"
    if with_exe:
        exe.parent.mkdir(parents=True)
        exe.write_text("")
    return shim, exe


def test_the_shim_is_stepped_past(tmp_path):
    shim, exe = _npm(tmp_path)
    assert claude_env.split_command(str(shim)) == [str(exe)]


def test_a_shim_with_nothing_behind_it_is_left_alone(tmp_path):
    shim, _ = _npm(tmp_path, with_exe=False)
    assert claude_env.split_command(str(shim)) == [str(shim)]


def test_the_tools_come_before_the_prompt(tmp_path):
    cmd = Brain(BrainConfig(home=tmp_path, claude_path="claude", mcp_config=tmp_path / "mcp.json")).command()
    assert cmd.index("--mcp-config") < cmd.index("--append-system-prompt")
