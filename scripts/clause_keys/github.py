"""Minimal GitHub REST API client (standard library only)."""

from __future__ import annotations

import json
import urllib.error
import urllib.request

API = "https://api.github.com"


class ApiError(RuntimeError):
    pass


def call(token: str, method: str, path: str, body: dict | None = None) -> dict:
    request = urllib.request.Request(
        API + path, method=method,
        data=json.dumps(body).encode("utf-8") if body is not None else None,
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "wpjs-clause-keys",
        },
    )
    try:
        with urllib.request.urlopen(request) as response:
            text = response.read().decode("utf-8")
            return json.loads(text) if text else {}
    except urllib.error.HTTPError as error:
        raise ApiError(f"{method} {path} failed: {error.code} "
                       f"{error.read().decode('utf-8', 'replace')}") from None


def commit_files(token: str, repository: str, branch: str, parent: str,
                 changes: dict[str, str], message: str) -> str:
    """Create one commit on top of parent and fast-forward branch to it.

    Commits created through the API by a GitHub App are signed by GitHub and
    attributed to the App, which is what the "Issued by automation" check
    verifies. The branch update is not forced: if the branch has moved since
    parent, the call fails and the next workflow run starts again.
    """
    base_tree = call(token, "GET", f"/repos/{repository}/git/commits/{parent}")["tree"]["sha"]
    tree = call(token, "POST", f"/repos/{repository}/git/trees", {
        "base_tree": base_tree,
        "tree": [{"path": path, "mode": "100644", "type": "blob", "content": text}
                 for path, text in sorted(changes.items())],
    })["sha"]
    commit = call(token, "POST", f"/repos/{repository}/git/commits", {
        "message": message, "tree": tree, "parents": [parent],
    })["sha"]
    call(token, "PATCH", f"/repos/{repository}/git/refs/heads/{branch}",
         {"sha": commit, "force": False})
    return commit


def create_branch(token: str, repository: str, branch: str, sha: str) -> None:
    call(token, "POST", f"/repos/{repository}/git/refs", {"ref": f"refs/heads/{branch}", "sha": sha})


def open_pull_request(token: str, repository: str, head: str, base: str,
                      title: str, body: str) -> str:
    return call(token, "POST", f"/repos/{repository}/pulls",
                {"head": head, "base": base, "title": title, "body": body})["html_url"]


def comment(token: str, repository: str, number: int, body: str) -> None:
    call(token, "POST", f"/repos/{repository}/issues/{number}/comments", {"body": body})


def commit_checker(token: str, repository: str, bot_login: str):
    """Return a checker: None for a verified commit by the App, else the problem."""
    def check(sha: str) -> str | None:
        data = call(token, "GET", f"/repos/{repository}/commits/{sha}")
        author = (data.get("author") or {}).get("login")
        verified = data.get("commit", {}).get("verification", {}).get("verified")
        if author != bot_login:
            return f"was authored by {author or 'an unknown author'}, not {bot_login}"
        if not verified:
            return ("is not a verified commit (was the branch rebased? update branches by "
                    "merging main, not rebasing)")
        return None
    return check
