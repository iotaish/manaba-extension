import assert from "node:assert/strict";
import { buildChromiumManifest } from "../scripts/store_manifest.js";

globalThis.__MANABA_EXT_TEST__ = true;
await import("../source_code/shared/browser_api.js");
await import("../source_code/shared/filename_utils.js");
await import("../source_code/shared/zip_reader.js");
await import("../source_code/shared/pdf_builder.js");
await import("../source_code/shared/iwork_pdf_renderer.js");
await import("../source_code/shared/key_converter.js");
await import("../source_code/shared/config_loader.js");
await import("../source_code/background.js");

const { ManabaBackgroundService } = globalThis.ManabaExt;

Deno.test("buildChromiumManifest: Chrome/Edge MV3 向けに service_worker 構成へ変換し gecko 設定を除外する", async () => {
  const manifestUrl = new URL("../source_code/manifest.json", import.meta.url);
  const firefoxManifest = JSON.parse(await Deno.readTextFile(manifestUrl));
  const chromiumManifest = buildChromiumManifest(firefoxManifest);

  assert.equal(chromiumManifest.manifest_version, 3);
  assert.equal("browser_specific_settings" in chromiumManifest, false);
  assert.equal(
    firefoxManifest.browser_specific_settings.gecko.update_url,
    "https://raw.githubusercontent.com/iotaish/manaba-extension/main/updates.json",
  );
  assert.equal("scripts" in chromiumManifest.background, false);
  assert.equal(chromiumManifest.background.service_worker, "background_sw.js");
  assert.equal(chromiumManifest.version, firefoxManifest.version);

  const swStat = await Deno.stat(
    new URL(`../source_code/${chromiumManifest.background.service_worker}`, import.meta.url),
  );
  assert.equal(swStat.isFile, true);
});

Deno.test("manifest.json: gecko.update_url がリポジトリ直下の updates.json を指す", async () => {
  const manifestUrl = new URL("../source_code/manifest.json", import.meta.url);
  const manifest = JSON.parse(await Deno.readTextFile(manifestUrl));
  const updateUrl = manifest.browser_specific_settings.gecko.update_url;

  assert.equal(typeof updateUrl, "string");
  const parsed = new URL(updateUrl);
  assert.equal(parsed.hostname, "raw.githubusercontent.com");
  assert.equal(parsed.pathname, "/iotaish/manaba-extension/main/updates.json");
});

Deno.test("updates.json: addon ID と manifest.version に対応する .xpi リリース URL エントリを含む", async () => {
  const manifestUrl = new URL("../source_code/manifest.json", import.meta.url);
  const manifest = JSON.parse(await Deno.readTextFile(manifestUrl));
  const updatesUrl = new URL("../updates.json", import.meta.url);
  const updates = JSON.parse(await Deno.readTextFile(updatesUrl));

  const addonId = manifest.browser_specific_settings.gecko.id;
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

Deno.test("background_sw.js: importScripts のスクリプト順が Firefox manifest.background.scripts と一致する", async () => {
  const manifestUrl = new URL("../source_code/manifest.json", import.meta.url);
  const manifest = JSON.parse(await Deno.readTextFile(manifestUrl));
  const swText = await Deno.readTextFile(
    new URL("../source_code/background_sw.js", import.meta.url),
  );

  const imported = Array.from(swText.matchAll(/"([^"]+\.js)"/g), (m) => m[1]);
  assert.deepEqual(imported, manifest.background.scripts);
});

Deno.test("ManabaBackgroundService: 依存モジュール欠落なく初期化・リスナー登録できる", () => {
  let installedListener = null;
  let messageListener = null;
  let headersListener = null;
  let downloadCreatedListener = null;

  const origBrowser = globalThis.browser;
  const origChrome = globalThis.chrome;
  globalThis.browser = undefined;
  globalThis.chrome = {
    runtime: {
      onInstalled: { addListener: (fn) => (installedListener = fn) },
      onMessage: { addListener: (fn) => (messageListener = fn) },
    },
    webRequest: {
      onHeadersReceived: { addListener: (fn) => (headersListener = fn) },
    },
    downloads: {
      onCreated: { addListener: (fn) => (downloadCreatedListener = fn) },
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

async function withMockedBackgroundEnv(options, fn) {
  const origBrowser = globalThis.browser;
  const origChrome = globalThis.chrome;
  const origFetch = globalThis.fetch;

  const calls = {
    canceled: [],
    erased: [],
    downloaded: [],
    fetched: [],
    tabMessages: [],
    createdTabs: [],
  };
  let downloadCreatedListener = null;
  let messageListener = null;

  const configText = await Deno.readTextFile(
    new URL("../source_code/config.json", import.meta.url),
  );
  const config = JSON.parse(configText);

  globalThis.browser = undefined;
  globalThis.chrome = {
    runtime: {
      id: "ext-test-id",
      getURL: (path) => `chrome-extension://ext-test-id/${path}`,
      onInstalled: { addListener: () => {} },
      onMessage: { addListener: (listener) => (messageListener = listener) },
    },
    storage: {
      local: {
        get: (_keys, cb) => cb({}),
        set: (_items, cb) => cb?.(),
        remove: (_keys, cb) => cb?.(),
      },
    },
    webRequest: {
      onHeadersReceived: { addListener: () => {} },
    },
    tabs: {
      sendMessage: (tabId, payload) => {
        calls.tabMessages.push({ tabId, payload });
        return Promise.resolve();
      },
      onRemoved: {
        addListener: (fn) => {
          calls.onTabRemoved = fn;
        },
      },
      create: (opts, cb) => {
        calls.createdTabs.push(opts);
        if (options.onCreateTab) {
          options.onCreateTab(opts, cb);
          return;
        }
        cb?.({ id: 100 + calls.createdTabs.length });
      },
    },
    downloads: {
      onCreated: { addListener: (listener) => (downloadCreatedListener = listener) },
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
        calls.downloaded.push(opts);
        cb?.(calls.downloaded.length);
      },
    },
  };

  globalThis.fetch = (input) => {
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
  };

  try {
    const service = new ManabaBackgroundService();
    service.init();
    const fireDownloadCreated = async (item) => {
      downloadCreatedListener(item);
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const sendMessage = (msg, sender = {}) =>
      new Promise((resolve) => {
        messageListener(msg, sender, resolve);
      });
    await fn({ calls, fireDownloadCreated, sendMessage });
  } finally {
    globalThis.browser = origBrowser;
    globalThis.chrome = origChrome;
    globalThis.fetch = origFetch;
  }
}

Deno.test("ManabaBackgroundService: 起動時の履歴再通知（完了済み・中断済み・古い開始時刻・自己起動・HTML MIME）は無視する", async () => {
  await withMockedBackgroundEnv(
    {
      fetchHandler: () => new Response("should not fetch", { status: 200 }),
    },
    async ({ calls, fireDownloadCreated }) => {
      const keyUrl = "https://cit.manaba.jp/ct/page_1_2_3/slide.key?view=full";
      const freshIso = new Date().toISOString();
      const staleIso = new Date(Date.now() - 5 * 60_000).toISOString();

      await fireDownloadCreated({
        id: 1,
        url: keyUrl,
        state: "complete",
        startTime: freshIso,
      });
      await fireDownloadCreated({
        id: 2,
        url: keyUrl,
        state: "interrupted",
        startTime: freshIso,
      });
      await fireDownloadCreated({
        id: 3,
        url: keyUrl,
        state: "in_progress",
        startTime: staleIso,
      });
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

Deno.test("ManabaBackgroundService: 新規 .key ダウンロードがログイン画面 HTML を返した場合はフォールバック再ダウンロードしない", async () => {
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
      assert.equal(calls.tabMessages[0].payload.ok, false);
      assert.equal(calls.tabMessages[0].payload.reason, "html_response");
    },
  );
});

Deno.test("ManabaBackgroundService: Content-Type が octet-stream でも本文が HTML ならフォールバック再ダウンロードしない", async () => {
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
      assert.equal(calls.tabMessages[0].payload.reason, "html_response");
    },
  );
});

Deno.test("ManabaBackgroundService: bypassUrls は url と finalUrl が異なる場合でも一致して再処理を抑制する", async () => {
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

Deno.test("ManabaBackgroundService: 通常のバイナリ .key ダウンロードが変換失敗した場合は従来どおり元ファイルへフォールバックする", async () => {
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
      assert.equal(calls.downloaded[0].url, keyUrl);
      assert.equal(calls.tabMessages[0].payload.ok, false);
    },
  );
});

Deno.test("ManabaBackgroundService: DOWNLOAD_FILE は manaba 添付を別タブ無しで保存し、HTML応答と非manabaホストを拒否する", async () => {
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
      // 通常の PDF ダウンロード
      const okRes = await sendMessage({
        type: "DOWNLOAD_FILE",
        url: "https://cit.manaba.jp/ct/page_1_2_3/handout.pdf?view=full",
      });
      assert.equal(okRes.ok, true);
      assert.equal(calls.downloaded.length, 1);
      assert.equal(
        calls.downloaded[0].url,
        "https://cit.manaba.jp/ct/page_1_2_3/handout.pdf?view=full",
      );
      assert.equal(calls.downloaded[0].filename, undefined);

      // HTML ページ応答（ログインリダイレクト等）は保存を中止
      const htmlRes = await sendMessage({
        type: "DOWNLOAD_FILE",
        url: "https://cit.manaba.jp/ct/page_1_2_3/login_redirect.pdf?view=full",
      });
      assert.equal(htmlRes.ok, false);
      assert.equal(htmlRes.reason, "html_response");
      assert.equal(calls.downloaded.length, 1);

      // Content-Disposition: attachment の HTML ファイルは保存を許可
      const attachHtmlRes = await sendMessage({
        type: "DOWNLOAD_FILE",
        url: "https://cit.manaba.jp/ct/page_1_2_3/attachment_html.html?view=full",
      });
      assert.equal(attachHtmlRes.ok, true);
      assert.equal(calls.downloaded.length, 2);

      // HEAD 405 非対応時はそのまま downloads API へ委ねる
      const head405Res = await sendMessage({
        type: "DOWNLOAD_FILE",
        url: "https://cit.manaba.jp/ct/page_1_2_3/head_not_allowed.zip?view=full",
      });
      assert.equal(head405Res.ok, true);
      assert.equal(calls.downloaded.length, 3);

      // 非 manaba ホストは拒否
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

Deno.test("ManabaBackgroundService: OPEN_BACKGROUND_TAB は active: false で別タブを開き、openerTabId 失敗時は無しで再試行する", async () => {
  await withMockedBackgroundEnv(
    {
      fetchHandler: () => new Response(null, { status: 200 }),
      onCreateTab: (opts, cb) => {
        if (opts.openerTabId === 999) {
          globalThis.chrome.runtime.lastError = { message: "No tab with id: 999" };
          cb?.(undefined);
          delete globalThis.chrome.runtime.lastError;
          return;
        }
        cb?.({ id: 200 });
      },
    },
    async ({ calls, sendMessage }) => {
      // 通常の背面タブ起動（openerTabId 引き継ぎ）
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

      // openerTabId が無効な場合は openerTabId なしで再試行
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

      // 非 manaba ホストは拒否
      const extRes = await sendMessage({
        type: "OPEN_BACKGROUND_TAB",
        url: "https://example.com/other.pdf",
      });
      assert.equal(extRes.ok, false);
      assert.equal(extRes.error, "unsupported_host");
      assert.equal(calls.createdTabs.length, 3);

      // blob:https://*.manaba.jp は許可し、非 manaba の blob: は拒否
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

Deno.test("ManabaBackgroundService: OPEN_CONVERTED_PDF_TAB は拡張機能側 blob: URL を背面タブで開き閉鎖時に解放する", async () => {
  const origRevoke = URL.revokeObjectURL;
  const revoked = [];
  URL.revokeObjectURL = (url) => {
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
        assert.equal(calls.createdTabs[0].active, false);
        assert.equal(calls.createdTabs[0].openerTabId, 12);
        assert.ok(calls.createdTabs[0].url.startsWith("blob:"));

        // タブ閉鎖時に objectURL を解放する
        calls.onTabRemoved?.(321);
        assert.deepEqual(revoked, [calls.createdTabs[0].url]);
      },
    );
  } finally {
    URL.revokeObjectURL = origRevoke;
  }
});

Deno.test("ManabaBackgroundService: DOWNLOAD_BYTES は .zip / .ics の拡張子を維持して保存し空バイトを拒否する", async () => {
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
      assert.equal(calls.downloaded[0].filename, "materials.zip");

      const icsRes = await sendMessage({
        type: "DOWNLOAD_BYTES",
        filename: "manaba-deadlines.ics",
        contentType: "text/calendar;charset=utf-8",
        bytesBase64: btoa("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"),
      });
      assert.equal(icsRes.ok, true);
      assert.equal(icsRes.filename, "manaba-deadlines.ics");
      assert.equal(calls.downloaded[1].filename, "manaba-deadlines.ics");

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

Deno.test("ManabaBackgroundService: OPEN_PREVIEW_HTML_TAB は blob URL タブを開き閉鎖時に解放し非対応環境ではフォールバック応答を返す", async () => {
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  const revoked = [];
  URL.revokeObjectURL = (url) => {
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
        assert.equal(calls.createdTabs[0].active, true);
        assert.equal(calls.createdTabs[0].openerTabId, 15);
        assert.ok(calls.createdTabs[0].url.startsWith("blob:"));

        calls.onTabRemoved?.(654);
        assert.deepEqual(revoked, [calls.createdTabs[0].url]);

        const emptyRes = await sendMessage({
          type: "OPEN_PREVIEW_HTML_TAB",
          filename: "empty.md",
          html: "",
        });
        assert.equal(emptyRes.ok, false);
        assert.equal(emptyRes.error, "empty_html");
      },
    );

    URL.createObjectURL = undefined;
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
