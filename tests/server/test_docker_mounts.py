"""No script mounts a host folder: on Windows Docker Desktop asks about each, and Jellyfin's database dies on them."""

import os
import re
import subprocess

import pytest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
FLAG = r"(?:-[diPqt]*v|--volume)"
QUOTED = r""""[^"]*"|'[^']*'|`[^`]*`"""
SHELL = re.compile(
    r"(?:(?<![\w-])%s(?:=|(?:\s|\\\n)+|(?=[$/.~]))|(?<![\w\"'`-])%s(?=[\"'`]))((?:%s|\$\([^)]*\)|[^\s\"'`])+)"
    % (FLAG, FLAG, QUOTED)
)
LISTED = re.compile(r"([\"'`])%s\1,\s*((?:%s|\((?:[^()]|\([^()]*\))*\)|[^,\]\"'`()])+)" % (FLAG, QUOTED))
MOUNT = re.compile(r""":["'`]?(?:[/$]|\s*\+)""")
# Docker refuses a "/" in a volume's name.
NAMED = re.compile(r"""[rfbu]{0,2}["'`]?[A-Za-z0-9][\w.-]+(?:\$\w+[\w.-]*)?["']?:""")
BIND = re.compile(r"""\btype["']?\s*[=:]\s*["']?bind\b""", re.I)


def host_folders(text: str) -> list[tuple[int, str]]:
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
