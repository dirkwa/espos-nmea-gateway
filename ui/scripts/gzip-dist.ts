// SPDX-FileCopyrightText: 2026 Dirk Wahrheit
// SPDX-License-Identifier: Apache-2.0
//
// dist/ -> dist-gz/: every file gzipped as <name>.gz, which espos_httpd
// serves with Content-Encoding: gzip. dist-gz/ is committed, so a firmware
// build needs no Node; CI rebuilds it and fails if the commit forgot to.
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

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

await fs.rm(dst, { recursive: true, force: true });
let plain = 0, packed = 0;
for (const file of (await walk(src)).sort()) {
  const rel = path.relative(src, file);
  const data = await fs.readFile(file);
  // mtime 0 in the header, so the same input gives the same bytes and CI can
  // compare the committed bundle with a fresh build.
  const gz = gzipSync(data, { level: 9 });
  gz.writeUInt32LE(0, 4);
  const target = path.join(dst, rel + ".gz");
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, gz);
  plain += data.length; packed += gz.length;
  console.log(`${rel}  ${data.length} -> ${gz.length}`);
}
console.log(`total ${plain} -> ${packed} bytes gzipped`);
