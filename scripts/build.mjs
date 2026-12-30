#!/usr/bin/env node
/**
 * Build: strip TS types from src/** into dist/ (mirroring paths),
 * rewriting relative .ts imports to .js, and copy CSS assets.
 * No bundler, no external assets. index.html loads dist/ui/app.js.
 */
import { stripTypeScriptTypes } from "node:module";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(root, "src");
const distDir = join(root, "dist");

rmSync(distDir, { recursive: true, force: true });

let built = 0;
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { walk(path); continue; }
    const rel = relative(srcDir, path);
    if (name.endsWith(".ts")) {
      const source = readFileSync(path, "utf8");
      const stripped = stripTypeScriptTypes(source)
        .replace(/(from\s+["'])(\.[^"']*)\.ts(["'])/g, "$1$2.js$3")
        .replace(/(import\s*\(\s*["'])(\.[^"']*)\.ts(["'])/g, "$1$2.js$3");
      const out = join(distDir, rel.replace(/\.ts$/, ".js"));
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, stripped);
      built++;
    } else if (name.endsWith(".css")) {
      const out = join(distDir, rel);
      mkdirSync(dirname(out), { recursive: true });
      cpSync(path, out);
      built++;
    }
  }
}
walk(srcDir);
console.log(`build: ${built} files -> dist/`);
