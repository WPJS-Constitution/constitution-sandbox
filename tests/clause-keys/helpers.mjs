// Test helpers: small throwaway Git repositories shaped like the Constitution.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { ALPHABET } from "../../scripts/clause-keys/core.mjs";
import { validate } from "../../scripts/clause-keys/validate.mjs";

export const BOT = "wpjs-clause-keys-bot[bot]";
export const DASH = "\u2014";

const made = [];
process.on("exit", () => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A deterministic, valid clause key for test number n. */
export function key(n) {
  const digits = [];
  for (let i = 0; i < 8; i++) {
    digits.push(ALPHABET[n % ALPHABET.length]);
    n = Math.floor(n / ALPHABET.length);
  }
  return digits.reverse().join("");
}

const title = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

export class Repo {
  constructor() {
    this.path = mkdtempSync(join(tmpdir(), "clause-keys-"));
    made.push(this.path);
    this.git("init", "-q", "-b", "main");
    this.git("config", "user.name", "Test Author");
    this.git("config", "user.email", "author@example.com");
    this.git("config", "core.autocrlf", "false");
    this.git("config", "commit.gpgsign", "false");
  }

  git(...args) {
    return execFileSync("git", ["-C", this.path, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  }

  /** Run git without throwing; returns the exit status. */
  tryGit(...args) {
    return spawnSync("git", ["-C", this.path, ...args], { encoding: "utf8" }).status;
  }

  write(rel, text) {
    const target = join(this.path, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text, "utf8");
  }

  read(rel) {
    return readFileSync(join(this.path, rel), "utf8");
  }

  delete(rel) {
    this.git("rm", "-q", rel);
  }

  move(oldPath, newPath) {
    mkdirSync(dirname(join(this.path, newPath)), { recursive: true });
    this.git("mv", oldPath, newPath);
  }

  commit(message = "change", author = null) {
    this.git("add", "-A");
    const args = ["commit", "-q", "--allow-empty", "-m", message];
    if (author) args.push("--author", `${author} <bot@example.com>`);
    this.git(...args);
    return this.git("rev-parse", "HEAD");
  }

  branch(name, start = "main") {
    this.git("checkout", "-q", "-b", name, start);
  }

  checkout(name) {
    this.git("checkout", "-q", name);
  }

  // ------------------------------------------------ Constitution content

  /** clauses: [number, title, key or null] */
  topic(tid, slug, clauses, { snapshot = "BASE", indexOrder = null } = {}) {
    const folder = `topics/${tid}-${slug}/${snapshot}`;
    const entries = new Map();
    for (const [number, name, clauseKey] of clauses) {
      const label = `${tid}-C${String(number).padStart(2, "0")}`;
      const file = `${label}-${name.toLowerCase().replaceAll(" ", "-")}.md`;
      const body = [`# ${label} ${DASH} ${name}`];
      if (clauseKey) body.push(`<!-- clause-key: ${clauseKey} -->`);
      body.push("", `**Topic version:** ${snapshot}  `, "**Status:** Proposed", "", `Text of ${label}.`, "");
      this.write(`${folder}/${file}`, body.join("\n"));
      entries.set(number, `- [${label} ${DASH} ${name}](${file})`);
    }
    const order = indexOrder ?? [...entries.keys()].sort((a, b) => a - b);
    this.write(`${folder}/index.md`, [
      `# ${tid} ${DASH} ${title(slug)}`, "", `**Topic version:** ${snapshot}`, "",
      "## Clauses in this Topic version", "", ...order.map((n) => entries.get(n)),
      "", "## Change record", "", "Notes.", "",
    ].join("\n"));
  }

  /** topics: [tid, slug, working snapshot] */
  mri(topics) {
    this.write("register/master-record-index.md", [
      "# Master Record Index (MRI)", "",
      "| Topic ID | Topic | Working snapshot | Latest numbered version |", "|---|---|---|---|",
      ...topics.map(([tid, slug, snap]) =>
        `| ${tid} | [${title(slug)}](../topics/${tid}-${slug}/${snap}/index.md) | ${snap} | None |`),
      "",
    ].join("\n"));
  }

  /** rows: [key, label, date] */
  register(rows) {
    this.write("register/clause-keys.md", [
      "# Clause Key Register", "", "| Clause Key | Assigned Label | Date Assigned |", "|---|---|---|",
      ...rows.map(([k, l, d]) => `| ${k} | ${l} | ${d} |`), "",
    ].join("\n"));
  }
}

/** Stands in for the GitHub API: an App commit is one authored by BOT. */
export function fakeChecker(repo) {
  return (sha) => {
    const author = repo.git("log", "-1", "--format=%an", sha);
    return author === BOT ? null : `was authored by ${author}, not ${BOT}`;
  };
}

export function runValidate(repo, base = "main", head = "HEAD") {
  return validate(repo.path, base, head, fakeChecker(repo));
}

export async function checks(repo, base, head) {
  return (await runValidate(repo, base, head)).checks();
}

/** A keyed repository on main: T01 with three Clauses, T02 with two; on branch pr. */
export function keyedRepo() {
  const r = new Repo();
  r.mri([["T01", "purpose", "BASE"], ["T02", "voting", "BASE"]]);
  r.topic("T01", "purpose", [[1, "Purpose", key(1)], [2, "Role", key(2)], [3, "Policies", key(3)]]);
  r.topic("T02", "voting", [[1, "Electronic voting", key(4)], [2, "Voter roll", key(5)]]);
  r.register([[1, "T01-C01"], [2, "T01-C02"], [3, "T01-C03"], [4, "T02-C01"], [5, "T02-C02"]]
    .map(([i, label]) => [key(i), label, "2026-12-20"]));
  r.commit("Keyed Constitution", BOT);
  r.branch("pr");
  return r;
}

/** A repository before the back-fill: an empty register and no keys; on branch pr. */
export function keylessRepo() {
  const r = new Repo();
  r.mri([["T01", "purpose", "BASE"], ["T02", "voting", "BASE"]]);
  r.topic("T01", "purpose", [[1, "Purpose", null], [2, "Role", null], [3, "Policies", null]]);
  r.topic("T02", "voting", [[1, "Electronic voting", null], [2, "Voter roll", null]]);
  r.register([]);
  r.commit("Architecture");
  r.branch("pr");
  return r;
}
