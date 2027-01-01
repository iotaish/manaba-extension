import { test } from "bun:test";
import assert from "node:assert/strict";
import { KeynoteConverter } from "../src/shared/key_converter.ts";
import { buildTestZip } from "./helpers/zip_builder.ts";

test("KeynoteConverter: .key 内の QuickLook/Preview.pdf をローカルで抽出できる", async () => {
  const expectedPdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF");
  const keyBytes = await buildTestZip([
    { name: "Index/Slide.iwa", data: new Uint8Array([1, 2, 3]), deflate: true },
    { name: "QuickLook/Preview.pdf", data: expectedPdf, deflate: true, dataDescriptor: true },
  ]);

  const converter = new KeynoteConverter();
  const result = await converter.convert(keyBytes, { filename: "lecture.key" });

  assert.equal(result.ok, true);
  assert.equal(result.source, "embedded-preview");
  assert.deepEqual(result.pdfBytes, expectedPdf);
});

test("KeynoteConverter: 内蔵 PDF が無くエンドポイント未設定時は明確な理由を返す", async () => {
  const keyBytes = await buildTestZip([
    { name: "Index/Slide.iwa", data: new Uint8Array([1, 2, 3]), deflate: true },
    { name: "preview.jpg", data: new Uint8Array([0xff, 0xd8, 0xff]), deflate: false },
  ]);

  const converter = new KeynoteConverter({ iworkPdfRenderer: null });
  const result = await converter.convert(keyBytes, { filename: "modern.key" });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "embedded_preview_not_found");
});

test("KeynoteConverter: 内蔵 PDF 不在でも変換エンドポイント指定時はエンドポイント経由で PDF 化する", async () => {
  const keyBytes = await buildTestZip([
    { name: "Index/Slide.iwa", data: new Uint8Array([9, 8, 7]), deflate: true },
  ]);
  const endpointPdf = new TextEncoder().encode("%PDF-1.4\n%from endpoint");

  let capturedUrl = "";
  let capturedMethod = "";
  const fetchImpl = (url: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(url);
    capturedMethod = init?.method ?? "";
    return Promise.resolve(
      new Response(endpointPdf, {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
  };

  const converter = new KeynoteConverter({ fetchImpl });

  const result = await converter.convert(keyBytes, {
    filename: "modern.key",
    converterEndpointUrl: "http://localhost:8787/convert",
  });

  assert.equal(capturedUrl, "http://localhost:8787/convert");
  assert.equal(capturedMethod, "POST");
  assert.equal(result.ok, true);
  assert.equal(result.source, "endpoint");
  assert.deepEqual(result.pdfBytes, endpointPdf);
});

test("KeynoteConverter.isValidEndpointUrl: http/https と空文字のみ許可する", () => {
  assert.equal(KeynoteConverter.isValidEndpointUrl(""), true);
  assert.equal(KeynoteConverter.isValidEndpointUrl("http://localhost:8787/convert"), true);
  assert.equal(KeynoteConverter.isValidEndpointUrl("https://convert.example.workers.dev"), true);
  assert.equal(KeynoteConverter.isValidEndpointUrl("ftp://example.com"), false);
  assert.equal(KeynoteConverter.isValidEndpointUrl("not-a-url"), false);
});

test("KeynoteConverter: 内蔵 PDF 不在かつエンドポイント未設定時は内蔵 .iwa レンダラへフォールバックする", async () => {
  const keyBytes = await buildTestZip([
    { name: "Index/Slide.iwa", data: new Uint8Array([1, 2, 3]), deflate: true },
  ]);
  const renderedPdf = new TextEncoder().encode("%PDF-1.4\n%from iwork renderer");
  const converter = new KeynoteConverter({
    iworkPdfRenderer: {
      renderKeyToPdf() {
        return Promise.resolve({ ok: true, pdfBytes: renderedPdf, pageCount: 3 });
      },
    },
  });

  const result = await converter.convert(keyBytes, { filename: "10. API.key" });

  assert.equal(result.ok, true);
  assert.equal(result.source, "iwork-renderer");
  assert.equal(result.pageCount, 3);
  assert.deepEqual(result.pdfBytes, renderedPdf);
});

test("KeynoteConverter: エンドポイント失敗時も内蔵 .iwa レンダラで救済変換できる", async () => {
  const keyBytes = await buildTestZip([
    { name: "Index/Slide.iwa", data: new Uint8Array([1, 2, 3]), deflate: true },
  ]);
  const renderedPdf = new TextEncoder().encode("%PDF-1.4\n%fallback iwork");
  const fetchImpl = () => Promise.resolve(new Response("server down", { status: 503 }));

  const converter = new KeynoteConverter({
    fetchImpl,
    iworkPdfRenderer: {
      renderKeyToPdf() {
        return Promise.resolve({ ok: true, pdfBytes: renderedPdf, pageCount: 1 });
      },
    },
  });

  const result = await converter.convert(keyBytes, {
    filename: "10. API.key",
    converterEndpointUrl: "http://localhost:8787/convert",
  });

  assert.equal(result.ok, true);
  assert.equal(result.source, "iwork-renderer");
  assert.deepEqual(result.pdfBytes, renderedPdf);
});
