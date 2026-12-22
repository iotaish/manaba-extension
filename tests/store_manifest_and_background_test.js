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
    const sendMessage = (msg) =>
      new Promise((resolve) => {
        messageListener(msg, {}, resolve);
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
