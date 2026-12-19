"""Validation checks (spec: Validation)."""

from conftest import BOT, DASH, Repo, checks, key, run_validate

T01 = "topics/T01-purpose/BASE"
T02 = "topics/T02-voting/BASE"


def test_unchanged_repository_passes(repo):
    result = run_validate(repo)
    assert result.ok, result.failures


# ---------------------------------------------------------------- identity


def renumber_t01_c03_to_c02(repo, keep_key=True):
    """Remove T01-C02 and renumber T01-C03 to T01-C02 everywhere."""
    repo.delete(f"{T01}/T01-C02-role.md")
    repo.move(f"{T01}/T01-C03-policies.md", f"{T01}/T01-C02-policies.md")
    text = repo.read(f"{T01}/T01-C02-policies.md").replace("T01-C03", "T01-C02")
    if not keep_key:
        text = text.replace(f"<!-- clause-key: {key(3)} -->\n", "")
    repo.write(f"{T01}/T01-C02-policies.md", text)
    index = repo.read(f"{T01}/index.md")
    index = index.replace(f"- [T01-C02 {DASH} Role](T01-C02-role.md)\n", "")
    index = index.replace(f"[T01-C03 {DASH} Policies](T01-C03-policies.md)",
                          f"[T01-C02 {DASH} Policies](T01-C02-policies.md)")
    repo.write(f"{T01}/index.md", index)


def test_renumbering_keeps_keys(repo):
    renumber_t01_c03_to_c02(repo)
    repo.commit("Renumber T01")
    result = run_validate(repo)
    assert result.ok, result.failures
    assert result.report["relabelled"] == [(key(3), "T01-C03", "T01-C02")]
    assert result.report["new"] == []


def test_removing_a_clause_needs_no_register_change(repo):
    renumber_t01_c03_to_c02(repo)
    repo.commit("Remove T01-C02")
    result = run_validate(repo)
    assert result.ok, result.failures
    assert result.report["inactive"] == [(key(2), "T01-C02", "")]


def test_lost_key_line_is_shown_in_report(repo):
    renumber_t01_c03_to_c02(repo, keep_key=False)
    repo.commit("Renumber, losing the key line")
    result = run_validate(repo)
    assert "Present" in checks(result)
    assert (key(3), "T01-C03", "") in result.report["inactive"]


def test_clause_moved_to_another_topic_keeps_key(repo):
    repo.move(f"{T01}/T01-C03-policies.md", f"{T02}/T02-C03-policies.md")
    repo.write(f"{T02}/T02-C03-policies.md",
               repo.read(f"{T02}/T02-C03-policies.md").replace("T01-C03", "T02-C03"))
    repo.write(f"{T01}/index.md", repo.read(f"{T01}/index.md").replace(
        f"- [T01-C03 {DASH} Policies](T01-C03-policies.md)\n", ""))
    repo.write(f"{T02}/index.md", repo.read(f"{T02}/index.md").replace(
        f"(T02-C02-voter-roll.md)\n",
        f"(T02-C02-voter-roll.md)\n- [T02-C03 {DASH} Policies](T02-C03-policies.md)\n"))
    repo.commit("Move clause")
    result = run_validate(repo)
    assert result.ok, result.failures
    assert result.report["relabelled"] == [(key(3), "T01-C03", "T02-C03")]


# ---------------------------------------------------------------- keys


def set_key(repo, path, new_key):
    lines = repo.read(path).split("\n")
    lines[1] = f"<!-- clause-key: {new_key} -->"
    repo.write(path, "\n".join(lines))


def test_duplicate_keys_rejected(repo):
    set_key(repo, f"{T02}/T02-C02-voter-roll.md", key(4))
    repo.commit()
    assert "Unique within a set" in checks(run_validate(repo))


def test_historical_occurrences_permitted(repo):
    # Create V1 from BASE and switch the MRI to MASTER: the same keys then
    # appear in BASE, V1 and MASTER.
    for snapshot in ("V1", "MASTER"):
        repo.topic("T01", "purpose", [(1, "Purpose", key(1)), (2, "Role", key(2)),
                                      (3, "Policies", key(3))], snapshot=snapshot)
        repo.topic("T02", "voting", [(1, "Electronic voting", key(4)), (2, "Voter roll", key(5))],
                   snapshot=snapshot)
    repo.mri([("T01", "purpose", "MASTER"), ("T02", "voting", "MASTER")])
    repo.write("versions/constitution-v1.md", "# Constitution Version 1\n")
    repo.commit("Establish V1")
    result = run_validate(repo)
    assert result.ok, result.failures


def test_reusing_an_inactive_key_rejected(repo):
    renumber_t01_c03_to_c02(repo)
    repo.commit("Remove T01-C02")
    repo.git("checkout", "-q", "main")
    repo.git("merge", "-q", "--ff-only", "pr")
    repo.branch("pr2")
    repo.topic("T02", "voting", [(1, "Electronic voting", key(4)), (2, "Voter roll", key(5)),
                                 (3, "Proxies", key(2))])
    repo.commit("New clause given an old key")
    assert "Not reused" in checks(run_validate(repo))


def test_missing_key_rejected(repo):
    path = f"{T01}/T01-C01-purpose.md"
    repo.write(path, repo.read(path).replace(f"<!-- clause-key: {key(1)} -->\n", ""))
    repo.commit()
    assert "Present" in checks(run_validate(repo))


def test_two_key_lines_rejected(repo):
    path = f"{T01}/T01-C01-purpose.md"
    repo.write(path, repo.read(path) + f"<!-- clause-key: {key(9)} -->\n")
    repo.commit()
    assert "Present" in checks(run_validate(repo))


def test_misspelled_key_line_rejected(repo):
    path = f"{T01}/T01-C01-purpose.md"
    repo.write(path, repo.read(path).replace("<!-- clause-key:", "<!--clause-key:"))
    repo.commit()
    assert "Format" in checks(run_validate(repo))


def test_malformed_key_rejected(repo):
    set_key(repo, f"{T01}/T01-C01-purpose.md", "ABC10ilo")
    repo.commit()
    assert "Format" in checks(run_validate(repo))


def test_key_not_directly_under_heading_rejected(repo):
    path = f"{T01}/T01-C01-purpose.md"
    text = repo.read(path).replace(f"<!-- clause-key: {key(1)} -->\n", "")
    repo.write(path, text + f"<!-- clause-key: {key(1)} -->\n")
    repo.commit()
    assert "Format" in checks(run_validate(repo))


def test_unregistered_key_rejected(repo):
    set_key(repo, f"{T01}/T01-C01-purpose.md", key(99))
    repo.commit()
    assert "Registered" in checks(run_validate(repo))


# ---------------------------------------------------------------- register


def add_clause_with_row(repo, author):
    repo.topic("T02", "voting", [(1, "Electronic voting", key(4)), (2, "Voter roll", key(5)),
                                 (3, "Proxies", key(6))])
    repo.write("register/clause-keys.md",
               repo.read("register/clause-keys.md") + f"| {key(6)} | T02-C03 | 2026-12-21 |\n")
    repo.commit("Add clause", author=author)


def test_rows_added_by_the_app_accepted(repo):
    add_clause_with_row(repo, BOT)
    result = run_validate(repo)
    assert result.ok, result.failures


def test_rows_added_by_anyone_else_rejected(repo):
    add_clause_with_row(repo, "Someone")
    assert "Issued by automation" in checks(run_validate(repo))


def test_creating_the_empty_register_needs_no_app(tmp_path):
    """The architecture pull request creates the register by hand; it issues no keys."""
    r = Repo(tmp_path / "bootstrap")
    r.mri([("T01", "purpose", "BASE")])
    r.topic("T01", "purpose", [(1, "Purpose", None)])
    r.commit("Before the architecture")
    r.branch("pr")
    r.register([])
    r.commit("Add clause key architecture", author="Someone")
    assert "Issued by automation" not in checks(run_validate(r))


def edit_register(repo, transform):
    repo.write("register/clause-keys.md", transform(repo.read("register/clause-keys.md")))
    repo.commit(author=BOT)
    return checks(run_validate(repo))


def test_existing_row_edited_rejected(repo):
    assert "Append-only" in edit_register(repo, lambda t: t.replace("T01-C02 | 2026-12-20",
                                                                     "T01-C09 | 2026-12-20"))


def test_existing_row_deleted_rejected(repo):
    assert "Append-only" in edit_register(
        repo, lambda t: t.replace(f"| {key(2)} | T01-C02 | 2026-12-20 |\n", ""))


def test_rows_reordered_rejected(repo):
    def swap(text):
        lines = text.split("\n")
        lines[4], lines[5] = lines[5], lines[4]
        return "\n".join(lines)
    assert "Append-only" in edit_register(repo, swap)


def test_row_inserted_above_existing_rows_rejected(repo):
    assert "Append-only" in edit_register(
        repo, lambda t: t.replace("|---|---|---|\n", f"|---|---|---|\n| {key(7)} | T02-C03 | 2026-12-21 |\n"))


def test_duplicate_register_key_rejected(repo):
    assert "Well-formed" in edit_register(repo, lambda t: t + f"| {key(1)} | T02-C03 | 2026-12-21 |\n")


def test_malformed_register_row_rejected(repo):
    assert "Well-formed" in edit_register(repo, lambda t: t + "| short | T02-C3 | 21 Dec |\n")


# ---------------------------------------------------------------- numbering


def test_numbering_must_start_at_c01(repo):
    repo.git("rm", "-q", "-r", T02)
    repo.topic("T02", "voting", [(2, "Electronic voting", key(4)), (3, "Voter roll", key(5))])
    repo.commit()
    assert "Sequential numbering" in checks(run_validate(repo))


def test_numbering_gap_rejected(repo):
    renumber_t01_c03_to_c02(repo)
    repo.move(f"{T01}/T01-C02-policies.md", f"{T01}/T01-C04-policies.md")
    repo.write(f"{T01}/T01-C04-policies.md",
               repo.read(f"{T01}/T01-C04-policies.md").replace("T01-C02", "T01-C04"))
    repo.write(f"{T01}/index.md", repo.read(f"{T01}/index.md").replace("T01-C02", "T01-C04"))
    repo.commit()
    assert "Sequential numbering" in checks(run_validate(repo))


def test_repeated_label_rejected(repo):
    repo.write(f"{T02}/T02-C02-proxies.md",
               f"# T02-C02 {DASH} Proxies\n<!-- clause-key: {key(6)} -->\n\nText.\n")
    repo.write(f"{T02}/index.md", repo.read(f"{T02}/index.md").replace(
        "(T02-C02-voter-roll.md)\n", f"(T02-C02-voter-roll.md)\n- [T02-C02 {DASH} Proxies](T02-C02-proxies.md)\n"))
    repo.write("register/clause-keys.md",
               repo.read("register/clause-keys.md") + f"| {key(6)} | T02-C02 | 2026-12-21 |\n")
    repo.commit(author=BOT)
    assert "Sequential numbering" in checks(run_validate(repo))


def test_index_out_of_order_rejected(repo):
    repo.topic("T01", "purpose", [(1, "Purpose", key(1)), (2, "Role", key(2)), (3, "Policies", key(3))],
               index_order=[1, 3, 2])
    repo.commit()
    assert "Sequential numbering" in checks(run_validate(repo))


def test_clause_missing_from_index_rejected(repo):
    repo.write(f"{T01}/index.md", repo.read(f"{T01}/index.md").replace(
        f"- [T01-C02 {DASH} Role](T01-C02-role.md)\n", ""))
    repo.commit()
    assert "Index complete" in checks(run_validate(repo))


def test_clause_listed_twice_rejected(repo):
    repo.write(f"{T01}/index.md", repo.read(f"{T01}/index.md").replace(
        "(T01-C02-role.md)\n", f"(T01-C02-role.md)\n- [T01-C02 {DASH} Role](T01-C02-role.md)\n"))
    repo.commit()
    assert "Index complete" in checks(run_validate(repo))


def test_broken_index_link_rejected(repo):
    repo.write(f"{T01}/index.md", repo.read(f"{T01}/index.md").replace(
        "(T01-C02-role.md)", "(T01-C02-rol.md)"))
    repo.commit()
    assert "Index complete" in checks(run_validate(repo))


def test_heading_disagreeing_with_file_name_rejected(repo):
    path = f"{T01}/T01-C02-role.md"
    repo.write(path, repo.read(path).replace("# T01-C02", "# T01-C07"))
    repo.commit()
    assert "Label consistency" in checks(run_validate(repo))


def test_index_entry_disagreeing_with_file_rejected(repo):
    repo.write(f"{T01}/index.md", repo.read(f"{T01}/index.md").replace(
        f"[T01-C02 {DASH} Role]", f"[T01-C05 {DASH} Role]"))
    repo.commit()
    assert "Label consistency" in checks(run_validate(repo))


def test_label_in_wrong_topic_folder_rejected(repo):
    repo.move(f"{T01}/T01-C03-policies.md", f"{T01}/T02-C03-policies.md")
    repo.write(f"{T01}/T02-C03-policies.md",
               repo.read(f"{T01}/T02-C03-policies.md").replace("T01-C03", "T02-C03"))
    repo.write(f"{T01}/index.md", repo.read(f"{T01}/index.md").replace(
        f"[T01-C03 {DASH} Policies](T01-C03-policies.md)", f"[T02-C03 {DASH} Policies](T02-C03-policies.md)"))
    repo.commit()
    assert "Label consistency" in checks(run_validate(repo))


def test_misnamed_file_rejected(repo):
    repo.write(f"{T01}/T01-04-notice.md", f"# T01-C04 {DASH} Notice\n\nText.\n")
    repo.commit()
    assert "Recognised files" in checks(run_validate(repo))


# ---------------------------------------------------------------- structure


def establish_v1(repo):
    for tid, slug, clauses in [
        ("T01", "purpose", [(1, "Purpose", key(1)), (2, "Role", key(2)), (3, "Policies", key(3))]),
        ("T02", "voting", [(1, "Electronic voting", key(4)), (2, "Voter roll", key(5))]),
    ]:
        repo.topic(tid, slug, clauses, snapshot="V1")
        repo.topic(tid, slug, clauses, snapshot="MASTER")
    repo.mri([("T01", "purpose", "MASTER"), ("T02", "voting", "MASTER")])
    repo.commit("Establish V1")
    repo.git("checkout", "-q", "main")
    repo.git("merge", "-q", "--ff-only", "pr")
    repo.branch("after-v1")


def test_changing_a_numbered_snapshot_rejected(repo):
    establish_v1(repo)
    path = "topics/T01-purpose/V1/T01-C01-purpose.md"
    repo.write(path, repo.read(path).replace("Text of", "Changed text of"))
    repo.commit()
    assert "Frozen snapshots" in checks(run_validate(repo))


def test_changing_base_after_v1_rejected(repo):
    establish_v1(repo)
    path = f"{T01}/T01-C01-purpose.md"
    repo.write(path, repo.read(path).replace("Text of", "Changed text of"))
    repo.commit()
    assert "Frozen snapshots" in checks(run_validate(repo))


def test_changing_master_after_v1_accepted(repo):
    establish_v1(repo)
    path = "topics/T01-purpose/MASTER/T01-C01-purpose.md"
    repo.write(path, repo.read(path).replace("Text of", "Changed text of"))
    repo.commit()
    result = run_validate(repo)
    assert result.ok, result.failures


def test_new_snapshot_set_checked_as_a_set(repo):
    repo.topic("T01", "purpose", [(1, "Purpose", key(1)), (2, "Role", key(1))], snapshot="V1")
    repo.topic("T02", "voting", [(1, "Electronic voting", key(4))], snapshot="V1")
    repo.commit("Incomplete V1 with a duplicate")
    assert "Unique within a set" in checks(run_validate(repo))


def test_content_and_architecture_in_one_pull_request_rejected(repo):
    path = f"{T01}/T01-C01-purpose.md"
    repo.write(path, repo.read(path).replace("Text of", "Changed text of"))
    repo.write(".github/workflows/extra.yml", "name: extra\n")
    repo.commit()
    assert "Content and architecture apart" in checks(run_validate(repo))


def test_content_with_rationale_and_versions_accepted(repo):
    path = f"{T01}/T01-C01-purpose.md"
    repo.write(path, repo.read(path).replace("Text of", "Changed text of"))
    repo.write("rationale/T01-purpose.md", "# Rationale\n")
    repo.write("versions/current-status.md", "# Status\n")
    repo.commit()
    result = run_validate(repo)
    assert result.ok, result.failures
