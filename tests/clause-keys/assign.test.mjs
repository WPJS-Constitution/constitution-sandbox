// Key assignment (spec: Key assignment and authentication).

import assert from "node:assert/strict";
import { test } from "node:test";

import { plan, randomKey } from "../../scripts/clause-keys/assign.mjs";
import { KEY_RE } from "../../scripts/clause-keys/core.mjs";
import { BOT, DASH, checks, key, keyedRepo, keylessRepo, runValidate } from "./helpers.mjs";

const T02 = "topics/T02-voting/BASE";

function apply(repo, changes, author = BOT) {
  for (const [path, text] of Object.entries(changes)) repo.write(path, text);
  repo.commit("Assign clause keys", author);
}

function sequence(...keys) {
  let i = 0;
  return () => keys[i++];
}

function addTwoClauses(repo) {
  repo.topic("T02", "voting", [[1, "Electronic voting", key(4)], [2, "Voter roll", key(5)],
                               [3, "Proxies", null], [4, "Abstention", null]]);
  repo.commit("Add two clauses");
}

test("assigns keys only to Clauses without one", async () => {
  const repo = keyedRepo();
  addTwoClauses(repo);
  const changes = plan(repo.path, "main", "HEAD", { keySource: sequence(key(20), key(21)), today: "2026-12-21" });
  assert.deepEqual(Object.keys(changes).sort(), ["register/clause-keys.md", `${T02}/T02-C03-proxies.md`,
                                                 `${T02}/T02-C04-abstention.md`]);
  const before = repo.read(`${T02}/T02-C03-proxies.md`).split("\n");
  const after = changes[`${T02}/T02-C03-proxies.md`].split("\n");
  assert.deepEqual(after, [before[0], `<!-- clause-key: ${key(20)} -->`, ...before.slice(1)]);
  const register = changes["register/clause-keys.md"];
  assert.ok(register.endsWith(`| ${key(20)} | T02-C03 | 2026-12-21 |\n| ${key(21)} | T02-C04 | 2026-12-21 |\n`));
  assert.ok(register.startsWith(repo.read("register/clause-keys.md")));
  apply(repo, changes);
  const result = await runValidate(repo);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.report.new.map((r) => r[0]), [key(20), key(21)]);
});

test("a second run changes nothing", () => {
  const repo = keyedRepo();
  addTwoClauses(repo);
  apply(repo, plan(repo.path, "main", "HEAD"));
  assert.deepEqual(plan(repo.path, "main", "HEAD"), {});
});

test("updating a branch from main does not regenerate keys", () => {
  const repo = keyedRepo();
  addTwoClauses(repo);
  apply(repo, plan(repo.path, "main", "HEAD", { keySource: sequence(key(20), key(21)) }));
  repo.checkout("main");
  repo.write("rationale/notes.md", "# Notes\n");
  repo.commit("Unrelated change on main");
  repo.checkout("pr");
  repo.git("merge", "-q", "--no-edit", "main");
  assert.deepEqual(plan(repo.path, "main", "HEAD"), {});
  assert.ok(repo.read(`${T02}/T02-C03-proxies.md`).includes(`<!-- clause-key: ${key(20)} -->`));
});

test("an issued key is redrawn", () => {
  const repo = keyedRepo();
  addTwoClauses(repo);
  // key(1) is in use and key(2) is registered; both must be skipped.
  const changes = plan(repo.path, "main", "HEAD",
                       { keySource: sequence(key(1), key(2), key(20), key(20), key(21)) });
  const register = changes["register/clause-keys.md"];
  assert.ok(register.includes(`| ${key(20)} | T02-C03 |`));
  assert.ok(register.includes(`| ${key(21)} | T02-C04 |`));
});

test("random keys are valid and varied", () => {
  const keys = new Set(Array.from({ length: 2000 }, randomKey));
  assert.ok([...keys].every((k) => KEY_RE.test(k)));
  assert.equal(keys.size, 2000);
});

test("random keys cover the whole alphabet", () => {
  const seen = new Set(Array.from({ length: 500 }, randomKey).join(""));
  assert.deepEqual([...seen].sort().join(""), "23456789abcdefghjkmnpqrstuvwxyz");
});

test("the back-fill adds exactly one line per Clause", async () => {
  const repo = keylessRepo();
  const changes = plan(repo.path, null, "HEAD", { today: "2026-12-21" });
  const clausePaths = Object.keys(changes).filter((p) => p.startsWith("topics/"));
  assert.equal(clausePaths.length, 5);
  for (const path of clausePaths) {
    const before = repo.read(path).split("\n");
    const after = changes[path].split("\n");
    assert.equal(after.length, before.length + 1);
    assert.deepEqual([after[0], ...after.slice(2)], before);
    assert.match(after[1], /^<!-- clause-key: [2-9a-hjkmnp-z]{8} -->$/);
  }
  const rows = changes["register/clause-keys.md"].trim().split("\n").slice(4);
  assert.deepEqual(rows.map((r) => r.split("|")[2].trim()),
                   ["T01-C01", "T01-C02", "T01-C03", "T02-C01", "T02-C02"]);
  apply(repo, changes);
  assert.deepEqual((await runValidate(repo)).failures, []);
});

test("a misspelled key line is left for validation", async () => {
  const repo = keyedRepo();
  const path = `${T02}/T02-C01-electronic-voting.md`;
  repo.write(path, repo.read(path).replace("<!-- clause-key:", "<!--clause-key:"));
  repo.commit();
  assert.deepEqual(plan(repo.path, "main", "HEAD"), {});
  assert.ok((await checks(repo)).has("Format"));
});

test("a copied Clause file keeps failing until its key line is removed", async () => {
  const repo = keyedRepo();
  const source = `${T02}/T02-C02-voter-roll.md`;
  const copy = `${T02}/T02-C03-voter-roll-copy.md`;
  repo.write(copy, repo.read(source).replaceAll("T02-C02", "T02-C03"));
  repo.write(`${T02}/index.md`, repo.read(`${T02}/index.md`).replace(
    "(T02-C02-voter-roll.md)\n",
    `(T02-C02-voter-roll.md)\n- [T02-C03 ${DASH} Voter roll copy](T02-C03-voter-roll-copy.md)\n`));
  repo.commit("Copy a clause");
  assert.ok((await checks(repo)).has("Unique within a set"));
  repo.write(copy, repo.read(copy).split("\n").filter((l) => !l.includes("clause-key")).join("\n"));
  repo.commit("Remove copied key line");
  apply(repo, plan(repo.path, "main", "HEAD"));
  assert.deepEqual((await runValidate(repo)).failures, []);
});
