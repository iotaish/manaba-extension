import { test } from "bun:test";
import assert from "node:assert/strict";
import { ZipReader } from "../src/shared/zip_reader.ts";
import { buildTestZip } from "./helpers/zip_builder.ts";

test("ZipReader: Stored / Deflate / Data Descriptor の各エントリを展開できる", async () => {
  const encoder = new TextEncoder();
  const samplePdf = encoder.encode("%PDF-1.4\n%sample keynote preview\n%%EOF");
  const sampleMeta = encoder.encode('{"version":"13.0"}');

  const archive = await buildTestZip([
    { name: "Index/Metadata.iwa", data: sampleMeta, deflate: true, dataDescriptor: true },
    { name: "QuickLook/Preview.pdf", data: samplePdf, deflate: true, dataDescriptor: true },
    { name: "preview.jpg", data: new Uint8Array([0xff, 0xd8, 0xff]), deflate: false },
  ]);

  const reader = new ZipReader(archive);
  assert.equal(reader.listEntries().length, 3);

  const pdfBytes = await reader.readEntry("quicklook/preview.pdf");
  assert.ok(pdfBytes instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(pdfBytes), new TextDecoder().decode(samplePdf));

  const missing = await reader.readEntry("nonexistent.txt");
  assert.equal(missing, null);
});

test("ZipReader: 不正なバイト列では明示的にエラーを投げる", () => {
  assert.throws(() => new ZipReader(new Uint8Array([1, 2, 3, 4])));
});
