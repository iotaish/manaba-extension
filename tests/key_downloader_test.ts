import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ManabaKeyDownloader } from "../src/content/key_downloader.ts";
import type { ExtensionConfig } from "../src/types/config.ts";
import type { RawWebExtensionApi } from "../src/types/webextension.ts";
import { buildTestZip } from "./helpers/zip_builder.ts";

interface MockButton {
  type: string;
  className: string;
  dataset: Record<string, string | undefined>;
  textContent: string;
  title: string;
  isConnected?: boolean;
  addEventListener: (evt: string, fn: () => void) => void;
}

test("ManabaKeyDownloader.detectKeyFilename: リンクテキスト・download属性・URLから .key を検出する", () => {
  const byText = {
    href: "https://cit.manaba.jp/ct/course_1_download?id=99",
    textContent: "第3回講義資料.key",
    getAttribute: () => null,
  } as unknown as Element;
  assert.equal(ManabaKeyDownloader.detectKeyFilename(byText), "第3回講義資料.key");

  const byUrl = {
    href: "https://cit.manaba.jp/files/slides.key?token=abc",
    textContent: "ダウンロード",
    getAttribute: () => null,
  } as unknown as Element;
  assert.equal(ManabaKeyDownloader.detectKeyFilename(byUrl), "slides.key");

  // 実機 cit.manaba.jp のコースコンテンツ形式（日付サフィックス付きテキスト + ?view=full）
  const manabaCourseLink = {
    href: "https://cit.manaba.jp/ct/page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full",
    textContent: "10. API.key - 2026-11-27 10:43:13",
    getAttribute: () => null,
  } as unknown as Element;
  assert.equal(ManabaKeyDownloader.detectKeyFilename(manabaCourseLink), "10. API.key");

  const nonKey = {
    href: "https://cit.manaba.jp/files/handout.pdf",
    textContent: "handout.pdf",
    getAttribute: () => null,
  } as unknown as Element;
  assert.equal(ManabaKeyDownloader.detectKeyFilename(nonKey), "");
});

test("ManabaKeyDownloader.downloadAndConvert: ローカル変換成功時に PDF を生成してダウンロードする", async () => {
  const configText = await readFile(new URL("../src/config.json", import.meta.url), "utf8");
  const config = JSON.parse(configText) as ExtensionConfig;
  const embeddedPdf = new TextEncoder().encode("%PDF-1.6\n%%EOF");
  const keyBytes = await buildTestZip([
    { name: "QuickLook/Preview.pdf", data: embeddedPdf, deflate: true },
  ]);

  const toasts: Array<{
    tpl: string | undefined;
    vars: Record<string, string | number> | undefined;
    tone: string | undefined;
  }> = [];
  const clickedDownloads: Array<{ href: string; download: string }> = [];
  const mockUi = {
    showFormattedToast: (
      tpl: string | undefined,
      vars?: Record<string, string | number>,
      tone?: "info" | "warning" | "error",
    ) => {
      toasts.push({ tpl, vars, tone });
    },
  };
  const mockDoc = {
    body: {
      appendChild: () => {},
    },
    createElement: () => {
      const node = {
        href: "",
        download: "",
        dataset: {},
        click: () => clickedDownloads.push({ href: node.href, download: node.download }),
        remove: () => {},
      };
      return node;
    },
  } as unknown as Document;

  const origChrome = globalThis.chrome;
  globalThis.chrome = {
    runtime: {
      sendMessage: (_msg, cb) => cb?.({ ok: true }),
      lastError: undefined,
    },
  };

  try {
    const downloader = new ManabaKeyDownloader(config, mockUi, {
      documentRef: mockDoc,
      fetchImpl: () => Promise.resolve(new Response(new Uint8Array(keyBytes), { status: 200 })),
    });
    downloader.settings.downloadOpenMode = "default";

    const res = await downloader.downloadAndConvert(
      "https://cit.manaba.jp/ct/download?file=1",
      "week01.key",
    );

    assert.equal(res.ok, true);
    assert.equal(res.filename, "week01.pdf");
    assert.equal(clickedDownloads.length, 1);
    assert.equal(clickedDownloads[0].download, "week01.pdf");
    assert.ok(clickedDownloads[0].href.startsWith("blob:"));
    assert.equal(
      toasts.some((t) => t.vars?.filename === "week01.pdf"),
      true,
    );
  } finally {
    globalThis.chrome = origChrome;
  }
});

test("ManabaKeyDownloader.preloadKeyLinks: ページ読み込み時に .key を重複なく事前変換しプレビューとダウンロードに再利用する", async () => {
  const configText = await readFile(new URL("../src/config.json", import.meta.url), "utf8");
  const config = JSON.parse(configText) as ExtensionConfig;
  const embeddedPdf = new TextEncoder().encode("%PDF-1.6\n%%EOF");
  const keyBytes = await buildTestZip([
    { name: "QuickLook/Preview.pdf", data: embeddedPdf, deflate: true },
  ]);

  let iconInserted = false;
  let textInsertedBtn: MockButton | null = null;
  let previewClickHandler: (() => void) | null = null;

  const iconAnchor = {
    href: "https://cit.manaba.jp/ct/page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full",
    textContent: "",
    dataset: {},
    getAttribute: (n: string) =>
      n === "href" ? "page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full" : null,
    insertAdjacentElement: () => {
      iconInserted = true;
    },
  };
  const textAnchor = {
    href: "https://cit.manaba.jp/ct/page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full",
    textContent: "10. API.key - 2026-11-27 10:43:13",
    dataset: {},
    getAttribute: (n: string) =>
      n === "href" ? "page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full" : null,
    insertAdjacentElement: (_pos: string, btn: MockButton) => {
      textInsertedBtn = btn;
    },
  };

  const mockDoc = {
    body: { appendChild: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelectorAll: (sel: string) => (sel === "a[href]" ? [iconAnchor, textAnchor] : []),
    createElement: (tag: string) => {
      if (tag === "button") {
        return {
          type: "",
          className: "",
          dataset: {},
          textContent: "",
          title: "",
          addEventListener: (_evt: string, fn: () => void) => {
            previewClickHandler = fn;
          },
        };
      }
      return {
        href: "",
        download: "",
        dataset: {},
        click: () => {},
        remove: () => {},
      };
    },
  } as unknown as Document;

  let fetchCount = 0;
  const openedPreviews: Array<{ url: string | URL | undefined; name: string | undefined }> = [];
  const downloader = new ManabaKeyDownloader(
    config,
    { showFormattedToast: () => {} },
    {
      documentRef: mockDoc,
      locationRef: { href: "https://cit.manaba.jp/ct/page_1930297c1673937" } as Location,
      openWindow: (url, name) => {
        openedPreviews.push({ url, name });
        return {} as Window;
      },
      fetchImpl: () => {
        fetchCount++;
        return Promise.resolve(new Response(new Uint8Array(keyBytes), { status: 200 }));
      },
    },
  );

  downloader.init({ alwaysConvertKeyToPdf: true });
  await new Promise<void>((r) => setTimeout(r, 20));

  assert.equal(iconInserted, false);
  const injected = textInsertedBtn as MockButton | null;
  assert.ok(injected);
  assert.equal(injected.dataset.state, "ready");
  assert.equal(injected.textContent, "PDF表示");
  assert.equal(fetchCount, 1);

  // プレビューボタン押下で blob: URL を開く（追加フェッチなし）
  const handler = previewClickHandler as (() => void) | null;
  assert.ok(handler);
  handler();
  assert.equal(openedPreviews.length, 1);
  assert.ok(String(openedPreviews[0].url).startsWith("blob:"));

  // リンククリック時のダウンロードもキャッシュを再利用し追加フェッチしない
  const origChrome = globalThis.chrome;
  globalThis.chrome = {
    runtime: { sendMessage: (_m, cb) => cb?.({ ok: true }), lastError: undefined },
  };
  try {
    const dlResult = await downloader.downloadAndConvert(textAnchor.href, "10. API.key");
    assert.equal(dlResult.ok, true);
    assert.equal(dlResult.filename, "10. API.pdf");
    assert.equal(fetchCount, 1);
  } finally {
    globalThis.chrome = origChrome;
  }
});

test("ManabaKeyDownloader: content fetch が空配列を返した場合は background FETCH_KEY_BYTES へフォールバックする", async () => {
  const configText = await readFile(new URL("../src/config.json", import.meta.url), "utf8");
  const config = JSON.parse(configText) as ExtensionConfig;
  const embeddedPdf = new TextEncoder().encode("%PDF-1.6\n%%EOF");
  const keyBytes = await buildTestZip([
    { name: "QuickLook/Preview.pdf", data: embeddedPdf, deflate: true },
  ]);

  let binary = "";
  for (const b of keyBytes) binary += String.fromCharCode(b);
  const base64Payload = btoa(binary);

  const previewBtn: MockButton = {
    type: "",
    className: "",
    dataset: {},
    textContent: "",
    title: "",
    addEventListener: () => {},
  };
  const anchor = {
    href: "https://cit.manaba.jp/ct/page_1/sample.key?view=full",
    textContent: "sample.key",
    dataset: {},
    getAttribute: (n: string) => (n === "href" ? "page_1/sample.key?view=full" : null),
    insertAdjacentElement: () => {},
  };
  const mockDoc = {
    body: { appendChild: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelectorAll: (sel: string) => (sel === "a[href]" ? [anchor] : []),
    createElement: (tag: string) =>
      tag === "button" ? previewBtn : { dataset: {}, click: () => {}, remove: () => {} },
  } as unknown as Document;

  let bgFetchCalled = false;
  const origChrome = globalThis.chrome;
  globalThis.chrome = {
    runtime: {
      sendMessage: (msg, cb) => {
        if ((msg as { type?: string })?.type === "FETCH_KEY_BYTES") {
          bgFetchCalled = true;
          cb?.({ ok: true, bytesBase64: base64Payload });
          return;
        }
        cb?.({ ok: true });
      },
      lastError: undefined,
    },
  };

  try {
    const downloader = new ManabaKeyDownloader(
      config,
      { showFormattedToast: () => {} },
      {
        documentRef: mockDoc,
        locationRef: { href: "https://cit.manaba.jp/ct/page_1" } as Location,
        // Firefox クロスコンパートメント XrayWrapper 相当で empty ArrayBuffer が返るケース
        fetchImpl: () => Promise.resolve(new Response(new Uint8Array(0), { status: 200 })),
      },
    );
    downloader.init({ alwaysConvertKeyToPdf: true });
    await new Promise<void>((r) => setTimeout(r, 20));

    assert.equal(bgFetchCalled, true);
    assert.equal(previewBtn.dataset.state, "ready");
    assert.equal(previewBtn.textContent, "PDF表示");
  } finally {
    globalThis.chrome = origChrome;
  }
});

test("ManabaKeyDownloader.removeInjectedPreviewButtons: PDF プレビュー用ボタンを誤って削除しない", async () => {
  const configText = await readFile(new URL("../src/config.json", import.meta.url), "utf8");
  const config = JSON.parse(configText) as ExtensionConfig;

  let queriedSelector = "";
  let keyBtnRemoved = false;
  const mockDoc = {
    querySelectorAll: (sel: string) => {
      if (sel.includes('[data-manaba-ext-action="preview"]')) {
        queriedSelector = sel;
        return [
          {
            remove: () => {
              keyBtnRemoved = true;
            },
          },
        ];
      }
      return [];
    },
  } as unknown as Document;

  const downloader = new ManabaKeyDownloader(
    config,
    { showFormattedToast: () => {} },
    {
      documentRef: mockDoc,
    },
  );
  downloader.removeInjectedPreviewButtons();

  assert.equal(keyBtnRemoved, true);
  assert.equal(queriedSelector.includes(':not([data-manaba-ext-preview-kind="pdf"])'), true);
});

test("ManabaKeyDownloader.downloadAndConvert: downloadOpenMode（background-tab / silent / default）に連動する", async () => {
  const configText = await readFile(new URL("../src/config.json", import.meta.url), "utf8");
  const config = JSON.parse(configText) as ExtensionConfig;
  const embeddedPdf = new TextEncoder().encode("%PDF-1.6\n%%EOF");
  const keyBytes = await buildTestZip([
    { name: "QuickLook/Preview.pdf", data: embeddedPdf, deflate: true },
  ]);

  const origChrome = globalThis.chrome;
  const sent: Array<{ type?: string; url?: string; filename?: string; pdfBase64?: string }> = [];
  const clickedDownloads: Array<{ href: string; download: string }> = [];
  const mockDoc = {
    body: { appendChild: () => {} },
    createElement: () => {
      const node = {
        href: "",
        download: "",
        dataset: {},
        click: () => clickedDownloads.push({ href: node.href, download: node.download }),
        remove: () => {},
      };
      return node;
    },
  } as unknown as Document;

  try {
    // 1. Chromium の background-tab: OPEN_BACKGROUND_TAB を blob: URL で呼ぶ
    globalThis.chrome = {
      runtime: {
        getURL: (p) => `chrome-extension://test-ext/${p}`,
        sendMessage: (msg, cb) => {
          sent.push(msg as { type?: string; url?: string; filename?: string; pdfBase64?: string });
          cb?.({ ok: true });
        },
        lastError: undefined,
      },
    } satisfies RawWebExtensionApi;
    const chromeDl = new ManabaKeyDownloader(
      config,
      { showFormattedToast: () => {} },
      {
        documentRef: mockDoc,
        fetchImpl: () => Promise.resolve(new Response(new Uint8Array(keyBytes), { status: 200 })),
      },
    );
    chromeDl.settings.downloadOpenMode = "background-tab";
    const r1 = await chromeDl.downloadAndConvert("https://cit.manaba.jp/ct/p1/a.key", "a.key");
    assert.equal(r1.mode, "background-tab");
    assert.equal(
      sent.some((m) => m.type === "OPEN_BACKGROUND_TAB" && m.url?.startsWith("blob:")),
      true,
    );
    assert.equal(clickedDownloads.length, 0);

    // 2. Firefox の background-tab: OPEN_CONVERTED_PDF_TAB を pdfBase64 付きで呼ぶ
    sent.length = 0;
    globalThis.chrome = {
      runtime: {
        getURL: (p) => `moz-extension://test-ext/${p}`,
        sendMessage: (msg, cb) => {
          sent.push(msg as { type?: string; url?: string; filename?: string; pdfBase64?: string });
          cb?.({ ok: true });
        },
        lastError: undefined,
      },
    };
    const ffDl = new ManabaKeyDownloader(
      config,
      { showFormattedToast: () => {} },
      {
        documentRef: mockDoc,
        fetchImpl: () => Promise.resolve(new Response(new Uint8Array(keyBytes), { status: 200 })),
      },
    );
    ffDl.settings.downloadOpenMode = "background-tab";
    const r2 = await ffDl.downloadAndConvert("https://cit.manaba.jp/ct/p1/b.key", "b.key");
    assert.equal(r2.mode, "background-tab");
    const ffMsg = sent.find((m) => m.type === "OPEN_CONVERTED_PDF_TAB");
    assert.ok(ffMsg);
    assert.equal(ffMsg.filename, "b.pdf");
    assert.ok(ffMsg.pdfBase64);
    assert.equal(clickedDownloads.length, 0);

    // 3. silent モード: DOWNLOAD_CONVERTED_PDF を呼ぶ
    sent.length = 0;
    const silentDl = new ManabaKeyDownloader(
      config,
      { showFormattedToast: () => {} },
      {
        documentRef: mockDoc,
        fetchImpl: () => Promise.resolve(new Response(new Uint8Array(keyBytes), { status: 200 })),
      },
    );
    silentDl.settings.downloadOpenMode = "silent";
    const r3 = await silentDl.downloadAndConvert("https://cit.manaba.jp/ct/p1/c.key", "c.key");
    assert.equal(r3.mode, "silent");
    const silentMsg = sent.find((m) => m.type === "DOWNLOAD_CONVERTED_PDF");
    assert.ok(silentMsg);
    assert.equal(silentMsg.filename, "c.pdf");
    assert.equal(clickedDownloads.length, 0);

    // 4. default モード: <a download> で保存する
    sent.length = 0;
    const defaultDl = new ManabaKeyDownloader(
      config,
      { showFormattedToast: () => {} },
      {
        documentRef: mockDoc,
        fetchImpl: () => Promise.resolve(new Response(new Uint8Array(keyBytes), { status: 200 })),
      },
    );
    defaultDl.settings.downloadOpenMode = "default";
    const r4 = await defaultDl.downloadAndConvert("https://cit.manaba.jp/ct/p1/d.key", "d.key");
    assert.equal(r4.mode, "default");
    assert.equal(clickedDownloads.length, 1);
    assert.equal(clickedDownloads[0].download, "d.pdf");
  } finally {
    globalThis.chrome = origChrome;
  }
});

test("ManabaKeyDownloader: document_start の documentElement 監視と分割パースで重複注入・二重フェッチを防ぐ", async () => {
  const origObserver = globalThis.MutationObserver;
  const configText = await readFile(new URL("../src/config.json", import.meta.url), "utf8");
  const config = JSON.parse(configText) as ExtensionConfig;
  const embeddedPdf = new TextEncoder().encode("%PDF-1.6\n%%EOF");
  const keyBytes = await buildTestZip([
    { name: "QuickLook/Preview.pdf", data: embeddedPdf, deflate: true },
  ]);

  let observedTarget: unknown = null;
  let observerCallback:
    | ((
        mutations: Array<{
          addedNodes: Array<{ nodeType: number; dataset: Record<string, string> }>;
        }>,
      ) => void)
    | null = null;
  let disconnected = false;
  globalThis.MutationObserver = class {
    constructor(
      cb: (
        mutations: Array<{
          addedNodes: Array<{ nodeType: number; dataset: Record<string, string> }>;
        }>,
      ) => void,
    ) {
      observerCallback = cb;
    }
    observe(target: unknown) {
      observedTarget = target;
    }
    takeRecords() {
      return [];
    }
    disconnect() {
      disconnected = true;
    }
  } as unknown as typeof MutationObserver;

  try {
    const inserted: Array<{ target: string; pos: string; btn: MockButton }> = [];
    const createdButtons: MockButton[] = [];
    const iconAnchor = {
      href: "https://cit.manaba.jp/ct/page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full",
      textContent: "",
      dataset: {} as Record<string, string | undefined>,
      getAttribute: (n: string) =>
        n === "href" ? "page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full" : null,
      insertAdjacentElement: (pos: string, btn: MockButton) => {
        inserted.push({ target: "icon", pos, btn });
      },
    };
    const textAnchor = {
      href: "https://cit.manaba.jp/ct/page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full",
      textContent: "10. API.key - 2026-11-27 10:43:13",
      dataset: {} as Record<string, string | undefined>,
      getAttribute: (n: string) =>
        n === "href" ? "page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full" : null,
      insertAdjacentElement: (pos: string, btn: MockButton) => {
        inserted.push({ target: "text", pos, btn });
      },
    };

    let currentAnchors: unknown[] = [];
    const listeners = new Map<string, () => void>();
    const docEl = { dataset: {} };
    const mockDoc = {
      readyState: "loading",
      body: null,
      documentElement: docEl,
      addEventListener(type: string, fn: () => void) {
        listeners.set(type, fn);
      },
      removeEventListener(type: string, fn: () => void) {
        if (listeners.get(type) === fn) listeners.delete(type);
      },
      querySelectorAll: (sel: string) => (sel === "a[href]" ? currentAnchors : []),
      createElement: (tag: string) => {
        if (tag === "button") {
          const btn: MockButton = {
            type: "",
            className: "",
            dataset: {},
            textContent: "",
            title: "",
            isConnected: true,
            addEventListener: () => {},
          };
          createdButtons.push(btn);
          return btn;
        }
        return { dataset: {}, click: () => {}, remove: () => {} };
      },
    } as unknown as Document;

    let fetchCount = 0;
    const downloader = new ManabaKeyDownloader(
      config,
      { showFormattedToast: () => {} },
      {
        documentRef: mockDoc,
        locationRef: { href: "https://cit.manaba.jp/ct/page_1930297c1673937" } as Location,
        fetchImpl: () => {
          fetchCount++;
          return Promise.resolve(new Response(new Uint8Array(keyBytes), { status: 200 }));
        },
      },
    );

    downloader.init({ alwaysConvertKeyToPdf: true });
    assert.equal(observedTarget, docEl);
    assert.equal(createdButtons.length, 0);

    // 1. テキストなしアイコンリンクが先にパースされる → 即時「PDF準備中…」を注入
    currentAnchors = [iconAnchor];
    const cb = observerCallback as
      | ((
          mutations: Array<{
            addedNodes: Array<{ nodeType: number; dataset: Record<string, string> }>;
          }>,
        ) => void)
      | null;
    assert.ok(cb);
    cb([{ addedNodes: [{ nodeType: 1, dataset: {} }] }]);
    assert.equal(createdButtons.length, 1);
    assert.equal(createdButtons[0].dataset.state, "loading");
    assert.equal(createdButtons[0].textContent, "PDF準備中…");
    assert.equal(inserted.at(-1)?.target, "icon");
    assert.equal(iconAnchor.dataset.manabaExtKeyPreviewBound, "true");

    // 2. 次チャンクで同一 URL のテキストリンクが到着 → ボタンを増やさずテキスト横へ移動
    currentAnchors = [iconAnchor, textAnchor];
    cb([{ addedNodes: [{ nodeType: 1, dataset: {} }] }]);
    assert.equal(createdButtons.length, 1);
    assert.equal(inserted.at(-1)?.target, "text");
    assert.equal(inserted.at(-1)?.btn, createdButtons[0]);
    assert.equal(iconAnchor.dataset.manabaExtKeyPreviewBound, undefined);
    assert.equal(textAnchor.dataset.manabaExtKeyPreviewBound, "true");

    // 3. DOMContentLoaded 最終パスでも重複注入・再フェッチしない
    (mockDoc as { readyState: string }).readyState = "interactive";
    listeners.get("DOMContentLoaded")?.();
    await new Promise<void>((r) => setTimeout(r, 20));

    assert.equal(createdButtons.length, 1);
    assert.equal(fetchCount, 1);
    assert.equal(createdButtons[0].dataset.state, "ready");
    assert.equal(textAnchor.dataset.manabaExtConvertedPdf, "true");

    downloader.destroy();
    assert.equal(disconnected, true);
  } finally {
    globalThis.MutationObserver = origObserver;
  }
});
