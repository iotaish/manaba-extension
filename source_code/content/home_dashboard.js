// content/home_dashboard.js — /ct/home ダッシュボード拡張
// (締切ウィジェット F1 / アイコン直行リンク F2 / 時間割整理 F3 / 未読ニュースまとめ F10b)
// 依存: shared/deadline_utils.js (globalThis.ManabaExt.DeadlineUtils) が先に読み込まれていること。

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  // /ct/home およびステータス・年度フィルタ付き（home_, home__past, home___y2026, home_course* 等）
  const HOME_PATH_RE = /^\/ct\/home(?:_(?:course)?(?:_(?:past|upcoming|all)?(?:_y\d+)?)?)?\/?$/;
  const LIBRARY_QUERY_PATH_RE = /\/ct\/home_library_query\/?$/;
  const COURSE_LIST_ROW_SELECTOR = "tr.courselist-c, tr.courselist-r";
  const COURSE_WEEKLY_CELL_SELECTOR = ".courselistweekly-c, .courselistweekly-r";
  const COURSE_LINK_RE = /^course_(\d+)$/;
  const ASSIGNMENT_LINK_RE = /^course_\d+_(?:query|survey|report|project|drill)_\d+$/;
  const NEWS_ITEM_SEGMENT_RE = /^course_(\d+)_news_(\d+)$/;
  const DATE_TEXT_RE = /\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?/g;
  const NEWS_ON_ICON_SRC_RE = /icon_coursenews_on\.png$/i;
  const DEFAULT_BASE_HREF = "https://cit.manaba.jp/ct/";
  const ICS_FILENAME = "manaba-deadlines.ics";
  const ICS_CONTENT_TYPE = "text/calendar;charset=utf-8";

  const STATUS_ICON_PATTERNS = [
    ["coursenews", /icon_coursenews_(?:on|off)\.png$/i],
    ["coursedeadline", /icon-coursedeadline-(?:on|off)\.png$/i],
    ["coursegrad", /icon-coursegrad-(?:on|off)\.png$/i],
    ["coursethread", /icon_coursethread_(?:on|off)\.png$/i],
    ["collist_individual", /icon_collist_individual-(?:on|off)\.png$/i],
  ];

  const DEFAULT_STATUS_LABELS = {
    coursenews: "ニュース",
    coursedeadline: "未提出課題",
    coursegrad: "成績",
    coursethread: "掲示板",
    collist_individual: "個別指導コレクション",
  };

  /**
   * DeadlineUtils を遅延参照する（読み込み順に依存しないため）
   * @returns {object}
   */
  function deadlineUtils() {
    const utils = root.DeadlineUtils;
    if (!utils) {
      throw new Error("DeadlineUtils (shared/deadline_utils.js) が読み込まれていません");
    }
    return utils;
  }

  function normalizeText(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
  }

  function stripTags(html) {
    return String(html ?? "").replace(/<[^>]*>/g, " ");
  }

  function pathnameSegment(urlLike) {
    try {
      const parsed = new URL(String(urlLike || ""), DEFAULT_BASE_HREF);
      return parsed.pathname.split("/").filter(Boolean).pop() || "";
    } catch {
      return String(urlLike || "").split(/[?#/]/).filter(Boolean).pop() || "";
    }
  }

  function parseCourseId(segment) {
    const match = String(segment || "").match(/^course_(\d+)(?:_|$)/);
    return match ? match[1] : "";
  }

  function resolveUrl(href, baseHref) {
    try {
      return new URL(String(href || ""), baseHref || DEFAULT_BASE_HREF).href;
    } catch {
      return "";
    }
  }

  function extractFirstDateText(text) {
    const matches = String(text || "").match(DATE_TEXT_RE);
    return matches && matches.length > 0 ? matches[0] : "";
  }

  // 受付開始日時と受付終了日時が並ぶ行では、末尾の日時が締切（受付終了日時）になる
  function extractLastDateText(text) {
    const matches = String(text || "").match(DATE_TEXT_RE);
    return matches && matches.length > 0 ? matches[matches.length - 1] : "";
  }

  function detectStatusIconType(src) {
    const text = String(src || "");
    for (const [type, pattern] of STATUS_ICON_PATTERNS) {
      if (pattern.test(text)) return type;
    }
    return "";
  }

  /**
   * ステータスアイコン img から同一セル／行のコースアンカーを探してコース情報を抽出する
   * @param {Element} img
   * @returns {{ courseId: string, courseName: string } | null}
   */
  function extractCourseFromIcon(img) {
    if (!img) return null;
    const containers = [
      img.closest?.("td"),
      img.closest?.("[onclick]"),
      img.closest?.("tr"),
      img.parentElement?.parentElement,
    ];
    for (const container of containers) {
      if (!container || typeof container.querySelectorAll !== "function") continue;
      for (const anchor of [...container.querySelectorAll("a[href]")]) {
        const segment = pathnameSegment(anchor.getAttribute?.("href") || anchor.href || "");
        const match = segment.match(COURSE_LINK_RE);
        if (match) {
          return { courseId: match[1], courseName: normalizeText(anchor.textContent) };
        }
      }
    }
    return null;
  }

  /**
   * 未提出課題一覧の行（DOM）から課題情報を抽出する
   * @param {Element} row
   * @param {string} baseHref
   * @returns {object | null}
   */
  function extractAssignmentFromRow(row, baseHref) {
    if (!row || typeof row.querySelector !== "function") return null;
    const anchors = [...(row.querySelectorAll?.("a[href]") || [])];
    const titleBox = row.querySelector(".myassignments-title");
    const titleAnchor = titleBox?.querySelector?.("a[href]") ||
      anchors.find((a) =>
        ASSIGNMENT_LINK_RE.test(pathnameSegment(a.getAttribute?.("href") || a.href || ""))
      );
    if (!titleAnchor) return null;
    const href = titleAnchor.getAttribute?.("href") || titleAnchor.href || "";
    const segment = pathnameSegment(href);
    if (!ASSIGNMENT_LINK_RE.test(segment)) return null;
    const idMatch = segment.match(/_(\d+)$/);
    if (!idMatch) return null;
    const courseAnchor = row.querySelector?.(".mycourse-title")?.querySelector?.("a[href]") ||
      anchors.find((a) =>
        COURSE_LINK_RE.test(pathnameSegment(a.getAttribute?.("href") || a.href || ""))
      );
    const courseSegment = courseAnchor
      ? pathnameSegment(courseAnchor.getAttribute?.("href") || courseAnchor.href || "")
      : "";
    const deadline = extractLastDateText(row.textContent || "");
    return {
      key: `assignment:${idMatch[1]}`,
      assignmentId: idMatch[1],
      courseId: parseCourseId(courseSegment) || parseCourseId(segment),
      courseName: courseAnchor ? normalizeText(courseAnchor.textContent) : "",
      title: normalizeText(titleAnchor.textContent),
      deadline,
      deadlineMs: deadlineUtils().parseDeadline(deadline),
      url: resolveUrl(href, baseHref),
      kind: "assignment",
    };
  }

  /**
   * 未提出課題一覧 HTML を文字列から直接解析する（DOMParser が無い環境向けフォールバック）
   * @param {string} html
   * @param {string} baseHref
   * @returns {object[]}
   */
  function parseAssignmentsFromHtmlString(html, baseHref) {
    const source = String(html || "");
    const results = [];
    const seen = new Set();
    const anchorRe = /<a\b[^>]*\bhref\s*=\s*(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = anchorRe.exec(source)) !== null) {
      const href = match[2] || "";
      const segment = pathnameSegment(href);
      if (!ASSIGNMENT_LINK_RE.test(segment)) continue;
      const idMatch = segment.match(/_(\d+)$/);
      if (!idMatch || seen.has(idMatch[1])) continue;
      const assignmentId = idMatch[1];

      const rowStart = source.lastIndexOf("<tr", match.index);
      const rowEnd = source.indexOf("</tr>", match.index);
      const rowHtml = rowStart >= 0 && rowEnd >= 0
        ? source.slice(rowStart, rowEnd + 5)
        : source.slice(Math.max(0, match.index - 2000), match.index + 2000);

      let courseId = parseCourseId(segment);
      let courseName = "";
      const rowAnchorRe = /<a\b[^>]*\bhref\s*=\s*(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/gi;
      let rowMatch;
      while ((rowMatch = rowAnchorRe.exec(rowHtml)) !== null) {
        const rowSegment = pathnameSegment(rowMatch[2] || "");
        const courseMatch = rowSegment.match(COURSE_LINK_RE);
        if (courseMatch) {
          courseId = courseMatch[1];
          courseName = normalizeText(stripTags(rowMatch[3] || ""));
        }
      }

      const deadline = extractLastDateText(stripTags(rowHtml));
      seen.add(assignmentId);
      results.push({
        key: `assignment:${assignmentId}`,
        assignmentId,
        courseId,
        courseName,
        title: normalizeText(stripTags(match[3] || "")),
        deadline,
        deadlineMs: deadlineUtils().parseDeadline(deadline),
        url: resolveUrl(href, baseHref),
        kind: "assignment",
      });
    }
    return results;
  }

  /**
   * コースニュース一覧 HTML から未読ニュースを抽出する。
   * 個別記事 URL はリンク情報として取り出すだけで、取得（fetch）は一切行わない。
   * @param {string} html
   * @param {string} baseHref
   * @param {string} [courseId]
   * @returns {object[]}
   */
  function parseUnreadNewsFromHtml(html, baseHref, courseId = "") {
    const source = String(html || "");
    const results = [];
    const seen = new Set();
    const pushEntry = (href, titleText, dateText) => {
      const segment = pathnameSegment(href);
      const match = segment.match(NEWS_ITEM_SEGMENT_RE);
      if (!match) return;
      if (courseId && match[1] !== String(courseId)) return;
      const url = resolveUrl(href, baseHref);
      if (!url || seen.has(url)) return;
      seen.add(url);
      results.push({
        courseId: match[1],
        newsId: match[2],
        title: normalizeText(titleText),
        url,
        date: dateText,
        kind: "news",
      });
    };

    if (typeof DOMParser === "function") {
      try {
        const doc = new DOMParser().parseFromString(source, "text/html");
        for (const anchor of doc.querySelectorAll('.unread a[href*="_news_"]')) {
          const row = anchor.closest?.("tr") || anchor.parentElement;
          pushEntry(
            anchor.getAttribute?.("href") || anchor.href || "",
            anchor.textContent || "",
            extractFirstDateText(row?.textContent || ""),
          );
        }
        if (results.length > 0) return results;
      } catch {
        // 文字列解析フォールバックへ
      }
    }

    const rowRe = /<tr\b[^>]*>[\s\S]*?<\/tr>/gi;
    const chunks = [];
    let rowMatch;
    while ((rowMatch = rowRe.exec(source)) !== null) {
      chunks.push(rowMatch[0]);
    }
    if (chunks.length === 0) chunks.push(source);
    const unreadClassRe = /class\s*=\s*(["'])[^"']*\bunread\b[^"']*\1/i;
    const anchorRe = /<a\b[^>]*\bhref\s*=\s*(["'])([^"']*_news_\d+[^"']*)\1[^>]*>([\s\S]*?)<\/a>/gi;
    for (const chunk of chunks) {
      if (!unreadClassRe.test(chunk)) continue;
      let anchorMatch;
      while ((anchorMatch = anchorRe.exec(chunk)) !== null) {
        pushEntry(
          anchorMatch[2].replaceAll("&amp;", "&"),
          stripTags(anchorMatch[3] || ""),
          extractFirstDateText(stripTags(chunk)),
        );
      }
    }
    return results;
  }

  /**
   * /ct/home のダッシュボード拡張をまとめたコントローラ。
   * 空き時限の折りたたみ・非表示は一切行わず、個別ニュース／スレッド URL の fetch も行わない。
   */
  class ManabaHomeDashboard {
    /**
     * @param {object} config
     * @param {{
     *   documentRef?: Document,
     *   locationRef?: Location,
     *   fetchImpl?: typeof fetch,
     *   storageGet?: (keys: any) => Promise<any>,
     *   storageSet?: (items: object) => Promise<void>,
     *   uiManager?: object,
     *   nowProvider?: () => number,
     *   sendMessage?: (msg: object) => Promise<any>
     * }} [options]
     */
    constructor(config, options = {}) {
      this.config = config || {};
      this.doc = options.documentRef || globalThis.document;
      this.loc = options.locationRef || globalThis.location;
      this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
      this.storageGet = options.storageGet ||
        ((keys) => root.BrowserApi.storageGet(keys));
      this.storageSet = options.storageSet ||
        ((items) => root.BrowserApi.storageSet(items));
      this.ui = options.uiManager || null;
      this.nowProvider = options.nowProvider || (() => Date.now());
      this.sendMessage = options.sendMessage ||
        ((msg) => root.BrowserApi?.sendMessage?.(msg));
      this.settings = {};
      this.initialized = false;
      this.destroyed = false;
      this.featureFlags = {};
      this.pendingAssignments = [];
      this.visibleAssignments = [];
      this.pendingByCourse = new Map();
      this.assignmentsLoaded = false;
      this.hiddenAssignmentIds = new Set();
      this.uiState = { collapsed: {}, hiddenCourses: [] };
      this.directLinks = [];
      this.injectedElements = [];
      this.listeners = [];
      this.searchInput = null;
      this.domReadyHandler = null;
    }

    get homeUiStateKey() {
      return this.config?.storageKeys?.homeUiState || "manabaExtHomeUiState";
    }

    get hiddenNoticesKey() {
      return this.config?.storageKeys?.hiddenNotices || "manabaExtHiddenNotices";
    }

    async init(settings = {}) {
      this.settings = { ...settings };
      this.destroyed = false;
      this.initialized = true;
      if (!this.doc || typeof this.doc.querySelectorAll !== "function") return;
      await this.#loadStorageState();
      if (this.destroyed) return;
      if (
        this.doc.readyState === "loading" &&
        typeof this.doc.addEventListener === "function"
      ) {
        // document_start 実行でも DOM 構築後に適用する
        await new Promise((resolve) => {
          this.domReadyHandler = () => resolve();
          this.doc.addEventListener("DOMContentLoaded", this.domReadyHandler, { once: true });
        });
        this.domReadyHandler = null;
      }
      if (this.destroyed) return;
      await this.#applyFeatures();
    }

    async updateSettings(settings = {}) {
      this.settings = { ...this.settings, ...settings };
      if (!this.initialized || this.destroyed) return;
      this.#teardownFeatures();
      await this.#applyFeatures();
    }

    destroy() {
      this.destroyed = true;
      this.#teardownFeatures();
      if (this.domReadyHandler) {
        this.doc?.removeEventListener?.("DOMContentLoaded", this.domReadyHandler);
        this.domReadyHandler = null;
      }
    }

    #now() {
      const ms = this.nowProvider();
      return Number.isFinite(ms) ? ms : Date.now();
    }

    #uiText(key, fallback) {
      const value = this.config?.ui?.[key];
      return typeof value === "string" && value ? value : fallback;
    }

    #statusLabel(type) {
      const labels = this.config?.ui?.homeDirectLinkLabels;
      return labels?.[type] || DEFAULT_STATUS_LABELS[type] || type;
    }

    #pagePathname() {
      const href = this.loc?.href || "";
      try {
        return new URL(href).pathname;
      } catch {
        return href;
      }
    }

    #baseHref() {
      const href = this.loc?.href || "";
      try {
        return new URL(href).href;
      } catch {
        return DEFAULT_BASE_HREF;
      }
    }

    #resolveAgainstLocation(path) {
      try {
        return new URL(String(path), this.#baseHref()).href;
      } catch {
        return String(path);
      }
    }

    async #loadStorageState() {
      try {
        const stored = await this.storageGet([this.homeUiStateKey, this.hiddenNoticesKey]);
        const uiState = stored?.[this.homeUiStateKey];
        if (uiState && typeof uiState === "object") {
          this.uiState = {
            collapsed: uiState.collapsed && typeof uiState.collapsed === "object"
              ? { ...uiState.collapsed }
              : {},
            hiddenCourses: Array.isArray(uiState.hiddenCourses)
              ? uiState.hiddenCourses.map((id) => String(id))
              : [],
          };
        }
        const hidden = stored?.[this.hiddenNoticesKey];
        const ids = new Set();
        if (Array.isArray(hidden)) {
          for (const item of hidden) {
            const id = item && typeof item === "object" ? item.assignmentId : item;
            if (id != null && String(id).trim()) ids.add(String(id));
          }
        }
        this.hiddenAssignmentIds = ids;
      } catch {
        // storage が使えない環境では既定値のまま動作する
      }
    }

    async #saveUiState() {
      try {
        await this.storageSet({ [this.homeUiStateKey]: this.uiState });
      } catch {
        // 永続化の失敗は表示に影響しない
      }
    }

    #isHiddenAssignment(assignment) {
      if (!assignment?.assignmentId) return false;
      return this.hiddenAssignmentIds.has(String(assignment.assignmentId));
    }

    #listen(target, type, handler) {
      if (!target || typeof target.addEventListener !== "function") return;
      target.addEventListener(type, handler);
      this.listeners.push({ target, type, handler });
    }

    #trackInjected(element) {
      if (element) this.injectedElements.push(element);
    }

    #cloneTemplate(selector) {
      for (const templatesRoot of [this.ui?.templatesRoot, this.doc]) {
        const template = templatesRoot?.querySelector?.(selector);
        const first = template?.content?.firstElementChild;
        if (first && typeof first.cloneNode === "function") {
          return first.cloneNode(true);
        }
      }
      return null;
    }

    async #applyFeatures() {
      const settings = this.settings;
      this.featureFlags = {
        deadlines: Boolean(settings.homeDeadlineWidgetEnabled ?? true),
        directLinks: Boolean(settings.homeStatusDirectLinkEnabled ?? true),
        timetable: Boolean(settings.homeTimetableEnhancementEnabled ?? true),
        unreadSummary: Boolean(settings.homeUnreadSummaryEnabled ?? true),
      };
      const pathname = this.#pagePathname();
      const isHome = HOME_PATH_RE.test(pathname);
      const isLibraryQuery = LIBRARY_QUERY_PATH_RE.test(pathname);
      if ((isHome || isLibraryQuery) && this.featureFlags.deadlines) {
        await this.#applyDeadlineFeature(isHome, isLibraryQuery);
      }
      if (!isHome) return;
      if (this.featureFlags.directLinks) {
        await this.#applyDirectLinks();
      }
      if (this.featureFlags.timetable) {
        this.#applyTimetableEnhancements();
      }
      if (this.featureFlags.unreadSummary) {
        await this.#applyUnreadSummary();
      }
    }

    #teardownFeatures() {
      this.#restoreDirectLinks();
      for (const { target, type, handler } of this.listeners) {
        target?.removeEventListener?.(type, handler);
      }
      this.listeners = [];
      for (const element of this.injectedElements) {
        element?.remove?.();
      }
      this.injectedElements = [];
      this.searchInput = null;
      const stateAttributes = [
        ["[data-manaba-ext-today]", "manabaExtToday"],
        ["[data-manaba-ext-filter-match]", "manabaExtFilterMatch"],
        ["[data-manaba-ext-collapsed]", "manabaExtCollapsed"],
        ["[data-manaba-ext-course-hidden]", "manabaExtCourseHidden"],
      ];
      for (const [selector, datasetKey] of stateAttributes) {
        for (const element of [...(this.doc?.querySelectorAll?.(selector) || [])]) {
          if (element.dataset) delete element.dataset[datasetKey];
        }
      }
    }

    // ---- F1: 締切ウィジェット -------------------------------------------------

    async #applyDeadlineFeature(isHome, isLibraryQuery) {
      await this.#ensurePendingAssignments();
      if (isLibraryQuery) {
        this.#enhanceLibraryQueryTable();
        return;
      }
      if (isHome) {
        this.#renderDeadlineWidget();
      }
    }

    async #ensurePendingAssignments() {
      if (this.assignmentsLoaded) return;
      this.assignmentsLoaded = true;
      if (LIBRARY_QUERY_PATH_RE.test(this.#pagePathname())) {
        // 一覧ページでは追加 fetch せず、現在の DOM から解析する
        this.pendingAssignments = this.#extractAssignmentsFromCurrentPage();
      } else {
        const url = this.#resolveAgainstLocation("/ct/home_library_query");
        const html = await this.#fetchManabaHtml(url);
        this.pendingAssignments = html
          ? ManabaHomeDashboard.parseAssignmentsFromHtml(html, this.#baseHref())
          : [];
      }
      this.visibleAssignments = this.pendingAssignments.filter((assignment) =>
        !this.#isHiddenAssignment(assignment)
      );
      this.pendingByCourse = new Map();
      for (const assignment of this.visibleAssignments) {
        if (!assignment.courseId) continue;
        const list = this.pendingByCourse.get(String(assignment.courseId)) || [];
        list.push(assignment);
        this.pendingByCourse.set(String(assignment.courseId), list);
      }
    }

    #extractAssignmentsFromCurrentPage() {
      const results = [];
      for (const table of [...(this.doc?.querySelectorAll?.("table.stdlist") || [])]) {
        for (const row of [...(table.querySelectorAll?.("tr") || [])]) {
          const assignment = extractAssignmentFromRow(row, this.#baseHref());
          if (assignment) results.push(assignment);
        }
      }
      return results;
    }

    #renderDeadlineWidget() {
      const container = this.doc?.querySelector?.(".my-infolist-submitlog");
      const body = container?.querySelector?.(".my-infolist-body") || null;
      if (!body) return;
      const assignments = deadlineUtils().sortAssignmentsByDeadline(
        this.visibleAssignments,
        this.#now(),
      );
      if (assignments.length === 0) return;
      const widget = this.#cloneTemplate("template.manaba-ext-deadline-widget-tpl");
      if (!widget) return;
      const titleEl = widget.querySelector?.('[data-manaba-ext-field="widget-title"]');
      if (titleEl) {
        titleEl.textContent = this.#uiText("homeDeadlineWidgetTitle", "締切順");
      }
      const listEl = widget.querySelector?.('[data-manaba-ext-field="list"]');
      for (const assignment of assignments) {
        const item = this.#buildDeadlineItem(assignment);
        if (item && listEl) listEl.appendChild(item);
      }
      const icsButton = widget.querySelector?.('[data-manaba-ext-action="save-ics"]');
      if (icsButton) {
        icsButton.textContent = this.#uiText("homeIcsButtonLabel", "iCal保存");
        icsButton.title = this.#uiText("homeIcsButtonTitle", "締切をカレンダー(.ics)形式で保存");
        this.#listen(icsButton, "click", () => {
          void this.#downloadIcs(assignments);
        });
      }
      const showmore = body.querySelector?.(".showmore");
      if (showmore && typeof body.insertBefore === "function") {
        body.insertBefore(widget, showmore);
      } else if (typeof body.appendChild === "function") {
        body.appendChild(widget);
      } else {
        return;
      }
      this.#trackInjected(widget);
    }

    #buildDeadlineItem(assignment) {
      const item = this.#cloneTemplate("template.manaba-ext-deadline-item-tpl");
      if (!item) return null;
      const titleEl = item.querySelector?.('[data-manaba-ext-field="title"]');
      if (titleEl) {
        titleEl.textContent = assignment.title || "";
        if (assignment.url) titleEl.setAttribute?.("href", assignment.url);
      }
      const courseEl = item.querySelector?.('[data-manaba-ext-field="course"]');
      if (courseEl) courseEl.textContent = assignment.courseName || "";
      const deadlineEl = item.querySelector?.('[data-manaba-ext-field="deadline"]');
      if (deadlineEl) {
        deadlineEl.textContent = assignment.deadline || "";
        if (Number.isFinite(assignment.deadlineMs)) {
          deadlineEl.setAttribute?.("datetime", new Date(assignment.deadlineMs).toISOString());
        }
      }
      const remaining = deadlineUtils().formatRemaining(assignment.deadlineMs, this.#now());
      const remainingEl = item.querySelector?.('[data-manaba-ext-field="remaining"]');
      if (remainingEl && remaining) {
        this.#fillRemainingBadge(remainingEl, remaining, assignment);
      }
      return item;
    }

    #fillRemainingBadge(element, remaining, assignment) {
      element.textContent = remaining.label;
      if (element.dataset) element.dataset.urgency = remaining.urgency;
      if (Number.isFinite(assignment?.deadlineMs) && typeof element.setAttribute === "function") {
        element.setAttribute("datetime", new Date(assignment.deadlineMs).toISOString());
      }
    }

    #enhanceLibraryQueryTable() {
      let icsButtonPlaced = false;
      for (const table of [...(this.doc?.querySelectorAll?.("table.stdlist") || [])]) {
        let enhanced = false;
        for (const row of [...(table.querySelectorAll?.("tr") || [])]) {
          const assignment = extractAssignmentFromRow(row, this.#baseHref());
          if (!assignment) continue;
          const remaining = deadlineUtils().formatRemaining(
            assignment.deadlineMs,
            this.#now(),
          );
          if (!remaining) continue;
          const badge = this.#cloneTemplate("template.manaba-ext-deadline-badge-tpl");
          if (!badge) continue;
          this.#fillRemainingBadge(badge, remaining, assignment);
          const titleBox = row.querySelector?.(".myassignments-title") ||
            row.querySelector?.("td") || row;
          titleBox.appendChild?.(badge);
          this.#trackInjected(badge);
          enhanced = true;
        }
        if (enhanced && !icsButtonPlaced) {
          const icsButton = this.#cloneTemplate("template.manaba-ext-ics-button-tpl");
          if (icsButton) {
            icsButton.textContent = this.#uiText("homeIcsButtonLabel", "iCal保存");
            icsButton.title = this.#uiText(
              "homeIcsButtonTitle",
              "締切をカレンダー(.ics)形式で保存",
            );
            const assignments = this.pendingAssignments.filter((assignment) =>
              Number.isFinite(assignment.deadlineMs)
            );
            this.#listen(icsButton, "click", () => {
              void this.#downloadIcs(assignments);
            });
            const parent = table.parentElement;
            if (parent && typeof parent.insertBefore === "function") {
              parent.insertBefore(icsButton, table);
              this.#trackInjected(icsButton);
              icsButtonPlaced = true;
            }
          }
        }
      }
    }

    async #downloadIcs(assignments) {
      const list = (Array.isArray(assignments) ? assignments : []).filter((assignment) =>
        Number.isFinite(assignment?.deadlineMs)
      );
      if (list.length === 0) return;
      const ics = deadlineUtils().buildIcsContent(list, { nowMs: this.#now() });
      let downloaded = false;
      try {
        const bytes = new TextEncoder().encode(ics);
        const bytesBase64 = root.BrowserApi?.bytesToBase64
          ? root.BrowserApi.bytesToBase64(bytes)
          : "";
        const response = await this.sendMessage({
          type: "DOWNLOAD_BYTES",
          filename: ICS_FILENAME,
          contentType: ICS_CONTENT_TYPE,
          bytesBase64,
        });
        downloaded = Boolean(response?.ok);
      } catch {
        downloaded = false;
      }
      if (!downloaded) {
        this.#downloadIcsViaBlob(ics);
      }
    }

    #downloadIcsViaBlob(ics) {
      try {
        if (typeof Blob !== "function" || typeof URL.createObjectURL !== "function") return;
        const blob = new Blob([ics], { type: ICS_CONTENT_TYPE });
        const objectUrl = URL.createObjectURL(blob);
        const anchor = this.doc?.createElement?.("a");
        if (!anchor) return;
        anchor.setAttribute?.("href", objectUrl);
        anchor.setAttribute?.("download", ICS_FILENAME);
        if (anchor.dataset) anchor.dataset.manabaExtAction = "ics-fallback-download";
        anchor.click?.();
        if (typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(objectUrl);
        }
      } catch {
        // ダウンロード失敗は無視する
      }
    }

    // ---- F2: ステータスアイコン直行リンク ---------------------------------------

    async #applyDirectLinks() {
      await this.#ensurePendingAssignments();
      const images = [
        ...(this.doc?.querySelectorAll?.(".coursestatus img") || []),
        ...(this.doc?.querySelectorAll?.(".course-card-status img") || []),
      ];
      for (const img of images) {
        this.#wrapStatusIcon(img);
      }
    }

    #wrapStatusIcon(img) {
      if (!img || img.dataset?.manabaExtDirectLink === "true") return;
      const src = img.getAttribute?.("src") || img.src || "";
      const type = detectStatusIconType(src);
      if (!type) return;
      const course = extractCourseFromIcon(img);
      if (!course?.courseId) return;
      const target = this.#resolveDirectLinkTarget(type, course);
      if (!target) return;
      const anchor = this.#cloneTemplate("template.manaba-ext-direct-link-tpl");
      if (!anchor) return;
      const parent = img.parentElement;
      if (!parent || typeof parent.insertBefore !== "function") return;
      anchor.setAttribute?.("href", target.href);
      if (target.title) anchor.setAttribute?.("title", target.title);
      if (anchor.dataset) anchor.dataset.manabaExtDirectLink = "true";
      // 親の manaba.clickChildAnchor 誤発火を防ぐため、クリックの伝播を止める
      this.#listen(anchor, "click", (event) => {
        event?.stopPropagation?.();
      });
      parent.insertBefore(anchor, img);
      anchor.appendChild(img);
      if (img.dataset) img.dataset.manabaExtDirectLink = "true";
      this.directLinks.push({ img, anchor, parent });
    }

    #resolveDirectLinkTarget(type, course) {
      const courseId = String(course.courseId);
      const baseHref = this.#baseHref();
      switch (type) {
        case "coursenews":
          return {
            href: resolveUrl(`course_${courseId}_news`, baseHref),
            title: this.#statusLabel("coursenews"),
          };
        case "coursedeadline": {
          const pendings = this.pendingByCourse.get(courseId) || [];
          if (pendings.length === 1) {
            const assignment = pendings[0];
            const remaining = deadlineUtils().formatRemaining(
              assignment.deadlineMs,
              this.#now(),
            );
            return {
              href: assignment.url || resolveUrl(`course_${courseId}_report`, baseHref),
              title: `${assignment.title}${remaining ? `（${remaining.label}）` : ""}`,
            };
          }
          const title = pendings.length > 1
            ? pendings.map((assignment) => {
              const remaining = deadlineUtils().formatRemaining(
                assignment.deadlineMs,
                this.#now(),
              );
              return `${assignment.title}${remaining ? `（${remaining.label}）` : ""}`;
            }).join(" / ")
            : this.#statusLabel("coursedeadline");
          return {
            href: resolveUrl(`course_${courseId}_report`, baseHref),
            title,
          };
        }
        case "coursegrad":
          return {
            href: resolveUrl(`course_${courseId}_grade`, baseHref),
            title: this.#statusLabel("coursegrad"),
          };
        case "coursethread":
          return {
            href: resolveUrl(`course_${courseId}_topics`, baseHref),
            title: this.#statusLabel("coursethread"),
          };
        case "collist_individual":
          return {
            href: resolveUrl(`course_${courseId}_coursecollection_user`, baseHref),
            title: this.#statusLabel("collist_individual"),
          };
        default:
          return null;
      }
    }

    #restoreDirectLinks() {
      for (const { img, anchor, parent } of this.directLinks) {
        try {
          if (parent && anchor.parentElement === parent) {
            parent.insertBefore(img, anchor);
          }
          anchor.remove?.();
        } catch {
          // 復元失敗時も残りのリンク処理を継続する
        }
        if (img.dataset) delete img.dataset.manabaExtDirectLink;
      }
      this.directLinks = [];
    }

    // ---- F3: 時間割整理（空き時限行には一切手を付けない） ------------------------

    #applyTimetableEnhancements() {
      this.#highlightTodayColumn();
      this.#enhanceOtherCoursesSections();
      this.#installCourseSearch();
    }

    #highlightTodayColumn() {
      const day = new Date(this.#now()).getDay(); // 0=日曜 ... 6=土曜
      if (day < 1 || day > 6) return; // 日曜はハイライトしない
      const dayIndex = day - 1; // 0=月 ... 5=土
      for (const table of [...(this.doc?.querySelectorAll?.("table.stdlist") || [])]) {
        const dayHeaders = [...(table.querySelectorAll?.("th.top.day") || [])];
        if (dayHeaders.length === 0) continue;
        const targetHeader = dayHeaders[dayIndex];
        if (targetHeader?.dataset) targetHeader.dataset.manabaExtToday = "true";
        for (const row of [...(table.querySelectorAll?.("tr") || [])]) {
          const cells = [...(row.querySelectorAll?.("th, td") || [])];
          const cell = cells[dayIndex + 1]; // 先頭列は時限ラベル列
          if (cell?.dataset) cell.dataset.manabaExtToday = "true";
        }
      }
    }

    #enhanceOtherCoursesSections() {
      const heads = [...(this.doc?.querySelectorAll?.("h3.course-type") || [])];
      heads.forEach((head, index) => {
        const scope = head.parentElement || this.doc;
        const table = scope?.querySelector?.("table.stdlist.courselist");
        if (!table) return;
        const sectionKey = `other-${index}`;
        const collapsed = Boolean(this.uiState.collapsed[sectionKey]);
        if (table.dataset) {
          table.dataset.manabaExtCollapsed = collapsed ? "true" : "false";
        }
        this.#applyHiddenCoursesToTable(table);
        const controls = this.#cloneTemplate(
          "template.manaba-ext-other-courses-controls-tpl",
        );
        let refreshHiddenControls = () => {};
        if (controls) {
          refreshHiddenControls = this.#wireOtherCoursesControls(table, controls, sectionKey);
          head.appendChild?.(controls);
          this.#trackInjected(controls);
        }
        this.#installCourseHideButtons(table, refreshHiddenControls);
      });
    }

    #courseIdFromRow(row) {
      for (const anchor of [...(row?.querySelectorAll?.("a[href]") || [])]) {
        const segment = pathnameSegment(anchor.getAttribute?.("href") || anchor.href || "");
        const match = segment.match(COURSE_LINK_RE);
        if (match) return match[1];
      }
      return "";
    }

    #applyHiddenCoursesToTable(table) {
      for (const row of [...(table.querySelectorAll?.(COURSE_LIST_ROW_SELECTOR) || [])]) {
        const courseId = this.#courseIdFromRow(row);
        if (!courseId || !row.dataset) continue;
        if (this.uiState.hiddenCourses.includes(courseId)) {
          row.dataset.manabaExtCourseHidden = "true";
        } else {
          delete row.dataset.manabaExtCourseHidden;
        }
      }
    }

    /**
     * 「その他の曜日」セクションのコントロール（折りたたみ・一括表示切替・件数バッジ）を配線し、
     * 非表示件数の表示を更新する関数を返す
     * @param {Element} table
     * @param {Element} controls
     * @param {string} sectionKey
     * @returns {() => void}
     */
    #wireOtherCoursesControls(table, controls, sectionKey) {
      const collapseButton = controls.querySelector?.(
        '[data-manaba-ext-action="toggle-collapse"]',
      );
      const toggleAllButton = controls.querySelector?.(
        '[data-manaba-ext-action="toggle-all-hidden"]',
      );
      const countBadge = controls.querySelector?.('[data-manaba-ext-field="hidden-count"]');

      const refreshCollapseButton = () => {
        if (!collapseButton) return;
        const collapsed = table.dataset?.manabaExtCollapsed === "true";
        collapseButton.setAttribute?.("aria-expanded", collapsed ? "false" : "true");
        if (collapseButton.dataset) {
          collapseButton.dataset.state = collapsed ? "collapsed" : "expanded";
        }
        collapseButton.textContent = collapsed
          ? this.#uiText("homeExpandLabel", "展開する")
          : this.#uiText("homeCollapseLabel", "折りたたむ");
      };
      const refreshHiddenControls = () => {
        const rows = [...(table.querySelectorAll?.(COURSE_LIST_ROW_SELECTOR) || [])];
        const hiddenCount =
          rows.filter((row) => row.dataset?.manabaExtCourseHidden === "true").length;
        if (countBadge) {
          countBadge.textContent = String(hiddenCount);
          if (countBadge.dataset) {
            countBadge.dataset.state = hiddenCount > 0 ? "active" : "empty";
          }
        }
        if (toggleAllButton) {
          if (toggleAllButton.dataset) {
            toggleAllButton.dataset.state = hiddenCount > 0 ? "has-hidden" : "none-hidden";
          }
          toggleAllButton.textContent = hiddenCount > 0
            ? this.#uiText("homeShowAllCoursesLabel", "非表示を戻す")
            : this.#uiText("homeHideAllCoursesLabel", "すべて非表示");
        }
      };

      if (collapseButton) {
        refreshCollapseButton();
        this.#listen(collapseButton, "click", () => {
          const collapsed = table.dataset?.manabaExtCollapsed !== "true";
          if (table.dataset) {
            table.dataset.manabaExtCollapsed = collapsed ? "true" : "false";
          }
          this.uiState.collapsed[sectionKey] = collapsed;
          void this.#saveUiState();
          refreshCollapseButton();
        });
      }
      if (toggleAllButton) {
        this.#listen(toggleAllButton, "click", () => {
          const rows = [...(table.querySelectorAll?.(COURSE_LIST_ROW_SELECTOR) || [])];
          const anyHidden = rows.some((row) => row.dataset?.manabaExtCourseHidden === "true");
          for (const row of rows) {
            const courseId = this.#courseIdFromRow(row);
            if (!courseId || !row.dataset) continue;
            if (anyHidden) {
              delete row.dataset.manabaExtCourseHidden;
              this.uiState.hiddenCourses = this.uiState.hiddenCourses.filter((id) =>
                id !== courseId
              );
            } else {
              row.dataset.manabaExtCourseHidden = "true";
              if (!this.uiState.hiddenCourses.includes(courseId)) {
                this.uiState.hiddenCourses.push(courseId);
              }
            }
          }
          void this.#saveUiState();
          this.#refreshCourseHideButtons(table);
          refreshHiddenControls();
        });
      }
      refreshHiddenControls();
      return refreshHiddenControls;
    }

    #installCourseHideButtons(table, onHiddenChange = () => {}) {
      for (const row of [...(table.querySelectorAll?.(COURSE_LIST_ROW_SELECTOR) || [])]) {
        const courseId = this.#courseIdFromRow(row);
        if (!courseId) continue;
        const button = this.#cloneTemplate("template.manaba-ext-course-hide-btn-tpl");
        if (!button) continue;
        const refreshButton = () => {
          const hidden = row.dataset?.manabaExtCourseHidden === "true";
          if (button.dataset) button.dataset.state = hidden ? "hidden" : "visible";
          button.textContent = hidden
            ? this.#uiText("homeShowCourseLabel", "戻す")
            : this.#uiText("homeHideCourseLabel", "×");
          button.setAttribute?.("aria-label", hidden ? "再表示" : "非表示");
          button.title = hidden ? "このコースを再表示" : "このコースを非表示";
        };
        refreshButton();
        this.#listen(button, "click", (event) => {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          const hidden = row.dataset?.manabaExtCourseHidden === "true";
          if (row.dataset) {
            if (hidden) {
              delete row.dataset.manabaExtCourseHidden;
            } else {
              row.dataset.manabaExtCourseHidden = "true";
            }
          }
          if (hidden) {
            this.uiState.hiddenCourses = this.uiState.hiddenCourses.filter((id) => id !== courseId);
          } else if (!this.uiState.hiddenCourses.includes(courseId)) {
            this.uiState.hiddenCourses.push(courseId);
          }
          void this.#saveUiState();
          refreshButton();
          onHiddenChange();
        });
        const target = row.querySelector?.(".course-card-status") ||
          row.querySelector?.("td") || row;
        target.appendChild?.(button);
        this.#trackInjected(button);
      }
    }

    #refreshCourseHideButtons(table) {
      // 一括切替後に各行ボタンの表示状態を同期する（ボタンは data-state で状態を持つ）
      for (
        const button of [
          ...(table.querySelectorAll?.(
            '[data-manaba-ext-action="toggle-course-hidden"]',
          ) || []),
        ]
      ) {
        const row = button.closest?.("tr");
        if (!row) continue;
        const hidden = row.dataset?.manabaExtCourseHidden === "true";
        if (button.dataset) button.dataset.state = hidden ? "hidden" : "visible";
        button.textContent = hidden
          ? this.#uiText("homeShowCourseLabel", "戻す")
          : this.#uiText("homeHideCourseLabel", "×");
        button.setAttribute?.("aria-label", hidden ? "再表示" : "非表示");
        button.title = hidden ? "このコースを再表示" : "このコースを非表示";
      }
    }

    #installCourseSearch() {
      const showmore = this.doc?.querySelector?.(".my-infolist-mycourses .showmore");
      const firstTable = this.doc?.querySelector?.("table.stdlist");
      const fallbackParent = firstTable?.parentElement;
      if (
        !showmore &&
        (!firstTable || !fallbackParent || typeof fallbackParent.insertBefore !== "function")
      ) {
        return;
      }
      const searchElement = this.#cloneTemplate("template.manaba-ext-course-search-tpl");
      if (!searchElement) return;
      const labelEl = searchElement.querySelector?.('[data-manaba-ext-field="label"]');
      if (labelEl) labelEl.textContent = this.#uiText("homeSearchLabel", "コース検索");
      const input = searchElement.querySelector?.("input") ||
        searchElement.querySelector?.('[data-manaba-ext-field="input"]');
      if (!input) return;
      input.setAttribute?.(
        "placeholder",
        this.#uiText("homeSearchPlaceholder", "コースを検索 (/)"),
      );
      this.searchInput = input;
      this.#listen(input, "input", () => {
        this.#applyCourseFilter(input.value || "");
      });
      if (showmore && typeof showmore.insertBefore === "function") {
        showmore.insertBefore(searchElement, showmore.firstChild || null);
      } else {
        fallbackParent.insertBefore(searchElement, firstTable);
      }
      this.#trackInjected(searchElement);
      this.#listen(this.doc, "keydown", (event) => this.#handleSearchShortcut(event));
    }

    #applyCourseFilter(rawQuery) {
      const query = normalizeText(rawQuery).toLowerCase();
      const targets = [
        ...(this.doc?.querySelectorAll?.(COURSE_WEEKLY_CELL_SELECTOR) || []),
        ...(this.doc?.querySelectorAll?.(COURSE_LIST_ROW_SELECTOR) || []),
      ];
      for (const element of targets) {
        if (!element.dataset) continue;
        if (!query) {
          delete element.dataset.manabaExtFilterMatch;
          continue;
        }
        const text = normalizeText(element.textContent).toLowerCase();
        element.dataset.manabaExtFilterMatch = text.includes(query) ? "match" : "dim";
      }
    }

    #handleSearchShortcut(event) {
      if (event?.key !== "/") return;
      if (!this.searchInput) return;
      const target = event.target || this.doc?.activeElement;
      if (this.#isEditableTarget(target)) return;
      event.preventDefault?.();
      this.searchInput.focus?.();
    }

    #isEditableTarget(element) {
      if (!element) return false;
      const tagName = String(element.tagName || "").toUpperCase();
      if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
        return true;
      }
      if (element.isContentEditable) return true;
      return Boolean(element.closest?.("[contenteditable]"));
    }

    // ---- F10b: 未読ニュースまとめ ----------------------------------------------

    async #applyUnreadSummary() {
      // home_course* など右ペイン（未提出課題欄）が無い画面では取得をスキップする
      if (
        !this.doc?.querySelector?.('[data-manaba-ext-widget="deadlines"]') &&
        !this.doc?.querySelector?.(".my-infolist-submitlog .my-infolist-body")
      ) {
        return;
      }
      const images = [...(this.doc?.querySelectorAll?.("img") || [])].filter((img) =>
        NEWS_ON_ICON_SRC_RE.test(img.getAttribute?.("src") || img.src || "")
      );
      const courses = new Map();
      for (const img of images) {
        const course = extractCourseFromIcon(img);
        if (course?.courseId && !courses.has(String(course.courseId))) {
          courses.set(String(course.courseId), course.courseName);
        }
      }
      if (courses.size === 0) return;
      const entries = [];
      for (const [courseId, courseName] of courses) {
        // 一覧ページのみを read-only で取得する。個別記事 (_news_<nid>) は絶対に fetch しない。
        const listUrl = resolveUrl(`course_${courseId}_news`, this.#baseHref());
        const html = await this.#fetchManabaHtml(listUrl);
        if (!html) continue;
        const unread = ManabaHomeDashboard.parseUnreadNewsFromHtml(
          html,
          this.#baseHref(),
          courseId,
        );
        for (const item of unread) {
          entries.push({ ...item, courseName: courseName || "" });
        }
      }
      if (entries.length === 0) return;
      this.#renderUnreadSummary(entries);
    }

    #renderUnreadSummary(entries) {
      const section = this.#cloneTemplate("template.manaba-ext-unread-summary-tpl");
      if (!section) return;
      const titleEl = section.querySelector?.('[data-manaba-ext-field="widget-title"]');
      if (titleEl) {
        titleEl.textContent = this.#uiText("homeUnreadSummaryTitle", "未読ニュース");
      }
      const countEl = section.querySelector?.('[data-manaba-ext-field="count"]');
      if (countEl) {
        countEl.textContent = String(entries.length);
        if (countEl.dataset) countEl.dataset.state = entries.length > 0 ? "active" : "empty";
      }
      const listEl = section.querySelector?.('[data-manaba-ext-field="list"]');
      for (const entry of entries) {
        const item = this.#cloneTemplate("template.manaba-ext-unread-summary-item-tpl");
        if (!item) continue;
        const courseEl = item.querySelector?.('[data-manaba-ext-field="course"]');
        if (courseEl) courseEl.textContent = entry.courseName || "";
        const itemTitleEl = item.querySelector?.('[data-manaba-ext-field="title"]');
        if (itemTitleEl) {
          itemTitleEl.textContent = entry.title || "";
          if (entry.url) itemTitleEl.setAttribute?.("href", entry.url);
        }
        const dateEl = item.querySelector?.('[data-manaba-ext-field="date"]');
        if (dateEl) {
          dateEl.textContent = entry.date || "";
          if (entry.date) dateEl.setAttribute?.("datetime", entry.date.replace(" ", "T"));
        }
        listEl?.appendChild?.(item);
      }
      const deadlineWidget = this.doc?.querySelector?.(
        '[data-manaba-ext-widget="deadlines"]',
      );
      if (
        deadlineWidget?.parentElement && typeof deadlineWidget.parentElement.insertBefore ===
          "function"
      ) {
        deadlineWidget.parentElement.insertBefore(section, deadlineWidget.nextSibling);
      } else {
        const container = this.doc?.querySelector?.(".my-infolist-submitlog");
        const body = container?.querySelector?.(".my-infolist-body");
        if (!body || typeof body.appendChild !== "function") return;
        body.appendChild(section);
      }
      this.#trackInjected(section);
    }

    // ---- 共通: read-only fetch -------------------------------------------------

    async #fetchManabaHtml(url) {
      const target = String(url || "");
      if (!target) return "";
      // 既読化事故防止ガード: 個別ニュース・個別スレッド URL は絶対に取得しない
      if (/_news_\d+|_topics_\d+/.test(target)) return "";
      if (typeof this.fetchImpl === "function") {
        try {
          const response = await this.fetchImpl(target, { credentials: "include" });
          if (response?.ok && typeof response.text === "function") {
            const html = await response.text();
            if (html) return html;
          }
        } catch {
          // background 経由のフォールバックへ
        }
      }
      try {
        const bgResponse = await this.sendMessage({
          type: "FETCH_MANABA_HTML",
          url: target,
        });
        if (bgResponse?.ok && typeof bgResponse.html === "string" && bgResponse.html) {
          return bgResponse.html;
        }
      } catch {
        // 取得失敗時は空を返す
      }
      return "";
    }

    /**
     * 未提出課題一覧 HTML から課題一覧を抽出する
     * @param {string} html
     * @param {string} [baseHref]
     * @returns {object[]}
     */
    static parseAssignmentsFromHtml(html, baseHref = DEFAULT_BASE_HREF) {
      if (typeof DOMParser === "function") {
        try {
          const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
          const results = [];
          for (const box of doc.querySelectorAll(".myassignments-title")) {
            const row = box.closest?.("tr") || box.parentElement;
            if (!row) continue;
            const assignment = extractAssignmentFromRow(row, baseHref);
            if (assignment) results.push(assignment);
          }
          if (results.length > 0) return results;
        } catch {
          // 文字列解析フォールバックへ
        }
      }
      return parseAssignmentsFromHtmlString(html, baseHref);
    }

    /**
     * コースニュース一覧 HTML から未読ニュースを抽出する（個別記事の fetch は行わない）
     * @param {string} html
     * @param {string} [baseHref]
     * @param {string} [courseId]
     * @returns {object[]}
     */
    static parseUnreadNewsFromHtml(html, baseHref = DEFAULT_BASE_HREF, courseId = "") {
      return parseUnreadNewsFromHtml(html, baseHref, courseId);
    }

    static extractAssignmentFromRow(row, baseHref = DEFAULT_BASE_HREF) {
      return extractAssignmentFromRow(row, baseHref);
    }

    static extractCourseFromIcon(img) {
      return extractCourseFromIcon(img);
    }

    static detectStatusIconType(src) {
      return detectStatusIconType(src);
    }
  }

  root.ManabaHomeDashboard = ManabaHomeDashboard;
})();
