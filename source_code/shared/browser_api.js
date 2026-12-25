// shared/browser_api.js — Chrome / Edge / Firefox 間の WebExtension API 差異吸収ラッパー

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  /**
   * コールバック形式の chrome.* API と Promise 形式の browser.* API を統一的に扱うアダプタ
   */
  class BrowserApi {
    static getRawApi() {
      if (typeof globalThis.browser !== "undefined" && globalThis.browser?.runtime) {
        return globalThis.browser;
      }
      if (typeof globalThis.chrome !== "undefined" && globalThis.chrome?.runtime) {
        return globalThis.chrome;
      }
      return null;
    }

    /**
     * Firefox のネイティブ Promise 版 browser.* API 環境かどうかを判定する。
     * コンテンツスクリプトでは runtime.getBrowserInfo が未定義のため runtime.id も確認する。
     * @returns {boolean}
     */
    static isFirefoxNative() {
      return typeof globalThis.browser !== "undefined" &&
        Boolean(
          globalThis.browser?.runtime?.getBrowserInfo ||
            globalThis.browser?.runtime?.id,
        );
    }

    static callApi(target, method, ...args) {
      if (!target || typeof target[method] !== "function") {
        return Promise.reject(new Error(`WebExtension API method not available: ${method}`));
      }
      // browser.* (Firefox / Promise対応環境) は引数をそのまま渡すと Promise を返す場合がある
      if (BrowserApi.isFirefoxNative()) {
        try {
          return Promise.resolve(target[method](...args));
        } catch (err) {
          return Promise.reject(err);
        }
      }
      return new Promise((resolve, reject) => {
        try {
          let settled = false;
          const maybePromise = target[method](...args, (result) => {
            if (settled) return;
            settled = true;
            const raw = BrowserApi.getRawApi();
            const err = raw?.runtime?.lastError;
            if (err) {
              reject(new Error(err.message || String(err)));
            } else {
              resolve(result);
            }
          });
          if (maybePromise && typeof maybePromise.then === "function") {
            maybePromise.then(
              (res) => {
                if (!settled) {
                  settled = true;
                  resolve(res);
                }
              },
              (err) => {
                if (!settled) {
                  settled = true;
                  reject(err);
                }
              },
            );
          }
        } catch (err) {
          reject(err);
        }
      });
    }

    static getRuntimeUrl(path) {
      const api = BrowserApi.getRawApi();
      return api?.runtime?.getURL ? api.runtime.getURL(path) : path;
    }

    static async storageGet(keys) {
      const api = BrowserApi.getRawApi();
      return await BrowserApi.callApi(api?.storage?.local, "get", keys);
    }

    static async storageSet(items) {
      const api = BrowserApi.getRawApi();
      return await BrowserApi.callApi(api?.storage?.local, "set", items);
    }

    static async storageRemove(keys) {
      const api = BrowserApi.getRawApi();
      return await BrowserApi.callApi(api?.storage?.local, "remove", keys);
    }

    static async sendMessage(message) {
      const api = BrowserApi.getRawApi();
      return await BrowserApi.callApi(api?.runtime, "sendMessage", message);
    }

    static async download(options) {
      const api = BrowserApi.getRawApi();
      return await BrowserApi.callApi(api?.downloads, "download", options);
    }

    static async cancelDownload(downloadId) {
      const api = BrowserApi.getRawApi();
      return await BrowserApi.callApi(api?.downloads, "cancel", downloadId);
    }

    static async eraseDownload(query) {
      const api = BrowserApi.getRawApi();
      return await BrowserApi.callApi(api?.downloads, "erase", query);
    }

    static async createTab(options) {
      const api = BrowserApi.getRawApi();
      return await BrowserApi.callApi(api?.tabs, "create", options);
    }

    static bytesToBase64(bytes) {
      const chunkSize = 0x8000;
      let binary = "";
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
      }
      return btoa(binary);
    }

    static base64ToBytes(base64) {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }
  }

  root.BrowserApi = BrowserApi;
})();
