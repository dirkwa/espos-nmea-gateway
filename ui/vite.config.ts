// SPDX-FileCopyrightText: 2026 Dirk Wahrheit
// SPDX-License-Identifier: Apache-2.0
//
// The espOS UI (../espos/ui/src) plus this firmware's pages, as docs/ui.md in
// espOS describes. espOS's sources import "preact" from a directory with no
// node_modules of its own, so preact is pinned to this project's copy: one
// instance, or hooks break across the two halves.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import preact from "@preact/preset-vite";

const preactDir = fileURLToPath(new URL("./node_modules/preact", import.meta.url));

/* Same reason as espOS's own config: the device sends no CORS headers, and
 * iOS's captive-portal webview blocks a `crossorigin` module script without
 * them. */
function stripCrossorigin() {
  return {
    name: "strip-crossorigin",
    enforce: "post" as const,
    transformIndexHtml(html: string) {
      return html.replace(/\s+crossorigin(=("|')[^"']*\2)?/g, "");
    },
  };
}

export default defineConfig({
  plugins: [preact(), stripCrossorigin()],
  resolve: {
    alias: [{ find: /^preact(\/.*)?$/, replacement: `${preactDir}$1` }],
    dedupe: ["preact"],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    target: "es2020",
    cssCodeSplit: false,
  },
  server: {
    proxy: { "/api": { target: process.env["ESPOS_API"] ?? "http://127.0.0.1:8484", changeOrigin: true } },
  },
});
