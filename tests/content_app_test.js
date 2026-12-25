import assert from "node:assert/strict";

globalThis.__MANABA_EXT_TEST__ = true;
await import("../source_code/shared/browser_api.js");
await import("../source_code/content.js");

const root = globalThis.ManabaExt;
const { ManabaContentApp } = root;

function withPatchedModules(patches, fn) {
  const originals = new Map();
  const origBrowser = globalThis.browser;
  const origChrome = globalThis.chrome;
  for (const [key, val] of Object.entries(patches)) {
    originals.set(key, root[key]);
    root[key] = val;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, val] of originals.entries()) {
        root[key] = val;
      }
      globalThis.browser = origBrowser;
      globalThis.chrome = origChrome;
    });
}

Deno.test("ManabaContentApp.start: 3段階並列パイプラインで noticeHider → クリック横取り/.key → DOM 依存機能の順に起動する", async () => {
  const events = [];
  const docListeners = new Map();
  let storageChangedListener = null;
  let resolveUiInit;
  let latestRenamerSettings = null;
  let latestThreadSettings = null;
  let latestNewsSettings = null;
  let latestTextPreviewSettings = null;
  let latestHomeSettings = null;
  let latestAutoLinkerSettings = null;
  let resolvedThemeValue = "light";

  const mockDoc = {
    readyState: "loading",
    documentElement: { dataset: {} },
    addEventListener(type, fn) {
      docListeners.set(type, fn);
    },
    removeEventListener(type, fn) {
      if (docListeners.get(type) === fn) docListeners.delete(type);
    },
  };

  await withPatchedModules(
    {
      ConfigLoader: {
        load: () =>
          Promise.resolve({
            defaults: { noticeHideEnabled: true, alwaysConvertKeyToPdf: true, themeMode: "light" },
            storageKeys: { settings: "manabaExtSettings" },
            ui: {},
          }),
        getSettings: () => Promise.resolve({ noticeHideEnabled: true, themeMode: "dark" }),
      },
      UiManager: class {
        init() {
          events.push("ui.init.start");
          return new Promise((resolve) => {
            resolveUiInit = () => {
              events.push("ui.init.done");
              resolve();
            };
          });
        }
      },
      ManabaThemeManager: class {
        applyCachedSync() {
          events.push("themeManager.applyCachedSync");
        }
        init(settings) {
          resolvedThemeValue = settings.themeMode === "dark" ? "dark" : "light";
          events.push("themeManager.init");
        }
        updateSettings(settings) {
          resolvedThemeValue = settings.themeMode === "dark" ? "dark" : "light";
        }
        getResolvedTheme() {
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
        init(settings) {
          latestRenamerSettings = settings;
          events.push("renamer.init");
          return Promise.resolve();
        }
        updateSettings() {}
      },
      ManabaHomeDashboard: class {
        init(settings) {
          latestHomeSettings = settings;
          events.push("homeDashboard.init");
          return Promise.resolve();
        }
        updateSettings(settings) {
          latestHomeSettings = settings;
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
        init(settings) {
          latestTextPreviewSettings = settings;
          events.push("textPreviewManager.init");
        }
        updateSettings(settings) {
          latestTextPreviewSettings = settings;
        }
      },
      ManabaAutoLinker: class {
        init(settings) {
          latestAutoLinkerSettings = settings;
          events.push("autoLinker.init");
        }
        updateSettings(settings) {
          latestAutoLinkerSettings = settings;
        }
      },
      ManabaThreadReader: class {
        init(settings) {
          latestThreadSettings = settings;
          events.push("threadReader.init");
        }
        updateSettings() {}
      },
      ManabaNewsReader: class {
        init(settings) {
          latestNewsSettings = settings;
          events.push("newsReader.init");
        }
        updateSettings() {}
      },
    },
    async () => {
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

      const app = new ManabaContentApp({ documentRef: mockDoc });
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
      resolveUiInit();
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
      storageChangedListener?.(
        { manabaExtSettings: { newValue: { noticeHideEnabled: false, themeMode: "light" } } },
        "local",
      );

      mockDoc.readyState = "interactive";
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
      assert.equal(latestRenamerSettings.noticeHideEnabled, false);
      assert.equal(latestHomeSettings.noticeHideEnabled, false);
      assert.equal(latestTextPreviewSettings.textPreviewTheme, "light");
      assert.equal(latestAutoLinkerSettings.noticeHideEnabled, false);
      assert.equal(latestThreadSettings.noticeHideEnabled, false);
      assert.equal(latestNewsSettings.noticeHideEnabled, false);

      // 起動後のテーマ変更が textPreviewManager へ解決済みテーマとして伝播する
      storageChangedListener?.(
        { manabaExtSettings: { newValue: { themeMode: "dark" } } },
        "local",
      );
      assert.equal(latestTextPreviewSettings.textPreviewTheme, "dark");
    },
  );
});

Deno.test("ManabaContentApp.start: 初期化失敗時に通知バッジの先行非表示を強制解除する", async () => {
  const docEl = { dataset: {} };
  const mockDoc = {
    readyState: "loading",
    documentElement: docEl,
    addEventListener() {},
    removeEventListener() {},
  };

  await withPatchedModules(
    {
      ConfigLoader: {
        load: () => Promise.reject(new Error("config load failed")),
        getSettings: () => Promise.resolve({}),
      },
    },
    async () => {
      const app = new ManabaContentApp({ documentRef: mockDoc });
      await assert.rejects(() => app.start(), /config load failed/);
      assert.equal(docEl.dataset.manabaExtNoticeReady, "true");
    },
  );
});
