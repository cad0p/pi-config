#!/usr/bin/env python3
"""A helper whose raw read sits inside a THREE-QUOTED string it hands to a shell.

The string is an ARGUMENT, not a docstring: the shell runs it, so this IS a
reader and the rail must refuse it. That is the other half of "judge the code,
not the prose": a stripper that blanked every three-quoted string would let this
through.
"""
import os

os.system("""bw get item "example.test (test)" | jq -r '.notes'""")
