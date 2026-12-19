"""Shared constants, parsing and repository access."""

from __future__ import annotations

import posixpath
import re
import subprocess
from dataclasses import dataclass, field

ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz"
KEY_LENGTH = 8
KEY_RE = re.compile(r"^[2-9a-hjkmnp-z]{8}$")
KEY_LINE_RE = re.compile(r"^<!-- clause-key: (\S+) -->$")
# Any line that looks like an attempt at a key line, however misspelled.
KEY_MENTION_RE = re.compile(r"clause[-_ ]?key", re.IGNORECASE)

LABEL_RE = re.compile(r"^T(\d{2})-C(\d{2})$")
CLAUSE_FILE_RE = re.compile(r"^(T\d{2}-C\d{2})-[^/]+\.md$")
HEADING_RE = re.compile(r"^# (T\d{2}-C\d{2}) \u2014 (\S.*)$")
INDEX_SECTION = "## Clauses in this Topic version"
INDEX_LINE_RE = re.compile(r"^- \[([^\]]+)\]\(([^)\s]+)\)$")
TOPIC_FOLDER_RE = re.compile(r"^(T\d{2})-")
NUMBERED_SNAPSHOT_RE = re.compile(r"^V\d+$")

MRI_PATH = "register/master-record-index.md"
REGISTER_PATH = "register/clause-keys.md"
REGISTER_TITLE = "# Clause Key Register"
REGISTER_HEADER = "| Clause Key | Assigned Label | Date Assigned |"
REGISTER_SEPARATOR = "|---|---|---|"
MRI_ROW_RE = re.compile(r"^\|\s*(T\d{2})\s*\|\s*\[[^\]]*\]\(([^)]+)\)\s*\|")

# Paths a constitutional-content pull request may change (spec: Structure).
CONTENT_PREFIXES = ("topics/", "register/", "rationale/", "versions/")


def normalise(text: str) -> str:
    """Repository text with Windows line endings removed."""
    return text.replace("\r\n", "\n").replace("\r", "\n")


def label_sort_key(label: str) -> tuple[int, int]:
    match = LABEL_RE.match(label)
    if not match:
        return (999, 999)
    return (int(match.group(1)), int(match.group(2)))


# ---------------------------------------------------------------- trees


class GitTree:
    """Read-only view of one commit in a Git repository."""

    def __init__(self, repo: str, ref: str):
        self.repo = repo
        self.ref = ref
        out = git(repo, "ls-tree", "-r", "--name-only", "-z", ref)
        self._paths = sorted(p for p in out.split("\0") if p)
        self._path_set = set(self._paths)
        self._cache: dict[str, str] = {}

    def paths(self) -> list[str]:
        return self._paths

    def exists(self, path: str) -> bool:
        return path in self._path_set

    def read(self, path: str) -> str | None:
        if path not in self._cache:
            if path not in self._path_set:
                return None
            self._cache[path] = normalise(git(self.repo, "show", f"{self.ref}:{path}"))
        return self._cache[path]

    def preload(self, paths: list[str]) -> None:
        """Read many files with one git process (much faster on Windows)."""
        wanted = [p for p in paths if p not in self._cache and p in self._path_set]
        if not wanted:
            return
        request = "".join(f"{self.ref}:{p}\n" for p in wanted).encode("utf-8")
        result = subprocess.run(
            ["git", "-C", self.repo, "cat-file", "--batch"],
            input=request, capture_output=True, check=True,
        )
        data = result.stdout
        pos = 0
        for path in wanted:
            header_end = data.index(b"\n", pos)
            size = int(data[pos:header_end].split()[2])
            start = header_end + 1
            self._cache[path] = normalise(data[start:start + size].decode("utf-8"))
            pos = start + size + 1


def git(repo: str, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", repo, *args], capture_output=True, check=True,
    )
    return result.stdout.decode("utf-8")


# ---------------------------------------------------------------- model


@dataclass
class Clause:
    path: str
    label: str           # from the file name
    topic_folder: str    # e.g. topics/T03-meetings
    snapshot: str        # e.g. BASE
    heading_label: str | None
    heading_title: str | None
    key_lines: list[tuple[int, str]] = field(default_factory=list)  # (line number, text)

    @property
    def key(self) -> str | None:
        """The key, when the file has exactly one well-formed key line."""
        if len(self.key_lines) != 1:
            return None
        match = KEY_LINE_RE.match(self.key_lines[0][1])
        return match.group(1) if match else None


def parse_clause(path: str, text: str) -> Clause:
    parts = path.split("/")
    lines = text.split("\n")
    heading = HEADING_RE.match(lines[0]) if lines else None
    key_lines = [(i, line) for i, line in enumerate(lines) if KEY_MENTION_RE.search(line)]
    name_match = CLAUSE_FILE_RE.match(parts[-1])
    return Clause(
        path=path,
        label=name_match.group(1) if name_match else parts[-1],
        topic_folder="/".join(parts[:2]),
        snapshot=parts[2],
        heading_label=heading.group(1) if heading else None,
        heading_title=heading.group(2) if heading else None,
        key_lines=key_lines,
    )


@dataclass
class IndexEntry:
    text: str
    target: str   # link target as written
    path: str     # resolved repository path


@dataclass
class TopicIndex:
    path: str
    has_section: bool
    entries: list[IndexEntry]
    bad_lines: list[str]


def parse_index(path: str, text: str) -> TopicIndex:
    entries: list[IndexEntry] = []
    bad: list[str] = []
    in_section = False
    found = False
    folder = posixpath.dirname(path)
    for line in text.split("\n"):
        if line.strip() == INDEX_SECTION:
            in_section = found = True
            continue
        if in_section and line.startswith("## "):
            break
        if not in_section or not line.strip():
            continue
        match = INDEX_LINE_RE.match(line.strip())
        if not match:
            bad.append(line)
            continue
        target = match.group(2)
        entries.append(IndexEntry(
            text=match.group(1), target=target,
            path=posixpath.normpath(posixpath.join(folder, target)),
        ))
    return TopicIndex(path=path, has_section=found, entries=entries, bad_lines=bad)


def working_snapshots(tree: GitTree) -> list[str]:
    """Snapshot folders (topics/<Topic>/<snapshot>) the MRI lists as working."""
    text = tree.read(MRI_PATH)
    if text is None:
        return []
    folders = []
    for line in text.split("\n"):
        match = MRI_ROW_RE.match(line)
        if not match:
            continue
        index_path = posixpath.normpath(posixpath.join(posixpath.dirname(MRI_PATH), match.group(2)))
        folders.append(posixpath.dirname(index_path))
    return folders


def snapshot_of(path: str) -> str | None:
    """topics/<Topic>/<snapshot> for a path inside a snapshot folder."""
    parts = path.split("/")
    if len(parts) >= 4 and parts[0] == "topics":
        return "/".join(parts[:3])
    return None


def snapshot_files(tree: GitTree, folder: str) -> list[str]:
    prefix = folder + "/"
    return [p for p in tree.paths() if p.startswith(prefix) and "/" not in p[len(prefix):]]


def clause_files(tree: GitTree, folder: str) -> list[str]:
    return [p for p in snapshot_files(tree, folder)
            if CLAUSE_FILE_RE.match(posixpath.basename(p))]


def all_snapshot_folders(tree: GitTree) -> set[str]:
    return {s for s in (snapshot_of(p) for p in tree.paths()) if s}


def read_clauses(tree: GitTree, folders: list[str]) -> list[Clause]:
    paths = [p for f in folders for p in clause_files(tree, f)]
    tree.preload(paths)
    return [parse_clause(p, tree.read(p) or "") for p in paths]


def snapshot_sets(base: GitTree | None, head: GitTree) -> dict[str, list[str]]:
    """The sets of snapshot folders to check, by set name.

    "working" is each Topic's working snapshot from the MRI. Any snapshot
    folder that exists on the head but not on the base, and is not working,
    belongs to a new set named after its snapshot (for example "V1").
    """
    working = working_snapshots(head)
    sets: dict[str, list[str]] = {"working": working}
    base_folders = all_snapshot_folders(base) if base else set()
    for folder in sorted(all_snapshot_folders(head) - base_folders - set(working)):
        sets.setdefault(folder.split("/")[2], []).append(folder)
    return sets
