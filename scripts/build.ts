// scripts/build.ts — src/ の ESM TypeScript を Bun.build で dist/firefox と dist/chromium へビルドする

import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionManifest } from "../src/types/config.ts";
import { buildChromiumManifest, generateBackgroundSw } from "./store_manifest.ts";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(SCRIPT_DIR, "..");
const SRC_DIR = join(ROOT_DIR, "src");
const DIST_DIR = join(ROOT_DIR, "dist");
const FIREFOX_DIR = join(DIST_DIR, "firefox");
const CHROMIUM_DIR = join(DIST_DIR, "chromium");

interface BundleTarget {
  entry: string;
  outDir: string;
  outName: string;
}

const BUNDLE_TARGETS: BundleTarget[] = [
  { entry: join(SRC_DIR, "background.ts"), outDir: ".", outName: "background.js" },
  { entry: join(SRC_DIR, "content.ts"), outDir: ".", outName: "content.js" },
  { entry: join(SRC_DIR, "popup", "popup.ts"), outDir: "popup", outName: "popup.js" },
];

const STATIC_COPY_PATHS = [
  "config.json",
  "icons",
  "vendor",
  join("content", "content.css"),
  join("content", "ui.html"),
  join("popup", "popup.html"),
  join("popup", "popup.css"),
];

async function bundleEntry(target: BundleTarget, baseDir: string): Promise<void> {
  const outputDir = join(baseDir, target.outDir);
  await mkdir(outputDir, { recursive: true });
  const result = await Bun.build({
    entrypoints: [target.entry],
    outdir: outputDir,
    naming: target.outName,
    target: "browser",
    format: "iife",
    minify: false,
    splitting: false,
  });
  if (!result.success) {
    const details = result.logs.map((log) => String(log)).join("\n");
    throw new Error(`Bun.build failed for ${target.entry}:\n${details}`);
  }
}

async function copyStaticAssets(baseDir: string): Promise<void> {
  for (const rel of STATIC_COPY_PATHS) {
    const srcPath = join(SRC_DIR, rel);
    const dstPath = join(baseDir, rel);
    await mkdir(dirname(dstPath), { recursive: true });
    await cp(srcPath, dstPath, { recursive: true });
  }
}

export async function buildExtension(): Promise<{
  firefoxDir: string;
  chromiumDir: string;
  manifest: ExtensionManifest;
}> {
  await rm(FIREFOX_DIR, { recursive: true, force: true });
  await rm(CHROMIUM_DIR, { recursive: true, force: true });
  await mkdir(FIREFOX_DIR, { recursive: true });
  await mkdir(CHROMIUM_DIR, { recursive: true });

  const manifest = JSON.parse(
    await readFile(join(SRC_DIR, "manifest.json"), "utf8"),
  ) as ExtensionManifest;

  for (const target of BUNDLE_TARGETS) {
    await bundleEntry(target, FIREFOX_DIR);
  }
  await copyStaticAssets(FIREFOX_DIR);
  await writeFile(
    join(FIREFOX_DIR, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  // Chromium ビルドへ同一の静的資産とバンドルを複製し、MV3 Service Worker 用マニフェストを生成する
  await cp(FIREFOX_DIR, CHROMIUM_DIR, { recursive: true });
  const chromiumManifest = buildChromiumManifest(manifest);
  await writeFile(
    join(CHROMIUM_DIR, "manifest.json"),
    `${JSON.stringify(chromiumManifest, null, 2)}\n`,
    "utf8",
  );
  await writeFile(join(CHROMIUM_DIR, "background_sw.js"), generateBackgroundSw(manifest), "utf8");

  return { firefoxDir: FIREFOX_DIR, chromiumDir: CHROMIUM_DIR, manifest };
}

if (import.meta.main) {
  const { manifest } = await buildExtension();
  console.log(
    `[build] Built manaba-extension v${manifest.version} -> dist/firefox & dist/chromium`,
  );
}
