// scripts/store_manifest.ts — Firefox 基準マニフェストから Chrome/Edge ストア用 MV3 マニフェストと SW エントリを生成

import { readFile, writeFile } from "node:fs/promises";
import type { ExtensionManifest } from "../src/types/config.ts";

/**
 * Firefox 基準の manifest.json から Chrome Web Store / Microsoft Edge Add-ons 向け manifest を生成する
 */
export function buildChromiumManifest(baseManifest: ExtensionManifest): ExtensionManifest {
  const cloned = structuredClone(baseManifest);
  delete cloned.browser_specific_settings;
  cloned.background = {
    service_worker: "background_sw.js",
  };
  return cloned;
}

/**
 * Firefox 基準の manifest.background.scripts から Chromium Service Worker 用 background_sw.js を生成する
 */
export function generateBackgroundSw(baseManifest: ExtensionManifest): string {
  const scripts = baseManifest.background?.scripts ?? [];
  const lines = scripts.map((script) => `  ${JSON.stringify(script)},`).join("\n");
  return `// background_sw.js — Chrome / Edge Manifest V3 Service Worker エントリポイント

importScripts(
${lines}
);
`;
}

if (import.meta.main) {
  const [inputPath, outputPath] = process.argv.slice(2);
  if (!inputPath || !outputPath) {
    console.error("Usage: bun scripts/store_manifest.ts <in> <out>");
    process.exit(1);
  }
  const raw = JSON.parse(await readFile(inputPath, "utf8")) as ExtensionManifest;
  const chromium = buildChromiumManifest(raw);
  await writeFile(outputPath, `${JSON.stringify(chromium, null, 2)}\n`, "utf8");
}
