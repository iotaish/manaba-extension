// shared/rename_presets.js — 提出ファイル名の命名プリセット・期待拡張子の推定・履歴管理ユーティリティ

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  // 提出指定として認識する拡張子候補（先頭ドット付き・小文字）
  const CANDIDATE_EXTENSIONS = [
    ".pdf",
    ".docx",
    ".doc",
    ".xlsx",
    ".xls",
    ".pptx",
    ".ppt",
    ".zip",
    ".txt",
    ".md",
    ".csv",
    ".png",
    ".jpg",
    ".jpeg",
    ".py",
    ".c",
    ".cpp",
    ".java",
    ".html",
  ];

  // 拡張子候補の単独語（前後が英数字でないもののみ）。長い候補から並べて .c が .cpp に負けないようにする
  const EXTENSION_WORD_PATTERN = new RegExp(
    `(?<![A-Za-z0-9_])(${
      CANDIDATE_EXTENSIONS
        .map((ext) => ext.slice(1))
        .sort((a, b) => b.length - a.length)
        .join("|")
    })(?![A-Za-z0-9_])`,
    "gi",
  );

  // 提出指定を示す文脈語（拡張子候補と同一の句に現れたときのみ採用する）
  const CONTEXT_WORD_PATTERN = /提出|形式|ファイル|アップロード|拡張子|保存|のみ|指定|添付/;

  // 文脈語と拡張子候補を同一の句とみなす区切り文字（半角ピリオドは .pdf 等を壊すため含めない）
  const CLAUSE_SPLIT_PATTERN = /[、。，．,;；:：!！?？\n\r]+/;

  // 同義拡張子の正規化マップ（比較時に .jpeg を .jpg として扱う）
  const EXTENSION_SYNONYMS = new Map([[".jpeg", ".jpg"]]);

  /**
   * 命名プリセットのテンプレート展開・期待拡張子の推定・リネーム履歴の管理を担うユーティリティクラス
   */
  class RenamePresets {
    /**
     * 問題文から提出指定の拡張子配列を推定する（重複なし・小文字・先頭ドット付き）
     * @param {string} problemText
     * @returns {string[]} 例: [".pdf"] / [".docx", ".pdf"]
     */
    static extractExpectedExtensions(problemText) {
      const text = String(problemText ?? "");
      if (!text) return [];
      const found = [];
      for (const clause of text.split(CLAUSE_SPLIT_PATTERN)) {
        if (!CONTEXT_WORD_PATTERN.test(clause)) continue;
        for (const match of clause.matchAll(EXTENSION_WORD_PATTERN)) {
          const ext = `.${match[1].toLowerCase()}`;
          if (!found.includes(ext)) {
            found.push(ext);
          }
        }
      }
      return found;
    }

    /**
     * ファイル名の拡張子が期待される拡張子と一致するか判定する
     * @param {string} filename
     * @param {string[]} expectedExts
     * @returns {{ mismatch: boolean, currentExt: string, expectedExts: string[] }}
     */
    static checkExtensionMismatch(filename, expectedExts) {
      const expected = (Array.isArray(expectedExts) ? expectedExts : [])
        .map((ext) => RenamePresets.#normalizeExt(ext))
        .filter((ext) => ext !== "");
      const split = root.FilenameUtils?.splitExtension?.(filename) ?? {
        ext: RenamePresets.#splitExt(filename),
      };
      const currentExt = RenamePresets.#normalizeExt(split.ext);
      const canonicalExpected = expected.map((ext) => RenamePresets.#canonicalExt(ext));
      const mismatch = expected.length > 0 &&
        !canonicalExpected.includes(RenamePresets.#canonicalExt(currentExt));
      return { mismatch, currentExt, expectedExts: expected };
    }

    /**
     * 命名テンプレートのプレースホルダを展開し、安全なファイル名を返す
     * @param {string} template 例: "{date}_{stem}{ext}"
     * @param {{
     *   course?: string,
     *   title?: string,
     *   stem?: string,
     *   ext?: string,
     *   filename?: string,
     *   date?: string,
     *   datetime?: string,
     *   studentId?: string,
     *   name?: string,
     *   now?: Date | number
     * }} [context]
     * @returns {string}
     */
    static expandTemplate(template, context = {}) {
      const source = String(template ?? "");
      const now = context.now instanceof Date
        ? context.now
        : typeof context.now === "number"
        ? new Date(context.now)
        : new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const dateStr = typeof context.date === "string" && /^\d{8}$/.test(context.date)
        ? context.date
        : `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
      const dateTimeStr = typeof context.datetime === "string" &&
          /^\d{8}_\d{4}$/.test(context.datetime)
        ? context.datetime
        : `${dateStr}_${pad(now.getHours())}${pad(now.getMinutes())}`;

      let stem = context.stem;
      let ext = context.ext;
      if ((stem === undefined || ext === undefined) && context.filename) {
        const split = root.FilenameUtils?.splitExtension?.(context.filename) ?? {
          stem: context.filename,
          ext: "",
        };
        stem = stem ?? split.stem;
        ext = ext ?? split.ext;
      }

      const values = {
        course: context.course ?? "",
        title: context.title ?? "",
        stem: stem ?? "",
        ext: ext ?? "",
        date: dateStr,
        datetime: dateTimeStr,
        studentId: context.studentId ?? "",
        name: context.name ?? "",
      };
      const expanded = source.replace(
        /\{(course|title|stem|ext|date|datetime|studentId|name)\}/g,
        (_match, key) => String(values[key]),
      );
      const sanitized = root.FilenameUtils?.sanitizeFilename?.(expanded);
      return sanitized?.filename ?? expanded;
    }

    /**
     * リネーム履歴にパターンを追加した新しい配列を返す（元配列は破壊しない）。
     * 空文字を除き、重複は先頭へ移動し、最大 maxItems 件に制限する
     * @param {string[]} history
     * @param {string} pattern
     * @param {number} [maxItems=8]
     * @returns {string[]}
     */
    static recordHistory(history, pattern, maxItems = 8) {
      const limit = Number.isInteger(maxItems) && maxItems > 0 ? maxItems : 8;
      const cleaned = [];
      for (const item of Array.isArray(history) ? history : []) {
        const value = String(item ?? "").trim();
        if (value !== "" && !cleaned.includes(value)) {
          cleaned.push(value);
        }
      }
      const target = String(pattern ?? "").trim();
      const next = target !== "" ? [target, ...cleaned.filter((item) => item !== target)] : cleaned;
      return next.slice(0, limit);
    }

    /**
     * 汎用的な命名プリセットの既定値を返す（呼び出し毎に新しい配列を返す）
     * @returns {{ label: string, pattern: string }[]}
     */
    static getDefaultPresets() {
      return [
        { label: "日付＋元ファイル名", pattern: "{date}_{stem}{ext}" },
        { label: "課題名＋日付", pattern: "{title}_{date}{ext}" },
        { label: "コース＋課題名", pattern: "{course}_{title}{ext}" },
      ];
    }

    /**
     * 拡張子文字列を小文字・先頭ドット付きに正規化する
     * @param {string} ext
     * @returns {string}
     */
    static #normalizeExt(ext) {
      const clean = String(ext ?? "").trim().toLowerCase();
      if (clean === "") return "";
      return clean.startsWith(".") ? clean : `.${clean}`;
    }

    /**
     * 比較用の正規形を返す（同義拡張子を統一する）
     * @param {string} ext
     * @returns {string}
     */
    static #canonicalExt(ext) {
      return EXTENSION_SYNONYMS.get(ext) ?? ext;
    }

    /**
     * FilenameUtils が無い環境向けの簡易拡張子分離
     * @param {string} filename
     * @returns {string}
     */
    static #splitExt(filename) {
      const clean = String(filename ?? "").trim();
      const lastDot = clean.lastIndexOf(".");
      if (lastDot <= 0 || lastDot === clean.length - 1) return "";
      return clean.slice(lastDot);
    }
  }

  root.RenamePresets = RenamePresets;
})();
