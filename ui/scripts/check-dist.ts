// SPDX-FileCopyrightText: 2026 Dirk Wahrheit
// SPDX-License-Identifier: Apache-2.0
//
// Is the committed dist-gz/ what dist/ (a fresh build) holds? Compares the
// unpacked files, not the .gz bytes: another zlib, as a Node update can
// bring, packs the same page into different bytes, and that is no reason to
// fail. Run after `vite build`, without gzip-dist, so dist-gz/ stays as
// committed.
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const src = fileURLToPath(new URL("../dist/", import.meta.url));
const dst = fileURLToPath(new URL("../dist-gz/", import.meta.url));

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

const rel = async (root: string) => (await walk(root)).map((p) => path.relative(root, p)).sort();
const built = await rel(src);
const committed = await rel(dst).catch(() => [] as string[]);
const want = built.map((f) => `${f}.gz`);
const problems: string[] = [];
for (const f of committed) if (!want.includes(f)) problems.push(`dist-gz/${f} is not in the build`);
for (const f of built) {
  const gz = path.join(dst, `${f}.gz`);
  const fresh = await fs.readFile(path.join(src, f));
  const old = await fs.readFile(gz).then(gunzipSync, () => null);
  if (!old) problems.push(`dist-gz/${f}.gz is missing`);
  else if (!old.equals(fresh)) problems.push(`dist-gz/${f}.gz differs from the build`);
}
if (problems.length) {
  for (const p of problems) console.error(p);
  console.error("ui/dist-gz is stale: run 'npm ci && npm run build' in ui/ and commit the bundle");
  process.exit(1);
}
console.log(`dist-gz matches the build (${built.length} files)`);
