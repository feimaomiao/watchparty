"""No script mounts a folder of the host in a container.

The throwaway Jellyfin did, and on Windows Docker Desktop asked the person at the screen about each folder
(12 of them), would not start again once one had been deleted, and Jellyfin's database died on them.
docker-compose.yml is not a script: which folder a host's data goes in is the host's to say.

The whole text is read, not line by line: prettier and ruff put each argument of a long call on a line of
its own. A mount that is all in one variable (-v "$MOUNT") can't be told from here.
"""

import os
import re
import subprocess

import pytest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
FLAG = r"(?:-[diPqt]*v|--volume)"
QUOTED = r""""[^"]*"|'[^']*'|`[^`]*`"""
# in a shell: -v SRC:/DST, --volume=SRC:/DST, -itv SRC:/DST, -v"SRC:/DST", and SRC:/DST after a "\" and a new line
SHELL = re.compile(
    r"(?:(?<![\w-])%s(?:=|(?:\s|\\\n)+|(?=[$/.~]))|(?<![\w\"'`-])%s(?=[\"'`]))((?:%s|\$\([^)]*\)|[^\s\"'`])+)"
    % (FLAG, FLAG, QUOTED)
)
# in a list of arguments: '-v', <an expression up to the next comma>
LISTED = re.compile(r"([\"'`])%s\1,\s*((?:%s|\((?:[^()]|\([^()]*\))*\)|[^,\]\"'`()])+)" % (FLAG, QUOTED))
MOUNT = re.compile(r""":["'`]?(?:[/$]|\s*\+)""")  # SRC:/DST, SRC:$DST, SRC + ':' + DST
# Docker's own rule for a volume's name; past a literal start a variable is only more of the name (Docker refuses a "/" there)
NAMED = re.compile(r"""[rfbu]{0,2}["'`]?[A-Za-z0-9][\w.-]+(?:\$\w+[\w.-]*)?["']?:""")
BIND = re.compile(r"""\btype["']?\s*[=:]\s*["']?bind\b""", re.I)


def host_folders(text: str) -> list[tuple[int, str]]:
    """Each mount of a host folder: its line, and what is mounted."""
    args = [(m.start(), m[1]) for m in SHELL.finditer(text)] + [(m.start(), m[2]) for m in LISTED.finditer(text)]
    found = [(at, a.strip()) for at, a in args if MOUNT.search(a) and not NAMED.match(a)]
    found += [(m.start(), m[0]) for m in BIND.finditer(text)]
    return [(text.count("\n", 0, at) + 1, what) for at, what in sorted(found)]


@pytest.mark.parametrize(
    "code",
    [
        '-v "$DIR/media:/media:ro" -v wp-x-config:/config',
        '-v wp-x-config:/config -v "$DIR/tv:/tv"',
        "docker run -v ./data:/config image",
        "docker run -v C:/Users/x:/config image",
        "docker run --volume=/srv/media:/media image",
        'docker run --volume "$DIR:/media" image',
        "docker run --mount type=bind,src=/srv,dst=/media image",
        'docker run --mount "type=bind,src=$DIR,dst=/media" image',
        'docker run -v \\\n  "$DIR/media:/media" image',
        'docker run -v "$PWD":/media image',
        'docker run -v "$N-tv:/tv" image',
        'docker run -v "data/$N:/tv" image',
        'docker run -v "$PWD://work" image',
        "docker run -v `pwd`:/media image",
        "docker run -v $(cd .. && pwd):/media image",
        'docker run -v "$DIR:$DIR" image',
        'docker run -v "${DIR}:${MEDIA:-/media}" image',
        'docker run -v "$DIR/media":"/media" image',
        'docker run -v "$DIR/media:"/media image',
        'docker run -v"$DIR:/media" image',
        "docker run -v/srv:/media image",
        'docker run --rm -itv "$DIR:/media" image',
        "spawn('docker', ['run', '-v', dir + ':/media', image])",
        "['docker', 'run', '-v', `${dir}/tv:/tv`]",
        "['docker', 'run', '--volume=' + dir + ':/tv']",
        # as prettier and ruff write a long call
        "execFileSync('docker', [\n  'run',\n  '-v',\n  dir + '/media:/media',\n  image\n]);",
        "execFileSync('docker', [\n  'run',\n  '-v',\n  path.join(os.tmpdir(), 'x') + ':/media',\n  image\n]);",
        "execFileSync('docker', [\n  'run',\n  '-v',\n  dir + ':' + target,\n  image\n]);",
        '[\n    "docker",\n    "run",\n    "-v",\n    f"{d}/media:/media",\n    image,\n]',
        '[\n    "docker",\n    "run",\n    "-v",\n    str(tmp_path / "x") + ":/media",\n    image,\n]',
    ],
)
def test_a_host_folder_is_seen(code: str) -> None:
    assert len(host_folders(code)) == 1


def test_a_host_folder_is_named_with_its_line() -> None:
    assert host_folders("[\n  'run',\n  '-v',\n  dir + ':/media',\n  image\n]") == [(3, "dir + ':/media'")]


@pytest.mark.parametrize(
    "code",
    [
        "docker run -v wp-x-config:/config -v wp-x-tv:/tv:ro image",
        'docker run -v \\\n  "wp-x-tv:/tv" image',
        'docker run -v "wp-x$N-tv:/tv" image',
        "['docker', 'run', '-v', 'wp-x-tv:/tv']",
        '[\n    "docker",\n    "run",\n    "-v",\n    "wp-x-tv:/tv",\n    image,\n]',
        "docker rm -fv wp-x",
        "curl -v https://example.org/",
        "ffmpeg -v error -i a.mkv -map 0:v out.mp4",
        "execFileSync('ffmpeg', [\n  '-v',\n  'error',\n  '-i',\n  dir + ':/x'\n]);",
    ],
)
def test_a_named_volume_is_fine(code: str) -> None:
    assert host_folders(code) == []


def test_no_script_mounts_a_host_folder() -> None:
    got = subprocess.run(
        ["git", "-C", ROOT, "ls-files", "-co", "--exclude-standard", "*.sh", "*.js", "*.ts", "*.py"],
        capture_output=True,
        text=True,
        check=True,
    )
    bad = []
    for f in got.stdout.split():
        if f == "tests/server/test_docker_mounts.py" or f.startswith((".claude/skills/", ".agents/")):
            continue
        with open(os.path.join(ROOT, f), encoding="utf-8") as fh:
            bad += ["%s:%d: %s" % (f, line, what) for line, what in host_folders(fh.read())]
    assert not bad, (
        "a container mounts a folder of the host. Use a named volume (-v wp-<what>-media:/media) and put files in it "
        "with docker exec or docker cp, as tests/e2e_jellyfin/throwaway_jellyfin.sh does:\n" + "\n".join(bad)
    )
