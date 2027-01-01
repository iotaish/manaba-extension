import { test } from "bun:test";
import assert from "node:assert/strict";
import { IworkPdfRenderer, type IworkRenderResult } from "../src/shared/iwork_pdf_renderer.ts";
import { PdfBuilder } from "../src/shared/pdf_builder.ts";
import { buildTestZip } from "./helpers/zip_builder.ts";

interface CanvasOp {
  type: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rad?: number;
  argsLength?: number;
  text?: string;
  fillStyle?: string;
  font?: string;
}

function createMockCanvasClass(): { MockCanvas: typeof OffscreenCanvas; ops: CanvasOp[] } {
  const ops: CanvasOp[] = [];
  class MockCanvas {
    width: number;
    height: number;
    ops: CanvasOp[];

    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
      this.ops = ops;
    }

    getContext() {
      return {
        fillStyle: "#000000",
        strokeStyle: "#000000",
        lineWidth: 1,
        font: "16px sans-serif",
        textAlign: "left",
        textBaseline: "top",
        globalAlpha: 1,
        save() {},
        restore() {},
        scale() {},
        beginPath() {},
        closePath() {},
        moveTo(x: number, y: number) {
          ops.push({ type: "moveTo", x, y });
        },
        lineTo(x: number, y: number) {
          ops.push({ type: "lineTo", x, y });
        },
        translate(x: number, y: number) {
          ops.push({ type: "translate", x, y });
        },
        rotate(rad: number) {
          ops.push({ type: "rotate", rad });
        },
        rect(x: number, y: number, w: number, h: number) {
          ops.push({ type: "rect", x, y, w, h });
        },
        clip() {},
        roundRect() {},
        ellipse() {},
        arc() {},
        stroke() {},
        fill() {},
        fillRect() {},
        strokeRect() {},
        drawImage(...args: unknown[]) {
          ops.push({ type: "drawImage", argsLength: args.length });
        },
        fillText(text: string, x: number, y: number) {
          ops.push({ type: "fillText", text, x, y, fillStyle: this.fillStyle, font: this.font });
        },
        measureText(text: string) {
          return { width: String(text).length * 10 };
        },
      };
    }

    convertToBlob(): Promise<Blob> {
      const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
      return Promise.resolve(new Blob([fakeJpeg], { type: "image/jpeg" }));
    }
  }
  return { MockCanvas: MockCanvas as unknown as typeof OffscreenCanvas, ops };
}

test("PdfBuilder.buildFromJpegPages: マルチページ PDF 1.4 バイナリを生成できる", () => {
  assert.throws(() => PdfBuilder.buildFromJpegPages([]));

  const jpeg1 = new Uint8Array([0xff, 0xd8, 0x01, 0xff, 0xd9]);
  const jpeg2 = new Uint8Array([0xff, 0xd8, 0x02, 0xff, 0xd9]);
  const pdf = PdfBuilder.buildFromJpegPages([
    { jpegBytes: jpeg1, pixelWidth: 1440, pixelHeight: 810, pageWidthPt: 960, pageHeightPt: 540 },
    { jpegBytes: jpeg2, pixelWidth: 1440, pixelHeight: 810, pageWidthPt: 960, pageHeightPt: 540 },
  ]);

  const text = new TextDecoder("latin1").decode(pdf);
  assert.equal(text.startsWith("%PDF-1.4\n"), true);
  assert.equal(text.includes("/Type /Pages /Kids [3 0 R 6 0 R] /Count 2"), true);
  assert.equal(text.includes("/Filter /DCTDecode"), true);
  assert.equal(text.includes("xref\n0 9\n"), true);
  assert.equal(text.endsWith("%%EOF\n"), true);
});

test("IworkPdfRenderer.wrapTextLines: 日本語文字列と改行を指定幅で折り返せる", () => {
  const mockCtx = {
    measureText(str: string) {
      return { width: str.length * 10 } as TextMetrics;
    },
  };

  const lines = IworkPdfRenderer.wrapTextLines(mockCtx, "あいうえお\n123 456", 30);
  assert.deepEqual(lines, ["あいう", "えお", "123", "456"]);
});

test("IworkPdfRenderer.renderKeyToPdf: .iwa シーンを描画してマルチページ PDF を返す", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreenCanvas = globalThis.OffscreenCanvas;
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const { MockCanvas, ops } = createMockCanvasClass();

  const pdfPayload = new TextEncoder().encode("%PDF-1.3\nfake-embedded-object");
  const pngFallback = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const keyBytes = await buildTestZip([
    { name: "Data/pasted-image-15357.pdf", data: pdfPayload, deflate: false },
    { name: "Data/pasted-image-small-15358.png", data: pngFallback, deflate: false },
  ]);

  let bitmapCalledWithPng = false;
  globalThis.OffscreenCanvas = MockCanvas;
  globalThis.createImageBitmap = (async (blob: ImageBitmapSource) => {
    if (blob instanceof Blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (bytes[0] === 0x89 && bytes[1] === 0x50) {
        bitmapCalledWithPng = true;
      }
    }
    return {
      width: 100,
      height: 50,
      close() {},
    } as ImageBitmap;
  }) as typeof createImageBitmap;
  globalThis.ManabaExtIworkParser = {
    parseIworkDocument() {
      return Promise.resolve({
        kind: "key",
        scenes: [
          {
            id: "slide-1",
            width: 1920,
            height: 1080,
            objects: [
              { kind: "shape", shape: "rect", x: 10, y: 10, width: 100, height: 50, fill: "#eee" },
              {
                kind: "image",
                x: 20,
                y: 20,
                width: 200,
                height: 100,
                mimeType: "application/pdf",
                bytes: pdfPayload,
              },
              {
                kind: "chart",
                x: 300,
                y: 300,
                width: 400,
                height: 200,
                series: [{ name: "A", values: [10, 20] }],
                categories: ["X", "Y"],
              },
            ],
            tables: [
              {
                x: 50,
                y: 500,
                width: 400,
                height: 100,
                columnWidths: [200, 200],
                rowHeights: [50, 50],
                cells: [
                  [
                    { text: "H1", header: true },
                    { text: "H2", header: true },
                  ],
                  [{ text: "C1" }, { text: "C2" }],
                ],
              },
            ],
            blocks: [
              {
                x: 100,
                y: 100,
                width: 800,
                height: 120,
                fontSize: 40,
                paragraphs: [{ runs: [{ text: "タイトル\uFFFCテスト" }] }],
              },
            ],
          },
          {
            id: "slide-2",
            width: 1920,
            height: 1080,
            objects: [],
            tables: [],
            blocks: [
              {
                x: 100,
                y: 100,
                width: 800,
                height: 120,
                fontSize: 32,
                paragraphs: [{ bullet: true, runs: [{ text: "2枚目" }] }],
              },
            ],
          },
        ],
      });
    },
  };

  try {
    const result = await IworkPdfRenderer.renderKeyToPdf(keyBytes);
    assert.equal(result.ok, true);
    assert.equal(result.pageCount, 2);
    assert.equal(bitmapCalledWithPng, true);
    assert.ok(result.pdfBytes);
    const pdfText = new TextDecoder("latin1").decode(result.pdfBytes);
    assert.equal(pdfText.includes("/Count 2"), true);
    assert.equal(
      ops.some((op) => op.type === "fillText" && op.text === "タイトルテスト"),
      true,
    );
    assert.equal(
      ops.some((op) => op.type === "fillText" && op.text === "• 2枚目"),
      true,
    );
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
    globalThis.createImageBitmap = originalCreateImageBitmap;
  }
});

test("IworkPdfRenderer.renderKeyToPdf: パーサ失敗時と Canvas 非対応時は明確なエラー理由を返す", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreenCanvas = globalThis.OffscreenCanvas;

  try {
    globalThis.ManabaExtIworkParser = {
      parseIworkDocument() {
        return Promise.reject(new Error("corrupt iwa"));
      },
    };
    const failedParse = await IworkPdfRenderer.renderKeyToPdf(new Uint8Array([1, 2, 3]));
    assert.equal(failedParse.ok, false);
    assert.equal(failedParse.reason, "iwork_parse_failed:corrupt iwa");

    globalThis.OffscreenCanvas = undefined as unknown as typeof OffscreenCanvas;
    globalThis.ManabaExtIworkParser = {
      parseIworkDocument() {
        return Promise.resolve({
          kind: "key",
          scenes: [{ id: "1", width: 800, height: 600, blocks: [] }],
        });
      },
    };
    const noCanvas = await IworkPdfRenderer.renderKeyToPdf(new Uint8Array([1, 2, 3]));
    assert.equal(noCanvas.ok, false);
    assert.equal(noCanvas.reason, "canvas_unavailable");
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
  }
});

test("IworkPdfRenderer.renderKeyToPdf: Key2Pdf サブモジュールエンジン利用可能時は優先委譲する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalKey2Pdf = globalThis.Key2Pdf;

  let receivedOptions: { maxRenderWidth?: number; jpegQuality?: number } | undefined;
  globalThis.ManabaExtIworkParser = { __decodeRaw: () => Promise.resolve({}) };
  const delegatedResult: IworkRenderResult = {
    ok: true,
    pdfBytes: new TextEncoder().encode("%PDF-1.4\n"),
    pageCount: 3,
    source: "key2pdf-renderer",
  };
  globalThis.Key2Pdf = {
    Key2Pdf: {
      renderKeyToPdf(_bytes, opts) {
        receivedOptions = opts;
        return Promise.resolve(delegatedResult);
      },
    },
  };

  try {
    const res = await IworkPdfRenderer.renderKeyToPdf(new Uint8Array([1, 2, 3]));
    assert.equal(res.ok, true);
    assert.equal(res.pageCount, 3);
    assert.equal(res.source, "key2pdf-renderer");
    assert.equal(receivedOptions?.maxRenderWidth, 1920);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.Key2Pdf = originalKey2Pdf;
  }
});

test("IworkPdfRenderer.renderKeyToPdf: 負サイズの roundRect と OffscreenCanvas 失敗時の HTMLCanvas フォールバックに対応する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreenCanvas = globalThis.OffscreenCanvas;
  const originalDocument = globalThis.document;

  const sampleJpegBase64 = btoa(
    String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9),
  );

  // OffscreenCanvas 側が convertToBlob で失敗する環境（コンテンツスクリプト制約等）を模擬
  globalThis.OffscreenCanvas = class BrokenOffscreenCanvas {
    getContext() {
      return {
        save() {},
        restore() {},
        scale() {},
        fillRect() {},
      };
    }
    convertToBlob() {
      return Promise.reject(new Error("OffscreenCanvas disabled"));
    }
  } as unknown as typeof OffscreenCanvas;

  let htmlCanvasUsed = false;
  globalThis.document = {
    createElement: (tag: string) => {
      if (tag !== "canvas") return {};
      htmlCanvasUsed = true;
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          save() {},
          restore() {},
          scale() {},
          translate() {},
          rotate() {},
          beginPath() {},
          roundRect(_x: number, _y: number, _w: number, _h: number, r: number) {
            if (r < 0) throw new RangeError("Negative radius");
          },
          rect() {},
          fill() {},
          stroke() {},
          fillRect() {},
          strokeRect() {},
          measureText: (t: string) => ({ width: String(t).length * 10 }),
          fillText() {},
        }),
        toDataURL: () => `data:image/jpeg;base64,${sampleJpegBase64}`,
      };
    },
  } as unknown as Document;

  globalThis.ManabaExtIworkParser = {
    parseIworkDocument() {
      return Promise.resolve({
        kind: "key",
        scenes: [
          {
            id: "s1",
            width: 1280,
            height: 720,
            objects: [{ kind: "shape", x: 10, y: 10, width: -120, height: -40, angle: 0.25 }],
            tables: [],
            blocks: [],
          },
        ],
      });
    },
  };

  try {
    const res = await IworkPdfRenderer.renderKeyToPdf(new Uint8Array([1, 2, 3]));
    assert.equal(res.ok, true);
    assert.equal(res.pageCount, 1);
    assert.equal(htmlCanvasUsed, true);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
    if (originalDocument === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      globalThis.document = originalDocument;
    }
  }
});

test("IworkPdfRenderer.renderKeyToPdf: lineHeight正規化・自動サイズfallback配置・度数法回転・重複shape文字抑止を行う", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreenCanvas = globalThis.OffscreenCanvas;
  const { MockCanvas, ops } = createMockCanvasClass();

  globalThis.OffscreenCanvas = MockCanvas;
  globalThis.ManabaExtIworkParser = {
    parseIworkDocument() {
      return Promise.resolve({
        kind: "key",
        scenes: [
          {
            id: "slide-layout",
            width: 1920,
            height: 1080,
            objects: [
              { kind: "shape", x: 100, y: 200, width: 400, height: 0, angle: 180, text: "" },
              {
                id: "42",
                kind: "shape",
                x: 136,
                y: 240,
                width: 220,
                height: 96,
                angle: 0,
                text: "一覧",
              },
            ],
            tables: [],
            blocks: [
              {
                id: "text-title",
                x: 960,
                y: 540,
                width: 1920,
                height: 48,
                fontSize: 120,
                lineHeight: 0.7,
                align: "center",
                verticalAlign: "middle",
                color: "rgba(0, 0, 0, 1)",
                text: "API",
              },
              {
                id: "text-body",
                x: 80,
                y: 150,
                width: 1920,
                height: 48,
                fontSize: 40,
                lineHeight: 0.3,
                align: "left",
                verticalAlign: "top",
                color: "rgba(170, 170, 170, 1)",
                text: "1行目\n2行目\n3行目",
              },
              {
                id: "text-42",
                x: 136,
                y: 240,
                width: 220,
                height: 96,
                fontSize: 36,
                align: "center",
                verticalAlign: "middle",
                text: "一覧",
              },
            ],
          },
        ],
      });
    },
  };

  try {
    const res = await IworkPdfRenderer.renderKeyToPdf(new Uint8Array([1, 2, 3]));
    assert.equal(res.ok, true);

    // 1. 中央寄せ + 自動幅 fallback は block.x (=960) をアンカーにする
    const apiOp = ops.find((o) => o.type === "fillText" && o.text === "API");
    assert.ok(apiOp);
    assert.equal(apiOp.x, 960);
    assert.equal((apiOp.y ?? 0) < 540, true);

    // 2. lineHeight 0.3 は 1.25 (=50px) に正規化され、height=48 でクリップされない
    const line1 = ops.find((o) => o.type === "fillText" && o.text === "1行目");
    const line2 = ops.find((o) => o.type === "fillText" && o.text === "2行目");
    const line3 = ops.find((o) => o.type === "fillText" && o.text === "3行目");
    assert.ok(line1 && line2 && line3);
    assert.equal((line2.y ?? 0) - (line1.y ?? 0), 50);
    assert.equal((line3.y ?? 0) - (line2.y ?? 0), 50);
    assert.equal(line1.fillStyle, "rgba(77, 77, 77, 1)");
    assert.equal(
      ops.some((o) => o.type === "rect" && o.h === 48),
      false,
    );

    // 3. angle=180° はラジアン (-Math.PI) 変換され、1D 水平線は moveTo/lineTo で描画される
    const rotateOp = ops.find((o) => o.type === "rotate");
    assert.ok(rotateOp);
    assert.equal(Math.abs((rotateOp.rad ?? 0) - -Math.PI) < 1e-6, true);
    assert.equal(
      ops.some((o) => o.type === "moveTo" && o.x === 100 && o.y === 200),
      true,
    );
    assert.equal(
      ops.some((o) => o.type === "lineTo" && o.x === 500 && o.y === 200),
      true,
    );

    // 4. shape と block で同じ text ("一覧") を持つ場合は1度しか描画しない
    const duplicateTexts = ops.filter((o) => o.type === "fillText" && o.text === "一覧");
    assert.equal(duplicateTexts.length, 1);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
  }
});

test("IworkPdfRenderer.renderKeyToPdf: Key2Pdf サブモジュールエンジン利用可能時は優先委譲する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalKey2Pdf = globalThis.Key2Pdf;

  let receivedOptions: { maxRenderWidth?: number; jpegQuality?: number } | undefined;
  globalThis.ManabaExtIworkParser = { __decodeRaw: () => Promise.resolve({}) };
  const delegatedResult: IworkRenderResult = {
    ok: true,
    pdfBytes: new TextEncoder().encode("%PDF-1.4\n"),
    pageCount: 3,
    source: "key2pdf-renderer",
  };
  globalThis.Key2Pdf = {
    Key2Pdf: {
      renderKeyToPdf(_bytes, opts) {
        receivedOptions = opts;
        return Promise.resolve(delegatedResult);
      },
    },
  };

  try {
    const res = await IworkPdfRenderer.renderKeyToPdf(new Uint8Array([1, 2, 3]));
    assert.equal(res.ok, true);
    assert.equal(res.pageCount, 3);
    assert.equal(res.source, "key2pdf-renderer");
    assert.equal(receivedOptions?.maxRenderWidth, 1920);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.Key2Pdf = originalKey2Pdf;
  }
});
