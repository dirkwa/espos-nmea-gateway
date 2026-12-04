// SPDX-FileCopyrightText: 2026 Dirk Wahrheit
// SPDX-License-Identifier: Apache-2.0
//
// src/pgn-names.json from canboat's PGN database: number -> short name, for
// the bridge filter page. Only the page carries the names; the firmware
// knows numbers and decodes nothing. Run when canboat adds PGNs:
//
//   node scripts/gen-pgn-names.ts [path/to/canboat.json]
//
// Without a path it downloads docs/canboat.json at CANBOAT_TAG. canboat is
// Apache-2.0, like this repository.
import { readFile, writeFile } from "node:fs/promises";

const CANBOAT_TAG = "v10.0.0";

interface CanboatPgn { PGN: number; Description?: string; Fallback?: boolean }

const path = process.argv[2];
const text = path
  ? await readFile(path, "utf8")
  : await (await fetch(`https://raw.githubusercontent.com/canboat/canboat/${CANBOAT_TAG}/docs/canboat.json`)).text();
const db = JSON.parse(text) as { PGNs: CanboatPgn[] };

const byPgn = new Map<number, CanboatPgn[]>();
for (const p of db.PGNs) byPgn.set(p.PGN, [...(byPgn.get(p.PGN) ?? []), p]);

// One name per number. canboat has several entries for a PGN that carries
// different messages: manufacturers' variants of a proprietary PGN (with a
// generic fallback entry, or none), or the kinds of one standard message
// (Request To Send, Clear To Send ...). The page wants what the number is.
const OVERRIDES: Record<number, string> = {
  126208: "Group Function", // its variants share only "NMEA - "
  129808: "DSC Call Information", // distress, relay and routine calls
};
const RANGE = /^0x[0-9A-F]+(\s*-\s*0x[0-9A-F]+)?:\s*/i;

function nameOf(pgn: number, variants: CanboatPgn[]): string {
  const override = OVERRIDES[pgn];
  if (override) return override;
  const fallback = variants.find((v) => v.Fallback)?.Description?.replace(RANGE, "");
  const own = [...new Set(variants.filter((v) => !v.Fallback).map((v) => v.Description ?? ""))].filter(Boolean);
  const [first] = own;
  if (own.length === 1 && first) return first;
  if (own.length > 1 && first) {
    // The kinds of one message: their common part, up to its last " - ".
    let common = first;
    for (const d of own) while (!d.startsWith(common)) common = common.slice(0, -1);
    const cut = common.lastIndexOf(" - ");
    if (cut >= 8) return common.slice(0, cut);
    if (fallback) return fallback;
    // "Maker: message" for every variant: a proprietary PGN without a
    // generic entry. Anything else is named by its first variant.
    if (!own.every((d) => /^[^:]+: /.test(d))) return first;
    const makers = [...new Set(own.map((d) => d.split(":")[0]?.trim() ?? ""))].filter(Boolean);
    return `Proprietary: ${makers.join(", ")}`;
  }
  return fallback ?? "";
}

const names: Record<string, string> = {};
for (const [pgn, variants] of [...byPgn].sort((a, b) => a[0] - b[0])) {
  const name = nameOf(pgn, variants).trim();
  if (name) names[String(pgn)] = name;
}

await writeFile(new URL("../src/pgn-names.json", import.meta.url), JSON.stringify(names, null, 0) + "\n");
console.log(`${Object.keys(names).length} PGNs from canboat ${path ?? CANBOAT_TAG}`);
