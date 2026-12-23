"""No script mounts a folder of the host in a container. The throwaway Jellyfin did, and on Windows Docker
Desktop asked the person at the screen about each folder (12 of them), would not start again once one had
been deleted, and Jellyfin's database died on them. docker-compose.yml is not a script: which folder a
host's data goes in is the host's to say."""

import os
import re
import subprocess

import pytest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
# -v SRC:/DST, --volume=SRC:/DST, and '-v', 'SRC:/DST' in a list of arguments
VOLUME = re.compile(r"""(?:^|[\s'"`])(?:-v|--volume)(?:=|\s+|['"`],\s*)(.+?)['"`]?:/(?!/)""")
BIND = re.compile(r"type=bind")
NAMED = re.compile(r"""['"`]?[A-Za-z0-9][\w.-]+$""")  # Docker's own rule for a volume's name


def host_folders(text):
    return [
        line.strip()
        for line in text.splitlines()
        if BIND.search(line) or any(not NAMED.match(src) for src in VOLUME.findall(line))
    ]


@pytest.mark.parametrize(
    "line",
    [
        '-v "$DIR/media:/media:ro" -v wp-x-config:/config',
        '-v wp-x-config:/config -v "$DIR/tv:/tv"',
        "docker run -v ./data:/config image",
        "docker run -v C:/Users/x:/config image",
        "docker run --volume=/srv/media:/media image",
        "docker run --mount type=bind,src=/srv,dst=/media image",
        "spawn('docker', ['run', '-v', dir + ':/media', image])",
        "['docker', 'run', '-v', `${dir}/tv:/tv`]",
    ],
)
def test_a_host_folder_is_seen(line):
    assert host_folders(line) == [line]


@pytest.mark.parametrize(
    "line",
    [
        "docker run -v wp-x-config:/config -v wp-x-tv:/tv:ro image",
        "['docker', 'run', '-v', 'wp-x-tv:/tv']",
        "curl -v https://example.org/",
        "ffmpeg -v error -i a.mkv -map 0:v out.mp4",
    ],
)
def test_a_named_volume_is_fine(line):
    assert host_folders(line) == []


def test_no_script_mounts_a_host_folder():
    got = subprocess.run(
        ["git", "-C", ROOT, "ls-files", "-co", "--exclude-standard", "*.sh", "*.js", "*.py"],
        capture_output=True,
        text=True,
        check=True,
    )
    bad = []
    for f in got.stdout.split():
        if f == "tests/server/test_docker_mounts.py" or f.startswith((".claude/skills/", ".agents/")):
            continue
        with open(os.path.join(ROOT, f), encoding="utf-8") as fh:
            bad += ["%s: %s" % (f, line) for line in host_folders(fh.read())]
    assert not bad, (
        "a container mounts a folder of the host. Use a named volume (-v wp-<what>-media:/media) and put files in it "
        "with docker exec or docker cp, as tests/e2e_jellyfin/throwaway_jellyfin.sh does:\n" + "\n".join(bad)
    )
