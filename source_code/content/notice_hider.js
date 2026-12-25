// content/notice_hider.js — manaba 標準の「一覧から非表示」設定を通知表示にも反映する制御

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  const COURSE_LINK_RE = /^course_\d+$/;
  const ASSIGNMENT_LINK_RE = /^course_\d+_(?:query|survey|report|project|drill)_\d+$/;
  const ASSIGNMENT_TYPE_LINK_RE = /^course_\d+_(?:query|survey|report|project|drill)$/;
  const HOME_DEADLINE_ON_SRC_RE = /coursedeadline-on\.png$/i;

  function normalizeText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function extractDate(text) {
    const match = String(text || "").match(/\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?/);
    return match ? match[0].replace(/\s+/g, " ").trim() : "";
  }

  function pathnameSegment(urlLike) {
    try {
      const parsed = new URL(String(urlLike || ""), "https://cit.manaba.jp/ct/");
      return parsed.pathname.split("/").filter(Boolean).pop() || "";
    } catch {
      return String(urlLike || "").split(/[?#/]/).filter(Boolean).pop() || "";
    }
  }

  function parseAssignmentId(segment) {
    const match = String(segment || "").match(/_(\d+)$/);
    return match ? match[1] : "";
  }

  function parseCourseId(segment) {
    const text = String(segment || "");
    const courseMatch = text.match(/^course_(\d+)(?:_|$)/);
    if (courseMatch) return courseMatch[1];
    const pageMatch = text.match(/^page_\d+c(\d+)(?:_|$)/);
    return pageMatch ? pageMatch[1] : "";
  }

  /**
   * 課題の同一性を表すキーを生成する
   * @param {string} assignmentId
   * @returns {string}
   */
  function buildAssignmentKey(assignmentId) {
    return `assignment:${String(assignmentId || "").trim()}`;
  }

  /**
   * 未提出課題一覧の行から課題情報を抽出する
   * @param {Element} row
   * @returns {object | null}
   */
  function extractAssignmentFromRow(row) {
    if (!row || typeof row.querySelectorAll !== "function") return null;

    const titleBox = row.querySelector?.(".myassignments-title");
    const titleAnchor = titleBox?.querySelector?.("a[href]") ||
      [...row.querySelectorAll("a[href]")].find((a) => {
        const segment = pathnameSegment(a.getAttribute?.("href") || a.href || "");
        return ASSIGNMENT_LINK_RE.test(segment);
      });
    if (!titleAnchor) return null;

    const titleHref = titleAnchor.getAttribute?.("href") || titleAnchor.href || "";
    const titleSegment = pathnameSegment(titleHref);
    const assignmentId = parseAssignmentId(titleSegment);
    if (!assignmentId) return null;
    const title = normalizeText(titleAnchor.textContent);

    const allAnchors = [...row.querySelectorAll("a[href]")];
    let typeLabel = "";
    let typeSegment = "";
    for (const anchor of allAnchors) {
      if (anchor === titleAnchor) continue;
      const segment = pathnameSegment(anchor.getAttribute?.("href") || anchor.href || "");
      if (ASSIGNMENT_TYPE_LINK_RE.test(segment)) {
        typeLabel = normalizeText(anchor.textContent);
        typeSegment = segment;
        break;
      }
    }

    const courseBox = row.querySelector?.(".mycourse-title");
    const courseAnchor = courseBox?.querySelector?.("a[href]") ||
      allAnchors.find((a) => {
        const segment = pathnameSegment(a.getAttribute?.("href") || a.href || "");
        return COURSE_LINK_RE.test(segment);
      });
    const courseHref = courseAnchor?.getAttribute?.("href") || courseAnchor?.href || "";
    const courseSegment = pathnameSegment(courseHref);
    const courseId = parseCourseId(courseSegment);
    const courseName = courseAnchor ? normalizeText(courseAnchor.textContent) : "";

    const cells = typeof row.querySelectorAll === "function"
      ? [...row.querySelectorAll("td, th")]
      : [];
    let deadline = "";
    for (const cell of cells) {
      const found = extractDate(cell.textContent || "");
      if (found) {
        deadline = found;
        break;
      }
    }

    let url = titleHref;
    try {
      url = new URL(titleHref, "https://cit.manaba.jp/ct/").href;
    } catch {
      // keep raw href
    }

    return {
      key: buildAssignmentKey(assignmentId),
      assignmentId,
      courseId,
      courseName,
      typeLabel,
      typeSegment,
      title,
      deadline,
      url,
      kind: "assignment",
    };
  }

  /**
   * ホーム画面のコースセルからコース情報を抽出する
   * @param {Element} img
   * @returns {object | null}
   */
  function extractHomeCourse(img) {
    if (!img) return null;
    const cell = img.closest?.("td") || img.parentElement;
    if (!cell || typeof cell.querySelectorAll !== "function") return null;

    const links = [...cell.querySelectorAll("a[href]")];
    const courseAnchor = links.find((a) => {
      const segment = pathnameSegment(a.getAttribute?.("href") || a.href || "");
      return COURSE_LINK_RE.test(segment);
    });
    if (!courseAnchor) return null;

    const segment = pathnameSegment(courseAnchor.getAttribute?.("href") || courseAnchor.href || "");
    const courseId = parseCourseId(segment);
    if (!courseId) return null;

    return {
      courseId,
      courseName: normalizeText(courseAnchor.textContent),
      kind: "course",
    };
  }

  function stripTags(html) {
    return String(html || "").replace(/<[^>]*>/g, " ");
  }

  /**
   * 未提出課題一覧 HTML を文字列から直接解析する（DOMParser が無い環境向けフォールバック）
   * @param {string} html
   * @returns {object[]}
   */
  function parseAssignmentsFromHtmlString(html) {
    const source = String(html || "");
    const results = [];
    const seen = new Set();
    const anchorRe = /<a\b[^>]*\bhref\s*=\s*(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = anchorRe.exec(source)) !== null) {
      const href = match[2] || "";
      const segment = pathnameSegment(href);
      if (!ASSIGNMENT_LINK_RE.test(segment)) continue;

      const assignmentId = parseAssignmentId(segment);
      if (!assignmentId || assignmentId === "listedit") continue;
      if (seen.has(assignmentId)) continue;

      const rowStart = source.lastIndexOf("<tr", match.index);
      const rowEnd = source.indexOf("</tr>", match.index);
      const rowHtml = rowStart >= 0 && rowEnd >= 0
        ? source.slice(rowStart, rowEnd + 5)
        : source.slice(Math.max(0, match.index - 2000), match.index + 2000);

      let typeLabel = "";
      let typeSegment = "";
      let courseIdFound = "";
      let courseName = "";
      const rowAnchorRe = /<a\b[^>]*\bhref\s*=\s*(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/gi;
      let rowMatch;
      while ((rowMatch = rowAnchorRe.exec(rowHtml)) !== null) {
        const rowHref = rowMatch[2] || "";
        const rowSegment = pathnameSegment(rowHref);
        if (ASSIGNMENT_TYPE_LINK_RE.test(rowSegment) && !typeLabel) {
          typeLabel = normalizeText(stripTags(rowMatch[3] || ""));
          typeSegment = rowSegment;
        }
        if (COURSE_LINK_RE.test(rowSegment)) {
          courseIdFound = parseCourseId(rowSegment);
          courseName = normalizeText(stripTags(rowMatch[3] || ""));
        }
      }

      if (!courseIdFound) {
        const courseMatch = segment.match(/^course_(\d+)_/);
        courseIdFound = courseMatch ? courseMatch[1] : "";
      }

      const title = normalizeText(stripTags(match[3] || ""));
      const deadline = extractDate(stripTags(rowHtml));
      let url = href;
      try {
        url = new URL(href, "https://cit.manaba.jp/ct/").href;
      } catch {
        // keep raw href
      }

      seen.add(assignmentId);
      results.push({
        key: buildAssignmentKey(assignmentId),
        assignmentId,
        courseId: courseIdFound,
        courseName,
        typeLabel,
        typeSegment,
        title,
        deadline,
        url,
        kind: "assignment",
      });
    }
    return results;
  }

  /**
   * 一覧から非表示にチェックされた課題 ID 一覧を HTML 文字列から抽出する
   * @param {string} html
   * @returns {string[]}
   */
  function parseMaskedAssignmentIds(html) {
    const source = String(html || "");
    const ids = new Set();
    const inputRe =
      /<input\b[^>]*\bname\s*=\s*(["'])maskoid\1[^>]*\bvalue\s*=\s*(["'])([^"']+)\2[^>]*>/gi;
    let match;
    while ((match = inputRe.exec(source)) !== null) {
      const tag = match[0] || "";
      if (/\bchecked\b/i.test(tag)) {
        const id = String(match[3] || "").trim();
        if (id) ids.add(id);
      }
    }
    // name と value の順序が逆のケースにも対応する
    const inputRe2 =
      /<input\b[^>]*\bvalue\s*=\s*(["'])([^"']+)\1[^>]*\bname\s*=\s*(["'])maskoid\3[^>]*>/gi;
    while ((match = inputRe2.exec(source)) !== null) {
      const tag = match[0] || "";
      if (/\bchecked\b/i.test(tag)) {
        const id = String(match[2] || "").trim();
        if (id) ids.add(id);
      }
    }
    return [...ids];
  }

  /**
   * 未提出通知の反映クラス。
   * manaba 標準の「一覧から非表示にする課題の選択」（home_library_query_listedit）で
   * チェックされた課題を、ホーム画面の赤い未提出アイコン・コーストップの未回答バッジ・
   * 未提出件数表示から除外する。課題自体の非表示は manaba 標準機能に委ねる。
   */
  class ManabaNoticeHider {
    /**
     * @param {object} config
     * @param {{
     *   documentRef?: Document,
     *   locationRef?: Location,
     *   fetchImpl?: typeof fetch,
     *   storageGet?: (keys: any) => Promise<any>,
     *   storageSet?: (items: object) => Promise<void>
     * }} [options]
     */
    constructor(config, options = {}) {
      this.config = config;
      this.doc = options.documentRef || globalThis.document;
      this.loc = options.locationRef || globalThis.location;
      this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
      this.storageGet = options.storageGet ||
        ((keys) => root.BrowserApi.storageGet(keys));
      this.storageSet = options.storageSet ||
        ((items) => root.BrowserApi.storageSet(items));
      this.enabled = true;
      this.maskedAssignmentIds = new Set();
      this.maskedAssignments = [];
      this.knownCountsByCourse = new Map();
      this.totalKnownAssignments = 0;
      this.observer = null;
      this.scanTimer = null;
      this.hasCache = false;
      this.listEditLoaded = false;
      this.domReadyBound = false;
      this.pageshowBound = false;
      this.boundDomReadyHandler = () => {
        if (this.enabled) {
          this.apply();
          this.#startObserver();
          this.#maybeMarkNoticeReady();
        } else {
          this.#setNoticeDisabled(true);
          this.#unapplyAll();
          this.#markNoticeReady();
        }
      };
    }

    get storageKey() {
      return this.config?.storageKeys?.hiddenNotices || "manabaExtHiddenNotices";
    }

    async init(settings = {}) {
      this.enabled = Boolean(settings.noticeHideEnabled ?? true);
      this.#bindLifecycleListeners();
      if (!this.enabled) {
        // content.css の FOUC 回避用非表示を必ず解除する
        this.#setNoticeDisabled(true);
        this.#unapplyAll();
        this.#markNoticeReady();
        return;
      }
      this.#setNoticeDisabled(false);
      // FOUC 回避: キャッシュがあれば即座に適用し、取得完了後に再適用する
      await this.#loadLegacyCache();
      if (!this.enabled) return;
      this.apply();
      this.#startObserver();
      this.#maybeMarkNoticeReady();
      await this.#loadFromListEdit();
      if (!this.enabled) return;
      this.apply();
      this.#startObserver();
      this.#maybeMarkNoticeReady();
    }

    updateSettings(settings = {}) {
      const prevEnabled = this.enabled;
      this.enabled = Boolean(settings.noticeHideEnabled ?? true);
      if (!this.enabled) {
        this.#stopObserver();
        this.#setNoticeDisabled(true);
        this.#unapplyAll();
        this.#markNoticeReady();
      } else if (!prevEnabled) {
        this.#setNoticeDisabled(false);
        this.#bindLifecycleListeners();
        void this.#loadFromListEdit().then(() => {
          if (this.enabled) {
            this.apply();
            this.#startObserver();
            this.#maybeMarkNoticeReady();
          }
        });
      }
    }

    #markNoticeReady() {
      if (this.doc?.documentElement?.dataset) {
        this.doc.documentElement.dataset.manabaExtNoticeReady = "true";
      }
    }

    #setNoticeDisabled(disabled) {
      const dataset = this.doc?.documentElement?.dataset;
      if (!dataset) return;
      if (disabled) {
        dataset.manabaExtNoticeDisabled = "true";
      } else {
        delete dataset.manabaExtNoticeDisabled;
      }
    }

    #maybeMarkNoticeReady() {
      if (!this.enabled) {
        this.#markNoticeReady();
        return;
      }
      if (this.doc?.readyState === "loading") return;
      if (this.hasCache || this.listEditLoaded) {
        this.#markNoticeReady();
      }
    }

    #bindLifecycleListeners() {
      if (
        !this.domReadyBound &&
        this.doc?.readyState === "loading" &&
        typeof this.doc.addEventListener === "function"
      ) {
        this.domReadyBound = true;
        this.doc.addEventListener("DOMContentLoaded", this.boundDomReadyHandler, { once: true });
      }
      if (!this.pageshowBound && typeof globalThis.addEventListener === "function") {
        this.pageshowBound = true;
        globalThis.addEventListener("pageshow", (event) => {
          if (event?.persisted && this.enabled) {
            void this.#loadFromListEdit().then(() => {
              if (this.enabled) this.apply();
            });
          }
        });
      }
    }

    destroy() {
      this.#stopObserver();
      this.doc?.removeEventListener?.("DOMContentLoaded", this.boundDomReadyHandler);
      this.domReadyBound = false;
    }

    async #loadFromListEdit() {
      try {
        let html = await this.#fetchListEditHtml();
        if (!html) {
          // ページ読み込み直後はセッション未確立で空振りすることがあるため 1 回だけ再試行する
          await new Promise((resolve) => globalThis.setTimeout(resolve, 400));
          html = await this.#fetchListEditHtml();
        }
        if (!html) {
          await this.#loadLegacyCache();
          return;
        }
        const maskedIds = parseMaskedAssignmentIds(html);
        this.maskedAssignmentIds = new Set(maskedIds);

        const assignments = ManabaNoticeHider.parseAssignmentsFromHtml(html, "");
        this.maskedAssignments = assignments.filter((a) =>
          this.maskedAssignmentIds.has(String(a.assignmentId))
        );
        this.totalKnownAssignments = assignments.length;
        this.knownCountsByCourse = new Map();
        for (const assignment of assignments) {
          if (assignment.courseId) {
            this.knownCountsByCourse.set(
              assignment.courseId,
              (this.knownCountsByCourse.get(assignment.courseId) || 0) + 1,
            );
          }
        }

        await this.#saveCache();
      } catch {
        await this.#loadLegacyCache();
      } finally {
        this.listEditLoaded = true;
      }
    }

    async #loadLegacyCache() {
      try {
        const stored = await this.storageGet(this.storageKey);
        const list = stored?.[this.storageKey];
        if (Array.isArray(list)) {
          this.hasCache = true;
        }
        const items = Array.isArray(list)
          ? list.filter((item) => item && typeof item === "object")
          : [];
        this.maskedAssignments = items;
        this.maskedAssignmentIds = new Set(
          items.map((item) => (item?.assignmentId ? String(item.assignmentId) : "")).filter(
            Boolean,
          ),
        );
        // キャッシュが空のときはコース別総数を割り出せないため、件数ベースの判定に切り替える
        this.totalKnownAssignments = items.length;
        this.knownCountsByCourse = new Map();
        for (const item of items) {
          if (item?.courseId) {
            this.knownCountsByCourse.set(
              String(item.courseId),
              (this.knownCountsByCourse.get(String(item.courseId)) || 0) + 1,
            );
          }
        }
      } catch {
        this.maskedAssignments = [];
        this.maskedAssignmentIds = new Set();
      }
    }

    async #saveCache() {
      try {
        await this.storageSet({ [this.storageKey]: this.maskedAssignments });
      } catch {
        // キャッシュ保存の失敗は通知反映に影響しない
      }
    }

    async #fetchListEditHtml() {
      let url = "https://cit.manaba.jp/ct/home_library_query_listedit";
      try {
        if (this.loc?.href && /^https?:/i.test(this.loc.href)) {
          url = new URL("/ct/home_library_query_listedit", this.loc.href).href;
        }
      } catch {
        // fallback to default
      }
      const isValidListEditHtml = (html) =>
        typeof html === "string" &&
        (html.includes("maskoid") || html.includes("home_library_query"));
      // Firefox コンテンツスクリプトの fetch は空振りすることがあるため、
      // 直接取得が空の場合は background 経由にフォールバックする
      if (typeof this.fetchImpl === "function") {
        try {
          const response = await this.fetchImpl(url, { credentials: "include" });
          if (response?.ok && typeof response.text === "function") {
            const html = await response.text();
            if (isValidListEditHtml(html)) return html;
          }
        } catch {
          // background フォールバックへ
        }
      }
      try {
        const bgRes = await root.BrowserApi.sendMessage({
          type: "FETCH_MANABA_HTML",
          url,
        });
        if (bgRes?.ok && isValidListEditHtml(bgRes.html)) {
          return bgRes.html;
        }
      } catch {
        // 取得失敗時はキャッシュで代替する
      }
      return "";
    }

    #maskedCountForCourse(courseId, typeSegment = "") {
      if (!courseId) return 0;
      let count = 0;
      for (const item of this.maskedAssignments) {
        if (!item?.courseId || String(item.courseId) !== String(courseId)) continue;
        if (typeSegment && item.typeSegment !== typeSegment) continue;
        count++;
      }
      return count;
    }

    #isMaskedAssignment(assignment) {
      if (!assignment?.assignmentId) return false;
      return this.maskedAssignmentIds.has(String(assignment.assignmentId));
    }

    /**
     * 現在の画面の通知表示を、標準機能で非表示にした課題分だけ差し引く
     */
    apply() {
      if (!this.enabled || typeof this.doc?.querySelectorAll !== "function") return;
      this.#applyToHomeDeadlineIcons();
      this.#applyToCourseBadges();
      this.#applyToUnreadCounts();
      this.observer?.takeRecords?.();
    }

    #unapplyAll() {
      this.doc?.querySelectorAll?.("img").forEach((img) => {
        if (HOME_DEADLINE_ON_SRC_RE.test(img.src || img.getAttribute?.("src") || "")) {
          img.dataset.manabaExtIgnoredAssignment = "false";
        } else if (img.dataset.manabaExtIgnoredAssignment === "true") {
          img.dataset.manabaExtIgnoredAssignment = "false";
        }
      });
      this.doc?.querySelectorAll?.("span.my-unreadcount").forEach((el) => {
        const original = el.dataset.manabaExtOriginalCount;
        if (original != null && original !== "") {
          el.textContent = original;
          delete el.dataset.manabaExtOriginalCount;
        }
        if (el.dataset.manabaExtIgnoredAssignment === "true") {
          el.dataset.manabaExtIgnoredAssignment = "false";
        }
      });
    }

    #startObserver() {
      const target = this.doc?.documentElement || this.doc?.body;
      if (this.observer || typeof MutationObserver !== "function" || !target) return;
      this.observer = new MutationObserver((mutations) => {
        if (!this.enabled) return;
        const hasExternal = mutations.some((m) =>
          ManabaNoticeHider.#hasExternalNodes(m.addedNodes)
        );
        if (!hasExternal) return;
        if (this.doc?.readyState === "loading") {
          this.apply();
          return;
        }
        if (this.scanTimer !== null) return;
        this.scanTimer = globalThis.setTimeout(() => {
          this.scanTimer = null;
          if (this.enabled) this.apply();
        }, 150);
      });
      this.observer.observe(target, { childList: true, subtree: true });
    }

    #stopObserver() {
      if (this.scanTimer !== null) {
        globalThis.clearTimeout(this.scanTimer);
        this.scanTimer = null;
      }
      this.observer?.disconnect();
      this.observer = null;
    }

    static #hasExternalNodes(nodeList) {
      if (!nodeList || nodeList.length === 0) return false;
      for (const node of nodeList) {
        if (node?.nodeType !== 1) continue;
        if (!node.dataset?.manabaExtAction && !node.dataset?.manabaExtDialog) {
          return true;
        }
      }
      return false;
    }

    #pagePathname() {
      const href = this.loc?.href || "";
      try {
        return new URL(href).pathname;
      } catch {
        return href;
      }
    }

    #currentCourseId() {
      const segment = this.#pagePathname().split("/").filter(Boolean).pop() || "";
      return parseCourseId(segment);
    }

    #applyToHomeDeadlineIcons() {
      const icons = [...(this.doc?.querySelectorAll?.("img") || [])].filter((img) =>
        HOME_DEADLINE_ON_SRC_RE.test(img.src || img.getAttribute?.("src") || "")
      );
      for (const img of icons) {
        const course = extractHomeCourse(img);
        if (!course) {
          if (img.dataset.manabaExtIgnoredAssignment === "true") {
            img.dataset.manabaExtIgnoredAssignment = "false";
          }
          continue;
        }

        const maskedCount = this.#maskedCountForCourse(course.courseId);
        const totalKnown = this.knownCountsByCourse.get(String(course.courseId)) || 0;

        // 総数が分からない場合（キャッシュのみ）は、そのコースに非表示課題が
        // 1 件でも含まれていれば赤マークを消す
        const hideByCacheOnly = totalKnown === 0 && maskedCount > 0;
        if (hideByCacheOnly || (totalKnown > 0 && maskedCount >= totalKnown && maskedCount > 0)) {
          img.dataset.manabaExtIgnoredAssignment = "true";
        } else {
          // FOUC 回避の早期非表示（content.css）を、対象外コースについては復元する
          img.dataset.manabaExtIgnoredAssignment = "false";
          if (typeof img.style?.removeProperty === "function") {
            img.style.removeProperty("display");
          }
        }
      }
    }

    #applyToCourseBadges() {
      const currentCourseId = this.#currentCourseId();

      const badges = this.doc.querySelectorAll?.("span.my-unreadcount") || [];
      for (const badge of badges) {
        const container = badge.closest?.("li") || badge.closest?.("a[href]") ||
          badge.parentElement;
        if (!container || typeof container.querySelectorAll !== "function") continue;

        const anchors = container.tagName === "A"
          ? [container]
          : [...container.querySelectorAll("a[href]")];
        const typeSegment = anchors
          .map((a) => pathnameSegment(a.getAttribute?.("href") || a.href || ""))
          .find((seg) => ASSIGNMENT_TYPE_LINK_RE.test(seg));
        if (!typeSegment) continue;

        const courseId = parseCourseId(typeSegment) || currentCourseId;
        if (!courseId) continue;

        this.#adjustCountBadge(badge, this.#maskedCountForCourse(courseId, typeSegment));
      }
    }

    #applyToUnreadCounts() {
      const badges = this.doc.querySelectorAll?.("span.my-unreadcount") || [];
      for (const badge of badges) {
        const container = badge.closest?.("li");
        if (!container) continue;

        const hrefs = typeof container.querySelectorAll === "function"
          ? [...container.querySelectorAll("a[href]")].map((a) =>
            pathnameSegment(a.getAttribute?.("href") || a.href || "")
          )
          : [];
        const isAssignmentCount = hrefs.some((segment) => /home_library_query/.test(segment));
        if (!isAssignmentCount) continue;

        this.#adjustCountBadge(badge, this.maskedAssignmentIds.size);
      }
    }

    #adjustCountBadge(badge, subtract) {
      if (!badge) return;
      if (subtract <= 0) {
        const original = badge.dataset.manabaExtOriginalCount;
        if (original != null && original !== "") {
          badge.textContent = original;
          delete badge.dataset.manabaExtOriginalCount;
        }
        if (badge.dataset.manabaExtIgnoredAssignment === "true") {
          badge.dataset.manabaExtIgnoredAssignment = "false";
        }
        return;
      }

      const originalText = badge.dataset.manabaExtOriginalCount != null
        ? badge.dataset.manabaExtOriginalCount
        : normalizeText(badge.textContent);
      const originalCount = Number.parseInt(originalText, 10);
      if (!Number.isFinite(originalCount)) return;

      if (badge.dataset.manabaExtOriginalCount == null) {
        badge.dataset.manabaExtOriginalCount = originalText;
      }

      const adjusted = Math.max(0, originalCount - subtract);
      if (adjusted <= 0) {
        badge.dataset.manabaExtIgnoredAssignment = "true";
        badge.textContent = "0";
      } else {
        badge.dataset.manabaExtIgnoredAssignment = "false";
        badge.textContent = String(adjusted);
      }
    }

    /**
     * 未提出課題一覧 HTML（listedit 画面を含む）から課題一覧を抽出する
     * @param {string} html
     * @param {string} courseId
     * @returns {object[]}
     */
    static parseAssignmentsFromHtml(html, courseId) {
      if (typeof DOMParser === "function") {
        const parser = new DOMParser();
        const doc = parser.parseFromString(String(html || ""), "text/html");
        const boxes = doc.querySelectorAll(".myassignments-title");
        const results = [];
        for (const box of boxes) {
          const row = box.closest?.("tr") || box.parentElement;
          if (!row) continue;
          const assignment = extractAssignmentFromRow(row);
          if (!assignment) continue;
          if (courseId && String(assignment.courseId) !== String(courseId)) continue;
          results.push(assignment);
        }
        if (results.length > 0) return results;
      }
      const parsed = parseAssignmentsFromHtmlString(html);
      if (!courseId) return parsed;
      return parsed.filter((a) => String(a.courseId) === String(courseId));
    }

    static parseMaskedAssignmentIds(html) {
      return parseMaskedAssignmentIds(html);
    }

    static extractAssignmentFromRow(row) {
      return extractAssignmentFromRow(row);
    }

    static extractHomeCourse(img) {
      return extractHomeCourse(img);
    }

    static buildAssignmentKey(assignmentId) {
      return buildAssignmentKey(assignmentId);
    }
  }

  root.ManabaNoticeHider = ManabaNoticeHider;
  root.buildAssignmentKey = buildAssignmentKey;
  root.extractAssignmentFromRow = extractAssignmentFromRow;
  root.extractHomeCourse = extractHomeCourse;
  root.parseMaskedAssignmentIds = parseMaskedAssignmentIds;
})();
