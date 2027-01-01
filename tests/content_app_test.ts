import { test } from "bun:test";
import assert from "node:assert/strict";
import { type ContentAppDeps, ManabaContentApp } from "../src/content.ts";
import type { UserSettings } from "../src/types/config.ts";
import type { WebExtensionStorageChange } from "../src/types/webextension.ts";

test("ManabaContentApp.start: 3段階並列パイプラインで noticeHider → クリック横取り/.key → DOM 依存機能の順に起動する", async () => {
  const events: string[] = [];
  const docListeners = new Map<string, () => void>();
  let storageChangedListener:
    | ((changes: Record<string, WebExtensionStorageChange>, areaName: string) => void)
    | null = null;
  let resolveUiInit: (() => void) | undefined;
  const captured: {
    renamer: Partial<UserSettings> | null;
    thread: Partial<UserSettings> | null;
    news: Partial<UserSettings> | null;
    textPreview: Partial<UserSettings> | null;
    home: Partial<UserSettings> | null;
    autoLinker: Partial<UserSettings> | null;
  } = {
    renamer: null,
    thread: null,
    news: null,
    textPreview: null,
    home: null,
    autoLinker: null,
  };
  let resolvedThemeValue: "light" | "dark" = "light";

  const mockDoc = {
    readyState: "loading",
    documentElement: { dataset: {} as Record<string, string> },
    addEventListener(type: string, fn: () => void) {
      docListeners.set(type, fn);
    },
    removeEventListener(type: string, fn: () => void) {
      if (docListeners.get(type) === fn) docListeners.delete(type);
    },
  } as unknown as Document;

  const deps: Partial<ContentAppDeps> = {
    ConfigLoader: {
      load: () =>
        Promise.resolve({
          defaults: { noticeHideEnabled: true, alwaysConvertKeyToPdf: true, themeMode: "light" },
          storageKeys: {
            settings: "manabaExtSettings",
            pendingRename: "manabaExtPendingRename",
            hiddenNotices: "manabaExtHiddenNotices",
          },
          ui: {},
        }),
      getSettings: () =>
        Promise.resolve({
          noticeHideEnabled: true,
          themeMode: "dark",
        } as UserSettings),
    },
    UiManager: class {
      init() {
        events.push("ui.init.start");
        return new Promise<void>((resolve) => {
          resolveUiInit = () => {
            events.push("ui.init.done");
            resolve();
          };
        });
      }
      showFormattedToast() {}
    },
    ManabaThemeManager: class {
      config = null;
      applyCachedSync() {
        events.push("themeManager.applyCachedSync");
      }
      init(settings: Partial<UserSettings>) {
        resolvedThemeValue = settings.themeMode === "dark" ? "dark" : "light";
        events.push("themeManager.init");
      }
      updateSettings(settings: Partial<UserSettings>) {
        resolvedThemeValue = settings.themeMode === "dark" ? "dark" : "light";
      }
      getResolvedTheme(): "light" | "dark" {
        return resolvedThemeValue;
      }
    },
    ManabaNoticeHider: class {
      init() {
        events.push("noticeHider.init");
        return Promise.resolve();
      }
      updateSettings() {}
    },
    ManabaPreviewManager: class {
      init() {
        events.push("previewManager.init");
      }
      updateSettings() {}
    },
    ManabaKeyDownloader: class {
      init() {
        events.push("keyDownloader.init");
      }
      updateSettings() {}
    },
    ManabaDownloadManager: class {
      init() {
        events.push("downloadManager.init");
      }
      updateSettings() {}
    },
    ManabaFileRenamer: class {
      init(settings: Partial<UserSettings>) {
        captured.renamer = settings;
        events.push("renamer.init");
        return Promise.resolve();
      }
      updateSettings() {}
    },
    ManabaHomeDashboard: class {
      init(settings: Partial<UserSettings>) {
        captured.home = settings;
        events.push("homeDashboard.init");
        return Promise.resolve();
      }
      updateSettings(settings: Partial<UserSettings>) {
        captured.home = settings;
      }
    },
    ManabaReportEditorHelper: class {
      init() {
        events.push("reportEditorHelper.init");
        return Promise.resolve();
      }
      updateSettings() {}
    },
    ManabaReportDropHelper: class {
      init() {
        events.push("reportDropHelper.init");
      }
      updateSettings() {}
    },
    ManabaContentNavigator: class {
      init() {
        events.push("contentNavigator.init");
        return Promise.resolve();
      }
      updateSettings() {}
    },
    ManabaMaterialBulkDownloader: class {
      init() {
        events.push("materialBulkDownloader.init");
      }
      updateSettings() {}
    },
    ManabaTextPreviewManager: class {
      init(settings: Partial<UserSettings>) {
        captured.textPreview = settings;
        events.push("textPreviewManager.init");
      }
      updateSettings(settings: Partial<UserSettings>) {
        captured.textPreview = settings;
      }
    },
    ManabaAutoLinker: class {
      init(settings: Partial<UserSettings>) {
        captured.autoLinker = settings;
        events.push("autoLinker.init");
      }
      updateSettings(settings: Partial<UserSettings>) {
        captured.autoLinker = settings;
      }
    },
    ManabaThreadReader: class {
      init(settings: Partial<UserSettings>) {
        captured.thread = settings;
        events.push("threadReader.init");
      }
      updateSettings() {}
    },
    ManabaNewsReader: class {
      init(settings: Partial<UserSettings>) {
        captured.news = settings;
        events.push("newsReader.init");
      }
      updateSettings() {}
    },
  };

  const origBrowser = globalThis.browser;
  const origChrome = globalThis.chrome;
  try {
    globalThis.browser = undefined;
    globalThis.chrome = {
      runtime: { onMessage: { addListener: () => {} } },
      storage: {
        onChanged: {
          addListener: (fn) => {
            storageChangedListener = fn;
          },
        },
      },
    };

    const app = new ManabaContentApp({ documentRef: mockDoc, deps });
    const startPromise = app.start();
    await new Promise((r) => setTimeout(r, 10));

    // Stage 0 & 1: ui.init() 完了前にテーマ同期適用・themeManager.init・noticeHider.init が開始される
    assert.deepEqual(events, [
      "themeManager.applyCachedSync",
      "ui.init.start",
      "themeManager.init",
      "noticeHider.init",
    ]);

    // Stage 2: ui.init() 完了後、DOMContentLoaded 前に preview / key / download が開始される
    resolveUiInit?.();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(events, [
      "themeManager.applyCachedSync",
      "ui.init.start",
      "themeManager.init",
      "noticeHider.init",
      "ui.init.done",
      "previewManager.init",
      "keyDownloader.init",
      "downloadManager.init",
    ]);

    // Stage 3 開始前の設定変更も最新値として Stage 3 モジュールへ渡される
    const notifyStorageChange = storageChangedListener as
      | ((changes: Record<string, WebExtensionStorageChange>, areaName: string) => void)
      | null;
    notifyStorageChange?.(
      { manabaExtSettings: { newValue: { noticeHideEnabled: false, themeMode: "light" } } },
      "local",
    );

    (mockDoc as unknown as { readyState: string }).readyState = "interactive";
    docListeners.get("DOMContentLoaded")?.();
    await startPromise;

    assert.deepEqual(events, [
      "themeManager.applyCachedSync",
      "ui.init.start",
      "themeManager.init",
      "noticeHider.init",
      "ui.init.done",
      "previewManager.init",
      "keyDownloader.init",
      "downloadManager.init",
      "renamer.init",
      "homeDashboard.init",
      "reportEditorHelper.init",
      "reportDropHelper.init",
      "contentNavigator.init",
      "materialBulkDownloader.init",
      "textPreviewManager.init",
      "autoLinker.init",
      "threadReader.init",
      "newsReader.init",
    ]);
    assert.equal(captured.renamer?.noticeHideEnabled, false);
    assert.equal(captured.home?.noticeHideEnabled, false);
    assert.equal(captured.textPreview?.textPreviewTheme, "light");
    assert.equal(captured.autoLinker?.noticeHideEnabled, false);
    assert.equal(captured.thread?.noticeHideEnabled, false);
    assert.equal(captured.news?.noticeHideEnabled, false);

    // 起動後のテーマ変更が textPreviewManager へ解決済みテーマとして伝播する
    notifyStorageChange?.({ manabaExtSettings: { newValue: { themeMode: "dark" } } }, "local");
    assert.equal(captured.textPreview?.textPreviewTheme, "dark");
  } finally {
    globalThis.browser = origBrowser;
    globalThis.chrome = origChrome;
  }
});

test("ManabaContentApp.start: 初期化失敗時に通知バッジの先行非表示を強制解除する", async () => {
  const docEl = { dataset: {} as Record<string, string> };
  const mockDoc = {
    readyState: "loading",
    documentElement: docEl,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as Document;

  const app = new ManabaContentApp({
    documentRef: mockDoc,
    deps: {
      ConfigLoader: {
        load: () => Promise.reject(new Error("config load failed")),
        getSettings: () => Promise.resolve({} as UserSettings),
      },
    },
  });
  await assert.rejects(() => app.start(), /config load failed/);
  assert.equal(docEl.dataset.manabaExtNoticeReady, "true");
});
