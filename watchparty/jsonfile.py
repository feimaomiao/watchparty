"""JSON state files (config, profiles, chat history, the subtitle-sync index), written so that a crash or
a full disk never leaves one half-written."""

import json
import os


def write_json(path, data, mkdir=False, errors="strict", **dump):
    """Write beside `path`, then move it over: the old file stays whole until the new one is complete.
    On failure nothing is left behind and the OSError / ValueError is the caller's to handle.
    errors="backslashreplace": a lone surrogate (UTF-8 can't encode one) is written as its JSON escape
    and loads back as the same string, instead of failing this write and every later one."""
    tmp = path + ".tmp"
    try:
        if mkdir:
            os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        with open(tmp, "w", encoding="utf-8", errors=errors) as f:
            json.dump(data, f, **dump)
        os.replace(tmp, path)
    except (OSError, ValueError):
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
