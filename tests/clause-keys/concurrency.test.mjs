// Concurrent pull requests (spec: Concurrent pull requests).

import assert from "node:assert/strict";
import { test } from "node:test";

import { plan } from "../../scripts/clause-keys/assign.mjs";
import { main as cli } from "../../scripts/clause-keys/cli.mjs";
import { BOT, checks, key, keyedRepo, runValidate } from "./helpers.mjs";

function assignWith(repo, base, newKey) {
  for (const [path, text] of Object.entries(plan(repo.path, base, "HEAD", { keySource: () => newKey }))) {
    repo.write(path, text);
  }
  repo.commit("Assign clause keys", BOT);
}

function addProxies(repo, branch, start, newKey) {
  repo.branch(branch, start);
  repo.topic("T02", "voting", [[1, "Electronic voting", key(4)], [2, "Voter roll", key(5)], [3, "Proxies", null]]);
  repo.commit("Add Proxies");
  assignWith(repo, start, newKey);
}

function addScope(repo, base, newKey) {
  repo.topic("T01", "purpose", [[1, "Purpose", key(1)], [2, "Role", key(2)], [3, "Policies", key(3)], [4, "Scope", null]]);
  repo.commit("Add Scope");
  assignWith(repo, base, newKey);
}

/** Branch a adds T01-C04; branch b adds T02-C03. Both append to the register; a merges first. */
function setupTwoBranches() {
  const repo = keyedRepo();
  repo.branch("a", "main");
  addScope(repo, "main", key(30));
  addProxies(repo, "b", "main", key(31));
  repo.checkout("main");
  repo.git("merge", "-q", "--ff-only", "a");
  repo.checkout("b");
  return repo;
}

const mergeMain = (repo) => repo.tryGit("merge", "--no-edit", "main");

test("a register conflict is resolved by keeping every row", async () => {
  const repo = setupTwoBranches();
  assert.notEqual(mergeMain(repo), 0); // both appended: conflict
  assert.equal(await cli(["resolve-register", "--repo", repo.path]), 0);
  repo.git("commit", "-q", "--no-edit");
  const text = repo.read("register/clause-keys.md");
  assert.ok(text.indexOf(key(30)) < text.indexOf(key(31)));
  assert.deepEqual((await runValidate(repo)).failures, []);
});

test("a resolution dropping main's row is rejected", async () => {
  const repo = setupTwoBranches();
  mergeMain(repo);
  repo.git("checkout", "--ours", "register/clause-keys.md"); // the branch's version only
  repo.git("add", "register/clause-keys.md");
  repo.git("commit", "-q", "--no-edit");
  assert.ok((await checks(repo)).has("Append-only"));
});

test("a resolution dropping the branch's row is rejected", async () => {
  const repo = setupTwoBranches();
  mergeMain(repo);
  repo.git("checkout", "--theirs", "register/clause-keys.md"); // main's version only
  repo.git("add", "register/clause-keys.md");
  repo.git("commit", "-q", "--no-edit");
  assert.ok((await checks(repo)).has("Registered"));
});

test("a branch behind main is validated against main's register", async () => {
  // Branch b has not been updated: main's newer row is not on b, which looks
  // like a deleted row. The up-to-date rule makes b update before merging.
  const repo = setupTwoBranches();
  assert.ok((await checks(repo)).has("Append-only"));
});

test("the same key drawn by two branches is caught", async () => {
  const repo = keyedRepo();
  addProxies(repo, "x", "main", key(40));
  repo.checkout("main");
  repo.git("merge", "-q", "--ff-only", "x");
  repo.branch("y", "main~2");
  addScope(repo, "main~2", key(40));
  mergeMain(repo);
  await cli(["resolve-register", "--repo", repo.path]);
  repo.git("commit", "-q", "--no-edit");
  const found = await checks(repo);
  assert.ok(found.has("Unique within a set") || found.has("Well-formed"));
});
