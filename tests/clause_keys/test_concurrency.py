"""Concurrent pull requests (spec: Concurrent pull requests)."""

import subprocess

from clause_keys import assign
from clause_keys.__main__ import main as cli

from conftest import BOT, checks, key, run_validate


def new_clause(repo, number, title):
    clauses = [(1, "Electronic voting", key(4)), (2, "Voter roll", key(5))]
    clauses += [(n, t, None) for n, t in [(number, title)]]
    repo.topic("T02", "voting", clauses)


def keyed_branch(repo, name, number, title, new_key):
    repo.branch(name, "main")
    new_clause(repo, number, title)
    repo.commit(f"Add {title}")
    changes = assign.plan(str(repo.path), "main", "HEAD", lambda: new_key)
    for path, text in changes.items():
        repo.write(path, text)
    repo.commit("Assign clause keys", author=BOT)


def setup_two_branches(repo):
    # Branch a adds T01-C04; branch b adds T02-C03. Both append to the register.
    repo.branch("a", "main")
    repo.topic("T01", "purpose", [(1, "Purpose", key(1)), (2, "Role", key(2)),
                                  (3, "Policies", key(3)), (4, "Scope", None)])
    repo.commit("Add scope")
    for path, text in assign.plan(str(repo.path), "main", "HEAD", lambda: key(30)).items():
        repo.write(path, text)
    repo.commit("Assign clause keys", author=BOT)
    keyed_branch(repo, "b", 3, "Proxies", key(31))
    # a merges first.
    repo.checkout("main")
    repo.git("merge", "-q", "--ff-only", "a")
    repo.checkout("b")


def merge_main(repo):
    return subprocess.run(["git", "-C", str(repo.path), "merge", "--no-edit", "main"],
                          capture_output=True, text=True)


def test_register_conflict_resolved_by_keeping_every_row(repo):
    setup_two_branches(repo)
    assert merge_main(repo).returncode != 0          # both appended: conflict
    assert cli(["resolve-register", "--repo", str(repo.path)]) == 0
    repo.git("commit", "-q", "--no-edit")
    text = repo.read("register/clause-keys.md")
    assert text.index(key(30)) < text.index(key(31))
    result = run_validate(repo)
    assert result.ok, result.failures


def test_resolution_dropping_mains_row_rejected(repo):
    setup_two_branches(repo)
    merge_main(repo)
    repo.git("checkout", "--ours", "register/clause-keys.md")   # the branch's version only
    repo.git("add", "register/clause-keys.md")
    repo.git("commit", "-q", "--no-edit")
    assert "Append-only" in checks(run_validate(repo))


def test_resolution_dropping_branchs_row_rejected(repo):
    setup_two_branches(repo)
    merge_main(repo)
    repo.git("checkout", "--theirs", "register/clause-keys.md")  # main's version only
    repo.git("add", "register/clause-keys.md")
    repo.git("commit", "-q", "--no-edit")
    assert "Registered" in checks(run_validate(repo))


def test_branch_behind_main_is_validated_against_mains_register(repo):
    setup_two_branches(repo)
    # Branch b has not been updated: main's newer row is not on b, which looks
    # like a deleted row. The up-to-date rule makes b update before merging.
    assert "Append-only" in checks(run_validate(repo))


def test_same_key_drawn_by_two_branches_is_caught(repo):
    keyed_branch(repo, "x", 3, "Proxies", key(40))
    repo.checkout("main")
    repo.git("merge", "-q", "--ff-only", "x")
    repo.branch("y", "main~2")
    repo.topic("T01", "purpose", [(1, "Purpose", key(1)), (2, "Role", key(2)),
                                  (3, "Policies", key(3)), (4, "Scope", None)])
    repo.commit("Add scope")
    for path, text in assign.plan(str(repo.path), "main~2", "HEAD", lambda: key(40)).items():
        repo.write(path, text)
    repo.commit("Assign clause keys", author=BOT)
    merge_main(repo)
    cli(["resolve-register", "--repo", str(repo.path)])
    repo.git("commit", "-q", "--no-edit")
    found = checks(run_validate(repo))
    assert found & {"Unique within a set", "Well-formed"}
