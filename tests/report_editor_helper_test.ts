import { test } from "bun:test";
import assert from "node:assert/strict";
import { ManabaReportEditorHelper } from "../src/content/report_editor_helper.ts";

const PATHNAME = "/ct/course_1_report_2";
const STORAGE_KEY = "manabaExtReportDrafts";
const DRAFT_KEY = `draft:${PATHNAME}:RptSubmitText`;
const NOW_MS = Date.parse("2026-01-02T03:04:05+09:00");
const NOW_ISO = new Date(NOW_MS).toISOString();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// --- ミニ DOM（data-manaba-ext-* の単一属性セレクタのみ解釈する） ---

interface DraftEntry {
  text: string;
  updatedAt: string;
  pathname: string;
  fieldName: string;
}

type DraftStore = Record<string, DraftEntry>;

interface MockEvent {
  type: string;
  submitter?: MockEl;
}

interface MockEl {
  tagName: string;
  children: MockEl[];
  parentElement: MockEl | null;
  dataset: Record<string, string | undefined>;
  attributes: Map<string, string>;
  listeners: Map<string, Array<(event: MockEvent) => unknown>>;
  dispatched: string[];
  textContent: string;
  value: string;
  name: string;
  readOnly: boolean;
  disabled: boolean;
  visibilityState?: string;
  defaultView?: MockEl;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, handler: (event: MockEvent) => unknown): void;
  removeEventListener(type: string, handler: (event: MockEvent) => unknown): void;
  dispatchEvent(event: MockEvent): boolean;
  appendChild(child: MockEl): MockEl;
  insertAdjacentElement(position: string, child: MockEl): MockEl | null;
  remove(): void;
  closest(selector: string): MockEl | null;
  querySelector(selector: string): MockEl | MockTemplate | null;
  querySelectorAll(selector: string): MockEl[];
}

interface MockTemplate {
  content: { firstElementChild: { cloneNode: () => MockEl } };
}

interface MockTemplatesRoot {
  querySelector(selector: string): MockTemplate | null;
}

function makeElement(tagName: string, props: Partial<MockEl> = {}): MockEl {
  const el: MockEl = {
    tagName: tagName.toUpperCase(),
    children: [],
    parentElement: null,
    dataset: {},
    attributes: new Map(),
    listeners: new Map(),
    dispatched: [],
    textContent: "",
    value: "",
    name: "",
    readOnly: false,
    disabled: false,
    getAttribute(name) {
      return el.attributes.has(name) ? (el.attributes.get(name) ?? null) : null;
    },
    setAttribute(name, value) {
      el.attributes.set(name, String(value));
    },
    addEventListener(type, handler) {
      const list = el.listeners.get(type) ?? [];
      list.push(handler);
      el.listeners.set(type, list);
    },
    removeEventListener(type, handler) {
      const list = el.listeners.get(type) ?? [];
      const idx = list.indexOf(handler);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(event) {
      el.dispatched.push(event.type);
      for (const handler of [...(el.listeners.get(event.type) ?? [])]) {
        handler(event);
      }
      return true;
    },
    appendChild(child) {
      child.parentElement = el;
      el.children.push(child);
      return child;
    },
    insertAdjacentElement(position, child) {
      const parent = el.parentElement;
      if (!parent) return null;
      const idx = parent.children.indexOf(el);
      if (position === "beforebegin") parent.children.splice(idx, 0, child);
      else if (position === "afterend") parent.children.splice(idx + 1, 0, child);
      else if (position === "afterbegin") parent.children.unshift(child);
      else parent.children.push(child);
      child.parentElement = parent;
      return child;
    },
    remove() {
      const parent = el.parentElement;
      if (parent) {
        const idx = parent.children.indexOf(el);
        if (idx >= 0) parent.children.splice(idx, 1);
        el.parentElement = null;
      }
    },
    closest(selector) {
      let node = el.parentElement;
      while (node) {
        if (selector === "form" && node.tagName === "FORM") return node;
        node = node.parentElement;
      }
      return null;
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] ?? null;
    },
    querySelectorAll(selector) {
      const match = selector.match(/^\[data-manaba-ext-(field|action)="([^"]+)"\]$/);
      if (!match) return [];
      const attr = `data-manaba-ext-${match[1]}`;
      const found: MockEl[] = [];
      const walk = (node: MockEl) => {
        for (const child of node.children) {
          if (child.attributes.get(attr) === match[2]) found.push(child);
          walk(child);
        }
      };
      walk(el);
      return found;
    },
    ...props,
  };
  return el;
}

function makeTemplate(render: () => MockEl): MockTemplate {
  return { content: { firstElementChild: { cloneNode: () => render() } } };
}

function renderBanner(): MockEl {
  const banner = makeElement("aside");
  const updated = makeElement("span");
  updated.setAttribute("data-manaba-ext-field", "draft-updated");
  const preview = makeElement("p");
  preview.setAttribute("data-manaba-ext-field", "draft-preview");
  const restore = makeElement("button");
  restore.setAttribute("data-manaba-ext-action", "restore-draft");
  const discard = makeElement("button");
  discard.setAttribute("data-manaba-ext-action", "discard-draft");
  banner.appendChild(updated);
  banner.appendChild(preview);
  banner.appendChild(restore);
  banner.appendChild(discard);
  return banner;
}

function renderMetricsBar(): MockEl {
  const bar = makeElement("output");
  for (const key of ["charsWithSpaces", "charsWithoutSpaces", "words", "sentences", "lines"]) {
    const value = makeElement("span");
    value.setAttribute("data-manaba-ext-field", key);
    bar.appendChild(value);
  }
  return bar;
}

function makeTemplatesRoot(): MockTemplatesRoot {
  const templates = new Map<string, MockTemplate>([
    ["template.manaba-ext-draft-banner-tpl", makeTemplate(renderBanner)],
    ["template.manaba-ext-metrics-bar-tpl", makeTemplate(renderMetricsBar)],
  ]);
  return { querySelector: (selector) => templates.get(selector) ?? null };
}

function makeDocument({
  textareas = [],
  templatesRoot = null,
}: {
  textareas?: MockEl[];
  templatesRoot?: MockTemplatesRoot | null;
} = {}): MockEl {
  const doc = makeElement("#document");
  doc.visibilityState = "visible";
  doc.defaultView = makeElement("window");
  doc.querySelectorAll = (selector) => (selector.includes("textarea") ? textareas : []);
  doc.querySelector = (selector) => {
    if (selector.startsWith("template.")) {
      return templatesRoot?.querySelector(selector) ?? null;
    }
    return null;
  };
  return doc;
}

function makeForm({ commitButtons = [] }: { commitButtons?: MockEl[] } = {}): MockEl {
  const form = makeElement("form");
  form.querySelectorAll = (selector) => (selector.includes("commitdone") ? commitButtons : []);
  return form;
}

function makeTextarea({
  name = "RptSubmitText",
  value = "",
  form = null,
  props = {},
}: {
  name?: string;
  value?: string;
  form?: MockEl | null;
  props?: Partial<MockEl>;
} = {}): MockEl {
  const textarea = makeElement("textarea", { name, value, ...props });
  if (form) form.appendChild(textarea);
  return textarea;
}

function makeSubmitButton({ name, value }: { name: string; value: string }): MockEl {
  const button = makeElement("input");
  button.setAttribute("name", name);
  button.setAttribute("value", value);
  button.name = name;
  button.value = value;
  return button;
}

interface MockStorage {
  data: Record<string, DraftStore>;
  setCalls: Array<Record<string, unknown>>;
  storageGet: (
    keys?: string | string[] | Record<string, unknown> | null,
  ) => Promise<Record<string, unknown>>;
  storageSet: (items: Record<string, unknown>) => Promise<void>;
}

function makeStorage(initial: Record<string, unknown> = {}): MockStorage {
  const data = JSON.parse(JSON.stringify(initial)) as Record<string, DraftStore>;
  const setCalls: Array<Record<string, unknown>> = [];
  return {
    data,
    setCalls,
    storageGet: (keys) => {
      if (typeof keys === "string") return Promise.resolve({ [keys]: data[keys] });
      return Promise.resolve(JSON.parse(JSON.stringify(data)) as Record<string, unknown>);
    },
    storageSet: (items) => {
      setCalls.push(items);
      Object.assign(data, JSON.parse(JSON.stringify(items)) as Record<string, unknown>);
      return Promise.resolve();
    },
  };
}

function makeHelper({
  doc,
  storage,
  uiManager,
  debounceMs = 5,
}: {
  doc: MockEl;
  storage: MockStorage;
  uiManager?: { templatesRoot: MockTemplatesRoot } | null;
  debounceMs?: number;
}) {
  return new ManabaReportEditorHelper(
    {},
    {
      documentRef: doc as unknown as Document,
      locationRef: { pathname: PATHNAME },
      storageGet: storage.storageGet,
      storageSet: storage.storageSet,
      uiManager: (uiManager === undefined
        ? { templatesRoot: makeTemplatesRoot() }
        : uiManager) as unknown as {
        templatesRoot?: { querySelector?: (selector: string) => Element | null } | null;
      } | null,
      nowProvider: () => new Date(NOW_MS),
      debounceMs,
    },
  );
}

function seedDraft(text: string, updatedAt = NOW_ISO): Record<string, DraftStore> {
  return {
    [STORAGE_KEY]: {
      [DRAFT_KEY]: { text, updatedAt, pathname: PATHNAME, fieldName: "RptSubmitText" },
    },
  };
}

function getFieldText(container: MockEl, key: string): string {
  const node = container.querySelector(`[data-manaba-ext-field="${key}"]`) as MockEl | null;
  assert.ok(node, `Missing field: ${key}`);
  return node.textContent;
}

function getActionEl(container: MockEl, action: string): MockEl {
  const node = container.querySelector(`[data-manaba-ext-action="${action}"]`) as MockEl | null;
  assert.ok(node, `Missing action: ${action}`);
  return node;
}

test("ManabaReportEditorHelper: textarea 直下のメトリクスバーをリアルタイム更新する", async () => {
  const form = makeForm();
  const textarea = makeTextarea({ form, value: "" });
  const doc = makeDocument({ textareas: [textarea] });
  const storage = makeStorage();
  const helper = makeHelper({ doc, storage });
  await helper.init({ reportDraftAutoSaveEnabled: false, reportCharCountEnabled: true });

  assert.equal(form.children.length, 2);
  const bar = form.children[1];
  assert.equal(bar.tagName, "OUTPUT");
  const metricValue = (key: string) => getFieldText(bar, key);
  assert.equal(metricValue("charsWithSpaces"), "0");

  textarea.value = "こんにちは。";
  textarea.dispatchEvent({ type: "input" });
  assert.equal(metricValue("charsWithSpaces"), "6");
  assert.equal(metricValue("charsWithoutSpaces"), "6");
  assert.equal(metricValue("words"), "0");
  assert.equal(metricValue("sentences"), "1");
  assert.equal(metricValue("lines"), "1");

  textarea.value = "Hello world.\nSecond line.";
  textarea.dispatchEvent({ type: "input" });
  assert.equal(metricValue("charsWithSpaces"), "25");
  assert.equal(metricValue("charsWithoutSpaces"), "22");
  assert.equal(metricValue("words"), "4");
  assert.equal(metricValue("sentences"), "2");
  assert.equal(metricValue("lines"), "2");

  helper.destroy();
});

test("ManabaReportEditorHelper: uiManager が無くても documentRef 経由でテンプレートを取得する", async () => {
  const form = makeForm();
  const textarea = makeTextarea({ form, value: "abc" });
  const doc = makeDocument({ textareas: [textarea], templatesRoot: makeTemplatesRoot() });
  const storage = makeStorage();
  const helper = makeHelper({ doc, storage, uiManager: null });
  await helper.init({ reportDraftAutoSaveEnabled: false, reportCharCountEnabled: true });

  assert.equal(form.children.length, 2);
  const bar = form.children[1];
  assert.equal(getFieldText(bar, "charsWithSpaces"), "3");

  helper.destroy();
});

test("ManabaReportEditorHelper: readonly・disabled・data-manaba-ext-ignore の textarea を対象外にする", async () => {
  const form = makeForm();
  const normal = makeTextarea({ form, name: "f1" });
  const readonly = makeTextarea({ form, name: "f2", props: { readOnly: true } });
  const disabled = makeTextarea({ form, name: "f3", props: { disabled: true } });
  const ignored = makeTextarea({ form, name: "f4" });
  ignored.setAttribute("data-manaba-ext-ignore", "true");
  const doc = makeDocument({ textareas: [normal, readonly, disabled, ignored] });
  const storage = makeStorage();
  const helper = makeHelper({ doc, storage });
  await helper.init({ reportDraftAutoSaveEnabled: false, reportCharCountEnabled: true });

  const bars = form.children.filter((child) => child.tagName === "OUTPUT");
  assert.equal(bars.length, 1);
  assert.equal(form.children[0], normal);
  assert.equal(form.children[1], bars[0]);

  helper.destroy();
});

test("ManabaReportEditorHelper: 入力をデバウンスして下書きを storage.local に保存する", async () => {
  const form = makeForm();
  const textarea = makeTextarea({ form, value: "" });
  const doc = makeDocument({ textareas: [textarea] });
  const storage = makeStorage();
  const helper = makeHelper({ doc, storage });
  await helper.init({ reportCharCountEnabled: false });

  textarea.value = "下書きテキスト";
  textarea.dispatchEvent({ type: "input" });
  const readDraftStore = (): DraftStore | undefined => storage.data[STORAGE_KEY];
  // デバウンス前は保存されない
  assert.equal(readDraftStore(), undefined);
  await sleep(30);
  const store = readDraftStore();
  assert.ok(store);
  assert.equal(store[DRAFT_KEY].text, "下書きテキスト");
  assert.equal(store[DRAFT_KEY].pathname, PATHNAME);
  assert.equal(store[DRAFT_KEY].fieldName, "RptSubmitText");
  assert.equal(store[DRAFT_KEY].updatedAt, NOW_ISO);

  // 連続した入力は 1 回の保存に集約される
  textarea.value = "a";
  textarea.dispatchEvent({ type: "input" });
  textarea.value = "ab";
  textarea.dispatchEvent({ type: "input" });
  textarea.value = "abc";
  textarea.dispatchEvent({ type: "input" });
  await sleep(30);
  assert.equal(storage.setCalls.length, 2);
  assert.equal(readDraftStore()?.[DRAFT_KEY].text, "abc");

  helper.destroy();
});

test("ManabaReportEditorHelper: name のない textarea は索引を下書きキーに使う", async () => {
  const form = makeForm();
  const textarea = makeTextarea({ form, name: "", value: "" });
  const doc = makeDocument({ textareas: [textarea] });
  const storage = makeStorage();
  const helper = makeHelper({ doc, storage });
  await helper.init({ reportCharCountEnabled: false });

  textarea.value = "無名フィールド";
  textarea.dispatchEvent({ type: "input" });
  await sleep(30);
  const store = storage.data[STORAGE_KEY];
  const key = `draft:${PATHNAME}:0`;
  assert.equal(store[key].text, "無名フィールド");
  assert.equal(store[key].fieldName, "0");

  helper.destroy();
});

test("ManabaReportEditorHelper: 保存済み下書きがあれば復元バーを表示し値を無断上書きしない", async () => {
  const form = makeForm();
  const textarea = makeTextarea({ form, value: "サーバー読込済みの値" });
  const doc = makeDocument({ textareas: [textarea] });
  const storage = makeStorage(seedDraft("保存済みの下書き"));
  const helper = makeHelper({ doc, storage });
  await helper.init({ reportCharCountEnabled: false });

  // サーバー読込済みの値は上書きされない
  assert.equal(textarea.value, "サーバー読込済みの値");
  assert.equal(form.children.length, 2);
  const banner = form.children[0];
  assert.equal(banner.tagName, "ASIDE");
  assert.equal(form.children[1], textarea);
  assert.equal(getFieldText(banner, "draft-preview"), "保存済みの下書き");
  assert.match(getFieldText(banner, "draft-updated"), /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/);

  helper.destroy();
});

test("ManabaReportEditorHelper: 下書きが現在の値と同一・または空ならバーを表示しない", async () => {
  const form = makeForm();
  const same = makeTextarea({ form, name: "f1", value: "同じ値" });
  const empty = makeTextarea({ form, name: "f2", value: "何か入力済み" });
  const different = makeTextarea({ form, name: "f3", value: "サーバーの値" });
  const doc = makeDocument({ textareas: [same, empty, different] });
  const storage = makeStorage({
    [STORAGE_KEY]: {
      [`draft:${PATHNAME}:f1`]: {
        text: "同じ値",
        updatedAt: NOW_ISO,
        pathname: PATHNAME,
        fieldName: "f1",
      },
      [`draft:${PATHNAME}:f2`]: {
        text: "",
        updatedAt: NOW_ISO,
        pathname: PATHNAME,
        fieldName: "f2",
      },
      [`draft:${PATHNAME}:f3`]: {
        text: "異なる下書き",
        updatedAt: NOW_ISO,
        pathname: PATHNAME,
        fieldName: "f3",
      },
    },
  });
  const helper = makeHelper({ doc, storage });
  await helper.init({ reportCharCountEnabled: false });

  // f3 の下書きだけが現在の値と異なるため、f3 の直前にのみバーが挿入される
  assert.equal(form.children.length, 4);
  assert.equal(form.children[0], same);
  assert.equal(form.children[1], empty);
  assert.equal(form.children[2].tagName, "ASIDE");
  assert.equal(form.children[3], different);

  helper.destroy();
});

test("ManabaReportEditorHelper: 「復元」で下書きを textarea に反映してバーを閉じる", async () => {
  const form = makeForm();
  const textarea = makeTextarea({ form, value: "サーバー読込済みの値" });
  const doc = makeDocument({ textareas: [textarea] });
  const storage = makeStorage(seedDraft("保存済みの下書き"));
  const helper = makeHelper({ doc, storage });
  await helper.init({ reportCharCountEnabled: false });

  const banner = form.children[0];
  const restoreBtn = getActionEl(banner, "restore-draft");
  restoreBtn.dispatchEvent({ type: "click" });

  assert.equal(textarea.value, "保存済みの下書き");
  assert.equal(form.children.length, 1);
  assert.equal(form.children[0], textarea);

  helper.destroy();
});

test("ManabaReportEditorHelper: 「破棄」で下書きを storage から削除してバーを閉じる", async () => {
  const form = makeForm();
  const textarea = makeTextarea({ form, value: "サーバー読込済みの値" });
  const doc = makeDocument({ textareas: [textarea] });
  const storage = makeStorage(seedDraft("保存済みの下書き"));
  const helper = makeHelper({ doc, storage });
  await helper.init({ reportCharCountEnabled: false });

  const banner = form.children[0];
  const discardBtn = getActionEl(banner, "discard-draft");
  discardBtn.dispatchEvent({ type: "click" });
  await sleep(20);

  assert.equal(storage.data[STORAGE_KEY][DRAFT_KEY], undefined);
  assert.equal(form.children.length, 1);
  assert.equal(form.children[0], textarea);
  // textarea の値は変わらない
  assert.equal(textarea.value, "サーバー読込済みの値");

  helper.destroy();
});

test("ManabaReportEditorHelper: 提出確定時のみ下書きを削除しプレビュー遷移では保持する", async () => {
  const commitBtn = makeSubmitButton({
    name: "action_ReportStudent_commitdone",
    value: "提出",
  });
  const previewBtn = makeSubmitButton({
    name: "action_ReportStudent_submitdone",
    value: "プレビュー（次へ）",
  });
  const form = makeForm({ commitButtons: [commitBtn] });
  const textarea = makeTextarea({ form, value: "サーバー読込済みの値" });
  const doc = makeDocument({ textareas: [textarea] });
  const storage = makeStorage(seedDraft("保存済みの下書き"));
  const helper = makeHelper({ doc, storage });
  await helper.init({ reportCharCountEnabled: false });
  assert.equal(form.children.length, 2);

  // 提出確定ボタンのクリックで下書きが削除される
  commitBtn.dispatchEvent({ type: "click" });
  await sleep(20);
  assert.equal(storage.data[STORAGE_KEY][DRAFT_KEY], undefined);

  // 再度下書きがある状態にして submit を検証する
  storage.data[STORAGE_KEY] = JSON.parse(
    JSON.stringify(seedDraft("保存済みの下書き")[STORAGE_KEY]),
  ) as DraftStore;
  helper.destroy();
  await helper.init({ reportCharCountEnabled: false });
  assert.equal(form.children.length, 2);

  // プレビュー（次へ）の submit では下書きを保持する
  form.dispatchEvent({ type: "submit", submitter: previewBtn });
  await sleep(20);
  assert.equal(storage.data[STORAGE_KEY][DRAFT_KEY].text, "保存済みの下書き");

  // 提出確定の submit では下書きを削除する
  form.dispatchEvent({ type: "submit", submitter: commitBtn });
  await sleep(20);
  assert.equal(storage.data[STORAGE_KEY][DRAFT_KEY], undefined);

  helper.destroy();
});

test("ManabaReportEditorHelper: 保存時に 30 日 TTL と最大 50 件で古い下書きを掃除する", async () => {
  const store: DraftStore = {};
  for (let i = 0; i < 55; i++) {
    store[`draft:/p:f${i}`] = {
      text: `text${i}`,
      updatedAt: new Date(NOW_MS - i * 1000).toISOString(),
      pathname: "/p",
      fieldName: `f${i}`,
    };
  }
  store["draft:/p:ancient"] = {
    text: "old",
    updatedAt: new Date(NOW_MS - 31 * 24 * 60 * 60 * 1000).toISOString(),
    pathname: "/p",
    fieldName: "ancient",
  };
  const form = makeForm();
  const textarea = makeTextarea({ form, value: "" });
  const doc = makeDocument({ textareas: [textarea] });
  const storage = makeStorage({ [STORAGE_KEY]: store });
  const helper = makeHelper({ doc, storage });
  await helper.init({ reportCharCountEnabled: false });

  textarea.value = "新しい下書き";
  textarea.dispatchEvent({ type: "input" });
  await sleep(30);

  const saved = storage.data[STORAGE_KEY];
  const keys = Object.keys(saved);
  assert.equal(keys.length, 50);
  assert.equal(saved["draft:/p:ancient"], undefined);
  assert.equal(saved[DRAFT_KEY].text, "新しい下書き");

  helper.destroy();
});

test("ManabaReportEditorHelper: beforeunload・visibilitychange(hidden) で保留中の下書きを即時フラッシュする", async () => {
  const form = makeForm();
  const textarea = makeTextarea({ form, value: "" });
  const doc = makeDocument({ textareas: [textarea] });
  const storage = makeStorage();
  const helper = makeHelper({ doc, storage, debounceMs: 60000 });
  await helper.init({ reportCharCountEnabled: false });

  textarea.value = "フラッシュ対象";
  textarea.dispatchEvent({ type: "input" });
  assert.ok(doc.defaultView);
  doc.defaultView.dispatchEvent({ type: "beforeunload" });
  await sleep(20);
  assert.equal(storage.data[STORAGE_KEY][DRAFT_KEY].text, "フラッシュ対象");

  textarea.value = "二回目の入力";
  textarea.dispatchEvent({ type: "input" });
  doc.visibilityState = "hidden";
  doc.dispatchEvent({ type: "visibilitychange" });
  await sleep(20);
  assert.equal(storage.data[STORAGE_KEY][DRAFT_KEY].text, "二回目の入力");

  helper.destroy();
});

test("ManabaReportEditorHelper: destroy() で注入要素とリスナーを解除して元の状態に復元する", async () => {
  const form = makeForm();
  const textarea = makeTextarea({ form, value: "サーバー読込済みの値" });
  const doc = makeDocument({ textareas: [textarea] });
  const storage = makeStorage(seedDraft("保存済みの下書き"));
  const helper = makeHelper({ doc, storage });
  await helper.init({});

  // 復元バー・メトリクスバーが注入されている
  assert.equal(form.children.length, 3);
  assert.equal(form.children[0].tagName, "ASIDE");
  assert.equal(form.children[1], textarea);
  assert.equal(form.children[2].tagName, "OUTPUT");

  helper.destroy();
  assert.equal(form.children.length, 1);
  assert.equal(form.children[0], textarea);
  assert.equal(textarea.value, "サーバー読込済みの値");

  // リスナー解除後は入力しても保存されない
  textarea.value = "destroy 後の入力";
  textarea.dispatchEvent({ type: "input" });
  assert.ok(doc.defaultView);
  doc.defaultView.dispatchEvent({ type: "beforeunload" });
  await sleep(30);
  assert.equal(storage.setCalls.length, 0);
});
