import { test } from "bun:test";
import assert from "node:assert/strict";
import { FilenameUtils } from "../src/shared/filename_utils.ts";

test("FilenameUtils.splitExtension: 拡張子とベース名を正しく分離する", () => {
  assert.deepEqual(FilenameUtils.splitExtension("report_01.pdf"), {
    stem: "report_01",
    ext: ".pdf",
  });
  assert.deepEqual(FilenameUtils.splitExtension("archive.tar.gz"), {
    stem: "archive.tar",
    ext: ".gz",
  });
  assert.deepEqual(FilenameUtils.splitExtension("noext"), {
    stem: "noext",
    ext: "",
  });
});

test("FilenameUtils.sanitizeFilename: 禁止文字・末尾ドット・予約名を正規化し拡張子を補完する", () => {
  const res1 = FilenameUtils.sanitizeFilename('課題:提出/1?*"<>|', ".pdf");
  assert.equal(res1.filename, "課題_提出_1______.pdf");
  assert.equal(res1.changed, true);

  const res2 = FilenameUtils.sanitizeFilename("CON", ".txt");
  assert.equal(res2.filename, "_CON.txt");

  const res3 = FilenameUtils.sanitizeFilename("report.docx", ".pdf");
  assert.equal(res3.filename, "report.docx");
  assert.equal(res3.changed, false);
});

test("FilenameUtils.toPdfFilename: .key を .pdf に変換する", () => {
  assert.equal(FilenameUtils.toPdfFilename("第1回講義.key"), "第1回講義.pdf");
  assert.equal(FilenameUtils.toPdfFilename("SLIDES.KEY"), "SLIDES.pdf");
  assert.equal(FilenameUtils.toPdfFilename("already.pdf"), "already.pdf");
});

test("FilenameUtils.extractFilenameFromContentDisposition: UTF-8・RFC2231継続形式・通常filenameを抽出する", () => {
  assert.equal(
    FilenameUtils.extractFilenameFromContentDisposition(
      "attachment; filename=\"slide.key\"; filename*=UTF-8''%E8%AC%9B%E7%BE%A9.key",
    ),
    "講義.key",
  );
  assert.equal(
    FilenameUtils.extractFilenameFromContentDisposition(
      "attachment;  filename*0*=utf-8''10.%20API.key",
    ),
    "10. API.key",
  );
  assert.equal(
    FilenameUtils.extractFilenameFromContentDisposition(
      "attachment; filename*0*=utf-8''%E8%AC%9B; filename*1*=%E7%BE%A9.key",
    ),
    "講義.key",
  );
  assert.equal(
    FilenameUtils.extractFilenameFromContentDisposition('attachment; filename="deck.key"'),
    "deck.key",
  );
});

test("FilenameUtils.isKeyFileNameOrUrl: クエリ付き URL やファイル名を正しく判定する", () => {
  assert.equal(FilenameUtils.isKeyFileNameOrUrl("https://cit.manaba.jp/files/a.key?dl=1"), true);
  assert.equal(FilenameUtils.isKeyFileNameOrUrl("https://cit.manaba.jp/files/a.pdf"), false);
});

test("FilenameUtils.isPdfFileNameOrUrl: クエリ付き URL や大文字拡張子を正しく判定する", () => {
  assert.equal(
    FilenameUtils.isPdfFileNameOrUrl(
      "https://cit.manaba.jp/ct/course_1671612_news_1945572__2417063741/seat.pdf?view=full",
    ),
    true,
  );
  assert.equal(FilenameUtils.isPdfFileNameOrUrl("HANDOUT.PDF"), true);
  assert.equal(FilenameUtils.isPdfFileNameOrUrl("https://cit.manaba.jp/files/a.key"), false);
  assert.equal(FilenameUtils.isPdfFileNameOrUrl(""), false);
});
