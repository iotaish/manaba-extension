import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { NameValidator } from "../src/shared/name_validator.ts";
import type { ExtensionConfig } from "../src/types/config.ts";

const configText = await readFile(new URL("../src/config.json", import.meta.url), "utf8");
const config = JSON.parse(configText) as ExtensionConfig;
const messages = config.ui?.validation ?? {};

test("NameValidator: 空入力はエラーを返し無効とする", () => {
  const res = NameValidator.validate("   ", "main.pdf", messages);
  assert.equal(res.valid, false);
  assert.equal(res.errors.length, 1);
});

test("NameValidator: 拡張子変更・空白・全角・禁止文字に対して警告を出す", () => {
  const res = NameValidator.validate("report １?.txt", "main.pdf", messages);
  assert.equal(res.valid, true);
  assert.equal(res.sanitized, "report １_.txt");
  assert.equal(res.changed, true);
  assert.equal(res.warnings.length, 4);
});

test("NameValidator: 問題のないファイル名は警告ゼロで通す", () => {
  const res = NameValidator.validate("26G1012_report.pdf", "main.pdf", messages);
  assert.equal(res.valid, true);
  assert.equal(res.sanitized, "26G1012_report.pdf");
  assert.equal(res.warnings.length, 0);
});
