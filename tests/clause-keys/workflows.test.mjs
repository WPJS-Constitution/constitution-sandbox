// Workflow safety (spec: Keeping write credentials away from untrusted code).
//
// Node has no YAML parser built in, so these checks read the workflow files as
// text: each step is the block that starts at a "      - " line (steps are
// indented six spaces in both files). actionlint, in the tests job, checks the
// YAML itself.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (name) => readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), "utf8")
  .replace(/\r\n/g, "\n");
const ASSIGN = read("clause-keys-assign.yml");
const VALIDATE = read("clause-keys-validate.yml");

// Values a pull request author controls; they must never be inlined into a shell script.
const UNTRUSTED = /\$\{\{\s*github\.(event\.pull_request\.(head\.ref|title|body|head\.label)|head_ref|event\.comment)/;

function steps(text) {
  const result = [];
  for (const line of text.split("\n")) {
    if (/^ {6}- /.test(line)) result.push([]);
    else if (result.length && /^ {0,4}\S/.test(line)) result.push(null); // left the steps list
    if (result.length && result.at(-1)) result.at(-1).push(line);
  }
  return result.filter(Boolean).map((lines) => lines.join("\n"));
}

/** The step's shell script: everything from its run: key on. */
const runScript = (step) => {
  const at = step.search(/^ {8}run: /m);
  return at === -1 ? "" : step.slice(at);
};

function triggers(text) {
  const block = /^on:\n((?: {2}.*\n|\n)*)/m.exec(text)[1];
  return [...block.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]).sort();
}

test("assignment runs trusted code only", () => {
  assert.deepEqual(triggers(ASSIGN), ["pull_request_target", "workflow_dispatch"]);
  const checkouts = steps(ASSIGN).filter((s) => s.includes("uses: actions/checkout@"));
  const trusted = checkouts.filter((s) => /path: trusted$/m.test(s));
  assert.equal(trusted.length, 1);
  assert.match(trusted[0], /ref: .*base\.sha/);
  for (const step of steps(ASSIGN)) {
    const run = runScript(step);
    if (/\bnode\b/.test(run)) assert.match(run, /\$GITHUB_WORKSPACE\/trusted\/scripts\//, step);
    assert.doesNotMatch(run, /data\/scripts|npm |npx /, step);
  }
});

test("every checkout drops credentials", () => {
  for (const text of [ASSIGN, VALIDATE]) {
    for (const step of steps(text).filter((s) => s.includes("uses: actions/checkout@"))) {
      assert.match(step, /^ +persist-credentials: false$/m, step);
    }
  }
});

test("untrusted values are never inlined in shell", () => {
  for (const text of [ASSIGN, VALIDATE]) {
    for (const step of steps(text)) assert.doesNotMatch(runScript(step), UNTRUSTED, step);
  }
});

test("the App token is only in the assignment workflow", () => {
  const secret = /\$\{\{\s*secrets\./;
  assert.match(ASSIGN, secret);
  assert.doesNotMatch(VALIDATE, secret);
  assert.ok(!VALIDATE.includes("create-github-app-token"));
});

test("default permissions are read-only", () => {
  for (const text of [ASSIGN, VALIDATE]) {
    assert.deepEqual([...text.matchAll(/^[ \t]*permissions:.*$/gm)].map((m) => m[0]), ["permissions:"]);
    assert.match(text, /^permissions:\n {2}contents: read\n\n/m);
  }
});

test("actions are pinned to full commit SHAs", () => {
  for (const text of [ASSIGN, VALIDATE]) {
    for (const [, uses] of text.matchAll(/uses: (\S+)/g)) {
      if (!uses.startsWith("docker://")) assert.match(uses, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    }
  }
});

test("validation judges content with main's validator", () => {
  assert.deepEqual(triggers(VALIDATE), ["pull_request", "push"]);
  const validateJob = VALIDATE.slice(VALIDATE.indexOf("\n  validate:"), VALIDATE.indexOf("\n  tests:"));
  const trusted = steps(validateJob).filter((s) => /path: trusted$/m.test(s));
  assert.equal(trusted.length, 1);
  assert.match(trusted[0], /ref: .*base\.sha/);
  const run = runScript(steps(validateJob).find((s) => s.includes("name: Validate")));
  assert.ok(run.includes('scripts="$GITHUB_WORKSPACE/trusted/scripts"'));
});

test("the step splitter sees every step", () => {
  // Guards the text-based checks above against a change in indentation.
  for (const text of [ASSIGN, VALIDATE]) {
    assert.equal(steps(text).length, [...text.matchAll(/^ {6}- (name|uses):/gm)].length);
    assert.ok(steps(text).length >= 4);
  }
});
