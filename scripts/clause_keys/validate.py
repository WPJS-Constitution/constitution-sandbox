"""Validation checks (spec: Validation) and the key change report."""

from __future__ import annotations

import posixpath
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from typing import Callable

from . import register as reg
from .core import (
    CLAUSE_FILE_RE, CONTENT_PREFIXES, KEY_LINE_RE, KEY_RE, LABEL_RE,
    NUMBERED_SNAPSHOT_RE, REGISTER_PATH, TOPIC_FOLDER_RE, Clause, GitTree,
    all_snapshot_folders, git, label_sort_key, parse_index, read_clauses,
    snapshot_files, snapshot_of, snapshot_sets, working_snapshots,
)

# (commit sha) -> problem text, or None when the commit is an authentic App commit
CommitChecker = Callable[[str], "str | None"]


@dataclass
class Result:
    failures: list[tuple[str, str]] = field(default_factory=list)
    report: dict[str, list[tuple[str, str, str]]] = field(default_factory=dict)

    def fail(self, check: str, message: str) -> None:
        self.failures.append((check, message))

    @property
    def ok(self) -> bool:
        return not self.failures


def changed_paths(repo: str, base: str, head: str) -> list[str]:
    merge_base = git(repo, "merge-base", base, head).strip()
    out = git(repo, "diff", "--name-only", "--no-renames", "-z", merge_base, head)
    return [p for p in out.split("\0") if p]


def register_commits(repo: str, base: str, head: str) -> list[str]:
    """Commits in base..head that add keys to the register.

    Only issuing keys is reserved for the App; a commit that creates the empty
    register (the architecture pull request) adds none. Any other change to
    existing lines is caught by the append-only check.
    """
    out = git(repo, "rev-list", "--no-merges", f"{base}..{head}", "--", REGISTER_PATH)
    issuing = []
    for sha in (line for line in out.split() if line):
        after = reg.parse(GitTree(repo, sha).read(REGISTER_PATH)).keys
        parents = git(repo, "rev-list", "--parents", "-n", "1", sha).split()[1:]
        before = reg.parse(GitTree(repo, parents[0]).read(REGISTER_PATH)).keys if parents else set()
        if after - before:
            issuing.append(sha)
    return issuing


def validate(repo: str, base_ref: str | None, head_ref: str,
             commit_checker: CommitChecker | None = None) -> Result:
    """Run every check. base_ref is main (None when there is nothing to compare)."""
    result = Result()
    head = GitTree(repo, head_ref)
    base = GitTree(repo, base_ref) if base_ref else None

    sets = snapshot_sets(base, head)
    head_register = reg.parse(head.read(REGISTER_PATH))
    base_register = reg.parse(base.read(REGISTER_PATH)) if base else None

    check_register(result, base_register, head_register)

    checked_clauses: dict[str, list[Clause]] = {
        name: read_clauses(head, folders) for name, folders in sets.items()
    }
    base_working = read_clauses(base, working_snapshots(base)) if base else []
    base_working_keys = {c.key for c in base_working if c.key}
    inactive = (base_register.keys - base_working_keys) if base_register else set()

    for name, clauses in checked_clauses.items():
        check_keys(result, name, clauses, head_register, inactive)
    for name, folders in sets.items():
        for folder in folders:
            check_topic(result, head, folder,
                        [c for c in checked_clauses[name] if posixpath.dirname(c.path) == folder])

    if base:
        changes = changed_paths(repo, base_ref, head_ref)
        check_frozen(result, base, changes)
        check_separation(result, changes)
        if commit_checker is not None:
            for sha in register_commits(repo, base_ref, head_ref):
                problem = commit_checker(sha)
                if problem:
                    result.fail("Issued by automation",
                                f"commit {sha[:7]} changes the register but {problem}")

    result.report = key_change_report(base_working, checked_clauses["working"])
    return result


# ---------------------------------------------------------------- checks


def check_register(result: Result, base: reg.Register | None, head: reg.Register) -> None:
    for problem in head.problems:
        result.fail("Well-formed", problem)
    if base is None or not base.lines:
        return
    if head.lines[:len(base.lines)] != base.lines:
        for i, line in enumerate(base.lines):
            if i >= len(head.lines) or head.lines[i] != line:
                result.fail("Append-only",
                            f"register line {i + 1} on main ({line!r}) is missing, changed or "
                            "moved; existing rows may never be modified, moved or deleted, and "
                            "new rows go at the end")
                break


def check_keys(result: Result, set_name: str, clauses: list[Clause],
               register: reg.Register, inactive: set[str]) -> None:
    where = "the working Constitution" if set_name == "working" else f"snapshot set {set_name}"
    for clause in clauses:
        if not clause.key_lines:
            result.fail("Present", f"{clause.path} has no clause key line")
            continue
        if len(clause.key_lines) > 1:
            result.fail("Present", f"{clause.path} has {len(clause.key_lines)} clause key lines")
            continue
        number, text = clause.key_lines[0]
        match = KEY_LINE_RE.match(text)
        if not match:
            result.fail("Format", f"{clause.path} line {number + 1}: key line is misspelled: "
                                  f"{text!r} (expected '<!-- clause-key: xxxxxxxx -->')")
            continue
        if not KEY_RE.match(match.group(1)):
            result.fail("Format", f"{clause.path}: '{match.group(1)}' is not a valid clause key")
            continue
        if number != 1:
            result.fail("Format", f"{clause.path}: the key line must be directly under the heading")
        if clause.key not in register.keys:
            result.fail("Registered", f"{clause.path}: key {clause.key} has no register row")
        if clause.key in inactive:
            result.fail("Not reused", f"{clause.path}: key {clause.key} was issued to a Clause no "
                                      "longer in the working Constitution and may not be reused")
    counts = Counter(c.key for c in clauses if c.key)
    for key, count in counts.items():
        if count > 1:
            paths = ", ".join(c.path for c in clauses if c.key == key)
            result.fail("Unique within a set", f"key {key} is carried by {count} Clauses in {where}: {paths}")


def check_topic(result: Result, tree: GitTree, folder: str, clauses: list[Clause]) -> None:
    topic_match = TOPIC_FOLDER_RE.match(folder.split("/")[1])
    topic_id = topic_match.group(1) if topic_match else None

    for path in snapshot_files(tree, folder):
        name = posixpath.basename(path)
        if name.endswith(".md") and name != "index.md" and not CLAUSE_FILE_RE.match(name):
            result.fail("Recognised files", f"{path} is neither index.md nor named T??-C??-*.md")

    for clause in clauses:
        if clause.heading_label is None:
            result.fail("Label consistency", f"{clause.path}: the first line must be "
                                             f"'# {clause.label} \u2014 <title>'")
        elif clause.heading_label != clause.label:
            result.fail("Label consistency", f"{clause.path}: heading Label {clause.heading_label} "
                                             f"does not match file name Label {clause.label}")
        if topic_id and not clause.label.startswith(topic_id + "-"):
            result.fail("Label consistency", f"{clause.path}: Label {clause.label} does not belong "
                                             f"to Topic {topic_id}")

    index_path = folder + "/index.md"
    text = tree.read(index_path)
    if text is None:
        result.fail("Index complete", f"{index_path} is missing")
        return
    index = parse_index(index_path, text)
    if not index.has_section:
        result.fail("Index complete", f"{index_path} has no '## Clauses in this Topic version' section")
    for line in index.bad_lines:
        result.fail("Index complete", f"{index_path}: unrecognised line in the Clause list: {line!r}")

    by_path = {c.path: c for c in clauses}
    linked = Counter(e.path for e in index.entries)
    for entry in index.entries:
        clause = by_path.get(entry.path)
        if clause is None:
            result.fail("Index complete", f"{index_path}: link '{entry.target}' does not resolve "
                                          "to a Clause file in this snapshot")
            continue
        entry_label = entry.text.split(" ", 1)[0]
        if entry_label != clause.label or " \u2014 " not in entry.text:
            result.fail("Label consistency", f"{index_path}: entry '{entry.text}' should read "
                                             f"'{clause.label} \u2014 <title>' for {entry.target}")
    for clause in clauses:
        if linked[clause.path] == 0:
            result.fail("Index complete", f"{clause.path} is not listed in {index_path}")
        elif linked[clause.path] > 1:
            result.fail("Index complete", f"{clause.path} is listed {linked[clause.path]} times "
                                          f"in {index_path}")

    labels = [c.label for c in clauses if LABEL_RE.match(c.label)]
    duplicates = sorted({l for l in labels if labels.count(l) > 1})
    if duplicates:
        result.fail("Sequential numbering", f"{folder}: Label repeated: {', '.join(duplicates)}")
    numbers = {int(LABEL_RE.match(l).group(2)) for l in labels}
    if numbers:
        missing = sorted(set(range(1, max(numbers) + 1)) - numbers)
        if missing:
            result.fail("Sequential numbering", f"{folder}: Clause numbers must run from C01 "
                        f"without gaps; missing {', '.join(f'C{n:02d}' for n in missing)}")
    index_labels = [by_path[e.path].label for e in index.entries if e.path in by_path]
    if index_labels != sorted(index_labels, key=label_sort_key):
        result.fail("Sequential numbering", f"{index_path}: Clauses are not listed in numerical order")


def frozen_folders(base: GitTree) -> set[str]:
    folders = all_snapshot_folders(base)
    topics_with_versions = {f.rsplit("/", 1)[0] for f in folders
                            if NUMBERED_SNAPSHOT_RE.match(f.rsplit("/", 1)[1])}
    return {f for f in folders
            if NUMBERED_SNAPSHOT_RE.match(f.rsplit("/", 1)[1])
            or (f.endswith("/BASE") and f.rsplit("/", 1)[0] in topics_with_versions)}


def check_frozen(result: Result, base: GitTree, changes: list[str]) -> None:
    frozen = frozen_folders(base)
    for path in changes:
        if snapshot_of(path) in frozen:
            result.fail("Frozen snapshots", f"{path} is in preserved snapshot {snapshot_of(path)} "
                                            "and may not be changed or deleted")


def check_separation(result: Result, changes: list[str]) -> None:
    if not any(p.startswith("topics/") for p in changes):
        return
    outside = [p for p in changes if not p.startswith(CONTENT_PREFIXES)]
    if outside:
        result.fail("Content and architecture apart",
                    "this pull request changes topics/ and also " + ", ".join(sorted(outside)) +
                    "; constitutional content (topics/, register/, rationale/, versions/) and "
                    "everything else go in separate pull requests")


# ---------------------------------------------------------------- report


def key_change_report(base: list[Clause], head: list[Clause]) -> dict[str, list[tuple[str, str, str]]]:
    before = {c.key: c.label for c in base if c.key}
    after = {c.key: c.label for c in head if c.key}
    kept = [(k, before[k], after[k]) for k in sorted(before.keys() & after.keys(),
                                                       key=lambda k: label_sort_key(after[k]))]
    return {
        "relabelled": [row for row in kept if row[1] != row[2]],
        "unchanged": [row for row in kept if row[1] == row[2]],
        "new": sorted(((k, "", after[k]) for k in after.keys() - before.keys()),
                      key=lambda r: label_sort_key(r[2])),
        "inactive": sorted(((k, before[k], "") for k in before.keys() - after.keys()),
                           key=lambda r: label_sort_key(r[1])),
    }


def render(result: Result) -> str:
    out = ["## Clause key validation", ""]
    if result.ok:
        out.append("All checks passed.")
    else:
        out.append(f"**{len(result.failures)} problem(s) found.**")
        out.append("")
        grouped: dict[str, list[str]] = defaultdict(list)
        for check, message in result.failures:
            grouped[check].append(message)
        for check, messages in grouped.items():
            out.append(f"### {check} ({len(messages)})")
            out.extend(f"- {m}" for m in messages[:50])
            if len(messages) > 50:
                out.append(f"- \u2026 and {len(messages) - 50} more")
            out.append("")
    r = result.report
    out += ["", "## Key change report", "",
            f"Kept with the same Label: {len(r.get('unchanged', []))}. "
            f"Relabelled: {len(r.get('relabelled', []))}. New: {len(r.get('new', []))}. "
            f"Made inactive: {len(r.get('inactive', []))}.", ""]
    sections = [("relabelled", "Kept, Label changed", "Label on main", "Label on branch"),
                ("new", "New keys", "", "Label"),
                ("inactive", "Made inactive (no longer in the working Constitution)", "Label on main", "")]
    for name, title, before_heading, after_heading in sections:
        rows = r.get(name, [])
        if not rows:
            continue
        out += [f"### {title}", "", f"| Key | {before_heading or '-'} | {after_heading or '-'} |",
                "|---|---|---|"]
        out += [f"| `{k}` | {b or '-'} | {a or '-'} |" for k, b, a in rows]
        out.append("")
    if r.get("new") and r.get("inactive"):
        out.append("A key made inactive alongside a new key can mean a key line was lost: confirm "
                   "each Clause shown was substantively replaced, not just renumbered or reworded.")
    return "\n".join(out) + "\n"
