import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PopupController } from "../src/popup/popup.ts";
import { ConfigLoader } from "../src/shared/config_loader.ts";
import type { ExtensionConfig, ExtensionManifest, UserSettings } from "../src/types/config.ts";

const CONFIG_TEXT = await readFile(new URL("../src/config.json", import.meta.url), "utf8");
const CONFIG = JSON.parse(CONFIG_TEXT) as ExtensionConfig;
const POPUP_HTML = await readFile(new URL("../src/popup/popup.html", import.meta.url), "utf8");
const POPUP_CSS = await readFile(new URL("../src/popup/popup.css", import.meta.url), "utf8");
const MANIFEST = JSON.parse(
  await readFile(new URL("../src/manifest.json", import.meta.url), "utf8"),
) as ExtensionManifest;

interface MockElement {
  tagName: string;
  type: string;
  name: string;
  value: string;
  checked: boolean;
  title: string;
  textContent: string;
  dataset: Record<string, string>;
  parentElement: MockElement | null;
  elements?: { namedItem(name: string): MockElement | null };
  addEventListener(event: string, handler: (event: Record<string, unknown>) => void): void;
  dispatch(event: string, eventObj?: Record<string, unknown>): Record<string, unknown>;
  closest(selector: string): MockElement | null;
  querySelector?(selector: string): MockElement | null;
  querySelectorAll?(selector: string): MockElement[];
}

function createMockElement(
  tagName: string,
  attrs: {
    type?: string;
    name?: string;
    value?: string;
    checked?: boolean;
    dataset?: Record<string, string>;
    parentElement?: MockElement | null;
  } = {},
): MockElement {
  const listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  const el: MockElement = {
    tagName: tagName.toUpperCase(),
    type: attrs.type || "",
    name: attrs.name || "",
    value: attrs.value || "",
    checked: Boolean(attrs.checked),
    title: "",
    textContent: "",
    dataset: { ...(attrs.dataset || {}) },
    parentElement: attrs.parentElement || null,
    addEventListener(event, handler) {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
    },
    dispatch(event, eventObj = {}) {
      const payload: Record<string, unknown> = {
        target: el,
        defaultPrevented: false,
        preventDefault() {
          payload.defaultPrevented = true;
        },
        ...eventObj,
      };
      for (const handler of listeners.get(event) || []) {
        handler(payload);
      }
      return payload;
    },
    closest(selector) {
      if (selector === "label" && el.parentElement?.tagName === "LABEL") {
        return el.parentElement;
      }
      return null;
    },
  };
  return el;
}

function createMockPopupDom() {
  const titleEl = createMockElement("h1");
  const versionEl = createMockElement("span", { dataset: { state: "hidden" } });
  const statusEl = createMockElement("output", { dataset: { state: "idle", tone: "info" } });
  const endpointBadgeEl = createMockElement("span", { dataset: { configured: "false" } });
  const downloadHintEl = createMockElement("p");
  const previewHintEl = createMockElement("p");
  const themeHintEl = createMockElement("p");
  const clearBtn = createMockElement("button", { type: "button" });

  const checkboxNames = [
    "renameFeatureEnabled",
    "alwaysConvertKeyToPdf",
    "keepOriginalKeyOnFail",
    "multiPreviewEnabled",
    "pdfPreviewEnabled",
    "noticeHideEnabled",
    "threadBulkReadEnabled",
    "newsBulkReadEnabled",
    "homeDeadlineWidgetEnabled",
    "homeStatusDirectLinkEnabled",
    "homeTimetableEnhancementEnabled",
    "homeUnreadSummaryEnabled",
    "reportDraftAutoSaveEnabled",
    "reportCharCountEnabled",
    "reportDropRenameEnabled",
    "contentNavEnabled",
    "bulkMaterialDownloadEnabled",
    "textPreviewEnabled",
    "autoLinkUrlsEnabled",
  ];
  const checkboxes = new Map<string, MockElement>();
  for (const name of checkboxNames) {
    checkboxes.set(name, createMockElement("input", { type: "checkbox", name }));
  }

  const endpointInput = createMockElement("input", {
    type: "url",
    name: "converterEndpointUrl",
    value: "",
  });

  const downloadRadios = ["background-tab", "silent", "default"].map((value) => {
    const label = createMockElement("label");
    return createMockElement("input", {
      type: "radio",
      name: "downloadOpenMode",
      value,
      parentElement: label,
    });
  });

  const previewRadios = ["tab", "popup"].map((value) => {
    const label = createMockElement("label");
    return createMockElement("input", {
      type: "radio",
      name: "previewOpenMode",
      value,
      parentElement: label,
    });
  });

  const themeRadios = ["light", "dark", "system"].map((value) => {
    const label = createMockElement("label");
    return createMockElement("input", {
      type: "radio",
      name: "themeMode",
      value,
      parentElement: label,
    });
  });

  const dependents = [
    createMockElement("label", {
      dataset: { dependsOn: "alwaysConvertKeyToPdf", dependencyState: "active" },
    }),
    createMockElement("details", {
      dataset: { dependsOn: "alwaysConvertKeyToPdf", dependencyState: "active" },
    }),
  ];

  const form = createMockElement("form");
  form.elements = {
    namedItem(name) {
      if (name === "converterEndpointUrl") return endpointInput;
      return checkboxes.get(name) || null;
    },
  };
  form.querySelector = (selector) => {
    if (selector === '[data-action="clear-url"]') return clearBtn;
    if (selector === '[data-field="endpoint-badge"]') return endpointBadgeEl;
    if (selector === '[data-mode-hint="downloadOpenMode"]') return downloadHintEl;
    if (selector === '[data-mode-hint="previewOpenMode"]') return previewHintEl;
    if (selector === '[data-mode-hint="themeMode"]') return themeHintEl;
    if (selector === 'input[name="downloadOpenMode"]:checked') {
      return downloadRadios.find((r) => r.checked) || null;
    }
    if (selector === 'input[name="previewOpenMode"]:checked') {
      return previewRadios.find((r) => r.checked) || null;
    }
    if (selector === 'input[name="themeMode"]:checked') {
      return themeRadios.find((r) => r.checked) || null;
    }
    return null;
  };
  form.querySelectorAll = (selector) => {
    if (selector === 'input[name="downloadOpenMode"]') return downloadRadios;
    if (selector === 'input[name="previewOpenMode"]') return previewRadios;
    if (selector === 'input[name="themeMode"]') return themeRadios;
    if (selector === "[data-depends-on]") return dependents;
    return [];
  };

  const doc = {
    querySelector(selector: string) {
      if (selector === '[data-field="title"]') return titleEl;
      if (selector === '[data-field="version"]') return versionEl;
      if (selector === '[data-field="status"]') return statusEl;
      if (selector === '[data-field="endpoint-badge"]') return endpointBadgeEl;
      if (selector === '[data-form="settings"]') return form;
      return null;
    },
  } as unknown as Document;

  return {
    doc,
    form,
    titleEl,
    versionEl,
    statusEl,
    endpointBadgeEl,
    downloadHintEl,
    previewHintEl,
    themeHintEl,
    clearBtn,
    checkboxes,
    endpointInput,
    downloadRadios,
    previewRadios,
    themeRadios,
    dependents,
  };
}

async function withMockedPopupEnv(
  initialSettings: Partial<UserSettings>,
  fn: (ctx: {
    dom: ReturnType<typeof createMockPopupDom>;
    controller: PopupController;
    storageState: Record<string, unknown>;
    savedSnapshots: Partial<UserSettings>[];
  }) => Promise<void> | void,
): Promise<void> {
  const origBrowser = globalThis.browser;
  const origChrome = globalThis.chrome;
  const origFetch = globalThis.fetch;
  const prevCached = ConfigLoader.cachedConfig;

  const settingsKey = CONFIG.storageKeys.settings;
  const storageState: Record<string, unknown> = {
    [settingsKey]: { ...initialSettings },
  };
  const savedSnapshots: Partial<UserSettings>[] = [];

  ConfigLoader.cachedConfig = null;
  globalThis.browser = undefined;
  globalThis.chrome = {
    runtime: {
      getURL: (path) => `chrome-extension://test-popup/${path}`,
      getManifest: () => ({ version: MANIFEST.version }),
    },
    storage: {
      local: {
        get: (key, cb) => {
          if (typeof key === "string") cb?.({ [key]: storageState[key] });
          else cb?.({});
        },
        set: (items, cb) => {
          Object.assign(storageState, items);
          savedSnapshots.push(structuredClone(items[settingsKey] as Partial<UserSettings>));
          cb?.();
        },
      },
    },
  };
  globalThis.fetch = Object.assign(
    () =>
      Promise.resolve(
        new Response(JSON.stringify(CONFIG), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    { preconnect: () => {} },
  ) as unknown as typeof fetch;

  const dom = createMockPopupDom();
  const controller = new PopupController({ documentRef: dom.doc, statusDurationMs: 0 });
  try {
    await controller.init();
    await fn({ dom, controller, storageState, savedSnapshots });
  } finally {
    controller.destroy();
    ConfigLoader.cachedConfig = prevCached;
    globalThis.browser = origBrowser;
    globalThis.chrome = origChrome;
    globalThis.fetch = origFetch;
  }
}

test("PopupController: 初期表示で全23設定・バージョンバッジ・ヒント・従属状態・エンドポイント状態を反映する", async () => {
  await withMockedPopupEnv(
    {
      renameFeatureEnabled: false,
      alwaysConvertKeyToPdf: false,
      keepOriginalKeyOnFail: true,
      multiPreviewEnabled: false,
      previewOpenMode: "popup",
      pdfPreviewEnabled: false,
      downloadOpenMode: "silent",
      noticeHideEnabled: false,
      threadBulkReadEnabled: true,
      newsBulkReadEnabled: false,
      converterEndpointUrl: "http://127.0.0.1:8787/convert",
      homeDeadlineWidgetEnabled: false,
      homeStatusDirectLinkEnabled: true,
      homeTimetableEnhancementEnabled: false,
      homeUnreadSummaryEnabled: true,
      reportDraftAutoSaveEnabled: false,
      reportCharCountEnabled: true,
      reportDropRenameEnabled: false,
      contentNavEnabled: true,
      bulkMaterialDownloadEnabled: false,
      textPreviewEnabled: true,
      autoLinkUrlsEnabled: false,
      themeMode: "system",
    },
    ({ dom }) => {
      assert.equal(dom.titleEl.textContent, CONFIG.popup?.title);
      assert.equal(dom.versionEl.textContent, `v${MANIFEST.version}`);
      assert.equal(dom.versionEl.dataset.state, "visible");

      assert.equal(dom.checkboxes.get("renameFeatureEnabled")?.checked, false);
      assert.equal(dom.checkboxes.get("alwaysConvertKeyToPdf")?.checked, false);
      assert.equal(dom.checkboxes.get("keepOriginalKeyOnFail")?.checked, true);
      assert.equal(dom.checkboxes.get("multiPreviewEnabled")?.checked, false);
      assert.equal(dom.checkboxes.get("pdfPreviewEnabled")?.checked, false);
      assert.equal(dom.checkboxes.get("noticeHideEnabled")?.checked, false);
      assert.equal(dom.checkboxes.get("threadBulkReadEnabled")?.checked, true);
      assert.equal(dom.checkboxes.get("newsBulkReadEnabled")?.checked, false);
      assert.equal(dom.checkboxes.get("homeDeadlineWidgetEnabled")?.checked, false);
      assert.equal(dom.checkboxes.get("homeStatusDirectLinkEnabled")?.checked, true);
      assert.equal(dom.checkboxes.get("homeTimetableEnhancementEnabled")?.checked, false);
      assert.equal(dom.checkboxes.get("homeUnreadSummaryEnabled")?.checked, true);
      assert.equal(dom.checkboxes.get("reportDraftAutoSaveEnabled")?.checked, false);
      assert.equal(dom.checkboxes.get("reportCharCountEnabled")?.checked, true);
      assert.equal(dom.checkboxes.get("reportDropRenameEnabled")?.checked, false);
      assert.equal(dom.checkboxes.get("contentNavEnabled")?.checked, true);
      assert.equal(dom.checkboxes.get("bulkMaterialDownloadEnabled")?.checked, false);
      assert.equal(dom.checkboxes.get("textPreviewEnabled")?.checked, true);
      assert.equal(dom.checkboxes.get("autoLinkUrlsEnabled")?.checked, false);

      assert.equal(dom.downloadRadios.find((r) => r.value === "silent")?.checked, true);
      assert.equal(dom.previewRadios.find((r) => r.value === "popup")?.checked, true);
      assert.equal(dom.themeRadios.find((r) => r.value === "system")?.checked, true);
      assert.equal(dom.endpointInput.value, "http://127.0.0.1:8787/convert");

      assert.equal(
        dom.downloadHintEl.textContent,
        CONFIG.popup?.modeHints?.downloadOpenMode?.silent,
      );
      assert.equal(dom.previewHintEl.textContent, CONFIG.popup?.modeHints?.previewOpenMode?.popup);
      assert.equal(dom.themeHintEl.textContent, CONFIG.popup?.modeHints?.themeMode?.system);
      for (const radio of dom.downloadRadios) {
        assert.equal(
          radio.parentElement?.title,
          CONFIG.popup?.modeHints?.downloadOpenMode?.[radio.value],
        );
      }

      for (const dep of dom.dependents) {
        assert.equal(dep.dataset.dependencyState, "inactive");
      }
      assert.equal(dom.endpointBadgeEl.dataset.configured, "true");
      assert.equal(dom.endpointBadgeEl.textContent, CONFIG.popup?.endpointConfiguredLabel);
    },
  );
});

test("PopupController: モード切替と親トグル変更でヒント・従属状態・永続化が連動する", async () => {
  await withMockedPopupEnv({}, async ({ dom, savedSnapshots }) => {
    assert.equal(dom.endpointBadgeEl.dataset.configured, "false");
    assert.equal(dom.endpointBadgeEl.textContent, CONFIG.popup?.endpointUnconfiguredLabel);
    for (const dep of dom.dependents) {
      assert.equal(dep.dataset.dependencyState, "active");
    }

    for (const r of dom.downloadRadios) {
      r.checked = r.value === "default";
    }
    dom.form.dispatch("change", { target: dom.downloadRadios[2] });
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(
      dom.downloadHintEl.textContent,
      CONFIG.popup?.modeHints?.downloadOpenMode?.default,
    );
    assert.equal(savedSnapshots.at(-1)?.downloadOpenMode, "default");

    for (const r of dom.previewRadios) {
      r.checked = r.value === "popup";
    }
    dom.form.dispatch("change", { target: dom.previewRadios[1] });
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(dom.previewHintEl.textContent, CONFIG.popup?.modeHints?.previewOpenMode?.popup);
    assert.equal(savedSnapshots.at(-1)?.previewOpenMode, "popup");

    for (const r of dom.themeRadios) {
      r.checked = r.value === "dark";
    }
    dom.form.dispatch("change", { target: dom.themeRadios[1] });
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(dom.themeHintEl.textContent, CONFIG.popup?.modeHints?.themeMode?.dark);
    assert.equal(savedSnapshots.at(-1)?.themeMode, "dark");

    const keyPdf = dom.checkboxes.get("alwaysConvertKeyToPdf");
    assert.ok(keyPdf);
    keyPdf.checked = false;
    dom.form.dispatch("change", { target: keyPdf });
    await new Promise((resolve) => setTimeout(resolve, 10));

    for (const dep of dom.dependents) {
      assert.equal(dep.dataset.dependencyState, "inactive");
    }
    assert.equal(dom.checkboxes.get("keepOriginalKeyOnFail")?.checked, true);
    assert.equal(savedSnapshots.at(-1)?.alwaysConvertKeyToPdf, false);
  });
});

test("PopupController: エンドポイント URL の保存・検証エラー・クリアでバッジと状態表示を更新する", async () => {
  await withMockedPopupEnv({}, async ({ dom, savedSnapshots }) => {
    dom.endpointInput.value = "ftp://example.com/convert";
    dom.form.dispatch("submit");
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(savedSnapshots.length, 0);
    assert.equal(dom.endpointBadgeEl.dataset.configured, "false");
    assert.equal(dom.statusEl.dataset.tone, "error");
    assert.equal(dom.statusEl.dataset.state, "visible");
    assert.equal(dom.statusEl.textContent, CONFIG.popup?.invalidUrlStatus);

    dom.endpointInput.value = "https://converter.example.jp/convert";
    dom.form.dispatch("submit");
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(savedSnapshots.length, 1);
    assert.equal(savedSnapshots[0]?.converterEndpointUrl, "https://converter.example.jp/convert");
    assert.equal(dom.endpointBadgeEl.dataset.configured, "true");
    assert.equal(dom.endpointBadgeEl.textContent, CONFIG.popup?.endpointConfiguredLabel);
    assert.equal(dom.statusEl.dataset.tone, "info");
    assert.equal(dom.statusEl.textContent, CONFIG.popup?.savedStatus);

    dom.clearBtn.dispatch("click");
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(savedSnapshots.length, 2);
    assert.equal(savedSnapshots[1]?.converterEndpointUrl, "");
    assert.equal(dom.endpointBadgeEl.dataset.configured, "false");
    assert.equal(dom.endpointBadgeEl.textContent, CONFIG.popup?.endpointUnconfiguredLabel);
    assert.equal(dom.statusEl.textContent, CONFIG.popup?.clearedStatus);
  });
});

test("popup.html / popup.css: 全23設定の配置順序・セマンティック構造・規約遵守を維持する", () => {
  const requiredNames = [
    "downloadOpenMode",
    "previewOpenMode",
    "multiPreviewEnabled",
    "pdfPreviewEnabled",
    "textPreviewEnabled",
    "contentNavEnabled",
    "bulkMaterialDownloadEnabled",
    "autoLinkUrlsEnabled",
    "alwaysConvertKeyToPdf",
    "keepOriginalKeyOnFail",
    "converterEndpointUrl",
    "noticeHideEnabled",
    "threadBulkReadEnabled",
    "newsBulkReadEnabled",
    "homeDeadlineWidgetEnabled",
    "homeStatusDirectLinkEnabled",
    "homeTimetableEnhancementEnabled",
    "homeUnreadSummaryEnabled",
    "renameFeatureEnabled",
    "reportDraftAutoSaveEnabled",
    "reportCharCountEnabled",
    "reportDropRenameEnabled",
    "themeMode",
  ];
  for (const name of requiredNames) {
    assert.ok(
      POPUP_HTML.includes(`name="${name}"`),
      `popup.html に name="${name}" が存在する必要があります`,
    );
  }

  const idxDownload = POPUP_HTML.indexOf('name="downloadOpenMode"');
  const idxPreview = POPUP_HTML.indexOf('name="previewOpenMode"');
  const idxKey = POPUP_HTML.indexOf('name="alwaysConvertKeyToPdf"');
  const idxNotice = POPUP_HTML.indexOf('name="noticeHideEnabled"');
  const idxRename = POPUP_HTML.indexOf('name="renameFeatureEnabled"');
  assert.ok(idxDownload < idxKey && idxPreview < idxKey);
  assert.ok(idxKey < idxNotice && idxNotice < idxRename);

  assert.equal(/<div\b/i.test(POPUP_HTML), false, "popup.html に <div> を含めないでください");
  assert.equal(
    POPUP_HTML.includes('data-field="subtitle"'),
    false,
    "popup.html にサブタイトル要素を残さないでください",
  );
  assert.equal(
    POPUP_HTML.includes("card-tag"),
    false,
    "popup.html に card-tag バッジを残さないでください",
  );

  // 単一のバンドル済み popup.js を読み込むこと
  assert.ok(POPUP_HTML.includes('<script src="popup.js"></script>'));
  assert.equal(POPUP_HTML.includes("../shared/"), false);

  const cssWithoutComments = POPUP_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  const selectorBlocks = cssWithoutComments.replace(/\{[^{}]*\}/g, "\n");
  assert.equal(
    /#[a-zA-Z_-]/.test(selectorBlocks),
    false,
    "popup.css のセレクタに #id を使用しないでください",
  );
});
