import { test } from "bun:test";
import assert from "node:assert/strict";
import { ManabaMaterialBulkDownloader } from "../src/content/material_bulk_downloader.ts";
import { ZipReader } from "../src/shared/zip_reader.ts";
import type { BackgroundRequestMessage } from "../src/types/messages.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface MockEl {
  tagName: string;
  dataset: Record<string, string | undefined>;
  children: MockEl[];
  parentElement: MockEl | null;
  textContent: string;
  value: string;
  disabled: boolean;
  removed: boolean;
  clicked: number;
  inserted: MockEl[];
  href: string;
  download: string;
  readonly firstChild: MockEl | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, fn: (event: { type: string }) => unknown): void;
  dispatchEvent(event: { type: string }): Promise<void>;
  appendChild(child: MockEl): MockEl;
  insertAdjacentElement(_position: string, element: MockEl): MockEl;
  querySelector(): MockEl | null;
  querySelectorAll(): MockEl[];
  click(): void;
  remove(): void;
}

function makeEl(tagName = "div"): MockEl {
  const listeners = new Map<string, Array<(event: { type: string }) => unknown>>();
  const attrs = new Map<string, string>();
  return {
    tagName: tagName.toUpperCase(),
    dataset: {},
    children: [],
    parentElement: null,
    textContent: "",
    value: "",
    disabled: false,
    removed: false,
    clicked: 0,
    inserted: [],
    href: "",
    download: "",
    get firstChild() {
      return this.children[0] ?? null;
    },
    getAttribute(name) {
      return attrs.has(name) ? (attrs.get(name) ?? null) : null;
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    async dispatchEvent(event) {
      for (const fn of listeners.get(event.type) ?? []) {
        await fn(event);
      }
    },
    appendChild(child) {
      this.children.push(child);
      child.parentElement = this;
      return child;
    },
    insertAdjacentElement(_position, element) {
      this.inserted.push(element);
      return element;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    click() {
      this.clicked++;
    },
    remove() {
      this.removed = true;
    },
  };
}

function makeAnchor(href: string, text: string, extraAttrs: Record<string, string> = {}): MockEl {
  const el = makeEl("a");
  el.textContent = text;
  el.getAttribute = (name) => {
    if (name === "href") return href;
    if (name in extraAttrs) return extraAttrs[name];
    return null;
  };
  return el;
}

function makeDoc({
  attachmentAnchors = [],
  pageAnchors = [],
  header = null,
  table = null,
}: {
  attachmentAnchors?: MockEl[];
  pageAnchors?: MockEl[];
  header?: MockEl | null;
  table?: MockEl | null;
} = {}) {
  return {
    body: makeEl("body"),
    header,
    table,
    querySelector(selector: string) {
      if (selector === ".contentsheader") return header;
      if (selector === "table.contentslist") return table;
      return null;
    },
    querySelectorAll(selector: string) {
      if (selector === ManabaMaterialBulkDownloader.ATTACHMENT_SELECTOR) {
        return attachmentAnchors;
      }
      if (selector === ManabaMaterialBulkDownloader.PAGE_LINK_SELECTOR) return pageAnchors;
      return [];
    },
    createElement(tagName: string) {
      return makeEl(tagName);
    },
  };
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function readZipEntries(bytesBase64: string): Promise<Map<string, Uint8Array>> {
  const reader = new ZipReader(base64ToBytes(bytesBase64));
  const entries = new Map<string, Uint8Array>();
  for (const entry of reader.listEntries()) {
    const data = await reader.readEntry(entry.name);
    if (data) entries.set(entry.name, data);
  }
  return entries;
}

function decodeEntry(entries: Map<string, Uint8Array>, key: string): string {
  const data = entries.get(key);
  assert.ok(data, `Missing ZIP entry: ${key}`);
  return decoder.decode(data);
}

const PAGE_HTML = (title: string, links: string) => `
<html><body>
<div class="contentsheader"><h1 class="contents"><a href="page_x">${title}</a></h1></div>
<div class="articlebody">
${links}
</div>
</body></html>
`;

test("ManabaMaterialBulkDownloader: 個別ページの添付を重複排除して ZIP 保存する", async () => {
  const pdfBytes = encoder.encode("%PDF-1.4 sample");
  const textBytes = encoder.encode("hello manaba");
  const anchors = [
    makeAnchor("page_10c600_1/slides.pdf?view=full", "slides.pdf"),
    makeAnchor("page_10c600_2/notes.txt?view=full", "notes.txt"),
    makeAnchor("page_10c600_1/slides.pdf?view=full", "slides.pdf"), // 重複 URL
  ];
  const header = makeEl("div");
  const doc = makeDoc({ attachmentAnchors: anchors, header });
  const sentMessages: BackgroundRequestMessage[] = [];
  const progressTexts: string[] = [];
  let button: MockEl | null = null;

  const downloader = new ManabaMaterialBulkDownloader({}, null, {
    documentRef: doc as unknown as Document,
    locationRef: { href: "https://cit.manaba.jp/ct/page_10c600" },
    fetchImpl: (url) => {
      progressTexts.push(button?.textContent ?? "");
      if (String(url).includes("slides.pdf")) {
        return Promise.resolve(
          new Response(pdfBytes, { headers: { "content-type": "application/pdf" } }),
        );
      }
      return Promise.resolve(
        new Response(textBytes, { headers: { "content-type": "text/plain" } }),
      );
    },
    converter: null,
    sendMessage: (message) => {
      sentMessages.push(message);
      return Promise.resolve({ ok: true });
    },
    requestDelayMs: 0,
  });

  downloader.init({ bulkMaterialDownloadEnabled: true });
  assert.equal(header.inserted.length, 1);
  button = header.inserted[0];
  assert.equal(button.dataset.manabaExtAction, "bulk-download");
  assert.equal(button.dataset.scope, "page");
  assert.equal(button.dataset.state, "ready");
  assert.equal(button.textContent, "このページの資料をZIP保存");

  await button.dispatchEvent({ type: "click" });

  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].type, "DOWNLOAD_BYTES");
  assert.equal(sentMessages[0].filename, "manaba-materials-page-10.zip");
  assert.equal(sentMessages[0].mimeType, "application/zip");

  const entries = await readZipEntries(String(sentMessages[0].bytesBase64));
  assert.deepEqual([...entries.keys()].sort(), ["notes.txt", "slides.pdf"]);
  assert.equal(decodeEntry(entries, "slides.pdf"), "%PDF-1.4 sample");
  assert.equal(decodeEntry(entries, "notes.txt"), "hello manaba");

  // 進行状況がボタン文本に反映され、完了後は元に戻る
  assert.equal(progressTexts.includes("1/2 取得中…"), true);
  assert.equal(progressTexts.includes("2/2 取得中…"), true);
  assert.equal(button.dataset.state, "ready");
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "このページの資料をZIP保存");

  downloader.destroy();
  assert.equal(button.removed, true);
});

test("ManabaMaterialBulkDownloader: 二重クリックでは多重実行しない", async () => {
  const anchors = [makeAnchor("page_11c600_1/a.pdf?view=full", "a.pdf")];
  const header = makeEl("div");
  const doc = makeDoc({ attachmentAnchors: anchors, header });
  const sentMessages: BackgroundRequestMessage[] = [];
  let fetchCount = 0;

  const downloader = new ManabaMaterialBulkDownloader({}, null, {
    documentRef: doc as unknown as Document,
    locationRef: { href: "https://cit.manaba.jp/ct/page_11c600" },
    fetchImpl: () => {
      fetchCount++;
      return Promise.resolve(
        new Response(encoder.encode("x"), {
          headers: { "content-type": "application/octet-stream" },
        }),
      );
    },
    converter: null,
    sendMessage: (message) => {
      sentMessages.push(message);
      return Promise.resolve({ ok: true });
    },
    requestDelayMs: 0,
  });

  downloader.init({});
  const button = header.inserted[0];

  const first = button.dispatchEvent({ type: "click" });
  const second = button.dispatchEvent({ type: "click" });
  await Promise.all([first, second]);

  assert.equal(fetchCount, 1);
  assert.equal(sentMessages.length, 1);
});

test("ManabaMaterialBulkDownloader: HTML ログイン応答を除外し、全件除外時はトースト通知する", async () => {
  const loginHtml = "<!DOCTYPE html><html><body>login</body></html>";
  const anchors = [
    makeAnchor("page_12c600_1/real.pdf?view=full", "real.pdf"),
    makeAnchor("page_12c600_2/expired.pdf?view=full", "expired.pdf"),
  ];
  const header = makeEl("div");
  const doc = makeDoc({ attachmentAnchors: anchors, header });
  const sentMessages: BackgroundRequestMessage[] = [];
  const toasts: Array<{ message: string; tone?: string }> = [];
  const ui = { showToast: (message: string, tone?: string) => toasts.push({ message, tone }) };

  const downloader = new ManabaMaterialBulkDownloader({}, ui, {
    documentRef: doc as unknown as Document,
    locationRef: { href: "https://cit.manaba.jp/ct/page_12c600" },
    fetchImpl: (url) => {
      if (String(url).includes("expired.pdf")) {
        return Promise.resolve(
          new Response(loginHtml, { headers: { "content-type": "text/html; charset=utf-8" } }),
        );
      }
      return Promise.resolve(
        new Response(encoder.encode("%PDF-1.4 ok"), {
          headers: { "content-type": "application/pdf" },
        }),
      );
    },
    converter: null,
    sendMessage: (message) => {
      sentMessages.push(message);
      return Promise.resolve({ ok: true });
    },
    requestDelayMs: 0,
  });

  downloader.init({});
  await header.inserted[0].dispatchEvent({ type: "click" });

  // ログイン HTML を返したファイルは ZIP から除外される
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].type, "DOWNLOAD_BYTES");
  const entries = await readZipEntries(String(sentMessages[0].bytesBase64));
  assert.deepEqual([...entries.keys()], ["real.pdf"]);

  // 全件がログイン応答の場合は保存せずトースト通知する
  const header2 = makeEl("div");
  const doc2 = makeDoc({
    attachmentAnchors: [makeAnchor("page_12c600_3/x.pdf?view=full", "x.pdf")],
    header: header2,
  });
  const sentMessages2: BackgroundRequestMessage[] = [];
  const toasts2: Array<{ message: string; tone?: string }> = [];
  const downloader2 = new ManabaMaterialBulkDownloader(
    {},
    { showToast: (message: string, tone?: string) => toasts2.push({ message, tone }) },
    {
      documentRef: doc2 as unknown as Document,
      locationRef: { href: "https://cit.manaba.jp/ct/page_12c600" },
      fetchImpl: () =>
        Promise.resolve(new Response(loginHtml, { headers: { "content-type": "text/html" } })),
      converter: null,
      sendMessage: (message) => {
        sentMessages2.push(message);
        return Promise.resolve({ ok: true });
      },
      requestDelayMs: 0,
    },
  );
  downloader2.init({});
  await header2.inserted[0].dispatchEvent({ type: "click" });
  assert.equal(sentMessages2.length, 0);
  assert.equal(toasts2.length, 1);
  assert.equal(toasts2[0].tone, "error");
  assert.equal(header2.inserted[0].dataset.state, "ready");
});

test("ManabaMaterialBulkDownloader: .key の PDF 変換成功・失敗フォールバック・変換OFFを切り替える", async () => {
  const keyBytes = encoder.encode("keynote-bytes");
  const pdfBytes = encoder.encode("%PDF-1.6 converted");
  const makeDownloader = (
    settings: { alwaysConvertKeyToPdf?: boolean; keepOriginalKeyOnFail?: boolean },
    converter: {
      convert: () => Promise<{ ok?: boolean; pdfBytes?: Uint8Array; reason?: string }>;
    },
  ) => {
    const header = makeEl("div");
    const doc = makeDoc({
      attachmentAnchors: [makeAnchor("page_13c600_1/slides.key?view=full", "slides.key")],
      header,
    });
    const sentMessages: BackgroundRequestMessage[] = [];
    const downloader = new ManabaMaterialBulkDownloader({}, null, {
      documentRef: doc as unknown as Document,
      locationRef: { href: "https://cit.manaba.jp/ct/page_13c600" },
      fetchImpl: () =>
        Promise.resolve(
          new Response(keyBytes, {
            headers: { "content-type": "application/octet-stream" },
          }),
        ),
      converter,
      sendMessage: (message) => {
        sentMessages.push(message);
        return Promise.resolve({ ok: true });
      },
      requestDelayMs: 0,
    });
    downloader.init(settings);
    return { header, sentMessages };
  };

  // 変換成功: .pdf として格納される
  const success = makeDownloader(
    { alwaysConvertKeyToPdf: true },
    {
      convert: () => Promise.resolve({ ok: true, pdfBytes }),
    },
  );
  await success.header.inserted[0].dispatchEvent({ type: "click" });
  assert.equal(success.sentMessages[0].type, "DOWNLOAD_BYTES");
  const successEntries = await readZipEntries(String(success.sentMessages[0].bytesBase64));
  assert.deepEqual([...successEntries.keys()], ["slides.pdf"]);
  assert.equal(decodeEntry(successEntries, "slides.pdf"), "%PDF-1.6 converted");

  // 変換失敗 + keepOriginalKeyOnFail: true → 元の .key を格納
  const kept = makeDownloader(
    { alwaysConvertKeyToPdf: true, keepOriginalKeyOnFail: true },
    { convert: () => Promise.resolve({ ok: false, reason: "unsupported" }) },
  );
  await kept.header.inserted[0].dispatchEvent({ type: "click" });
  assert.equal(kept.sentMessages[0].type, "DOWNLOAD_BYTES");
  const keptEntries = await readZipEntries(String(kept.sentMessages[0].bytesBase64));
  assert.deepEqual([...keptEntries.keys()], ["slides.key"]);
  assert.equal(decodeEntry(keptEntries, "slides.key"), "keynote-bytes");

  // 変換失敗 + keepOriginalKeyOnFail: false → スキップしてトースト通知
  const skippedToasts: Array<{ message: string; tone?: string }> = [];
  const skippedHeader = makeEl("div");
  const skippedDoc = makeDoc({
    attachmentAnchors: [makeAnchor("page_13c600_1/slides.key?view=full", "slides.key")],
    header: skippedHeader,
  });
  const skippedMessages: BackgroundRequestMessage[] = [];
  const skipped = new ManabaMaterialBulkDownloader(
    {},
    { showToast: (message: string, tone?: string) => skippedToasts.push({ message, tone }) },
    {
      documentRef: skippedDoc as unknown as Document,
      locationRef: { href: "https://cit.manaba.jp/ct/page_13c600" },
      fetchImpl: () =>
        Promise.resolve(
          new Response(keyBytes, {
            headers: { "content-type": "application/octet-stream" },
          }),
        ),
      converter: { convert: () => Promise.resolve({ ok: false }) },
      sendMessage: (message) => {
        skippedMessages.push(message);
        return Promise.resolve({ ok: true });
      },
      requestDelayMs: 0,
    },
  );
  skipped.init({ alwaysConvertKeyToPdf: true, keepOriginalKeyOnFail: false });
  await skippedHeader.inserted[0].dispatchEvent({ type: "click" });
  assert.equal(skippedMessages.length, 0);
  assert.equal(skippedToasts.length, 1);

  // alwaysConvertKeyToPdf: false → 変換を呼ばず元の .key を格納
  let convertCalls = 0;
  const off = makeDownloader(
    { alwaysConvertKeyToPdf: false },
    {
      convert: () => {
        convertCalls++;
        return Promise.resolve({ ok: true, pdfBytes });
      },
    },
  );
  await off.header.inserted[0].dispatchEvent({ type: "click" });
  assert.equal(convertCalls, 0);
  assert.equal(off.sentMessages[0].type, "DOWNLOAD_BYTES");
  const offEntries = await readZipEntries(String(off.sentMessages[0].bytesBase64));
  assert.deepEqual([...offEntries.keys()], ["slides.key"]);
});

test("ManabaMaterialBulkDownloader: 一覧ページは回ごとのディレクトリに整理して ZIP 保存する", async () => {
  const page1Html = PAGE_HTML(
    "第1回 ガイダンス",
    '<div class="inlineattachment"><a href="page_1c600_900/slides.pdf?view=full">slides.pdf</a></div>',
  );
  const page2Html = PAGE_HTML(
    "第2回 API",
    '<div class="inlineattachment"><a href="page_2c600_901/notes.txt?view=full">notes.txt</a></div>' +
      '<div class="inlineattachment"><a href="page_2c600_901/notes.txt?view=full">notes.txt</a></div>',
  );
  const pageAnchors = [
    makeAnchor("page_1c600", "第1回 ガイダンス"),
    makeAnchor("page_2c600", "第2回 API"),
  ];
  const table = makeEl("table");
  const doc = makeDoc({ pageAnchors, table });
  const sentMessages: BackgroundRequestMessage[] = [];

  const downloader = new ManabaMaterialBulkDownloader({}, null, {
    documentRef: doc as unknown as Document,
    locationRef: { href: "https://cit.manaba.jp/ct/course_600_page" },
    fetchImpl: (url) => {
      const urlStr = String(url);
      if (urlStr === "https://cit.manaba.jp/ct/page_1c600") {
        return Promise.resolve(new Response(page1Html));
      }
      if (urlStr === "https://cit.manaba.jp/ct/page_2c600") {
        return Promise.resolve(new Response(page2Html));
      }
      if (urlStr.includes("slides.pdf")) {
        return Promise.resolve(
          new Response(encoder.encode("%PDF-1.4 p1"), {
            headers: { "content-type": "application/pdf" },
          }),
        );
      }
      return Promise.resolve(
        new Response(encoder.encode("notes body"), {
          headers: { "content-type": "text/plain" },
        }),
      );
    },
    converter: null,
    sendMessage: (message) => {
      sentMessages.push(message);
      return Promise.resolve({ ok: true });
    },
    requestDelayMs: 0,
  });

  downloader.init({ bulkMaterialDownloadEnabled: true });
  assert.equal(table.inserted.length, 1);
  const button = table.inserted[0];
  assert.equal(button.textContent, "全回の資料をまとめてZIP保存");
  assert.equal(button.dataset.scope, "course");

  await button.dispatchEvent({ type: "click" });

  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].type, "DOWNLOAD_BYTES");
  assert.equal(sentMessages[0].filename, "manaba-materials-course-600.zip");
  const entries = await readZipEntries(String(sentMessages[0].bytesBase64));
  assert.deepEqual([...entries.keys()].sort(), [
    "01_第1回 ガイダンス/slides.pdf",
    "02_第2回 API/notes.txt",
  ]);
  assert.equal(decodeEntry(entries, "01_第1回 ガイダンス/slides.pdf"), "%PDF-1.4 p1");
  assert.equal(decodeEntry(entries, "02_第2回 API/notes.txt"), "notes body");
});

test("ManabaMaterialBulkDownloader: 背景送信失敗時は <a download> Blob URL フォールバックで保存する", async () => {
  const originalCreateObjectURL = globalThis.URL.createObjectURL;
  const originalRevokeObjectURL = globalThis.URL.revokeObjectURL;
  const revoked: string[] = [];
  globalThis.URL.createObjectURL = () => "blob:mock-zip-url";
  globalThis.URL.revokeObjectURL = (url) => {
    revoked.push(url);
  };

  try {
    const header = makeEl("div");
    const doc = makeDoc({
      attachmentAnchors: [makeAnchor("page_14c600_1/a.pdf?view=full", "a.pdf")],
      header,
    });
    const downloader = new ManabaMaterialBulkDownloader({}, null, {
      documentRef: doc as unknown as Document,
      locationRef: { href: "https://cit.manaba.jp/ct/page_14c600" },
      fetchImpl: () =>
        Promise.resolve(
          new Response(encoder.encode("%PDF-1.4 x"), {
            headers: { "content-type": "application/pdf" },
          }),
        ),
      converter: null,
      sendMessage: () => Promise.reject(new Error("no receiving end")),
      requestDelayMs: 0,
    });

    downloader.init({});
    await header.inserted[0].dispatchEvent({ type: "click" });

    assert.equal(doc.body.children.length, 1);
    const anchor = doc.body.children[0];
    assert.equal(anchor.href, "blob:mock-zip-url");
    assert.equal(anchor.download, "manaba-materials-page-14.zip");
    assert.equal(anchor.clicked, 1);
    assert.equal(anchor.removed, true);
    assert.deepEqual(revoked, ["blob:mock-zip-url"]);
  } finally {
    globalThis.URL.createObjectURL = originalCreateObjectURL;
    globalThis.URL.revokeObjectURL = originalRevokeObjectURL;
  }
});

test("ManabaMaterialBulkDownloader: OFF 設定ではボタンを注入しない", () => {
  const header = makeEl("div");
  const doc = makeDoc({
    attachmentAnchors: [makeAnchor("page_15c600_1/a.pdf?view=full", "a.pdf")],
    header,
  });
  const downloader = new ManabaMaterialBulkDownloader({}, null, {
    documentRef: doc as unknown as Document,
    locationRef: { href: "https://cit.manaba.jp/ct/page_15c600" },
    fetchImpl: () => Promise.reject(new Error("unused")),
    converter: null,
    sendMessage: () => Promise.resolve({ ok: true }),
    requestDelayMs: 0,
  });

  downloader.init({ bulkMaterialDownloadEnabled: false });
  assert.equal(header.inserted.length, 0);

  downloader.updateSettings({ bulkMaterialDownloadEnabled: true });
  assert.equal(header.inserted.length, 1);
  downloader.updateSettings({ bulkMaterialDownloadEnabled: false });
  assert.equal(header.inserted[0].removed, true);
});
