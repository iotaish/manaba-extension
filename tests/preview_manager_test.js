import assert from "node:assert/strict";
import "../source_code/content/preview_manager.js";

const { ManabaPreviewManager } = globalThis.ManabaExt;

Deno.test("ManabaPreviewManager.resolvePreviewUrl: page_* と report_* のプレビュー URL を正しく解決しコメントプレビューは除外する", () => {
  const pagePreviewInput = {
    tagName: "INPUT",
    dataset: {},
    title: "page_1856555c1673781_2148599192_537934485/schedule.pdf?view=browserpreview",
    getAttribute: (name) => {
      if (name === "onclick") {
        return "return window.open(this.title, null, 'width=1042,height=800');";
      }
      if (name === "title") {
        return "page_1856555c1673781_2148599192_537934485/schedule.pdf?view=browserpreview";
      }
      return null;
    },
    closest: () => pagePreviewInput,
  };

  assert.equal(
    ManabaPreviewManager.resolvePreviewUrl(
      pagePreviewInput,
      "https://cit.manaba.jp/ct/page_1856555c1673781",
    ),
    "https://cit.manaba.jp/ct/page_1856555c1673781_2148599192_537934485/schedule.pdf?view=browserpreview",
  );

  const reportPreviewInput = {
    tagName: "INPUT",
    dataset: {},
    getAttribute: (name) => name === "onclick" ? "return openpreviewwindow(5876244, true)" : null,
    closest: () => reportPreviewInput,
  };

  assert.equal(
    ManabaPreviewManager.resolvePreviewUrl(
      reportPreviewInput,
      "https://cit.manaba.jp/ct/course_1673781_report_1923748",
    ),
    "https://cit.manaba.jp/ct/course_1673781_report_1923748_5876244?view=browserpreview",
  );

  const commentPreviewSubmit = {
    tagName: "INPUT",
    dataset: {},
    getAttribute: (name) =>
      name === "onclick"
        ? "return manaba.sessioncheck() && manaba.panel(this, 'commentpreview', '');"
        : null,
    closest: () => commentPreviewSubmit,
  };
  assert.equal(
    ManabaPreviewManager.resolvePreviewUrl(
      commentPreviewSubmit,
      "https://cit.manaba.jp/ct/page_1856555c1673781",
    ),
    "",
  );
});

Deno.test("ManabaPreviewManager: 複数回クリック時に異なるウィンドウ名で開いて同時表示できるようにする", async () => {
  const configText = await Deno.readTextFile(
    new URL("../source_code/config.json", import.meta.url),
  );
  const config = JSON.parse(configText);

  let listener = null;
  const mockDoc = {
    addEventListener: (_evt, fn) => {
      listener = fn;
    },
    removeEventListener: () => {},
  };

  const opened = [];
  const manager = new ManabaPreviewManager(config, {
    documentRef: mockDoc,
    locationRef: { href: "https://cit.manaba.jp/ct/course_1673781_report_1923748" },
    openWindow: (url, name, features) => {
      opened.push({ url, name, features });
      return {};
    },
  });
  manager.init({ multiPreviewEnabled: true });

  const makeTarget = (id) => ({
    dataset: {},
    getAttribute: () => `return openpreviewwindow(${id}, true)`,
    closest: function () {
      return this;
    },
  });

  let preventedCount = 0;
  let stoppedCount = 0;
  for (const id of [1001, 1002]) {
    const target = makeTarget(id);
    listener({
      defaultPrevented: false,
      button: 0,
      target,
      preventDefault: () => preventedCount++,
      stopPropagation: () => {},
      stopImmediatePropagation: () => stoppedCount++,
    });
  }

  assert.equal(preventedCount, 2);
  assert.equal(stoppedCount, 2);
  assert.equal(opened.length, 2);
  assert.notEqual(opened[0].name, opened[1].name);
  assert.equal(opened[0].url.includes("_1001?view=browserpreview"), true);
  assert.equal(opened[1].url.includes("_1002?view=browserpreview"), true);
});

Deno.test("ManabaPreviewManager.resolvePdfAttachment: コースニュースの PDF 添付をプレビュー URL へ変換し非対象を除外する", () => {
  const newsPageUrl = "https://cit.manaba.jp/ct/course_1671612_news_1945572";
  const inlinePdfAttachment = { classList: ["inlineattachment", "ct-application", "cst-pdf"] };

  const newsPdfAnchor = {
    href:
      "https://cit.manaba.jp/ct/course_1671612_news_1945572__2417063741/12%E6%9C%887%E6%97%A5%E5%BA%A7%E5%B8%AD%E8%A1%A8_%E6%83%85%E5%A0%B1%E5%B7%A5.pdf?view=full",
    textContent: "12月7日座席表_情報工.pdf",
    dataset: {},
    getAttribute: (name) =>
      name === "href"
        ? "course_1671612_news_1945572__2417063741/12%E6%9C%887%E6%97%A5%E5%BA%A7%E5%B8%AD%E8%A1%A8_%E6%83%85%E5%A0%B1%E5%B7%A5.pdf?view=full"
        : null,
    closest: (sel) => {
      if (sel === ".inlineattachment" || sel === ".inlineattachment.cst-pdf") {
        return inlinePdfAttachment;
      }
      return null;
    },
  };

  const resolved = ManabaPreviewManager.resolvePdfAttachment(newsPdfAnchor, newsPageUrl);
  assert.deepEqual(resolved, {
    normalizedUrl:
      "https://cit.manaba.jp/ct/course_1671612_news_1945572__2417063741/12%E6%9C%887%E6%97%A5%E5%BA%A7%E5%B8%AD%E8%A1%A8_%E6%83%85%E5%A0%B1%E5%B7%A5.pdf?view=full",
    previewUrl:
      "https://cit.manaba.jp/ct/course_1671612_news_1945572__2417063741/12%E6%9C%887%E6%97%A5%E5%BA%A7%E5%B8%AD%E8%A1%A8_%E6%83%85%E5%A0%B1%E5%B7%A5.pdf?view=browserpreview",
    filename: "12月7日座席表_情報工.pdf",
  });

  // .key 等 PDF 以外のファイルは除外する
  const keyAnchor = {
    href: "https://cit.manaba.jp/ct/course_1671612_news_1945572__123/slides.key?view=full",
    textContent: "slides.key",
    dataset: {},
    getAttribute: () => "course_1671612_news_1945572__123/slides.key?view=full",
    closest: (sel) => (sel === ".inlineattachment" ? {} : null),
  };
  assert.equal(ManabaPreviewManager.resolvePdfAttachment(keyAnchor, newsPageUrl), null);

  // 外部サイトの PDF リンクは除外する
  const externalPdf = {
    href: "https://example.com/public.pdf",
    textContent: "public.pdf",
    dataset: {},
    getAttribute: () => "https://example.com/public.pdf",
    closest: (sel) => (sel === ".inlineattachment" ? {} : null),
  };
  assert.equal(ManabaPreviewManager.resolvePdfAttachment(externalPdf, newsPageUrl), null);

  // レポート提出テーブル内のリンクは誤注入しない
  const reportTablePdf = {
    href: "https://cit.manaba.jp/ct/course_1_report_2_3/sub.pdf",
    textContent: "sub.pdf",
    dataset: {},
    getAttribute: () => "course_1_report_2_3/sub.pdf",
    closest: (sel) => (sel.includes("table.stdlist-report") ? {} : null),
  };
  assert.equal(
    ManabaPreviewManager.resolvePdfAttachment(
      reportTablePdf,
      "https://cit.manaba.jp/ct/course_1_report_2",
    ),
    null,
  );
});

Deno.test("ManabaPreviewManager.injectPdfPreviewButtons: コースニュース PDF にのみボタンを1つ注入し既存ボタン付きや無効化設定に対応する", async () => {
  const configText = await Deno.readTextFile(
    new URL("../source_code/config.json", import.meta.url),
  );
  const config = JSON.parse(configText);

  const newsHref =
    "course_1671612_news_1945572__2417063741/12%E6%9C%887%E6%97%A5%E5%BA%A7%E5%B8%AD%E8%A1%A8_%E6%83%85%E5%A0%B1%E5%B7%A5.pdf?view=full";
  const newsFullHref = `https://cit.manaba.jp/ct/${newsHref}`;

  const newsInlineContainer = {
    querySelector: () => null,
    querySelectorAll: () => [newsIconAnchor, newsTextAnchor],
  };

  let iconInserted = false;
  let textInsertedBtn = null;
  let clickHandler = null;
  let removedCount = 0;

  const newsIconAnchor = {
    href: newsFullHref,
    textContent: "",
    dataset: {},
    getAttribute: (n) => (n === "href" ? newsHref : null),
    closest: (sel) => {
      if (sel.includes(".inlineattachment")) return newsInlineContainer;
      return null;
    },
    insertAdjacentElement: () => {
      iconInserted = true;
    },
  };
  const newsTextAnchor = {
    href: newsFullHref,
    textContent: "12月7日座席表_情報工.pdf",
    dataset: {},
    getAttribute: (n) => (n === "href" ? newsHref : null),
    closest: (sel) => {
      if (sel.includes(".inlineattachment")) return newsInlineContainer;
      return null;
    },
    insertAdjacentElement: (_pos, btn) => {
      textInsertedBtn = btn;
    },
  };

  // 既に manaba 標準の「表示」ボタンがある page_* の PDF 添付
  const existingPreviewControl = {
    dataset: {},
    getAttribute: (n) =>
      n === "onclick"
        ? "return window.open(this.title, null, 'width=1042,height=800');"
        : n === "title"
        ? "page_1_2_3/existing.pdf?view=browserpreview"
        : null,
    closest: () => existingPreviewControl,
  };
  const existingInlineContainer = {
    querySelector: () => null,
    querySelectorAll: () => [existingAnchor, existingPreviewControl],
  };
  let existingInserted = false;
  const existingAnchor = {
    href: "https://cit.manaba.jp/ct/page_1_2_3/existing.pdf?view=full",
    textContent: "existing.pdf",
    dataset: {},
    getAttribute: (n) => (n === "href" ? "page_1_2_3/existing.pdf?view=full" : null),
    closest: (sel) => (sel.includes(".inlineattachment") ? existingInlineContainer : null),
    insertAdjacentElement: () => {
      existingInserted = true;
    },
  };

  const mockDoc = {
    body: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelectorAll: (sel) => {
      if (sel === "a[href]") return [newsIconAnchor, newsTextAnchor, existingAnchor];
      if (sel === '[data-manaba-ext-action="preview"][data-manaba-ext-preview-kind="pdf"]') {
        return textInsertedBtn ? [textInsertedBtn] : [];
      }
      if (sel === "[data-manaba-ext-pdf-preview-bound]") {
        return [newsTextAnchor];
      }
      return [];
    },
    createElement: () => {
      const btn = {
        type: "",
        className: "",
        dataset: {},
        textContent: "",
        title: "",
        addEventListener: (_evt, fn) => {
          clickHandler = fn;
        },
        remove: () => {
          removedCount++;
        },
      };
      return btn;
    },
  };

  const opened = [];
  const manager = new ManabaPreviewManager(config, {
    documentRef: mockDoc,
    locationRef: { href: "https://cit.manaba.jp/ct/course_1671612_news_1945572" },
    openWindow: (url, name, features) => {
      opened.push({ url, name, features });
      return {};
    },
  });

  manager.init({ multiPreviewEnabled: true, pdfPreviewEnabled: true });

  assert.equal(iconInserted, false);
  assert.equal(existingInserted, false);
  assert.ok(textInsertedBtn);
  assert.equal(textInsertedBtn.dataset.manabaExtPreviewKind, "pdf");
  assert.equal(textInsertedBtn.dataset.state, "ready");
  assert.equal(textInsertedBtn.textContent, "PDF表示");

  clickHandler({ preventDefault: () => {}, stopPropagation: () => {} });
  assert.equal(opened.length, 1);
  assert.equal(
    opened[0].url,
    "https://cit.manaba.jp/ct/course_1671612_news_1945572__2417063741/12%E6%9C%887%E6%97%A5%E5%BA%A7%E5%B8%AD%E8%A1%A8_%E6%83%85%E5%A0%B1%E5%B7%A5.pdf?view=browserpreview",
  );
  assert.equal(opened[0].name, "manaba_ext_preview_1");

  // 設定 OFF にすると注入ボタンを削除する
  manager.updateSettings({ multiPreviewEnabled: true, pdfPreviewEnabled: false });
  assert.equal(removedCount, 1);
  assert.equal(newsTextAnchor.dataset.manabaExtPdfPreviewBound, undefined);
});

Deno.test("ManabaPreviewManager.openPreviewWindow: previewOpenMode が tab のとき windowFeatures なしで新規タブとして開く", async () => {
  const configText = await Deno.readTextFile(
    new URL("../source_code/config.json", import.meta.url),
  );
  const config = JSON.parse(configText);

  const opened = [];
  const manager = new ManabaPreviewManager(config, {
    documentRef: { addEventListener: () => {}, removeEventListener: () => {} },
    locationRef: { href: "https://cit.manaba.jp/ct/course_1673781_report_1923748" },
    openWindow: (url, name, features) => {
      opened.push({ url, name, features });
      return {};
    },
  });

  // デフォルト（未指定）は tab モードで、width/height を渡さない
  manager.init({ multiPreviewEnabled: true });
  assert.equal(manager.previewOpenMode, "tab");
  manager.openPreviewWindow("https://cit.manaba.jp/ct/course_1_report_2_3?view=browserpreview");
  assert.equal(opened.length, 1);
  assert.equal(opened[0].features, undefined);
  assert.equal(opened[0].name, "manaba_ext_preview_1");

  // popup モードでは従来どおり windowFeatures を渡す
  manager.updateSettings({ multiPreviewEnabled: true, previewOpenMode: "popup" });
  assert.equal(manager.previewOpenMode, "popup");
  manager.openPreviewWindow("https://cit.manaba.jp/ct/course_1_report_2_4?view=browserpreview");
  assert.equal(opened.length, 2);
  assert.match(String(opened[1].features), /width=1042/);
  assert.match(String(opened[1].features), /height=800/);

  // 不正な値は tab に正規化される
  manager.updateSettings({ multiPreviewEnabled: true, previewOpenMode: "invalid" });
  assert.equal(manager.previewOpenMode, "tab");
  manager.openPreviewWindow("https://cit.manaba.jp/ct/course_1_report_2_5?view=browserpreview");
  assert.equal(opened[2].features, undefined);

  // 複数同時表示 OFF + tab モードでは固有名で同一タブを再利用し、features は渡さない
  manager.updateSettings({ multiPreviewEnabled: false, previewOpenMode: "tab" });
  manager.openPreviewWindow("https://cit.manaba.jp/ct/course_1_report_2_6?view=browserpreview");
  assert.equal(opened[3].name, "manaba_ext_preview_single");
  assert.equal(opened[3].features, undefined);
});

Deno.test("ManabaPreviewManager: document_start 時はクリック横取りのみ即時有効化し PDF ボタン注入は DOMContentLoaded まで遅延する", async () => {
  const configText = await Deno.readTextFile(
    new URL("../source_code/config.json", import.meta.url),
  );
  const config = JSON.parse(configText);
  const listeners = new Map();
  let inserted = false;
  let clickHandler = null;

  const pdfAnchor = {
    href: "https://cit.manaba.jp/ct/course_1_news_2__3/doc.pdf?view=full",
    textContent: "doc.pdf",
    dataset: {},
    getAttribute: (n) => (n === "href" ? "course_1_news_2__3/doc.pdf?view=full" : null),
    closest: () => null,
    insertAdjacentElement: () => {
      inserted = true;
    },
  };

  const mockDoc = {
    readyState: "loading",
    body: null,
    addEventListener(type, fn) {
      listeners.set(type, fn);
      if (type === "click") clickHandler = fn;
    },
    removeEventListener(type, fn) {
      if (listeners.get(type) === fn) listeners.delete(type);
    },
    querySelectorAll: (sel) => (sel === "a[href]" ? [pdfAnchor] : []),
    createElement: () => ({
      type: "",
      className: "",
      dataset: {},
      textContent: "",
      title: "",
      addEventListener: () => {},
    }),
  };

  const opened = [];
  const manager = new ManabaPreviewManager(config, {
    documentRef: mockDoc,
    locationRef: { href: "https://cit.manaba.jp/ct/course_1_news_2" },
    openWindow: (url, name) => {
      opened.push({ url, name });
      return {};
    },
  });

  manager.init({ multiPreviewEnabled: true, previewOpenMode: "tab", pdfPreviewEnabled: true });

  // loading 中はクリック横取りのみ有効で、PDF ボタンはまだ注入しない
  assert.equal(typeof clickHandler, "function");
  assert.equal(inserted, false);
  const fakeButton = {
    tagName: "INPUT",
    dataset: {},
    getAttribute: (name) => name === "onclick" ? "return openpreviewwindow(1001, true)" : null,
    closest: () => fakeButton,
  };
  clickHandler({
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: fakeButton,
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {},
  });
  assert.equal(opened.length, 1);

  // DOMContentLoaded 後に PDF プレビューボタンが注入される
  mockDoc.readyState = "interactive";
  listeners.get("DOMContentLoaded")?.();
  assert.equal(inserted, true);

  manager.destroy();
});
