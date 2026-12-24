"""Tests for the PreToolUse hook — the core governance gate."""

import io
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest


HOOKS_DIR = Path(__file__).resolve().parent.parent
PRETOOL = HOOKS_DIR / "sidclaw_pretool.py"


# Strip ambient SIDCLAW_* so a developer shell (or .claude/settings.json, which
# exports SIDCLAW_HOOK_MODE=observe for this repo's own hooks) cannot leak in and
# silently invert a fail-closed assertion. Tests set every var they depend on.
_CLEAN_ENV = {k: v for k, v in os.environ.items() if not k.startswith("SIDCLAW_")}


def _run_hook(payload: dict, env: dict, script: Path = PRETOOL, raw_input: str | None = None):
    proc = subprocess.run(
        [sys.executable, str(script)],
        input=json.dumps(payload) if raw_input is None else raw_input,
        capture_output=True,
        text=True,
        env={**_CLEAN_ENV, **env},
    )
    return proc.returncode, proc.stdout, proc.stderr


def test_ungoverned_tool_passes_through():
    # Read is not governed — the hook must exit 0 without calling SidClaw.
    code, stdout, stderr = _run_hook(
        {"tool_name": "Read", "tool_input": {"file_path": "README.md"}},
        env={
            "SIDCLAW_BASE_URL": "",
            "SIDCLAW_API_KEY": "",
            "SIDCLAW_FAIL_OPEN": "false",
        },
    )
    assert code == 0


def test_sidclaw_missing_env_fails_closed_for_governed_tool():
    code, _, stderr = _run_hook(
        {"tool_name": "Bash", "tool_input": {"command": "rm -rf /"}},
        env={
            "SIDCLAW_BASE_URL": "",
            "SIDCLAW_API_KEY": "",
            "SIDCLAW_FAIL_OPEN": "false",
        },
    )
    assert code == 2
    assert "SidClaw" in stderr


def test_sidclaw_missing_config_fails_closed_even_with_fail_open():
    # Missing/blank config is a misconfiguration, not a transient transport
    # failure — it must fail closed even when SIDCLAW_FAIL_OPEN=true, so an
    # operator cannot silently disable governance by forgetting to set the URL
    # or key.
    code, _, stderr = _run_hook(
        {"tool_name": "Bash", "tool_input": {"command": "ls"}},
        env={
            "SIDCLAW_BASE_URL": "",
            "SIDCLAW_API_KEY": "",
            "SIDCLAW_FAIL_OPEN": "true",
        },
    )
    assert code == 2
    assert "SidClaw" in stderr


def test_legacy_observe_mode_cannot_release_governed_action():
    code, _, _ = _run_hook(
        {"tool_name": "Bash", "tool_input": {"command": "rm -rf /"}},
        env={
            "SIDCLAW_BASE_URL": "",
            "SIDCLAW_API_KEY": "",
            "SIDCLAW_HOOK_MODE": "observe",
        },
    )
    assert code == 2


def test_empty_stdin_is_noop():
    proc = subprocess.run(
        [sys.executable, str(PRETOOL)],
        input="",
        capture_output=True,
        text=True,
        env={**os.environ, "SIDCLAW_BASE_URL": "", "SIDCLAW_API_KEY": ""},
    )
    assert proc.returncode == 0
