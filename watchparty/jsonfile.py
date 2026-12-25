"""JSON state files, written whole or not at all.

JSON state files (config, profiles, chat history, the subtitle-sync index), written so that a crash or a full
disk never leaves one half-written.
"""

from __future__ import annotations

import json
import os

type Json = None | bool | int | float | str | list[Json] | dict[str, Json]  # what json.loads gives back


def write_json(
    path: str,
    data: object,
    mkdir: bool = False,
    errors: str = "strict",
    private: bool = False,
    indent: int | None = None,
    ensure_ascii: bool = True,
) -> None:
    """Write beside `path`, then move it over: the old file stays whole until the new one is complete.

    On failure nothing is left behind and the OSError / ValueError is the caller's to handle.
    errors="backslashreplace": a lone surrogate (UTF-8 can't encode one) is written as its JSON escape and
    loads back as the same string, instead of failing this write and every later one. private: only this user
    may read the file (it holds secrets).
    """
    tmp = path + ".tmp"
    try:
        if mkdir:
            os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        with open(tmp, "w", encoding="utf-8", errors=errors) as f:
            if private:
                os.chmod(tmp, 0o600)
            # dumps, not dump: only dumps has the encoder in C. Every room's chat is written on the event loop
            f.write(json.dumps(data, indent=indent, ensure_ascii=ensure_ascii))
        os.replace(tmp, path)
    except (OSError, ValueError):
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
