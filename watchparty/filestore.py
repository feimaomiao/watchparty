"""Pictures viewers upload, kept as files of their own.

Pictures viewers upload, kept as files of their own beside config.json: profiles.py's account pictures
(pictures/) and the rooms' GIFs (gifs/). What a file is and who may add one is the caller's; the JSON state
that names a file (profiles.json, history.json) is the only list of what is in use.
"""

from __future__ import annotations

import os
import re
import secrets
from collections.abc import Container, Iterable

FILE_ID_RE = re.compile(r"[0-9a-f]{32}")


class FileStore:
    """One <id>.<ext> each in `folder` (None: in memory, for tests).

    Every file gets a new random id: an address never changes what it shows, so browsers keep it for good, and
    nobody can guess one. `exts`: the kinds it keeps, the first one the default.
    """

    def __init__(self, folder: str | None, exts: Iterable[str]) -> None:
        self.folder = folder
        self.exts = tuple(exts)
        self._mem: dict[str, bytes] = {}
        self._own = re.compile(r"^([0-9a-f]{32})\.(?:%s)(\.tmp)?$" % "|".join(map(re.escape, self.exts)))

    def _name(self, fid: str | None, ext: str | None) -> str | None:
        """Its file's name, or None for what this store can't have named."""
        ext = ext or self.exts[0]
        ok = isinstance(fid, str) and FILE_ID_RE.fullmatch(fid) and ext in self.exts
        return fid + "." + ext if ok else None

    def add(self, data: bytes, ext: str | None = None) -> str:
        """Keep a file: its id. OSError when it can't be written (nothing is left behind)."""
        fid = secrets.token_hex(16)
        name = self._name(fid, ext)
        if name is None:
            raise ValueError("not a kind this store keeps: %r" % ext)
        if not self.folder:
            self._mem[name] = data
            return fid
        path = os.path.join(self.folder, name)
        tmp = path + ".tmp"
        try:
            os.makedirs(self.folder, exist_ok=True)
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, path)
        except OSError:
            self._unlink(tmp)
            raise
        return fid

    def get(self, fid: str, ext: str | None = None) -> bytes | None:
        """Its bytes, or None: no such file."""
        name = self._name(fid, ext)
        if name is None:
            return None
        if not self.folder:
            return self._mem.get(name)
        try:
            with open(os.path.join(self.folder, name), "rb") as f:
                return f.read()
        except OSError:
            return None

    def drop(self, fid: str | None, ext: str | None = None) -> None:
        name = self._name(fid, ext)
        if name is None:
            return
        self._mem.pop(name, None)
        if self.folder:
            self._unlink(os.path.join(self.folder, name))

    def sweep(self, keep: Container[str]) -> None:
        """Delete the files nothing names.

        `keep`: the ids in use. A crash between writing a file and saving what names it leaves one. Only files
        named as this store names them.
        """
        if not self.folder:
            return
        try:
            names = os.listdir(self.folder)
        except OSError:
            return
        for name in names:
            m = self._own.match(name)
            if m and (m.group(2) or m.group(1) not in keep):
                self._unlink(os.path.join(self.folder, name))

    @staticmethod
    def _unlink(path: str) -> None:
        try:
            os.unlink(path)
        except OSError:
            pass
