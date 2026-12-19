"""The append-only key register, register/clause-keys.md."""

from __future__ import annotations

import re
from dataclasses import dataclass

from .core import KEY_RE, LABEL_RE, REGISTER_HEADER, REGISTER_SEPARATOR, REGISTER_TITLE

ROW_RE = re.compile(r"^\|(.*)\|$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

EMPTY_REGISTER = f"{REGISTER_TITLE}\n\n{REGISTER_HEADER}\n{REGISTER_SEPARATOR}\n"


@dataclass
class Row:
    line: str
    key: str
    label: str
    date: str


@dataclass
class Register:
    lines: list[str]          # meaningful lines (trailing blank lines dropped)
    rows: list[Row]
    problems: list[str]

    @property
    def keys(self) -> set[str]:
        return {row.key for row in self.rows}


def parse(text: str | None) -> Register:
    if text is None:
        return Register(lines=[], rows=[], problems=["register/clause-keys.md is missing"])
    lines = text.split("\n")
    while lines and not lines[-1].strip():
        lines.pop()
    problems: list[str] = []
    expected_top = [REGISTER_TITLE, "", REGISTER_HEADER, REGISTER_SEPARATOR]
    if lines[:4] != expected_top:
        problems.append("the register must start with its title, a blank line, "
                        f"the header '{REGISTER_HEADER}' and '{REGISTER_SEPARATOR}'")
    rows: list[Row] = []
    seen: set[str] = set()
    for number, line in enumerate(lines[4:], start=5):
        match = ROW_RE.match(line)
        cells = [c.strip() for c in match.group(1).split("|")] if match else []
        if len(cells) != 3:
            problems.append(f"line {number} is not a three-column row: {line!r}")
            continue
        key, label, date = cells
        if not KEY_RE.match(key):
            problems.append(f"line {number}: '{key}' is not a valid clause key")
        if not LABEL_RE.match(label):
            problems.append(f"line {number}: '{label}' is not a valid Clause Label")
        if not DATE_RE.match(date):
            problems.append(f"line {number}: '{date}' is not a YYYY-MM-DD date")
        if key in seen:
            problems.append(f"line {number}: key {key} appears in more than one row")
        seen.add(key)
        rows.append(Row(line=line, key=key, label=label, date=date))
    return Register(lines=lines, rows=rows, problems=problems)


def format_row(key: str, label: str, date: str) -> str:
    return f"| {key} | {label} | {date} |"


def append_rows(text: str, rows: list[str]) -> str:
    lines = text.split("\n")
    while lines and not lines[-1].strip():
        lines.pop()
    return "\n".join(lines + rows) + "\n"


def resolve_union(main_text: str, branch_text: str) -> str:
    """Resolve a register conflict: main's lines first, then the branch's new rows."""
    main = parse(main_text)
    branch = parse(branch_text)
    extra = [row.line for row in branch.rows if row.key not in main.keys]
    return append_rows("\n".join(main.lines) + "\n", extra)
