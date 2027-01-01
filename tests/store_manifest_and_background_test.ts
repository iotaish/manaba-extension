import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { buildExtension } from "../scripts/build.ts";
import { buildChromiumManifest, generateBackgroundSw } from "../scripts/store_manifest.ts";
import { ManabaBackgroundService } from "../src/background.ts";
import type { ExtensionConfig, ExtensionManifest } from "../src/types/config.ts";
import type { WebExtensionDownloadItem } from "../src/types/webextension.ts";

test("buildChromiumManifest: Chrome/Edge MV3 向けに service_worker 構成へ変換し gecko 設定を除外する", async () => {
  const manifestUrl = new URL("../src/manifest.json", import.meta.url);
  const firefoxManifest = JSON.parse(await readFile(manifestUrl, "utf8")) as ExtensionManifest;
  const chromiumManifest = buildChromiumManifest(firefoxManifest);

  assert.equal(chromiumManifest.manifest_version, 3);
  assert.equal("browser_specific_settings" in chromiumManifest, false);
  assert.equal(
    firefoxManifest.browser_specific_settings?.gecko?.update_url,
    "https://raw.githubusercontent.com/iotaish/manaba-extension/main/updates.json",
  );
  assert.equal("scripts" in (chromiumManifest.background ?? {}), false);
  assert.equal(chromiumManifest.background?.service_worker, "background_sw.js");
  assert.equal(chromiumManifest.version, firefoxManifest.version);

  const swText = generateBackgroundSw(firefoxManifest);
  const imported = Array.from(swText.matchAll(/"([^"]+\.js)"/g), (m) => m[1]);
  assert.deepEqual(imported, firefoxManifest.background?.scripts);
});

test("manifest.json: gecko.update_url がリポジトリ直下の updates.json を指す", async () => {
  const manifestUrl = new URL("../src/manifest.json", import.meta.url);
  const manifest = JSON.parse(await readFile(manifestUrl, "utf8")) as ExtensionManifest;
  const updateUrl = manifest.browser_specific_settings?.gecko?.update_url;

  assert.equal(typeof updateUrl, "string");
  assert.ok(updateUrl);
  const parsed = new URL(updateUrl);
  assert.equal(parsed.hostname, "raw.githubusercontent.com");
  assert.equal(parsed.pathname, "/iotaish/manaba-extension/main/updates.json");
});

test("updates.json: addon ID と manifest.version に対応する .xpi リリース URL エントリを含む", async () => {
  const manifestUrl = new URL("../src/manifest.json", import.meta.url);
  const manifest = JSON.parse(await readFile(manifestUrl, "utf8")) as ExtensionManifest;
  const updatesUrl = new URL("../updates.json", import.meta.url);
  const updates = JSON.parse(await readFile(updatesUrl, "utf8")) as {
    addons?: Record<string, { updates?: Array<{ version: string; update_link: string }> }>;
  };

  const addonId = manifest.browser_specific_settings?.gecko?.id;
  assert.ok(addonId);
  const addonEntry = updates.addons?.[addonId];
  assert.ok(addonEntry, `updates.json に addons["${addonId}"] が必要です`);
  assert.ok(Array.isArray(addonEntry.updates), "addons 配下に updates 配列が必要です");

  const version = manifest.version;
  const entry = addonEntry.updates.find((u) => u.version === version);
  assert.ok(entry, `updates.json に version ${version} のエントリが必要です`);
  assert.match(
    entry.update_link,
    /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/v[^/]+\/[^/]+\.xpi$/,
  );

  const tag = /^\d+\.\d+$/.test(version) ? `v${version}.0` : `v${version}`;
  const file = `v${version.replaceAll(".", "_")}.xpi`;
  assert.ok(
    entry.update_link.includes(`/releases/download/${tag}/${file}`),
    `update_link は ${tag}/${file} を指すべきです: ${entry.update_link}`,
  );
});

test("scripts/build.ts: dist/firefox と dist/chromium に IIFE バンドルと整合したマニフェストを生成する", async () => {
  const { firefoxDir, chromiumDir, manifest } = await buildExtension();

  for (const rel of [
    "manifest.json",
    "config.json",
    "background.js",
    "content.js",
    "popup/popup.html",
    "popup/popup.css",
    "popup/popup.js",
    "content/content.css",
    "content/ui.html",
    "vendor/key2pdf.bundle.js",
  ]) {
    const ffStat = await stat(join(firefoxDir, rel));
    const crStat = await stat(join(chromiumDir, rel));
    assert.equal(ffStat.isFile(), true, `dist/firefox/${rel} must exist`);
    assert.equal(crStat.isFile(), true, `dist/chromium/${rel} must exist`);
  }

  const crSw = await readFile(join(chromiumDir, "background_sw.js"), "utf8");
  const imported = Array.from(crSw.matchAll(/"([^"]+\.js)"/g), (m) => m[1]);
  assert.deepEqual(imported, manifest.background?.scripts);

  for (const bundleRel of ["background.js", "content.js", "popup/popup.js"]) {
    const code = await readFile(join(firefoxDir, bundleRel), "utf8");
    assert.equal(
      /^export\s+/m.test(code),
      false,
      `${bundleRel} must be bundled as IIFE without top-level export statements`,
    );
  }
});

test("ManabaBackgroundService: 依存モジュール欠落なく初期化・リスナー登録できる", () => {
  let installedListener: (() => void) | null = null;
  let messageListener:
    | ((
        message: Record<string, unknown>,
        sender: Record<string, unknown>,
        sendResponse: (response: unknown) => void,
      ) => boolean | undefined)
    | null = null;
  let headersListener: ((details: { url: string }) => void) | null = null;
  let downloadCreatedListener: ((item: WebExtensionDownloadItem) => void) | null = null;

  const origBrowser = globalThis.browser;
  const origChrome = globalThis.chrome;
  globalThis.browser = undefined;
  globalThis.chrome = {
    runtime: {
      onInstalled: {
        addListener: (fn) => {
          installedListener = fn;
        },
      },
      onMessage: {
        addListener: (fn) => {
          messageListener = fn;
        },
      },
    },
    webRequest: {
      onHeadersReceived: {
        addListener: (fn) => {
          headersListener = fn;
        },
      },
    },
    downloads: {
      onCreated: {
        addListener: (fn) => {
          downloadCreatedListener = fn;
        },
      },
      onChanged: { addListener: () => {} },
    },
  };

  try {
    const service = new ManabaBackgroundService();
    service.init();
    assert.equal(typeof installedListener, "function");
    assert.equal(typeof messageListener, "function");
    assert.equal(typeof headersListener, "function");
    assert.equal(typeof downloadCreatedListener, "function");
  } finally {
    globalThis.browser = origBrowser;
    globalThis.chrome = origChrome;
  }
});

interface MockBackgroundCalls {
  canceled: number[];
  erased: Array<{ id: number }>;
  downloaded: Array<Record<string, unknown>>;
  fetched: string[];
  tabMessages: Array<{ tabId: number; payload: Record<string, unknown> }>;
  createdTabs: Array<Record<string, unknown>>;
  onTabRemoved?: (tabId: number) => void;
}

async function withMockedBackgroundEnv(
  options: {
    fetchHandler: (url: string) => Response;
    onCreateTab?: (opts: Record<string, unknown>, cb?: (tab?: { id?: number }) => void) => void;
  },
  fn: (ctx: {
    calls: MockBackgroundCalls;
    fireDownloadCreated: (item: WebExtensionDownloadItem) => Promise<void>;
    sendMessage: (
      msg: Record<string, unknown>,
      sender?: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
  }) => Promise<void>,
): Promise<void> {
  const origBrowser = globalThis.browser;
  const origChrome = globalThis.chrome;
  const origFetch = globalThis.fetch;

  const calls: MockBackgroundCalls = {
    canceled: [],
    erased: [],
    downloaded: [],
    fetched: [],
    tabMessages: [],
    createdTabs: [],
  };
  let downloadCreatedListener: ((item: WebExtensionDownloadItem) => void) | null = null;
  let messageListener:
    | ((
        message: Record<string, unknown>,
        sender: Record<string, unknown>,
        sendResponse: (response: unknown) => void,
      ) => boolean | undefined)
    | null = null;

  const configText = await readFile(new URL("../src/config.json", import.meta.url), "utf8");
  const config = JSON.parse(configText) as ExtensionConfig;

  globalThis.browser = undefined;
  globalThis.chrome = {
    runtime: {
      id: "ext-test-id",
      getURL: (path) => `chrome-extension://ext-test-id/${path}`,
      onInstalled: { addListener: () => {} },
      onMessage: {
        addListener: (listener) => {
          messageListener = listener;
        },
      },
    },
    storage: {
      local: {
        get: (_keys, cb) => cb?.({}),
        set: (_items, cb) => cb?.(),
        remove: (_keys, cb) => cb?.(),
      },
    },
    webRequest: {
      onHeadersReceived: { addListener: () => {} },
    },
    tabs: {
      sendMessage: (tabId, payload) => {
        calls.tabMessages.push({ tabId, payload: payload as Record<string, unknown> });
        return Promise.resolve();
      },
      onRemoved: {
        addListener: (fn) => {
          calls.onTabRemoved = fn;
        },
      },
      create: (opts, cb) => {
        calls.createdTabs.push(opts as unknown as Record<string, unknown>);
        if (options.onCreateTab) {
          options.onCreateTab(opts as unknown as Record<string, unknown>, cb);
          return;
        }
        cb?.({ id: 100 + calls.createdTabs.length });
      },
    },
    downloads: {
      onCreated: {
        addListener: (listener) => {
          downloadCreatedListener = listener;
        },
      },
      onChanged: { addListener: () => {} },
      cancel: (id, cb) => {
        calls.canceled.push(id);
        cb?.();
      },
      erase: (query, cb) => {
        calls.erased.push(query);
        cb?.();
      },
      download: (opts, cb) => {
        calls.downloaded.push(opts as unknown as Record<string, unknown>);
        cb?.(calls.downloaded.length);
      },
    },
  };

  globalThis.fetch = Object.assign(
    (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/config.json")) {
        return Promise.resolve(
          new Response(JSON.stringify(config), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      calls.fetched.push(url);
      return Promise.resolve(options.fetchHandler(url));
    },
    { preconnect: () => {} },
  ) as unknown as typeof fetch;

  try {
    const service = new ManabaBackgroundService();
    service.init();
    const fireDownloadCreated = async (item: WebExtensionDownloadItem) => {
      downloadCreatedListener?.(item);
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const sendMessage = (msg: Record<string, unknown>, sender: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve) => {
        messageListener?.(msg, sender, (res) => resolve(res as Record<string, unknown>));
      });
    await fn({ calls, fireDownloadCreated, sendMessage });
  } finally {
    globalThis.browser = origBrowser;
    globalThis.chrome = origChrome;
    globalThis.fetch = origFetch;
  }
}

test("ManabaBackgroundService: 起動時の履歴再通知（完了済み・中断済み・古い開始時刻・自己起動・HTML MIME）は無視する", async () => {
  await withMockedBackgroundEnv(
    {
      fetchHandler: () => new Response("should not fetch", { status: 200 }),
    },
    async ({ calls, fireDownloadCreated }) => {
      const keyUrl = "https://cit.manaba.jp/ct/page_1_2_3/slide.key?view=full";
      const freshIso = new Date().toISOString();
      const staleIso = new Date(Date.now() - 5 * 60_000).toISOString();

      await fireDownloadCreated({ id: 1, url: keyUrl, state: "complete", startTime: freshIso });
      await fireDownloadCreated({ id: 2, url: keyUrl, state: "interrupted", startTime: freshIso });
      await fireDownloadCreated({ id: 3, url: keyUrl, state: "in_progress", startTime: staleIso });
      await fireDownloadCreated({
        id: 4,
        url: keyUrl,
        state: "in_progress",
        startTime: freshIso,
        byExtensionId: "ext-test-id",
      });
      await fireDownloadCreated({
        id: 5,
        url: keyUrl,
        state: "in_progress",
        startTime: freshIso,
        mime: "text/html",
      });

      assert.deepEqual(calls.canceled, []);
      assert.deepEqual(calls.erased, []);
      assert.deepEqual(calls.fetched, []);
      assert.deepEqual(calls.downloaded, []);
    },
  );
});

test("ManabaBackgroundService: 新規 .key ダウンロードがログイン画面 HTML を返した場合はフォールバック再ダウンロードしない", async () => {
  await withMockedBackgroundEnv(
    {
      fetchHandler: () =>
        new Response("<!DOCTYPE HTML><html><title>manaba - login</title></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=UTF-8" },
        }),
    },
    async ({ calls, fireDownloadCreated }) => {
      const keyUrl = "https://cit.manaba.jp/ct/page_1_2_3/slide.key?view=full";
      await fireDownloadCreated({
        id: 10,
        tabId: 7,
        url: keyUrl,
        state: "in_progress",
        startTime: new Date().toISOString(),
      });

      assert.deepEqual(calls.canceled, [10]);
      assert.deepEqual(calls.erased, [{ id: 10 }]);
      assert.deepEqual(calls.fetched, [keyUrl]);
      assert.deepEqual(calls.downloaded, []);
      assert.equal(calls.tabMessages.length, 1);
      assert.equal(calls.tabMessages[0]?.payload.ok, false);
      assert.equal(calls.tabMessages[0]?.payload.reason, "html_response");
    },
  );
});

test("ManabaBackgroundService: Content-Type が octet-stream でも本文が HTML ならフォールバック再ダウンロードしない", async () => {
  await withMockedBackgroundEnv(
    {
      fetchHandler: () =>
        new Response("\uFEFF  <!doctype html><html>login</html>", {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
    },
    async ({ calls, fireDownloadCreated }) => {
      const keyUrl = "https://cit.manaba.jp/ct/page_1_2_3/slide.key?view=full";
      await fireDownloadCreated({
        id: 11,
        tabId: 8,
        url: keyUrl,
        state: "in_progress",
        startTime: new Date().toISOString(),
      });

      assert.deepEqual(calls.downloaded, []);
      assert.equal(calls.tabMessages[0]?.payload.reason, "html_response");
    },
  );
});

test("ManabaBackgroundService: bypassUrls は url と finalUrl が異なる場合でも一致して再処理を抑制する", async () => {
  await withMockedBackgroundEnv(
    {
      fetchHandler: () => new Response("should not fetch", { status: 200 }),
    },
    async ({ calls, fireDownloadCreated, sendMessage }) => {
      const rawUrl = "https://cit.manaba.jp/ct/page_1_2_3/slide.key";
      const finalUrl = "https://cit.manaba.jp/ct/page_1_2_3/slide.key?view=full";
      await sendMessage({ type: "MARK_BYPASS_DOWNLOAD", url: rawUrl });

      await fireDownloadCreated({
        id: 12,
        url: rawUrl,
        finalUrl,
        state: "in_progress",
        startTime: new Date().toISOString(),
      });

      assert.deepEqual(calls.canceled, []);
      assert.deepEqual(calls.fetched, []);
      assert.deepEqual(calls.downloaded, []);
    },
  );
});

test("ManabaBackgroundService: 通常のバイナリ .key ダウンロードが変換失敗した場合は従来どおり元ファイルへフォールバックする", async () => {
  await withMockedBackgroundEnv(
    {
      fetchHandler: () =>
        new Response(new Uint8Array([0x00, 0x01, 0x02, 0x03]), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
    },
    async ({ calls, fireDownloadCreated }) => {
      const keyUrl = "https://cit.manaba.jp/ct/page_1_2_3/slide.key?view=full";
      await fireDownloadCreated({
        id: 13,
        tabId: 9,
        url: keyUrl,
        state: "in_progress",
        startTime: new Date().toISOString(),
      });

      assert.deepEqual(calls.canceled, [13]);
      assert.deepEqual(calls.erased, [{ id: 13 }]);
      assert.equal(calls.downloaded.length, 1);
      assert.equal(calls.downloaded[0]?.url, keyUrl);
      assert.equal(calls.tabMessages[0]?.payload.ok, false);
    },
  );
});

test("ManabaBackgroundService: DOWNLOAD_FILE は manaba 添付を別タブ無しで保存し、HTML応答と非manabaホストを拒否する", async () => {
  await withMockedBackgroundEnv(
    {
      fetchHandler: (url) => {
        if (url.includes("login_redirect")) {
          return new Response(null, {
            status: 200,
            headers: { "content-type": "text/html; charset=UTF-8" },
          });
        }
        if (url.includes("head_not_allowed")) {
          return new Response(null, { status: 405 });
        }
        if (url.includes("attachment_html")) {
          return new Response(null, {
            status: 200,
            headers: {
              "content-type": "text/html; charset=UTF-8",
              "content-disposition": 'attachment; filename="page.html"',
            },
          });
        }
        return new Response(null, {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      },
    },
    async ({ calls, sendMessage }) => {
      const okRes = await sendMessage({
        type: "DOWNLOAD_FILE",
        url: "https://cit.manaba.jp/ct/page_1_2_3/handout.pdf?view=full",
      });
      assert.equal(okRes.ok, true);
      assert.equal(calls.downloaded.length, 1);
      assert.equal(
        calls.downloaded[0]?.url,
        "https://cit.manaba.jp/ct/page_1_2_3/handout.pdf?view=full",
      );
      assert.equal(calls.downloaded[0]?.filename, undefined);

      const htmlRes = await sendMessage({
        type: "DOWNLOAD_FILE",
        url: "https://cit.manaba.jp/ct/page_1_2_3/login_redirect.pdf?view=full",
      });
      assert.equal(htmlRes.ok, false);
      assert.equal(htmlRes.reason, "html_response");
      assert.equal(calls.downloaded.length, 1);

      const attachHtmlRes = await sendMessage({
        type: "DOWNLOAD_FILE",
        url: "https://cit.manaba.jp/ct/page_1_2_3/attachment_html.html?view=full",
      });
      assert.equal(attachHtmlRes.ok, true);
      assert.equal(calls.downloaded.length, 2);

      const head405Res = await sendMessage({
        type: "DOWNLOAD_FILE",
        url: "https://cit.manaba.jp/ct/page_1_2_3/head_not_allowed.zip?view=full",
      });
      assert.equal(head405Res.ok, true);
      assert.equal(calls.downloaded.length, 3);

      const extRes = await sendMessage({
        type: "DOWNLOAD_FILE",
        url: "https://example.com/evil.pdf",
      });
      assert.equal(extRes.ok, false);
      assert.equal(extRes.error, "unsupported_host");
      assert.equal(calls.downloaded.length, 3);
    },
  );
});

test("ManabaBackgroundService: OPEN_BACKGROUND_TAB は active: false で別タブを開き、openerTabId 失敗時は無しで再試行する", async () => {
  await withMockedBackgroundEnv(
    {
      fetchHandler: () => new Response(null, { status: 200 }),
      onCreateTab: (opts, cb) => {
        if (opts.openerTabId === 999 && globalThis.chrome?.runtime) {
          globalThis.chrome.runtime.lastError = { message: "No tab with id: 999" };
          cb?.(undefined);
          delete globalThis.chrome.runtime.lastError;
          return;
        }
        cb?.({ id: 200 });
      },
    },
    async ({ calls, sendMessage }) => {
      const okRes = await sendMessage(
        {
          type: "OPEN_BACKGROUND_TAB",
          url: "https://cit.manaba.jp/ct/page_1_2_3/handout.pdf?view=full",
        },
        { tab: { id: 42 } },
      );
      assert.equal(okRes.ok, true);
      assert.deepEqual(calls.createdTabs[0], {
        url: "https://cit.manaba.jp/ct/page_1_2_3/handout.pdf?view=full",
        active: false,
        openerTabId: 42,
      });

      const retryRes = await sendMessage(
        {
          type: "OPEN_BACKGROUND_TAB",
          url: "https://cit.manaba.jp/ct/page_1_2_3/handout2.pdf?view=full",
        },
        { tab: { id: 999 } },
      );
      assert.equal(retryRes.ok, true);
      assert.deepEqual(calls.createdTabs[1], {
        url: "https://cit.manaba.jp/ct/page_1_2_3/handout2.pdf?view=full",
        active: false,
        openerTabId: 999,
      });
      assert.deepEqual(calls.createdTabs[2], {
        url: "https://cit.manaba.jp/ct/page_1_2_3/handout2.pdf?view=full",
        active: false,
      });

      const extRes = await sendMessage({
        type: "OPEN_BACKGROUND_TAB",
        url: "https://example.com/other.pdf",
      });
      assert.equal(extRes.ok, false);
      assert.equal(extRes.error, "unsupported_host");
      assert.equal(calls.createdTabs.length, 3);

      const manabaBlobUrl = "blob:https://cit.manaba.jp/550e8400-e29b-41d4-a716-446655440000";
      const blobOk = await sendMessage(
        { type: "OPEN_BACKGROUND_TAB", url: manabaBlobUrl },
        { tab: { id: 55 } },
      );
      assert.equal(blobOk.ok, true);
      assert.deepEqual(calls.createdTabs[3], {
        url: manabaBlobUrl,
        active: false,
        openerTabId: 55,
      });

      const blobEvil = await sendMessage({
        type: "OPEN_BACKGROUND_TAB",
        url: "blob:https://example.com/550e8400-e29b-41d4-a716-446655440000",
      });
      assert.equal(blobEvil.ok, false);
      assert.equal(blobEvil.error, "unsupported_host");
    },
  );
});

test("ManabaBackgroundService: OPEN_CONVERTED_PDF_TAB は拡張機能側 blob: URL を背面タブで開き閉鎖時に解放する", async () => {
  const origRevoke = URL.revokeObjectURL;
  const revoked: string[] = [];
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };
  try {
    await withMockedBackgroundEnv(
      {
        fetchHandler: () => new Response(null, { status: 200 }),
        onCreateTab: (_opts, cb) => cb?.({ id: 321 }),
      },
      async ({ calls, sendMessage }) => {
        const res = await sendMessage(
          {
            type: "OPEN_CONVERTED_PDF_TAB",
            filename: "slides.key",
            pdfBase64: btoa("%PDF-1.6\n%%EOF"),
          },
          { tab: { id: 12 } },
        );
        assert.equal(res.ok, true);
        assert.equal(res.tabId, 321);
        assert.equal(res.filename, "slides.pdf");
        assert.equal(calls.createdTabs.length, 1);
        assert.equal(calls.createdTabs[0]?.active, false);
        assert.equal(calls.createdTabs[0]?.openerTabId, 12);
        const createdUrl = String(calls.createdTabs[0]?.url || "");
        assert.ok(createdUrl.startsWith("blob:"));

        calls.onTabRemoved?.(321);
        assert.deepEqual(revoked, [createdUrl]);
      },
    );
  } finally {
    URL.revokeObjectURL = origRevoke;
  }
});

test("ManabaBackgroundService: DOWNLOAD_BYTES は .zip / .ics の拡張子を維持して保存し空バイトを拒否する", async () => {
  await withMockedBackgroundEnv(
    {
      fetchHandler: () => new Response(null, { status: 200 }),
    },
    async ({ calls, sendMessage }) => {
      const zipRes = await sendMessage({
        type: "DOWNLOAD_BYTES",
        filename: "materials.zip",
        mimeType: "application/zip",
        bytesBase64: btoa("PK\x03\x04test"),
      });
      assert.equal(zipRes.ok, true);
      assert.equal(zipRes.filename, "materials.zip");
      assert.equal(calls.downloaded[0]?.filename, "materials.zip");

      const icsRes = await sendMessage({
        type: "DOWNLOAD_BYTES",
        filename: "manaba-deadlines.ics",
        contentType: "text/calendar;charset=utf-8",
        bytesBase64: btoa("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"),
      });
      assert.equal(icsRes.ok, true);
      assert.equal(icsRes.filename, "manaba-deadlines.ics");
      assert.equal(calls.downloaded[1]?.filename, "manaba-deadlines.ics");

      const emptyRes = await sendMessage({
        type: "DOWNLOAD_BYTES",
        filename: "empty.zip",
        bytesBase64: "",
      });
      assert.equal(emptyRes.ok, false);
      assert.equal(emptyRes.error, "empty_bytes");
      assert.equal(calls.downloaded.length, 2);
    },
  );
});

test("ManabaBackgroundService: OPEN_PREVIEW_HTML_TAB は blob URL タブを開き閉鎖時に解放し非対応環境ではフォールバック応答を返す", async () => {
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  const revoked: string[] = [];
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };
  try {
    await withMockedBackgroundEnv(
      {
        fetchHandler: () => new Response(null, { status: 200 }),
        onCreateTab: (_opts, cb) => cb?.({ id: 654 }),
      },
      async ({ calls, sendMessage }) => {
        const res = await sendMessage(
          {
            type: "OPEN_PREVIEW_HTML_TAB",
            filename: "README.md",
            html: "<!doctype html><html><body>ok</body></html>",
          },
          { tab: { id: 15 } },
        );
        assert.equal(res.ok, true);
        assert.equal(res.tabId, 654);
        assert.equal(calls.createdTabs[0]?.active, true);
        assert.equal(calls.createdTabs[0]?.openerTabId, 15);
        const createdUrl = String(calls.createdTabs[0]?.url || "");
        assert.ok(createdUrl.startsWith("blob:"));

        calls.onTabRemoved?.(654);
        assert.deepEqual(revoked, [createdUrl]);

        const emptyRes = await sendMessage({
          type: "OPEN_PREVIEW_HTML_TAB",
          filename: "empty.md",
          html: "",
        });
        assert.equal(emptyRes.ok, false);
        assert.equal(emptyRes.error, "empty_html");
      },
    );

    (URL as unknown as { createObjectURL?: unknown }).createObjectURL = undefined;
    await withMockedBackgroundEnv(
      {
        fetchHandler: () => new Response(null, { status: 200 }),
      },
      async ({ sendMessage }) => {
        const fallbackRes = await sendMessage({
          type: "OPEN_PREVIEW_HTML_TAB",
          filename: "notes.md",
          html: "<!doctype html><html><body>fallback</body></html>",
        });
        assert.equal(fallbackRes.ok, false);
        assert.equal(fallbackRes.reason, "blob_url_unavailable");
      },
    );
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});
