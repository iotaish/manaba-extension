import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ManabaAutoLinker } from "../src/content/auto_linker.ts";

/* ---------------------------------------------------------------------------
 * 最小モック DOM（auto_linker.ts が使用する API のみを実装）
 * ------------------------------------------------------------------------- */

type MockNode = MockTextNode | MockElement | MockDocument;

class MockTextNode {
  nodeType: number;
  nodeValue: string;
  ownerDocument: MockDocument;
  parentNode: MockNode | null;

  constructor(text: string, ownerDocument: MockDocument) {
    this.nodeType = 3;
    this.nodeValue = text;
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
  }

  get parentElement(): MockElement | null {
    return this.parentNode && this.parentNode.nodeType === 1
      ? (this.parentNode as MockElement)
      : null;
  }

  get textContent(): string {
    return this.nodeValue;
  }

  set textContent(value: string) {
    this.nodeValue = value;
  }
}

class MockElement {
  nodeType: number;
  tagName: string;
  ownerDocument: MockDocument;
  parentNode: MockNode | null;
  childNodes: Array<MockTextNode | MockElement>;
  attributes: Map<string, string>;
  normalizeCount: number;

  constructor(tagName: string, ownerDocument: MockDocument) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.childNodes = [];
    this.attributes = new Map();
    this.normalizeCount = 0;
  }

  get parentElement(): MockElement | null {
    return this.parentNode && this.parentNode.nodeType === 1
      ? (this.parentNode as MockElement)
      : null;
  }

  get className(): string {
    return this.getAttribute("class") || "";
  }

  set className(value: string) {
    this.setAttribute("class", value);
  }

  get textContent(): string {
    return this.childNodes.map((node) => node.textContent).join("");
  }

  set textContent(value: string) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (value) this.appendChild(this.ownerDocument.createTextNode(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) ?? null) : null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  appendChild(node: MockTextNode | MockElement): MockTextNode | MockElement {
    return this.insertBefore(node, null);
  }

  insertBefore(
    node: MockTextNode | MockElement,
    ref: MockTextNode | MockElement | null,
  ): MockTextNode | MockElement {
    if (node.parentNode && "removeChild" in node.parentNode) {
      node.parentNode.removeChild(node);
    }
    const index = ref ? this.childNodes.indexOf(ref) : -1;
    if (index === -1) {
      this.childNodes.push(node);
    } else {
      this.childNodes.splice(index, 0, node);
    }
    node.parentNode = this;
    return node;
  }

  removeChild(node: MockTextNode | MockElement): MockTextNode | MockElement {
    const index = this.childNodes.indexOf(node);
    if (index !== -1) this.childNodes.splice(index, 1);
    node.parentNode = null;
    return node;
  }

  normalize(): void {
    this.normalizeCount++;
    const merged: Array<MockTextNode | MockElement> = [];
    for (const node of this.childNodes) {
      const prev = merged[merged.length - 1];
      if (node.nodeType === 3 && prev && prev.nodeType === 3) {
        (prev as MockTextNode).nodeValue += (node as MockTextNode).nodeValue;
        node.parentNode = null;
      } else {
        merged.push(node);
      }
    }
    this.childNodes = merged;
  }

  querySelectorAll(selector: string): MockElement[] {
    const results: MockElement[] = [];
    const walk = (node: MockElement) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        const el = child as MockElement;
        if (matchSelector(el, selector)) results.push(el);
        walk(el);
      }
    };
    walk(this);
    return results;
  }
}

class MockDocument {
  nodeType: number;
  documentElement: MockElement;
  body: MockElement;

  constructor() {
    this.nodeType = 9;
    this.documentElement = new MockElement("html", this);
    this.documentElement.parentNode = this;
    this.body = new MockElement("body", this);
    this.documentElement.appendChild(this.body);
  }

  createElement(tagName: string): MockElement {
    return new MockElement(tagName, this);
  }

  createTextNode(text: string): MockTextNode {
    return new MockTextNode(text, this);
  }

  querySelectorAll(selector: string): MockElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

/* 最小セレクタエンジン（タグ・.class・[attr]・[attr="value"]・子孫結合・カンマ区切り） */

function matchSelector(el: MockElement, selector: string): boolean {
  return selector.split(",").some((group) => matchGroup(el, group.trim()));
}

function matchGroup(el: MockElement, group: string): boolean {
  const parts = group.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  if (!matchSimple(el, parts[parts.length - 1])) return false;
  let ancestor = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i--) {
    while (ancestor && !matchSimple(ancestor, parts[i])) {
      ancestor = ancestor.parentElement;
    }
    if (!ancestor) return false;
    ancestor = ancestor.parentElement;
  }
  return true;
}

function matchSimple(el: MockElement, simple: string): boolean {
  if (el?.nodeType !== 1) return false;
  const re = /(\[[\w-]+(?:="[^"]*")?\])|(\.[\w-]+)|([a-zA-Z][\w-]*)|(\*)/g;
  let matchedAny = false;
  let match = re.exec(simple);
  while (match !== null) {
    matchedAny = true;
    if (match[1]) {
      const inner = match[1].slice(1, -1);
      const eq = inner.indexOf("=");
      if (eq === -1) {
        if (!el.hasAttribute(inner)) return false;
      } else {
        const name = inner.slice(0, eq);
        const value = inner.slice(eq + 1).replace(/^"|"$/g, "");
        if (el.getAttribute(name) !== value) return false;
      }
    } else if (match[2]) {
      const cls = match[2].slice(1);
      if (!el.className.split(/\s+/).includes(cls)) return false;
    } else if (match[3]) {
      if (el.tagName !== match[3].toUpperCase()) return false;
    }
    match = re.exec(simple);
  }
  return matchedAny;
}

function h(
  doc: MockDocument,
  tagName: string,
  {
    class: className,
    text,
    attrs,
  }: { class?: string; text?: string; attrs?: Record<string, string> } = {},
): MockElement {
  const el = doc.createElement(tagName);
  if (className) el.setAttribute("class", className);
  for (const [name, value] of Object.entries(attrs || {})) {
    el.setAttribute(name, value);
  }
  if (text != null) el.appendChild(doc.createTextNode(text));
  return el;
}

/* ---------------------------------------------------------------------------
 * extractUrlsFromText
 * ------------------------------------------------------------------------- */

test("ManabaAutoLinker.extractUrlsFromText: 日本語文中の URL を位置付きで検出する", () => {
  const text = "詳細はhttps://example.com/pathです。";
  const found = ManabaAutoLinker.extractUrlsFromText(text);
  assert.equal(found.length, 1);
  assert.equal(found[0].url, "https://example.com/path");
  assert.equal(found[0].text, "https://example.com/path");
  assert.equal(found[0].start, 3);
  assert.equal(found[0].end, 3 + "https://example.com/path".length);
  // 検出範囲の前後が元のテキストと一致する
  assert.equal(text.slice(0, found[0].start), "詳細は");
  assert.equal(text.slice(found[0].end), "です。");
});

test("ManabaAutoLinker.extractUrlsFromText: 複数の URL を検出する", () => {
  const text = "みてhttps://example.com/aとhttps://example.org/b？";
  const found = ManabaAutoLinker.extractUrlsFromText(text);
  assert.deepEqual(
    found.map((f) => f.url),
    ["https://example.com/a", "https://example.org/b"],
  );
  assert.equal(text.slice(found[0].end, found[1].start), "と");
});

test("ManabaAutoLinker.extractUrlsFromText: 末尾の ASCII 記号を除外する", () => {
  for (const suffix of [".", ",", ";", ":", "!", "?"]) {
    const found = ManabaAutoLinker.extractUrlsFromText(`https://example.com/foo${suffix}`);
    assert.equal(found.length, 1, `suffix: ${suffix}`);
    assert.equal(found[0].url, "https://example.com/foo", `suffix: ${suffix}`);
  }
  // クエリ文字列の途中の記号は保持される
  const found = ManabaAutoLinker.extractUrlsFromText("https://example.com/search?q=a&b=c");
  assert.equal(found[0].url, "https://example.com/search?q=a&b=c");
});

test("ManabaAutoLinker.extractUrlsFromText: 末尾の日本語句読点・閉じ括弧を除外する", () => {
  for (const suffix of [
    "。",
    "、",
    "！",
    "？",
    "）",
    "」",
    "』",
    "】",
    "〕",
    "〉",
    "》",
    "”",
    "’",
    "・",
  ]) {
    const found = ManabaAutoLinker.extractUrlsFromText(`https://example.com/foo${suffix}`);
    assert.equal(found.length, 1, `suffix: ${suffix}`);
    assert.equal(found[0].url, "https://example.com/foo", `suffix: ${suffix}`);
  }
});

test("ManabaAutoLinker.extractUrlsFromText: 閉じ括弧は過剰分だけトリムし均衡括弧は保持する", () => {
  // 仕様例: (https://example.com/a_(b)) → https://example.com/a_(b)
  {
    const found = ManabaAutoLinker.extractUrlsFromText("(https://example.com/a_(b))");
    assert.equal(found.length, 1);
    assert.equal(found[0].url, "https://example.com/a_(b)");
    assert.equal(found[0].start, 1);
    assert.equal(found[0].end, 1 + "https://example.com/a_(b)".length);
  }
  // 開き括弧のない閉じ括弧は取り除かれる
  {
    const found = ManabaAutoLinker.extractUrlsFromText("https://example.com/foo)");
    assert.equal(found[0].url, "https://example.com/foo");
  }
  // 角括弧も同様
  {
    const found = ManabaAutoLinker.extractUrlsFromText("https://example.com/a[1]]");
    assert.equal(found[0].url, "https://example.com/a[1]");
  }
  // 均衡している括弧はトリムしない
  {
    const found = ManabaAutoLinker.extractUrlsFromText("https://example.com/a_(b)");
    assert.equal(found[0].url, "https://example.com/a_(b)");
  }
  {
    const found = ManabaAutoLinker.extractUrlsFromText("https://example.com/a[1]");
    assert.equal(found[0].url, "https://example.com/a[1]");
  }
});

test("ManabaAutoLinker.extractUrlsFromText: javascript:/data:/file: を検出しない", () => {
  assert.deepEqual(ManabaAutoLinker.extractUrlsFromText("javascript:alert(1)"), []);
  assert.deepEqual(ManabaAutoLinker.extractUrlsFromText("data:text/html;base64,PGI+"), []);
  assert.deepEqual(ManabaAutoLinker.extractUrlsFromText("file:///etc/passwd"), []);
  assert.deepEqual(ManabaAutoLinker.extractUrlsFromText("ftp://example.com/"), []);
  assert.deepEqual(ManabaAutoLinker.extractUrlsFromText("https://"), []);
  assert.deepEqual(ManabaAutoLinker.extractUrlsFromText("URL なしのテキスト"), []);
  assert.deepEqual(ManabaAutoLinker.extractUrlsFromText(""), []);
});

/* ---------------------------------------------------------------------------
 * コンテナ変換とスキップ
 * ------------------------------------------------------------------------- */

test("ManabaAutoLinker: 本文コンテナ内のプレーン URL を安全なアンカーへ変換する", () => {
  const doc = new MockDocument();
  const article = h(doc, "div", { class: "articletext" });
  article.appendChild(doc.createTextNode("詳細はhttps://example.com/pathです。"));
  doc.body.appendChild(article);

  const linker = new ManabaAutoLinker({}, { documentRef: doc, observerEnabled: false });
  linker.init({ autoLinkUrlsEnabled: true });

  const anchors = doc.querySelectorAll('a[data-manaba-ext-autolink="true"]');
  assert.equal(anchors.length, 1);
  const anchor = anchors[0];
  assert.equal(anchor.getAttribute("href"), "https://example.com/path");
  assert.equal(anchor.getAttribute("target"), "_blank");
  assert.equal(anchor.getAttribute("rel"), "noopener noreferrer");
  assert.equal(anchor.getAttribute("data-manaba-ext-autolink"), "true");
  assert.equal(anchor.className, "manaba-ext-autolink");
  assert.equal(anchor.textContent, "https://example.com/path");
  // 前後のテキストが分離され、全体のテキストは変わらない
  assert.equal(article.textContent, "詳細はhttps://example.com/pathです。");
  assert.equal(article.childNodes.length, 3);
  assert.equal((article.childNodes[0] as MockTextNode).nodeValue, "詳細は");
  assert.equal((article.childNodes[2] as MockTextNode).nodeValue, "です。");
});

test("ManabaAutoLinker: 走査対象コンテナのセレクタに一致する要素のみを変換する", () => {
  const doc = new MockDocument();
  // 対象コンテナ
  const msgText = h(doc, "div", { class: "msg-text" });
  msgText.appendChild(doc.createTextNode("https://example.com/in-msg"));
  const reportCell = h(doc, "td");
  const reportTable = h(doc, "table", { class: "stdlist-report" });
  const reportRow = h(doc, "tr");
  reportRow.appendChild(reportCell);
  reportTable.appendChild(reportRow);
  reportCell.appendChild(doc.createTextNode("https://example.com/in-report"));
  const contentParagraph = h(doc, "p");
  const contentBody = h(doc, "div", { class: "contentbody-l" });
  contentBody.appendChild(contentParagraph);
  contentParagraph.appendChild(doc.createTextNode("https://example.com/in-content"));
  // 対象外（セレクタに一致しない）
  const outside = h(doc, "div", { class: "unrelated" });
  outside.appendChild(doc.createTextNode("https://example.com/outside"));

  doc.body.appendChild(msgText);
  doc.body.appendChild(reportTable);
  doc.body.appendChild(contentBody);
  doc.body.appendChild(outside);

  const linker = new ManabaAutoLinker({}, { documentRef: doc, observerEnabled: false });
  linker.init({ autoLinkUrlsEnabled: true });

  const hrefs = doc
    .querySelectorAll('a[data-manaba-ext-autolink="true"]')
    .map((a) => a.getAttribute("href"));
  assert.deepEqual(hrefs.sort(), [
    "https://example.com/in-content",
    "https://example.com/in-msg",
    "https://example.com/in-report",
  ]);
  assert.equal(outside.textContent, "https://example.com/outside");
});

test("ManabaAutoLinker: A / CODE / PRE / TEXTAREA / contenteditable 等をスキップする", () => {
  const doc = new MockDocument();
  const article = h(doc, "div", { class: "articletext" });

  const existingAnchor = h(doc, "a", {
    attrs: { href: "https://example.com/already" },
    text: "https://example.com/already",
  });
  const code = h(doc, "code", { text: "https://example.com/in-code" });
  const pre = h(doc, "pre", { text: "https://example.com/in-pre" });
  const textarea = h(doc, "textarea", { text: "https://example.com/in-textarea" });
  const input = h(doc, "input", { attrs: { value: "https://example.com/in-input" } });
  const script = h(doc, "script", { text: "https://example.com/in-script" });
  const editable = h(doc, "div", {
    attrs: { contenteditable: "true" },
    text: "https://example.com/in-editable",
  });
  const ignored = h(doc, "div", {
    attrs: { "data-manaba-ext-ignore": "true" },
    text: "https://example.com/in-ignored",
  });
  // ネストしたスキップ（code の内側の span）
  const nestedCode = h(doc, "code");
  nestedCode.appendChild(h(doc, "span", { text: "https://example.com/in-nested-code" }));
  // 変換される通常テキスト
  const plain = doc.createTextNode("通常https://example.com/plainです");

  for (const node of [
    existingAnchor,
    code,
    pre,
    textarea,
    input,
    script,
    editable,
    ignored,
    nestedCode,
    plain,
  ]) {
    article.appendChild(node);
  }
  doc.body.appendChild(article);

  const linker = new ManabaAutoLinker({}, { documentRef: doc, observerEnabled: false });
  linker.init({ autoLinkUrlsEnabled: true });

  const anchors = doc.querySelectorAll('a[data-manaba-ext-autolink="true"]');
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].getAttribute("href"), "https://example.com/plain");
  // スキップ対象のテキストはそのまま残る
  assert.equal(code.textContent, "https://example.com/in-code");
  assert.equal(pre.textContent, "https://example.com/in-pre");
  assert.equal(textarea.textContent, "https://example.com/in-textarea");
  assert.equal(editable.textContent, "https://example.com/in-editable");
  assert.equal(ignored.textContent, "https://example.com/in-ignored");
  assert.equal(nestedCode.textContent, "https://example.com/in-nested-code");
  // 既存アンカーは変換も復元もされない
  assert.equal(existingAnchor.getAttribute("href"), "https://example.com/already");
  assert.equal(existingAnchor.parentNode, article);
});

test("ManabaAutoLinker: 再走査しても二重にリンク化されない（冪等性）", () => {
  const doc = new MockDocument();
  const article = h(doc, "div", { class: "articletext" });
  article.appendChild(doc.createTextNode("詳細はhttps://example.com/pathです。"));
  doc.body.appendChild(article);

  const linker = new ManabaAutoLinker({}, { documentRef: doc, observerEnabled: false });
  linker.init({ autoLinkUrlsEnabled: true });
  linker.apply();
  linker.apply();

  assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 1);
  assert.equal(article.textContent, "詳細はhttps://example.com/pathです。");
});

/* ---------------------------------------------------------------------------
 * 復元（destroy / OFF）
 * ------------------------------------------------------------------------- */

test("ManabaAutoLinker.destroy: 生成アンカーを元のテキストノードへ復元する", () => {
  const doc = new MockDocument();
  const article = h(doc, "div", { class: "articletext" });
  article.appendChild(doc.createTextNode("詳細はhttps://example.com/pathです。"));
  doc.body.appendChild(article);

  const linker = new ManabaAutoLinker({}, { documentRef: doc, observerEnabled: false });
  linker.init({ autoLinkUrlsEnabled: true });
  assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 1);

  linker.destroy();
  assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 0);
  assert.equal(article.textContent, "詳細はhttps://example.com/pathです。");
  // normalize でテキストノードが結合されている
  assert.equal(article.childNodes.length, 1);
  assert.equal(article.childNodes[0].nodeType, 3);
  assert.equal(article.normalizeCount, 1);
});

test("ManabaAutoLinker.updateSettings: OFF で復元し ON で再変換する", () => {
  const doc = new MockDocument();
  const article = h(doc, "div", { class: "articletext" });
  article.appendChild(doc.createTextNode("詳細はhttps://example.com/pathです。"));
  doc.body.appendChild(article);

  const linker = new ManabaAutoLinker({}, { documentRef: doc, observerEnabled: false });
  linker.init({ autoLinkUrlsEnabled: true });
  assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 1);

  linker.updateSettings({ autoLinkUrlsEnabled: false });
  assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 0);
  assert.equal(article.textContent, "詳細はhttps://example.com/pathです。");

  linker.updateSettings({ autoLinkUrlsEnabled: true });
  assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 1);
  assert.equal(article.textContent, "詳細はhttps://example.com/pathです。");

  // 無効のまま init しても変換されない
  const doc2 = new MockDocument();
  const article2 = h(doc2, "div", { class: "articletext" });
  article2.appendChild(doc2.createTextNode("https://example.com/never"));
  doc2.body.appendChild(article2);
  const linker2 = new ManabaAutoLinker({}, { documentRef: doc2, observerEnabled: false });
  linker2.init({ autoLinkUrlsEnabled: false });
  assert.equal(doc2.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 0);
  assert.equal(article2.textContent, "https://example.com/never");
});

/* ---------------------------------------------------------------------------
 * MutationObserver
 * ------------------------------------------------------------------------- */

test("ManabaAutoLinker: MutationObserver で動的追加要素にもデバウンス付きで適用する", async () => {
  const origObserver = globalThis.MutationObserver;
  const observerState: {
    callback: ((mutations: Array<{ addedNodes: MockElement[] }>) => void) | null;
  } = { callback: null };
  let observedTarget: Node | null = null;
  let disconnected = false;
  globalThis.MutationObserver = class {
    constructor(callback: MutationCallback) {
      observerState.callback = callback as unknown as typeof observerState.callback;
    }
    observe(target: Node) {
      observedTarget = target;
    }
    takeRecords() {
      return [];
    }
    disconnect() {
      disconnected = true;
    }
  } as typeof MutationObserver;

  try {
    const doc = new MockDocument();
    const article = h(doc, "div", { class: "articletext" });
    article.appendChild(doc.createTextNode("最初のhttps://example.com/aです"));
    doc.body.appendChild(article);

    const linker = new ManabaAutoLinker({}, { documentRef: doc, observerEnabled: true });
    linker.init({ autoLinkUrlsEnabled: true });

    // documentElement を監視対象にしている
    assert.equal(observedTarget as unknown, doc.documentElement);
    // 初期走査で既存 URL が変換されている
    assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 1);

    // 動的に追加されたコンテンツ（外部ノード）
    const newParagraph = h(doc, "p", { text: "新情報https://example.com/bです" });
    article.appendChild(newParagraph);
    observerState.callback?.([{ addedNodes: [newParagraph] }]);

    // デバウンス（150ms）前は未適用
    assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 1);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const anchors = doc.querySelectorAll('a[data-manaba-ext-autolink="true"]');
    assert.equal(anchors.length, 2);
    assert.equal(anchors[1].getAttribute("href"), "https://example.com/b");

    // 自身が生成したアンカーのみの mutation は無視される（再走査されない）
    const anotherParagraph = h(doc, "p", { text: "さらにhttps://example.com/cです" });
    article.appendChild(anotherParagraph);
    observerState.callback?.([{ addedNodes: [anchors[0]] }]);
    await new Promise((resolve) => setTimeout(resolve, 250));
    // 自己 mutation は無視されるため /c は未変換のまま
    assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 2);
    assert.equal(anotherParagraph.textContent, "さらにhttps://example.com/cです");

    // 外部ノードの mutation なら変換される
    observerState.callback?.([{ addedNodes: [anotherParagraph] }]);
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 3);

    linker.destroy();
    assert.equal(disconnected, true);
  } finally {
    globalThis.MutationObserver = origObserver;
  }
});

test("ManabaAutoLinker: observerEnabled: false では MutationObserver を起動しない", () => {
  const origObserver = globalThis.MutationObserver;
  let constructed = false;
  globalThis.MutationObserver = class {
    constructor() {
      constructed = true;
    }
    observe() {}
    disconnect() {}
  } as unknown as typeof MutationObserver;

  try {
    const doc = new MockDocument();
    const article = h(doc, "div", { class: "articletext" });
    article.appendChild(doc.createTextNode("https://example.com/a"));
    doc.body.appendChild(article);

    const linker = new ManabaAutoLinker({}, { documentRef: doc, observerEnabled: false });
    linker.init({ autoLinkUrlsEnabled: true });
    assert.equal(constructed, false);
    // 監視がなくても初期走査は行われる
    assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 1);
    linker.destroy();
  } finally {
    globalThis.MutationObserver = origObserver;
  }
});

/* ---------------------------------------------------------------------------
 * CSS の静的検証
 * ------------------------------------------------------------------------- */

test("content.css: #id セレクタを含まない（静的検証）", async () => {
  const css = await readFile(new URL("../src/content/content.css", import.meta.url), "utf8");
  const normalizedCss = css.replace(/\s+/g, " ");
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  // ルールのセレクタ部分（{ の直前）だけを検査する（宣言内の十六進カラーは対象外）
  const ruleRe = /([^{}]+)\{/g;
  const idSelectors: string[] = [];
  let match = ruleRe.exec(withoutComments);
  while (match !== null) {
    const found = match[1].match(/#[A-Za-z_-][\w-]*/);
    if (found) idSelectors.push(found[0]);
    match = ruleRe.exec(withoutComments);
  }
  assert.deepEqual(idSelectors, [], "#id セレクタは使用禁止");

  // ダークテーマと自動リンクのスタイルが存在すること
  assert.ok(normalizedCss.includes('html[data-manaba-ext-theme="dark"]'));
  assert.ok(normalizedCss.includes("color-scheme: dark"));
  assert.ok(normalizedCss.includes(".manaba-ext-autolink"));
  // 主要領域のダークスタイルが存在すること
  for (const selector of [
    "body",
    ".pagebody",
    ".pageheader-course",
    ".pagefooter",
    ".my-infolist",
    ".info-list-card",
    "table.stdlist",
    "tr.title",
    "tr.row0",
    "tr.row1",
    ".courselistweekly-c",
    ".eventlist",
    "table.contentslist",
    ".contentsheader",
    ".articlebody",
    ".articletext",
    "table.stdlist-report",
    ".report-form",
    ".dropzone",
    "input",
    "textarea",
    "select",
    ".manaba-ext-dialog",
    ".manaba-ext-toast",
    ".userpage-top",
    ".collist .collist-year",
    ".collist-course .collist-courseinfo",
    "table.collldatalist",
    "body .hilitecolor",
    ".section .coursecard:hover",
    "body table.collldatalist tr:hover",
    "input.inputfocus",
  ]) {
    assert.ok(
      normalizedCss.includes(`html[data-manaba-ext-theme="dark"] ${selector}`),
      `ダークスタイルが不足: ${selector}`,
    );
  }

  assert.ok(
    !normalizedCss.includes("@media (prefers-color-scheme: dark)"),
    "content.css に prefers-color-scheme: dark を直接記述しないこと",
  );
});

/* ---------------------------------------------------------------------------
 * 時間割ホバー・今日の列優先度・デザイン改善の回帰検証（簡易 CSS カスケードシミュレータ）
 * ------------------------------------------------------------------------- */

function splitTopLevel(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === "\\" && i + 1 < input.length) i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depthParen++;
    else if (ch === ")" && depthParen > 0) depthParen--;
    else if (ch === "[") depthBracket++;
    else if (ch === "]" && depthBracket > 0) depthBracket--;
    else if (depthParen === 0 && depthBracket === 0 && ch === delimiter) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

interface SelectorToken {
  type: "compound" | "combinator";
  value: string;
}

function tokenizeComplexSelector(selector: string): SelectorToken[] {
  const tokens: SelectorToken[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let quote = "";
  let buf = "";
  const flush = () => {
    const trimmed = buf.trim();
    if (trimmed) tokens.push({ type: "compound", value: trimmed });
    buf = "";
  };
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) {
      buf += ch;
      if (ch === "\\" && i + 1 < selector.length) buf += selector[++i];
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
    } else if (ch === "(") {
      depthParen++;
      buf += ch;
    } else if (ch === ")" && depthParen > 0) {
      depthParen--;
      buf += ch;
    } else if (ch === "[") {
      depthBracket++;
      buf += ch;
    } else if (ch === "]" && depthBracket > 0) {
      depthBracket--;
      buf += ch;
    } else if (depthParen === 0 && depthBracket === 0 && ch === ">") {
      flush();
      tokens.push({ type: "combinator", value: ">" });
    } else if (depthParen === 0 && depthBracket === 0 && /\s/.test(ch)) {
      flush();
      if (tokens.length > 0 && tokens[tokens.length - 1].type === "compound") {
        tokens.push({ type: "combinator", value: " " });
      }
    } else {
      buf += ch;
    }
  }
  flush();
  while (tokens.length > 0 && tokens[tokens.length - 1].type === "combinator") {
    tokens.pop();
  }
  return tokens;
}

type SimpleSelector =
  | { type: "attr"; raw: string }
  | { type: "pseudo-element"; name: string }
  | { type: "pseudo-fn"; name: string; arg: string }
  | { type: "pseudo-class"; name: string }
  | { type: "class"; name: string }
  | { type: "id"; name: string }
  | { type: "universal" }
  | { type: "tag"; name: string };

function parseSimpleSelectors(compound: string): SimpleSelector[] | null {
  const parts: SimpleSelector[] = [];
  let i = 0;
  while (i < compound.length) {
    const ch = compound[i];
    if (ch === "[") {
      let j = i + 1;
      let quote = "";
      while (j < compound.length) {
        const c = compound[j];
        if (quote) {
          if (c === "\\" && j + 1 < compound.length) j++;
          else if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === "]") break;
        j++;
      }
      parts.push({ type: "attr", raw: compound.slice(i, j + 1) });
      i = j + 1;
    } else if (ch === ":") {
      if (compound[i + 1] === ":") {
        let j = i + 2;
        while (j < compound.length && /[\w-]/.test(compound[j])) j++;
        parts.push({ type: "pseudo-element", name: compound.slice(i + 2, j) });
        i = j;
      } else {
        let j = i + 1;
        while (j < compound.length && /[\w-]/.test(compound[j])) j++;
        const name = compound.slice(i + 1, j);
        if (compound[j] === "(") {
          let depth = 1;
          let k = j + 1;
          let quote = "";
          while (k < compound.length && depth > 0) {
            const c = compound[k];
            if (quote) {
              if (c === "\\" && k + 1 < compound.length) k++;
              else if (c === quote) quote = "";
            } else if (c === '"' || c === "'") quote = c;
            else if (c === "(") depth++;
            else if (c === ")") depth--;
            k++;
          }
          parts.push({ type: "pseudo-fn", name, arg: compound.slice(j + 1, k - 1).trim() });
          i = k;
        } else {
          parts.push({ type: "pseudo-class", name });
          i = j;
        }
      }
    } else if (ch === ".") {
      let j = i + 1;
      while (j < compound.length && /[\w-]/.test(compound[j])) j++;
      parts.push({ type: "class", name: compound.slice(i + 1, j) });
      i = j;
    } else if (ch === "#") {
      let j = i + 1;
      while (j < compound.length && /[\w-]/.test(compound[j])) j++;
      parts.push({ type: "id", name: compound.slice(i + 1, j) });
      i = j;
    } else if (ch === "*") {
      parts.push({ type: "universal" });
      i++;
    } else {
      let j = i;
      while (j < compound.length && /[\w-]/.test(compound[j])) j++;
      if (j === i) return null;
      parts.push({ type: "tag", name: compound.slice(i, j).toLowerCase() });
      i = j;
    }
  }
  return parts;
}

type Specificity = [number, number, number];

function compareSpecificity(left: Specificity, right: Specificity): number {
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

function addSpecificity(target: Specificity, delta: Specificity): void {
  target[0] += delta[0];
  target[1] += delta[1];
  target[2] += delta[2];
}

function computeSelectorSpecificity(selector: string): Specificity | null {
  const cleaned = selector.replace(/^[>+~]\s*/, "");
  const tokens = tokenizeComplexSelector(cleaned);
  const spec: Specificity = [0, 0, 0];
  for (const token of tokens) {
    if (token.type !== "compound") continue;
    const simples = parseSimpleSelectors(token.value);
    if (!simples) return null;
    for (const simple of simples) {
      if (simple.type === "id") spec[0] += 1;
      else if (
        simple.type === "class" ||
        simple.type === "attr" ||
        simple.type === "pseudo-class"
      ) {
        spec[1] += 1;
      } else if (simple.type === "tag" || simple.type === "pseudo-element") {
        spec[2] += 1;
      } else if (simple.type === "pseudo-fn") {
        if (simple.name === "where") continue;
        if (simple.name === "is" || simple.name === "has" || simple.name === "not") {
          let maxArg: Specificity = [0, 0, 0];
          for (const arg of splitTopLevel(simple.arg, ",")) {
            const argSpec = computeSelectorSpecificity(arg);
            if (argSpec && compareSpecificity(argSpec, maxArg) > 0) maxArg = argSpec;
          }
          addSpecificity(spec, maxArg);
        } else {
          spec[1] += 1;
        }
      }
    }
  }
  return spec;
}

interface CssNode {
  tag: string;
  classes: Set<string>;
  attrs: Record<string, string>;
  pseudos: Set<string>;
  parent: CssNode | null;
  children: CssNode[];
}

function makeCssNode(
  tag: string,
  {
    classes = [],
    attrs = {},
    pseudos = [],
    children = [],
  }: {
    classes?: string[];
    attrs?: Record<string, string>;
    pseudos?: string[];
    children?: CssNode[];
  } = {},
): CssNode {
  const node: CssNode = {
    tag: tag.toLowerCase(),
    classes: new Set(classes),
    attrs: { ...attrs },
    pseudos: new Set(pseudos),
    parent: null,
    children: [],
  };
  for (const child of children) {
    child.parent = node;
    node.children.push(child);
  }
  return node;
}

function collectDescendants(node: CssNode, out: CssNode[] = []): CssNode[] {
  for (const child of node.children) {
    out.push(child);
    collectDescendants(child, out);
  }
  return out;
}

function matchesAttrRaw(node: CssNode, raw: string): boolean {
  const inner = raw.slice(1, -1).trim();
  const match = inner.match(/^([\w-]+)(?:([*|^$]?=)(?:"([^"]*)"|'([^']*)'|([^\]"']+)))?$/);
  if (!match) return false;
  const [, name, op, dq, sq, bare] = match;
  if (!(name in node.attrs)) return false;
  if (!op) return true;
  const actual = node.attrs[name];
  const expected = dq ?? sq ?? bare ?? "";
  if (op === "=") return actual === expected;
  if (op === "*=") return actual.includes(expected);
  if (op === "^=") return actual.startsWith(expected);
  if (op === "$=") return actual.endsWith(expected);
  return false;
}

function matchesCompoundNode(node: CssNode, compound: string): boolean {
  const simples = parseSimpleSelectors(compound);
  if (!simples) return false;
  for (const simple of simples) {
    if (simple.type === "universal") continue;
    if (simple.type === "tag" && node.tag !== simple.name) return false;
    if (simple.type === "class" && !node.classes.has(simple.name)) return false;
    if (simple.type === "attr" && !matchesAttrRaw(node, simple.raw)) return false;
    if (simple.type === "pseudo-class" && !node.pseudos.has(simple.name)) return false;
    if (simple.type === "pseudo-element") return false;
    if (simple.type === "pseudo-fn") {
      const args = splitTopLevel(simple.arg, ",");
      if (simple.name === "is" || simple.name === "where") {
        if (!args.some((arg) => matchesComplexNode(node, arg))) return false;
      } else if (simple.name === "not") {
        if (args.some((arg) => matchesComplexNode(node, arg))) return false;
      } else if (simple.name === "has") {
        const matched = args.some((arg) => {
          if (arg.startsWith(">")) {
            const rest = arg.slice(1).trim();
            return node.children.some((child) => matchesComplexNode(child, rest));
          }
          return collectDescendants(node).some((desc) => matchesComplexNode(desc, arg));
        });
        if (!matched) return false;
      } else {
        return false;
      }
    }
  }
  return true;
}

function matchesComplexNode(node: CssNode, selector: string): boolean {
  const tokens = tokenizeComplexSelector(selector);
  if (tokens.length === 0) return false;
  const matchAt = (current: CssNode | null, index: number): boolean => {
    const token = tokens[index];
    if (!current || token.type !== "compound" || !matchesCompoundNode(current, token.value)) {
      return false;
    }
    if (index === 0) return true;
    const combinator = tokens[index - 1].value;
    if (combinator === ">") {
      return matchAt(current.parent, index - 2);
    }
    let ancestor = current.parent;
    while (ancestor) {
      if (matchAt(ancestor, index - 2)) return true;
      ancestor = ancestor.parent;
    }
    return false;
  };
  return matchAt(node, tokens.length - 1);
}

interface ParsedCssRule {
  selector: string;
  specificity: Specificity;
  order: number;
  declarations: Record<string, { value: string; important: boolean }>;
}

function parseTopLevelCssRules(css: string): ParsedCssRule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: ParsedCssRule[] = [];
  let i = 0;
  let order = 0;
  while (i < source.length) {
    while (i < source.length && /\s/.test(source[i])) i++;
    if (i >= source.length) break;
    const braceStart = source.indexOf("{", i);
    if (braceStart < 0) break;
    const prelude = source.slice(i, braceStart).trim();
    let depth = 1;
    let j = braceStart + 1;
    while (j < source.length && depth > 0) {
      if (source[j] === "{") depth++;
      else if (source[j] === "}") depth--;
      j++;
    }
    const body = source.slice(braceStart + 1, j - 1);
    i = j;
    if (prelude.startsWith("@")) continue;
    const declarations: Record<string, { value: string; important: boolean }> = {};
    for (const part of body.split(";")) {
      const colon = part.indexOf(":");
      if (colon < 0) continue;
      const prop = part.slice(0, colon).trim().toLowerCase();
      let value = part.slice(colon + 1).trim();
      const important = /!important$/i.test(value);
      if (important) value = value.replace(/\s*!important$/i, "").trim();
      declarations[prop] = { value: value.toLowerCase(), important };
    }
    for (const selector of splitTopLevel(prelude, ",")) {
      const specificity = computeSelectorSpecificity(selector);
      if (specificity) rules.push({ selector, specificity, order: order++, declarations });
    }
  }
  return rules;
}

function resolveBackgroundColor(rules: ParsedCssRule[], targetNode: CssNode): string | null {
  let winner: { value: string; important: boolean; spec: Specificity; order: number } | null = null;
  for (const rule of rules) {
    const decl = rule.declarations["background-color"];
    if (!decl) continue;
    if (!matchesComplexNode(targetNode, rule.selector)) continue;
    if (!winner) {
      winner = {
        value: decl.value,
        important: decl.important,
        spec: rule.specificity,
        order: rule.order,
      };
      continue;
    }
    if (decl.important !== winner.important) {
      if (decl.important) {
        winner = {
          value: decl.value,
          important: decl.important,
          spec: rule.specificity,
          order: rule.order,
        };
      }
      continue;
    }
    const specDiff = compareSpecificity(rule.specificity, winner.spec);
    if (specDiff > 0 || (specDiff === 0 && rule.order >= winner.order)) {
      winner = {
        value: decl.value,
        important: decl.important,
        spec: rule.specificity,
        order: rule.order,
      };
    }
  }
  return winner?.value ?? null;
}

function buildWeeklyCellFixture({
  rowClasses = [],
  rowPseudos = [],
  cellClasses = [],
  cellAttrs = {},
  cellPseudos = [],
  hasCourseDiv = false,
}: {
  rowClasses?: string[];
  rowPseudos?: string[];
  cellClasses?: string[];
  cellAttrs?: Record<string, string>;
  cellPseudos?: string[];
  hasCourseDiv?: boolean;
}): CssNode {
  const cell = makeCssNode("td", {
    classes: cellClasses,
    attrs: cellAttrs,
    pseudos: cellPseudos,
    children: hasCourseDiv ? [makeCssNode("div", { classes: ["courselistweekly-c"] })] : [],
  });
  const headerRow = makeCssNode("tr", {
    children: [makeCssNode("th", { classes: ["top", "day"] })],
  });
  const dataRow = makeCssNode("tr", { classes: rowClasses, pseudos: rowPseudos, children: [cell] });
  const table = makeCssNode("table", { classes: ["stdlist"], children: [headerRow, dataRow] });
  const past = makeCssNode("div", { classes: ["pastcourselist"], children: [table] });
  const colorWrap = makeCssNode("div", { classes: ["course-cellcolor"], children: [past] });
  const body = makeCssNode("body", { children: [colorWrap] });
  makeCssNode("html", { attrs: { "data-manaba-ext-theme": "dark" }, children: [body] });
  return cell;
}

test("content.css: 週間時間割のホバーと今日の列ハイライトが全状態で意図通り解決される", async () => {
  const css = await readFile(new URL("../src/content/content.css", import.meta.url), "utf8");
  const normalizedCss = css.replace(/\s+/g, " ");
  const rules = parseTopLevelCssRules(css);

  // 構造上の不変条件
  assert.ok(
    normalizedCss.includes(
      "table.stdlist:not(.table-nohover):not(:has(th.top.day)) tr.row0:hover td",
    ),
    "通常の table.stdlist 行ホバーから table-nohover と週間時間割を除外すること",
  );
  assert.ok(
    normalizedCss.includes(
      'html[data-manaba-ext-theme="dark"] body table.table-nohover tr.row0:hover td',
    ),
    "table.table-nohover のリセットに td も含めること",
  );
  assert.ok(
    !normalizedCss.includes('[id="courselistweekly"]'),
    '週間時間割スタイルは [id="courselistweekly"] に依存せず table.stdlist:has(th.top.day) を使うこと',
  );
  assert.ok(
    normalizedCss.includes("background-color: #f3f9eb !important;"),
    "ライトモードの今日の空きマスは透過 rgba ではなく不透明色を使うこと",
  );
  const lightTodayMatch = css.match(/\ntd\[data-manaba-ext-today="true"\][\s\S]*?\{([^}]*)\}/);
  assert.ok(lightTodayMatch && !lightTodayMatch[1].includes("rgba("));

  // ダークモード カスケード検証（.course-cellcolor .pastcourselist table.stdlist 内の最悪ケース）
  const rowStates: Array<[string, { rowClasses?: string[]; rowPseudos?: string[] }]> = [
    ["通常時", {}],
    ["tr.row0:hover", { rowClasses: ["row0"], rowPseudos: ["hover"] }],
    ["tr.row1:hover", { rowClasses: ["row1"], rowPseudos: ["hover"] }],
    ["tr.hilitecolor", { rowClasses: ["hilitecolor"] }],
  ];

  // 今日の空きマス: どの行状態・直接ホバーでも #132924
  for (const [label, row] of rowStates) {
    const cell = buildWeeklyCellFixture({
      ...row,
      cellClasses: ["course"],
      cellAttrs: { "data-manaba-ext-today": "true" },
    });
    assert.equal(resolveBackgroundColor(rules, cell), "#132924", `今日の空きマス (${label})`);
  }
  assert.equal(
    resolveBackgroundColor(
      rules,
      buildWeeklyCellFixture({
        rowClasses: ["row0"],
        rowPseudos: ["hover"],
        cellClasses: ["course"],
        cellAttrs: { "data-manaba-ext-today": "true" },
        cellPseudos: ["hover"],
      }),
    ),
    "#132924",
    "今日の空きマス (直接ホバー)",
  );

  // 今日の授業マス: 通常・別マスホバー・hilitecolor では #1c3831、直接ホバーのみ #24483f
  for (const [label, row] of rowStates) {
    const cell = buildWeeklyCellFixture({
      ...row,
      cellClasses: ["course", "course-cell"],
      cellAttrs: { "data-manaba-ext-today": "true" },
      hasCourseDiv: true,
    });
    assert.equal(resolveBackgroundColor(rules, cell), "#1c3831", `今日の授業マス (${label})`);
  }
  assert.equal(
    resolveBackgroundColor(
      rules,
      buildWeeklyCellFixture({
        rowClasses: ["row0"],
        rowPseudos: ["hover"],
        cellClasses: ["course", "course-cell"],
        cellAttrs: { "data-manaba-ext-today": "true" },
        cellPseudos: ["hover"],
        hasCourseDiv: true,
      }),
    ),
    "#24483f",
    "今日の授業マス (直接ホバー)",
  );

  // 別曜日の空きマス: どの行状態・直接ホバーでも #111927（授業マス #19273d と明確に区別）
  for (const [label, row] of rowStates) {
    const cell = buildWeeklyCellFixture({ ...row, cellClasses: ["course"] });
    assert.equal(resolveBackgroundColor(rules, cell), "#111927", `通常空きマス (${label})`);
  }
  assert.equal(
    resolveBackgroundColor(
      rules,
      buildWeeklyCellFixture({
        rowClasses: ["row0"],
        rowPseudos: ["hover"],
        cellClasses: ["course"],
        cellPseudos: ["hover"],
      }),
    ),
    "#111927",
    "通常空きマス (直接ホバー)",
  );

  // 別曜日の授業マス: 通常・他マスホバー・hilitecolor では #19273d、直接ホバーのみ #233754
  for (const [label, row] of rowStates) {
    const cell = buildWeeklyCellFixture({
      ...row,
      cellClasses: ["course", "course-cell"],
      hasCourseDiv: true,
    });
    assert.equal(resolveBackgroundColor(rules, cell), "#19273d", `通常授業マス (${label})`);
  }
  assert.equal(
    resolveBackgroundColor(
      rules,
      buildWeeklyCellFixture({
        rowClasses: ["row0"],
        rowPseudos: ["hover"],
        cellClasses: ["course", "course-cell"],
        cellPseudos: ["hover"],
        hasCourseDiv: true,
      }),
    ),
    "#233754",
    "通常授業マス (直接ホバー)",
  );

  // 時限列: 通常・行ホバーともに #162032
  for (const [label, row] of rowStates) {
    const cell = buildWeeklyCellFixture({ ...row, cellClasses: ["period"] });
    assert.equal(resolveBackgroundColor(rules, cell), "#162032", `時限列 (${label})`);
  }
});

test("content.css: 追加デザイン改善ルールが存在する", async () => {
  const css = await readFile(new URL("../src/content/content.css", import.meta.url), "utf8");
  const normalizedCss = css.replace(/\s+/g, " ");
  for (const snippet of [
    'html[data-manaba-ext-theme="dark"] .courselistweekly-r',
    'html[data-manaba-ext-theme="dark"] .eventlist td',
    'html[data-manaba-ext-theme="dark"] .manaba-ext-dialog-warnings',
    'html[data-manaba-ext-theme="dark"] .manaba-ext-dialog-actions > button[value="confirm"]',
    'html[data-manaba-ext-theme="dark"] .manaba-ext-unread-count',
    'html[data-manaba-ext-theme="dark"] body table.stdlist:has(th.top.day) tr td:has(> [data-manaba-ext-filter-match="match"])',
    ".myassignments-title > .manaba-ext-deadline-badge",
    'html:not([data-manaba-ext-theme="dark"]) .manaba-ext-ics-button:hover',
    "@media (prefers-reduced-motion: reduce)",
  ]) {
    assert.ok(normalizedCss.includes(snippet), `必要なデザインルールが不足: ${snippet}`);
  }
});
