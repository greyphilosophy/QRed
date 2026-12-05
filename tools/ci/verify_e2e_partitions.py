#!/usr/bin/env python3
"""Ensure every collected pytest browser case is assigned to one CI shard.

The CI matrix remains the source of truth. This guard collects real test node IDs
with the same pytest selectors/-k arguments, rather than guessing from names.
Any new test is included by its existing catch-all or fails the guard.
"""

from collections import Counter
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/ci.yml'
NODE_ID = re.compile(r'^tests/(?:[A-Za-z0-9_.-]+/)*test_[A-Za-z0-9_]+\.py::.+$')
SHARD_ENTRY = re.compile(
    r'^          - shard: ([A-Za-z0-9-]+)\s*\n'
    r'            pytest_args: "([^"\n]+)"\s*$' , re.MULTILINE
)

def matrix_entries(workflow_text: str) -> dict[str, list[str]]:
    """Read only the e2e-tests matrix, failing closed on unexpected formatting."""
    marker = '\n  e2e-tests:\n'
    if marker not in workflow_text:
        raise ValueError('Missing e2e-tests workflow job')
    job = workflow_text.split(marker, 1)[1]
    # The e2e job currently appears last. Stop at the next job if moved.
    job = re.split(r'^  [a-zA-Z][a-zA-Z0-9_-]*:\s*$', job, 1, flags=re.MULTILINE)[0]
    entries = SHARD_ENTRY.findall(job)
    if not entries or len(entries) != job.count('          - shard: '):
        raise ValueError('Unrecognized e2e matrix entry: update validator alongside CI')
    selected = {}
    for name, args in entries:
        if name in selected:
            raise ValueError(f'Duplicate shard: {name}')
        selected[name] = shlex.split(args)
    if not {'photo-intensive', 'photo-other', 'camera-capture',
            'sealing-ocr-browser', 'exact-pdf-browser'} <= selected.keys():
        raise ValueError('Missing required split browser shards')
    return selected


def collect_pytest(args: list[str]) -> list[str]:
    """Use pytest itself for parameterized test IDs and -k selection."""
    command = [sys.executable, '-m', 'pytest', '--collect-only', '-q', *args]
    env = {**os.environ, 'PY_COLORS': '0'}
    result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True,
                            env=env, timeout=120, check=False)
    if result.returncode != 0:
        raise RuntimeError('Collection failed: ' + shlex.join(command) + '\n'
                           + result.stdout[-5000:] + '\n' + result.stderr[-3000:])
    nodes = [line.strip() for line in result.stdout.splitlines()
             if NODE_ID.fullmatch(line.strip())]
    if not nodes:
        raise RuntimeError('No tests collected for ' + shlex.join(command)
                           + '\n' + result.stdout[-3000:])
    return nodes


def verify_coverage(all_nodes: list[str], by_shard: dict[str, list[str]]) -> None:
    universe = set(all_nodes)
    if len(universe) != len(all_nodes):
        raise ValueError('Pytest collected duplicate baseline node IDs')
    assignments = Counter(node for values in by_shard.values() for node in values)
    missing = sorted(universe - assignments.keys())
    duplicated = sorted(node for node, count in assignments.items() if count > 1)
    unknown = sorted(assignments.keys() - universe)
    empty = sorted(shard for shard, values in by_shard.items() if not values)
    if missing or duplicated or unknown or empty:
        details = []
        for label, values in [('missing', missing), ('duplicated', duplicated),
                              ('unknown', unknown), ('empty shards', empty)]:
            if values:
                details.append(f'{label}: ' + ', '.join(values[:20]))
        raise ValueError('Invalid CI E2E coverage: ' + '; '.join(details))


def main() -> None:
    matrix = matrix_entries(WORKFLOW.read_text(encoding='utf-8'))
    all_nodes = collect_pytest(['tests'])
    by_shard = {}
    for name, args in matrix.items():
        by_shard[name] = collect_pytest(args)
        print(f'{name}: {len(by_shard[name])} browser cases', flush=True)
    verify_coverage(all_nodes, by_shard)
    print(f'Coverage OK: {len(all_nodes)} pytest cases in {len(matrix)} disjoint shards')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
)
SHARD_ENTRY = re.compile(
    r'^          - shard: ([A-Za-z0-9-]+)\s*\n'
    r'            pytest_args: "([^"\n]+)"\s*$' , re.MULTILINE
)

def matrix_entries(workflow_text: str) -> dict[str, list[str]]:
    """Read only the e2e-tests matrix, failing closed on unexpected formatting."""
    marker = '\n  e2e-tests:\n'
    if marker not in workflow_text:
        raise ValueError('Missing e2e-tests workflow job')
    job = workflow_text.split(marker, 1)[1]
    # The e2e job currently appears last. Stop at the next job if moved.
    job = re.split(r'^  [a-zA-Z][a-zA-Z0-9_-]*:\s*$', job, 1, flags=re.MULTILINE)[0]
    entries = SHARD_ENTRY.findall(job)
    if not entries or len(entries) != job.count('          - shard: '):
        raise ValueError('Unrecognized e2e matrix entry: update validator alongside CI')
    selected = {}
    for name, args in entries:
        if name in selected:
            raise ValueError(f'Duplicate shard: {name}')
        selected[name] = shlex.split(args)
    if not {'photo-intensive', 'photo-other', 'camera-capture',
            'sealing-ocr-browser', 'exact-pdf-browser'} <= selected.keys():
        raise ValueError('Missing required split browser shards')
    return selected


def collect_pytest(args: list[str]) -> list[str]:
    """Use pytest itself for parameterized test IDs and -k selection."""
    command = [sys.executable, '-m', 'pytest', '--collect-only', '-q', *args]
    env = {**os.environ, 'PY_COLORS': '0'}
    result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True,
                            env=env, timeout=120, check=False)
    if result.returncode != 0:
        raise RuntimeError('Collection failed: ' + shlex.join(command) + '\n'
                           + result.stdout[-5000:] + '\n' + result.stderr[-3000:])
    nodes = [line.strip() for line in result.stdout.splitlines()
             if NODE_ID.fullmatch(line.strip())]
    if not nodes:
        raise RuntimeError('No tests collected for ' + shlex.join(command)
                           + '\n' + result.stdout[-3000:])
    return nodes


def verify_coverage(all_nodes: list[str], by_shard: dict[str, list[str]]) -> None:
    universe = set(all_nodes)
    if len(universe) != len(all_nodes):
        raise ValueError('Pytest collected duplicate baseline node IDs')
    assignments = Counter(node for values in by_shard.values() for node in values)
    missing = sorted(universe - assignments.keys())
    duplicated = sorted(node for node, count in assignments.items() if count > 1)
    unknown = sorted(assignments.keys() - universe)
    empty = sorted(shard for shard, values in by_shard.items() if not values)
    if missing or duplicated or unknown or empty:
        details = []
        for label, values in [('missing', missing), ('duplicated', duplicated),
                              ('unknown', unknown), ('empty shards', empty)]:
            if values:
                details.append(f'{label}: ' + ', '.join(values[:20]))
        raise ValueError('Invalid CI E2E coverage: ' + '; '.join(details))


def main() -> None:
    matrix = matrix_entries(WORKFLOW.read_text(encoding='utf-8'))
    all_nodes = collect_pytest(['tests'])
    by_shard = {}
    for name, args in matrix.items():
        by_shard[name] = collect_pytest(args)
        print(f'{name}: {len(by_shard[name])} browser cases', flush=True)
    verify_coverage(all_nodes, by_shard)
    print(f'Coverage OK: {len(all_nodes)} pytest cases in {len(matrix)} disjoint shards')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
)
SHARD_ENTRY = re.compile(
    r'^          - shard: ([A-Za-z0-9-]+)\s*\n'
    r'            pytest_args: "([^"\n]+)"\s*$' , re.MULTILINE
)

def matrix_entries(workflow_text: str) -> dict[str, list[str]]:
    """Read only the e2e-tests matrix, failing closed on unexpected formatting."""
    marker = '\n  e2e-tests:\n'
    if marker not in workflow_text:
        raise ValueError('Missing e2e-tests workflow job')
    job = workflow_text.split(marker, 1)[1]
    # The e2e job currently appears last. Stop at the next job if moved.
    job = re.split(r'^  [a-zA-Z][a-zA-Z0-9_-]*:\s*$', job, 1, flags=re.MULTILINE)[0]
    entries = SHARD_ENTRY.findall(job)
    if not entries or len(entries) != job.count('          - shard: '):
        raise ValueError('Unrecognized e2e matrix entry: update validator alongside CI')
    selected = {}
    for name, args in entries:
        if name in selected:
            raise ValueError(f'Duplicate shard: {name}')
        selected[name] = shlex.split(args)
    if not {'photo-intensive', 'photo-other', 'camera-capture',
            'sealing-ocr-browser', 'exact-pdf-browser'} <= selected.keys():
        raise ValueError('Missing required split browser shards')
    return selected


def collect_pytest(args: list[str]) -> list[str]:
    """Use pytest itself for parameterized test IDs and -k selection."""
    command = [sys.executable, '-m', 'pytest', '--collect-only', '-q', *args]
    env = {**os.environ, 'PY_COLORS': '0'}
    result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True,
                            env=env, timeout=120, check=False)
    if result.returncode != 0:
        raise RuntimeError('Collection failed: ' + shlex.join(command) + '\n'
                           + result.stdout[-5000:] + '\n' + result.stderr[-3000:])
    nodes = [line.strip() for line in result.stdout.splitlines()
             if NODE_ID.fullmatch(line.strip())]
    if not nodes:
        raise RuntimeError('No tests collected for ' + shlex.join(command)
                           + '\n' + result.stdout[-3000:])
    return nodes


def verify_coverage(all_nodes: list[str], by_shard: dict[str, list[str]]) -> None:
    universe = set(all_nodes)
    if len(universe) != len(all_nodes):
        raise ValueError('Pytest collected duplicate baseline node IDs')
    assignments = Counter(node for values in by_shard.values() for node in values)
    missing = sorted(universe - assignments.keys())
    duplicated = sorted(node for node, count in assignments.items() if count > 1)
    unknown = sorted(assignments.keys() - universe)
    empty = sorted(shard for shard, values in by_shard.items() if not values)
    if missing or duplicated or unknown or empty:
        details = []
        for label, values in [('missing', missing), ('duplicated', duplicated),
                              ('unknown', unknown), ('empty shards', empty)]:
            if values:
                details.append(f'{label}: ' + ', '.join(values[:20]))
        raise ValueError('Invalid CI E2E coverage: ' + '; '.join(details))


def main() -> None:
    matrix = matrix_entries(WORKFLOW.read_text(encoding='utf-8'))
    all_nodes = collect_pytest(['tests'])
    by_shard = {}
    for name, args in matrix.items():
        by_shard[name] = collect_pytest(args)
        print(f'{name}: {len(by_shard[name])} browser cases', flush=True)
    verify_coverage(all_nodes, by_shard)
    print(f'Coverage OK: {len(all_nodes)} pytest cases in {len(matrix)} disjoint shards')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
)
SHARD_ENTRY = re.compile(
    r'^          - shard: ([A-Za-z0-9-]+)\s*\n'
    r'            pytest_args: "([^"\n]+)"\s*$' , re.MULTILINE
)

def matrix_entries(workflow_text: str) -> dict[str, list[str]]:
    """Read only the e2e-tests matrix, failing closed on unexpected formatting."""
    marker = '\n  e2e-tests:\n'
    if marker not in workflow_text:
        raise ValueError('Missing e2e-tests workflow job')
    job = workflow_text.split(marker, 1)[1]
    # The e2e job currently appears last. Stop at the next job if moved.
    job = re.split(r'^  [a-zA-Z][a-zA-Z0-9_-]*:\s*$', job, 1, flags=re.MULTILINE)[0]
    entries = SHARD_ENTRY.findall(job)
    if not entries or len(entries) != job.count('          - shard: '):
        raise ValueError('Unrecognized e2e matrix entry: update validator alongside CI')
    selected = {}
    for name, args in entries:
        if name in selected:
            raise ValueError(f'Duplicate shard: {name}')
        selected[name] = shlex.split(args)
    if not {'photo-intensive', 'photo-other', 'camera-capture',
            'sealing-ocr-browser', 'exact-pdf-browser'} <= selected.keys():
        raise ValueError('Missing required split browser shards')
    return selected


def collect_pytest(args: list[str]) -> list[str]:
    """Use pytest itself for parameterized test IDs and -k selection."""
    command = [sys.executable, '-m', 'pytest', '--collect-only', '-q', *args]
    env = {**os.environ, 'PY_COLORS': '0'}
    result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True,
                            env=env, timeout=120, check=False)
    if result.returncode != 0:
        raise RuntimeError('Collection failed: ' + shlex.join(command) + '\n'
                           + result.stdout[-5000:] + '\n' + result.stderr[-3000:])
    nodes = [line.strip() for line in result.stdout.splitlines()
             if NODE_ID.fullmatch(line.strip())]
    if not nodes:
        raise RuntimeError('No tests collected for ' + shlex.join(command)
                           + '\n' + result.stdout[-3000:])
    return nodes


def verify_coverage(all_nodes: list[str], by_shard: dict[str, list[str]]) -> None:
    universe = set(all_nodes)
    if len(universe) != len(all_nodes):
        raise ValueError('Pytest collected duplicate baseline node IDs')
    assignments = Counter(node for values in by_shard.values() for node in values)
    missing = sorted(universe - assignments.keys())
    duplicated = sorted(node for node, count in assignments.items() if count > 1)
    unknown = sorted(assignments.keys() - universe)
    empty = sorted(shard for shard, values in by_shard.items() if not values)
    if missing or duplicated or unknown or empty:
        details = []
        for label, values in [('missing', missing), ('duplicated', duplicated),
                              ('unknown', unknown), ('empty shards', empty)]:
            if values:
                details.append(f'{label}: ' + ', '.join(values[:20]))
        raise ValueError('Invalid CI E2E coverage: ' + '; '.join(details))


def main() -> None:
    matrix = matrix_entries(WORKFLOW.read_text(encoding='utf-8'))
    all_nodes = collect_pytest(['tests'])
    by_shard = {}
    for name, args in matrix.items():
        by_shard[name] = collect_pytest(args)
        print(f'{name}: {len(by_shard[name])} browser cases', flush=True)
    verify_coverage(all_nodes, by_shard)
    print(f'Coverage OK: {len(all_nodes)} pytest cases in {len(matrix)} disjoint shards')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
