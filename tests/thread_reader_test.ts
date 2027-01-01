import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ManabaThreadReader } from "../src/content/thread_reader.ts";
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
        if (sel === '[data-manaba-ext-action="thread-mark-read"]') {
          return buttons.filter((b) => !b.removed);
        }
        return [];
      }),
  };
  return { doc, buttons };
}

test("ManabaThreadReader.extractUnreadThreadUrls: ?action=tunread のみ対象コース分を重複なく抽出する", () => {
  const html = `
    <table class="stdlist">
      <tr>
        <td class="tunread"><a href="course_1671612_topics_369_tflat?action=tunread"><span class="my-unreadcount">1</span></a></td>
        <td class="tunread"><a href="course_1671612_topics_369_tflat?action=tunread">重複</a></td>
        <td class="tunread"><a href="course_1671612_topics_370_tflat">既読</a></td>
        <td class="tunread"><a href="course_9999999_topics_12_tflat?action=tunread">他コース</a></td>
        <td class="tunread"><a href="course_1671612_topics_371_tflat?foo=1&amp;action=tunread">別件</a></td>
      </tr>
    </table>
  `;
  const urls = ManabaThreadReader.extractUnreadThreadUrls(
    html,
    "https://cit.manaba.jp/ct/course_1671612_topics",
    "1671612",
  );
  assert.deepEqual(urls, [
    "https://cit.manaba.jp/ct/course_1671612_topics_369_tflat?action=tunread",
    "https://cit.manaba.jp/ct/course_1671612_topics_371_tflat?foo=1&action=tunread",
  ]);
});

test("ManabaThreadReader.extractNextTopicPageUrls: start=1 の件数切替を除外し start > 1 を pagelen=50 で抽出する", () => {
  const html = `
    <div class="navigator">
      <a href="course_1671612_topics?start=1&amp;pagelen=5">5件</a>
      <a href="course_1671612_topics?start=1&amp;pagelen=10">10件</a>
      <a href="course_1671612_topics?start=1&amp;pagelen=20">20件</a>
      <a href="course_1671612_topics?start=51&amp;pagelen=20">次へ</a>
      <a href="course_1671612_topics?start=101&amp;pagelen=50">3ページ目</a>
      <a href="course_9999999_topics?start=51&amp;pagelen=50">他コース</a>
    </div>
  `;
  const urls = ManabaThreadReader.extractNextTopicPageUrls(
    html,
    "https://cit.manaba.jp/ct/course_1671612_topics?start=1&pagelen=50",
    "1671612",
  );
  assert.deepEqual(urls, [
    "https://cit.manaba.jp/ct/course_1671612_topics?start=51&pagelen=50",
    "https://cit.manaba.jp/ct/course_1671612_topics?start=101&pagelen=50",
  ]);
});

test("ManabaThreadReader.extractCourseIdFromThreadIcon: ホームのセル内リンクからコース ID を解決する", () => {
  const courseAnchor = makeAnchor("course_1671612", "キャリアデザインⅡ");
  const cell = makeEl({
    tagName: "TD",
    querySelectorAll: (sel) => (sel === "a[href]" ? [courseAnchor] : []),
  });
  const img = makeEl({
    tagName: "IMG",
    attrs: { src: "/icon_coursethread_on.png" },
    closest: (sel) => (sel === "td" ? cell : null),
  });
  assert.equal(ManabaThreadReader.extractCourseIdFromThreadIcon(img), "1671612");
});

test("ManabaThreadReader.markCourseThreadsRead: 複数ページの未読スレッドと複数ページ詳細を巡回して DOM も既読化する", async () => {
  const config = await loadConfig();
  const visitedUrls: string[] = [];
  let page1Calls = 0;
  let thread370Calls = 0;

  const anchor369 = makeAnchor("course_1671612_topics_369_tflat?action=tunread", "1");
  const anchorOther = makeAnchor("course_9999999_topics_1_tflat?action=tunread", "1");
  const homeThreadIcon = makeEl({
    tagName: "IMG",
    attrs: {
      src: "/icon_coursethread_on.png",
      alt: "スレッドに未読のコメントがあります。",
      title: "スレッドに未読のコメントがあります。",
    },
    closest: (sel) =>
      sel === "td"
        ? makeEl({
            tagName: "TD",
            querySelectorAll: (s) => (s === "a[href]" ? [makeAnchor("course_1671612")] : []),
          })
        : null,
  });

  const { doc } = makeButtonFactoryDoc({
    querySelectorAll: (sel) => {
      if (sel === 'a[href*="action=tunread"]') return [anchor369, anchorOther];
      if (sel === "img") return [homeThreadIcon];
      return [];
    },
  });

  const fetchImpl = (url: string) => {
    visitedUrls.push(url);
    if (url.endsWith("course_1671612_topics?start=1&pagelen=50")) {
      page1Calls++;
      if (page1Calls === 1) {
        return Promise.resolve({
          ok: true,
          text: () =>
            Promise.resolve(`
              <a href="course_1671612_topics_369_tflat?action=tunread">1</a>
              <a href="course_1671612_topics?start=51&amp;pagelen=50">次へ</a>
            `),
        });
      }
      // 2周目はまだ未読が残っている 370（2 -> 1）を返す
      if (thread370Calls === 1) {
        return Promise.resolve({
          ok: true,
          text: () =>
            Promise.resolve(`
              <a href="course_1671612_topics_370_tflat?action=tunread"><span class="my-unreadcount">1</span></a>
            `),
        });
      }
      return Promise.resolve({ ok: true, text: () => Promise.resolve("<div>完了</div>") });
    }
    if (url.endsWith("course_1671612_topics?start=51&pagelen=50")) {
      return Promise.resolve({
        ok: true,
        text: () =>
          Promise.resolve(
            `<a href="course_1671612_topics_370_tflat?action=tunread"><span class="my-unreadcount">2</span></a>`,
          ),
      });
    }
    if (url.startsWith("https://cit.manaba.jp/ct/course_1671612_topics_369_tflat?action=tunread")) {
      return Promise.resolve({ ok: true, text: () => Promise.resolve("<div>単一ページ</div>") });
    }
    if (url.startsWith("https://cit.manaba.jp/ct/course_1671612_topics_370_tflat?action=tunread")) {
      thread370Calls++;
      // 1回目のアクセスではページングありを返し、再スキャンを誘発する
      const body =
        thread370Calls === 1
          ? `<a href="course_1671612_topics_370_tflat?start=51&amp;pagelen=50">次へ</a>`
          : "<div>すべて既読</div>";
      return Promise.resolve({ ok: true, text: () => Promise.resolve(body) });
    }
    return Promise.resolve({ ok: false, text: () => Promise.resolve("") });
  };

  const reader = new ManabaThreadReader(config, null, {
    documentRef: doc,
    locationRef: { href: "https://cit.manaba.jp/ct/course_1671612_topics" },
    fetchImpl,
    requestDelayMs: 0,
  });

  const result = await reader.markCourseThreadsRead("1671612");
  assert.deepEqual(result, { total: 2, succeeded: 2, failed: 0 });
  assert.ok(
    visitedUrls.includes(
      "https://cit.manaba.jp/ct/course_1671612_topics_369_tflat?action=tunread&pagelen=50",
    ),
  );
  assert.ok(
    visitedUrls.includes(
      "https://cit.manaba.jp/ct/course_1671612_topics_370_tflat?action=tunread&pagelen=50",
    ),
  );
  assert.equal(thread370Calls, 2);

  // 対象コースの DOM 未読表示は除去され、他コースは残る
  assert.equal(anchor369.removed, true);
  assert.equal(anchorOther.removed, false);
  // ホームのアイコンも既読版へ切り替わる
  assert.equal(homeThreadIcon.getAttribute("src"), "/icon_coursethread_off.png");
  assert.equal(homeThreadIcon.alt, "");
  assert.equal(homeThreadIcon.title, "");
});

test("ManabaThreadReader: topics 画面でのボタン注入・確認ダイアログ・完了トースト・無効化削除", async () => {
  const config = await loadConfig();
  const existingNewThread = makeAnchor(
    "course_1671612_topics?action=newthread",
    "スレッドを立てる",
  );
  const rightmostHost = makeEl({ tagName: "DIV" });
  rightmostHost.appendChild(existingNewThread);

  const unreadAnchor = makeAnchor("course_1671612_topics_369_tflat?action=tunread", "1");
  let buttonsRef: MockEl[] = [];
  const { doc, buttons } = makeButtonFactoryDoc({
    querySelector: (sel) => {
      if (sel === 'a[href*="action=tunread"]') return unreadAnchor;
      if (sel === ".rightmostbutton-in-h1") return rightmostHost;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === 'a[href*="action=tunread"]') return unreadAnchor.removed ? [] : [unreadAnchor];
      if (sel === '[data-manaba-ext-action="thread-mark-read"]') {
        return buttonsRef.filter((b) => !b.removed);
      }
      return [];
    },
  });
  buttonsRef = buttons;

  const confirmCalls: Array<{ title: string; message: string }> = [];
  const toastCalls: Array<{
    tpl?: string;
    vars?: Record<string, string | number>;
    msg?: string;
    tone?: string;
  }> = [];
  const mockUi = {
    confirmAction(title: string, message: string) {
      confirmCalls.push({ title, message });
      return Promise.resolve(true);
    },
    showFormattedToast(tpl: string, vars: Record<string, string | number>, tone?: string) {
      toastCalls.push({ tpl, vars, tone });
    },
    showToast(msg: string, tone?: string) {
      toastCalls.push({ msg, tone });
    },
  };

  let markedReadOnServer = false;
  const reader = new ManabaThreadReader(config, mockUi, {
    documentRef: doc,
    locationRef: { href: "https://cit.manaba.jp/ct/course_1671612_topics" },
    fetchImpl: (url) => {
      if (url.includes("action=tunread")) {
        markedReadOnServer = true;
        return Promise.resolve({ ok: true, text: () => Promise.resolve("<div>done</div>") });
      }
      return Promise.resolve({
        ok: true,
        text: () =>
          Promise.resolve(
            markedReadOnServer
              ? "<div>no unread</div>"
              : '<a href="course_1671612_topics_369_tflat?action=tunread">1</a>',
          ),
      });
    },
    requestDelayMs: 0,
  });

  reader.init({ threadBulkReadEnabled: true });
  assert.equal(rightmostHost.children.length, 2);
  const injectedBtn = rightmostHost.children[0];
  assert.equal(injectedBtn.dataset.manabaExtAction, "thread-mark-read");
  assert.equal(injectedBtn.dataset.manabaExtCourseId, "1671612");

  // クリックで既読化が走り完了後にボタンと未読リンクが消える
  await injectedBtn.dispatchEvent({ type: "click", preventDefault() {}, stopPropagation() {} });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(confirmCalls.length, 1);
  assert.equal(toastCalls.length, 1);
  assert.deepEqual(toastCalls[0].vars, { count: 1 });
  assert.equal(injectedBtn.removed, true);
  assert.equal(unreadAnchor.removed, true);

  // OFF にすると残存ボタンも消える（再スキャン後に検証）
  const dummyBtn = makeEl({
    tagName: "BUTTON",
    dataset: { manabaExtAction: "thread-mark-read" },
  });
  rightmostHost.appendChild(dummyBtn);
  buttonsRef.push(dummyBtn);
  reader.updateSettings({ threadBulkReadEnabled: false });
  assert.equal(dummyBtn.removed, true);
});

test("ManabaThreadReader: ホーム画面での全コース一括既読とトグル再有効化", async () => {
  const config = await loadConfig();
  const courseLink = makeAnchor("course_1671612", "キャリアデザインⅡ");
  const cell = makeEl({
    tagName: "TD",
    querySelectorAll: (sel) => (sel === "a[href]" ? [courseLink] : []),
  });
  const iconImg = makeEl({
    tagName: "IMG",
    attrs: { src: "/icon_coursethread_on.png" },
    closest: (sel) => (sel === "td" ? cell : null),
  });
  const headerH2 = makeEl({ tagName: "H2", textContent: "コース一覧" });

  let buttonsRef: MockEl[] = [];
  const { doc, buttons } = makeButtonFactoryDoc({
    querySelector: (sel) => {
      if (sel === ".my-infolist-header h2") return headerH2;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === "img") return [iconImg];
      if (sel === '[data-manaba-ext-action="thread-mark-read"]') {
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

  let homeMarkedReadOnServer = false;
  const reader = new ManabaThreadReader(config, mockUi, {
    documentRef: doc,
    locationRef: { href: "https://cit.manaba.jp/ct/home" },
    fetchImpl: (url) => {
      if (url.includes("action=tunread")) {
        homeMarkedReadOnServer = true;
        return Promise.resolve({ ok: true, text: () => Promise.resolve("<div>done</div>") });
      }
      return Promise.resolve({
        ok: true,
        text: () =>
          Promise.resolve(
            homeMarkedReadOnServer
              ? "<div>no unread</div>"
              : '<a href="course_1671612_topics_369_tflat?action=tunread">1</a>',
          ),
      });
    },
    requestDelayMs: 0,
  });

  reader.init({ threadBulkReadEnabled: true });
  assert.equal(headerH2.children.length, 1);
  const homeBtn = headerH2.children[0];
  assert.equal(homeBtn.dataset.manabaExtScope, "home");

  await homeBtn.dispatchEvent({ type: "click", preventDefault() {}, stopPropagation() {} });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(confirmMessages.length, 1);
  assert.match(confirmMessages[0], /1 コース/);
  assert.equal(toastCalls.length, 1);
  assert.deepEqual(toastCalls[0].vars, { count: 1 });
  assert.equal(iconImg.getAttribute("src"), "/icon_coursethread_off.png");
  assert.equal(homeBtn.removed, true);
});

test("ManabaThreadReader: コースTOP画面のボタン注入と一部失敗時の警告トースト・ボタン維持", async () => {
  const config = await loadConfig();
  const unreadAnchor = makeAnchor("course_1671612_topics_369_tflat?action=tunread", "1");
  const showmore = makeEl({ tagName: "DIV" });
  const cardBody = makeEl({
    tagName: "DIV",
    querySelector: (sel) => (sel === ".showmore" ? showmore : null),
  });
  const groupList = makeEl({
    tagName: "DIV",
    querySelector: (sel) => (sel === 'a[href*="action=tunread"]' ? unreadAnchor : null),
    closest: (sel) => (sel === ".info-list-card-body" ? cardBody : null),
  });

  let buttonsRef: MockEl[] = [];
  const { doc, buttons } = makeButtonFactoryDoc({
    querySelector: (sel) => {
      if (sel === ".groupthreadlist") return groupList;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === 'a[href*="action=tunread"]') return [unreadAnchor];
      if (sel === '[data-manaba-ext-action="thread-mark-read"]') {
        return buttonsRef.filter((b) => !b.removed);
      }
      return [];
    },
  });
  buttonsRef = buttons;

  const toastCalls: Array<{ tpl: string; vars: Record<string, string | number>; tone?: string }> =
    [];
  const mockUi = {
    confirmAction: () => Promise.resolve(true),
    showFormattedToast: (tpl: string, vars: Record<string, string | number>, tone?: string) => {
      toastCalls.push({ tpl, vars, tone });
    },
  };

  const reader = new ManabaThreadReader(config, mockUi, {
    documentRef: doc,
    locationRef: { href: "https://cit.manaba.jp/ct/course_1671612" },
    fetchImpl: (url) => {
      if (url.includes("action=tunread")) {
        return Promise.resolve({ ok: false, text: () => Promise.resolve("") });
      }
      return Promise.resolve({
        ok: true,
        text: () =>
          Promise.resolve('<a href="course_1671612_topics_369_tflat?action=tunread">1</a>'),
      });
    },
    sendMessage: () => Promise.resolve({ ok: false }),
    requestDelayMs: 0,
  });

  reader.init({ threadBulkReadEnabled: true });
  assert.equal(showmore.children.length, 1);
  const courseBtn = showmore.children[0];
  assert.equal(courseBtn.textContent, config.ui?.threadBulkReadButtonShortLabel);

  await courseBtn.dispatchEvent({ type: "click", preventDefault() {}, stopPropagation() {} });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(toastCalls.length, 1);
  assert.equal(toastCalls[0].tone, "warning");
  assert.deepEqual(toastCalls[0].vars, { succeeded: 0, total: 1 });
  assert.equal(courseBtn.removed, false);
  assert.equal(courseBtn.disabled, false);
  assert.equal(courseBtn.dataset.state, "ready");
});

test("ManabaThreadReader.markCourseThreadsRead: 140件超の大量未読スレッドを pagelen=50・no-store で 0 件まで連続既読化する", async () => {
  const config = await loadConfig();
  let remainingUnread = 140;
  const fetchOptionsSeen: Array<RequestInit | undefined> = [];
  const fetchedThreadUrls: string[] = [];

  const unreadAnchor = makeAnchor("course_140294_topics_20_tflat?action=tunread", "140");
  const { doc } = makeButtonFactoryDoc({
    querySelectorAll: (sel) => {
      if (sel === 'a[href*="action=tunread"]') return [unreadAnchor];
      return [];
    },
  });

  const reader = new ManabaThreadReader(config, null, {
    documentRef: doc,
    locationRef: { href: "https://cit.manaba.jp/ct/course_140294_topics" },
    fetchImpl: (url, init) => {
      fetchOptionsSeen.push(init);
      if (url.includes("action=tunread")) {
        fetchedThreadUrls.push(url);
        assert.ok(url.includes("pagelen=50"));
        remainingUnread = Math.max(0, remainingUnread - 50);
        return Promise.resolve({ ok: true, text: () => Promise.resolve("<div>read 50</div>") });
      }
      return Promise.resolve({
        ok: true,
        text: () =>
          Promise.resolve(
            remainingUnread > 0
              ? `<a href="course_140294_topics_20_tflat?action=tunread"><span class="my-unreadcount">${remainingUnread}</span></a>`
              : "<div>all read</div>",
          ),
      });
    },
    requestDelayMs: 0,
  });

  const result = await reader.markCourseThreadsRead("140294");
  assert.deepEqual(result, { total: 1, succeeded: 1, failed: 0 });
  assert.equal(remainingUnread, 0);
  assert.equal(fetchedThreadUrls.length, 3);
  assert.ok(fetchOptionsSeen.every((opt) => opt?.cache === "no-store"));
  assert.equal(unreadAnchor.removed, true);
});

test("ManabaThreadReader.markCourseThreadsRead: 未読件数が減らない場合は停滞を検知して失敗扱いとし DOM を消さない", async () => {
  const config = await loadConfig();
  const unreadAnchor = makeAnchor("course_140294_topics_20_tflat?action=tunread", "140");
  const { doc } = makeButtonFactoryDoc({
    querySelectorAll: (sel) => {
      if (sel === 'a[href*="action=tunread"]') return [unreadAnchor];
      return [];
    },
  });

  let threadHits = 0;
  const reader = new ManabaThreadReader(config, null, {
    documentRef: doc,
    locationRef: { href: "https://cit.manaba.jp/ct/course_140294_topics" },
    fetchImpl: (url) => {
      if (url.includes("action=tunread")) {
        threadHits += 1;
        return Promise.resolve({ ok: true, text: () => Promise.resolve("<div>still 140</div>") });
      }
      return Promise.resolve({
        ok: true,
        text: () =>
          Promise.resolve(
            '<a href="course_140294_topics_20_tflat?action=tunread"><span class="my-unreadcount">140</span></a>',
          ),
      });
    },
    requestDelayMs: 0,
  });

  const result = await reader.markCourseThreadsRead("140294");
  assert.deepEqual(result, { total: 1, succeeded: 0, failed: 1 });
  assert.equal(threadHits, 1);
  assert.equal(unreadAnchor.removed, false);
});
