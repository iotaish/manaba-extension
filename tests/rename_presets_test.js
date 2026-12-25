globalThis.__MANABA_EXT_TEST__ = true;

import assert from "node:assert/strict";
import "../source_code/shared/filename_utils.js";
import "../source_code/shared/rename_presets.js";

const { RenamePresets } = globalThis.ManabaExt;

Deno.test("RenamePresets.extractExpectedExtensions: 文脈語と組み合わせて提出指定の拡張子を抽出する", () => {
  assert.deepEqual(
    RenamePresets.extractExpectedExtensions("pdfファイルで提出してください"),
    [".pdf"],
  );
  assert.deepEqual(
    RenamePresets.extractExpectedExtensions("Word(.docx)またはPDF形式"),
    [".docx", ".pdf"],
  );
  assert.deepEqual(RenamePresets.extractExpectedExtensions(".zipで提出"), [".zip"]);
  assert.deepEqual(
    RenamePresets.extractExpectedExtensions("docxまたはpdf形式で提出すること"),
    [".docx", ".pdf"],
  );
  assert.deepEqual(
    RenamePresets.extractExpectedExtensions("提出は .zip と .txt のみ"),
    [".zip", ".txt"],
  );
  assert.deepEqual(
    RenamePresets.extractExpectedExtensions("提出してください。形式はPDFです。"),
    [".pdf"],
  );
});

Deno.test("RenamePresets.extractExpectedExtensions: 重複・大文字を正規化する", () => {
  assert.deepEqual(
    RenamePresets.extractExpectedExtensions("PDFとPDF形式で提出"),
    [".pdf"],
  );
  assert.deepEqual(
    RenamePresets.extractExpectedExtensions("PDFファイルとpdf形式の両方で提出"),
    [".pdf"],
  );
});

Deno.test("RenamePresets.extractExpectedExtensions: 文脈語のない拡張子らしき文字列は拾わない", () => {
  assert.deepEqual(RenamePresets.extractExpectedExtensions("example.com"), []);
  assert.deepEqual(RenamePresets.extractExpectedExtensions("詳しくはexample.pdfを参照"), []);
  assert.deepEqual(
    RenamePresets.extractExpectedExtensions("ファイルをアップロードしてください"),
    [],
  );
  assert.deepEqual(RenamePresets.extractExpectedExtensions("来週の火曜日に提出してください"), []);
  assert.deepEqual(RenamePresets.extractExpectedExtensions("3.14は円周率です"), []);
  assert.deepEqual(RenamePresets.extractExpectedExtensions(""), []);
  assert.deepEqual(RenamePresets.extractExpectedExtensions(null), []);
});

Deno.test("RenamePresets.checkExtensionMismatch: 拡張子の不一致を検知する", () => {
  assert.deepEqual(RenamePresets.checkExtensionMismatch("report.pdf", [".pdf"]), {
    mismatch: false,
    currentExt: ".pdf",
    expectedExts: [".pdf"],
  });
  assert.deepEqual(RenamePresets.checkExtensionMismatch("report.docx", [".pdf"]), {
    mismatch: true,
    currentExt: ".docx",
    expectedExts: [".pdf"],
  });
  assert.deepEqual(RenamePresets.checkExtensionMismatch("noext", [".pdf"]), {
    mismatch: true,
    currentExt: "",
    expectedExts: [".pdf"],
  });
});

Deno.test("RenamePresets.checkExtensionMismatch: .jpeg/.jpg は同義扱いし期待値が空なら不一致にしない", () => {
  assert.equal(RenamePresets.checkExtensionMismatch("photo.jpeg", [".jpg"]).mismatch, false);
  assert.equal(RenamePresets.checkExtensionMismatch("photo.jpg", [".jpeg"]).mismatch, false);
  assert.deepEqual(RenamePresets.checkExtensionMismatch("report.pdf", []), {
    mismatch: false,
    currentExt: ".pdf",
    expectedExts: [],
  });
  // 大文字・ドットなしの期待値も正規化される
  assert.deepEqual(RenamePresets.checkExtensionMismatch("REPORT.PDF", ["pdf"]), {
    mismatch: false,
    currentExt: ".pdf",
    expectedExts: [".pdf"],
  });
});

Deno.test("RenamePresets.expandTemplate: プレースホルダを展開する", () => {
  const now = new Date(2026, 0, 2, 3, 4, 5);
  assert.equal(
    RenamePresets.expandTemplate("{date}_{stem}{ext}", { stem: "report", ext: ".pdf", now }),
    "20260102_report.pdf",
  );
  assert.equal(
    RenamePresets.expandTemplate("{datetime}_{title}{ext}", { title: "第1回", ext: ".pdf", now }),
    "20260102_0304_第1回.pdf",
  );
  assert.equal(
    RenamePresets.expandTemplate("{course}_{title}{ext}", {
      course: "数学",
      title: "第1回",
      ext: ".pdf",
      now,
    }),
    "数学_第1回.pdf",
  );
  assert.equal(
    RenamePresets.expandTemplate("{studentId}_{name}{ext}", {
      studentId: "1234",
      name: "山田",
      ext: ".pdf",
      now,
    }),
    "1234_山田.pdf",
  );
});

Deno.test("RenamePresets.expandTemplate: filename から stem/ext を導出し日時文字列を上書きできる", () => {
  const now = new Date(2026, 0, 2, 3, 4, 5);
  assert.equal(
    RenamePresets.expandTemplate("{date}_{stem}{ext}", { filename: "report.pdf", now }),
    "20260102_report.pdf",
  );
  assert.equal(RenamePresets.expandTemplate("{date}", { date: "20251231" }), "20251231");
  assert.equal(
    RenamePresets.expandTemplate("{datetime}", { datetime: "20251231_2359" }),
    "20251231_2359",
  );
});

Deno.test("RenamePresets.expandTemplate: FilenameUtils でサニタイズし未知のプレースホルダは残す", () => {
  const now = new Date(2026, 0, 2, 3, 4, 5);
  // 禁止文字「/」は「_」に置換される
  assert.equal(
    RenamePresets.expandTemplate("{title}{ext}", { title: "第1回/提出", ext: ".pdf", now }),
    "第1回_提出.pdf",
  );
  // 値のないプレースホルダは空文字に展開される
  assert.equal(
    RenamePresets.expandTemplate("{course}_{stem}{ext}", { stem: "report", ext: ".pdf", now }),
    "_report.pdf",
  );
  // 未知のプレースホルダはそのまま残る
  assert.equal(
    RenamePresets.expandTemplate("{unknown}_{stem}", { stem: "a", now }),
    "{unknown}_a",
  );
});

Deno.test("RenamePresets.recordHistory: 重複を先頭へ移動・上限適用・元配列を破壊しない", () => {
  const original = ["a", "b", "c"];
  const next = RenamePresets.recordHistory(original, "b");
  assert.deepEqual(next, ["b", "a", "c"]);
  assert.deepEqual(original, ["a", "b", "c"]);

  assert.deepEqual(RenamePresets.recordHistory(["a", "b"], "c", 2), ["c", "a"]);
  assert.deepEqual(RenamePresets.recordHistory(["a", "", "b"], "c"), ["c", "a", "b"]);
  assert.deepEqual(RenamePresets.recordHistory(["a"], ""), ["a"]);
  assert.deepEqual(RenamePresets.recordHistory(null, "x"), ["x"]);
  assert.deepEqual(RenamePresets.recordHistory(["a", "a", "b"], "c"), ["c", "a", "b"]);
  assert.deepEqual(
    RenamePresets.recordHistory(["1", "2", "3", "4", "5", "6", "7", "8"], "9"),
    ["9", "1", "2", "3", "4", "5", "6", "7"],
  );
});

Deno.test("RenamePresets.getDefaultPresets: 汎用プリセットを呼び出し毎に新しい配列で返す", () => {
  const presets = RenamePresets.getDefaultPresets();
  assert.equal(presets.length, 3);
  assert.deepEqual(presets[0], { label: "日付＋元ファイル名", pattern: "{date}_{stem}{ext}" });
  assert.deepEqual(presets[1], { label: "課題名＋日付", pattern: "{title}_{date}{ext}" });
  assert.deepEqual(presets[2], { label: "コース＋課題名", pattern: "{course}_{title}{ext}" });
  presets.push({ label: "x", pattern: "y" });
  assert.equal(RenamePresets.getDefaultPresets().length, 3);
});
