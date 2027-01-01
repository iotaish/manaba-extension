import { test } from "bun:test";
import assert from "node:assert/strict";
import { ManabaTextPreviewManager } from "../src/content/text_preview_manager.ts";
import type { BackgroundRequestMessage } from "../src/types/messages.ts";

interface MockEvent {
  type: string;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

interface MockEl {
  tagName: string;
  dataset: Record<string, string | undefined>;
  children: MockEl[];
  parentElement: MockEl | null;
  textContent: string;
  title: string;
  disabled: boolean;
  removed: boolean;
  inserted: MockEl[];
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, fn: (event: MockEvent) => unknown): void;
  dispatchEvent(event: MockEvent): Promise<void>;
  appendChild(child: MockEl): MockEl;
  insertAdjacentElement(_position: string, element: MockEl): MockEl;
  querySelector(): MockEl | Record<string, never> | null;
  querySelectorAll(): MockEl[];
  closest(): { querySelector: () => Record<string, never> | null } | null;
  remove(): void;
}

function makeEl(tagName = "div"): MockEl {
  const listeners = new Map<string, Array<(event: MockEvent) => unknown>>();
  const attrs = new Map<string, string>();
  return {
    tagName: tagName.toUpperCase(),
    dataset: {},
    children: [],
    parentElement: null,
    textContent: "",
    title: "",
    disabled: false,
    removed: false,
    inserted: [],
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
    closest() {
      return null;
    },
    remove() {
      this.removed = true;
    },
  };
}

function makeAnchor(
  href: string,
  text: string,
  options: {
    dataset?: Record<string, string | undefined>;
    download?: string | null;
    closest?: () => { querySelector: () => Record<string, never> | null } | null;
  } = {},
): MockEl {
  const el = makeEl("a");
  el.textContent = text;
  el.dataset = options.dataset ?? {};
  el.getAttribute = (name) => {
    if (name === "href") return href;
    if (name === "download") return options.download ?? null;
    return null;
  };
  if (options.closest) el.closest = options.closest;
  return el;
}

function makeDoc(anchors: MockEl[]) {
  return {
    body: makeEl("body"),
    querySelector() {
      return null;
    },
    querySelectorAll(selector: string) {
      if (selector === "a[href]") return anchors;
      return [];
    },
    createElement(tagName: string) {
      return makeEl(tagName);
    },
  };
}

test("ManabaTextPreviewManager.isTargetFilename: 対象拡張子を判定し .pdf / .key を除外する", () => {
  for (const name of [
    "readme.md",
    "readme.markdown",
    "notes.txt",
    "script.py",
    "app.ts",
    "style.css",
    "data.json",
    "page.html",
    "query.sql",
    "app.log",
  ]) {
    assert.equal(ManabaTextPreviewManager.isTargetFilename(name), true, name);
  }
  assert.equal(
    ManabaTextPreviewManager.isTargetFilename("page_1c100_2/13.%20PubSub.md?view=full"),
    true,
  );
  for (const name of ["slides.pdf", "deck.key", "image.png", "archive.zip", "no-extension"]) {
    assert.equal(ManabaTextPreviewManager.isTargetFilename(name), false, name);
  }
  assert.equal(ManabaTextPreviewManager.detectExtension("dir/file.MD?view=full"), "md");
  assert.equal(ManabaTextPreviewManager.detectExtension("noext"), "");
});

test("ManabaTextPreviewManager.resolveTextAttachment: 対象リンクを解決し対象外を除外する", () => {
  const base = "https://cit.manaba.jp/ct/page_1c100";
  const md = ManabaTextPreviewManager.resolveTextAttachment(
    makeAnchor("page_1c100_9/readme.md?view=full", "readme.md") as unknown as Element,
    base,
  );
  assert.deepEqual(md, {
    url: "https://cit.manaba.jp/ct/page_1c100_9/readme.md?view=full",
    filename: "readme.md",
  });

  // download 属性の拡張子でも対象判定する
  const byDownload = ManabaTextPreviewManager.resolveTextAttachment(
    makeAnchor("page_1c100_9/download?id=1", "ダウンロード", {
      download: "notes.txt",
    }) as unknown as Element,
    base,
  );
  assert.equal(byDownload?.filename, "notes.txt");

  assert.equal(
    ManabaTextPreviewManager.resolveTextAttachment(
      makeAnchor("page_1c100_9/slides.pdf?view=full", "slides.pdf") as unknown as Element,
      base,
    ),
    null,
  );
  assert.equal(
    ManabaTextPreviewManager.resolveTextAttachment(
      makeAnchor("javascript:alert(1)", "x") as unknown as Element,
      base,
    ),
    null,
  );
  assert.equal(
    ManabaTextPreviewManager.resolveTextAttachment(
      makeAnchor("page_1c100_9/readme.md", "readme.md", {
        dataset: { manabaExtAction: "preview" },
      }) as unknown as Element,
      base,
    ),
    null,
  );
});

test("ManabaTextPreviewManager: 対象リンクへボタンを注入し重複・既存コントロールを除外する", () => {
  const mdAnchor = makeAnchor("page_2c100_9/readme.md?view=full", "readme.md");
  const imageOnlyDuplicate = makeAnchor("page_2c100_9/readme.md?view=full", "");
  const pdfAnchor = makeAnchor("page_2c100_9/slides.pdf?view=full", "slides.pdf");
  const keyAnchor = makeAnchor("page_2c100_9/deck.key?view=full", "deck.key");
  const alreadyBound = makeAnchor("page_2c100_9/bound.md?view=full", "bound.md", {
    dataset: { manabaExtTextPreviewBound: "true" },
  });
  const controlledContainer = { querySelector: () => ({}) };
  const controlledAnchor = makeAnchor("page_2c100_9/controlled.md?view=full", "controlled.md", {
    closest: () => controlledContainer,
  });
  const doc = makeDoc([
    imageOnlyDuplicate,
    mdAnchor,
    pdfAnchor,
    keyAnchor,
    alreadyBound,
    controlledAnchor,
  ]);

  const manager = new ManabaTextPreviewManager(
    {},
    {
      documentRef: doc as unknown as Document,
      locationRef: { href: "https://cit.manaba.jp/ct/page_2c100" },
      fetchImpl: () => Promise.reject(new Error("unused")),
      openWindow: () => null,
      sendMessage: () => Promise.resolve({ ok: true }),
    },
  );
  manager.init({ textPreviewEnabled: true });

  // テキストを持つ md リンク1件だけに注入される（画像だけの重複・pdf・key・既存コントロールは除外）
  assert.equal(mdAnchor.inserted.length, 1);
  assert.equal(imageOnlyDuplicate.inserted.length, 0);
  assert.equal(pdfAnchor.inserted.length, 0);
  assert.equal(keyAnchor.inserted.length, 0);
  assert.equal(alreadyBound.inserted.length, 0);
  assert.equal(controlledAnchor.inserted.length, 0);

  const button = mdAnchor.inserted[0];
  assert.equal(button.dataset.manabaExtAction, "text-preview");
  assert.equal(button.dataset.state, "ready");
  assert.equal(button.textContent, "テキスト表示");
  assert.equal(button.title.includes("readme.md"), true);
  assert.equal(mdAnchor.dataset.manabaExtTextPreviewBound, "true");
  assert.equal(manager.injectedButtons.length, 1);

  manager.destroy();
  assert.equal(button.removed, true);
});

test("ManabaTextPreviewManager: tab モード（既定）は背景送信でプレビューを開く", async () => {
  const mdAnchor = makeAnchor("page_3c100_9/readme.md?view=full", "readme.md");
  const doc = makeDoc([mdAnchor]);
  const sentMessages: BackgroundRequestMessage[] = [];
  const openedWindows: Array<[string | URL | undefined, string | undefined, string | undefined]> =
    [];

  const manager = new ManabaTextPreviewManager(
    {},
    {
      documentRef: doc as unknown as Document,
      locationRef: { href: "https://cit.manaba.jp/ct/page_3c100" },
      fetchImpl: (url, options) => {
        assert.equal(String(url), "https://cit.manaba.jp/ct/page_3c100_9/readme.md?view=full");
        assert.deepEqual(options, { credentials: "include" });
        return Promise.resolve(
          new Response("# タイトル\n\n本文です。", {
            headers: { "content-type": "text/markdown; charset=utf-8" },
          }),
        );
      },
      openWindow: (...args) => {
        openedWindows.push([args[0], args[1], args[2]]);
        return {} as Window;
      },
      sendMessage: (message) => {
        sentMessages.push(message);
        return Promise.resolve({ ok: true });
      },
    },
  );
  manager.init({});

  const button = mdAnchor.inserted[0];
  await button.dispatchEvent({
    type: "click",
    preventDefault: () => {},
    stopPropagation: () => {},
  });

  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].type, "OPEN_PREVIEW_HTML_TAB");
  assert.equal(sentMessages[0].filename, "readme.md");
  const html = String(sentMessages[0].html ?? "");
  assert.equal(html.includes("<h1>タイトル</h1>"), true);
  assert.equal(html.includes("default-src 'none'"), true);
  assert.equal(openedWindows.length, 0);
  assert.equal(button.dataset.state, "ready");
  assert.equal(button.disabled, false);
});

test("ManabaTextPreviewManager: tab モードで背景送信が使えない場合は Blob URL の _blank にフォールバックする", async () => {
  const originalCreateObjectURL = globalThis.URL.createObjectURL;
  globalThis.URL.createObjectURL = () => "blob:mock-preview";
  try {
    const mdAnchor = makeAnchor("page_4c100_9/readme.md?view=full", "readme.md");
    const doc = makeDoc([mdAnchor]);
    const openedWindows: Array<[string | URL | undefined, string | undefined, string | undefined]> =
      [];

    const manager = new ManabaTextPreviewManager(
      {},
      {
        documentRef: doc as unknown as Document,
        locationRef: { href: "https://cit.manaba.jp/ct/page_4c100" },
        fetchImpl: () =>
          Promise.resolve(
            new Response("plain text", { headers: { "content-type": "text/plain" } }),
          ),
        openWindow: (...args) => {
          openedWindows.push([args[0], args[1], args[2]]);
          return {} as Window;
        },
        sendMessage: () => Promise.reject(new Error("no receiving end")),
      },
    );
    manager.init({});

    await mdAnchor.inserted[0].dispatchEvent({ type: "click" });
    assert.equal(openedWindows.length, 1);
    assert.equal(openedWindows[0][0], "blob:mock-preview");
    assert.equal(openedWindows[0][1], "_blank");
  } finally {
    globalThis.URL.createObjectURL = originalCreateObjectURL;
  }
});

test("ManabaTextPreviewManager: popup モードは一意名の Blob URL ウィンドウで開き背景送信しない", async () => {
  const originalCreateObjectURL = globalThis.URL.createObjectURL;
  globalThis.URL.createObjectURL = () => "blob:mock-popup";
  try {
    const codeAnchor = makeAnchor("page_5c100_9/app.py?view=full", "app.py");
    const doc = makeDoc([codeAnchor]);
    const openedWindows: Array<[string | URL | undefined, string | undefined, string | undefined]> =
      [];
    const sentMessages: BackgroundRequestMessage[] = [];

    const manager = new ManabaTextPreviewManager(
      {},
      {
        documentRef: doc as unknown as Document,
        locationRef: { href: "https://cit.manaba.jp/ct/page_5c100" },
        fetchImpl: () =>
          Promise.resolve(
            new Response("print(1)", { headers: { "content-type": "text/x-python" } }),
          ),
        openWindow: (...args) => {
          openedWindows.push([args[0], args[1], args[2]]);
          return {} as Window;
        },
        sendMessage: (message) => {
          sentMessages.push(message);
          return Promise.resolve({ ok: true });
        },
      },
    );
    manager.init({ previewOpenMode: "popup" });

    await codeAnchor.inserted[0].dispatchEvent({ type: "click" });
    await codeAnchor.inserted[0].dispatchEvent({ type: "click" });

    assert.equal(sentMessages.length, 0);
    assert.equal(openedWindows.length, 2);
    assert.equal(openedWindows[0][0], "blob:mock-popup");
    assert.equal(openedWindows[0][1]?.startsWith("manaba_ext_text_preview_"), true);
    assert.notEqual(openedWindows[0][1], openedWindows[1][1]);
    assert.equal(openedWindows[0][2]?.includes("width=1042"), true);
  } finally {
    globalThis.URL.createObjectURL = originalCreateObjectURL;
  }
});

test("ManabaTextPreviewManager: HTML ログイン応答はトースト通知して中止する（.html 自体は例外）", async () => {
  const loginHtml = "<!DOCTYPE html><html><body>login</body></html>";
  const toasts: Array<{ message: string; tone?: string }> = [];
  const ui = { showToast: (message: string, tone?: string) => toasts.push({ message, tone }) };

  // .md への text/html 応答 → ログイン画面とみなして中止
  const mdAnchor = makeAnchor("page_6c100_9/readme.md?view=full", "readme.md");
  const doc = makeDoc([mdAnchor]);
  const sentMessages: BackgroundRequestMessage[] = [];
  const manager = new ManabaTextPreviewManager(
    {},
    {
      documentRef: doc as unknown as Document,
      locationRef: { href: "https://cit.manaba.jp/ct/page_6c100" },
      fetchImpl: () =>
        Promise.resolve(
          new Response(loginHtml, { headers: { "content-type": "text/html; charset=utf-8" } }),
        ),
      openWindow: () => {
        throw new Error("should not open");
      },
      sendMessage: (message) => {
        sentMessages.push(message);
        return Promise.resolve({ ok: true });
      },
      uiManager: ui,
    },
  );
  manager.init({});

  const button = mdAnchor.inserted[0];
  await button.dispatchEvent({ type: "click" });
  assert.equal(sentMessages.length, 0);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].tone, "warning");
  assert.equal(button.dataset.state, "ready");

  // .html ファイル自身への text/html 応答 → ログイン判定せずプレビューする
  const htmlAnchor = makeAnchor("page_6c100_9/page.html?view=full", "page.html");
  const doc2 = makeDoc([htmlAnchor]);
  const sentMessages2: BackgroundRequestMessage[] = [];
  const manager2 = new ManabaTextPreviewManager(
    {},
    {
      documentRef: doc2 as unknown as Document,
      locationRef: { href: "https://cit.manaba.jp/ct/page_6c100" },
      fetchImpl: () =>
        Promise.resolve(
          new Response("<p>content</p>", { headers: { "content-type": "text/html" } }),
        ),
      openWindow: () => null,
      sendMessage: (message) => {
        sentMessages2.push(message);
        return Promise.resolve({ ok: true });
      },
    },
  );
  manager2.init({});
  await htmlAnchor.inserted[0].dispatchEvent({ type: "click" });
  assert.equal(sentMessages2.length, 1);
  assert.equal(sentMessages2[0].type, "OPEN_PREVIEW_HTML_TAB");
  assert.equal(sentMessages2[0].filename, "page.html");
});

test("ManabaTextPreviewManager: OFF 設定では注入せず destroy で削除する", () => {
  const mdAnchor = makeAnchor("page_7c100_9/readme.md?view=full", "readme.md");
  const doc = makeDoc([mdAnchor]);
  const manager = new ManabaTextPreviewManager(
    {},
    {
      documentRef: doc as unknown as Document,
      locationRef: { href: "https://cit.manaba.jp/ct/page_7c100" },
      fetchImpl: () => Promise.reject(new Error("unused")),
      openWindow: () => null,
      sendMessage: () => Promise.resolve({ ok: true }),
    },
  );

  manager.init({ textPreviewEnabled: false });
  assert.equal(mdAnchor.inserted.length, 0);

  manager.updateSettings({ textPreviewEnabled: true });
  assert.equal(mdAnchor.inserted.length, 1);
  manager.updateSettings({ textPreviewEnabled: false });
  assert.equal(mdAnchor.inserted[0].removed, true);
});
