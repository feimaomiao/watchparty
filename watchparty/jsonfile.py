from __future__ import annotations

import json
import os

type Json = None | bool | int | float | str | list[Json] | dict[str, Json]


def write_json(
    path: str,
    data: object,
    mkdir: bool = False,
    errors: str = "strict",
    private: bool = False,
    indent: int | None = None,
    ensure_ascii: bool = True,
) -> None:
    tmp = path + ".tmp"
    try:
        if mkdir:
            os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        with open(tmp, "w", encoding="utf-8", errors=errors) as f:
            if private:
                os.chmod(tmp, 0o600)
            # dumps, not dump: only dumps uses CPython's C encoder.
            f.write(json.dumps(data, indent=indent, ensure_ascii=ensure_ascii))
        os.replace(tmp, path)
    except (OSError, ValueError):
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
