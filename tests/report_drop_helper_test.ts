import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  ManabaReportDropHelper,
  type RenamePromptOptions,
  type RenamePromptResult,
} from "../src/content/report_drop_helper.ts";

const STORAGE_KEY = "manabaExtRenamePresets";
const NOW_MS = Date.parse("2026-01-02T03:04:05+09:00");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// --- ミニ DOM（data-manaba-ext-* の単一属性セレクタのみ解釈する） ---

interface MockDragEvent {
  type: string;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  dataTransfer: { files: FakeFile[] };
}

interface MockEl {
  tagName: string;
  children: MockEl[];
  parentElement: MockEl | null;
  dataset: Record<string, string | undefined>;
  attributes: Map<string, string>;
  listeners: Map<string, Array<(event: MockDragEvent) => unknown>>;
  dispatched: string[];
  textContent: string;
  files?: FakeFile[];
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, handler: (event: MockDragEvent) => unknown): void;
  removeEventListener(type: string, handler: (event: MockDragEvent) => unknown): void;
  dispatchEvent(event: MockDragEvent): boolean;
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
    querySelectorAll() {
      return [];
    },
    ...props,
  };
  return el;
}

function makeTemplate(render: () => MockEl): MockTemplate {
  return { content: { firstElementChild: { cloneNode: () => render() } } };
}

function renderDropZone(): MockEl {
  const zone = makeElement("section");
  zone.dataset.dropState = "idle";
  const label = makeElement("p");
  label.setAttribute("data-manaba-ext-field", "drop-label");
  zone.appendChild(label);
  return zone;
}

function makeTemplatesRoot(): MockTemplatesRoot {
  const templates = new Map<string, MockTemplate>([
    ["template.manaba-ext-drop-zone-tpl", makeTemplate(renderDropZone)],
  ]);
  return { querySelector: (selector) => templates.get(selector) ?? null };
}

function makeDocument({
  inputs = [],
  reportTable = null,
  courseAnchor = null,
}: {
  inputs?: MockEl[];
  reportTable?: MockEl | null;
  courseAnchor?: MockEl | null;
} = {}): MockEl {
  const doc = makeElement("#document");
  const templatesRoot = makeTemplatesRoot();
  doc.querySelectorAll = (selector) => (selector.includes("input") ? inputs : []);
  doc.querySelector = (selector) => {
    if (selector === "table.stdlist-report") return reportTable;
    if (selector === ".pageheader-course-coursename a") return courseAnchor;
    if (selector.startsWith("template.")) return templatesRoot.querySelector(selector);
    return null;
  };
  return doc;
}

function makeFormWithDropzone({ withDropzone = true } = {}) {
  const form = makeElement("form");
  const dropzone = withDropzone ? makeElement("div") : null;
  if (dropzone) form.appendChild(dropzone);
  const input = makeElement("input");
  input.setAttribute("type", "file");
  form.appendChild(input);
  form.querySelector = (selector) => (selector === ".dropzone" ? dropzone : null);
  return { form, dropzone, input };
}

function makeReportTable({ problemText = "", title = "" } = {}): MockEl {
  const table = makeElement("table");
  table.textContent = problemText;
  const row = makeElement("tr");
  const th = makeElement("th");
  th.textContent = "課題タイトル";
  const td = makeElement("td");
  td.textContent = title;
  row.appendChild(th);
  row.appendChild(td);
  row.querySelector = (selector) => {
    if (selector === "th") return th;
    if (selector === "td") return td;
    return null;
  };
  table.querySelectorAll = (selector) => (selector === "tr" ? [row] : []);
  return table;
}

interface MockStorage {
  data: Record<string, { history: string[]; presets: string[] }>;
  setCalls: Array<Record<string, unknown>>;
  storageGet: (
    keys?: string | string[] | Record<string, unknown> | null,
  ) => Promise<Record<string, unknown>>;
  storageSet: (items: Record<string, unknown>) => Promise<void>;
}

function makeStorage(initial: Record<string, unknown> = {}): MockStorage {
  const data = JSON.parse(JSON.stringify(initial)) as Record<
    string,
    { history: string[]; presets: string[] }
  >;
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

interface MockUi {
  templatesRoot: MockTemplatesRoot;
  promptRename: (
    names: string[],
    options: RenamePromptOptions,
  ) => Promise<RenamePromptResult | null>;
}

function makeHelper({ doc, storage, ui }: { doc: MockEl; storage: MockStorage; ui: MockUi }) {
  return new ManabaReportDropHelper(
    {},
    ui as unknown as {
      templatesRoot?: { querySelector?: (selector: string) => Element | null } | null;
      promptRename?: (
        filenames: string[],
        options: RenamePromptOptions,
      ) => Promise<RenamePromptResult | null | undefined>;
    },
    {
      documentRef: doc as unknown as Document,
      locationRef: { pathname: "/ct/course_1_report_2" },
      storageGet: storage.storageGet,
      storageSet: storage.storageSet,
      nowProvider: () => new Date(NOW_MS),
    },
  );
}

function makeDragEvent(type: string, files: FakeFile[] = []): MockDragEvent {
  return {
    type,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
    dataTransfer: { files },
  };
}

class FakeFile {
  parts: unknown[];
  name: string;
  type: string;
  lastModified: number;

  constructor(
    parts: unknown[],
    name: string,
    options: { type?: string; lastModified?: number } = {},
  ) {
    this.parts = parts;
    this.name = name;
    this.type = options.type ?? "";
    this.lastModified = options.lastModified ?? 0;
  }
}

class FakeDataTransfer {
  files: FakeFile[];
  items: { add: (file: FakeFile) => void };

  constructor() {
    this.files = [];
    this.items = {
      add: (file) => {
        this.files.push(file);
      },
    };
  }
}

function withFakeFileApi(fn: () => Promise<void> | void): Promise<void> {
  const globalRecord = globalThis as unknown as {
    File?: typeof File;
    DataTransfer?: typeof DataTransfer;
  };
  const originalFile = globalRecord.File;
  const originalDataTransfer = globalRecord.DataTransfer;
  globalRecord.File = FakeFile as unknown as typeof File;
  globalRecord.DataTransfer = FakeDataTransfer as unknown as typeof DataTransfer;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (originalFile === undefined) delete globalRecord.File;
      else globalRecord.File = originalFile;
      if (originalDataTransfer === undefined) delete globalRecord.DataTransfer;
      else globalRecord.DataTransfer = originalDataTransfer;
    });
}

function getZoneAfterDropzone(dropzone: MockEl): MockEl {
  const parent = dropzone.parentElement;
  assert.ok(parent);
  return parent.children[parent.children.indexOf(dropzone) + 1];
}

test("ManabaReportDropHelper: dragenter/dragover/dragleave/drop で data-drop-state が遷移する", async () => {
  const { dropzone, input } = makeFormWithDropzone();
  assert.ok(dropzone);
  const doc = makeDocument({ inputs: [input] });
  const storage = makeStorage();
  const ui: MockUi = {
    templatesRoot: makeTemplatesRoot(),
    promptRename: () => Promise.resolve(null),
  };
  const helper = makeHelper({ doc, storage, ui });
  helper.init({});

  // .dropzone の外（直後）にゾーンが注入される
  assert.equal(dropzone.children.length, 0);
  const zone = getZoneAfterDropzone(dropzone);
  assert.equal(zone.tagName, "SECTION");
  assert.equal(zone.dataset.dropState, "idle");

  const over = makeDragEvent("dragover");
  zone.dispatchEvent(over);
  assert.equal(over.defaultPrevented, true);
  assert.equal(over.propagationStopped, true);
  assert.equal(zone.dataset.dropState, "active");

  const enter = makeDragEvent("dragenter");
  zone.dispatchEvent(enter);
  assert.equal(enter.defaultPrevented, true);
  assert.equal(zone.dataset.dropState, "active");

  const leave = makeDragEvent("dragleave");
  zone.dispatchEvent(leave);
  assert.equal(zone.dataset.dropState, "idle");

  const drop = makeDragEvent("drop");
  zone.dispatchEvent(drop);
  assert.equal(drop.defaultPrevented, true);
  assert.equal(drop.propagationStopped, true);
  assert.equal(zone.dataset.dropState, "idle");
  await sleep(20);

  helper.destroy();
});

test("ManabaReportDropHelper: .dropzone が無い場合はファイル入力の直前にゾーンを注入する", () => {
  const { form, input } = makeFormWithDropzone({ withDropzone: false });
  const doc = makeDocument({ inputs: [input] });
  const storage = makeStorage();
  const ui: MockUi = {
    templatesRoot: makeTemplatesRoot(),
    promptRename: () => Promise.resolve(null),
  };
  const helper = makeHelper({ doc, storage, ui });
  helper.init({});

  assert.equal(form.children.length, 2);
  assert.equal(form.children[0].tagName, "SECTION");
  assert.equal(form.children[1], input);

  helper.destroy();
});

test("ManabaReportDropHelper: reportDropRenameEnabled が false の場合はゾーンを注入しない", () => {
  const { dropzone, input } = makeFormWithDropzone();
  assert.ok(dropzone?.parentElement);
  const doc = makeDocument({ inputs: [input] });
  const storage = makeStorage();
  const ui: MockUi = {
    templatesRoot: makeTemplatesRoot(),
    promptRename: () => Promise.resolve(null),
  };
  const helper = makeHelper({ doc, storage, ui });
  helper.init({ reportDropRenameEnabled: false });

  assert.equal(dropzone.parentElement.children.filter((el) => el.tagName === "SECTION").length, 0);

  helper.destroy();
});

test("ManabaReportDropHelper: 問題文から期待拡張子を抽出して promptRename に渡す", async () => {
  const { dropzone, input } = makeFormWithDropzone();
  assert.ok(dropzone);
  const reportTable = makeReportTable({
    problemText: "Word(.docx)またはPDF形式で提出してください",
    title: "第1回レポート",
  });
  const courseAnchor = makeElement("a");
  courseAnchor.textContent = "データ通信情工";
  const doc = makeDocument({ inputs: [input], reportTable, courseAnchor });
  const storage = makeStorage({
    [STORAGE_KEY]: { history: ["old.pdf"], presets: ["{course}_{stem}{ext}"] },
  });
  let captured: { names: string[]; options: RenamePromptOptions } | null = null;
  const ui: MockUi = {
    templatesRoot: makeTemplatesRoot(),
    promptRename: (names, options) => {
      captured = { names, options };
      return Promise.resolve(null);
    },
  };
  const helper = makeHelper({ doc, storage, ui });
  helper.init({});

  const zone = getZoneAfterDropzone(dropzone);
  const file = new FakeFile(["data"], "report FINAL.pdf", {
    type: "application/pdf",
    lastModified: 123,
  });
  zone.dispatchEvent(makeDragEvent("drop", [file]));
  await sleep(20);

  assert.ok(captured);
  assert.deepEqual((captured as { names: string[]; options: RenamePromptOptions }).names, [
    "report FINAL.pdf",
  ]);
  const options = (captured as { names: string[]; options: RenamePromptOptions }).options;
  assert.deepEqual(options.expectedExtensions, [".docx", ".pdf"]);
  assert.deepEqual(options.context, {
    course: "データ通信情工",
    title: "第1回レポート",
    stem: "report FINAL",
    ext: ".pdf",
  });
  assert.equal(options.presets.length, 4);
  assert.deepEqual(options.presets[0], {
    label: "日付＋元ファイル名",
    pattern: "{date}_{stem}{ext}",
  });
  assert.deepEqual(options.presets[3], {
    label: "{course}_{stem}{ext}",
    pattern: "{course}_{stem}{ext}",
  });
  assert.deepEqual(options.history, ["old.pdf"]);

  helper.destroy();
});

test("ManabaReportDropHelper: promptRename のキャンセル時は input.files を変更しない", async () => {
  await withFakeFileApi(async () => {
    const { dropzone, input } = makeFormWithDropzone();
    assert.ok(dropzone);
    const doc = makeDocument({ inputs: [input] });
    const storage = makeStorage({
      [STORAGE_KEY]: { history: ["old.pdf"], presets: [] },
    });
    const ui: MockUi = {
      templatesRoot: makeTemplatesRoot(),
      promptRename: () => Promise.resolve(null),
    };
    const helper = makeHelper({ doc, storage, ui });
    helper.init({});

    const zone = getZoneAfterDropzone(dropzone);
    const file = new FakeFile(["data"], "report.pdf", { type: "application/pdf" });
    zone.dispatchEvent(makeDragEvent("drop", [file]));
    await sleep(20);

    assert.equal(input.files, undefined);
    assert.equal(input.dispatched.includes("change"), false);
    assert.equal(storage.setCalls.length, 0);
    assert.deepEqual(storage.data[STORAGE_KEY].history, ["old.pdf"]);

    helper.destroy();
  });
});

test("ManabaReportDropHelper: 確定時はリネームした File を投入し change 発火・履歴保存する", async () => {
  await withFakeFileApi(async () => {
    const { dropzone, input } = makeFormWithDropzone();
    assert.ok(dropzone);
    const doc = makeDocument({ inputs: [input] });
    const storage = makeStorage({
      [STORAGE_KEY]: { history: ["old_name.pdf"], presets: [] },
    });
    const ui: MockUi = {
      templatesRoot: makeTemplatesRoot(),
      promptRename: () => Promise.resolve({ newFilename: "20260102_report.pdf" }),
    };
    const helper = makeHelper({ doc, storage, ui });
    helper.init({});

    const zone = getZoneAfterDropzone(dropzone);
    const file = new FakeFile(["data"], "report.pdf", {
      type: "application/pdf",
      lastModified: 123,
    });
    zone.dispatchEvent(makeDragEvent("drop", [file]));
    await sleep(20);

    assert.ok(input.files);
    assert.equal(input.files.length, 1);
    assert.equal(input.files[0].name, "20260102_report.pdf");
    assert.equal(input.files[0].type, "application/pdf");
    assert.equal(input.files[0].lastModified, 123);
    assert.ok(input.dispatched.includes("change"));
    assert.deepEqual(storage.data[STORAGE_KEY].history, ["20260102_report.pdf", "old_name.pdf"]);

    helper.destroy();
  });
});

test("ManabaReportDropHelper: 確定結果に pattern があれば履歴にパターンを記録する", async () => {
  await withFakeFileApi(async () => {
    const { dropzone, input } = makeFormWithDropzone();
    assert.ok(dropzone);
    const doc = makeDocument({ inputs: [input] });
    const storage = makeStorage();
    const ui: MockUi = {
      templatesRoot: makeTemplatesRoot(),
      promptRename: () => Promise.resolve({ newFilename: "x.pdf", pattern: "{date}_{stem}{ext}" }),
    };
    const helper = makeHelper({ doc, storage, ui });
    helper.init({});

    const zone = getZoneAfterDropzone(dropzone);
    const file = new FakeFile(["data"], "report.pdf", { type: "application/pdf" });
    zone.dispatchEvent(makeDragEvent("drop", [file]));
    await sleep(20);

    assert.deepEqual(storage.data[STORAGE_KEY].history, ["{date}_{stem}{ext}"]);

    helper.destroy();
  });
});

test("ManabaReportDropHelper: destroy() で注入ゾーンとリスナーを解除する", () => {
  const { dropzone, input } = makeFormWithDropzone();
  assert.ok(dropzone?.parentElement);
  const doc = makeDocument({ inputs: [input] });
  const storage = makeStorage();
  const ui: MockUi = {
    templatesRoot: makeTemplatesRoot(),
    promptRename: () => Promise.resolve(null),
  };
  const helper = makeHelper({ doc, storage, ui });
  helper.init({});

  const zone = getZoneAfterDropzone(dropzone);
  helper.destroy();
  assert.equal(dropzone.parentElement.children.filter((el) => el.tagName === "SECTION").length, 0);

  // リスナー解除後はイベントを発火しても状態が変わらない
  const over = makeDragEvent("dragover");
  zone.dispatchEvent(over);
  assert.equal(over.defaultPrevented, false);
  assert.equal(zone.dataset.dropState, "idle");
});
