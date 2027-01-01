import { test } from "bun:test";
import assert from "node:assert/strict";
import { ManabaThemeManager, type ThemeMediaQueryListLike } from "../src/content/theme_manager.ts";
import type { ThemeMode } from "../src/types/config.ts";

function makeDocumentRef() {
  const dataset: Record<string, string | undefined> = {};
  return {
    documentElement: { dataset },
    dataset,
  };
}

function makeLocalStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
    removeItem(key: string): void {
      store.delete(key);
    },
  };
}

function makeThrowingLocalStorage() {
  return {
    getItem(): string | null {
      throw new Error("SecurityError: access denied");
    },
    setItem(): void {
      throw new Error("SecurityError: access denied");
    },
  };
}

type MediaListener = (event: MediaQueryListEvent) => void;

function makeMatchMediaMock({ matches = false, legacy = false } = {}) {
  const state = {
    matches,
    changeListeners: new Set<MediaListener>(),
  };
  const mql: ThemeMediaQueryListLike & { media: string } = {
    media: "(prefers-color-scheme: dark)",
    get matches() {
      return state.matches;
    },
  };
  if (legacy) {
    // 旧式 API のみを持つ MediaQueryList
    mql.addListener = (fn) => {
      state.changeListeners.add(fn);
    };
    mql.removeListener = (fn) => {
      state.changeListeners.delete(fn);
    };
  } else {
    mql.addEventListener = (type, fn) => {
      if (type === "change") state.changeListeners.add(fn);
    };
    mql.removeEventListener = (type, fn) => {
      if (type === "change") state.changeListeners.delete(fn);
    };
  }
  const fireChange = (nextMatches: boolean) => {
    state.matches = nextMatches;
    for (const fn of [...state.changeListeners]) {
      fn({ matches: nextMatches, media: mql.media } as MediaQueryListEvent);
    }
  };
  return { impl: () => mql, state, mql, fireChange };
}

test("ManabaThemeManager.normalizeThemeMode: 有効なモード以外は light に正規化する", () => {
  assert.equal(ManabaThemeManager.normalizeThemeMode("light"), "light");
  assert.equal(ManabaThemeManager.normalizeThemeMode("dark"), "dark");
  assert.equal(ManabaThemeManager.normalizeThemeMode("system"), "system");
  assert.equal(ManabaThemeManager.normalizeThemeMode("blue"), "light");
  assert.equal(ManabaThemeManager.normalizeThemeMode(""), "light");
  assert.equal(ManabaThemeManager.normalizeThemeMode(null), "light");
  assert.equal(ManabaThemeManager.normalizeThemeMode(undefined), "light");
  assert.equal(ManabaThemeManager.normalizeThemeMode(1), "light");
  assert.equal(ManabaThemeManager.normalizeThemeMode({}), "light");
});

test("ManabaThemeManager.applyCachedSync: キャッシュした dark / light を同期適用する", () => {
  // dark キャッシュ
  {
    const doc = makeDocumentRef();
    const storage = makeLocalStorage({ manabaExtThemeCache: "dark" });
    const manager = new ManabaThemeManager(
      {},
      {
        documentRef: doc,
        localStorageRef: storage,
        matchMediaImpl: () => null,
      },
    );
    manager.applyCachedSync();
    assert.equal(doc.dataset.manabaExtTheme, "dark");
    assert.equal(manager.getResolvedTheme(), "dark");
  }
  // light キャッシュ
  {
    const doc = makeDocumentRef();
    const storage = makeLocalStorage({ manabaExtThemeCache: "light" });
    const manager = new ManabaThemeManager(
      {},
      {
        documentRef: doc,
        localStorageRef: storage,
        matchMediaImpl: () => null,
      },
    );
    manager.applyCachedSync();
    assert.equal(doc.dataset.manabaExtTheme, "light");
    assert.equal(manager.getResolvedTheme(), "light");
  }
  // キャッシュなし・不正な値は light
  {
    const doc = makeDocumentRef();
    const manager = new ManabaThemeManager(
      {},
      {
        documentRef: doc,
        localStorageRef: makeLocalStorage(),
        matchMediaImpl: () => null,
      },
    );
    manager.applyCachedSync();
    assert.equal(doc.dataset.manabaExtTheme, "light");

    const doc2 = makeDocumentRef();
    const manager2 = new ManabaThemeManager(
      {},
      {
        documentRef: doc2,
        localStorageRef: makeLocalStorage({ manabaExtThemeCache: "blue" }),
        matchMediaImpl: () => null,
      },
    );
    manager2.applyCachedSync();
    assert.equal(doc2.dataset.manabaExtTheme, "light");
  }
});

test("ManabaThemeManager.applyCachedSync: system キャッシュは OS の配色設定で解決する", () => {
  // OS が dark
  {
    const doc = makeDocumentRef();
    const media = makeMatchMediaMock({ matches: true });
    const manager = new ManabaThemeManager(
      {},
      {
        documentRef: doc,
        localStorageRef: makeLocalStorage({ manabaExtThemeCache: "system" }),
        matchMediaImpl: media.impl,
      },
    );
    manager.applyCachedSync();
    assert.equal(doc.dataset.manabaExtTheme, "dark");
    assert.equal(manager.getResolvedTheme(), "dark");
  }
  // OS が light
  {
    const doc = makeDocumentRef();
    const media = makeMatchMediaMock({ matches: false });
    const manager = new ManabaThemeManager(
      {},
      {
        documentRef: doc,
        localStorageRef: makeLocalStorage({ manabaExtThemeCache: "system" }),
        matchMediaImpl: media.impl,
      },
    );
    manager.applyCachedSync();
    assert.equal(doc.dataset.manabaExtTheme, "light");
    assert.equal(manager.getResolvedTheme(), "light");
  }
});

test("ManabaThemeManager.applyCachedSync: localStorage の例外を安全に無視する", () => {
  const doc = makeDocumentRef();
  const manager = new ManabaThemeManager(
    {},
    {
      documentRef: doc,
      localStorageRef: makeThrowingLocalStorage(),
      matchMediaImpl: () => null,
    },
  );
  // 例外が発生しても同期適用は完了する
  manager.applyCachedSync();
  assert.equal(doc.dataset.manabaExtTheme, "light");
  // キャッシュ保存時の例外も無視される
  manager.updateSettings({ themeMode: "dark" });
  assert.equal(doc.dataset.manabaExtTheme, "dark");
});

test("ManabaThemeManager.updateSettings: テーマ切替とキャッシュ更新を行う", () => {
  const doc = makeDocumentRef();
  const storage = makeLocalStorage();
  const manager = new ManabaThemeManager(
    {},
    {
      documentRef: doc,
      localStorageRef: storage,
      matchMediaImpl: () => null,
    },
  );

  manager.updateSettings({ themeMode: "dark" });
  assert.equal(doc.dataset.manabaExtTheme, "dark");
  assert.equal(storage.getItem("manabaExtThemeCache"), "dark");
  assert.equal(manager.getResolvedTheme(), "dark");

  manager.updateSettings({ themeMode: "light" });
  assert.equal(doc.dataset.manabaExtTheme, "light");
  assert.equal(storage.getItem("manabaExtThemeCache"), "light");

  // 不正な値は light に正規化される
  manager.updateSettings({ themeMode: "blue" as ThemeMode });
  assert.equal(doc.dataset.manabaExtTheme, "light");
  assert.equal(storage.getItem("manabaExtThemeCache"), "light");

  // init も同じ経路で適用される
  manager.init({ themeMode: "dark" });
  assert.equal(doc.dataset.manabaExtTheme, "dark");
  assert.equal(storage.getItem("manabaExtThemeCache"), "dark");
});

test("ManabaThemeManager: system モードは OS テーマ変更に追従し他モードでリスナーを解除する", () => {
  const doc = makeDocumentRef();
  const storage = makeLocalStorage();
  const media = makeMatchMediaMock({ matches: false });
  const manager = new ManabaThemeManager(
    {},
    {
      documentRef: doc,
      localStorageRef: storage,
      matchMediaImpl: media.impl,
    },
  );

  manager.updateSettings({ themeMode: "system" });
  assert.equal(doc.dataset.manabaExtTheme, "light");
  assert.equal(media.state.changeListeners.size, 1);
  assert.equal(storage.getItem("manabaExtThemeCache"), "system");

  // OS が dark に切り替わるとリアルタイムに追従する
  media.fireChange(true);
  assert.equal(doc.dataset.manabaExtTheme, "dark");
  assert.equal(manager.getResolvedTheme(), "dark");

  media.fireChange(false);
  assert.equal(doc.dataset.manabaExtTheme, "light");

  // light へ切り替えるとリスナーが解除され以後は追従しない
  manager.updateSettings({ themeMode: "light" });
  assert.equal(media.state.changeListeners.size, 0);
  assert.equal(doc.dataset.manabaExtTheme, "light");
  media.fireChange(true);
  assert.equal(doc.dataset.manabaExtTheme, "light");

  // dark へ切り替えてもリスナーは登録されない
  manager.updateSettings({ themeMode: "dark" });
  assert.equal(media.state.changeListeners.size, 0);
  assert.equal(doc.dataset.manabaExtTheme, "dark");
  media.fireChange(false);
  assert.equal(doc.dataset.manabaExtTheme, "dark");
});

test("ManabaThemeManager: 旧式 addListener のみの matchMedia でも追従と解除が動作する", () => {
  const doc = makeDocumentRef();
  const media = makeMatchMediaMock({ matches: false, legacy: true });
  const manager = new ManabaThemeManager(
    {},
    {
      documentRef: doc,
      localStorageRef: makeLocalStorage(),
      matchMediaImpl: media.impl,
    },
  );

  manager.updateSettings({ themeMode: "system" });
  assert.equal(media.state.changeListeners.size, 1);
  assert.equal(doc.dataset.manabaExtTheme, "light");

  media.fireChange(true);
  assert.equal(doc.dataset.manabaExtTheme, "dark");

  manager.updateSettings({ themeMode: "light" });
  assert.equal(media.state.changeListeners.size, 0);
  media.fireChange(false);
  assert.equal(doc.dataset.manabaExtTheme, "light");
});

test("ManabaThemeManager.destroy: リスナーを解除し data 属性を削除する", () => {
  const doc = makeDocumentRef();
  const media = makeMatchMediaMock({ matches: true });
  const manager = new ManabaThemeManager(
    {},
    {
      documentRef: doc,
      localStorageRef: makeLocalStorage(),
      matchMediaImpl: media.impl,
    },
  );

  manager.updateSettings({ themeMode: "system" });
  assert.equal(doc.dataset.manabaExtTheme, "dark");
  assert.equal(media.state.changeListeners.size, 1);

  manager.destroy();
  assert.equal(media.state.changeListeners.size, 0);
  assert.equal("manabaExtTheme" in doc.dataset, false);

  // 解除後は OS 変更を追従しない
  media.fireChange(false);
  assert.equal("manabaExtTheme" in doc.dataset, false);
});
