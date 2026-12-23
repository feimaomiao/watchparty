"""Pictures viewers upload, kept as files of their own beside config.json: profiles.py's account pictures
(pictures/) and the rooms' GIFs (gifs/). What a file is and who may add one is the caller's; the JSON
state that names a file (profiles.json, history.json) is the only list of what is in use."""

import os
import re
import secrets

FILE_ID_RE = re.compile(r"[0-9a-f]{32}")


class FileStore:
    """One <id>.<ext> each in `folder` (None: in memory, for tests). Every file gets a new random id: an
    address never changes what it shows, so browsers keep it for good, and nobody can guess one. `exts`:
    the kinds it keeps, the first one the default."""

    def __init__(self, folder, exts):
        self.folder = folder
        self.exts = tuple(exts)
        self._mem = {}
        self._own = re.compile(r"^([0-9a-f]{32})\.(?:%s)(\.tmp)?$" % "|".join(map(re.escape, self.exts)))

    def _name(self, fid, ext):
        """Its file's name, or None for what this store can't have named."""
        ext = ext or self.exts[0]
        ok = isinstance(fid, str) and FILE_ID_RE.fullmatch(fid) and ext in self.exts
        return fid + "." + ext if ok else None

    def add(self, data, ext=None):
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

    def get(self, fid, ext=None):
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

    def drop(self, fid, ext=None):
        name = self._name(fid, ext)
        if name is None:
            return
        self._mem.pop(name, None)
        if self.folder:
            self._unlink(os.path.join(self.folder, name))

    def sweep(self, keep):
        """Delete the files nothing names (`keep`: the ids in use): a crash between writing a file and
        saving what names it leaves one. Only files named as this store names them."""
        try:
            names = os.listdir(self.folder) if self.folder else []
        except OSError:
            return
        for name in names:
            m = self._own.match(name)
            if m and (m.group(2) or m.group(1) not in keep):
                self._unlink(os.path.join(self.folder, name))

    @staticmethod
    def _unlink(path):
        try:
            os.unlink(path)
        except OSError:
            pass
