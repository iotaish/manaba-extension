globalThis.__MANABA_EXT_TEST__ = true;

import assert from "node:assert/strict";
import "../source_code/shared/filename_utils.js";
import "../source_code/shared/rename_presets.js";
import "../source_code/content/report_drop_helper.js";

const { ManabaReportDropHelper } = globalThis.ManabaExt;

const STORAGE_KEY = "manabaExtRenamePresets";
const NOW_MS = Date.parse("2026-01-02T03:04:05+09:00");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- ミニ DOM（data-manaba-ext-* の単一属性セレクタのみ解釈する） ---

function makeElement(tagName, props = {}) {
  const el = {
    tagName: tagName.toUpperCase(),
    children: [],
    parentElement: null,
    dataset: {},
    attributes: new Map(),
    listeners: new Map(),
    dispatched: [],
    textContent: "",
    ...props,
  };
  el.getAttribute = (name) => (el.attributes.has(name) ? el.attributes.get(name) : null);
  el.setAttribute = (name, value) => {
    el.attributes.set(name, String(value));
  };
  el.addEventListener = (type, handler) => {
    if (!el.listeners.has(type)) el.listeners.set(type, []);
    el.listeners.get(type).push(handler);
  };
  el.removeEventListener = (type, handler) => {
    const list = el.listeners.get(type) ?? [];
    const idx = list.indexOf(handler);
    if (idx >= 0) list.splice(idx, 1);
  };
  el.dispatchEvent = (event) => {
    el.dispatched.push(event.type);
    for (const handler of [...(el.listeners.get(event.type) ?? [])]) {
      handler(event);
    }
    return true;
  };
  el.appendChild = (child) => {
    child.parentElement = el;
    el.children.push(child);
    return child;
  };
  el.insertAdjacentElement = (position, child) => {
    const parent = el.parentElement;
    if (!parent) return null;
    const idx = parent.children.indexOf(el);
    if (position === "beforebegin") parent.children.splice(idx, 0, child);
    else if (position === "afterend") parent.children.splice(idx + 1, 0, child);
    else if (position === "afterbegin") parent.children.unshift(child);
    else parent.children.push(child);
    child.parentElement = parent;
    return child;
  };
  el.remove = () => {
    const parent = el.parentElement;
    if (parent) {
      const idx = parent.children.indexOf(el);
      if (idx >= 0) parent.children.splice(idx, 1);
      el.parentElement = null;
    }
  };
  el.closest = (selector) => {
    let node = el.parentElement;
    while (node) {
      if (selector === "form" && node.tagName === "FORM") return node;
      node = node.parentElement;
    }
    return null;
  };
  el.querySelector = (selector) => el.querySelectorAll(selector)[0] ?? null;
  el.querySelectorAll = () => [];
  return el;
}

function makeTemplate(render) {
  return { content: { firstElementChild: { cloneNode: () => render() } } };
}

function renderDropZone() {
  const zone = makeElement("section");
  zone.dataset.dropState = "idle";
  const label = makeElement("p");
  label.setAttribute("data-manaba-ext-field", "drop-label");
  zone.appendChild(label);
  return zone;
}

function makeTemplatesRoot() {
  const templates = new Map([
    ["template.manaba-ext-drop-zone-tpl", makeTemplate(renderDropZone)],
  ]);
  return { querySelector: (selector) => templates.get(selector) ?? null };
}

function makeDocument({ inputs = [], reportTable = null, courseAnchor = null } = {}) {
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

function makeReportTable({ problemText = "", title = "" } = {}) {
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

function makeStorage(initial = {}) {
  const data = JSON.parse(JSON.stringify(initial));
  const setCalls = [];
  return {
    data,
    setCalls,
    storageGet: (keys) => {
      if (typeof keys === "string") return Promise.resolve({ [keys]: data[keys] });
      return Promise.resolve(JSON.parse(JSON.stringify(data)));
    },
    storageSet: (items) => {
      setCalls.push(items);
      Object.assign(data, JSON.parse(JSON.stringify(items)));
      return Promise.resolve();
    },
  };
}

function makeHelper({ doc, storage, ui, config = {} }) {
  return new ManabaReportDropHelper(config, ui, {
    documentRef: doc,
    locationRef: { pathname: "/ct/course_1_report_2" },
    storageGet: storage.storageGet,
    storageSet: storage.storageSet,
    nowProvider: () => new Date(NOW_MS),
  });
}

function makeDragEvent(type, files = []) {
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
  constructor(parts, name, options = {}) {
    this.parts = parts;
    this.name = name;
    this.type = options.type ?? "";
    this.lastModified = options.lastModified ?? 0;
  }
}

class FakeDataTransfer {
  constructor() {
    this.files = [];
    this.items = {
      add: (file) => {
        this.files.push(file);
      },
    };
  }
}

function withFakeFileApi(fn) {
  const originalFile = globalThis.File;
  const originalDataTransfer = globalThis.DataTransfer;
  globalThis.File = FakeFile;
  globalThis.DataTransfer = FakeDataTransfer;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (originalFile === undefined) delete globalThis.File;
      else globalThis.File = originalFile;
      if (originalDataTransfer === undefined) delete globalThis.DataTransfer;
      else globalThis.DataTransfer = originalDataTransfer;
    });
}

Deno.test("ManabaReportDropHelper: dragenter/dragover/dragleave/drop で data-drop-state が遷移する", async () => {
  const { dropzone, input } = makeFormWithDropzone();
  const doc = makeDocument({ inputs: [input] });
  const storage = makeStorage();
  const ui = { templatesRoot: makeTemplatesRoot(), promptRename: () => Promise.resolve(null) };
  const helper = makeHelper({ doc, storage, ui });
  await helper.init({});

  // .dropzone の外（直後）にゾーンが注入される
  assert.equal(dropzone.children.length, 0);
  const zone =
    dropzone.parentElement.children[dropzone.parentElement.children.indexOf(dropzone) + 1];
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

Deno.test("ManabaReportDropHelper: .dropzone が無い場合はファイル入力の直前にゾーンを注入する", async () => {
  const { form, input } = makeFormWithDropzone({ withDropzone: false });
  const doc = makeDocument({ inputs: [input] });
  const storage = makeStorage();
  const ui = { templatesRoot: makeTemplatesRoot(), promptRename: () => Promise.resolve(null) };
  const helper = makeHelper({ doc, storage, ui });
  await helper.init({});

  assert.equal(form.children.length, 2);
  assert.equal(form.children[0].tagName, "SECTION");
  assert.equal(form.children[1], input);

  helper.destroy();
});

Deno.test("ManabaReportDropHelper: reportDropRenameEnabled が false の場合はゾーンを注入しない", async () => {
  const { dropzone, input } = makeFormWithDropzone();
  const doc = makeDocument({ inputs: [input] });
  const storage = makeStorage();
  const ui = { templatesRoot: makeTemplatesRoot(), promptRename: () => Promise.resolve(null) };
  const helper = makeHelper({ doc, storage, ui });
  await helper.init({ reportDropRenameEnabled: false });

  assert.equal(
    dropzone.parentElement.children.filter((el) => el.tagName === "SECTION").length,
    0,
  );

  helper.destroy();
});

Deno.test("ManabaReportDropHelper: 問題文から期待拡張子を抽出して promptRename に渡す", async () => {
  const { dropzone, input } = makeFormWithDropzone();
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
  let captured = null;
  const ui = {
    templatesRoot: makeTemplatesRoot(),
    promptRename: (names, options) => {
      captured = { names, options };
      return Promise.resolve(null);
    },
  };
  const helper = makeHelper({ doc, storage, ui });
  await helper.init({});

  const zone =
    dropzone.parentElement.children[dropzone.parentElement.children.indexOf(dropzone) + 1];
  const file = new FakeFile(["data"], "report FINAL.pdf", {
    type: "application/pdf",
    lastModified: 123,
  });
  zone.dispatchEvent(makeDragEvent("drop", [file]));
  await sleep(20);

  assert.deepEqual(captured.names, ["report FINAL.pdf"]);
  assert.deepEqual(captured.options.expectedExtensions, [".docx", ".pdf"]);
  assert.deepEqual(captured.options.context, {
    course: "データ通信情工",
    title: "第1回レポート",
    stem: "report FINAL",
    ext: ".pdf",
  });
  assert.equal(captured.options.presets.length, 4);
  assert.deepEqual(captured.options.presets[0], {
    label: "日付＋元ファイル名",
    pattern: "{date}_{stem}{ext}",
  });
  assert.deepEqual(captured.options.presets[3], {
    label: "{course}_{stem}{ext}",
    pattern: "{course}_{stem}{ext}",
  });
  assert.deepEqual(captured.options.history, ["old.pdf"]);

  helper.destroy();
});

Deno.test("ManabaReportDropHelper: promptRename のキャンセル時は input.files を変更しない", async () => {
  await withFakeFileApi(async () => {
    const { dropzone, input } = makeFormWithDropzone();
    const doc = makeDocument({ inputs: [input] });
    const storage = makeStorage({
      [STORAGE_KEY]: { history: ["old.pdf"], presets: [] },
    });
    const ui = { templatesRoot: makeTemplatesRoot(), promptRename: () => Promise.resolve(null) };
    const helper = makeHelper({ doc, storage, ui });
    await helper.init({});

    const zone =
      dropzone.parentElement.children[dropzone.parentElement.children.indexOf(dropzone) + 1];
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

Deno.test("ManabaReportDropHelper: 確定時はリネームした File を投入し change 発火・履歴保存する", async () => {
  await withFakeFileApi(async () => {
    const { dropzone, input } = makeFormWithDropzone();
    const doc = makeDocument({ inputs: [input] });
    const storage = makeStorage({
      [STORAGE_KEY]: { history: ["old_name.pdf"], presets: [] },
    });
    const ui = {
      templatesRoot: makeTemplatesRoot(),
      promptRename: () => Promise.resolve({ newFilename: "20260102_report.pdf" }),
    };
    const helper = makeHelper({ doc, storage, ui });
    await helper.init({});

    const zone =
      dropzone.parentElement.children[dropzone.parentElement.children.indexOf(dropzone) + 1];
    const file = new FakeFile(["data"], "report.pdf", {
      type: "application/pdf",
      lastModified: 123,
    });
    zone.dispatchEvent(makeDragEvent("drop", [file]));
    await sleep(20);

    assert.equal(input.files.length, 1);
    assert.equal(input.files[0].name, "20260102_report.pdf");
    assert.equal(input.files[0].type, "application/pdf");
    assert.equal(input.files[0].lastModified, 123);
    assert.ok(input.dispatched.includes("change"));
    assert.deepEqual(storage.data[STORAGE_KEY].history, [
      "20260102_report.pdf",
      "old_name.pdf",
    ]);

    helper.destroy();
  });
});

Deno.test("ManabaReportDropHelper: 確定結果に pattern があれば履歴にパターンを記録する", async () => {
  await withFakeFileApi(async () => {
    const { dropzone, input } = makeFormWithDropzone();
    const doc = makeDocument({ inputs: [input] });
    const storage = makeStorage();
    const ui = {
      templatesRoot: makeTemplatesRoot(),
      promptRename: () => Promise.resolve({ newFilename: "x.pdf", pattern: "{date}_{stem}{ext}" }),
    };
    const helper = makeHelper({ doc, storage, ui });
    await helper.init({});

    const zone =
      dropzone.parentElement.children[dropzone.parentElement.children.indexOf(dropzone) + 1];
    const file = new FakeFile(["data"], "report.pdf", { type: "application/pdf" });
    zone.dispatchEvent(makeDragEvent("drop", [file]));
    await sleep(20);

    assert.deepEqual(storage.data[STORAGE_KEY].history, ["{date}_{stem}{ext}"]);

    helper.destroy();
  });
});

Deno.test("ManabaReportDropHelper: destroy() で注入ゾーンとリスナーを解除する", async () => {
  const { dropzone, input } = makeFormWithDropzone();
  const doc = makeDocument({ inputs: [input] });
  const storage = makeStorage();
  const ui = { templatesRoot: makeTemplatesRoot(), promptRename: () => Promise.resolve(null) };
  const helper = makeHelper({ doc, storage, ui });
  await helper.init({});

  const zone =
    dropzone.parentElement.children[dropzone.parentElement.children.indexOf(dropzone) + 1];
  helper.destroy();
  assert.equal(
    dropzone.parentElement.children.filter((el) => el.tagName === "SECTION").length,
    0,
  );

  // リスナー解除後はイベントを発火しても状態が変わらない
  const over = makeDragEvent("dragover");
  zone.dispatchEvent(over);
  assert.equal(over.defaultPrevented, false);
  assert.equal(zone.dataset.dropState, "idle");
});
