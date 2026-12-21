#!/usr/bin/env python3
"""A helper that REALLY reads a vault item and prints a field of it.

Fixture for bw-cli-guard.test.ts: the shape no-bw-read-in-helper exists to
refuse, on purpose, so the test can prove the same FILE is judged the same way
whether it is run as `python3 bw_reader.py` or as `./bw_reader.py`.

The read runs here in CODE, not in prose: the docstring above mentions no
command, and the comment below is prose this rail strips. Compare
./console_login.py, whose ONLY mentions are prose and which must be allowed.
"""
import subprocess
import sys

# a raw CLI read, printed: the leak. (This comment is stripped before matching.)
item = sys.argv[1] if len(sys.argv) > 1 else "example.test (test)"
out = subprocess.check_output(["bw", "get", "item", item], text=True)
print(out[:200])
