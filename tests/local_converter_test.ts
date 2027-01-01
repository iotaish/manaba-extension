import { test } from "bun:test";
import assert from "node:assert/strict";
import { createRequestHandler } from "../converter/local_server.ts";

test("local_server: GET /health は稼働状態とエンジン名を返す", async () => {
  const handler = createRequestHandler(
    () => Promise.reject(new Error("unused")),
    () => Promise.resolve("keynote"),
  );

  const res = await handler(new Request("http://127.0.0.1:8787/health"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, { ok: true, engine: "keynote" });
});

test("local_server: OPTIONS /convert は CORS プリフライトを返す", async () => {
  const handler = createRequestHandler();
  const res = await handler(new Request("http://127.0.0.1:8787/convert", { method: "OPTIONS" }));
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
});

test("local_server: POST /convert (multipart/form-data) で変換結果の PDF を返す", async () => {
  const expectedPdf = new TextEncoder().encode("%PDF-1.4\n%converted");
  let receivedName = "";
  let receivedSize = 0;

  const handler = createRequestHandler((bytes, filename) => {
    receivedName = filename;
    receivedSize = bytes.length;
    return Promise.resolve({ pdfBytes: expectedPdf, engine: "soffice" });
  });

  const form = new FormData();
  form.append(
    "file",
    new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "10. API.key", {
      type: "application/vnd.apple.keynote",
    }),
  );

  const res = await handler(
    new Request("http://127.0.0.1:8787/convert", {
      method: "POST",
      body: form,
    }),
  );

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.equal(res.headers.get("x-converter-engine"), "soffice");
  assert.equal(receivedName, "10. API.key");
  assert.equal(receivedSize, 4);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), expectedPdf);
});

test("local_server: 空ボディの POST /convert は 400 を返す", async () => {
  const handler = createRequestHandler();
  const res = await handler(
    new Request("http://127.0.0.1:8787/convert", {
      method: "POST",
      body: new Uint8Array(0),
    }),
  );
  assert.equal(res.status, 400);
  const body = (await res.json()) as { ok: boolean; error: string };
  assert.equal(body.ok, false);
  assert.equal(body.error, "empty_file");
});
