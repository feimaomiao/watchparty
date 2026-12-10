# A stand-in for ffmpeg (tests/server/test_local_copy.py, live audio). "-h full" lists the burst option;
# otherwise it prints its arguments as one JSON line, then streams zeros until it is killed.
# FAKE_FFMPEG_MODE=fail: an error on stderr, no output, exit 1; =silent: no output, ever.
import json
import os
import sys
import time

if "-h" in sys.argv:
    print("-readrate_initial_burst <double> (initial burst)")
    sys.exit(0)
mode = os.environ.get("FAKE_FFMPEG_MODE", "")
if mode == "fail":
    sys.stderr.write("Stream map '0:a:1' matches no streams.\nTo ignore this, add a trailing '?' to the map.\n")
    sys.exit(1)
if mode == "silent":
    time.sleep(60)
    sys.exit(0)
sys.stdout.buffer.write((json.dumps(sys.argv[1:]) + "\n").encode())
sys.stdout.flush()
for _ in range(3000):
    sys.stdout.buffer.write(b"\0" * 4096)
    sys.stdout.flush()
    time.sleep(0.01)
