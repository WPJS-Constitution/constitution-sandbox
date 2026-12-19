#!/usr/bin/env node
// Command line: node scripts/clause-keys/cli.mjs <command> [options]
//
//   validate          run every validation check
//   plan              work out which Clauses need keys (writes a JSON plan)
//   write             apply a plan to the working tree (local use)
//   commit            commit a plan to a branch through the GitHub API
//   backfill          open the one-off back-fill pull request
//   comment           comment on a pull request
//   resolve-register  resolve a register merge conflict, keeping every row

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import * as assign from "./assign.mjs";
import * as github from "./github.mjs";
import * as register from "./register.mjs";
import * as validation from "./validate.mjs";
import { REGISTER_PATH, git } from "./core.mjs";

const OPTIONS = {
  validate: {
    repo: { type: "string", default: "." },
    base: { type: "string" },
    head: { type: "string", default: "HEAD" },
    summary: { type: "string" },
    "verify-commits": { type: "boolean", default: false },
    repository: { type: "string", default: process.env.GITHUB_REPOSITORY },
    "bot-login": { type: "string", default: process.env.CLAUSE_KEYS_BOT_LOGIN },
  },
  plan: {
    repo: { type: "string", default: "." },
    base: { type: "string" },
    head: { type: "string", default: "HEAD" },
    out: { type: "string" },
  },
  write: { repo: { type: "string", default: "." }, plan: { type: "string" } },
  commit: {
    plan: { type: "string" }, repository: { type: "string" }, branch: { type: "string" },
    parent: { type: "string" }, message: { type: "string", default: "Assign clause keys" },
  },
  backfill: {
    plan: { type: "string" }, repository: { type: "string" }, "base-sha": { type: "string" },
    branch: { type: "string", default: "assign-clause-keys" },
  },
  comment: { repository: { type: "string" }, number: { type: "string" }, "body-file": { type: "string" } },
  "resolve-register": {
    repo: { type: "string", default: "." },
    // Which side of the conflicted merge is main: theirs when merging main in.
    "main-side": { type: "string", default: "theirs" },
  },
};

const REQUIRED = {
  plan: ["out"], write: ["plan"], commit: ["plan", "repository", "branch", "parent"],
  backfill: ["plan", "repository", "base-sha"], comment: ["repository", "number", "body-file"],
};

class UsageError extends Error {}

function token() {
  const value = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!value) throw new UsageError("GH_TOKEN or GITHUB_TOKEN must be set");
  return value;
}

const loadPlan = (path) => JSON.parse(readFileSync(path, "utf8"));

const COMMANDS = {
  async validate(a) {
    let checker = null;
    if (a["verify-commits"]) {
      if (!a.repository || !a["bot-login"]) {
        throw new UsageError("--verify-commits needs --repository and --bot-login");
      }
      checker = github.commitChecker(token(), a.repository, a["bot-login"]);
    }
    const result = await validation.validate(a.repo, a.base ?? null, a.head, checker);
    const text = validation.render(result);
    console.log(text);
    if (a.summary) appendFileSync(a.summary, text, "utf8");
    return result.ok ? 0 : 1;
  },

  async plan(a) {
    const changes = assign.plan(a.repo, a.base ?? null, a.head);
    writeFileSync(a.out, JSON.stringify(changes, null, 1), "utf8");
    const count = Math.max(Object.keys(changes).length - 1, 0);
    console.log(`${count} Clause(s) need a key`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `count=${count}\n`, "utf8");
    return 0;
  },

  async write(a) {
    for (const [path, text] of Object.entries(loadPlan(a.plan))) {
      writeFileSync(join(a.repo, path), text, "utf8");
    }
    return 0;
  },

  async commit(a) {
    const changes = loadPlan(a.plan);
    if (!Object.keys(changes).length) {
      console.log("Nothing to commit");
      return 0;
    }
    const sha = await github.commitFiles(token(), a.repository, a.branch, a.parent, changes, a.message);
    console.log(`Committed ${sha} to ${a.branch}`);
    return 0;
  },

  async backfill(a) {
    const changes = loadPlan(a.plan);
    if (!Object.keys(changes).length) {
      console.log("Every Clause already has a key; nothing to back-fill");
      return 0;
    }
    const count = Object.keys(changes).length - 1;
    await github.createBranch(token(), a.repository, a.branch, a["base-sha"]);
    await github.commitFiles(token(), a.repository, a.branch, a["base-sha"], changes,
                             "Assign clause keys to existing Clauses");
    const url = await github.openPullRequest(
      token(), a.repository, a.branch, "main", "Assign clause keys to existing Clauses",
      "One-off back-fill (Clause key specification, PR 2).\n\n" +
      `- ${count} Clause files gain exactly one line: their clause key, directly under the heading.\n` +
      `- \`${REGISTER_PATH}\` gains ${count} rows.\n` +
      "- No wording, Label or meaning changes.\n\n" +
      "Review: every Clause file in Files changed should show +1 \u22120.");
    console.log(`Opened ${url}`);
    return 0;
  },

  async comment(a) {
    await github.comment(token(), a.repository, Number(a.number), readFileSync(a["body-file"], "utf8"));
    return 0;
  },

  async "resolve-register"(a) {
    if (!["theirs", "ours"].includes(a["main-side"])) throw new UsageError("--main-side must be theirs or ours");
    const [mainStage, branchStage] = a["main-side"] === "theirs" ? [":3:", ":2:"] : [":2:", ":3:"];
    const merged = register.resolveUnion(git(a.repo, "show", mainStage + REGISTER_PATH),
                                         git(a.repo, "show", branchStage + REGISTER_PATH));
    writeFileSync(join(a.repo, REGISTER_PATH), merged, "utf8");
    git(a.repo, "add", REGISTER_PATH);
    console.log(`Resolved ${REGISTER_PATH}: kept every row from both sides`);
    return 0;
  },
};

/** Run one command; returns the exit code. */
export async function main(argv) {
  const [command, ...rest] = argv;
  if (!COMMANDS[command]) {
    console.error(`usage: cli.mjs <${Object.keys(COMMANDS).join("|")}> [options]`);
    return 2;
  }
  try {
    const { values } = parseArgs({ args: rest, options: OPTIONS[command], strict: true });
    const missing = (REQUIRED[command] ?? []).filter((name) => values[name] === undefined);
    if (missing.length) throw new UsageError(`missing --${missing.join(", --")}`);
    return await COMMANDS[command](values);
  } catch (error) {
    if (error instanceof UsageError || error.code?.startsWith?.("ERR_PARSE_ARGS")) {
      console.error(`${command}: ${error.message}`);
      return 2;
    }
    throw error;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
