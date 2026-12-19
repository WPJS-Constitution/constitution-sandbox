// Shared constants, parsing and repository access.

import { execFileSync } from "node:child_process";
import { posix } from "node:path";

export const ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
export const KEY_LENGTH = 8;
export const KEY_RE = /^[2-9a-hjkmnp-z]{8}$/;
export const KEY_LINE_RE = /^<!-- clause-key: (\S+) -->$/;
// Any line that looks like an attempt at a key line, however misspelled.
export const KEY_MENTION_RE = /clause[-_ ]?key/i;

export const LABEL_RE = /^T(\d{2})-C(\d{2})$/;
export const CLAUSE_FILE_RE = /^(T\d{2}-C\d{2})-[^/]+\.md$/;
export const HEADING_RE = /^# (T\d{2}-C\d{2}) \u2014 (\S.*)$/;
export const INDEX_SECTION = "## Clauses in this Topic version";
export const INDEX_LINE_RE = /^- \[([^\]]+)\]\(([^)\s]+)\)$/;
export const TOPIC_FOLDER_RE = /^(T\d{2})-/;
export const NUMBERED_SNAPSHOT_RE = /^V\d+$/;

export const MRI_PATH = "register/master-record-index.md";
export const REGISTER_PATH = "register/clause-keys.md";
export const REGISTER_TITLE = "# Clause Key Register";
export const REGISTER_HEADER = "| Clause Key | Assigned Label | Date Assigned |";
export const REGISTER_SEPARATOR = "|---|---|---|";
const MRI_ROW_RE = /^\|\s*(T\d{2})\s*\|\s*\[[^\]]*\]\(([^)]+)\)\s*\|/;

// Paths a constitutional-content pull request may change (spec: Structure).
export const CONTENT_PREFIXES = ["topics/", "register/", "rationale/", "versions/"];

/** Repository text with Windows line endings removed. */
export function normalise(text) {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/** Sort value for a Label: T03-C09 sorts as 3009; anything else last. */
export function labelOrder(label) {
  const match = LABEL_RE.exec(label);
  return match ? Number(match[1]) * 1000 + Number(match[2]) : 999999;
}

export function byLabel(getLabel = (x) => x) {
  return (a, b) => labelOrder(getLabel(a)) - labelOrder(getLabel(b));
}

export function git(repo, ...args) {
  return execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
  });
}

// ---------------------------------------------------------------- trees

/** Read-only view of one commit in a Git repository. */
export class GitTree {
  constructor(repo, ref) {
    this.repo = repo;
    this.ref = ref;
    this._paths = git(repo, "ls-tree", "-r", "--name-only", "-z", ref)
      .split("\0").filter(Boolean).sort();
    this._pathSet = new Set(this._paths);
    this._cache = new Map();
  }

  paths() {
    return this._paths;
  }

  exists(path) {
    return this._pathSet.has(path);
  }

  /** The file's text, or null when the commit does not contain it. */
  read(path) {
    if (!this._pathSet.has(path)) return null;
    if (!this._cache.has(path)) {
      this._cache.set(path, normalise(git(this.repo, "show", `${this.ref}:${path}`)));
    }
    return this._cache.get(path);
  }

  /** Read many files with one git process (much faster on Windows). */
  preload(paths) {
    const wanted = paths.filter((p) => !this._cache.has(p) && this._pathSet.has(p));
    if (wanted.length === 0) return;
    const data = execFileSync("git", ["-C", this.repo, "cat-file", "--batch"], {
      input: wanted.map((p) => `${this.ref}:${p}\n`).join(""),
      maxBuffer: 256 * 1024 * 1024,
    });
    let pos = 0;
    for (const path of wanted) {
      const headerEnd = data.indexOf(0x0a, pos);
      const size = Number(data.subarray(pos, headerEnd).toString("utf8").split(" ")[2]);
      const start = headerEnd + 1;
      this._cache.set(path, normalise(data.subarray(start, start + size).toString("utf8")));
      pos = start + size + 1;
    }
  }
}

// ---------------------------------------------------------------- model

/**
 * A Clause file. keyLines holds every line that mentions a clause key, as
 * [line index, text]; key is set only when there is exactly one, well formed.
 */
export function parseClause(path, text) {
  const parts = path.split("/");
  const lines = text.split("\n");
  const heading = HEADING_RE.exec(lines[0] ?? "");
  const keyLines = [];
  lines.forEach((line, i) => {
    if (KEY_MENTION_RE.test(line)) keyLines.push([i, line]);
  });
  const nameMatch = CLAUSE_FILE_RE.exec(parts.at(-1));
  const single = keyLines.length === 1 ? KEY_LINE_RE.exec(keyLines[0][1]) : null;
  return {
    path,
    label: nameMatch ? nameMatch[1] : parts.at(-1),
    topicFolder: parts.slice(0, 2).join("/"),
    snapshot: parts[2],
    headingLabel: heading ? heading[1] : null,
    headingTitle: heading ? heading[2] : null,
    keyLines,
    key: single ? single[1] : null,
  };
}

export function parseIndex(path, text) {
  const entries = [];
  const badLines = [];
  let inSection = false;
  let hasSection = false;
  const folder = posix.dirname(path);
  for (const line of text.split("\n")) {
    if (line.trim() === INDEX_SECTION) {
      inSection = hasSection = true;
      continue;
    }
    if (inSection && line.startsWith("## ")) break;
    if (!inSection || !line.trim()) continue;
    const match = INDEX_LINE_RE.exec(line.trim());
    if (!match) {
      badLines.push(line);
      continue;
    }
    entries.push({ text: match[1], target: match[2], path: posix.join(folder, match[2]) });
  }
  return { path, hasSection, entries, badLines };
}

/** Snapshot folders (topics/<Topic>/<snapshot>) the MRI lists as working. */
export function workingSnapshots(tree) {
  const text = tree.read(MRI_PATH);
  if (text === null) return [];
  const folders = [];
  for (const line of text.split("\n")) {
    const match = MRI_ROW_RE.exec(line);
    if (match) folders.push(posix.dirname(posix.join(posix.dirname(MRI_PATH), match[2])));
  }
  return folders;
}

/** topics/<Topic>/<snapshot> for a path inside a snapshot folder, else null. */
export function snapshotOf(path) {
  const parts = path.split("/");
  return parts.length >= 4 && parts[0] === "topics" ? parts.slice(0, 3).join("/") : null;
}

export function snapshotFiles(tree, folder) {
  const prefix = folder + "/";
  return tree.paths().filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"));
}

export function clauseFiles(tree, folder) {
  return snapshotFiles(tree, folder).filter((p) => CLAUSE_FILE_RE.test(posix.basename(p)));
}

export function allSnapshotFolders(tree) {
  return new Set(tree.paths().map(snapshotOf).filter(Boolean));
}

export function readClauses(tree, folders) {
  const paths = folders.flatMap((f) => clauseFiles(tree, f));
  tree.preload(paths);
  return paths.map((p) => parseClause(p, tree.read(p) ?? ""));
}

/**
 * The sets of snapshot folders to check, by set name.
 *
 * "working" is each Topic's working snapshot from the MRI. Any snapshot
 * folder that exists on the head but not on the base, and is not working,
 * belongs to a new set named after its snapshot (for example "V1").
 */
export function snapshotSets(base, head) {
  const working = workingSnapshots(head);
  const sets = { working };
  const baseFolders = base ? allSnapshotFolders(base) : new Set();
  const added = [...allSnapshotFolders(head)]
    .filter((f) => !baseFolders.has(f) && !working.includes(f)).sort();
  for (const folder of added) {
    const name = folder.split("/")[2];
    (sets[name] ??= []).push(folder);
  }
  return sets;
}
