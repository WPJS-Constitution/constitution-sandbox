// Minimal GitHub REST API client (Node's built-in fetch only).

const API = "https://api.github.com";

export async function call(token, method, path, body = undefined) {
  const response = await fetch(API + path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "wpjs-clause-keys",
    },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} failed: ${response.status} ${text}`);
  return text ? JSON.parse(text) : {};
}

/**
 * Create one commit on top of parent and fast-forward branch to it.
 *
 * Commits created through the API by a GitHub App are signed by GitHub and
 * attributed to the App, which is what the "Issued by automation" check
 * verifies. The branch update is not forced: if the branch has moved since
 * parent, the call fails and the next workflow run starts again.
 */
export async function commitFiles(token, repository, branch, parent, changes, message) {
  const baseTree = (await call(token, "GET", `/repos/${repository}/git/commits/${parent}`)).tree.sha;
  const tree = (await call(token, "POST", `/repos/${repository}/git/trees`, {
    base_tree: baseTree,
    tree: Object.keys(changes).sort().map((path) =>
      ({ path, mode: "100644", type: "blob", content: changes[path] })),
  })).sha;
  const commit = (await call(token, "POST", `/repos/${repository}/git/commits`,
                             { message, tree, parents: [parent] })).sha;
  await call(token, "PATCH", `/repos/${repository}/git/refs/heads/${branch}`, { sha: commit, force: false });
  return commit;
}

export async function createBranch(token, repository, branch, sha) {
  await call(token, "POST", `/repos/${repository}/git/refs`, { ref: `refs/heads/${branch}`, sha });
}

export async function openPullRequest(token, repository, head, base, title, body) {
  return (await call(token, "POST", `/repos/${repository}/pulls`, { head, base, title, body })).html_url;
}

export async function comment(token, repository, number, body) {
  await call(token, "POST", `/repos/${repository}/issues/${number}/comments`, { body });
}

/** A checker: null for a verified commit by the App, else the problem. */
export function commitChecker(token, repository, botLogin) {
  return async (sha) => {
    const data = await call(token, "GET", `/repos/${repository}/commits/${sha}`);
    const author = data.author?.login;
    if (author !== botLogin) return `was authored by ${author ?? "an unknown author"}, not ${botLogin}`;
    if (!data.commit?.verification?.verified) {
      return "is not a verified commit (was the branch rebased? update branches by merging main, not rebasing)";
    }
    return null;
  };
}
