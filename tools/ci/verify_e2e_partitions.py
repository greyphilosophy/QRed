#!/usr/bin/env python3
"""Ensure every collected pytest browser case is assigned to one CI shard.

The shared selection plan is the source of truth. This guard collects real test node IDs
with the same pytest selectors/-k arguments, rather than guessing from names.
Any new test is included by its existing catch-all or fails the guard.
"""

from collections import Counter
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/ci.yml'
SELECTION = ROOT / 'tests/selection.json'
INVENTORY = ROOT / 'tests/inventory.json'
NODE_ID = re.compile(r'^tests/(?:[A-Za-z0-9_.-]+/)*test_[A-Za-z0-9_]+\.py::.+$')
def matrix_entries(workflow_text: str, selection: dict) -> dict[str, list[str]]:
    """Validate name-only workflow matrix against the actual selector arrays."""
    marker = '\n  e2e-tests:\n'
    if marker not in workflow_text:
        raise ValueError('Missing e2e-tests workflow job')
    job = workflow_text.split(marker, 1)[1].split('\n    steps:\n', 1)[0]
    match = re.search(r'^        shard: \[([^\]]+)\]$', job, re.MULTILINE)
    if not match:
        raise ValueError('Missing name-only E2E matrix')
    names = [name.strip() for name in match.group(1).split(',')]
    if len(names) != len(set(names)) or any(not re.fullmatch(r'[a-z0-9-]+', name) for name in names):
        raise ValueError('Duplicate or invalid shard name')
    selected = selection.get('e2e')
    if selection.get('schema') != 1 or not isinstance(selected, dict) or names != list(selected):
        raise ValueError('E2E workflow and test selection differ')
    if not {'photo-intensive', 'photo-other', 'camera-capture',
            'sealing-ocr-browser', 'exact-pdf-browser'} <= selected.keys():
        raise ValueError('Missing required split browser shards')
    for name, args in selected.items():
        if not isinstance(args, list) or not args or any(not isinstance(arg, str) or not arg for arg in args):
            raise ValueError('Invalid pytest selector for ' + name)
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


def verify_inventory_collection(all_nodes: list[str], expected_files: list[str]) -> None:
    """Require every inventoried browser file to collect and vice versa."""
    if not expected_files or len(expected_files) != len(set(expected_files)):
        raise ValueError('Empty or duplicated browser inventory')
    collected = {node.split('::', 1)[0] for node in all_nodes}
    missing = sorted(set(expected_files) - collected)
    unknown = sorted(collected - set(expected_files))
    if missing or unknown:
        raise ValueError('Browser inventory/collection mismatch: missing='
                         + ', '.join(missing) + '; unknown=' + ', '.join(unknown))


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


def verify_poppler_setup(workflow: str, by_shard: dict[str, list[str]], classifications: dict) -> None:
    """Check the installer exemptions against actual collection, including -k and catch-all jobs."""
    exempt = [name for name, nodes in by_shard.items()
              if all('poppler' not in classifications[node.split('::', 1)[0]]['resources']
                     for node in nodes)]
    expected = '|'.join(exempt) + ') exit 0 ;;'
    case = re.search(r'case "\$SHARD" in\s+([^\n]+)\s+esac', workflow)
    if not case or case.group(1) != expected:
        raise ValueError('Expected browser Poppler exemptions: ' + expected)


def main() -> None:
    workflow = WORKFLOW.read_text(encoding='utf-8')
    matrix = matrix_entries(workflow, json.loads(SELECTION.read_text(encoding='utf-8')))
    all_nodes = collect_pytest(['tests'])
    inventory = json.loads(INVENTORY.read_text(encoding='utf-8'))
    verify_inventory_collection(all_nodes, inventory['suites']['pytest'])
    by_shard = {}
    for name, args in matrix.items():
        by_shard[name] = collect_pytest(args)
        print(f'{name}: {len(by_shard[name])} browser cases', flush=True)
    verify_coverage(all_nodes, by_shard)
    verify_poppler_setup(workflow, by_shard, inventory['classifications'])
    print(f'Coverage OK: {len(all_nodes)} pytest cases in {len(matrix)} disjoint shards')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
