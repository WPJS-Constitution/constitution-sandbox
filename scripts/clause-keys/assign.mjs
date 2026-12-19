// Key assignment (spec: Key assignment and authentication).

import { randomInt } from "node:crypto";

import * as reg from "./register.mjs";
import {
  ALPHABET, KEY_LENGTH, KEY_LINE_RE, REGISTER_PATH, GitTree, allSnapshotFolders, labelOrder,
  readClauses, snapshotSets,
} from "./core.mjs";

/** A key from a cryptographically secure random source. */
export function randomKey() {
  let key = "";
  for (let i = 0; i < KEY_LENGTH; i++) key += ALPHABET[randomInt(ALPHABET.length)];
  return key;
}

/**
 * Files to change on the head so that every checked Clause has a key.
 *
 * Returns {path: new full text}; empty when nothing needs a key. Only Clause
 * files with no key line at all are given one: a misspelled or doubled key
 * line is left for validation to report.
 */
export function plan(repo, baseRef, headRef, { keySource = randomKey, today = null } = {}) {
  const head = new GitTree(repo, headRef);
  const base = baseRef ? new GitTree(repo, baseRef) : null;
  const registerText = head.read(REGISTER_PATH);
  if (registerText === null) {
    throw new Error(`${REGISTER_PATH} does not exist on the branch; it is created by the ` +
                    "architecture pull request before any key is assigned");
  }

  const taken = new Set(reg.parse(registerText).keys);
  if (base) for (const k of reg.parse(base.read(REGISTER_PATH)).keys) taken.add(k);
  for (const clause of readClauses(head, [...allSnapshotFolders(head)].sort())) {
    for (const [, line] of clause.keyLines) {
      const match = KEY_LINE_RE.exec(line);
      if (match) taken.add(match[1]);
    }
  }

  const targets = new Map();
  for (const folders of Object.values(snapshotSets(base, head))) {
    for (const clause of readClauses(head, folders)) {
      if (clause.keyLines.length === 0) targets.set(clause.path, clause);
    }
  }
  if (targets.size === 0) return {};

  const date = today ?? new Date().toISOString().slice(0, 10);
  const changes = {};
  const rows = [];
  const order = [...targets.keys()].sort((a, b) =>
    labelOrder(targets.get(a).label) - labelOrder(targets.get(b).label) || (a < b ? -1 : a > b ? 1 : 0));
  for (const path of order) {
    let key = keySource();
    while (taken.has(key)) key = keySource();
    taken.add(key);
    const lines = (head.read(path) ?? "").split("\n");
    lines.splice(1, 0, `<!-- clause-key: ${key} -->`);
    changes[path] = lines.join("\n");
    rows.push(reg.formatRow(key, targets.get(path).label, date));
  }
  changes[REGISTER_PATH] = reg.appendRows(registerText, rows);
  return changes;
}
