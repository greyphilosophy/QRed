"""Canonical repository fixture paths and PUBLIC demonstration identity.

The signing seed is intentionally published for fictional fixtures only.
Do not use it for authentic documents or substitute a user's key here.
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FIXTURES_ROOT = ROOT / "tests" / "fixtures"
_identity = json.loads((FIXTURES_ROOT / "demo-identity.json").read_text(encoding="utf-8"))
DEMO_PUBLIC_KEY = _identity["publicKey"]
DEMO_PRIVATE_KEY = _identity["privateKey"]


def fixture_path(*parts):
    """Resolve a committed fixture from any working directory."""
    path = FIXTURES_ROOT.joinpath(*parts).resolve()
    if not path.is_relative_to(FIXTURES_ROOT.resolve()):
        raise ValueError("Fixture path must remain inside tests/fixtures")
    return path
