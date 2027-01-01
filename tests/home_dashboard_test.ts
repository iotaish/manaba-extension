import { test } from "bun:test";
import assert from "node:assert/strict";
import { ManabaHomeDashboard } from "../src/content/home_dashboard.ts";
import type { ExtensionConfig } from "../src/types/config.ts";
import type { BackgroundRequestMessage, BackgroundResponse } from "../src/types/messages.ts";

// ---- 最小 DOM モック --------------------------------------------------------
// Bun には DOM / DOMParser が無いため、home_dashboard.ts が使用する API だけを再現する。
// テンプレートのツリーは src/content/ui.html と同一構造で組み立てる。

function dataAttributeName(prop: string): string {
  return `data-${String(prop).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
}

interface MockEvent {
  type: string;
  target: MockElement | null;
  key?: string;
  defaultPrevented: boolean;
  __propagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function makeEvent(
  type: string,
  props: {
    key?: string;
    target?: MockElement | null;
    preventDefault?: () => void;
    stopPropagation?: () => void;
  } = {},
): MockEvent {
  return {
    type,
    target: null,
    defaultPrevented: false,
    __propagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.__propagationStopped = true;
    },
    ...props,
  };
}

type MockListener = (event: MockEvent) => void;

class MockElement {
  tagName: string;
  attributes: Map<string, string>;
  children: MockElement[];
  parentElement: MockElement | null;
  listeners: Map<string, MockListener[]>;
  _text: string;
  value: string;
  title: string;
  readyState: string;
  focused: boolean;
  clicked: boolean;
  content: { firstElementChild: MockElement } | null;
  dataset: Record<string, string | undefined>;
  createElement?: (tag: string) => MockElement;

  constructor(tagName: string) {
    this.tagName = String(tagName).toUpperCase();
    this.attributes = new Map();
    this.children = [];
    this.parentElement = null;
    this.listeners = new Map();
    this._text = "";
    this.value = "";
    this.title = "";
    this.readyState = "complete";
    this.focused = false;
    this.clicked = false;
    this.content = null;
    this.dataset = new Proxy({} as Record<string, string | undefined>, {
      get: (_, prop) => {
        if (typeof prop !== "string") return undefined;
        const value = this.getAttribute(dataAttributeName(prop));
        return value === null ? undefined : value;
      },
      set: (_, prop, value) => {
        if (typeof prop !== "string") return false;
        this.setAttribute(dataAttributeName(prop), String(value));
        return true;
      },
      deleteProperty: (_, prop) => {
        if (typeof prop !== "string") return false;
        this.removeAttribute(dataAttributeName(prop));
        return true;
      },
      has: (_, prop) => typeof prop === "string" && this.hasAttribute(dataAttributeName(prop)),
    });
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) ?? null) : null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  get firstChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  get nextSibling(): MockElement | null {
    if (!this.parentElement) return null;
    const index = this.parentElement.children.indexOf(this);
    return this.parentElement.children[index + 1] ?? null;
  }

  get textContent(): string {
    return this._text + this.children.map((child) => child.textContent).join("");
  }

  set textContent(value: string | null) {
    this._text = String(value ?? "");
    for (const child of this.children) child.parentElement = null;
    this.children = [];
  }

  appendChild(child: MockElement): MockElement {
    if (child.parentElement) child.parentElement.removeChild(child);
    this.children.push(child);
    child.parentElement = this;
    return child;
  }

  insertBefore(node: MockElement, ref: MockElement | null): MockElement {
    if (ref == null) return this.appendChild(node);
    const index = this.children.indexOf(ref);
    if (index < 0) throw new Error("insertBefore: reference node not found");
    if (node.parentElement) node.parentElement.removeChild(node);
    this.children.splice(index, 0, node);
    node.parentElement = this;
    return node;
  }

  removeChild(child: MockElement): MockElement {
    const index = this.children.indexOf(child);
    if (index >= 0) {
      this.children.splice(index, 1);
      child.parentElement = null;
    }
    return child;
  }

  remove(): void {
    this.parentElement?.removeChild(this);
  }

  addEventListener(type: string, handler: MockListener): void {
    const list = this.listeners.get(type) || [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, handler: MockListener): void {
    const list = this.listeners.get(type) || [];
    const index = list.indexOf(handler);
    if (index >= 0) list.splice(index, 1);
  }

  listenerCount(type: string): number {
    return (this.listeners.get(type) || []).length;
  }

  dispatchEvent(event: MockEvent): boolean {
    return dispatchFrom(this, event);
  }

  click(): void {
    this.clicked = true;
    this.dispatchEvent(makeEvent("click"));
  }

  focus(): void {
    this.focused = true;
  }

  cloneNode(deep = false): MockElement {
    const clone = new MockElement(this.tagName);
    for (const [name, value] of this.attributes) clone.setAttribute(name, value);
    clone._text = this._text;
    clone.value = this.value;
    if (deep) {
      for (const child of this.children) clone.appendChild(child.cloneNode(true));
    }
    return clone;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): MockElement[] {
    const groups = parseSelector(selector);
    const results: MockElement[] = [];
    const walk = (node: MockElement) => {
      for (const child of node.children) {
        if (groups.some((chain) => matchesChain(child, chain))) results.push(child);
        walk(child);
      }
    };
    walk(this);
    return results;
  }

  closest(selector: string): MockElement | null {
    return closestFrom(this, selector);
  }
}

function dispatchFrom(startNode: MockElement, event: MockEvent): boolean {
  if (!event.target) event.target = startNode;
  let node: MockElement | null = startNode;
  while (node) {
    for (const handler of [...(node.listeners.get(event.type) || [])]) {
      handler.call(node, event);
    }
    if (event.__propagationStopped) break;
    node = node.parentElement;
  }
  return !event.defaultPrevented;
}

function closestFrom(startNode: MockElement, selector: string): MockElement | null {
  const groups = parseSelector(selector);
  let node: MockElement | null = startNode;
  while (node) {
    if (groups.some((chain) => matchesChain(node as MockElement, chain))) return node;
    node = node.parentElement;
  }
  return null;
}

interface ParsedCompound {
  tag: string;
  classes: string[];
  attrs: Array<{ name: string; op: string; value: string }>;
}

function parseSelector(selector: string): ParsedCompound[][] {
  return String(selector)
    .split(",")
    .map((group) => group.trim().split(/\s+/).filter(Boolean).map(parseCompound));
}

function parseCompound(text: string): ParsedCompound {
  const compound: ParsedCompound = { tag: "", classes: [], attrs: [] };
  let rest = text;
  const tagMatch = rest.match(/^[a-zA-Z][\w-]*/);
  if (tagMatch) {
    compound.tag = tagMatch[0].toUpperCase();
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length > 0) {
    if (rest.startsWith(".")) {
      const m = rest.match(/^\.([\w-]+)/);
      if (!m) throw new Error(`Unsupported selector: ${text}`);
      compound.classes.push(m[1]);
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("[")) {
      const m = rest.match(/^\[([\w-]+)(?:([*|^$]?=)(?:"([^"]*)"|'([^']*)'|([^\]"']+)))?\]/);
      if (!m) throw new Error(`Unsupported selector: ${text}`);
      compound.attrs.push({ name: m[1], op: m[2] || "", value: m[3] ?? m[4] ?? m[5] ?? "" });
      rest = rest.slice(m[0].length);
    } else {
      throw new Error(`Unsupported selector part: ${rest} in ${text}`);
    }
  }
  return compound;
}

function matchesCompound(element: MockElement, compound: ParsedCompound): boolean {
  if (compound.tag && element.tagName !== compound.tag) return false;
  if (compound.classes.length > 0) {
    const classes = (element.getAttribute("class") || "").split(/\s+/).filter(Boolean);
    for (const cls of compound.classes) {
      if (!classes.includes(cls)) return false;
    }
  }
  for (const attr of compound.attrs) {
    if (!element.hasAttribute(attr.name)) return false;
    if (attr.op === "") continue;
    const value = element.getAttribute(attr.name) || "";
    if (attr.op === "=" && value !== attr.value) return false;
    if (attr.op === "*=" && !value.includes(attr.value)) return false;
    if (attr.op === "^=" && !value.startsWith(attr.value)) return false;
    if (attr.op === "$=" && !value.endsWith(attr.value)) return false;
  }
  return true;
}

function matchesChain(element: MockElement, chain: ParsedCompound[]): boolean {
  if (chain.length === 0) return false;
  if (!matchesCompound(element, chain[chain.length - 1])) return false;
  let ancestor = element.parentElement;
  for (let i = chain.length - 2; i >= 0; i--) {
    while (ancestor && !matchesCompound(ancestor, chain[i])) {
      ancestor = ancestor.parentElement;
    }
    if (!ancestor) return false;
    ancestor = ancestor.parentElement;
  }
  return true;
}

type ChildInput = MockElement | null | undefined | ChildInput[];

function appendChildren(node: MockElement, items: readonly ChildInput[]): void {
  for (const child of items) {
    if (Array.isArray(child)) {
      appendChildren(node, child);
    } else if (child) {
      node.appendChild(child);
    }
  }
}

function h(
  tag: string,
  attrs: Record<string, string> = {},
  ...children: ChildInput[]
): MockElement {
  const node = new MockElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "text") node._text = String(value);
    else if (key === "value") node.value = String(value);
    else node.setAttribute(key, String(value));
  }
  appendChildren(node, children);
  return node;
}

function makeTemplate(className: string, child: MockElement): MockElement {
  const template = new MockElement("template");
  template.setAttribute("class", className);
  template.content = { firstElementChild: child };
  return template;
}

// ---- テンプレート（home_dashboard.html と同一構造） --------------------------

function buildTemplates(): MockElement[] {
  return [
    makeTemplate(
      "manaba-ext-deadline-widget-tpl",
      h(
        "section",
        { class: "manaba-ext-deadline-widget", "data-manaba-ext-widget": "deadlines" },
        h(
          "header",
          { class: "manaba-ext-widget-header" },
          h("h4", { class: "manaba-ext-widget-title", "data-manaba-ext-field": "widget-title" }),
          h("button", {
            type: "button",
            class: "manaba-ext-ics-button",
            "data-manaba-ext-action": "save-ics",
          }),
        ),
        h("ul", { class: "manaba-ext-deadline-list", "data-manaba-ext-field": "list" }),
      ),
    ),
    makeTemplate(
      "manaba-ext-deadline-item-tpl",
      h(
        "li",
        { class: "manaba-ext-deadline-item" },
        h("a", { class: "manaba-ext-deadline-title", "data-manaba-ext-field": "title" }),
        h("span", { class: "manaba-ext-deadline-course", "data-manaba-ext-field": "course" }),
        h("time", { class: "manaba-ext-deadline-at", "data-manaba-ext-field": "deadline" }),
        h("time", {
          class: "manaba-ext-deadline-badge",
          "data-manaba-ext-field": "remaining",
          "data-urgency": "normal",
        }),
      ),
    ),
    makeTemplate(
      "manaba-ext-deadline-badge-tpl",
      h("time", { class: "manaba-ext-deadline-badge", "data-urgency": "normal" }),
    ),
    makeTemplate(
      "manaba-ext-ics-button-tpl",
      h("button", {
        type: "button",
        class: "manaba-ext-ics-button",
        "data-manaba-ext-action": "save-ics",
      }),
    ),
    makeTemplate(
      "manaba-ext-course-search-tpl",
      h(
        "label",
        { class: "manaba-ext-course-search" },
        h("span", {
          class: "manaba-ext-course-search-label",
          "data-manaba-ext-field": "label",
        }),
        h("input", {
          type: "search",
          class: "manaba-ext-course-search-input",
          "data-manaba-ext-action": "course-search",
          "data-manaba-ext-field": "input",
        }),
      ),
    ),
    makeTemplate(
      "manaba-ext-other-courses-controls-tpl",
      h(
        "span",
        { class: "manaba-ext-other-courses-controls" },
        h("button", {
          type: "button",
          class: "manaba-ext-collapse-button",
          "data-manaba-ext-action": "toggle-collapse",
          "aria-expanded": "true",
          "data-state": "expanded",
        }),
        h("button", {
          type: "button",
          class: "manaba-ext-toggle-all-button",
          "data-manaba-ext-action": "toggle-all-hidden",
          "data-state": "none-hidden",
        }),
        h("span", {
          class: "manaba-ext-hidden-count",
          "data-manaba-ext-field": "hidden-count",
          "data-state": "empty",
        }),
      ),
    ),
    makeTemplate(
      "manaba-ext-course-hide-btn-tpl",
      h("button", {
        type: "button",
        class: "manaba-ext-course-hide-btn",
        "data-manaba-ext-action": "toggle-course-hidden",
        "data-state": "visible",
      }),
    ),
    makeTemplate(
      "manaba-ext-direct-link-tpl",
      h("a", { class: "manaba-ext-direct-link", "data-manaba-ext-direct-link": "true" }),
    ),
    makeTemplate(
      "manaba-ext-unread-summary-tpl",
      h(
        "section",
        { class: "manaba-ext-unread-summary", "data-manaba-ext-widget": "unread-summary" },
        h(
          "header",
          { class: "manaba-ext-widget-header" },
          h("h4", { class: "manaba-ext-widget-title", "data-manaba-ext-field": "widget-title" }),
          h("span", {
            class: "manaba-ext-unread-count",
            "data-manaba-ext-field": "count",
            "data-state": "empty",
          }),
        ),
        h("ul", { class: "manaba-ext-unread-list", "data-manaba-ext-field": "list" }),
      ),
    ),
    makeTemplate(
      "manaba-ext-unread-summary-item-tpl",
      h(
        "li",
        { class: "manaba-ext-unread-item" },
        h("span", { class: "manaba-ext-unread-course", "data-manaba-ext-field": "course" }),
        h("a", { class: "manaba-ext-unread-title", "data-manaba-ext-field": "title" }),
        h("time", { class: "manaba-ext-unread-date", "data-manaba-ext-field": "date" }),
      ),
    ),
  ];
}

// ---- フィクスチャ ------------------------------------------------------------

const HOME_HREF = "https://cit.manaba.jp/ct/home";
const LIBRARY_QUERY_HREF = "https://cit.manaba.jp/ct/home_library_query";
const NOW_MONDAY = new Date(2026, 0, 5, 12, 0, 0).getTime(); // 2026-01-05 (月) 12:00 ローカル
const NOW_SUNDAY = new Date(2026, 0, 4, 12, 0, 0).getTime(); // 2026-01-04 (日) 12:00 ローカル

const CONFIG: Partial<ExtensionConfig> = {
  storageKeys: {
    settings: "manabaExtSettings",
    pendingRename: "manabaExtPendingRename",
    homeUiState: "manabaExtHomeUiState",
    hiddenNotices: "manabaExtHiddenNotices",
  },
  ui: {},
};

const LIBRARY_QUERY_HTML = `
<table class="stdlist">
  <tr class="row0">
    <td><a href="course_1671612_report">レポート</a></td>
    <td><div class="myassignments-title"><a href="course_1671612_report_1001">課題A</a></div></td>
    <td><div class="mycourse-title"><a href="course_1671612">コースA</a></div></td>
    <td>2026-01-03 10:00</td>
    <td>2026-01-08 23:59</td>
    <td>期間</td>
  </tr>
  <tr class="row1">
    <td><a href="course_1857339_report">レポート</a></td>
    <td><div class="myassignments-title"><a href="course_1857339_report_1002">課題B</a></div></td>
    <td><div class="mycourse-title"><a href="course_1857339">コースB</a></div></td>
    <td>2026-01-02 10:00</td>
    <td>2026-01-06 12:00</td>
    <td>期間</td>
  </tr>
  <tr class="row0">
    <td><a href="course_1671612_report">レポート</a></td>
    <td><div class="myassignments-title"><a href="course_1671612_report_1003">課題C</a></div></td>
    <td><div class="mycourse-title"><a href="course_1671612">コースA</a></div></td>
    <td>2026-01-04 10:00</td>
    <td>2026-01-10 23:59</td>
    <td>期間</td>
  </tr>
</table>`;

const NEWS_HTML_1671612 = `
<table class="stdlist">
  <tr class="unread">
    <td class="news-date">2026-01-04</td>
    <td><a href="course_1671612_news_55">休講のお知らせ</a></td>
  </tr>
  <tr class="read">
    <td class="news-date">2026-01-03</td>
    <td><a href="course_1671612_news_54">既読の記事</a></td>
  </tr>
</table>`;

const NEWS_HTML_1857339 = `
<table class="stdlist">
  <tr class="unread">
    <td class="news-date">2026-01-02</td>
    <td><a href="course_1857339_news_77">課題追加のお知らせ</a></td>
  </tr>
</table>`;

const IMG_BASE = "https://cit.manaba.jp/img/";

function buildHomeDoc() {
  const doc = new MockElement("#document");
  doc.readyState = "complete";

  const showmore = h(
    "div",
    { class: "showmore" },
    h("a", { href: "home_library_query", text: "未提出課題一覧" }),
  );
  const infoBody = h(
    "div",
    { class: "my-infolist-body" },
    h("h3", { text: "未提出課題" }),
    showmore,
  );
  const infoList = h(
    "div",
    { class: "my-infolist my-infolist-event my-infolist-submitlog" },
    infoBody,
  );

  const dayNames = ["月", "火", "水", "木", "金", "土"];
  const headerRow = h(
    "tr",
    { class: "title" },
    h("th", { class: "top courselistweekly-period" }),
    ...dayNames.map((day) => h("th", { class: "top day", text: day })),
  );

  const newsImg = h("img", { src: `${IMG_BASE}icon_coursenews_on.png` });
  const deadlineImg = h("img", { src: `${IMG_BASE}icon-coursedeadline-on.png` });
  const gradImg = h("img", { src: `${IMG_BASE}icon-coursegrad-off.png` });
  const threadImg = h("img", { src: `${IMG_BASE}icon_coursethread_on.png` });
  const collistImg = h("img", { src: `${IMG_BASE}icon_collist_individual-off.png` });
  const statusDiv = h(
    "div",
    { class: "coursestatus" },
    newsImg,
    deadlineImg,
    gradImg,
    threadImg,
    collistImg,
  );
  const cellDiv = h(
    "div",
    {
      class: "courselistweekly-nonborder courselistweekly-c",
      onclick: "return manaba.clickChildAnchor(this)",
    },
    h("a", { href: "course_1671612", text: "コースA" }),
    statusDiv,
  );
  const mondayCell = h("td", {}, cellDiv);
  const tuesdayCellDiv = h(
    "div",
    {
      class: "courselistweekly-nonborder courselistweekly-c",
      onclick: "return manaba.clickChildAnchor(this)",
    },
    h("a", { href: "course_777", text: "コースD" }),
  );
  const tuesdayCell = h("td", {}, tuesdayCellDiv);
  const row1 = h(
    "tr",
    {},
    h("td", { text: "1" }),
    mondayCell,
    tuesdayCell,
    h("td", {}),
    h("td", {}),
    h("td", {}),
    h("td", {}),
  );
  // 空き時限行（一切非表示・削除されてはならない）
  const emptyRow = h(
    "tr",
    {},
    h("td", { text: "2" }),
    h("td", {}),
    h("td", {}),
    h("td", {}),
    h("td", {}),
    h("td", {}),
    h("td", {}),
  );
  const weeklyTable = h("table", { class: "stdlist" }, headerRow, row1, emptyRow);

  const otherHead = h("h3", { class: "course-type", text: "その他の曜日" });
  const otherNewsImg = h("img", { src: `${IMG_BASE}icon_coursenews_on.png` });
  const otherThreadImg = h("img", { src: `${IMG_BASE}icon_coursethread_on.png` });
  const otherDeadlineImg = h("img", { src: `${IMG_BASE}icon-coursedeadline-on.png` });
  const otherRow1 = h(
    "tr",
    { class: "row1 courselist-c", onclick: "return manaba.clickChildAnchor(this)" },
    h(
      "td",
      {},
      h("a", { href: "course_1857339", text: "コースB" }),
      h(
        "div",
        { class: "course-card-status course-card-statusV2" },
        otherThreadImg,
        otherNewsImg,
        otherDeadlineImg,
      ),
    ),
  );
  const otherGradImg = h("img", { src: `${IMG_BASE}icon-coursegrad-on.png` });
  const otherRow2 = h(
    "tr",
    { class: "row0 courselist-c", onclick: "return manaba.clickChildAnchor(this)" },
    h(
      "td",
      {},
      h("a", { href: "course_999", text: "コースC" }),
      h("div", { class: "course-card-status" }, otherGradImg),
    ),
  );
  const otherTable = h("table", { class: "stdlist courselist" }, otherRow1, otherRow2);

  const main = h(
    "div",
    { class: "main" },
    infoList,
    weeklyTable,
    otherHead,
    otherTable,
    ...buildTemplates(),
  );
  doc.appendChild(main);

  return {
    doc,
    main,
    refs: {
      main,
      infoBody,
      showmore,
      weeklyTable,
      headerRow,
      row1,
      emptyRow,
      mondayCell,
      tuesdayCell,
      cellDiv,
      tuesdayCellDiv,
      statusDiv,
      newsImg,
      deadlineImg,
      gradImg,
      threadImg,
      collistImg,
      otherHead,
      otherTable,
      otherRow1,
      otherRow2,
      otherNewsImg,
      otherThreadImg,
      otherDeadlineImg,
      otherGradImg,
      newsImgs: [newsImg, otherNewsImg],
    },
  };
}

function buildLibraryQueryDoc() {
  const doc = new MockElement("#document");
  doc.readyState = "complete";
  const makeRow = (
    cls: string,
    titleHref: string,
    title: string,
    courseHref: string,
    courseName: string,
    start: string,
    end: string,
  ) =>
    h(
      "tr",
      { class: cls },
      h("td", {}, h("a", { href: "course_1671612_report", text: "レポート" })),
      h(
        "td",
        {},
        h("div", { class: "myassignments-title" }, h("a", { href: titleHref, text: title })),
      ),
      h(
        "td",
        {},
        h("div", { class: "mycourse-title" }, h("a", { href: courseHref, text: courseName })),
      ),
      h("td", { text: start }),
      h("td", { text: end }),
      h("td", { text: "期間" }),
    );
  const table = h(
    "table",
    { class: "stdlist" },
    makeRow(
      "row0",
      "course_1671612_report_1001",
      "課題A",
      "course_1671612",
      "コースA",
      "2026-01-03 10:00",
      "2026-01-08 23:59",
    ),
    makeRow(
      "row1",
      "course_1857339_report_1002",
      "課題B",
      "course_1857339",
      "コースB",
      "2026-01-02 10:00",
      "2026-01-06 12:00",
    ),
  );
  const main = h("div", { class: "main" }, table, ...buildTemplates());
  doc.appendChild(main);
  return { doc, main, table };
}

// ---- テストユーティリティ -----------------------------------------------------

interface StoredUiState {
  collapsed: Record<string, boolean>;
  hiddenCourses: string[];
}

function makeStorage(initial: Record<string, unknown> = {}) {
  const store = JSON.parse(JSON.stringify(initial)) as Record<string, unknown>;
  return {
    store,
    storageGet: (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const key of list) {
        if (key in store) out[key] = store[key];
      }
      return Promise.resolve(out);
    },
    storageSet: (items: Record<string, unknown>) => {
      Object.assign(store, JSON.parse(JSON.stringify(items)));
      return Promise.resolve();
    },
  };
}

interface MockFetchResponse {
  ok: boolean;
  status?: number;
  text: () => Promise<string>;
}

interface FetchCall {
  url: string;
  options: RequestInit | undefined;
}

function okHtml(html: string): MockFetchResponse {
  return { ok: true, text: () => Promise.resolve(html) };
}

function makeFetchMock(handler: (url: string, options?: RequestInit) => MockFetchResponse) {
  const calls: FetchCall[] = [];
  const fetchImpl = (url: string, options?: RequestInit) => {
    calls.push({ url: String(url), options });
    return Promise.resolve(handler(String(url), options));
  };
  return { calls, fetchImpl };
}

function defaultFetchHandler(url: string): MockFetchResponse {
  if (url.endsWith("/ct/home_library_query")) return okHtml(LIBRARY_QUERY_HTML);
  if (url.endsWith("/ct/course_1671612_news")) return okHtml(NEWS_HTML_1671612);
  if (url.endsWith("/ct/course_1857339_news")) return okHtml(NEWS_HTML_1857339);
  return { ok: false, status: 404, text: () => Promise.resolve("") };
}

function makeDashboard({
  doc,
  href,
  fetchImpl,
  storage,
  nowMs,
  sendMessage,
  uiManager,
}: {
  doc: MockElement;
  href: string;
  fetchImpl: (url: string, options?: RequestInit) => Promise<MockFetchResponse>;
  storage: ReturnType<typeof makeStorage>;
  nowMs: number;
  sendMessage?: (msg: BackgroundRequestMessage) => Promise<BackgroundResponse>;
  uiManager?: { templatesRoot: MockElement } | null;
}) {
  return new ManabaHomeDashboard(CONFIG, {
    documentRef: doc,
    locationRef: { href },
    fetchImpl,
    storageGet: storage.storageGet,
    storageSet: storage.storageSet,
    uiManager: uiManager ?? null,
    nowProvider: () => nowMs,
    sendMessage: sendMessage ?? (() => Promise.resolve({ ok: false })),
  });
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function assertNoIndividualContentFetch(calls: FetchCall[]): void {
  for (const call of calls) {
    assert.ok(!/_news_\d+/.test(call.url), `個別ニュース URL が fetch されました: ${call.url}`);
    assert.ok(!/_topics_\d+/.test(call.url), `個別スレッド URL が fetch されました: ${call.url}`);
  }
}

function directLinkAnchors(doc: MockElement): MockElement[] {
  return doc.querySelectorAll('[data-manaba-ext-direct-link="true"]');
}

// ---- 静的パーサのテスト -------------------------------------------------------

test("detectStatusIconType: 5 種のステータスアイコンをファイル名から判定する", () => {
  assert.equal(
    ManabaHomeDashboard.detectStatusIconType(`${IMG_BASE}icon_coursenews_on.png`),
    "coursenews",
  );
  assert.equal(
    ManabaHomeDashboard.detectStatusIconType(`${IMG_BASE}icon_coursenews_off.png`),
    "coursenews",
  );
  assert.equal(
    ManabaHomeDashboard.detectStatusIconType(`${IMG_BASE}icon-coursedeadline-on.png`),
    "coursedeadline",
  );
  assert.equal(
    ManabaHomeDashboard.detectStatusIconType(`${IMG_BASE}icon-coursegrad-off.png`),
    "coursegrad",
  );
  assert.equal(
    ManabaHomeDashboard.detectStatusIconType(`${IMG_BASE}icon_coursethread_on.png`),
    "coursethread",
  );
  assert.equal(
    ManabaHomeDashboard.detectStatusIconType(`${IMG_BASE}icon_collist_individual-on.png`),
    "collist_individual",
  );
  assert.equal(ManabaHomeDashboard.detectStatusIconType(`${IMG_BASE}other.png`), "");
});

test("parseAssignmentsFromHtml: 未提出課題一覧 HTML から締切（末尾の日時）付きで抽出する", () => {
  const assignments = ManabaHomeDashboard.parseAssignmentsFromHtml(LIBRARY_QUERY_HTML, HOME_HREF);
  assert.equal(assignments.length, 3);
  const a = assignments.find((entry) => entry.assignmentId === "1001");
  assert.ok(a);
  assert.equal(a.courseId, "1671612");
  assert.equal(a.courseName, "コースA");
  assert.equal(a.title, "課題A");
  // 受付開始日時ではなく受付終了日時（行末尾の日時）が締切になる
  assert.equal(a.deadline, "2026-01-08 23:59");
  assert.ok(Number.isFinite(a.deadlineMs));
  assert.equal(a.url, "https://cit.manaba.jp/ct/course_1671612_report_1001");
  const b = assignments.find((entry) => entry.assignmentId === "1002");
  assert.ok(b);
  assert.equal(b.courseId, "1857339");
  assert.equal(b.deadline, "2026-01-06 12:00");
});

test("parseUnreadNewsFromHtml: 未読行のみを抽出し、個別記事 URL はリンク情報としてのみ扱う", () => {
  const entries = ManabaHomeDashboard.parseUnreadNewsFromHtml(
    NEWS_HTML_1671612,
    HOME_HREF,
    "1671612",
  );
  assert.equal(entries.length, 1);
  assert.equal(entries[0].title, "休講のお知らせ");
  assert.equal(entries[0].url, "https://cit.manaba.jp/ct/course_1671612_news_55");
  assert.equal(entries[0].date, "2026-01-04");
  assert.equal(entries[0].newsId, "55");
  // コース ID フィルタ
  assert.equal(
    ManabaHomeDashboard.parseUnreadNewsFromHtml(NEWS_HTML_1671612, HOME_HREF, "9999").length,
    0,
  );
  // 未読が無い HTML では空
  assert.equal(
    ManabaHomeDashboard.parseUnreadNewsFromHtml("<table><tr><td>なし</td></tr></table>", HOME_HREF)
      .length,
    0,
  );
});

// ---- F1: 締切ウィジェット ------------------------------------------------------

test("F1 /ct/home: 未提出課題ウィジェットを h3 と .showmore の間に締切順で表示する", async () => {
  const { doc, refs } = buildHomeDoc();
  const storage = makeStorage();
  const { calls, fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  // このテストでは未読まとめを無効にしてウィジェットの挿入位置だけを検証する
  await dashboard.init({ homeUnreadSummaryEnabled: false });

  // /ct/home_library_query を read-only で 1 回だけ fetch する
  const libraryCalls = calls.filter((call) => call.url.endsWith("/ct/home_library_query"));
  assert.equal(libraryCalls.length, 1);
  assert.equal(libraryCalls[0].options?.credentials, "include");

  const widget = doc.querySelector('[data-manaba-ext-widget="deadlines"]');
  assert.ok(widget, "締切ウィジェットが表示されること");
  // <h3>未提出課題</h3> と .showmore の間に挿入される
  const bodyChildren = refs.infoBody.children;
  assert.equal(bodyChildren[0].tagName, "H3");
  assert.equal(bodyChildren[1], widget);
  assert.equal(bodyChildren[2], refs.showmore);

  // 締切昇順（課題B → 課題A → 課題C）
  const items = widget.querySelectorAll("li");
  assert.equal(items.length, 3);
  const titles = items.map(
    (item) => item.querySelector('[data-manaba-ext-field="title"]')?.textContent,
  );
  assert.deepEqual(titles, ["課題B", "課題A", "課題C"]);
  const firstLink = items[0].querySelector('[data-manaba-ext-field="title"]');
  assert.equal(
    firstLink?.getAttribute("href"),
    "https://cit.manaba.jp/ct/course_1857339_report_1002",
  );
  assert.equal(items[0].querySelector('[data-manaba-ext-field="course"]')?.textContent, "コースB");

  // 残り時間バッジに data-urgency が付与される
  const urgencies = items.map((item) =>
    item.querySelector('[data-manaba-ext-field="remaining"]')?.getAttribute("data-urgency"),
  );
  assert.deepEqual(urgencies, ["urgent", "upcoming", "upcoming"]);
  assert.equal(
    items[0].querySelector('[data-manaba-ext-field="remaining"]')?.textContent,
    "あと24時間",
  );

  // ICS 保存ボタンがウィジェット内にある
  assert.ok(widget.querySelector('[data-manaba-ext-action="save-ics"]'));

  dashboard.destroy();
});

test("F1 /ct/home: 非表示課題（hiddenNotices）はウィジェットと直行リンクから除外される", async () => {
  const { doc, refs } = buildHomeDoc();
  const storage = makeStorage({
    manabaExtHiddenNotices: [{ assignmentId: "1002" }],
  });
  const { fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});

  const widget = doc.querySelector('[data-manaba-ext-widget="deadlines"]');
  assert.ok(widget);
  const titles = widget
    .querySelectorAll("li")
    .map((item) => item.querySelector('[data-manaba-ext-field="title"]')?.textContent);
  assert.deepEqual(titles, ["課題A", "課題C"]);

  // 課題B が除外されたため course_1857339 の未提出アイコンは一覧（report）へ誘導する
  const deadlineAnchor = refs.otherDeadlineImg.parentElement;
  assert.equal(deadlineAnchor?.tagName, "A");
  assert.equal(
    deadlineAnchor?.getAttribute("href"),
    "https://cit.manaba.jp/ct/course_1857339_report",
  );

  dashboard.destroy();
});

test("F1 /ct/home_library_query: 追加 fetch せず各行にバッジを付与しテーブル直前に ICS ボタンを置く", async () => {
  const { doc, main, table } = buildLibraryQueryDoc();
  const storage = makeStorage();
  const { calls, fetchImpl } = makeFetchMock(defaultFetchHandler);
  const sentMessages: BackgroundRequestMessage[] = [];
  const dashboard = makeDashboard({
    doc,
    href: LIBRARY_QUERY_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
    sendMessage: (msg) => {
      sentMessages.push(msg);
      return Promise.resolve({ ok: true });
    },
  });

  await dashboard.init({});

  // 一覧ページでは追加 fetch を一切行わない
  assert.equal(calls.length, 0);

  // 各行のタイトルセルに残り時間バッジが付く
  const badges = doc.querySelectorAll(".manaba-ext-deadline-badge");
  assert.equal(badges.length, 2);
  assert.equal(badges[0].getAttribute("data-urgency"), "upcoming");
  assert.equal(badges[1].getAttribute("data-urgency"), "urgent");
  const titleBoxes = doc.querySelectorAll(".myassignments-title");
  assert.equal(titleBoxes[0].children[titleBoxes[0].children.length - 1], badges[0]);

  // テーブル直前に ICS ボタンが配置される
  const firstChild = main.children[0];
  assert.equal(firstChild.tagName, "BUTTON");
  assert.equal(firstChild.getAttribute("data-manaba-ext-action"), "save-ics");
  assert.equal(main.children[1], table);

  // クリックで DOWNLOAD_BYTES を background に送信する
  firstChild.click();
  await tick();
  const downloadMsg = sentMessages.find((msg) => msg.type === "DOWNLOAD_BYTES");
  assert.ok(
    downloadMsg && downloadMsg.type === "DOWNLOAD_BYTES",
    "DOWNLOAD_BYTES メッセージが送信されること",
  );
  assert.equal(downloadMsg.filename, "manaba-deadlines.ics");
  assert.equal(typeof downloadMsg.bytesBase64, "string");
  assert.ok((downloadMsg.bytesBase64 as string).length > 0);

  dashboard.destroy();
});

test("F1 ICS 保存: DOWNLOAD_BYTES 失敗時は Blob ダウンロードにフォールバックする", async () => {
  const { doc, main } = buildLibraryQueryDoc();
  const storage = makeStorage();
  const { fetchImpl } = makeFetchMock(defaultFetchHandler);
  const created: MockElement[] = [];
  doc.createElement = (tag) => {
    const element = new MockElement(tag);
    created.push(element);
    return element;
  };
  const dashboard = makeDashboard({
    doc,
    href: LIBRARY_QUERY_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
    sendMessage: () => Promise.resolve({ ok: false }),
  });

  await dashboard.init({});

  const icsButton = main.children[0];
  icsButton.click();
  await tick();

  assert.equal(created.length, 1);
  const anchor = created[0];
  assert.equal(anchor.tagName, "A");
  assert.equal(anchor.getAttribute("download"), "manaba-deadlines.ics");
  assert.ok(anchor.getAttribute("href")?.startsWith("blob:"));
  assert.equal(anchor.clicked, true);

  dashboard.destroy();
});

// ---- F2: ステータスアイコン直行リンク ------------------------------------------

test("F2: 5 種のステータスアイコンを対応するコース内リンクでラップする", async () => {
  const { doc, refs } = buildHomeDoc();
  const storage = makeStorage();
  const { calls, fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});

  const expectations: ReadonlyArray<readonly [MockElement, string]> = [
    [refs.newsImg, "https://cit.manaba.jp/ct/course_1671612_news"],
    // 課題A・課題C の 2 件あるため一覧（report）へ。title に課題名と残り時間が入る
    [refs.deadlineImg, "https://cit.manaba.jp/ct/course_1671612_report"],
    [refs.gradImg, "https://cit.manaba.jp/ct/course_1671612_grade"],
    [refs.threadImg, "https://cit.manaba.jp/ct/course_1671612_topics"],
    [refs.collistImg, "https://cit.manaba.jp/ct/course_1671612_coursecollection_user"],
    [refs.otherThreadImg, "https://cit.manaba.jp/ct/course_1857339_topics"],
    [refs.otherNewsImg, "https://cit.manaba.jp/ct/course_1857339_news"],
    // 課題B が 1 件だけなのでその課題 URL へ直行する
    [refs.otherDeadlineImg, "https://cit.manaba.jp/ct/course_1857339_report_1002"],
    [refs.otherGradImg, "https://cit.manaba.jp/ct/course_999_grade"],
  ];
  for (const [img, expectedHref] of expectations) {
    const anchor = img.parentElement;
    assert.equal(anchor?.tagName, "A", `${expectedHref} のラップ先`);
    assert.equal(anchor?.getAttribute("data-manaba-ext-direct-link"), "true");
    assert.equal(anchor?.getAttribute("href"), expectedHref);
  }

  // 複数課題の title には課題名と残り時間が含まれる
  const multiTitle = refs.deadlineImg.parentElement?.getAttribute("title") || "";
  assert.ok(multiTitle.includes("課題A"));
  assert.ok(multiTitle.includes("課題C"));
  assert.ok(multiTitle.includes("あと"));
  // 1 件の場合はその課題名と残り時間
  const singleTitle = refs.otherDeadlineImg.parentElement?.getAttribute("title") || "";
  assert.ok(singleTitle.includes("課題B"));
  assert.ok(singleTitle.includes("あと24時間"));

  assertNoIndividualContentFetch(calls);
  dashboard.destroy();
});

test("F2: ラップしたリンクのクリックは stopPropagation で親の manaba.clickChildAnchor を誤発火させない", async () => {
  const { doc, refs } = buildHomeDoc();
  const storage = makeStorage();
  const { fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});

  const anchor = refs.newsImg.parentElement;
  assert.equal(anchor?.tagName, "A");

  // 親セル（manaba.clickChildAnchor が発火する位置）のクリックを監視する
  let parentClickCount = 0;
  refs.cellDiv.addEventListener("click", () => {
    parentClickCount += 1;
  });

  const event = makeEvent("click");
  let stopPropagationCalled = false;
  const originalStop = event.stopPropagation;
  event.stopPropagation = () => {
    stopPropagationCalled = true;
    originalStop.call(event);
  };
  anchor?.dispatchEvent(event);

  assert.equal(stopPropagationCalled, true);
  assert.equal(parentClickCount, 0, "親セルのクリックハンドラは発火しないこと");

  dashboard.destroy();
});

test("F2: destroy() / 設定 OFF で img を元の位置に復元しリンクを削除する", async () => {
  const { doc, refs } = buildHomeDoc();
  const storage = makeStorage();
  const { calls, fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});
  assert.ok(directLinkAnchors(doc).length > 0);

  // 設定 OFF でリンクだけを解除する（他の機能は維持）
  await dashboard.updateSettings({ homeStatusDirectLinkEnabled: false });
  assert.equal(directLinkAnchors(doc).length, 0);
  assert.equal(refs.newsImg.parentElement, refs.statusDiv);
  assert.equal(refs.otherNewsImg.parentElement?.tagName, "DIV");
  // 締切ウィジェットは維持される
  assert.ok(doc.querySelector('[data-manaba-ext-widget="deadlines"]'));
  // 課題一覧の再 fetch はされない（キャッシュを再利用）
  const libraryCalls = calls.filter((call) => call.url.endsWith("/ct/home_library_query"));
  assert.equal(libraryCalls.length, 1);

  // 再度 ON にするとリンクが復元される
  await dashboard.updateSettings({ homeStatusDirectLinkEnabled: true });
  assert.ok(directLinkAnchors(doc).length > 0);
  assert.equal(refs.newsImg.parentElement?.tagName, "A");

  // destroy() ですべて復元される
  dashboard.destroy();
  assert.equal(directLinkAnchors(doc).length, 0);
  assert.equal(refs.newsImg.parentElement, refs.statusDiv);
  assert.equal(refs.deadlineImg.parentElement, refs.statusDiv);
  assert.equal(doc.querySelector('[data-manaba-ext-widget="deadlines"]'), null);
});

// ---- F3: 時間割整理 ------------------------------------------------------------

test("F3 今日の列ハイライト: 月曜は月列の th/td に data-manaba-ext-today を付与する", async () => {
  const { doc, refs } = buildHomeDoc();
  const storage = makeStorage();
  const { fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});

  const dayHeaders = refs.weeklyTable.querySelectorAll("th.top.day");
  assert.equal(dayHeaders[0].getAttribute("data-manaba-ext-today"), "true");
  assert.equal(dayHeaders[1].getAttribute("data-manaba-ext-today"), null);
  const row1Cells = refs.row1.querySelectorAll("th, td");
  assert.equal(row1Cells[1], refs.mondayCell);
  assert.equal(refs.mondayCell.getAttribute("data-manaba-ext-today"), "true");
  assert.equal(refs.tuesdayCell.getAttribute("data-manaba-ext-today"), null);

  dashboard.destroy();
  // destroy 後は属性が解除される
  assert.equal(doc.querySelectorAll("[data-manaba-ext-today]").length, 0);
});

test("F3 今日の列ハイライト: 日曜はどこにも付与しない", async () => {
  const { doc } = buildHomeDoc();
  const storage = makeStorage();
  const { fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_SUNDAY,
  });

  await dashboard.init({});
  assert.equal(doc.querySelectorAll("[data-manaba-ext-today]").length, 0);
  dashboard.destroy();
});

test("F3 その他の曜日: 折りたたまれ状態を data 属性と storage で永続化する", async () => {
  const { doc, refs } = buildHomeDoc();
  const storage = makeStorage();
  const { fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});

  assert.equal(refs.otherTable.getAttribute("data-manaba-ext-collapsed"), "false");
  const collapseButton = refs.otherHead.querySelector('[data-manaba-ext-action="toggle-collapse"]');
  assert.ok(collapseButton, "折りたたみトグルボタンが h3 に追加されること");
  assert.equal(collapseButton.getAttribute("aria-expanded"), "true");

  collapseButton.click();
  await tick();
  assert.equal(refs.otherTable.getAttribute("data-manaba-ext-collapsed"), "true");
  assert.equal(collapseButton.getAttribute("aria-expanded"), "false");
  assert.equal(
    (storage.store.manabaExtHomeUiState as StoredUiState).collapsed["other-0"],
    true,
    "折りたたみ状態が storage に保存されること",
  );

  // 新しいインスタンスでも保存状態が復元される
  const second = buildHomeDoc();
  const dashboard2 = makeDashboard({
    doc: second.doc,
    href: HOME_HREF,
    fetchImpl: makeFetchMock(defaultFetchHandler).fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });
  await dashboard2.init({});
  assert.equal(
    second.refs.otherTable.getAttribute("data-manaba-ext-collapsed"),
    "true",
    "保存された折りたたみ状態が復元されること",
  );
  dashboard2.destroy();

  // もう一度クリックで展開に戻る
  collapseButton.click();
  await tick();
  assert.equal(refs.otherTable.getAttribute("data-manaba-ext-collapsed"), "false");
  assert.equal((storage.store.manabaExtHomeUiState as StoredUiState).collapsed["other-0"], false);

  dashboard.destroy();
});

test("F3 その他の曜日: 個別コースの非表示・件数バッジ・一括切替を永続化する", async () => {
  const { doc, refs } = buildHomeDoc();
  const storage = makeStorage();
  const { fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});

  const hideButton = refs.otherRow1.querySelector(
    '[data-manaba-ext-action="toggle-course-hidden"]',
  );
  assert.ok(hideButton, "各コース行に非表示ボタンが追加されること");
  const countBadge = refs.otherHead.querySelector('[data-manaba-ext-field="hidden-count"]');
  assert.ok(countBadge);
  assert.equal(countBadge.textContent, "0");

  hideButton.click();
  await tick();
  assert.equal(refs.otherRow1.getAttribute("data-manaba-ext-course-hidden"), "true");
  assert.equal(refs.otherRow2.getAttribute("data-manaba-ext-course-hidden"), null);
  assert.equal(countBadge.textContent, "1");
  assert.deepEqual((storage.store.manabaExtHomeUiState as StoredUiState).hiddenCourses, [
    "1857339",
  ]);
  assert.equal(hideButton.getAttribute("data-state"), "hidden");
  assert.equal(hideButton.textContent, "戻す");

  // クリック伝播が止められ、親 tr[onclick] への誤発火が起きないこと
  let propagated = false;
  hideButton.dispatchEvent(
    makeEvent("click", {
      preventDefault() {},
      stopPropagation() {
        propagated = true;
      },
    }),
  );
  await tick();
  assert.equal(propagated, true, "非表示ボタンクリックで stopPropagation されること");
  assert.equal(hideButton.textContent, "×");
  hideButton.click();
  await tick();

  // 新しいインスタンスで非表示状態が復元される
  const second = buildHomeDoc();
  const dashboard2 = makeDashboard({
    doc: second.doc,
    href: HOME_HREF,
    fetchImpl: makeFetchMock(defaultFetchHandler).fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });
  await dashboard2.init({});
  assert.equal(
    second.refs.otherRow1.getAttribute("data-manaba-ext-course-hidden"),
    "true",
    "非表示コースが storage から復元されること",
  );
  assert.equal(second.refs.otherRow2.getAttribute("data-manaba-ext-course-hidden"), null);
  dashboard2.destroy();

  // 一括表示切替: 非表示があれば「すべて再表示」、なければ「すべて非表示」になる
  const toggleAll = refs.otherHead.querySelector('[data-manaba-ext-action="toggle-all-hidden"]');
  assert.ok(toggleAll);
  toggleAll.click();
  await tick();
  assert.equal(refs.otherRow1.getAttribute("data-manaba-ext-course-hidden"), null);
  assert.equal(refs.otherRow2.getAttribute("data-manaba-ext-course-hidden"), null);
  assert.equal(countBadge.textContent, "0");

  toggleAll.click();
  await tick();
  assert.equal(refs.otherRow1.getAttribute("data-manaba-ext-course-hidden"), "true");
  assert.equal(refs.otherRow2.getAttribute("data-manaba-ext-course-hidden"), "true");
  assert.equal(countBadge.textContent, "2");
  assert.deepEqual(
    [...(storage.store.manabaExtHomeUiState as StoredUiState).hiddenCourses].sort(),
    ["1857339", "999"],
  );

  toggleAll.click();
  await tick();
  assert.equal(refs.otherRow1.getAttribute("data-manaba-ext-course-hidden"), null);
  assert.equal(refs.otherRow2.getAttribute("data-manaba-ext-course-hidden"), null);
  assert.equal(countBadge.textContent, "0");
  assert.deepEqual((storage.store.manabaExtHomeUiState as StoredUiState).hiddenCourses, []);

  dashboard.destroy();
});

test("F3 クイック検索: 入力で match/dim を切替え、クリアで解除し '/' キーでフォーカスする", async () => {
  const { doc, refs } = buildHomeDoc();
  const storage = makeStorage();
  const { fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});

  const searchInput = doc.querySelector('[data-manaba-ext-action="course-search"]');
  assert.ok(searchInput, "検索入力が配置されること");
  assert.equal(searchInput.getAttribute("type"), "search");
  // コース一覧（週時間割テーブル）の直前に配置される
  const searchLabel = searchInput.closest("label");
  assert.equal(refs.main.children[refs.main.children.indexOf(refs.weeklyTable) - 1], searchLabel);

  searchInput.value = "コースA";
  searchInput.dispatchEvent(makeEvent("input"));
  assert.equal(refs.cellDiv.getAttribute("data-manaba-ext-filter-match"), "match");
  assert.equal(refs.tuesdayCellDiv.getAttribute("data-manaba-ext-filter-match"), "dim");
  assert.equal(refs.otherRow1.getAttribute("data-manaba-ext-filter-match"), "dim");
  assert.equal(refs.otherRow2.getAttribute("data-manaba-ext-filter-match"), "dim");

  searchInput.value = "";
  searchInput.dispatchEvent(makeEvent("input"));
  assert.equal(refs.cellDiv.getAttribute("data-manaba-ext-filter-match"), null);
  assert.equal(refs.tuesdayCellDiv.getAttribute("data-manaba-ext-filter-match"), null);

  // '/' キーで検索入力にフォーカスする
  const slashEvent = makeEvent("keydown", { key: "/", target: h("div", {}) });
  doc.dispatchEvent(slashEvent);
  assert.equal(searchInput.focused, true);
  assert.equal(slashEvent.defaultPrevented, true);

  // 入力要素フォーカス中は無視する
  searchInput.focused = false;
  const ignoredEvent = makeEvent("keydown", { key: "/", target: h("input", {}) });
  doc.dispatchEvent(ignoredEvent);
  assert.equal(searchInput.focused, false);
  assert.equal(ignoredEvent.defaultPrevented, false);

  dashboard.destroy();
});

test("F3 回帰テスト: 空き時限行は一切非表示・削除されない", async () => {
  const { doc, refs } = buildHomeDoc();
  const storage = makeStorage();
  const { fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});

  // 週時間割テーブルの行はすべて残っている（ヘッダ + 2 行）
  const rows = refs.weeklyTable.children.filter((child) => child.tagName === "TR");
  assert.equal(rows.length, 3);
  assert.ok(rows.includes(refs.emptyRow), "空き時限行が削除されていないこと");
  // 空き時限行のセルもすべて残っている
  assert.equal(refs.emptyRow.children.length, 7);
  // 週時間割テーブル・空き時限行に折りたたみ／非表示の属性が付いていない
  assert.equal(refs.weeklyTable.getAttribute("data-manaba-ext-collapsed"), null);
  assert.equal(refs.emptyRow.getAttribute("data-manaba-ext-collapsed"), null);
  assert.equal(refs.emptyRow.getAttribute("data-manaba-ext-course-hidden"), null);
  assert.equal(
    refs.weeklyTable.querySelectorAll("[data-manaba-ext-course-hidden]").length,
    0,
    "週時間割の中に非表示コース行が無いこと",
  );
  assert.equal(
    refs.weeklyTable.querySelectorAll("[data-manaba-ext-collapsed]").length,
    0,
    "週時間割の中に折りたたみ対象が無いこと",
  );
  // 空きセルも today ハイライト以外の属性で隠されていない
  for (const cell of refs.emptyRow.children) {
    assert.equal(cell.getAttribute("data-manaba-ext-course-hidden"), null);
    assert.equal(cell.getAttribute("data-manaba-ext-collapsed"), null);
  }

  dashboard.destroy();
});

// ---- F10b: 未読ニュースまとめ ---------------------------------------------------

test("F10b: 未読ニュース一覧ページのみを fetch してまとめを表示する（個別記事は絶対に fetch しない）", async () => {
  const { doc } = buildHomeDoc();
  const storage = makeStorage();
  const { calls, fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});

  // コースニュース「一覧」ページだけが fetch される
  const newsListCalls = calls.filter((call) => /_news$/.test(call.url));
  const fetchedUrls = newsListCalls.map((call) => call.url).sort();
  assert.deepEqual(fetchedUrls, [
    "https://cit.manaba.jp/ct/course_1671612_news",
    "https://cit.manaba.jp/ct/course_1857339_news",
  ]);
  for (const call of newsListCalls) {
    assert.equal(call.options?.credentials, "include");
  }
  // 既読化事故防止: 個別ニュース URL (_news_<nid>) は一切 fetch されない
  assertNoIndividualContentFetch(calls);

  const section = doc.querySelector('[data-manaba-ext-widget="unread-summary"]');
  assert.ok(section, "未読まとめセクションが表示されること");
  assert.equal(section.querySelector('[data-manaba-ext-field="count"]')?.textContent, "2");
  const items = section.querySelectorAll("li");
  assert.equal(items.length, 2);
  const titles = items.map(
    (item) => item.querySelector('[data-manaba-ext-field="title"]')?.textContent,
  );
  assert.deepEqual(titles.sort(), ["休講のお知らせ", "課題追加のお知らせ"]);
  const firstTitleLink = items[0].querySelector('[data-manaba-ext-field="title"]');
  assert.ok(/_news_\d+$/.test(firstTitleLink?.getAttribute("href") || ""));
  assert.ok(
    (items[0].querySelector('[data-manaba-ext-field="course"]')?.textContent || "").length > 0,
  );
  assert.ok(
    (items[0].querySelector('[data-manaba-ext-field="date"]')?.textContent || "").length > 0,
  );

  // 締切ウィジェットの直後に挿入される
  const widget = doc.querySelector('[data-manaba-ext-widget="deadlines"]');
  assert.equal(widget?.nextSibling, section);

  dashboard.destroy();
});

test("F10b: 未読ニュースアイコンが無い場合は fetch も表示も行わない", async () => {
  const { doc, refs } = buildHomeDoc();
  for (const img of refs.newsImgs) img.remove();
  const storage = makeStorage();
  const { calls, fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});

  assert.equal(calls.filter((call) => /_news/.test(call.url)).length, 0);
  assert.equal(doc.querySelector('[data-manaba-ext-widget="unread-summary"]'), null);

  dashboard.destroy();
});

test("F10b: 一覧ページの取得に失敗しても例外を投げず何も表示しない", async () => {
  const { doc } = buildHomeDoc();
  const storage = makeStorage();
  const { calls, fetchImpl } = makeFetchMock((url) => {
    if (url.endsWith("/ct/home_library_query")) return okHtml(LIBRARY_QUERY_HTML);
    return { ok: false, status: 500, text: () => Promise.resolve("") };
  });
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});

  assert.ok(
    calls.some((call) => /_news$/.test(call.url)),
    "一覧ページの fetch は試行される",
  );
  assertNoIndividualContentFetch(calls);
  assert.equal(doc.querySelector('[data-manaba-ext-widget="unread-summary"]'), null);

  dashboard.destroy();
});

// ---- 共通挙動 ------------------------------------------------------------------

test("全機能 OFF の設定では何も fetch せず何も注入しない", async () => {
  const { doc } = buildHomeDoc();
  const storage = makeStorage();
  const { calls, fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({
    homeDeadlineWidgetEnabled: false,
    homeStatusDirectLinkEnabled: false,
    homeTimetableEnhancementEnabled: false,
    homeUnreadSummaryEnabled: false,
  });

  assert.equal(calls.length, 0);
  assert.equal(doc.querySelector('[data-manaba-ext-widget="deadlines"]'), null);
  assert.equal(doc.querySelector('[data-manaba-ext-widget="unread-summary"]'), null);
  assert.equal(directLinkAnchors(doc).length, 0);
  assert.equal(doc.querySelectorAll("[data-manaba-ext-today]").length, 0);
  assert.equal(doc.querySelector('[data-manaba-ext-action="course-search"]'), null);

  dashboard.destroy();
});

test("document_start (readyState=loading) では DOMContentLoaded 後に適用する", async () => {
  const { doc } = buildHomeDoc();
  doc.readyState = "loading";
  const storage = makeStorage();
  const { fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  const initPromise = dashboard.init({});
  for (let i = 0; i < 20 && doc.listenerCount("DOMContentLoaded") === 0; i++) {
    await Promise.resolve();
  }
  assert.equal(doc.listenerCount("DOMContentLoaded"), 1);
  assert.equal(doc.querySelector('[data-manaba-ext-widget="deadlines"]'), null);

  doc.dispatchEvent(makeEvent("DOMContentLoaded"));
  await initPromise;
  assert.ok(doc.querySelector('[data-manaba-ext-widget="deadlines"]'));

  dashboard.destroy();
});

test("テンプレートは uiManager.templatesRoot 経由でも取得できる", async () => {
  const { doc } = buildHomeDoc();
  // doc からテンプレートを取り除き、別 ROOT にだけ置く
  for (const template of [...doc.querySelectorAll("template")]) template.remove();
  const templatesRoot = new MockElement("#document");
  for (const template of buildTemplates()) templatesRoot.appendChild(template);

  const storage = makeStorage();
  const { fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
    uiManager: { templatesRoot },
  });

  await dashboard.init({});
  assert.ok(
    doc.querySelector('[data-manaba-ext-widget="deadlines"]'),
    "templatesRoot 経由でもウィジェットが描画されること",
  );

  dashboard.destroy();
});

test("テンプレートが無い環境では安全に何も注入せず例外を投げない", async () => {
  const { doc } = buildHomeDoc();
  for (const template of [...doc.querySelectorAll("template")]) template.remove();
  const storage = makeStorage();
  const { fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: HOME_HREF,
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});
  assert.equal(doc.querySelector('[data-manaba-ext-widget="deadlines"]'), null);
  assert.equal(directLinkAnchors(doc).length, 0);

  dashboard.destroy();
});

// ---- ホーム URL バリエーション・過去コースクラス対応 ---------------------------

test("home_ / 過去コース / 年度指定 / home_course 系 URL でもホーム機能が起動する", async () => {
  const urls = [
    "https://cit.manaba.jp/ct/home_?chglistformat=timetable",
    "https://cit.manaba.jp/ct/home__past?chglistformat=timetable",
    "https://cit.manaba.jp/ct/home__upcoming?chglistformat=list",
    "https://cit.manaba.jp/ct/home__all?chglistformat=thumbnail",
    "https://cit.manaba.jp/ct/home___y2026?chglistformat=timetable",
    "https://cit.manaba.jp/ct/home___y0?chglistformat=timetable",
    "https://cit.manaba.jp/ct/home__past_y2026?chglistformat=timetable",
    "https://cit.manaba.jp/ct/home__all_y2026?chglistformat=timetable",
    "https://cit.manaba.jp/ct/home_course",
    "https://cit.manaba.jp/ct/home_course_past?chglistformat=timetable",
    "https://cit.manaba.jp/ct/home_course_upcoming?chglistformat=timetable",
    "https://cit.manaba.jp/ct/home_course_all?chglistformat=timetable",
    "https://cit.manaba.jp/ct/home_course__y2026?chglistformat=timetable",
    "https://cit.manaba.jp/ct/home_course_all_y0?chglistformat=timetable",
  ];

  for (const href of urls) {
    const { doc } = buildHomeDoc();
    const storage = makeStorage();
    const { fetchImpl } = makeFetchMock(defaultFetchHandler);
    const dashboard = makeDashboard({
      doc,
      href,
      fetchImpl,
      storage,
      nowMs: NOW_MONDAY,
    });

    await dashboard.init({});
    assert.ok(
      doc.querySelector('[data-manaba-ext-widget="deadlines"]'),
      `${href} で締切ウィジェットが描画されること`,
    );
    assert.ok(
      doc.querySelector('[data-manaba-ext-action="course-search"]'),
      `${href} でコース検索が注入されること`,
    );
    assert.ok(directLinkAnchors(doc).length > 0, `${href} で直行リンクが生成されること`);
    assert.ok(
      doc.querySelectorAll("[data-manaba-ext-today]").length > 0,
      `${href} で今日の曜日がハイライトされること`,
    );
    dashboard.destroy();
  }
});

test("home_usermemo 等の別ページ URL ではホーム機能を起動しない", async () => {
  const nonHomeUrls = [
    "https://cit.manaba.jp/ct/home_usermemo",
    "https://cit.manaba.jp/ct/home_coursetable",
    "https://cit.manaba.jp/ct/home_preferences",
    "https://cit.manaba.jp/ct/home_submitlog",
    "https://cit.manaba.jp/ct/home_library_query_listedit",
    "https://cit.manaba.jp/ct/home_favoritecourse_123_set___",
  ];

  for (const href of nonHomeUrls) {
    const { doc } = buildHomeDoc();
    const storage = makeStorage();
    const { calls, fetchImpl } = makeFetchMock(defaultFetchHandler);
    const dashboard = makeDashboard({
      doc,
      href,
      fetchImpl,
      storage,
      nowMs: NOW_MONDAY,
    });

    await dashboard.init({});
    assert.equal(calls.length, 0, `${href} では fetch しないこと`);
    assert.equal(doc.querySelector('[data-manaba-ext-widget="deadlines"]'), null);
    assert.equal(doc.querySelector('[data-manaba-ext-action="course-search"]'), null);
    assert.equal(directLinkAnchors(doc).length, 0);
    dashboard.destroy();
  }
});

test("未提出課題欄が無い home_course では未読ニュース一覧を取得しない", async () => {
  const { doc } = buildHomeDoc();
  const submitlog = doc.querySelector(".my-infolist-submitlog");
  submitlog?.remove();
  const storage = makeStorage();
  const { calls, fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: "https://cit.manaba.jp/ct/home_course?chglistformat=timetable",
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});

  assert.equal(
    calls.some((call) => /_news$/.test(call.url)),
    false,
    "描画先が無い場合は course_*_news を fetch しないこと",
  );
  assert.ok(doc.querySelector('[data-manaba-ext-action="course-search"]'));
  assert.ok(directLinkAnchors(doc).length > 0);
  assert.equal(doc.querySelector('[data-manaba-ext-widget="unread-summary"]'), null);

  dashboard.destroy();
});

test("過去コースのクラス（courselistweekly-r / courselist-r）にも非表示ボタンと検索フィルタが効く", async () => {
  const { doc, refs } = buildHomeDoc();
  refs.cellDiv.setAttribute("class", "courselistweekly-nonborder courselistweekly-r");
  refs.tuesdayCellDiv.setAttribute("class", "courselistweekly-nonborder courselistweekly-r");
  refs.otherRow1.setAttribute("class", "row1 courselist-r");
  refs.otherRow2.setAttribute("class", "row0 courselist-r");

  const storage = makeStorage();
  const { fetchImpl } = makeFetchMock(defaultFetchHandler);
  const dashboard = makeDashboard({
    doc,
    href: "https://cit.manaba.jp/ct/home__past?chglistformat=timetable",
    fetchImpl,
    storage,
    nowMs: NOW_MONDAY,
  });

  await dashboard.init({});

  const hideBtns = doc.querySelectorAll('[data-manaba-ext-action="toggle-course-hidden"]');
  assert.equal(hideBtns.length, 2, "過去コース行にも非表示ボタンが注入されること");

  hideBtns[0].dispatchEvent(makeEvent("click"));
  assert.equal(refs.otherRow1.dataset.manabaExtCourseHidden, "true");
  assert.equal(doc.querySelector('[data-manaba-ext-field="hidden-count"]')?.textContent, "1");

  const searchInput = doc.querySelector('[data-manaba-ext-action="course-search"]');
  assert.ok(searchInput);
  searchInput.value = "コースB";
  searchInput.dispatchEvent(makeEvent("input"));
  assert.equal(refs.cellDiv.dataset.manabaExtFilterMatch, "dim");
  assert.equal(refs.tuesdayCellDiv.dataset.manabaExtFilterMatch, "dim");
  assert.equal(refs.otherRow1.dataset.manabaExtFilterMatch, "match");
  assert.equal(refs.otherRow2.dataset.manabaExtFilterMatch, "dim");

  searchInput.value = "コースD";
  searchInput.dispatchEvent(makeEvent("input"));
  assert.equal(refs.cellDiv.dataset.manabaExtFilterMatch, "dim");
  assert.equal(refs.tuesdayCellDiv.dataset.manabaExtFilterMatch, "match");
  assert.equal(refs.otherRow1.dataset.manabaExtFilterMatch, "dim");
  assert.equal(refs.otherRow2.dataset.manabaExtFilterMatch, "dim");

  dashboard.destroy();
});
