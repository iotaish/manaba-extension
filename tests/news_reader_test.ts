import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ManabaNewsReader } from "../src/content/news_reader.ts";
import type { ExtensionConfig } from "../src/types/config.ts";

async function loadConfig(): Promise<ExtensionConfig> {
  const configText = await readFile(new URL("../src/config.json", import.meta.url), "utf8");
  return JSON.parse(configText) as ExtensionConfig;
}

interface MockEvent {
  type: string;
  preventDefault: () => void;
  stopPropagation: () => void;
}

type MockListener = (event: MockEvent) => unknown;

interface MockEl {
  tagName: string;
  textContent: string;
  title: string;
  disabled: boolean;
  src: string;
  alt: string;
  href?: string;
  dataset: Record<string, string | undefined>;
  listeners: Map<string, MockListener[]>;
  children: MockEl[];
  parentElement: MockEl | null;
  removed: boolean;
  readonly firstChild: MockEl | null;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
  hasAttribute: (name: string) => boolean;
  addEventListener: (type: string, fn: MockListener) => void;
  dispatchEvent: (event: MockEvent) => Promise<void>;
  appendChild: (child: MockEl) => MockEl;
  insertBefore: (child: MockEl, ref: MockEl | null) => MockEl;
  querySelector: (sel: string) => MockEl | null;
  querySelectorAll: (sel: string) => MockEl[];
  closest: (sel: string) => MockEl | null;
  remove: () => void;
}

function makeEl({
  tagName = "DIV",
  textContent = "",
  dataset = {},
  attrs = {},
  querySelector = null,
  querySelectorAll = null,
  closest = null,
}: {
  tagName?: string;
  textContent?: string;
  dataset?: Record<string, string | undefined>;
  attrs?: Record<string, string>;
  querySelector?: ((sel: string) => MockEl | null) | null;
  querySelectorAll?: ((sel: string) => MockEl[]) | null;
  closest?: ((sel: string) => MockEl | null) | null;
} = {}): MockEl {
  const listeners = new Map<string, MockListener[]>();
  const attrMap: Record<string, string> = { ...attrs };
  return {
    tagName,
    textContent,
    title: "",
    disabled: false,
    src: attrMap.src || "",
    alt: attrMap.alt || "",
    dataset: { ...dataset },
    listeners,
    children: [],
    parentElement: null,
    removed: false,
    get firstChild() {
      return this.children[0] || null;
    },
    getAttribute(name) {
      return Object.hasOwn(attrMap, name) ? attrMap[name] : null;
    },
    setAttribute(name, value) {
      attrMap[name] = value;
    },
    hasAttribute(name) {
      return Object.hasOwn(attrMap, name);
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    async dispatchEvent(event) {
      const list = listeners.get(event.type) || [];
      for (const fn of list) {
        await fn(event);
      }
    },
    appendChild(child) {
      this.children.push(child);
      child.parentElement = this;
      return child;
    },
    insertBefore(child, ref) {
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx === -1) {
        this.children.push(child);
      } else {
        this.children.splice(idx, 0, child);
      }
      child.parentElement = this;
      return child;
    },
    querySelector: querySelector || (() => null),
    querySelectorAll: querySelectorAll || (() => []),
    closest: closest || (() => null),
    remove() {
      this.removed = true;
      if (this.parentElement) {
        const idx = this.parentElement.children.indexOf(this);
        if (idx !== -1) this.parentElement.children.splice(idx, 1);
      }
    },
  };
}

function makeAnchor(href: string, textContent = ""): MockEl {
  const fullHref = href.startsWith("http") ? href : `https://cit.manaba.jp/ct/${href}`;
  const el = makeEl({
    tagName: "A",
    textContent,
    attrs: { href },
  });
  el.href = fullHref;
  return el;
}

function makeButtonFactoryDoc(
  extraHandlers: {
    querySelector?: (sel: string) => MockEl | null;
    querySelectorAll?: (sel: string) => MockEl[];
  } = {},
) {
  const buttons: MockEl[] = [];
  const doc = {
    body: makeEl({ tagName: "BODY" }),
    createElement(tag: string) {
      const el = makeEl({ tagName: tag.toUpperCase() });
      if (tag.toLowerCase() === "button") {
        buttons.push(el);
      }
      return el;
    },
    querySelector: extraHandlers.querySelector || (() => null),
    querySelectorAll:
      extraHandlers.querySelectorAll ||
      ((sel: string) => {
        if (sel === '[data-manaba-ext-action="news-mark-read"]') {
          return buttons.filter((b) => !b.removed);
        }
        return [];
      }),
  };
  return { doc, buttons };
}

test("ManabaNewsReader.extractUnreadNewsUrls: .unread セル内の対象コースニュースのみ重複なく抽出する", () => {
  const html = `
    <table class="stdlist">
      <tr class="row1">
        <td class="newstext  unread "><a href="course_986454_news_1949023">未読1</a></td>
      </tr>
      <tr class="row0">
        <td class="newstext  unread "><a href="course_986454_news_1949023">重複</a></td>
      </tr>
      <tr class="row1">
        <td class="newstext "><a href="course_986454_news_1857267">既読</a></td>
      </tr>
      <tr class="row0">
        <td class="newstext  unread "><a href="course_140294_news_1871654">他コース</a></td>
      </tr>
      <tr class="row1">
        <th class=" unread "><a href="course_986454_news_1948993">未読2</a></th>
      </tr>
    </table>
  `;
  const urls = ManabaNewsReader.extractUnreadNewsUrls(
    html,
    "https://cit.manaba.jp/ct/course_986454_news",
    "986454",
  );
  assert.deepEqual(urls, [
    "https://cit.manaba.jp/ct/course_986454_news_1949023",
    "https://cit.manaba.jp/ct/course_986454_news_1948993",
  ]);
});

test("ManabaNewsReader.extractNextNewsPageUrls: start=1 の件数切替を除外し start > 1 を pagelen=50 で抽出する", () => {
  const html = `
    <div class="navigator">
      <a href="course_986454_news?start=1&amp;pagelen=5">5</a>
      <a href="course_986454_news?start=1&amp;pagelen=20">20</a>
      <a href="course_986454_news?start=51&amp;pagelen=50">2</a>
      <a href="course_986454_news?start=101&amp;pagelen=20">3</a>
      <a href="course_140294_news?start=51&amp;pagelen=50">他コース</a>
    </div>
  `;
  const urls = ManabaNewsReader.extractNextNewsPageUrls(
    html,
    "https://cit.manaba.jp/ct/course_986454_news?start=1&pagelen=50",
    "986454",
  );
  assert.deepEqual(urls, [
    "https://cit.manaba.jp/ct/course_986454_news?start=51&pagelen=50",
    "https://cit.manaba.jp/ct/course_986454_news?start=101&pagelen=50",
  ]);
});

test("ManabaNewsReader.extractCourseIdFromNewsIcon: ホームの td / tr からコース ID を解決する", () => {
  const courseAnchor = makeAnchor("course_986454", "教職課程");
  const row = makeEl({
    tagName: "TR",
    querySelectorAll: (sel) => (sel === "a[href]" ? [courseAnchor] : []),
  });
  const emptyCell = makeEl({ tagName: "TD" });
  const img = makeEl({
    tagName: "IMG",
    attrs: { src: "/icon_coursenews_on.png" },
    closest: (sel) => (sel === "td" ? emptyCell : sel === "tr" ? row : null),
  });
  assert.equal(ManabaNewsReader.extractCourseIdFromNewsIcon(img), "986454");
});

test("ManabaNewsReader.markCourseNewsRead: 複数ページの未読ニュースを巡回して DOM とホームアイコンを既読化する", async () => {
  const config = await loadConfig();
  const readSet = new Set<string>();
  const fetchOptionsSeen: Array<RequestInit | undefined> = [];

  const unreadCell = makeEl({ tagName: "TD" });
  const unreadAnchor = makeAnchor("course_986454_news_1949023", "教員採用選考説明会");
  unreadAnchor.closest = (sel) => (sel === ".unread" ? unreadCell : null);

  const otherCell = makeEl({ tagName: "TD" });
  const otherAnchor = makeAnchor("course_140294_news_1871654", "他コース");
  otherAnchor.closest = (sel) => (sel === ".unread" ? otherCell : null);

  const homeNewsIcon = makeEl({
    tagName: "IMG",
    attrs: {
      src: "/icon_coursenews_on.png",
      alt: "未読のニュースがあります。",
      title: "未読のニュースがあります。",
    },
    closest: (sel) =>
      sel === "td"
        ? makeEl({
            tagName: "TD",
            querySelectorAll: (s) => (s === "a[href]" ? [makeAnchor("course_986454")] : []),
          })
        : null,
  });

  const { doc } = makeButtonFactoryDoc({
    querySelectorAll: (sel) => {
      if (sel === '.unread a[href*="_news_"]') return [unreadAnchor, otherAnchor];
      if (sel === "img") return [homeNewsIcon];
      return [];
    },
  });

  const reader = new ManabaNewsReader(config, null, {
    documentRef: doc,
    locationRef: { href: "https://cit.manaba.jp/ct/course_986454_news" },
    fetchImpl: (url, init) => {
      fetchOptionsSeen.push(init);
      if (url.endsWith("course_986454_news?start=1&pagelen=50")) {
        const row1 = readSet.has("1949023")
          ? '<td class="newstext"><a href="course_986454_news_1949023">1</a></td>'
          : '<td class="newstext unread"><a href="course_986454_news_1949023">1</a></td>';
        return Promise.resolve({
          ok: true,
          text: () =>
            Promise.resolve(`
              <table><tr>${row1}</tr></table>
              <a href="course_986454_news?start=51&amp;pagelen=50">次へ</a>
            `),
        });
      }
      if (url.endsWith("course_986454_news?start=51&pagelen=50")) {
        const row2 = readSet.has("1948993")
          ? '<td class="newstext"><a href="course_986454_news_1948993">2</a></td>'
          : '<td class="newstext unread"><a href="course_986454_news_1948993">2</a></td>';
        return Promise.resolve({
          ok: true,
          text: () => Promise.resolve(`<table><tr>${row2}</tr></table>`),
        });
      }
      if (url.endsWith("course_986454_news_1949023")) {
        readSet.add("1949023");
        return Promise.resolve({ ok: true, text: () => Promise.resolve("<div>detail 1</div>") });
      }
      if (url.endsWith("course_986454_news_1948993")) {
        readSet.add("1948993");
        return Promise.resolve({ ok: true, text: () => Promise.resolve("<div>detail 2</div>") });
      }
      return Promise.resolve({ ok: false, text: () => Promise.resolve("") });
    },
    requestDelayMs: 0,
  });

  const result = await reader.markCourseNewsRead("986454");
  assert.deepEqual(result, { total: 2, succeeded: 2, failed: 0 });
  assert.ok(fetchOptionsSeen.every((opt) => opt?.cache === "no-store"));
  assert.equal(unreadCell.dataset.manabaExtNewsRead, "true");
  assert.equal(otherCell.dataset.manabaExtNewsRead, undefined);
  assert.equal(homeNewsIcon.getAttribute("src"), "/icon_coursenews_off.png");
  assert.equal(homeNewsIcon.alt, "");
  assert.equal(homeNewsIcon.title, "");
});

test("ManabaNewsReader: 一覧スキャン失敗や停滞時は無限ループせず失敗扱いとして DOM を維持する", async () => {
  const config = await loadConfig();
  const unreadCell = makeEl({ tagName: "TD" });
  const unreadAnchor = makeAnchor("course_986454_news_1949023", "未読");
  unreadAnchor.closest = (sel) => (sel === ".unread" ? unreadCell : null);

  const { doc } = makeButtonFactoryDoc({
    querySelectorAll: (sel) => {
      if (sel === '.unread a[href*="_news_"]') return [unreadAnchor];
      return [];
    },
  });

  let detailHits = 0;
  const reader = new ManabaNewsReader(config, null, {
    documentRef: doc,
    locationRef: { href: "https://cit.manaba.jp/ct/course_986454_news" },
    fetchImpl: (url) => {
      if (url.includes("_news_1949023")) {
        detailHits += 1;
        return Promise.resolve({
          ok: true,
          text: () => Promise.resolve("<div>still unread</div>"),
        });
      }
      return Promise.resolve({
        ok: true,
        text: () =>
          Promise.resolve(
            '<table><tr><td class="newstext unread"><a href="course_986454_news_1949023">1</a></td></tr></table>',
          ),
      });
    },
    requestDelayMs: 0,
  });

  const result = await reader.markCourseNewsRead("986454");
  assert.deepEqual(result, { total: 1, succeeded: 0, failed: 1 });
  assert.equal(detailHits, 1);
  assert.equal(unreadCell.dataset.manabaExtNewsRead, undefined);
});

test("ManabaNewsReader: コースニュース一覧画面でのボタン注入・確認・トースト・無効化削除", async () => {
  const config = await loadConfig();
  const h1 = makeEl({ tagName: "H1", textContent: "コースニュース一覧" });
  const unreadCell = makeEl({ tagName: "TD" });
  const unreadAnchor = makeAnchor("course_986454_news_1949023", "ニュース1");
  unreadAnchor.closest = (sel) => (sel === ".unread" ? unreadCell : null);

  let buttonsRef: MockEl[] = [];
  const { doc, buttons } = makeButtonFactoryDoc({
    querySelector: (sel) => {
      if (sel === '.unread a[href*="_news_"]') return unreadAnchor;
      if (sel === "h1") return h1;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel.includes("_news_")) {
        return unreadCell.dataset.manabaExtNewsRead === "true" ? [] : [unreadAnchor];
      }
      if (sel === '[data-manaba-ext-action="news-mark-read"]') {
        return buttonsRef.filter((b) => !b.removed);
      }
      return [];
    },
  });
  buttonsRef = buttons;

  const confirmCalls: Array<{ title: string; message: string }> = [];
  const toastCalls: Array<{ tpl: string; vars: Record<string, string | number>; tone?: string }> =
    [];
  const mockUi = {
    confirmAction(title: string, message: string) {
      confirmCalls.push({ title, message });
      return Promise.resolve(true);
    },
    showFormattedToast(tpl: string, vars: Record<string, string | number>, tone?: string) {
      toastCalls.push({ tpl, vars, tone });
    },
  };

  let read = false;
  const reader = new ManabaNewsReader(config, mockUi, {
    documentRef: doc,
    locationRef: { href: "https://cit.manaba.jp/ct/course_986454_news" },
    fetchImpl: (url) => {
      if (url.includes("_news_1949023")) {
        read = true;
        return Promise.resolve({ ok: true, text: () => Promise.resolve("<div>done</div>") });
      }
      return Promise.resolve({
        ok: true,
        text: () =>
          Promise.resolve(
            read
              ? "<div>all read</div>"
              : '<table><tr><td class="newstext unread"><a href="course_986454_news_1949023">1</a></td></tr></table>',
          ),
      });
    },
    requestDelayMs: 0,
  });

  reader.init({ newsBulkReadEnabled: true });
  assert.equal(h1.children.length, 1);
  const injectedBtn = h1.children[0];
  assert.equal(injectedBtn.dataset.manabaExtAction, "news-mark-read");
  assert.equal(injectedBtn.dataset.manabaExtCourseId, "986454");

  await injectedBtn.dispatchEvent({ type: "click", preventDefault() {}, stopPropagation() {} });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(confirmCalls.length, 1);
  assert.equal(toastCalls.length, 1);
  assert.deepEqual(toastCalls[0].vars, { count: 1 });
  assert.equal(injectedBtn.removed, true);
  assert.equal(unreadCell.dataset.manabaExtNewsRead, "true");

  const dummyBtn = makeEl({ tagName: "BUTTON", dataset: { manabaExtAction: "news-mark-read" } });
  h1.appendChild(dummyBtn);
  buttonsRef.push(dummyBtn);
  reader.updateSettings({ newsBulkReadEnabled: false });
  assert.equal(dummyBtn.removed, true);
});

test("ManabaNewsReader: ホーム画面・コースTOP画面でのボタン注入と一括既読化", async () => {
  const config = await loadConfig();
  const courseLink = makeAnchor("course_986454", "教職課程");
  const cell = makeEl({
    tagName: "TD",
    querySelectorAll: (sel) => (sel === "a[href]" ? [courseLink] : []),
  });
  const iconImg = makeEl({
    tagName: "IMG",
    attrs: { src: "/icon_coursenews_on.png" },
    closest: (sel) => (sel === "td" ? cell : null),
  });
  const headerH2 = makeEl({ tagName: "H2", textContent: "コース一覧" });

  let buttonsRef: MockEl[] = [];
  const { doc, buttons } = makeButtonFactoryDoc({
    querySelector: (sel) => (sel === ".my-infolist-header h2" ? headerH2 : null),
    querySelectorAll: (sel) => {
      if (sel === "img") return [iconImg];
      if (sel === '[data-manaba-ext-action="news-mark-read"]') {
        return buttonsRef.filter((b) => !b.removed);
      }
      return [];
    },
  });
  buttonsRef = buttons;

  const confirmMessages: string[] = [];
  const toastCalls: Array<{ tpl: string; vars: Record<string, string | number>; tone?: string }> =
    [];
  const mockUi = {
    confirmAction(_title: string, message: string) {
      confirmMessages.push(message);
      return Promise.resolve(true);
    },
    showFormattedToast(tpl: string, vars: Record<string, string | number>, tone?: string) {
      toastCalls.push({ tpl, vars, tone });
    },
  };

  let read = false;
  const reader = new ManabaNewsReader(config, mockUi, {
    documentRef: doc,
    locationRef: { href: "https://cit.manaba.jp/ct/home" },
    fetchImpl: (url) => {
      if (url.includes("_news_1949023")) {
        read = true;
        return Promise.resolve({ ok: true, text: () => Promise.resolve("<div>done</div>") });
      }
      return Promise.resolve({
        ok: true,
        text: () =>
          Promise.resolve(
            read
              ? "<div>no unread</div>"
              : '<table><tr><td class="newstext unread"><a href="course_986454_news_1949023">1</a></td></tr></table>',
          ),
      });
    },
    requestDelayMs: 0,
  });

  reader.init({ newsBulkReadEnabled: true });
  assert.equal(headerH2.children.length, 1);
  const homeBtn = headerH2.children[0];
  assert.equal(homeBtn.dataset.manabaExtScope, "home");

  await homeBtn.dispatchEvent({ type: "click", preventDefault() {}, stopPropagation() {} });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(confirmMessages.length, 1);
  assert.match(confirmMessages[0], /1 コース/);
  assert.equal(toastCalls.length, 1);
  assert.deepEqual(toastCalls[0].vars, { count: 1 });
  assert.equal(iconImg.getAttribute("src"), "/icon_coursenews_off.png");
  assert.equal(homeBtn.removed, true);

  // コースTOP画面 (.groupnewslist + .showmore) のテスト
  const courseUnreadCell = makeEl({ tagName: "TH" });
  const courseUnreadAnchor = makeAnchor("course_986454_news_1949023", "ニュース");
  courseUnreadAnchor.closest = (sel) => (sel === ".unread" ? courseUnreadCell : null);
  const showmore = makeEl({ tagName: "DIV" });
  const cardBody = makeEl({
    tagName: "DIV",
    querySelector: (sel) => (sel === ".showmore" ? showmore : null),
  });
  const groupNewsList = makeEl({
    tagName: "DIV",
    querySelector: (sel) => (sel.includes("_news_") ? courseUnreadAnchor : null),
    closest: (sel) => (sel === ".info-list-card-body" ? cardBody : null),
  });
  const { doc: courseDoc } = makeButtonFactoryDoc({
    querySelector: (sel) => (sel === ".groupnewslist" ? groupNewsList : null),
  });
  const courseReader = new ManabaNewsReader(config, mockUi, {
    documentRef: courseDoc,
    locationRef: { href: "https://cit.manaba.jp/ct/course_986454" },
    requestDelayMs: 0,
  });
  courseReader.init({ newsBulkReadEnabled: true });
  assert.equal(showmore.children.length, 1);
  assert.equal(showmore.children[0].textContent, config.ui?.newsBulkReadButtonShortLabel);
});
