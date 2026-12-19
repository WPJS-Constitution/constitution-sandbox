"""Workflow safety (spec: Keeping write credentials away from untrusted code)."""

import re
from pathlib import Path

import yaml

WORKFLOWS = Path(__file__).resolve().parents[2] / ".github" / "workflows"
ASSIGN = WORKFLOWS / "clause-keys-assign.yml"
VALIDATE = WORKFLOWS / "clause-keys-validate.yml"

# Values a pull request author controls; they must never be inlined into a shell script.
UNTRUSTED = re.compile(r"\$\{\{\s*github\.(event\.pull_request\.(head\.ref|title|body|head\.label)"
                       r"|head_ref|event\.comment)")


def load(path):
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    data["on"] = data.pop(True, data.get("on"))   # YAML reads a bare `on:` key as True
    return data


def steps(workflow):
    return [s for job in workflow["jobs"].values() for s in job["steps"]]


def test_assignment_runs_trusted_code_only():
    workflow = load(ASSIGN)
    assert set(workflow["on"]) == {"pull_request_target", "workflow_dispatch"}
    checkouts = [s for s in steps(workflow) if s.get("uses", "").startswith("actions/checkout@")]
    trusted = [s for s in checkouts if s["with"]["path"] == "trusted"]
    assert len(trusted) == 1
    assert "base.sha" in trusted[0]["with"]["ref"]
    for step in steps(workflow):
        run = step.get("run", "")
        if "python" in run:
            assert "trusted/scripts" in run, f"step {step.get('name')} must run main's scripts"
        assert "data/scripts" not in run and "pip install" not in run


def test_every_checkout_drops_credentials():
    for path in (ASSIGN, VALIDATE):
        for step in steps(load(path)):
            if step.get("uses", "").startswith("actions/checkout@"):
                assert step["with"]["persist-credentials"] is False


def test_untrusted_values_never_inlined_in_shell():
    for path in (ASSIGN, VALIDATE):
        for step in steps(load(path)):
            assert not UNTRUSTED.search(step.get("run", "")), step.get("name")


def test_app_token_only_in_assignment_workflow():
    secret = re.compile(r"\$\{\{\s*secrets\.")
    assert secret.search(ASSIGN.read_text(encoding="utf-8"))
    assert not secret.search(VALIDATE.read_text(encoding="utf-8"))
    assert "create-github-app-token" not in VALIDATE.read_text(encoding="utf-8")


def test_default_permissions_read_only():
    for path in (ASSIGN, VALIDATE):
        assert load(path)["permissions"] == {"contents": "read"}


def test_actions_pinned_to_full_commit_shas():
    for path in (ASSIGN, VALIDATE):
        for step in steps(load(path)):
            uses = step.get("uses")
            if uses and not uses.startswith("docker://"):
                assert re.match(r"^[\w.-]+/[\w.-]+@[0-9a-f]{40}$", uses), uses


def test_validation_judges_content_with_mains_validator():
    workflow = load(VALIDATE)
    assert set(workflow["on"]) == {"pull_request", "push"}
    validate_steps = workflow["jobs"]["validate"]["steps"]
    trusted = [s for s in validate_steps if s.get("with", {}).get("path") == "trusted"]
    assert len(trusted) == 1 and "base.sha" in trusted[0]["with"]["ref"]
    run = next(s["run"] for s in validate_steps if s.get("name") == "Validate")
    assert 'scripts="$GITHUB_WORKSPACE/trusted/scripts"' in run
