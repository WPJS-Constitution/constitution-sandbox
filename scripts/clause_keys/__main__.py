"""Command line: python -m clause_keys <command> (run with scripts/ on PYTHONPATH)."""

from __future__ import annotations

import argparse
import json
import os
import sys

from . import assign, github, register, validate
from .core import REGISTER_PATH, git


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="clause_keys")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("validate", help="run every validation check")
    p.add_argument("--repo", default=".")
    p.add_argument("--base", help="main's commit; omit to check the head on its own")
    p.add_argument("--head", default="HEAD")
    p.add_argument("--summary", help="also append the report to this file")
    p.add_argument("--verify-commits", action="store_true",
                   help="check register commits are verified App commits (needs GITHUB_TOKEN)")
    p.add_argument("--repository", default=os.environ.get("GITHUB_REPOSITORY"))
    p.add_argument("--bot-login", default=os.environ.get("CLAUSE_KEYS_BOT_LOGIN"))

    p = sub.add_parser("plan", help="work out which Clauses need keys")
    p.add_argument("--repo", default=".")
    p.add_argument("--base")
    p.add_argument("--head", default="HEAD")
    p.add_argument("--out", required=True, help="JSON file to write the planned changes to")

    p = sub.add_parser("write", help="apply a plan to the working tree (local use)")
    p.add_argument("--repo", default=".")
    p.add_argument("--plan", required=True)

    p = sub.add_parser("commit", help="commit a plan to a branch through the GitHub API")
    p.add_argument("--plan", required=True)
    p.add_argument("--repository", required=True)
    p.add_argument("--branch", required=True)
    p.add_argument("--parent", required=True)
    p.add_argument("--message", default="Assign clause keys")

    p = sub.add_parser("backfill", help="open the one-off back-fill pull request")
    p.add_argument("--plan", required=True)
    p.add_argument("--repository", required=True)
    p.add_argument("--base-sha", required=True)
    p.add_argument("--branch", default="assign-clause-keys")

    p = sub.add_parser("comment", help="comment on a pull request")
    p.add_argument("--repository", required=True)
    p.add_argument("--number", type=int, required=True)
    p.add_argument("--body-file", required=True)

    p = sub.add_parser("resolve-register",
                       help="resolve a register merge conflict, keeping every row")
    p.add_argument("--repo", default=".")
    p.add_argument("--main-side", choices=["theirs", "ours"], default="theirs",
                   help="which side of the conflicted merge is main (theirs when merging main in)")

    args = parser.parse_args(argv)
    return COMMANDS[args.command](args)


def token() -> str:
    value = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if not value:
        raise SystemExit("GH_TOKEN or GITHUB_TOKEN must be set")
    return value


def cmd_validate(args) -> int:
    checker = None
    if args.verify_commits:
        if not (args.repository and args.bot_login):
            raise SystemExit("--verify-commits needs --repository and --bot-login")
        checker = github.commit_checker(token(), args.repository, args.bot_login)
    result = validate.validate(args.repo, args.base, args.head, checker)
    text = validate.render(result)
    print(text)
    if args.summary:
        with open(args.summary, "a", encoding="utf-8") as handle:
            handle.write(text)
    return 0 if result.ok else 1


def cmd_plan(args) -> int:
    changes = assign.plan(args.repo, args.base, args.head)
    with open(args.out, "w", encoding="utf-8") as handle:
        json.dump(changes, handle, ensure_ascii=False, indent=1)
    count = max(len(changes) - 1, 0)
    print(f"{count} Clause(s) need a key")
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a", encoding="utf-8") as handle:
            handle.write(f"count={count}\n")
    return 0


def load(path: str) -> dict[str, str]:
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def cmd_write(args) -> int:
    for path, text in load(args.plan).items():
        with open(os.path.join(args.repo, path), "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
    return 0


def cmd_commit(args) -> int:
    changes = load(args.plan)
    if not changes:
        print("Nothing to commit")
        return 0
    sha = github.commit_files(token(), args.repository, args.branch, args.parent,
                              changes, args.message)
    print(f"Committed {sha} to {args.branch}")
    return 0


def cmd_backfill(args) -> int:
    changes = load(args.plan)
    if not changes:
        print("Every Clause already has a key; nothing to back-fill")
        return 0
    count = len(changes) - 1
    github.create_branch(token(), args.repository, args.branch, args.base_sha)
    github.commit_files(token(), args.repository, args.branch, args.base_sha, changes,
                        "Assign clause keys to existing Clauses")
    url = github.open_pull_request(
        token(), args.repository, args.branch, "main",
        "Assign clause keys to existing Clauses",
        f"One-off back-fill (Clause key specification, PR 2).\n\n"
        f"- {count} Clause files gain exactly one line: their clause key, directly under the heading.\n"
        f"- `{REGISTER_PATH}` gains {count} rows.\n"
        f"- No wording, Label or meaning changes.\n\n"
        f"Review: every Clause file in Files changed should show +1 \u22120.",
    )
    print(f"Opened {url}")
    return 0


def cmd_comment(args) -> int:
    with open(args.body_file, encoding="utf-8") as handle:
        github.comment(token(), args.repository, args.number, handle.read())
    return 0


def cmd_resolve_register(args) -> int:
    main_stage, branch_stage = (":3:", ":2:") if args.main_side == "theirs" else (":2:", ":3:")
    main_text = git(args.repo, "show", main_stage + REGISTER_PATH)
    branch_text = git(args.repo, "show", branch_stage + REGISTER_PATH)
    merged = register.resolve_union(main_text, branch_text)
    with open(os.path.join(args.repo, REGISTER_PATH), "w", encoding="utf-8", newline="\n") as handle:
        handle.write(merged)
    git(args.repo, "add", REGISTER_PATH)
    print(f"Resolved {REGISTER_PATH}: kept every row from both sides")
    return 0


COMMANDS = {
    "validate": cmd_validate, "plan": cmd_plan, "write": cmd_write, "commit": cmd_commit,
    "backfill": cmd_backfill, "comment": cmd_comment, "resolve-register": cmd_resolve_register,
}

if __name__ == "__main__":
    sys.exit(main())
