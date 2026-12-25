/**
 * Convert GRiD CSV -> raw text JSONL.
 *
 * GRiD repo notes (at time of writing) indicate CSV with columns:
 * - Data: text snippet
 * - Label: 0 (human) | 1 (GPT)
 *
 * Output JSONL format (one object per line):
 *   {"label":"human"|"ai","text":"..."}
 *
 * Usage:
 *   node train/convert-grid-csv-to-raw-jsonl.js --in ./grid.csv --out ./data/grid.raw.jsonl
 */

import fs from "node:fs";
import path from "node:path";

const parseArgs = (argv) => {
  const args = {
    in: null,
    out: null,
    textCol: "Data",
    labelCol: "Label",
    limit: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--in") args.in = argv[i + 1];
    if (a === "--out") args.out = argv[i + 1];
    if (a === "--text-col") args.textCol = argv[i + 1] || args.textCol;
    if (a === "--label-col") args.labelCol = argv[i + 1] || args.labelCol;
    if (a === "--limit") args.limit = Number(argv[i + 1]);
  }
  return args;
};

const findColumnIndex = (headers, preferred, fallbacks = []) => {
  const direct = headers.indexOf(preferred);
  if (direct >= 0) return direct;

  for (const fb of fallbacks) {
    const idx = headers.indexOf(fb);
    if (idx >= 0) return idx;
  }

  const norm = (s) => String(s || "").trim().toLowerCase();
  const wanted = new Set([preferred, ...fallbacks].map(norm).filter(Boolean));
  for (let i = 0; i < headers.length; i += 1) {
    if (wanted.has(norm(headers[i]))) return i;
  }

  return -1;
};

const parseCsv = (raw) => {
  // Minimal CSV parser: commas, and quoted fields with escaped quotes and newlines.
  const rows = [];
  let row = [];
  let cur = "";
  let inQuotes = false;
  const endRow = () => {
    row.push(cur);
    if (row.some((c) => c.trim())) rows.push(row);
    row = [];
    cur = "";
  };

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inQuotes) {
      if (ch !== '"') cur += ch;
      else if (raw[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else inQuotes = false;
    } else if (ch === '"' && !cur) inQuotes = true;
    else if (ch === ",") {
      row.push(cur);
      cur = "";
    } else if (ch === "\n") endRow();
    else if (ch !== "\r") cur += ch;
  }
  endRow();
  return rows;
};

const { in: inPath, out: outPath, textCol, labelCol, limit } = parseArgs(process.argv.slice(2));
if (!inPath || !outPath) {
  // eslint-disable-next-line no-console
  console.error(
    "Usage: --in <grid.csv> --out <raw.jsonl> [--text-col Data] [--label-col Label] [--limit N]"
  );
  process.exit(2);
}

const raw = fs.readFileSync(inPath, "utf8");
const [headerRow, ...rows] = parseCsv(raw);
if (!headerRow) {
  // eslint-disable-next-line no-console
  console.error("Empty CSV");
  process.exit(2);
}

const headers = headerRow.map((h) => String(h || "").trim());
const idxText = findColumnIndex(headers, textCol, ["data", "Text"]);
// GRiD variants use either `Label` or `Labels`.
const idxLabel = findColumnIndex(headers, labelCol, ["Labels", "labels"]);
if (idxText < 0 || idxLabel < 0) {
  // eslint-disable-next-line no-console
  console.error(
    `Missing required columns. Found: ${headers.join(", ")}. ` +
      `Try passing --text-col <name> and --label-col <name> (eg, --label-col Labels).`
  );
  process.exit(2);
}

const out = [];
let nHuman = 0;
let nAi = 0;

for (const cols of rows) {
  const text = String(cols[idxText] ?? "").trim();
  const labelRaw = String(cols[idxLabel] ?? "").trim();
  if (!text || !labelRaw) continue; // Number("") is 0, which means human.

  const y = Number(labelRaw);
  const label = y === 1 ? "ai" : y === 0 ? "human" : null;
  if (!label) continue;

  out.push(JSON.stringify({ label, text }));
  if (label === "ai") nAi += 1;
  else nHuman += 1;

  if (Number.isFinite(limit) && limit !== null && out.length >= limit) break;
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, out.join("\n") + "\n", "utf8");

// eslint-disable-next-line no-console
console.log(`Wrote ${out.length} rows to ${outPath} (human=${nHuman}, ai=${nAi})`);
