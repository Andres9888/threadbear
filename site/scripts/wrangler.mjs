#!/usr/bin/env node
// Wrangler for the site's check, deploy and media upload: only the copy
// package-lock.json pins, as `npm ci` here installs it. These run with Mike's
// Cloudflare login, so they never fetch whatever `npx wrangler@4` resolves to
// that day (Daybreak finding 225, 3 Dec 2026): with no matching install they
// stop and say to run `npm ci` in site/.
//
//   node scripts/wrangler.mjs <wrangler args>
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

// The locked Wrangler's entry point, or an error saying how to get it.
export function wranglerBin(dir = root) {
  const want = readJson(join(dir, "package-lock.json")).packages?.["node_modules/wrangler"]?.version;
  const installed = join(dir, "node_modules", "wrangler", "package.json");
  const have = existsSync(installed) ? readJson(installed).version : undefined;
  if (!want) throw new Error("site/package-lock.json has no Wrangler in it.");
  if (have !== want) throw new Error(`The site needs Wrangler ${want} as site/package-lock.json pins it${have ? ` (found ${have})` : ""}: run \`npm ci\` in site/ first.`);
  return join(dir, "node_modules", "wrangler", "bin", "wrangler.js");
}

export function wrangler(args, opts = {}) {
  return execFileSync(process.execPath, [wranglerBin(), ...args], { cwd: root, ...opts });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    wrangler(process.argv.slice(2), { stdio: "inherit" });
  } catch (e) {
    if (typeof e.status !== "number") console.error(e.message);
    process.exit(typeof e.status === "number" ? e.status : 1);
  }
}
