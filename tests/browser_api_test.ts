import { test } from "bun:test";
import assert from "node:assert/strict";
import { BrowserApi } from "../src/shared/browser_api.ts";
import type { RawWebExtensionApi } from "../src/types/webextension.ts";

interface MockedGlobals {
  browser: RawWebExtensionApi | undefined;
  chrome: RawWebExtensionApi | undefined;
}

function withMockedGlobals<T>({ browser, chrome }: MockedGlobals, fn: () => T): T {
  const origBrowser = globalThis.browser;
  const origChrome = globalThis.chrome;
  globalThis.browser = browser;
  globalThis.chrome = chrome;
  try {
    return fn();
  } finally {
    globalThis.browser = origBrowser;
    globalThis.chrome = origChrome;
  }
}

async function withMockedGlobalsAsync<T>(
  { browser, chrome }: MockedGlobals,
  fn: () => Promise<T>,
): Promise<T> {
  const origBrowser = globalThis.browser;
  const origChrome = globalThis.chrome;
  globalThis.browser = browser;
  globalThis.chrome = chrome;
  try {
    return await fn();
  } finally {
    globalThis.browser = origBrowser;
    globalThis.chrome = origChrome;
  }
}

test("BrowserApi.isFirefoxNative: 背景ページ・コンテンツスクリプト相当と非Firefox環境を正しく判定する", () => {
  // Firefox 背景ページ / ポップアップ相当（getBrowserInfo のみ）
  withMockedGlobals(
    {
      browser: { runtime: { getBrowserInfo: () => Promise.resolve({ name: "Firefox" }) } },
      chrome: undefined,
    },
    () => {
      assert.equal(BrowserApi.isFirefoxNative(), true);
    },
  );

  // Firefox コンテンツスクリプト相当（getBrowserInfo 未定義・runtime.id あり）
  withMockedGlobals(
    {
      browser: { runtime: { id: "manaba-extension@chibatech.ac.jp" } },
      chrome: undefined,
    },
    () => {
      assert.equal(BrowserApi.isFirefoxNative(), true);
    },
  );

  // Chrome / Edge 相当（browser 未定義・chrome のみ）
  withMockedGlobals(
    {
      browser: undefined,
      chrome: { runtime: { id: "chrome-ext-id" } },
    },
    () => {
      assert.equal(BrowserApi.isFirefoxNative(), false);
    },
  );

  // browser は定義されているが runtime.id も getBrowserInfo も未定義
  withMockedGlobals(
    {
      browser: { runtime: {} },
      chrome: undefined,
    },
    () => {
      assert.equal(BrowserApi.isFirefoxNative(), false);
    },
  );
});

test("BrowserApi.callApi: Firefox コンテンツスクリプト相当でコールバックを付けず Promise 経路を通す", async () => {
  const recorded: Array<{ method: string; argCount: number; args: unknown[] }> = [];
  const browserMock: RawWebExtensionApi = {
    runtime: {
      id: "manaba-extension@chibatech.ac.jp",
      sendMessage(...args: unknown[]) {
        recorded.push({ method: "sendMessage", argCount: args.length, args });
        return Promise.resolve({ ok: true, echo: args[0] });
      },
    },
    storage: {
      local: {
        get(...args: unknown[]) {
          recorded.push({ method: "storage.local.get", argCount: args.length, args });
          return Promise.resolve({ manabaExtSettings: { downloadOpenMode: "silent" } });
        },
      },
    },
  };

  await withMockedGlobalsAsync({ browser: browserMock, chrome: undefined }, async () => {
    const msgRes = await BrowserApi.sendMessage({
      type: "OPEN_BACKGROUND_TAB",
      url: "https://cit.manaba.jp/ct/a.pdf",
    });
    assert.deepEqual(msgRes, {
      ok: true,
      echo: { type: "OPEN_BACKGROUND_TAB", url: "https://cit.manaba.jp/ct/a.pdf" },
    });

    const storageRes = await BrowserApi.storageGet("manabaExtSettings");
    assert.deepEqual(storageRes, { manabaExtSettings: { downloadOpenMode: "silent" } });

    assert.equal(recorded.length, 2);
    assert.equal(recorded[0].method, "sendMessage");
    assert.equal(recorded[0].argCount, 1);
    assert.equal(recorded[1].method, "storage.local.get");
    assert.equal(recorded[1].argCount, 1);
  });
});

test("BrowserApi.callApi: Firefox ネイティブ経路の同期例外も rejected Promise として返す", async () => {
  const syncError = new Error("sync boom");
  const browserMock: RawWebExtensionApi = {
    runtime: {
      id: "manaba-extension@chibatech.ac.jp",
      sendMessage() {
        throw syncError;
      },
    },
  };

  await withMockedGlobalsAsync({ browser: browserMock, chrome: undefined }, async () => {
    await assert.rejects(
      () => BrowserApi.sendMessage({ type: "PING" }),
      (err) => err === syncError,
    );
  });
});

test("BrowserApi.callApi: Chrome 互換経路でコールバック解決・lastError 拒否・MV3 Promise 解決を扱う", async () => {
  // 1. コールバック正常解決
  const chromeOk: RawWebExtensionApi = {
    runtime: {
      sendMessage(_msg, cb) {
        cb?.({ ok: true });
      },
    },
  };
  await withMockedGlobalsAsync({ browser: undefined, chrome: chromeOk }, async () => {
    const res = await BrowserApi.sendMessage({ type: "PING" });
    assert.deepEqual(res, { ok: true });
  });

  // 2. chrome.runtime.lastError による reject
  const chromeErr: RawWebExtensionApi = {
    runtime: {
      lastError: { message: "Receiving end does not exist" },
      sendMessage(_msg, cb) {
        cb?.(undefined);
      },
    },
  };
  await withMockedGlobalsAsync({ browser: undefined, chrome: chromeErr }, async () => {
    await assert.rejects(
      () => BrowserApi.sendMessage({ type: "PING" }),
      /Receiving end does not exist/,
    );
  });

  // 3. Promise を返す MV3 chrome.* API
  const chromePromise: RawWebExtensionApi = {
    runtime: {
      sendMessage() {
        return Promise.resolve({ ok: true, via: "promise" });
      },
    },
  };
  await withMockedGlobalsAsync({ browser: undefined, chrome: chromePromise }, async () => {
    const res = await BrowserApi.sendMessage({ type: "PING" });
    assert.deepEqual(res, { ok: true, via: "promise" });
  });
});
