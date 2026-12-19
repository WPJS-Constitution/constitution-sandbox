// The append-only key register, register/clause-keys.md.

import { KEY_RE, LABEL_RE, REGISTER_HEADER, REGISTER_SEPARATOR, REGISTER_TITLE } from "./core.mjs";

const ROW_RE = /^\|(.*)\|$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const EMPTY_REGISTER = `${REGISTER_TITLE}\n\n${REGISTER_HEADER}\n${REGISTER_SEPARATOR}\n`;

function dropTrailingBlankLines(lines) {
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  return lines;
}

/**
 * Parse the register. Returns { lines, rows, problems, keys }: lines are the
 * meaningful lines (trailing blank lines dropped), rows are {line, key, label, date}.
 */
export function parse(text) {
  if (text === null || text === undefined) {
    return { lines: [], rows: [], problems: ["register/clause-keys.md is missing"], keys: new Set() };
  }
  const lines = dropTrailingBlankLines(text.split("\n"));
  const problems = [];
  const expectedTop = [REGISTER_TITLE, "", REGISTER_HEADER, REGISTER_SEPARATOR];
  if (expectedTop.some((line, i) => lines[i] !== line)) {
    problems.push("the register must start with its title, a blank line, " +
                  `the header '${REGISTER_HEADER}' and '${REGISTER_SEPARATOR}'`);
  }
  const rows = [];
  const seen = new Set();
  lines.slice(4).forEach((line, i) => {
    const number = i + 5;
    const match = ROW_RE.exec(line);
    const cells = match ? match[1].split("|").map((c) => c.trim()) : [];
    if (cells.length !== 3) {
      problems.push(`line ${number} is not a three-column row: '${line}'`);
      return;
    }
    const [key, label, date] = cells;
    if (!KEY_RE.test(key)) problems.push(`line ${number}: '${key}' is not a valid clause key`);
    if (!LABEL_RE.test(label)) problems.push(`line ${number}: '${label}' is not a valid Clause Label`);
    if (!DATE_RE.test(date)) problems.push(`line ${number}: '${date}' is not a YYYY-MM-DD date`);
    if (seen.has(key)) problems.push(`line ${number}: key ${key} appears in more than one row`);
    seen.add(key);
    rows.push({ line, key, label, date });
  });
  return { lines, rows, problems, keys: new Set(rows.map((r) => r.key)) };
}

export function formatRow(key, label, date) {
  return `| ${key} | ${label} | ${date} |`;
}

export function appendRows(text, rows) {
  return [...dropTrailingBlankLines(text.split("\n")), ...rows].join("\n") + "\n";
}

/** Resolve a register conflict: main's lines first, then the branch's new rows. */
export function resolveUnion(mainText, branchText) {
  const main = parse(mainText);
  const extra = parse(branchText).rows.filter((r) => !main.keys.has(r.key)).map((r) => r.line);
  return appendRows(main.lines.join("\n") + "\n", extra);
}
