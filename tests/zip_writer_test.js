import assert from "node:assert/strict";

globalThis.__MANABA_EXT_TEST__ = true;
await import("../source_code/shared/zip_reader.js");
await import("../source_code/shared/zip_writer.js");

const { ZipReader, ZipWriter } = globalThis.ManabaExt;

Deno.test("ZipWriter.crc32: IEEE 802.3 の既知の検査値と一致する", () => {
  const encoder = new TextEncoder();
  // CRC-32("123456789") = 0xCBF43926（規格上のチェック値）
  assert.equal(ZipWriter.crc32(encoder.encode("123456789")), 0xcbf43926);
  assert.equal(ZipWriter.crc32(new Uint8Array(0)), 0);
});

Deno.test("ZipWriter.sanitizeEntryName: パストラバーサル・先頭スラッシュ・バックスラッシュ・制御文字を除去する", () => {
  assert.equal(ZipWriter.sanitizeEntryName("../etc/passwd"), "etc/passwd");
  assert.equal(ZipWriter.sanitizeEntryName("../../secret.txt"), "secret.txt");
  assert.equal(ZipWriter.sanitizeEntryName("/absolute/path.txt"), "absolute/path.txt");
  assert.equal(ZipWriter.sanitizeEntryName("dir\\sub\\file.txt"), "dir/sub/file.txt");
  assert.equal(ZipWriter.sanitizeEntryName("a/./b/../c.txt"), "a/b/c.txt");
  assert.equal(ZipWriter.sanitizeEntryName("bad\u0000name\u001f.txt"), "badname.txt");
  assert.equal(ZipWriter.sanitizeEntryName(".."), "");
  assert.equal(ZipWriter.sanitizeEntryName("第1回/資料 一覧.txt"), "第1回/資料 一覧.txt");
});

Deno.test("ZipWriter.deduplicateName: 重複時に連番を付与して一意化する", () => {
  const used = new Set();
  assert.equal(ZipWriter.deduplicateName("file.txt", used), "file.txt");
  assert.equal(ZipWriter.deduplicateName("file.txt", used), "file (2).txt");
  assert.equal(ZipWriter.deduplicateName("file.txt", used), "file (3).txt");
  assert.equal(ZipWriter.deduplicateName("dir/file.txt", used), "dir/file.txt");
  assert.equal(ZipWriter.deduplicateName("dir/file.txt", used), "dir/file (2).txt");
  assert.equal(ZipWriter.deduplicateName("noext", used), "noext");
  assert.equal(ZipWriter.deduplicateName("noext", used), "noext (2)");
  assert.equal(ZipWriter.deduplicateName(".hidden", used), ".hidden");
  assert.equal(ZipWriter.deduplicateName(".hidden", used), ".hidden (2)");
});

Deno.test("ZipWriter.build: 既存 ZipReader でラウンドトリップ展開がバイト完全一致する（Stored / Deflate / 日本語名）", async () => {
  const encoder = new TextEncoder();
  const repetitive = encoder.encode("manaba-extension zip roundtrip\n".repeat(200));
  const tiny = new Uint8Array([1, 2, 3]);
  const japanese = encoder.encode("日本語のコンテンツです。\n2行目。");

  const archive = await ZipWriter.build([
    { name: "第1回/資料 一覧.txt", data: japanese },
    { name: "repetitive.log", data: repetitive },
    { name: "tiny.bin", data: tiny },
  ]);

  const reader = new ZipReader(archive);
  const entries = reader.listEntries();
  assert.equal(entries.length, 3);

  // UTF-8 フラグ（0x0800）がローカルヘッダに立っていること
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint16(6, true) & 0x0800, 0x0800);

  // 繰り返しデータは Deflate、小さいデータは Stored が採用されること
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  assert.equal(byName.get("repetitive.log").compressionMethod, 8);
  assert.equal(byName.get("tiny.bin").compressionMethod, 0);

  assert.deepEqual(await reader.readEntry("第1回/資料 一覧.txt"), japanese);
  assert.deepEqual(await reader.readEntry("repetitive.log"), repetitive);
  assert.deepEqual(await reader.readEntry("tiny.bin"), tiny);
});

Deno.test("ZipWriter.build: compress:false では全エントリが Stored になる", async () => {
  const encoder = new TextEncoder();
  const data = encoder.encode("compressible ".repeat(100));
  const archive = await ZipWriter.build([{ name: "a.txt", data }], { compress: false });
  const reader = new ZipReader(archive);
  assert.equal(reader.listEntries()[0].compressionMethod, 0);
  assert.deepEqual(await reader.readEntry("a.txt"), data);
});

Deno.test("ZipWriter.build: 危険なエントリ名の無害化と重複名の自動リネームが ZIP 内に反映される", async () => {
  const encoder = new TextEncoder();
  const archive = await ZipWriter.build([
    { name: "../../evil.txt", data: encoder.encode("one") },
    { name: "/abs.txt", data: encoder.encode("two") },
    { name: "evil.txt", data: encoder.encode("three") },
    { name: "evil.txt", data: encoder.encode("four") },
  ]);

  const reader = new ZipReader(archive);
  const names = reader.listEntries().map((entry) => entry.name);
  assert.deepEqual(names, ["evil.txt", "abs.txt", "evil (2).txt", "evil (3).txt"]);
  assert.deepEqual(await reader.readEntry("evil.txt"), encoder.encode("one"));
  assert.deepEqual(await reader.readEntry("evil (2).txt"), encoder.encode("three"));
  assert.deepEqual(await reader.readEntry("evil (3).txt"), encoder.encode("four"));
});
