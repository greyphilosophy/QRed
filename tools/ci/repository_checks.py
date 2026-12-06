#!/usr/bin/env python3
"""Run exactly the repository unittest files recorded in the test inventory."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
INVENTORY = ROOT / 'tests/inventory.json'


def select_files(known: list[str], requested: list[str]) -> list[str]:
    files = requested or known
    if not files or len(files) != len(set(files)) or any(path not in known for path in files):
        raise ValueError('Invalid repository Python test selection')
    for path in files:
        target = (ROOT / path).resolve()
        if not target.is_relative_to(ROOT) or target.suffix != '.py' or not target.is_file():
            raise ValueError('Missing or invalid repository Python test: ' + path)
    return files


def run_file(path: str) -> int:
    target = ROOT / path
    suite = unittest.TestLoader().discover(str(target.parent), pattern=target.name)
    if not suite.countTestCases():
        raise ValueError('No unittest cases collected: ' + path)
    return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1


def main(args: list[str]) -> int:
    known = json.loads(INVENTORY.read_text(encoding='utf-8'))['suites']['python-unittest']
    if args and args[0] == '--one':
        if len(args) != 2:
            raise ValueError('Expected one inventoried unittest file')
        return run_file(select_files(known, args[1:])[0])
    files = select_files(known, args)
    # Separate processes avoid module-name collisions between directories.
    # A missing or empty test file is a failure, not a successful empty run.
    for path in files:
        result = subprocess.run([sys.executable, str(__file__), '--one', path], cwd=ROOT, check=False)
        if result.returncode:
            return 1
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except (ValueError, OSError, KeyError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
