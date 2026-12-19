// Validation checks (spec: Validation) and the key change report.

import { posix } from "node:path";

import * as reg from "./register.mjs";
import {
  CLAUSE_FILE_RE, CONTENT_PREFIXES, KEY_LINE_RE, KEY_RE, LABEL_RE, NUMBERED_SNAPSHOT_RE,
  REGISTER_PATH, TOPIC_FOLDER_RE, GitTree, allSnapshotFolders, byLabel, git, parseIndex,
  readClauses, snapshotFiles, snapshotOf, snapshotSets, workingSnapshots,
} from "./core.mjs";

export class Result {
  constructor() {
    this.failures = []; // [check, message]
    this.report = {};
  }

  fail(check, message) {
    this.failures.push([check, message]);
  }

  get ok() {
    return this.failures.length === 0;
  }

  checks() {
    return new Set(this.failures.map(([check]) => check));
  }
}

export function changedPaths(repo, base, head) {
  const mergeBase = git(repo, "merge-base", base, head).trim();
  return git(repo, "diff", "--name-only", "--no-renames", "-z", mergeBase, head)
    .split("\0").filter(Boolean);
}

/**
 * Commits in base..head that add keys to the register.
 *
 * Only issuing keys is reserved for the App; a commit that creates the empty
 * register (the architecture pull request) adds none. Any other change to
 * existing lines is caught by the append-only check.
 */
export function registerCommits(repo, base, head) {
  const shas = git(repo, "rev-list", "--no-merges", `${base}..${head}`, "--", REGISTER_PATH)
    .split(/\s+/).filter(Boolean);
  return shas.filter((sha) => {
    const after = reg.parse(new GitTree(repo, sha).read(REGISTER_PATH)).keys;
    const parent = git(repo, "rev-list", "--parents", "-n", "1", sha).split(/\s+/).filter(Boolean)[1];
    const before = parent ? reg.parse(new GitTree(repo, parent).read(REGISTER_PATH)).keys : new Set();
    return [...after].some((k) => !before.has(k));
  });
}

/**
 * Run every check. baseRef is main (null when there is nothing to compare).
 * commitChecker(sha) returns null for an authentic App commit, else the problem
 * (it may be async).
 */
export async function validate(repo, baseRef, headRef, commitChecker = null) {
  const result = new Result();
  const head = new GitTree(repo, headRef);
  const base = baseRef ? new GitTree(repo, baseRef) : null;

  const sets = snapshotSets(base, head);
  const headRegister = reg.parse(head.read(REGISTER_PATH));
  const baseRegister = base ? reg.parse(base.read(REGISTER_PATH)) : null;

  checkRegister(result, baseRegister, headRegister);

  const checkedClauses = Object.fromEntries(
    Object.entries(sets).map(([name, folders]) => [name, readClauses(head, folders)]));
  const baseWorking = base ? readClauses(base, workingSnapshots(base)) : [];
  const baseWorkingKeys = new Set(baseWorking.map((c) => c.key).filter(Boolean));
  const inactive = new Set(baseRegister ? [...baseRegister.keys].filter((k) => !baseWorkingKeys.has(k)) : []);

  for (const [name, clauses] of Object.entries(checkedClauses)) {
    checkKeys(result, name, clauses, headRegister, inactive);
  }
  for (const [name, folders] of Object.entries(sets)) {
    for (const folder of folders) {
      checkTopic(result, head, folder,
                 checkedClauses[name].filter((c) => posix.dirname(c.path) === folder));
    }
  }

  if (base) {
    const changes = changedPaths(repo, baseRef, headRef);
    checkFrozen(result, base, changes);
    checkSeparation(result, changes);
    if (commitChecker) {
      for (const sha of registerCommits(repo, baseRef, headRef)) {
        const problem = await commitChecker(sha);
        if (problem) {
          result.fail("Issued by automation",
                      `commit ${sha.slice(0, 7)} changes the register but ${problem}`);
        }
      }
    }
  }

  result.report = keyChangeReport(baseWorking, checkedClauses.working);
  return result;
}

// ---------------------------------------------------------------- checks

function checkRegister(result, base, head) {
  for (const problem of head.problems) result.fail("Well-formed", problem);
  if (!base || base.lines.length === 0) return;
  const i = base.lines.findIndex((line, n) => head.lines[n] !== line);
  if (i !== -1) {
    result.fail("Append-only",
                `register line ${i + 1} on main ('${base.lines[i]}') is missing, changed or ` +
                "moved; existing rows may never be modified, moved or deleted, and " +
                "new rows go at the end");
  }
}

function checkKeys(result, setName, clauses, register, inactive) {
  const where = setName === "working" ? "the working Constitution" : `snapshot set ${setName}`;
  for (const clause of clauses) {
    if (clause.keyLines.length === 0) {
      result.fail("Present", `${clause.path} has no clause key line`);
      continue;
    }
    if (clause.keyLines.length > 1) {
      result.fail("Present", `${clause.path} has ${clause.keyLines.length} clause key lines`);
      continue;
    }
    const [number, text] = clause.keyLines[0];
    const match = KEY_LINE_RE.exec(text);
    if (!match) {
      result.fail("Format", `${clause.path} line ${number + 1}: key line is misspelled: ` +
                            `'${text}' (expected '<!-- clause-key: xxxxxxxx -->')`);
      continue;
    }
    if (!KEY_RE.test(match[1])) {
      result.fail("Format", `${clause.path}: '${match[1]}' is not a valid clause key`);
      continue;
    }
    if (number !== 1) {
      result.fail("Format", `${clause.path}: the key line must be directly under the heading`);
    }
    if (!register.keys.has(clause.key)) {
      result.fail("Registered", `${clause.path}: key ${clause.key} has no register row`);
    }
    if (inactive.has(clause.key)) {
      result.fail("Not reused", `${clause.path}: key ${clause.key} was issued to a Clause no ` +
                                "longer in the working Constitution and may not be reused");
    }
  }
  const carriers = new Map();
  for (const c of clauses) {
    if (c.key) carriers.set(c.key, [...(carriers.get(c.key) ?? []), c.path]);
  }
  for (const [key, paths] of carriers) {
    if (paths.length > 1) {
      result.fail("Unique within a set",
                  `key ${key} is carried by ${paths.length} Clauses in ${where}: ${paths.join(", ")}`);
    }
  }
}

function count(values) {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return counts;
}

function checkTopic(result, tree, folder, clauses) {
  const topicMatch = TOPIC_FOLDER_RE.exec(folder.split("/")[1]);
  const topicId = topicMatch ? topicMatch[1] : null;

  for (const path of snapshotFiles(tree, folder)) {
    const name = posix.basename(path);
    if (name.endsWith(".md") && name !== "index.md" && !CLAUSE_FILE_RE.test(name)) {
      result.fail("Recognised files", `${path} is neither index.md nor named T??-C??-*.md`);
    }
  }

  for (const clause of clauses) {
    if (clause.headingLabel === null) {
      result.fail("Label consistency",
                  `${clause.path}: the first line must be '# ${clause.label} \u2014 <title>'`);
    } else if (clause.headingLabel !== clause.label) {
      result.fail("Label consistency", `${clause.path}: heading Label ${clause.headingLabel} ` +
                                       `does not match file name Label ${clause.label}`);
    }
    if (topicId && !clause.label.startsWith(topicId + "-")) {
      result.fail("Label consistency",
                  `${clause.path}: Label ${clause.label} does not belong to Topic ${topicId}`);
    }
  }

  const indexPath = folder + "/index.md";
  const text = tree.read(indexPath);
  if (text === null) {
    result.fail("Index complete", `${indexPath} is missing`);
    return;
  }
  const index = parseIndex(indexPath, text);
  if (!index.hasSection) {
    result.fail("Index complete", `${indexPath} has no '## Clauses in this Topic version' section`);
  }
  for (const line of index.badLines) {
    result.fail("Index complete", `${indexPath}: unrecognised line in the Clause list: '${line}'`);
  }

  const byPath = new Map(clauses.map((c) => [c.path, c]));
  const linked = count(index.entries.map((e) => e.path));
  for (const entry of index.entries) {
    const clause = byPath.get(entry.path);
    if (!clause) {
      result.fail("Index complete", `${indexPath}: link '${entry.target}' does not resolve ` +
                                    "to a Clause file in this snapshot");
      continue;
    }
    if (entry.text.split(" ")[0] !== clause.label || !entry.text.includes(" \u2014 ")) {
      result.fail("Label consistency", `${indexPath}: entry '${entry.text}' should read ` +
                                       `'${clause.label} \u2014 <title>' for ${entry.target}`);
    }
  }
  for (const clause of clauses) {
    const times = linked.get(clause.path) ?? 0;
    if (times === 0) result.fail("Index complete", `${clause.path} is not listed in ${indexPath}`);
    else if (times > 1) result.fail("Index complete", `${clause.path} is listed ${times} times in ${indexPath}`);
  }

  const labels = clauses.map((c) => c.label).filter((l) => LABEL_RE.test(l));
  const duplicates = [...count(labels)].filter(([, n]) => n > 1).map(([l]) => l).sort();
  if (duplicates.length) {
    result.fail("Sequential numbering", `${folder}: Label repeated: ${duplicates.join(", ")}`);
  }
  const numbers = new Set(labels.map((l) => Number(LABEL_RE.exec(l)[2])));
  if (numbers.size) {
    const missing = [];
    for (let n = 1; n <= Math.max(...numbers); n++) if (!numbers.has(n)) missing.push(n);
    if (missing.length) {
      result.fail("Sequential numbering", `${folder}: Clause numbers must run from C01 without ` +
                  `gaps; missing ${missing.map((n) => "C" + String(n).padStart(2, "0")).join(", ")}`);
    }
  }
  const indexLabels = index.entries.filter((e) => byPath.has(e.path)).map((e) => byPath.get(e.path).label);
  const sorted = [...indexLabels].sort(byLabel());
  if (indexLabels.some((l, i) => l !== sorted[i])) {
    result.fail("Sequential numbering", `${indexPath}: Clauses are not listed in numerical order`);
  }
}

function frozenFolders(base) {
  const folders = [...allSnapshotFolders(base)];
  const parent = (f) => f.slice(0, f.lastIndexOf("/"));
  const leaf = (f) => f.slice(f.lastIndexOf("/") + 1);
  const topicsWithVersions = new Set(folders.filter((f) => NUMBERED_SNAPSHOT_RE.test(leaf(f))).map(parent));
  return new Set(folders.filter((f) => NUMBERED_SNAPSHOT_RE.test(leaf(f)) ||
                                       (leaf(f) === "BASE" && topicsWithVersions.has(parent(f)))));
}

function checkFrozen(result, base, changes) {
  const frozen = frozenFolders(base);
  for (const path of changes) {
    if (frozen.has(snapshotOf(path))) {
      result.fail("Frozen snapshots", `${path} is in preserved snapshot ${snapshotOf(path)} ` +
                                      "and may not be changed or deleted");
    }
  }
}

function checkSeparation(result, changes) {
  if (!changes.some((p) => p.startsWith("topics/"))) return;
  const outside = changes.filter((p) => !CONTENT_PREFIXES.some((prefix) => p.startsWith(prefix)));
  if (outside.length) {
    result.fail("Content and architecture apart",
                `this pull request changes topics/ and also ${outside.sort().join(", ")}` +
                "; constitutional content (topics/, register/, rationale/, versions/) and " +
                "everything else go in separate pull requests");
  }
}

// ---------------------------------------------------------------- report

/** Rows are [key, label on main, label on branch]; "" where there is none. */
export function keyChangeReport(base, head) {
  const before = new Map(base.filter((c) => c.key).map((c) => [c.key, c.label]));
  const after = new Map(head.filter((c) => c.key).map((c) => [c.key, c.label]));
  const kept = [...after.keys()].filter((k) => before.has(k))
    .map((k) => [k, before.get(k), after.get(k)]).sort(byLabel((r) => r[2]));
  return {
    relabelled: kept.filter((r) => r[1] !== r[2]),
    unchanged: kept.filter((r) => r[1] === r[2]),
    new: [...after.keys()].filter((k) => !before.has(k))
      .map((k) => [k, "", after.get(k)]).sort(byLabel((r) => r[2])),
    inactive: [...before.keys()].filter((k) => !after.has(k))
      .map((k) => [k, before.get(k), ""]).sort(byLabel((r) => r[1])),
  };
}

export function render(result) {
  const out = ["## Clause key validation", ""];
  if (result.ok) {
    out.push("All checks passed.");
  } else {
    out.push(`**${result.failures.length} problem(s) found.**`, "");
    const grouped = new Map();
    for (const [check, message] of result.failures) {
      grouped.set(check, [...(grouped.get(check) ?? []), message]);
    }
    for (const [check, messages] of grouped) {
      out.push(`### ${check} (${messages.length})`);
      out.push(...messages.slice(0, 50).map((m) => `- ${m}`));
      if (messages.length > 50) out.push(`- \u2026 and ${messages.length - 50} more`);
      out.push("");
    }
  }
  const r = result.report;
  const n = (name) => (r[name] ?? []).length;
  out.push("", "## Key change report", "",
           `Kept with the same Label: ${n("unchanged")}. Relabelled: ${n("relabelled")}. ` +
           `New: ${n("new")}. Made inactive: ${n("inactive")}.`, "");
  const sections = [
    ["relabelled", "Kept, Label changed", "Label on main", "Label on branch"],
    ["new", "New keys", "", "Label"],
    ["inactive", "Made inactive (no longer in the working Constitution)", "Label on main", ""],
  ];
  for (const [name, title, beforeHeading, afterHeading] of sections) {
    const rows = r[name] ?? [];
    if (!rows.length) continue;
    out.push(`### ${title}`, "", `| Key | ${beforeHeading || "-"} | ${afterHeading || "-"} |`, "|---|---|---|");
    out.push(...rows.map(([k, b, a]) => `| \`${k}\` | ${b || "-"} | ${a || "-"} |`));
    out.push("");
  }
  if (n("new") && n("inactive")) {
    out.push("A key made inactive alongside a new key can mean a key line was lost: confirm " +
             "each Clause shown was substantively replaced, not just renumbered or reworded.");
  }
  return out.join("\n") + "\n";
}
