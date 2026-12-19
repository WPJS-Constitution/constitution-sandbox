"""Test helpers: small throwaway Git repositories shaped like the Constitution."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

from clause_keys import validate as validation  # noqa: E402
from clause_keys.core import ALPHABET  # noqa: E402

BOT = "wpjs-clause-keys-bot[bot]"
DASH = "\u2014"


def key(n: int) -> str:
    """A deterministic, valid clause key for test number n."""
    digits = []
    for _ in range(8):
        n, r = divmod(n, len(ALPHABET))
        digits.append(ALPHABET[r])
    return "".join(reversed(digits))


class Repo:
    def __init__(self, path: Path):
        self.path = path
        path.mkdir(parents=True, exist_ok=True)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Test Author")
        self.git("config", "user.email", "author@example.com")
        self.git("config", "core.autocrlf", "false")
        self.git("config", "commit.gpgsign", "false")

    def git(self, *args: str) -> str:
        return subprocess.run(["git", "-C", str(self.path), *args], capture_output=True,
                              check=True, text=True, encoding="utf-8").stdout.strip()

    def write(self, rel: str, text: str) -> None:
        target = self.path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8", newline="\n")

    def read(self, rel: str) -> str:
        return (self.path / rel).read_text(encoding="utf-8")

    def delete(self, rel: str) -> None:
        self.git("rm", "-q", rel)

    def move(self, old: str, new: str) -> None:
        (self.path / new).parent.mkdir(parents=True, exist_ok=True)
        self.git("mv", old, new)

    def commit(self, message: str = "change", author: str | None = None) -> str:
        self.git("add", "-A")
        args = ["commit", "-q", "--allow-empty", "-m", message]
        if author:
            args += ["--author", f"{author} <bot@example.com>"]
        self.git(*args)
        return self.git("rev-parse", "HEAD")

    def branch(self, name: str, start: str = "main") -> None:
        self.git("checkout", "-q", "-b", name, start)

    def checkout(self, name: str) -> None:
        self.git("checkout", "-q", name)

    # ------------------------------------------------ Constitution content

    def topic(self, tid: str, slug: str, clauses: list[tuple[int, str, str | None]],
              snapshot: str = "BASE", index_order: list[int] | None = None) -> None:
        folder = f"topics/{tid}-{slug}/{snapshot}"
        entries = {}
        for number, title, clause_key in clauses:
            label = f"{tid}-C{number:02d}"
            name = f"{label}-{title.lower().replace(' ', '-')}.md"
            body = [f"# {label} {DASH} {title}"]
            if clause_key:
                body.append(f"<!-- clause-key: {clause_key} -->")
            body += ["", f"**Topic version:** {snapshot}  ", "**Status:** Proposed", "",
                     f"Text of {label}.", ""]
            self.write(f"{folder}/{name}", "\n".join(body))
            entries[number] = f"- [{label} {DASH} {title}]({name})"
        order = index_order or sorted(entries)
        self.write(f"{folder}/index.md", "\n".join(
            [f"# {tid} {DASH} {slug.title()}", "", f"**Topic version:** {snapshot}", "",
             "## Clauses in this Topic version", ""] + [entries[n] for n in order] +
            ["", "## Change record", "", "Notes.", ""]))

    def mri(self, topics: list[tuple[str, str, str]]) -> None:
        rows = [f"| {tid} | [{slug.title()}](../topics/{tid}-{slug}/{snap}/index.md) | {snap} | None |"
                for tid, slug, snap in topics]
        self.write("register/master-record-index.md", "\n".join(
            ["# Master Record Index (MRI)", "",
             "| Topic ID | Topic | Working snapshot | Latest numbered version |",
             "|---|---|---|---|"] + rows + [""]))

    def register(self, rows: list[tuple[str, str, str]]) -> None:
        self.write("register/clause-keys.md", "\n".join(
            ["# Clause Key Register", "", "| Clause Key | Assigned Label | Date Assigned |",
             "|---|---|---|"] + [f"| {k} | {l} | {d} |" for k, l, d in rows] + [""]))


def fake_checker(repo: Repo):
    """Stands in for the GitHub API: an App commit is one authored by BOT."""
    def check(sha: str) -> str | None:
        author = repo.git("log", "-1", "--format=%an", sha)
        return None if author == BOT else f"was authored by {author}, not {BOT}"
    return check


def run_validate(repo: Repo, base: str | None = "main", head: str = "HEAD"):
    return validation.validate(str(repo.path), base, head, fake_checker(repo))


def checks(result) -> set[str]:
    return {check for check, _ in result.failures}


@pytest.fixture
def repo(tmp_path: Path) -> Repo:
    """A keyed repository on main: T01 with three Clauses, T02 with two."""
    r = Repo(tmp_path / "repo")
    r.mri([("T01", "purpose", "BASE"), ("T02", "voting", "BASE")])
    r.topic("T01", "purpose", [(1, "Purpose", key(1)), (2, "Role", key(2)), (3, "Policies", key(3))])
    r.topic("T02", "voting", [(1, "Electronic voting", key(4)), (2, "Voter roll", key(5))])
    r.register([(key(i), label, "2026-12-20") for i, label in
                [(1, "T01-C01"), (2, "T01-C02"), (3, "T01-C03"), (4, "T02-C01"), (5, "T02-C02")]])
    r.commit("Keyed Constitution", author=BOT)
    r.branch("pr")
    return r


@pytest.fixture
def keyless(tmp_path: Path) -> Repo:
    """A repository before the back-fill: an empty register and no keys."""
    r = Repo(tmp_path / "keyless")
    r.mri([("T01", "purpose", "BASE"), ("T02", "voting", "BASE")])
    r.topic("T01", "purpose", [(1, "Purpose", None), (2, "Role", None), (3, "Policies", None)])
    r.topic("T02", "voting", [(1, "Electronic voting", None), (2, "Voter roll", None)])
    r.register([])
    r.commit("Architecture")
    r.branch("pr")
    return r
