import assert from "node:assert/strict";
import "../source_code/shared/browser_api.js";
import "../source_code/shared/filename_utils.js";
import "../source_code/shared/zip_reader.js";
import "../source_code/shared/key_converter.js";
import "../source_code/content/key_downloader.js";
import { buildTestZip } from "./helpers/zip_builder.js";

const { ManabaKeyDownloader } = globalThis.ManabaExt;

Deno.test("ManabaKeyDownloader.detectKeyFilename: リンクテキスト・download属性・URLから .key を検出する", () => {
  const byText = {
    href: "https://cit.manaba.jp/ct/course_1_download?id=99",
    textContent: "第3回講義資料.key",
    getAttribute: () => null,
  };
  assert.equal(ManabaKeyDownloader.detectKeyFilename(byText), "第3回講義資料.key");

  const byUrl = {
    href: "https://cit.manaba.jp/files/slides.key?token=abc",
    textContent: "ダウンロード",
    getAttribute: () => null,
  };
  assert.equal(ManabaKeyDownloader.detectKeyFilename(byUrl), "slides.key");

  // 実機 cit.manaba.jp のコースコンテンツ形式（日付サフィックス付きテキスト + ?view=full）
  const manabaCourseLink = {
    href:
      "https://cit.manaba.jp/ct/page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full",
    textContent: "10. API.key - 2026-11-27 10:43:13",
    getAttribute: () => null,
  };
  assert.equal(ManabaKeyDownloader.detectKeyFilename(manabaCourseLink), "10. API.key");

  const nonKey = {
    href: "https://cit.manaba.jp/files/handout.pdf",
    textContent: "handout.pdf",
    getAttribute: () => null,
  };
  assert.equal(ManabaKeyDownloader.detectKeyFilename(nonKey), "");
});

Deno.test("ManabaKeyDownloader.downloadAndConvert: ローカル変換成功時に PDF を生成してダウンロードする", async () => {
  const configText = await Deno.readTextFile(
    new URL("../source_code/config.json", import.meta.url),
  );
  const config = JSON.parse(configText);
  const embeddedPdf = new TextEncoder().encode("%PDF-1.6\n%%EOF");
  const keyBytes = await buildTestZip([
    { name: "QuickLook/Preview.pdf", data: embeddedPdf, deflate: true },
  ]);

  const toasts = [];
  const clickedDownloads = [];
  const mockUi = {
    showFormattedToast: (tpl, vars, tone) => {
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
  };

  globalThis.chrome = {
    runtime: {
      sendMessage: (_msg, cb) => cb?.({ ok: true }),
      lastError: null,
    },
  };

  const downloader = new ManabaKeyDownloader(config, mockUi, {
    documentRef: mockDoc,
    fetchImpl: () => Promise.resolve(new Response(keyBytes, { status: 200 })),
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
  assert.equal(toasts.some((t) => t.vars.filename === "week01.pdf"), true);

  delete globalThis.chrome;
});

Deno.test("ManabaKeyDownloader.preloadKeyLinks: ページ読み込み時に .key を重複なく事前変換しプレビューとダウンロードに再利用する", async () => {
  const configText = await Deno.readTextFile(
    new URL("../source_code/config.json", import.meta.url),
  );
  const config = JSON.parse(configText);
  const embeddedPdf = new TextEncoder().encode("%PDF-1.6\n%%EOF");
  const keyBytes = await buildTestZip([
    { name: "QuickLook/Preview.pdf", data: embeddedPdf, deflate: true },
  ]);

  let iconInserted = false;
  let textInsertedBtn = null;
  let previewClickHandler = null;

  const iconAnchor = {
    href:
      "https://cit.manaba.jp/ct/page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full",
    textContent: "",
    dataset: {},
    getAttribute: (n) =>
      n === "href" ? "page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full" : null,
    insertAdjacentElement: () => {
      iconInserted = true;
    },
  };
  const textAnchor = {
    href:
      "https://cit.manaba.jp/ct/page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full",
    textContent: "10. API.key - 2026-11-27 10:43:13",
    dataset: {},
    getAttribute: (n) =>
      n === "href" ? "page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full" : null,
    insertAdjacentElement: (_pos, btn) => {
      textInsertedBtn = btn;
    },
  };

  const mockDoc = {
    body: { appendChild: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelectorAll: (sel) => (sel === "a[href]" ? [iconAnchor, textAnchor] : []),
    createElement: (tag) => {
      if (tag === "button") {
        return {
          type: "",
          className: "",
          dataset: {},
          textContent: "",
          title: "",
          addEventListener: (_evt, fn) => {
            previewClickHandler = fn;
          },
        };
      }
      const dlNode = {
        href: "",
        download: "",
        dataset: {},
        click: () => {},
        remove: () => {},
      };
      return dlNode;
    },
  };

  let fetchCount = 0;
  const openedPreviews = [];
  const downloader = new ManabaKeyDownloader(config, { showFormattedToast: () => {} }, {
    documentRef: mockDoc,
    locationRef: { href: "https://cit.manaba.jp/ct/page_1930297c1673937" },
    openWindow: (url, name) => {
      openedPreviews.push({ url, name });
      return {};
    },
    fetchImpl: () => {
      fetchCount++;
      return Promise.resolve(new Response(keyBytes, { status: 200 }));
    },
  });

  downloader.init({ alwaysConvertKeyToPdf: true });
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(iconInserted, false);
  assert.ok(textInsertedBtn);
  assert.equal(textInsertedBtn.dataset.state, "ready");
  assert.equal(textInsertedBtn.textContent, "PDF表示");
  assert.equal(fetchCount, 1);

  // プレビューボタン押下で blob: URL を開く（追加フェッチなし）
  previewClickHandler();
  assert.equal(openedPreviews.length, 1);
  assert.ok(openedPreviews[0].url.startsWith("blob:"));

  // リンククリック時のダウンロードもキャッシュを再利用し追加フェッチしない
  globalThis.chrome = {
    runtime: { sendMessage: (_m, cb) => cb?.({ ok: true }), lastError: null },
  };
  try {
    const dlResult = await downloader.downloadAndConvert(textAnchor.href, "10. API.key");
    assert.equal(dlResult.ok, true);
    assert.equal(dlResult.filename, "10. API.pdf");
    assert.equal(fetchCount, 1);
  } finally {
    delete globalThis.chrome;
  }
});

Deno.test("ManabaKeyDownloader: content fetch が空配列を返した場合は background FETCH_KEY_BYTES へフォールバックする", async () => {
  const configText = await Deno.readTextFile(
    new URL("../source_code/config.json", import.meta.url),
  );
  const config = JSON.parse(configText);
  const embeddedPdf = new TextEncoder().encode("%PDF-1.6\n%%EOF");
  const keyBytes = await buildTestZip([
    { name: "QuickLook/Preview.pdf", data: embeddedPdf, deflate: true },
  ]);

  let binary = "";
  for (const b of keyBytes) binary += String.fromCharCode(b);
  const base64Payload = btoa(binary);

  const previewBtn = {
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
    getAttribute: (n) => (n === "href" ? "page_1/sample.key?view=full" : null),
    insertAdjacentElement: () => {},
  };
  const mockDoc = {
    body: { appendChild: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelectorAll: (sel) => (sel === "a[href]" ? [anchor] : []),
    createElement: (
      tag,
    ) => (tag === "button" ? previewBtn : { dataset: {}, click: () => {}, remove: () => {} }),
  };

  let bgFetchCalled = false;
  globalThis.chrome = {
    runtime: {
      sendMessage: (msg, cb) => {
        if (msg?.type === "FETCH_KEY_BYTES") {
          bgFetchCalled = true;
          cb?.({ ok: true, bytesBase64: base64Payload });
          return;
        }
        cb?.({ ok: true });
      },
      lastError: null,
    },
  };

  try {
    const downloader = new ManabaKeyDownloader(config, { showFormattedToast: () => {} }, {
      documentRef: mockDoc,
      locationRef: { href: "https://cit.manaba.jp/ct/page_1" },
      // Firefox クロスコンパートメント XrayWrapper 相当で empty ArrayBuffer が返るケース
      fetchImpl: () => Promise.resolve(new Response(new Uint8Array(0), { status: 200 })),
    });
    downloader.init({ alwaysConvertKeyToPdf: true });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(bgFetchCalled, true);
    assert.equal(previewBtn.dataset.state, "ready");
    assert.equal(previewBtn.textContent, "PDF表示");
  } finally {
    delete globalThis.chrome;
  }
});

Deno.test("ManabaKeyDownloader.removeInjectedPreviewButtons: PDF プレビュー用ボタンを誤って削除しない", async () => {
  const configText = await Deno.readTextFile(
    new URL("../source_code/config.json", import.meta.url),
  );
  const config = JSON.parse(configText);

  let queriedSelector = "";
  let keyBtnRemoved = false;
  const mockDoc = {
    querySelectorAll: (sel) => {
      if (sel.includes('[data-manaba-ext-action="preview"]')) {
        queriedSelector = sel;
        return [{ remove: () => (keyBtnRemoved = true) }];
      }
      return [];
    },
  };

  const downloader = new ManabaKeyDownloader(config, { showFormattedToast: () => {} }, {
    documentRef: mockDoc,
  });
  downloader.removeInjectedPreviewButtons();

  assert.equal(keyBtnRemoved, true);
  assert.equal(queriedSelector.includes(':not([data-manaba-ext-preview-kind="pdf"])'), true);
});

Deno.test("ManabaKeyDownloader.downloadAndConvert: downloadOpenMode（background-tab / silent / default）に連動する", async () => {
  const configText = await Deno.readTextFile(
    new URL("../source_code/config.json", import.meta.url),
  );
  const config = JSON.parse(configText);
  const embeddedPdf = new TextEncoder().encode("%PDF-1.6\n%%EOF");
  const keyBytes = await buildTestZip([
    { name: "QuickLook/Preview.pdf", data: embeddedPdf, deflate: true },
  ]);

  const origChrome = globalThis.chrome;
  const sent = [];
  const clickedDownloads = [];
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
  };

  try {
    // 1. Chromium の background-tab: OPEN_BACKGROUND_TAB を blob: URL で呼ぶ
    globalThis.chrome = {
      runtime: {
        getURL: (p) => `chrome-extension://test-ext/${p}`,
        sendMessage: (msg, cb) => {
          sent.push(msg);
          cb?.({ ok: true });
        },
        lastError: null,
      },
    };
    const chromeDl = new ManabaKeyDownloader(config, { showFormattedToast: () => {} }, {
      documentRef: mockDoc,
      fetchImpl: () => Promise.resolve(new Response(keyBytes, { status: 200 })),
    });
    chromeDl.settings.downloadOpenMode = "background-tab";
    const r1 = await chromeDl.downloadAndConvert("https://cit.manaba.jp/ct/p1/a.key", "a.key");
    assert.equal(r1.mode, "background-tab");
    assert.equal(
      sent.some((m) => m.type === "OPEN_BACKGROUND_TAB" && m.url.startsWith("blob:")),
      true,
    );
    assert.equal(clickedDownloads.length, 0);

    // 2. Firefox の background-tab: OPEN_CONVERTED_PDF_TAB を pdfBase64 付きで呼ぶ
    sent.length = 0;
    globalThis.chrome = {
      runtime: {
        getURL: (p) => `moz-extension://test-ext/${p}`,
        sendMessage: (msg, cb) => {
          sent.push(msg);
          cb?.({ ok: true });
        },
        lastError: null,
      },
    };
    const ffDl = new ManabaKeyDownloader(config, { showFormattedToast: () => {} }, {
      documentRef: mockDoc,
      fetchImpl: () => Promise.resolve(new Response(keyBytes, { status: 200 })),
    });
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
    const silentDl = new ManabaKeyDownloader(config, { showFormattedToast: () => {} }, {
      documentRef: mockDoc,
      fetchImpl: () => Promise.resolve(new Response(keyBytes, { status: 200 })),
    });
    silentDl.settings.downloadOpenMode = "silent";
    const r3 = await silentDl.downloadAndConvert("https://cit.manaba.jp/ct/p1/c.key", "c.key");
    assert.equal(r3.mode, "silent");
    const silentMsg = sent.find((m) => m.type === "DOWNLOAD_CONVERTED_PDF");
    assert.ok(silentMsg);
    assert.equal(silentMsg.filename, "c.pdf");
    assert.equal(clickedDownloads.length, 0);

    // 4. default モード: <a download> で保存する
    sent.length = 0;
    const defaultDl = new ManabaKeyDownloader(config, { showFormattedToast: () => {} }, {
      documentRef: mockDoc,
      fetchImpl: () => Promise.resolve(new Response(keyBytes, { status: 200 })),
    });
    defaultDl.settings.downloadOpenMode = "default";
    const r4 = await defaultDl.downloadAndConvert("https://cit.manaba.jp/ct/p1/d.key", "d.key");
    assert.equal(r4.mode, "default");
    assert.equal(clickedDownloads.length, 1);
    assert.equal(clickedDownloads[0].download, "d.pdf");
  } finally {
    globalThis.chrome = origChrome;
  }
});

Deno.test("ManabaKeyDownloader: document_start の documentElement 監視と分割パースで重複注入・二重フェッチを防ぐ", async () => {
  const origObserver = globalThis.MutationObserver;
  const configText = await Deno.readTextFile(
    new URL("../source_code/config.json", import.meta.url),
  );
  const config = JSON.parse(configText);
  const embeddedPdf = new TextEncoder().encode("%PDF-1.6\n%%EOF");
  const keyBytes = await buildTestZip([
    { name: "QuickLook/Preview.pdf", data: embeddedPdf, deflate: true },
  ]);

  let observedTarget = null;
  let observerCallback = null;
  let disconnected = false;
  globalThis.MutationObserver = class {
    constructor(cb) {
      observerCallback = cb;
    }
    observe(target) {
      observedTarget = target;
    }
    takeRecords() {
      return [];
    }
    disconnect() {
      disconnected = true;
    }
  };

  try {
    const inserted = [];
    const createdButtons = [];
    const iconAnchor = {
      href:
        "https://cit.manaba.jp/ct/page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full",
      textContent: "",
      dataset: {},
      getAttribute: (n) =>
        n === "href" ? "page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full" : null,
      insertAdjacentElement: (pos, btn) => {
        inserted.push({ target: "icon", pos, btn });
      },
    };
    const textAnchor = {
      href:
        "https://cit.manaba.jp/ct/page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full",
      textContent: "10. API.key - 2026-11-27 10:43:13",
      dataset: {},
      getAttribute: (n) =>
        n === "href" ? "page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full" : null,
      insertAdjacentElement: (pos, btn) => {
        inserted.push({ target: "text", pos, btn });
      },
    };

    let currentAnchors = [];
    const listeners = new Map();
    const docEl = { dataset: {} };
    const mockDoc = {
      readyState: "loading",
      body: null,
      documentElement: docEl,
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      removeEventListener(type, fn) {
        if (listeners.get(type) === fn) listeners.delete(type);
      },
      querySelectorAll: (sel) => (sel === "a[href]" ? currentAnchors : []),
      createElement: (tag) => {
        if (tag === "button") {
          const btn = {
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
    };

    let fetchCount = 0;
    const downloader = new ManabaKeyDownloader(config, { showFormattedToast: () => {} }, {
      documentRef: mockDoc,
      locationRef: { href: "https://cit.manaba.jp/ct/page_1930297c1673937" },
      fetchImpl: () => {
        fetchCount++;
        return Promise.resolve(new Response(keyBytes, { status: 200 }));
      },
    });

    downloader.init({ alwaysConvertKeyToPdf: true });
    assert.equal(observedTarget, docEl);
    assert.equal(createdButtons.length, 0);

    // 1. テキストなしアイコンリンクが先にパースされる → 即時「PDF準備中…」を注入
    currentAnchors = [iconAnchor];
    observerCallback([{ addedNodes: [{ nodeType: 1, dataset: {} }] }]);
    assert.equal(createdButtons.length, 1);
    assert.equal(createdButtons[0].dataset.state, "loading");
    assert.equal(createdButtons[0].textContent, "PDF準備中…");
    assert.equal(inserted.at(-1).target, "icon");
    assert.equal(iconAnchor.dataset.manabaExtKeyPreviewBound, "true");

    // 2. 次チャンクで同一 URL のテキストリンクが到着 → ボタンを増やさずテキスト横へ移動
    currentAnchors = [iconAnchor, textAnchor];
    observerCallback([{ addedNodes: [{ nodeType: 1, dataset: {} }] }]);
    assert.equal(createdButtons.length, 1);
    assert.equal(inserted.at(-1).target, "text");
    assert.equal(inserted.at(-1).btn, createdButtons[0]);
    assert.equal(iconAnchor.dataset.manabaExtKeyPreviewBound, undefined);
    assert.equal(textAnchor.dataset.manabaExtKeyPreviewBound, "true");

    // 3. DOMContentLoaded 最終パスでも重複注入・再フェッチしない
    mockDoc.readyState = "interactive";
    listeners.get("DOMContentLoaded")?.();
    await new Promise((r) => setTimeout(r, 20));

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
