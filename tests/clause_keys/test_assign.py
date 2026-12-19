"""Key assignment (spec: Key assignment and authentication)."""

import itertools
import re

from clause_keys import assign
from clause_keys.core import KEY_RE

from conftest import BOT, DASH, checks, key, run_validate

T02 = "topics/T02-voting/BASE"


def apply(repo, changes, author=BOT):
    for path, text in changes.items():
        repo.write(path, text)
    repo.commit("Assign clause keys", author=author)


def sequence(*keys):
    source = iter(keys)
    return lambda: next(source)


def add_two_clauses(repo):
    repo.topic("T02", "voting", [(1, "Electronic voting", key(4)), (2, "Voter roll", key(5)),
                                 (3, "Proxies", None), (4, "Abstention", None)])
    repo.commit("Add two clauses")


def test_assigns_only_to_clauses_without_keys(repo):
    add_two_clauses(repo)
    changes = assign.plan(str(repo.path), "main", "HEAD", sequence(key(20), key(21)), "2026-12-21")
    assert sorted(changes) == ["register/clause-keys.md", f"{T02}/T02-C03-proxies.md",
                               f"{T02}/T02-C04-abstention.md"]
    before = repo.read(f"{T02}/T02-C03-proxies.md").split("\n")
    after = changes[f"{T02}/T02-C03-proxies.md"].split("\n")
    assert after == [before[0], f"<!-- clause-key: {key(20)} -->"] + before[1:]
    register = changes["register/clause-keys.md"]
    assert register.endswith(f"| {key(20)} | T02-C03 | 2026-12-21 |\n"
                             f"| {key(21)} | T02-C04 | 2026-12-21 |\n")
    assert register.startswith(repo.read("register/clause-keys.md"))
    apply(repo, changes)
    result = run_validate(repo)
    assert result.ok, result.failures
    assert [r[0] for r in result.report["new"]] == [key(20), key(21)]


def test_second_run_changes_nothing(repo):
    add_two_clauses(repo)
    apply(repo, assign.plan(str(repo.path), "main", "HEAD"))
    assert assign.plan(str(repo.path), "main", "HEAD") == {}


def test_updating_branch_from_main_does_not_regenerate_keys(repo):
    add_two_clauses(repo)
    apply(repo, assign.plan(str(repo.path), "main", "HEAD", sequence(key(20), key(21))))
    repo.checkout("main")
    repo.write("rationale/notes.md", "# Notes\n")
    repo.commit("Unrelated change on main")
    repo.checkout("pr")
    repo.git("merge", "-q", "--no-edit", "main")
    assert assign.plan(str(repo.path), "main", "HEAD") == {}
    assert f"<!-- clause-key: {key(20)} -->" in repo.read(f"{T02}/T02-C03-proxies.md")


def test_issued_key_is_redrawn(repo):
    add_two_clauses(repo)
    # key(1) is in use and key(2) is registered; both must be skipped.
    changes = assign.plan(str(repo.path), "main", "HEAD",
                          sequence(key(1), key(2), key(20), key(20), key(21)))
    register = changes["register/clause-keys.md"]
    assert f"| {key(20)} | T02-C03 |" in register
    assert f"| {key(21)} | T02-C04 |" in register


def test_random_keys_are_valid_and_varied():
    keys = {assign.random_key() for _ in range(2000)}
    assert all(KEY_RE.match(k) for k in keys)
    assert len(keys) == 2000


def test_backfill_adds_exactly_one_line_per_clause(keyless):
    changes = assign.plan(str(keyless.path), None, "HEAD", today="2026-12-21")
    clause_paths = [p for p in changes if p.startswith("topics/")]
    assert len(clause_paths) == 5
    for path in clause_paths:
        before = keyless.read(path).split("\n")
        after = changes[path].split("\n")
        assert len(after) == len(before) + 1
        assert after[:1] + after[2:] == before
        assert re.match(r"^<!-- clause-key: [2-9a-hjkmnp-z]{8} -->$", after[1])
    rows = changes["register/clause-keys.md"].strip().split("\n")[4:]
    assert [r.split("|")[2].strip() for r in rows] == ["T01-C01", "T01-C02", "T01-C03",
                                                       "T02-C01", "T02-C02"]
    apply(keyless, changes)
    result = run_validate(keyless)
    assert result.ok, result.failures


def test_misspelled_key_line_is_left_for_validation(repo):
    path = f"{T02}/T02-C01-electronic-voting.md"
    repo.write(path, repo.read(path).replace("<!-- clause-key:", "<!--clause-key:"))
    repo.commit()
    assert assign.plan(str(repo.path), "main", "HEAD") == {}
    assert "Format" in checks(run_validate(repo))


def test_copied_clause_file_keeps_failing_until_key_line_removed(repo):
    source = f"{T02}/T02-C02-voter-roll.md"
    copy = f"{T02}/T02-C03-voter-roll-copy.md"
    repo.write(copy, repo.read(source).replace("T02-C02", "T02-C03"))
    repo.write(f"{T02}/index.md", repo.read(f"{T02}/index.md").replace(
        "(T02-C02-voter-roll.md)\n",
        f"(T02-C02-voter-roll.md)\n- [T02-C03 {DASH} Voter roll copy](T02-C03-voter-roll-copy.md)\n"))
    repo.commit("Copy a clause")
    assert "Unique within a set" in checks(run_validate(repo))
    repo.write(copy, "\n".join(l for l in repo.read(copy).split("\n") if "clause-key" not in l))
    repo.commit("Remove copied key line")
    apply(repo, assign.plan(str(repo.path), "main", "HEAD"))
    result = run_validate(repo)
    assert result.ok, result.failures


def test_keys_cover_the_whole_alphabet():
    seen = set(itertools.chain.from_iterable(assign.random_key() for _ in range(500)))
    assert seen == set("23456789abcdefghjkmnpqrstuvwxyz")
