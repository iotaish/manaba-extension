import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  buildAssignmentKey,
  ManabaNoticeHider,
  parseMaskedAssignmentIds,
} from "../src/content/notice_hider.ts";
import type { ExtensionConfig } from "../src/types/config.ts";

async function loadConfig(): Promise<ExtensionConfig> {
  const configText = await readFile(new URL("../src/config.json", import.meta.url), "utf8");
  return JSON.parse(configText) as ExtensionConfig;
}

interface MockEl {
  tagName: string;
  textContent: string;
  dataset: Record<string, string | undefined>;
  src?: string;
  href?: string;
  removed?: boolean;
  getAttribute?: (name: string) => string | null;
  querySelector: (sel: string) => MockEl | null;
  querySelectorAll: (sel: string) => MockEl[];
  closest: (sel: string) => MockEl | null;
  parentElement: MockEl | null;
  children: MockEl[];
  appendChild: (child: MockEl) => MockEl;
  insertAdjacentElement: () => void;
  insertCell?: () => MockEl;
  remove: () => void;
}

function makeEl({
  tagName = "DIV",
  textContent = "",
  dataset = {},
  querySelector = null,
  querySelectorAll = null,
  closest = null,
}: {
  tagName?: string;
  textContent?: string;
  dataset?: Record<string, string | undefined>;
  querySelector?: ((sel: string) => MockEl | null) | null;
  querySelectorAll?: ((sel: string) => MockEl[]) | null;
  closest?: ((sel: string) => MockEl | null) | null;
} = {}): MockEl {
  return {
    tagName,
    textContent,
    dataset,
    querySelector: querySelector || (() => null),
    querySelectorAll: querySelectorAll || (() => []),
    closest: closest || (() => null),
    parentElement: null,
    children: [],
    appendChild(child) {
      this.children.push(child);
      child.parentElement = this;
      return child;
    },
    insertAdjacentElement() {},
    remove() {
      this.removed = true;
    },
  };
}

function makeAnchor(href: string, textContent: string): MockEl {
  return {
    ...makeEl({ tagName: "A", textContent }),
    href: href.startsWith("http") ? href : `https://cit.manaba.jp/ct/${href}`,
    getAttribute: (name) => (name === "href" ? href : null),
  };
}

function makeAssignmentRow({
  typeLabel,
  typeHref,
  titleHref,
  title,
  courseHref,
  courseName,
  deadline,
}: {
  typeLabel: string;
  typeHref: string;
  titleHref: string;
  title: string;
  courseHref: string;
  courseName: string;
  deadline: string;
}) {
  const typeAnchor = makeAnchor(typeHref, typeLabel);
  const titleAnchor = makeAnchor(titleHref, title);
  const courseAnchor = makeAnchor(courseHref, courseName);

  const titleBox = makeEl({ tagName: "DIV", textContent: title });
  titleBox.querySelector = (sel) => (sel.includes("a[href]") ? titleAnchor : null);

  const courseBox = makeEl({ tagName: "DIV", textContent: courseName });
  courseBox.querySelector = (sel) => (sel.includes("a[href]") ? courseAnchor : null);

  const titleCell = makeEl({ tagName: "TD" });
  const row = makeEl({ tagName: "TR" });
  row.querySelector = (sel) => {
    if (sel.includes("myassignments-title")) return titleBox;
    if (sel.includes("mycourse-title")) return courseBox;
    return null;
  };
  const deadlineCell = makeEl({ tagName: "TD", textContent: deadline });
  row.querySelectorAll = (sel) => {
    if (sel === "a[href]") return [typeAnchor, titleAnchor, courseAnchor];
    if (sel === "td, th") {
      return [makeEl({ tagName: "TD", textContent: typeLabel }), titleCell, deadlineCell];
    }
    return [];
  };
  row.insertCell = () => {
    const cell = makeEl({ tagName: "TD" });
    row.children.push(cell);
    return cell;
  };
  titleBox.closest = (sel) => (sel === "tr" ? row : null);
  titleBox.parentElement = titleCell;
  return { row, titleBox, titleCell, titleAnchor };
}

const LISTEDIT_HTML = `
  <table class="stdlist"><tbody>
    <tr class="row0">
      <td class="center"><a href="course_1674060_survey">アンケート</a></td>
      <td><div class="myassignments-title"><a href="course_1674060_survey_1872371">オンライン参加申請</a></div></td>
      <td><div class="mycourse-title"><a href="course_1674060">データ通信情工</a></div></td>
      <td class="center td-period">2026-09-28 18:46</td>
      <td class="center"><input type="checkbox" name="maskoid" value="1872371" checked=""></td>
    </tr>
    <tr class="row1">
      <td class="center"><a href="course_1857339_report">レポート</a></td>
      <td><div class="myassignments-title"><a href="course_1857339_report_1952927">1211仕様書</a></div></td>
      <td><div class="mycourse-title"><a href="course_1857339">プログラミング言語補習</a></div></td>
      <td class="center td-period">2026-12-15 23:55</td>
      <td class="center"><input type="checkbox" name="maskoid" value="1952927"></td>
    </tr>
  </tbody></table>`;

test("buildAssignmentKey: 課題 ID からキーを生成する", () => {
  assert.equal(buildAssignmentKey("1872371"), "assignment:1872371");
});

test("parseMaskedAssignmentIds: listedit HTML から checked の maskoid だけを抽出する", () => {
  assert.deepEqual(parseMaskedAssignmentIds(LISTEDIT_HTML), ["1872371"]);
  assert.deepEqual(ManabaNoticeHider.parseMaskedAssignmentIds(LISTEDIT_HTML), ["1872371"]);
});

test("ManabaNoticeHider.extractAssignmentFromRow: 未提出一覧の行から課題 ID・コース・締切を抽出する", () => {
  const { row } = makeAssignmentRow({
    typeLabel: "アンケート",
    typeHref: "course_1674060_survey",
    titleHref: "course_1674060_survey_1872371",
    title: "オンライン参加申請（交通機関が運休してる人のみ）",
    courseHref: "course_1674060",
    courseName: "データ通信情工　※情報3年_インターネット",
    deadline: "2026-09-28 18:46",
  });

  const assignment = ManabaNoticeHider.extractAssignmentFromRow(row);
  assert.ok(assignment);
  assert.equal(assignment.assignmentId, "1872371");
  assert.equal(assignment.courseId, "1674060");
  assert.equal(assignment.typeLabel, "アンケート");
  assert.equal(assignment.deadline, "2026-09-28 18:46");
});

test("ManabaNoticeHider.extractHomeCourse: ホーム画面の未提出アイコンからコースを抽出する", () => {
  const courseLink = makeAnchor("course_1674060", "データ通信情工　※情報3年_インターネット");
  const cell = makeEl({ tagName: "TD" });
  cell.querySelectorAll = (sel) => (sel === "a[href]" ? [courseLink] : []);
  const img = makeEl({ tagName: "IMG" });
  img.parentElement = cell;
  img.closest = (sel) => (sel === "td" ? cell : null);

  const course = ManabaNoticeHider.extractHomeCourse(img);
  assert.ok(course);
  assert.equal(course.courseId, "1674060");
});

test("ManabaNoticeHider: 標準設定で非表示にしたコースはホームの赤マークとバッジから消える", async () => {
  const config = await loadConfig();

  const courseLink = makeAnchor("course_1674060", "データ通信情工　※情報3年_インターネット");
  const cell = makeEl({ tagName: "TD" });
  cell.querySelectorAll = (sel) => (sel === "a[href]" ? [courseLink] : []);

  const deadlineImg = makeEl({ tagName: "IMG" });
  deadlineImg.src = "https://cit.manaba.jp/icon-coursedeadline-on.png";
  deadlineImg.getAttribute = (name) => (name === "src" ? "/icon-coursedeadline-on.png" : null);
  deadlineImg.parentElement = cell;
  deadlineImg.closest = (sel) => (sel === "td" ? cell : null);
  deadlineImg.dataset = {};

  const badge = makeEl({ tagName: "SPAN", textContent: "1" });
  badge.dataset = {};
  const badgeHost = makeEl({ tagName: "LI" });
  badgeHost.querySelectorAll = (sel) =>
    sel.includes("a[href]") ? [makeAnchor("course_1674060_survey", "アンケート")] : [];
  badge.closest = (sel) => (sel === "li" ? badgeHost : null);

  // 同じコースの別種別（レポート）のバッジは差し引かれない
  const reportBadge = makeEl({ tagName: "SPAN", textContent: "2" });
  reportBadge.dataset = {};
  const reportHost = makeEl({ tagName: "LI" });
  reportHost.querySelectorAll = (sel) =>
    sel.includes("a[href]") ? [makeAnchor("course_1674060_report", "レポート")] : [];
  reportBadge.closest = (sel) => (sel === "li" ? reportHost : null);

  const mockDoc = {
    body: null,
    querySelectorAll: (sel: string) => {
      if (sel === "img") return [deadlineImg];
      if (sel === "span.my-unreadcount") return [badge, reportBadge];
      return [];
    },
    querySelector: () => null,
  };

  const hider = new ManabaNoticeHider(config, {
    documentRef: mockDoc,
    locationRef: {
      href: "https://cit.manaba.jp/ct/course_1674060",
    },
    fetchImpl: () =>
      Promise.resolve({
        ok: true,
        text: () => Promise.resolve(LISTEDIT_HTML),
      }),
    storageGet: (key) => Promise.resolve({ [key]: [] }),
    storageSet: () => Promise.resolve(),
  });

  await hider.init({ noticeHideEnabled: true });

  // データ通信は未提出 1 件がすべて非表示にチェック済みのため赤マークが消える
  assert.equal(deadlineImg.dataset.manabaExtIgnoredAssignment, "true");
  // アンケートバッジは 1 - 1 = 0 で非表示になる
  assert.equal(badge.dataset.manabaExtIgnoredAssignment, "true");
  assert.equal(badge.dataset.manabaExtOriginalCount, "1");
  // 別種別（レポート）のバッジは減算されない
  assert.equal(reportBadge.textContent, "2");
  assert.equal(reportBadge.dataset.manabaExtIgnoredAssignment, undefined);

  // OFF にすると元に戻る
  hider.updateSettings({ noticeHideEnabled: false });
  assert.equal(deadlineImg.dataset.manabaExtIgnoredAssignment, "false");
  assert.equal(badge.textContent, "1");
  assert.equal(badge.dataset.manabaExtIgnoredAssignment, "false");
});

test("ManabaNoticeHider.parseAssignmentsFromHtml: listedit HTML から課題一覧を抽出する", () => {
  const results = ManabaNoticeHider.parseAssignmentsFromHtml(LISTEDIT_HTML, "");
  assert.equal(results.length, 2);
  assert.deepEqual(results.map((r) => r.assignmentId).sort(), ["1872371", "1952927"]);
  const onlyCourse = ManabaNoticeHider.parseAssignmentsFromHtml(LISTEDIT_HTML, "1674060");
  assert.equal(onlyCourse.length, 1);
  assert.equal(onlyCourse[0].assignmentId, "1872371");
});

test("ManabaNoticeHider: document_start 時に DOMContentLoaded 後に通知反映と無効時復元を行う", async () => {
  const config = await loadConfig();

  const courseLink = makeAnchor("course_1857339", "プログラミング言語補習");
  const cell = makeEl({ tagName: "TD" });
  cell.querySelectorAll = (sel) => (sel === "a[href]" ? [courseLink] : []);

  const deadlineImg = makeEl({ tagName: "IMG" });
  deadlineImg.src = "https://cit.manaba.jp/icon-coursedeadline-on.png";
  deadlineImg.getAttribute = (name) => (name === "src" ? "/icon-coursedeadline-on.png" : null);
  deadlineImg.parentElement = cell;
  deadlineImg.closest = (sel) => (sel === "td" ? cell : null);
  deadlineImg.dataset = {};

  const listeners = new Map<string, () => void>();
  let domReady = false;
  const mockDoc = {
    readyState: "loading",
    body: null,
    addEventListener(type: string, fn: () => void) {
      listeners.set(type, fn);
    },
    querySelectorAll: (sel: string) => (domReady && sel === "img" ? [deadlineImg] : []),
    querySelector: () => null,
  };

  const hider = new ManabaNoticeHider(config, {
    documentRef: mockDoc,
    locationRef: { href: "https://cit.manaba.jp/ct/home" },
    fetchImpl: () =>
      Promise.resolve({
        ok: true,
        text: () => Promise.resolve(LISTEDIT_HTML),
      }),
    storageGet: (key) => Promise.resolve({ [key]: [] }),
    storageSet: () => Promise.resolve(),
  });

  await hider.init({ noticeHideEnabled: true });
  // init 時点では DOM が未構築のためまだ属性が付いていない
  assert.equal(deadlineImg.dataset.manabaExtIgnoredAssignment, undefined);

  // DOMContentLoaded 発火で対象外コースの赤マークが復元される
  domReady = true;
  mockDoc.readyState = "interactive";
  listeners.get("DOMContentLoaded")?.();
  assert.equal(deadlineImg.dataset.manabaExtIgnoredAssignment, "false");

  // noticeHideEnabled: false で初期化しても DOMContentLoaded 後に FOUC 非表示を解除する
  const disabledImg = makeEl({ tagName: "IMG" });
  disabledImg.src = "https://cit.manaba.jp/icon-coursedeadline-on.png";
  disabledImg.dataset = {};
  const disabledListeners = new Map<string, () => void>();
  let disabledDomReady = false;
  const disabledDoc = {
    readyState: "loading",
    body: null,
    addEventListener(type: string, fn: () => void) {
      disabledListeners.set(type, fn);
    },
    querySelectorAll: (sel: string) => (disabledDomReady && sel === "img" ? [disabledImg] : []),
    querySelector: () => null,
  };
  const disabledHider = new ManabaNoticeHider(config, {
    documentRef: disabledDoc,
    locationRef: { href: "https://cit.manaba.jp/ct/home" },
    storageGet: (key) => Promise.resolve({ [key]: [] }),
    storageSet: () => Promise.resolve(),
  });
  await disabledHider.init({ noticeHideEnabled: false });
  disabledDomReady = true;
  disabledDoc.readyState = "interactive";
  disabledListeners.get("DOMContentLoaded")?.();
  assert.equal(disabledImg.dataset.manabaExtIgnoredAssignment, "false");
});

test("ManabaNoticeHider: page_* 配下でもコースメニューの非表示済み通知バッジを隠す", async () => {
  const config = await loadConfig();

  for (const href of [
    "https://cit.manaba.jp/ct/page_1862749c1674060",
    "https://cit.manaba.jp/ct/page_1862749c1674060_3759211504",
  ]) {
    const surveyAnchor = makeAnchor("course_1674060_survey", "");
    const menuBox = makeEl({ tagName: "DIV" });
    menuBox.querySelectorAll = (sel) => (sel.includes("a[href]") ? [surveyAnchor] : []);

    const surveyBadge = makeEl({ tagName: "SPAN", textContent: "1" });
    surveyBadge.dataset = {};
    surveyBadge.parentElement = menuBox;

    const mockDoc = {
      body: null,
      querySelectorAll: (sel: string) => (sel === "span.my-unreadcount" ? [surveyBadge] : []),
      querySelector: () => null,
    };

    const hider = new ManabaNoticeHider(config, {
      documentRef: mockDoc,
      locationRef: { href },
      fetchImpl: () =>
        Promise.resolve({
          ok: true,
          text: () => Promise.resolve(LISTEDIT_HTML),
        }),
      storageGet: (key) => Promise.resolve({ [key]: [] }),
      storageSet: () => Promise.resolve(),
    });

    await hider.init({ noticeHideEnabled: true });

    assert.equal(surveyBadge.dataset.manabaExtIgnoredAssignment, "true");
    assert.equal(surveyBadge.textContent, "0");
    assert.equal(surveyBadge.dataset.manabaExtOriginalCount, "1");
  }
});

test("ManabaNoticeHider: document_start の documentElement 監視でキャッシュ済みバッジを即時隠し DOMContentLoaded で ready 化する", async () => {
  const origObserver = globalThis.MutationObserver;
  const config = await loadConfig();

  let observedTarget: Node | null = null;
  const observerState: {
    callback:
      | ((
          mutations: Array<{
            addedNodes: Array<{ nodeType: number; dataset: Record<string, string> }>;
          }>,
        ) => void)
      | null;
  } = { callback: null };
  let disconnected = false;
  globalThis.MutationObserver = class {
    constructor(cb: MutationCallback) {
      observerState.callback = cb as unknown as typeof observerState.callback;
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
    const surveyAnchor = makeAnchor("course_1674060_survey", "");
    const menuBox = makeEl({ tagName: "DIV" });
    menuBox.querySelectorAll = (sel) => (sel.includes("a[href]") ? [surveyAnchor] : []);

    const surveyBadge = makeEl({ tagName: "SPAN", textContent: "1" });
    surveyBadge.dataset = {};
    surveyBadge.parentElement = menuBox;

    let badgePresent = false;
    const listeners = new Map<string, () => void>();
    const docEl = { dataset: {} as Record<string, string | undefined> };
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
      querySelectorAll: (sel: string) =>
        badgePresent && sel === "span.my-unreadcount" ? [surveyBadge] : [],
      querySelector: () => null,
    };

    let resolveFetch!: (res: { ok: boolean; text: () => Promise<string> }) => void;
    const fetchPromise = new Promise<{ ok: boolean; text: () => Promise<string> }>((resolve) => {
      resolveFetch = resolve;
    });

    const hider = new ManabaNoticeHider(config, {
      documentRef: mockDoc,
      locationRef: { href: "https://cit.manaba.jp/ct/course_1674060" },
      fetchImpl: () => fetchPromise,
      storageGet: (key) =>
        Promise.resolve({
          [key]: [
            {
              assignmentId: "1872371",
              courseId: "1674060",
              typeSegment: "course_1674060_survey",
            },
          ],
        }),
      storageSet: () => Promise.resolve(),
    });

    const initPromise = hider.init({ noticeHideEnabled: true });
    await new Promise((r) => setTimeout(r, 10));

    // body: null でも documentElement を監視開始している
    assert.equal(observedTarget as unknown, docEl);
    assert.equal(docEl.dataset.manabaExtNoticeReady, undefined);

    // loading 中に追加されたバッジをデバウンスなしで即時非表示化する
    badgePresent = true;
    observerState.callback?.([{ addedNodes: [{ nodeType: 1, dataset: {} }] }]);
    assert.equal(surveyBadge.dataset.manabaExtIgnoredAssignment, "true");
    assert.equal(surveyBadge.textContent, "0");
    assert.equal(docEl.dataset.manabaExtNoticeReady, undefined);

    // キャッシュありなら DOMContentLoaded 時点で listedit 完了前でも ready になる
    mockDoc.readyState = "interactive";
    listeners.get("DOMContentLoaded")?.();
    assert.equal(docEl.dataset.manabaExtNoticeReady, "true");

    resolveFetch({ ok: true, text: () => Promise.resolve(LISTEDIT_HTML) });
    await initPromise;
    hider.destroy();
    assert.equal(disconnected, true);
  } finally {
    globalThis.MutationObserver = origObserver;
  }
});

test("ManabaNoticeHider: コールドキャッシュ時は listedit 完了まで ready を待ち、無効時は loading 中に即時解除する", async () => {
  const config = await loadConfig();

  // 1. コールドキャッシュ
  const coldListeners = new Map<string, () => void>();
  const coldDocEl = { dataset: {} as Record<string, string | undefined> };
  const coldDoc = {
    readyState: "loading",
    body: null,
    documentElement: coldDocEl,
    addEventListener(type: string, fn: () => void) {
      coldListeners.set(type, fn);
    },
    removeEventListener(type: string, fn: () => void) {
      if (coldListeners.get(type) === fn) coldListeners.delete(type);
    },
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  let resolveColdFetch!: (res: { ok: boolean; text: () => Promise<string> }) => void;
  const coldHider = new ManabaNoticeHider(config, {
    documentRef: coldDoc,
    locationRef: { href: "https://cit.manaba.jp/ct/home" },
    fetchImpl: () =>
      new Promise<{ ok: boolean; text: () => Promise<string> }>((resolve) => {
        resolveColdFetch = resolve;
      }),
    storageGet: () => Promise.resolve({}),
    storageSet: () => Promise.resolve(),
  });
  const coldInit = coldHider.init({ noticeHideEnabled: true });
  await new Promise((r) => setTimeout(r, 10));

  coldDoc.readyState = "interactive";
  coldListeners.get("DOMContentLoaded")?.();
  assert.equal(coldDocEl.dataset.manabaExtNoticeReady, undefined);

  resolveColdFetch({ ok: true, text: () => Promise.resolve(LISTEDIT_HTML) });
  await coldInit;
  assert.equal(coldDocEl.dataset.manabaExtNoticeReady, "true");
  coldHider.destroy();

  // 2. noticeHideEnabled: false は loading 中でも即座に ready / disabled を設定する
  const disabledDocEl = { dataset: {} as Record<string, string | undefined> };
  const disabledDoc = {
    readyState: "loading",
    body: null,
    documentElement: disabledDocEl,
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  const disabledHider = new ManabaNoticeHider(config, {
    documentRef: disabledDoc,
    locationRef: { href: "https://cit.manaba.jp/ct/home" },
    storageGet: () => Promise.resolve({}),
    storageSet: () => Promise.resolve(),
  });
  await disabledHider.init({ noticeHideEnabled: false });
  assert.equal(disabledDocEl.dataset.manabaExtNoticeReady, "true");
  assert.equal(disabledDocEl.dataset.manabaExtNoticeDisabled, "true");
  disabledHider.destroy();
});
