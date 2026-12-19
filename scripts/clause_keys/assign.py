"""Key assignment (spec: Key assignment and authentication)."""

from __future__ import annotations

import datetime
import secrets
from typing import Callable

from . import register as reg
from .core import (
    ALPHABET, KEY_LENGTH, KEY_LINE_RE, REGISTER_PATH, GitTree, all_snapshot_folders,
    label_sort_key, read_clauses, snapshot_sets,
)

KeySource = Callable[[], str]


def random_key() -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(KEY_LENGTH))


def plan(repo: str, base_ref: str | None, head_ref: str,
         key_source: KeySource = random_key, today: str | None = None) -> dict[str, str]:
    """Files to change on the head so that every checked Clause has a key.

    Returns {path: new full text}; empty when nothing needs a key. Only Clause
    files with no key line at all are given one: a misspelled or doubled key
    line is left for validation to report.
    """
    head = GitTree(repo, head_ref)
    base = GitTree(repo, base_ref) if base_ref else None
    register_text = head.read(REGISTER_PATH)
    if register_text is None:
        raise SystemExit(f"{REGISTER_PATH} does not exist on the branch; it is created by the "
                         "architecture pull request before any key is assigned")

    taken: set[str] = set(reg.parse(register_text).keys)
    if base is not None:
        taken |= reg.parse(base.read(REGISTER_PATH)).keys
    for clause in read_clauses(head, sorted(all_snapshot_folders(head))):
        for _, line in clause.key_lines:
            match = KEY_LINE_RE.match(line)
            if match:
                taken.add(match.group(1))

    sets = snapshot_sets(base, head)
    targets = {}
    for folders in sets.values():
        for clause in read_clauses(head, folders):
            if not clause.key_lines:
                targets[clause.path] = clause
    if not targets:
        return {}

    date = today or datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    changes: dict[str, str] = {}
    rows: list[str] = []
    for path in sorted(targets, key=lambda p: (label_sort_key(targets[p].label), p)):
        key = key_source()
        while key in taken:
            key = key_source()
        taken.add(key)
        lines = (head.read(path) or "").split("\n")
        lines.insert(1, f"<!-- clause-key: {key} -->")
        changes[path] = "\n".join(lines)
        rows.append(reg.format_row(key, targets[path].label, date))
    changes[REGISTER_PATH] = reg.append_rows(register_text, rows)
    return changes
