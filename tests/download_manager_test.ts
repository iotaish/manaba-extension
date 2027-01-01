import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ManabaDownloadManager } from "../src/content/download_manager.ts";
import type { ExtensionConfig } from "../src/types/config.ts";
import type { BackgroundRequestMessage } from "../src/types/messages.ts";

const CONFIG = JSON.parse(
  await readFile(new URL("../src/config.json", import.meta.url), "utf8"),
) as ExtensionConfig;

function makeAnchor({
  href,
  text = "",
  download = null,
  onclick = "",
  dataset = {},
  closestMatches = [],
}: {
  href: string;
  text?: string;
  download?: string | null;
  onclick?: string;
  dataset?: Record<string, string>;
  closestMatches?: string[];
}): Element {
  return {
    href,
    textContent: text,
    dataset: { ...dataset },
    hasAttribute: (name: string) => name === "download" && download !== null,
    getAttribute: (name: string) => {
      if (name === "href") return href;
      if (name === "download") return download;
      if (name === "onclick") return onclick;
      return null;
    },
    closest: (selector: string) => {
      if (selector === "a[href]") return null;
      return closestMatches.some((token) => selector.includes(token)) ? {} : null;
    },
  } as unknown as Element;
}

test("ManabaDownloadManager.normalizeDownloadOpenMode: 有効値のみ許可し不正値は background-tab に正規化する", () => {
  assert.equal(ManabaDownloadManager.normalizeDownloadOpenMode("background-tab"), "background-tab");
  assert.equal(ManabaDownloadManager.normalizeDownloadOpenMode("silent"), "silent");
  assert.equal(ManabaDownloadManager.normalizeDownloadOpenMode("default"), "default");
  assert.equal(ManabaDownloadManager.normalizeDownloadOpenMode("invalid"), "background-tab");
  assert.equal(ManabaDownloadManager.normalizeDownloadOpenMode(undefined), "background-tab");
  assert.equal(ManabaDownloadManager.normalizeDownloadOpenMode(null), "background-tab");
});

test("ManabaDownloadManager.resolveDownloadTarget: manaba の各種添付ファイルリンクを検出し、非対象・プレビュー・.key を除外する", () => {
  const pageUrl = "https://cit.manaba.jp/ct/page_1856555c1673781";

  // 1. コースコンテンツ ?view=full PDF
  const pagePdf = makeAnchor({
    href: "page_1856555c1673781_2148599192_537934485/schedule.pdf?view=full",
    text: "schedule.pdf",
    closestMatches: [".inlineattachment"],
  });
  assert.deepEqual(
    ManabaDownloadManager.resolveDownloadTarget(pagePdf, pageUrl, { skipKeyFiles: true }),
    {
      url: "https://cit.manaba.jp/ct/page_1856555c1673781_2148599192_537934485/schedule.pdf?view=full",
      displayName: "schedule.pdf",
      requestedFilename: "",
    },
  );

  // 2. コースニュース添付 (?view=full, 日本語URLエンコード)
  const newsPdf = makeAnchor({
    href: "course_1671612_news_1945572__2417063741/12%E6%9C%887%E6%97%A5.pdf?view=full",
    text: "12月7日.pdf",
    closestMatches: [".inlineattachment"],
  });
  assert.deepEqual(
    ManabaDownloadManager.resolveDownloadTarget(
      newsPdf,
      "https://cit.manaba.jp/ct/course_1671612_news_1945572",
      { skipKeyFiles: true },
    ),
    {
      url: "https://cit.manaba.jp/ct/course_1671612_news_1945572__2417063741/12%E6%9C%887%E6%97%A5.pdf?view=full",
      displayName: "12月7日.pdf",
      requestedFilename: "",
    },
  );

  // 3. ?view=full 無しの添付パス (.zip)
  const zipAnchor = makeAnchor({
    href: "course_1671612_news_1945572__2417063741/archive.zip",
    text: "archive.zip",
  });
  assert.deepEqual(
    ManabaDownloadManager.resolveDownloadTarget(
      zipAnchor,
      "https://cit.manaba.jp/ct/course_1671612_news_1945572",
      { skipKeyFiles: true },
    ),
    {
      url: "https://cit.manaba.jp/ct/course_1671612_news_1945572__2417063741/archive.zip",
      displayName: "archive.zip",
      requestedFilename: "",
    },
  );

  // 4. レポート提出済みファイル (拡張子無しパス /ct/course_1_report_2_3)
  const reportFile = makeAnchor({
    href: "course_1673781_report_1923748_5876244",
    text: "report.pdf",
    closestMatches: [".report-form", "table.stdlist-report"],
  });
  assert.deepEqual(
    ManabaDownloadManager.resolveDownloadTarget(
      reportFile,
      "https://cit.manaba.jp/ct/course_1673781_report_1923748",
      { skipKeyFiles: true },
    ),
    {
      url: "https://cit.manaba.jp/ct/course_1673781_report_1923748_5876244",
      displayName: "report.pdf",
      requestedFilename: "",
    },
  );

  // 5. プレビュー URL は除外
  const previewAnchor = makeAnchor({
    href: "page_1856555c1673781_2148599192_537934485/schedule.pdf?view=browserpreview",
    text: "表示",
    closestMatches: [".inlineattachment"],
  });
  assert.equal(
    ManabaDownloadManager.resolveDownloadTarget(previewAnchor, pageUrl, { skipKeyFiles: true }),
    null,
  );

  // 6. .key ファイルは skipKeyFiles=true のとき除外、false のとき対象
  const keyAnchor = makeAnchor({
    href: "page_1930297c1673937_1074877316_1343291276/10.%20API.key?view=full",
    text: "10. API.key",
    closestMatches: [".inlineattachment"],
  });
  assert.equal(
    ManabaDownloadManager.resolveDownloadTarget(keyAnchor, pageUrl, { skipKeyFiles: true }),
    null,
  );
  assert.ok(
    ManabaDownloadManager.resolveDownloadTarget(keyAnchor, pageUrl, { skipKeyFiles: false }),
  );

  // 7. 通常のページ遷移リンク・外部リンク・拡張機能管理リンクは除外
  assert.equal(
    ManabaDownloadManager.resolveDownloadTarget(
      makeAnchor({ href: "course_1673781_report_1923748", text: "第1回レポート" }),
      pageUrl,
    ),
    null,
  );
  assert.equal(
    ManabaDownloadManager.resolveDownloadTarget(
      makeAnchor({ href: "https://example.com/file.pdf?view=full", text: "file.pdf" }),
      pageUrl,
    ),
    null,
  );
  assert.equal(
    ManabaDownloadManager.resolveDownloadTarget(
      makeAnchor({
        href: "page_1_2_3/file.pdf?view=full",
        dataset: { manabaExtBypass: "true" },
      }),
      pageUrl,
    ),
    null,
  );
  assert.equal(
    ManabaDownloadManager.resolveDownloadTarget(
      makeAnchor({
        href: "page_1_2_3/file.pdf?view=full",
        dataset: { manabaExtAction: "preview" },
      }),
      pageUrl,
    ),
    null,
  );
  assert.equal(
    ManabaDownloadManager.resolveDownloadTarget(
      makeAnchor({
        href: "course_1_news_2__3/index.html",
        text: "index.html",
      }),
      pageUrl,
    ),
    null,
  );

  // 8. download 属性がある場合は requestedFilename を保持
  const downloadAttrAnchor = makeAnchor({
    href: "page_1_2_3/raw.bin",
    text: "custom.bin",
    download: "custom.bin",
  });
  assert.deepEqual(ManabaDownloadManager.resolveDownloadTarget(downloadAttrAnchor, pageUrl), {
    url: "https://cit.manaba.jp/ct/page_1_2_3/raw.bin",
    displayName: "custom.bin",
    requestedFilename: "custom.bin",
  });
});

test("ManabaDownloadManager: 3モード（background-tab / silent / default）と修飾キーを正しく切り替える", async () => {
  let clickListener: ((event: MouseEvent) => void) | null = null;
  const mockDoc = {
    body: null,
    addEventListener: (_evt: string, fn: (event: MouseEvent) => void) => {
      clickListener = fn;
    },
    removeEventListener: () => {
      clickListener = null;
    },
  } as unknown as Document;

  const sentMessages: BackgroundRequestMessage[] = [];
  const toasts: Array<{
    tpl: string | undefined;
    vars: Record<string, string | number> | undefined;
    tone: string | undefined;
  }> = [];
  const manager = new ManabaDownloadManager(CONFIG, {
    documentRef: mockDoc,
    locationRef: { href: "https://cit.manaba.jp/ct/page_1856555c1673781" } as Location,
    uiManager: {
      showFormattedToast: (tpl, vars, tone) => {
        toasts.push({ tpl, vars, tone });
      },
    },
    sendMessage: (msg) => {
      sentMessages.push(msg);
      return Promise.resolve({ ok: true, id: sentMessages.length });
    },
  });

  const pdfAnchor = {
    href: "https://cit.manaba.jp/ct/page_1_2_3/handout.pdf?view=full",
    textContent: "handout.pdf",
    dataset: {},
    hasAttribute: () => false,
    getAttribute: (n: string) => (n === "href" ? "page_1_2_3/handout.pdf?view=full" : null),
    closest: (sel: string) => (sel === "a[href]" ? pdfAnchor : null),
  };

  // デフォルト（background-tab）では OPEN_BACKGROUND_TAB を送信
  manager.init({ alwaysConvertKeyToPdf: true });
  assert.equal(manager.downloadOpenMode, "background-tab");

  let prevented = 0;
  let stopped = 0;
  const fireClick = (extra: Partial<MouseEvent> = {}) => {
    clickListener?.({
      defaultPrevented: false,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      target: pdfAnchor,
      preventDefault: () => {
        prevented++;
      },
      stopPropagation: () => {
        stopped++;
      },
      ...extra,
    } as unknown as MouseEvent);
  };

  fireClick();
  fireClick();
  await Promise.resolve();
  assert.equal(prevented, 2);
  assert.equal(stopped, 2);
  assert.equal(sentMessages.length, 2);
  assert.deepEqual(sentMessages[0], {
    type: "OPEN_BACKGROUND_TAB",
    url: "https://cit.manaba.jp/ct/page_1_2_3/handout.pdf?view=full",
  });
  assert.equal(toasts.length, 0);

  // silent モードでは DOWNLOAD_FILE を送信
  manager.updateSettings({ downloadOpenMode: "silent", alwaysConvertKeyToPdf: true });
  fireClick();
  await Promise.resolve();
  assert.equal(prevented, 3);
  assert.deepEqual(sentMessages[2], {
    type: "DOWNLOAD_FILE",
    url: "https://cit.manaba.jp/ct/page_1_2_3/handout.pdf?view=full",
    filename: undefined,
  });

  // Cmd / Ctrl / Shift / 中クリックは素通りさせる
  for (const mod of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) {
    fireClick(mod);
  }
  assert.equal(prevented, 3);
  assert.equal(sentMessages.length, 3);

  // default モードでは通常クリックも素通りさせる
  manager.updateSettings({ downloadOpenMode: "default", alwaysConvertKeyToPdf: true });
  fireClick();
  assert.equal(prevented, 3);
  assert.equal(sentMessages.length, 3);

  manager.destroy();
  assert.equal(clickListener, null);
});

test("ManabaDownloadManager: openInBackgroundTab / downloadInBackground のフォールバックと HTML 応答抑止", async () => {
  const toasts: Array<{
    tpl: string | undefined;
    vars: Record<string, string | number> | undefined;
    tone: string | undefined;
  }> = [];
  let fallbackClicked = false;
  let fallbackDownloadAttr: string | null = null;
  let fallbackHref: string | null = null;
  const openedFallback: Array<{
    url: string | URL | undefined;
    name: string | undefined;
    features: string | undefined;
  }> = [];

  const mockDoc = {
    body: {
      appendChild: () => {},
    },
    createElement: () => ({
      dataset: {},
      set href(v: string) {
        fallbackHref = v;
      },
      set download(v: string) {
        fallbackDownloadAttr = v;
      },
      click: () => {
        fallbackClicked = true;
      },
      remove: () => {},
    }),
  } as unknown as Document;

  const target = {
    url: "https://cit.manaba.jp/ct/page_1_2_3/doc.pdf?view=full",
    displayName: "doc.pdf",
    requestedFilename: "renamed.pdf",
  };

  // OPEN_BACKGROUND_TAB 失敗時は window.open へフォールバック
  const bgTabManager = new ManabaDownloadManager(CONFIG, {
    documentRef: mockDoc,
    uiManager: {
      showFormattedToast: (tpl, vars, tone) => {
        toasts.push({ tpl, vars, tone });
      },
    },
    sendMessage: () => Promise.reject(new Error("Extension context invalidated")),
    openWindow: (url, name, features) => {
      openedFallback.push({ url, name, features });
      return {} as Window;
    },
  });
  const bgTabRes = await bgTabManager.openInBackgroundTab(target);
  assert.equal(bgTabRes.fallback, true);
  assert.deepEqual(openedFallback, [{ url: target.url, name: "_blank", features: "noopener" }]);

  // DOWNLOAD_FILE が html_response の場合は警告トーストのみで保存しない
  const htmlManager = new ManabaDownloadManager(CONFIG, {
    documentRef: mockDoc,
    uiManager: {
      showFormattedToast: (tpl, vars, tone) => {
        toasts.push({ tpl, vars, tone });
      },
    },
    sendMessage: () => Promise.resolve({ ok: false, reason: "html_response" }),
  });
  const htmlRes = await htmlManager.downloadInBackground(target);
  assert.equal(htmlRes.reason, "html_response");
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].tone, "warning");
  assert.equal(fallbackClicked, false);

  // DOWNLOAD_FILE 送信例外時は <a download> へフォールバック
  const errorManager = new ManabaDownloadManager(CONFIG, {
    documentRef: mockDoc,
    uiManager: {
      showFormattedToast: (tpl, vars, tone) => {
        toasts.push({ tpl, vars, tone });
      },
    },
    sendMessage: () => Promise.reject(new Error("Extension context invalidated")),
  });
  const errRes = await errorManager.downloadInBackground(target);
  assert.equal(errRes.fallback, true);
  assert.equal(fallbackClicked, true);
  assert.equal(fallbackHref, target.url);
  assert.equal(fallbackDownloadAttr, "renamed.pdf");
});
