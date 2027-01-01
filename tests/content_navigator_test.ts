import { test } from "bun:test";
import assert from "node:assert/strict";
import { ManabaContentNavigator } from "../src/content/content_navigator.ts";

const LIST_HTML = `
<html><body>
<table class="contentslist">
  <tr><td class="about-contents"><a href="page_1c100"> 第1回ガイダンス </a></td></tr>
  <tr><td class="about-contents"><a href="page_2c100">第2回 <b>API</b> 入門 &amp; 演習</a></td></tr>
  <tr><td class="about-contents"><a href="page_3c100">第3回 PubSub</a></td></tr>
</table>
</body></html>
`;

interface MockEl {
  tagName: string;
  dataset: Record<string, string | undefined>;
  children: MockEl[];
  parentElement: MockEl | null;
  textContent: string;
  value: string;
  disabled: boolean;
  selected: boolean;
  removed: boolean;
  inserted: MockEl[];
  readonly firstChild: MockEl | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, fn: (event: { type: string }) => unknown): void;
  dispatchEvent(event: { type: string }): Promise<void>;
  appendChild(child: MockEl): MockEl;
  removeChild(child: MockEl): MockEl;
  replaceChildren(): void;
  insertAdjacentElement(_position: string, element: MockEl): MockEl;
  querySelector(): MockEl | null;
  querySelectorAll(): MockEl[];
  remove(): void;
}

function makeEl(tagName = "div"): MockEl {
  const listeners = new Map<string, Array<(event: { type: string }) => unknown>>();
  const attrs = new Map<string, string>();
  const el: MockEl = {
    tagName: tagName.toUpperCase(),
    dataset: {},
    children: [],
    parentElement: null,
    textContent: "",
    value: "",
    disabled: false,
    selected: false,
    removed: false,
    inserted: [],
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
    removeChild(child) {
      const index = this.children.indexOf(child);
      if (index >= 0) this.children.splice(index, 1);
      return child;
    },
    replaceChildren() {
      this.children = [];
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
    remove() {
      this.removed = true;
    },
  };
  return el;
}

function makeDoc() {
  const header = makeEl("div");
  const articlebody = makeEl("div");
  return {
    header,
    articlebody,
    querySelector(selector: string) {
      if (selector === ".contentsheader") return header;
      if (selector === ".articlebody") return articlebody;
      return null;
    },
    querySelectorAll() {
      return [];
    },
    createElement(tagName: string) {
      return makeEl(tagName);
    },
  };
}

function findNavParts(nav: MockEl) {
  const [prevLink, jumpLabel, nextLink] = nav.children;
  const select = jumpLabel.children[0];
  return { prevLink, select, nextLink };
}

test("ManabaContentNavigator.parseLocation: page / course / other を判定する", () => {
  assert.deepEqual(
    ManabaContentNavigator.parseLocation({ href: "https://cit.manaba.jp/ct/page_123c100" }),
    { kind: "page", pageId: "123", courseId: "100", href: "https://cit.manaba.jp/ct/page_123c100" },
  );
  assert.deepEqual(
    ManabaContentNavigator.parseLocation({
      href: "https://cit.manaba.jp/ct/page_123c100_999",
    }),
    {
      kind: "page",
      pageId: "123",
      courseId: "100",
      href: "https://cit.manaba.jp/ct/page_123c100_999",
    },
  );
  assert.deepEqual(
    ManabaContentNavigator.parseLocation({ href: "https://cit.manaba.jp/ct/course_100_page" }),
    { kind: "course", courseId: "100", href: "https://cit.manaba.jp/ct/course_100_page" },
  );
  assert.equal(
    ManabaContentNavigator.parseLocation({ href: "https://cit.manaba.jp/ct/course_100_news" }).kind,
    "other",
  );
});

test("ManabaContentNavigator.extractContentList: contentslist から順序付き一覧を抽出する（文字列フォールバック）", () => {
  const entries = ManabaContentNavigator.extractContentList(LIST_HTML);
  assert.deepEqual(entries, [
    { href: "page_1c100", title: "第1回ガイダンス" },
    { href: "page_2c100", title: "第2回 API 入門 & 演習" },
    { href: "page_3c100", title: "第3回 PubSub" },
  ]);
  assert.deepEqual(ManabaContentNavigator.extractContentList(""), []);
  assert.deepEqual(ManabaContentNavigator.extractContentList("<html></html>"), []);
});

test("ManabaContentNavigator.computeNeighbors: 先頭・中間・末尾・不明ページの前後を計算する", () => {
  const entries = ManabaContentNavigator.extractContentList(LIST_HTML);
  const base = "https://cit.manaba.jp/ct/page_1c100";

  const first = ManabaContentNavigator.computeNeighbors(entries, base);
  assert.equal(first.index, 0);
  assert.equal(first.prev, null);
  assert.equal(first.next?.href, "page_2c100");

  const middle = ManabaContentNavigator.computeNeighbors(
    entries,
    "https://cit.manaba.jp/ct/page_2c100",
  );
  assert.equal(middle.index, 1);
  assert.equal(middle.prev?.href, "page_1c100");
  assert.equal(middle.next?.href, "page_3c100");

  // サブ ID 付き URL（page_<id>c<course>_<sub>）も現在ページとして認識する
  const sub = ManabaContentNavigator.computeNeighbors(
    entries,
    "https://cit.manaba.jp/ct/page_2c100_555",
  );
  assert.equal(sub.index, 1);

  const last = ManabaContentNavigator.computeNeighbors(
    entries,
    "https://cit.manaba.jp/ct/page_3c100",
  );
  assert.equal(last.index, 2);
  assert.equal(last.prev?.href, "page_2c100");
  assert.equal(last.next, null);

  const unknown = ManabaContentNavigator.computeNeighbors(
    entries,
    "https://cit.manaba.jp/ct/page_9c100",
  );
  assert.equal(unknown.index, -1);
  assert.equal(unknown.prev, null);
  assert.equal(unknown.next, null);
});

test("ManabaContentNavigator: 中間ページに前後リンクと select ジャンプを注入し destroy で削除する", async () => {
  const doc = makeDoc();
  const fetchUrls: string[] = [];
  const assigned: string[] = [];
  const navigator = new ManabaContentNavigator(
    {},
    {
      documentRef: doc as unknown as Document,
      locationRef: {
        href: "https://cit.manaba.jp/ct/page_2c200",
        assign: (url) => {
          assigned.push(url);
        },
      },
      fetchImpl: (url) => {
        fetchUrls.push(String(url));
        return Promise.resolve(new Response(LIST_HTML.replaceAll("c100", "c200")));
      },
    },
  );

  await navigator.init({ contentNavEnabled: true });

  assert.deepEqual(fetchUrls, ["https://cit.manaba.jp/ct/course_200_page"]);
  assert.equal(doc.header.inserted.length, 1);
  assert.equal(doc.articlebody.inserted.length, 1);

  const nav = doc.header.inserted[0];
  assert.equal(nav.dataset.manabaExtContentNav, "");
  const { prevLink, select, nextLink } = findNavParts(nav);

  assert.equal(prevLink.textContent, "← 前のページ");
  assert.equal(prevLink.getAttribute("href"), "https://cit.manaba.jp/ct/page_1c200");
  assert.equal(prevLink.dataset.state, "ready");
  assert.equal(nextLink.textContent, "次のページ →");
  assert.equal(nextLink.getAttribute("href"), "https://cit.manaba.jp/ct/page_3c200");

  assert.equal(select.children.length, 3);
  assert.equal(select.children[0].value, "https://cit.manaba.jp/ct/page_1c200");
  assert.equal(select.children[1].textContent, "第2回 API 入門 & 演習");
  assert.equal(select.children[1].selected, true);
  assert.equal(select.value, "https://cit.manaba.jp/ct/page_2c200");

  select.value = "https://cit.manaba.jp/ct/page_3c200";
  await select.dispatchEvent({ type: "change" });
  assert.deepEqual(assigned, ["https://cit.manaba.jp/ct/page_3c200"]);

  // 同一インスタンスの再 init はキャッシュを使って再フェッチしない
  await navigator.init({ contentNavEnabled: true });
  assert.equal(fetchUrls.length, 1);

  navigator.destroy();
  assert.equal(doc.header.inserted[0].removed, true);
  assert.equal(doc.articlebody.inserted[0].removed, true);
});

test("ManabaContentNavigator: 先頭・末尾ページでは前後リンクを disabled にする", async () => {
  const doc = makeDoc();
  const navigator = new ManabaContentNavigator(
    {},
    {
      documentRef: doc as unknown as Document,
      locationRef: { href: "https://cit.manaba.jp/ct/page_1c300" },
      fetchImpl: () => Promise.resolve(new Response(LIST_HTML.replaceAll("c100", "c300"))),
    },
  );

  await navigator.init({});
  const firstNav = findNavParts(doc.header.inserted[0]);
  assert.equal(firstNav.prevLink.dataset.state, "disabled");
  assert.equal(firstNav.prevLink.getAttribute("aria-disabled"), "true");
  assert.equal(firstNav.prevLink.getAttribute("href"), null);
  assert.equal(firstNav.nextLink.dataset.state, "ready");

  const lastDoc = makeDoc();
  const lastNavigator = new ManabaContentNavigator(
    {},
    {
      documentRef: lastDoc as unknown as Document,
      locationRef: { href: "https://cit.manaba.jp/ct/page_3c300" },
      fetchImpl: () => Promise.resolve(new Response(LIST_HTML.replaceAll("c100", "c300"))),
    },
  );
  await lastNavigator.init({});
  const lastNav = findNavParts(lastDoc.header.inserted[0]);
  assert.equal(lastNav.nextLink.dataset.state, "disabled");
  assert.equal(lastNav.nextLink.getAttribute("aria-disabled"), "true");
  assert.equal(lastNav.nextLink.getAttribute("href"), null);
  assert.equal(lastNav.prevLink.dataset.state, "ready");
});

test("ManabaContentNavigator: OFF 設定では注入せず fetch も行わない", async () => {
  const doc = makeDoc();
  let fetchCount = 0;
  const navigator = new ManabaContentNavigator(
    {},
    {
      documentRef: doc as unknown as Document,
      locationRef: { href: "https://cit.manaba.jp/ct/page_1c400" },
      fetchImpl: () => {
        fetchCount++;
        return Promise.resolve(new Response(LIST_HTML.replaceAll("c100", "c400")));
      },
    },
  );

  await navigator.init({ contentNavEnabled: false });
  assert.equal(fetchCount, 0);
  assert.equal(doc.header.inserted.length, 0);

  // updateSettings で ON にすると注入され、OFF に戻すと削除される
  navigator.updateSettings({ contentNavEnabled: true });
  await navigator.refreshPromise;
  assert.equal(doc.header.inserted.length, 1);
  navigator.updateSettings({ contentNavEnabled: false });
  assert.equal(doc.header.inserted[0].removed, true);
});

test("ManabaContentNavigator: fetch 失敗時は背景送信フォールバックで一覧を取得する", async () => {
  const sentMessages: Array<Record<string, unknown>> = [];
  const doc = makeDoc();
  const navigator = new ManabaContentNavigator(
    {},
    {
      documentRef: doc as unknown as Document,
      locationRef: { href: "https://cit.manaba.jp/ct/page_2c500" },
      fetchImpl: () => Promise.reject(new Error("network error")),
      sendMessage: (message) => {
        sentMessages.push(message);
        return Promise.resolve({ html: LIST_HTML.replaceAll("c100", "c500") });
      },
    },
  );

  await navigator.init({});
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].type, "FETCH_MANABA_HTML");
  assert.equal(sentMessages[0].url, "https://cit.manaba.jp/ct/course_500_page");
  assert.equal(doc.header.inserted.length, 1);
  const { prevLink, nextLink } = findNavParts(doc.header.inserted[0]);
  assert.equal(prevLink.getAttribute("href"), "https://cit.manaba.jp/ct/page_1c500");
  assert.equal(nextLink.getAttribute("href"), "https://cit.manaba.jp/ct/page_3c500");
});
