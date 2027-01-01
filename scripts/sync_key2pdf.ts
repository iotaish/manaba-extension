// scripts/sync_key2pdf.ts — vendor/key2pdf サブモジュールからバンドルをビルド・同期・検証する
//
// vendor/key2pdf の `bun run build` を呼び出して dist/key2pdf.bundle.js を生成し、
// src/vendor/ へコピーまたは整合性チェックを行う。

import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(SCRIPT_DIR, "..");
const SUBMODULE_DIR = join(ROOT_DIR, "vendor", "key2pdf");
const VENDOR_DIR = join(ROOT_DIR, "src", "vendor");

const PACKAGE_JSON = join(SUBMODULE_DIR, "package.json");
const SRC_BUNDLE = join(SUBMODULE_DIR, "dist", "key2pdf.bundle.js");
const DST_BUNDLE = join(VENDOR_DIR, "key2pdf.bundle.js");
const SRC_NOTICE = join(SUBMODULE_DIR, "THIRD_PARTY_NOTICES.md");
const DST_NOTICE = join(VENDOR_DIR, "THIRD_PARTY_NOTICES.md");

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function buildWithSubmoduleBunScript(): Promise<void> {
  const proc = Bun.spawn(["bun", "run", "build"], {
    cwd: SUBMODULE_DIR,
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    throw new Error(`vendor/key2pdf 'bun run build' failed with exit code ${exitCode}`);
  }
}

async function buildSubmoduleBundle(): Promise<void> {
  if (!(await exists(PACKAGE_JSON))) {
    console.error(`[sync_key2pdf] Missing submodule build inputs under: ${SUBMODULE_DIR}`);
    console.error("[sync_key2pdf] Run 'git submodule update --init --recursive' first.");
    process.exit(1);
  }
  await buildWithSubmoduleBunScript();
}

async function filesEqual(pathA: string, pathB: string): Promise<boolean> {
  if (!(await exists(pathA)) || !(await exists(pathB))) return false;
  const [bufA, bufB] = await Promise.all([readFile(pathA), readFile(pathB)]);
  return bufA.length === bufB.length && bufA.equals(bufB);
}

async function main(): Promise<void> {
  const isCheck = process.argv.slice(2).includes("--check");
  await buildSubmoduleBundle();

  if (isCheck) {
    if (!(await filesEqual(SRC_BUNDLE, DST_BUNDLE))) {
      console.error(`[sync_key2pdf] Out of sync: ${DST_BUNDLE} differs from built ${SRC_BUNDLE}`);
      console.error("[sync_key2pdf] Run 'bun run sync:key2pdf' and commit updated vendor files.");
      process.exit(1);
    }
    if (!(await filesEqual(SRC_NOTICE, DST_NOTICE))) {
      console.error(`[sync_key2pdf] Out of sync: ${DST_NOTICE} differs from ${SRC_NOTICE}`);
      console.error("[sync_key2pdf] Run 'bun run sync:key2pdf' and commit updated vendor files.");
      process.exit(1);
    }
    console.log("[sync_key2pdf] OK: vendor bundle matches built submodule bundle.");
    return;
  }

  await mkdir(VENDOR_DIR, { recursive: true });
  await copyFile(SRC_BUNDLE, DST_BUNDLE);
  await copyFile(SRC_NOTICE, DST_NOTICE);
  console.log("[sync_key2pdf] Built and synced key2pdf bundle from submodule.");
}

if (import.meta.main) {
  await main();
}
