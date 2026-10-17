# A stand-in for ffmpeg (tests/test_local_copy.py, live audio). "-h full" lists the burst option;
# otherwise it prints its arguments as one JSON line, then streams zeros until it is killed.
import json, sys, time

if "-h" in sys.argv:
    print("-readrate_initial_burst <double> (initial burst)")
    sys.exit(0)
sys.stdout.buffer.write((json.dumps(sys.argv[1:]) + "\n").encode())
sys.stdout.flush()
for _ in range(3000):
    sys.stdout.buffer.write(b"\0" * 4096)
    sys.stdout.flush()
    time.sleep(0.01)
