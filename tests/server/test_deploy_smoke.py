"""tests/deploy_smoke.py, run as after a deploy.

All of it where it can sign in, and never "OK" for the part it could check without a token.
"""

from __future__ import annotations

import asyncio
import os
import pathlib
import sys
from typing import TYPE_CHECKING

from helpers import chat_ws, default_cfg, scratch_path, serve

from watchparty.app import create_app

if TYPE_CHECKING:
    from watchparty.identity import Whoami

SMOKE = pathlib.Path(__file__).resolve().parents[1] / "deploy_smoke.py"


async def _token_is_alice(token: str) -> str:
    return "alice" if token == "good-token-1" else ""  # ("": no user has this token)


async def _nobody_is_admin(token: str) -> bool:
    return False


def _smoke(identity_check: Whoami | None, token: str = "") -> tuple[int, str]:
    """Run the script against a fresh server -> (exit code, what it printed)."""

    async def scenario() -> tuple[int, str]:
        app = create_app(default_cfg(), scratch_path(), "", identity_check=identity_check, admin_check=_nobody_is_admin)
        runner, base = await serve(app)
        try:
            p = await asyncio.create_subprocess_exec(
                sys.executable,
                str(SMOKE),
                chat_ws(base),
                env=dict(os.environ, WP_SMOKE_TOKEN=token),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
            out, _ = await asyncio.wait_for(p.communicate(), timeout=30)
            assert p.returncode is not None
            return p.returncode, out.decode()
        finally:
            await runner.cleanup()

    return asyncio.run(scenario())


def test_without_a_token_it_is_partial_not_ok() -> None:
    code, out = _smoke(_token_is_alice)
    assert code == 3, out
    assert "SMOKE PARTIAL" in out and "SMOKE OK" not in out


def test_with_a_token_the_whole_check_runs() -> None:
    code, out = _smoke(_token_is_alice, "good-token-1")
    assert code == 0 and "SMOKE OK" in out, out


def test_with_sign_in_off_the_whole_check_runs() -> None:
    code, out = _smoke(None)
    assert code == 0 and "SMOKE OK" in out, out
