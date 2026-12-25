import assert from "node:assert/strict";

globalThis.__MANABA_EXT_TEST__ = true;
await import("../source_code/content/auto_linker.js");

const { ManabaAutoLinker } = globalThis.ManabaExt;

/* ---------------------------------------------------------------------------
 * 最小モック DOM（auto_linker.js が使用する API のみを実装）
 * ------------------------------------------------------------------------- */

class MockTextNode {
  constructor(text, ownerDocument) {
    this.nodeType = 3;
    this.nodeValue = text;
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
  }

  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }

  get textContent() {
    return this.nodeValue;
  }

  set textContent(value) {
    this.nodeValue = value;
  }
}

class MockElement {
  constructor(tagName, ownerDocument) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.childNodes = [];
    this.attributes = new Map();
    this.normalizeCount = 0;
  }

  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }

  get className() {
    return this.getAttribute("class") || "";
  }

  set className(value) {
    this.setAttribute("class", value);
  }

  get textContent() {
    return this.childNodes.map((node) => node.textContent).join("");
  }

  set textContent(value) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (value) this.appendChild(this.ownerDocument.createTextNode(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  appendChild(node) {
    return this.insertBefore(node, null);
  }

  insertBefore(node, ref) {
    if (node.parentNode) node.parentNode.removeChild(node);
    const index = ref ? this.childNodes.indexOf(ref) : -1;
    if (index === -1) {
      this.childNodes.push(node);
    } else {
      this.childNodes.splice(index, 0, node);
    }
    node.parentNode = this;
    return node;
  }

  removeChild(node) {
    const index = this.childNodes.indexOf(node);
    if (index !== -1) this.childNodes.splice(index, 1);
    node.parentNode = null;
    return node;
  }

  normalize() {
    this.normalizeCount++;
    const merged = [];
    for (const node of this.childNodes) {
      const prev = merged[merged.length - 1];
      if (node.nodeType === 3 && prev && prev.nodeType === 3) {
        prev.nodeValue += node.nodeValue;
        node.parentNode = null;
      } else {
        merged.push(node);
      }
    }
    this.childNodes = merged;
  }

  querySelectorAll(selector) {
    const results = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        if (matchSelector(child, selector)) results.push(child);
        walk(child);
      }
    };
    walk(this);
    return results;
  }
}

class MockDocument {
  constructor() {
    this.nodeType = 9;
    this.documentElement = new MockElement("html", this);
    this.documentElement.parentNode = this;
    this.body = new MockElement("body", this);
    this.documentElement.appendChild(this.body);
  }

  createElement(tagName) {
    return new MockElement(tagName, this);
  }

  createTextNode(text) {
    return new MockTextNode(text, this);
  }

  querySelectorAll(selector) {
    return this.documentElement.querySelectorAll(selector);
  }
}

/* 最小セレクタエンジン（タグ・.class・[attr]・[attr="value"]・子孫結合・カンマ区切り） */

function matchSelector(el, selector) {
  return selector.split(",").some((group) => matchGroup(el, group.trim()));
}

function matchGroup(el, group) {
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

function matchSimple(el, simple) {
  if (!el || el.nodeType !== 1) return false;
  const re = /(\[[\w-]+(?:="[^"]*")?\])|(\.[\w-]+)|([a-zA-Z][\w-]*)|(\*)/g;
  let matchedAny = false;
  let match;
  while ((match = re.exec(simple)) !== null) {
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
  }
  return matchedAny;
}

function h(doc, tagName, { class: className, text, attrs } = {}) {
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

Deno.test("ManabaAutoLinker.extractUrlsFromText: 日本語文中の URL を位置付きで検出する", () => {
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

Deno.test("ManabaAutoLinker.extractUrlsFromText: 複数の URL を検出する", () => {
  const text = "みてhttps://example.com/aとhttps://example.org/b？";
  const found = ManabaAutoLinker.extractUrlsFromText(text);
  assert.deepEqual(
    found.map((f) => f.url),
    ["https://example.com/a", "https://example.org/b"],
  );
  assert.equal(text.slice(found[0].end, found[1].start), "と");
});

Deno.test("ManabaAutoLinker.extractUrlsFromText: 末尾の ASCII 記号を除外する", () => {
  for (const suffix of [".", ",", ";", ":", "!", "?"]) {
    const found = ManabaAutoLinker.extractUrlsFromText(`https://example.com/foo${suffix}`);
    assert.equal(found.length, 1, `suffix: ${suffix}`);
    assert.equal(found[0].url, "https://example.com/foo", `suffix: ${suffix}`);
  }
  // クエリ文字列の途中の記号は保持される
  const found = ManabaAutoLinker.extractUrlsFromText("https://example.com/search?q=a&b=c");
  assert.equal(found[0].url, "https://example.com/search?q=a&b=c");
});

Deno.test("ManabaAutoLinker.extractUrlsFromText: 末尾の日本語句読点・閉じ括弧を除外する", () => {
  for (
    const suffix of [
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
    ]
  ) {
    const found = ManabaAutoLinker.extractUrlsFromText(`https://example.com/foo${suffix}`);
    assert.equal(found.length, 1, `suffix: ${suffix}`);
    assert.equal(found[0].url, "https://example.com/foo", `suffix: ${suffix}`);
  }
});

Deno.test("ManabaAutoLinker.extractUrlsFromText: 閉じ括弧は過剰分だけトリムし均衡括弧は保持する", () => {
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

Deno.test("ManabaAutoLinker.extractUrlsFromText: javascript:/data:/file: を検出しない", () => {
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

Deno.test("ManabaAutoLinker: 本文コンテナ内のプレーン URL を安全なアンカーへ変換する", () => {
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
  assert.equal(article.childNodes[0].nodeValue, "詳細は");
  assert.equal(article.childNodes[2].nodeValue, "です。");
});

Deno.test("ManabaAutoLinker: 走査対象コンテナのセレクタに一致する要素のみを変換する", () => {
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

  const hrefs = doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').map((a) =>
    a.getAttribute("href")
  );
  assert.deepEqual(hrefs.sort(), [
    "https://example.com/in-content",
    "https://example.com/in-msg",
    "https://example.com/in-report",
  ]);
  assert.equal(outside.textContent, "https://example.com/outside");
});

Deno.test("ManabaAutoLinker: A / CODE / PRE / TEXTAREA / contenteditable 等をスキップする", () => {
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

  for (
    const node of [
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
    ]
  ) {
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

Deno.test("ManabaAutoLinker: 再走査しても二重にリンク化されない（冪等性）", () => {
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

Deno.test("ManabaAutoLinker.destroy: 生成アンカーを元のテキストノードへ復元する", () => {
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

Deno.test("ManabaAutoLinker.updateSettings: OFF で復元し ON で再変換する", () => {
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

Deno.test("ManabaAutoLinker: MutationObserver で動的追加要素にもデバウンス付きで適用する", async () => {
  const origObserver = globalThis.MutationObserver;
  let observerCallback = null;
  let observedTarget = null;
  let disconnected = false;
  globalThis.MutationObserver = class {
    constructor(callback) {
      observerCallback = callback;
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
    const doc = new MockDocument();
    const article = h(doc, "div", { class: "articletext" });
    article.appendChild(doc.createTextNode("最初のhttps://example.com/aです"));
    doc.body.appendChild(article);

    const linker = new ManabaAutoLinker({}, { documentRef: doc, observerEnabled: true });
    linker.init({ autoLinkUrlsEnabled: true });

    // documentElement を監視対象にしている
    assert.equal(observedTarget, doc.documentElement);
    // 初期走査で既存 URL が変換されている
    assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 1);

    // 動的に追加されたコンテンツ（外部ノード）
    const newParagraph = h(doc, "p", { text: "新情報https://example.com/bです" });
    article.appendChild(newParagraph);
    observerCallback([{ addedNodes: [newParagraph] }]);

    // デバウンス（150ms）前は未適用
    assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 1);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const anchors = doc.querySelectorAll('a[data-manaba-ext-autolink="true"]');
    assert.equal(anchors.length, 2);
    assert.equal(anchors[1].getAttribute("href"), "https://example.com/b");

    // 自身が生成したアンカーのみの mutation は無視される（再走査されない）
    const anotherParagraph = h(doc, "p", { text: "さらにhttps://example.com/cです" });
    article.appendChild(anotherParagraph);
    observerCallback([{ addedNodes: [anchors[0]] }]);
    await new Promise((resolve) => setTimeout(resolve, 250));
    // 自己 mutation は無視されるため /c は未変換のまま
    assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 2);
    assert.equal(anotherParagraph.textContent, "さらにhttps://example.com/cです");

    // 外部ノードの mutation なら変換される
    observerCallback([{ addedNodes: [anotherParagraph] }]);
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(doc.querySelectorAll('a[data-manaba-ext-autolink="true"]').length, 3);

    linker.destroy();
    assert.equal(disconnected, true);
  } finally {
    globalThis.MutationObserver = origObserver;
  }
});

Deno.test("ManabaAutoLinker: observerEnabled: false では MutationObserver を起動しない", () => {
  const origObserver = globalThis.MutationObserver;
  let constructed = false;
  globalThis.MutationObserver = class {
    constructor() {
      constructed = true;
    }
    observe() {}
    disconnect() {}
  };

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

Deno.test("content.css: #id セレクタを含まない（静的検証）", async () => {
  const css = await Deno.readTextFile(
    new URL("../source_code/content/content.css", import.meta.url),
  );
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  // ルールのセレクタ部分（{ の直前）だけを検査する（宣言内の十六進カラーは対象外）
  const ruleRe = /([^{}]+)\{/g;
  const idSelectors = [];
  let match;
  while ((match = ruleRe.exec(withoutComments)) !== null) {
    const found = match[1].match(/#[A-Za-z_-][\w-]*/);
    if (found) idSelectors.push(found[0]);
  }
  assert.deepEqual(idSelectors, [], "#id セレクタは使用禁止");

  // ダークテーマと自動リンクのスタイルが存在すること
  assert.ok(css.includes('html[data-manaba-ext-theme="dark"]'));
  assert.ok(css.includes("color-scheme: dark"));
  assert.ok(css.includes(".manaba-ext-autolink"));
  // 主要領域のダークスタイルが存在すること
  for (
    const selector of [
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
    ]
  ) {
    assert.ok(
      css.includes(`html[data-manaba-ext-theme="dark"] ${selector}`),
      `ダークスタイルが不足: ${selector}`,
    );
  }

  assert.ok(
    !css.includes("@media (prefers-color-scheme: dark)"),
    "content.css に prefers-color-scheme: dark を直接記述しないこと",
  );
});
