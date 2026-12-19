// Validation checks (spec: Validation).

import assert from "node:assert/strict";
import { test } from "node:test";

import { BOT, DASH, Repo, checks, key, keyedRepo, runValidate } from "./helpers.mjs";

const T01 = "topics/T01-purpose/BASE";
const T02 = "topics/T02-voting/BASE";

async function assertPasses(repo) {
  const result = await runValidate(repo);
  assert.deepEqual(result.failures, []);
  return result;
}

async function assertFails(repo, check) {
  const found = await checks(repo);
  assert.ok(found.has(check), `expected "${check}", got ${JSON.stringify([...found])}`);
}

test("an unchanged repository passes", async () => {
  await assertPasses(keyedRepo());
});

// ---------------------------------------------------------------- identity

/** Remove T01-C02 and renumber T01-C03 to T01-C02 everywhere. */
function renumberT01C03ToC02(repo, keepKey = true) {
  repo.delete(`${T01}/T01-C02-role.md`);
  repo.move(`${T01}/T01-C03-policies.md`, `${T01}/T01-C02-policies.md`);
  let text = repo.read(`${T01}/T01-C02-policies.md`).replaceAll("T01-C03", "T01-C02");
  if (!keepKey) text = text.replace(`<!-- clause-key: ${key(3)} -->\n`, "");
  repo.write(`${T01}/T01-C02-policies.md`, text);
  repo.write(`${T01}/index.md`, repo.read(`${T01}/index.md`)
    .replace(`- [T01-C02 ${DASH} Role](T01-C02-role.md)\n`, "")
    .replace(`[T01-C03 ${DASH} Policies](T01-C03-policies.md)`, `[T01-C02 ${DASH} Policies](T01-C02-policies.md)`));
}

test("renumbering keeps keys", async () => {
  const repo = keyedRepo();
  renumberT01C03ToC02(repo);
  repo.commit("Renumber T01");
  const result = await assertPasses(repo);
  assert.deepEqual(result.report.relabelled, [[key(3), "T01-C03", "T01-C02"]]);
  assert.deepEqual(result.report.new, []);
});

test("removing a Clause needs no register change", async () => {
  const repo = keyedRepo();
  renumberT01C03ToC02(repo);
  repo.commit("Remove T01-C02");
  const result = await assertPasses(repo);
  assert.deepEqual(result.report.inactive, [[key(2), "T01-C02", ""]]);
});

test("a lost key line is shown in the report", async () => {
  const repo = keyedRepo();
  renumberT01C03ToC02(repo, false);
  repo.commit("Renumber, losing the key line");
  const result = await runValidate(repo);
  assert.ok(result.checks().has("Present"));
  assert.deepEqual(result.report.inactive.find((r) => r[0] === key(3)), [key(3), "T01-C03", ""]);
});

test("a Clause moved to another Topic keeps its key", async () => {
  const repo = keyedRepo();
  repo.move(`${T01}/T01-C03-policies.md`, `${T02}/T02-C03-policies.md`);
  repo.write(`${T02}/T02-C03-policies.md`, repo.read(`${T02}/T02-C03-policies.md`).replaceAll("T01-C03", "T02-C03"));
  repo.write(`${T01}/index.md`, repo.read(`${T01}/index.md`).replace(`- [T01-C03 ${DASH} Policies](T01-C03-policies.md)\n`, ""));
  repo.write(`${T02}/index.md`, repo.read(`${T02}/index.md`).replace(
    "(T02-C02-voter-roll.md)\n", `(T02-C02-voter-roll.md)\n- [T02-C03 ${DASH} Policies](T02-C03-policies.md)\n`));
  repo.commit("Move clause");
  const result = await assertPasses(repo);
  assert.deepEqual(result.report.relabelled, [[key(3), "T01-C03", "T02-C03"]]);
});

// ---------------------------------------------------------------- keys

function setKey(repo, path, newKey) {
  const lines = repo.read(path).split("\n");
  lines[1] = `<!-- clause-key: ${newKey} -->`;
  repo.write(path, lines.join("\n"));
}

test("duplicate keys are rejected", async () => {
  const repo = keyedRepo();
  setKey(repo, `${T02}/T02-C02-voter-roll.md`, key(4));
  repo.commit();
  await assertFails(repo, "Unique within a set");
});

test("historical occurrences of a key are permitted", async () => {
  // Create V1 from BASE and switch the MRI to MASTER: the same keys then
  // appear in BASE, V1 and MASTER.
  const repo = keyedRepo();
  for (const snapshot of ["V1", "MASTER"]) {
    repo.topic("T01", "purpose", [[1, "Purpose", key(1)], [2, "Role", key(2)], [3, "Policies", key(3)]], { snapshot });
    repo.topic("T02", "voting", [[1, "Electronic voting", key(4)], [2, "Voter roll", key(5)]], { snapshot });
  }
  repo.mri([["T01", "purpose", "MASTER"], ["T02", "voting", "MASTER"]]);
  repo.write("versions/constitution-v1.md", "# Constitution Version 1\n");
  repo.commit("Establish V1");
  await assertPasses(repo);
});

test("reusing an inactive key is rejected", async () => {
  const repo = keyedRepo();
  renumberT01C03ToC02(repo);
  repo.commit("Remove T01-C02");
  repo.checkout("main");
  repo.git("merge", "-q", "--ff-only", "pr");
  repo.branch("pr2");
  repo.topic("T02", "voting", [[1, "Electronic voting", key(4)], [2, "Voter roll", key(5)], [3, "Proxies", key(2)]]);
  repo.commit("New clause given an old key");
  await assertFails(repo, "Not reused");
});

test("a missing key is rejected", async () => {
  const repo = keyedRepo();
  const path = `${T01}/T01-C01-purpose.md`;
  repo.write(path, repo.read(path).replace(`<!-- clause-key: ${key(1)} -->\n`, ""));
  repo.commit();
  await assertFails(repo, "Present");
});

test("two key lines are rejected", async () => {
  const repo = keyedRepo();
  const path = `${T01}/T01-C01-purpose.md`;
  repo.write(path, repo.read(path) + `<!-- clause-key: ${key(9)} -->\n`);
  repo.commit();
  await assertFails(repo, "Present");
});

test("a misspelled key line is rejected", async () => {
  const repo = keyedRepo();
  const path = `${T01}/T01-C01-purpose.md`;
  repo.write(path, repo.read(path).replace("<!-- clause-key:", "<!--clause-key:"));
  repo.commit();
  await assertFails(repo, "Format");
});

test("a malformed key is rejected", async () => {
  const repo = keyedRepo();
  setKey(repo, `${T01}/T01-C01-purpose.md`, "ABC10ilo");
  repo.commit();
  await assertFails(repo, "Format");
});

test("a key not directly under the heading is rejected", async () => {
  const repo = keyedRepo();
  const path = `${T01}/T01-C01-purpose.md`;
  const text = repo.read(path).replace(`<!-- clause-key: ${key(1)} -->\n`, "");
  repo.write(path, text + `<!-- clause-key: ${key(1)} -->\n`);
  repo.commit();
  await assertFails(repo, "Format");
});

test("an unregistered key is rejected", async () => {
  const repo = keyedRepo();
  setKey(repo, `${T01}/T01-C01-purpose.md`, key(99));
  repo.commit();
  await assertFails(repo, "Registered");
});

// ---------------------------------------------------------------- register

function addClauseWithRow(repo, author) {
  repo.topic("T02", "voting", [[1, "Electronic voting", key(4)], [2, "Voter roll", key(5)], [3, "Proxies", key(6)]]);
  repo.write("register/clause-keys.md", repo.read("register/clause-keys.md") + `| ${key(6)} | T02-C03 | 2026-12-21 |\n`);
  repo.commit("Add clause", author);
}

test("rows added by the App are accepted", async () => {
  const repo = keyedRepo();
  addClauseWithRow(repo, BOT);
  await assertPasses(repo);
});

test("rows added by anyone else are rejected", async () => {
  const repo = keyedRepo();
  addClauseWithRow(repo, "Someone");
  await assertFails(repo, "Issued by automation");
});

test("creating the empty register needs no App", async () => {
  // The architecture pull request creates the register by hand; it issues no keys.
  const r = new Repo();
  r.mri([["T01", "purpose", "BASE"]]);
  r.topic("T01", "purpose", [[1, "Purpose", null]]);
  r.commit("Before the architecture");
  r.branch("pr");
  r.register([]);
  r.commit("Add clause key architecture", "Someone");
  assert.ok(!(await checks(r)).has("Issued by automation"));
});

async function editRegister(transform) {
  const repo = keyedRepo();
  repo.write("register/clause-keys.md", transform(repo.read("register/clause-keys.md")));
  repo.commit("change", BOT);
  return checks(repo);
}

test("editing an existing row is rejected", async () => {
  const found = await editRegister((t) => t.replace("T01-C02 | 2026-12-20", "T01-C09 | 2026-12-20"));
  assert.ok(found.has("Append-only"));
});

test("deleting an existing row is rejected", async () => {
  const found = await editRegister((t) => t.replace(`| ${key(2)} | T01-C02 | 2026-12-20 |\n`, ""));
  assert.ok(found.has("Append-only"));
});

test("reordering rows is rejected", async () => {
  const found = await editRegister((t) => {
    const lines = t.split("\n");
    [lines[4], lines[5]] = [lines[5], lines[4]];
    return lines.join("\n");
  });
  assert.ok(found.has("Append-only"));
});

test("inserting a row above existing rows is rejected", async () => {
  const found = await editRegister((t) =>
    t.replace("|---|---|---|\n", `|---|---|---|\n| ${key(7)} | T02-C03 | 2026-12-21 |\n`));
  assert.ok(found.has("Append-only"));
});

test("a duplicate register key is rejected", async () => {
  const found = await editRegister((t) => t + `| ${key(1)} | T02-C03 | 2026-12-21 |\n`);
  assert.ok(found.has("Well-formed"));
});

test("a malformed register row is rejected", async () => {
  const found = await editRegister((t) => t + "| short | T02-C3 | 21 Dec |\n");
  assert.ok(found.has("Well-formed"));
});

// ---------------------------------------------------------------- numbering

test("numbering must start at C01", async () => {
  const repo = keyedRepo();
  repo.git("rm", "-q", "-r", T02);
  repo.topic("T02", "voting", [[2, "Electronic voting", key(4)], [3, "Voter roll", key(5)]]);
  repo.commit();
  await assertFails(repo, "Sequential numbering");
});

test("a numbering gap is rejected", async () => {
  const repo = keyedRepo();
  renumberT01C03ToC02(repo);
  repo.move(`${T01}/T01-C02-policies.md`, `${T01}/T01-C04-policies.md`);
  repo.write(`${T01}/T01-C04-policies.md`, repo.read(`${T01}/T01-C04-policies.md`).replaceAll("T01-C02", "T01-C04"));
  repo.write(`${T01}/index.md`, repo.read(`${T01}/index.md`).replaceAll("T01-C02", "T01-C04"));
  repo.commit();
  await assertFails(repo, "Sequential numbering");
});

test("a repeated Label is rejected", async () => {
  const repo = keyedRepo();
  repo.write(`${T02}/T02-C02-proxies.md`, `# T02-C02 ${DASH} Proxies\n<!-- clause-key: ${key(6)} -->\n\nText.\n`);
  repo.write(`${T02}/index.md`, repo.read(`${T02}/index.md`).replace(
    "(T02-C02-voter-roll.md)\n", `(T02-C02-voter-roll.md)\n- [T02-C02 ${DASH} Proxies](T02-C02-proxies.md)\n`));
  repo.write("register/clause-keys.md", repo.read("register/clause-keys.md") + `| ${key(6)} | T02-C02 | 2026-12-21 |\n`);
  repo.commit("change", BOT);
  await assertFails(repo, "Sequential numbering");
});

test("an index out of order is rejected", async () => {
  const repo = keyedRepo();
  repo.topic("T01", "purpose", [[1, "Purpose", key(1)], [2, "Role", key(2)], [3, "Policies", key(3)]],
             { indexOrder: [1, 3, 2] });
  repo.commit();
  await assertFails(repo, "Sequential numbering");
});

test("a Clause missing from the index is rejected", async () => {
  const repo = keyedRepo();
  repo.write(`${T01}/index.md`, repo.read(`${T01}/index.md`).replace(`- [T01-C02 ${DASH} Role](T01-C02-role.md)\n`, ""));
  repo.commit();
  await assertFails(repo, "Index complete");
});

test("a Clause listed twice is rejected", async () => {
  const repo = keyedRepo();
  repo.write(`${T01}/index.md`, repo.read(`${T01}/index.md`).replace(
    "(T01-C02-role.md)\n", `(T01-C02-role.md)\n- [T01-C02 ${DASH} Role](T01-C02-role.md)\n`));
  repo.commit();
  await assertFails(repo, "Index complete");
});

test("a broken index link is rejected", async () => {
  const repo = keyedRepo();
  repo.write(`${T01}/index.md`, repo.read(`${T01}/index.md`).replace("(T01-C02-role.md)", "(T01-C02-rol.md)"));
  repo.commit();
  await assertFails(repo, "Index complete");
});

test("a heading disagreeing with the file name is rejected", async () => {
  const repo = keyedRepo();
  const path = `${T01}/T01-C02-role.md`;
  repo.write(path, repo.read(path).replace("# T01-C02", "# T01-C07"));
  repo.commit();
  await assertFails(repo, "Label consistency");
});

test("an index entry disagreeing with its file is rejected", async () => {
  const repo = keyedRepo();
  repo.write(`${T01}/index.md`, repo.read(`${T01}/index.md`).replace(`[T01-C02 ${DASH} Role]`, `[T01-C05 ${DASH} Role]`));
  repo.commit();
  await assertFails(repo, "Label consistency");
});

test("a Label in the wrong Topic folder is rejected", async () => {
  const repo = keyedRepo();
  repo.move(`${T01}/T01-C03-policies.md`, `${T01}/T02-C03-policies.md`);
  repo.write(`${T01}/T02-C03-policies.md`, repo.read(`${T01}/T02-C03-policies.md`).replaceAll("T01-C03", "T02-C03"));
  repo.write(`${T01}/index.md`, repo.read(`${T01}/index.md`).replace(
    `[T01-C03 ${DASH} Policies](T01-C03-policies.md)`, `[T02-C03 ${DASH} Policies](T02-C03-policies.md)`));
  repo.commit();
  await assertFails(repo, "Label consistency");
});

test("a misnamed file is rejected", async () => {
  const repo = keyedRepo();
  repo.write(`${T01}/T01-04-notice.md`, `# T01-C04 ${DASH} Notice\n\nText.\n`);
  repo.commit();
  await assertFails(repo, "Recognised files");
});

// ---------------------------------------------------------------- structure

function establishV1() {
  const repo = keyedRepo();
  const topics = [
    ["T01", "purpose", [[1, "Purpose", key(1)], [2, "Role", key(2)], [3, "Policies", key(3)]]],
    ["T02", "voting", [[1, "Electronic voting", key(4)], [2, "Voter roll", key(5)]]],
  ];
  for (const [tid, slug, clauses] of topics) {
    repo.topic(tid, slug, clauses, { snapshot: "V1" });
    repo.topic(tid, slug, clauses, { snapshot: "MASTER" });
  }
  repo.mri([["T01", "purpose", "MASTER"], ["T02", "voting", "MASTER"]]);
  repo.commit("Establish V1");
  repo.checkout("main");
  repo.git("merge", "-q", "--ff-only", "pr");
  repo.branch("after-v1");
  return repo;
}

function changeText(repo, path) {
  repo.write(path, repo.read(path).replace("Text of", "Changed text of"));
  repo.commit();
}

test("changing a numbered snapshot is rejected", async () => {
  const repo = establishV1();
  changeText(repo, "topics/T01-purpose/V1/T01-C01-purpose.md");
  await assertFails(repo, "Frozen snapshots");
});

test("changing BASE after V1 is rejected", async () => {
  const repo = establishV1();
  changeText(repo, `${T01}/T01-C01-purpose.md`);
  await assertFails(repo, "Frozen snapshots");
});

test("changing MASTER after V1 is accepted", async () => {
  const repo = establishV1();
  changeText(repo, "topics/T01-purpose/MASTER/T01-C01-purpose.md");
  await assertPasses(repo);
});

test("a new snapshot set is checked as a set", async () => {
  const repo = keyedRepo();
  repo.topic("T01", "purpose", [[1, "Purpose", key(1)], [2, "Role", key(1)]], { snapshot: "V1" });
  repo.topic("T02", "voting", [[1, "Electronic voting", key(4)]], { snapshot: "V1" });
  repo.commit("Incomplete V1 with a duplicate");
  await assertFails(repo, "Unique within a set");
});

test("content and architecture in one pull request are rejected", async () => {
  const repo = keyedRepo();
  const path = `${T01}/T01-C01-purpose.md`;
  repo.write(path, repo.read(path).replace("Text of", "Changed text of"));
  repo.write(".github/workflows/extra.yml", "name: extra\n");
  repo.commit();
  await assertFails(repo, "Content and architecture apart");
});

test("content with rationale and versions is accepted", async () => {
  const repo = keyedRepo();
  const path = `${T01}/T01-C01-purpose.md`;
  repo.write(path, repo.read(path).replace("Text of", "Changed text of"));
  repo.write("rationale/T01-purpose.md", "# Rationale\n");
  repo.write("versions/current-status.md", "# Status\n");
  repo.commit();
  await assertPasses(repo);
});
