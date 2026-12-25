// shared/text_metrics.js — テキストの文字数・単語数・文数・行数・段落数を算出するユーティリティ

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  // 文終端記号の連続（。．.！!？?）。連続する記号は 1 つの文終端として扱う
  const SENTENCE_TERMINATOR_PATTERN = /[。．.！!？?]+/;
  // 数字に挟まれたピリオド（小数点）は文終端から除外するため一時的に置換する
  const DECIMAL_POINT_PATTERN = /(?<=\d)\.(?=\d)/g;
  const DECIMAL_PLACEHOLDER = "";
  // 英数字の単語。アポストロフィ・ハイフンで接続された語（don't / state-of-the-art）は 1 語として数える
  const WORD_PATTERN = /[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g;
  // 空行（空白のみの行）区切り
  const BLANK_LINE_PATTERN = /\n[ \t]*\n+/;

  /**
   * テキスト統計（文字数・単語数・文数・行数・段落数）の算出を担うユーティリティクラス
   */
  class TextMetrics {
    /**
     * テキストを解析して各種メトリクスを返す
     * @param {string} text
     * @returns {{
     *   charsWithSpaces: number,
     *   charsWithoutSpaces: number,
     *   words: number,
     *   sentences: number,
     *   lines: number,
     *   paragraphs: number
     * }}
     */
    static analyze(text) {
      const normalized = String(text ?? "").replace(/\r\n?/g, "\n");
      return {
        charsWithSpaces: Array.from(normalized).length,
        charsWithoutSpaces: Array.from(normalized.replace(/\s+/g, "")).length,
        words: TextMetrics.#countWords(normalized),
        sentences: TextMetrics.#countSentences(normalized),
        lines: normalized === "" ? 0 : normalized.split("\n").length,
        paragraphs: TextMetrics.#countParagraphs(normalized),
      };
    }

    /**
     * 英数字の単語数を数える（英語レポート向け。日本語は単語として数えない）
     * @param {string} text
     * @returns {number}
     */
    static #countWords(text) {
      const matches = text.match(WORD_PATTERN);
      return matches ? matches.length : 0;
    }

    /**
     * 文数を数える。文終端記号の連続を 1 文終端とし、小数点（3.14）や空文は過カウントしない。
     * 文終端記号で終わらない末尾のテキストも、内容があれば 1 文として数える
     * @param {string} text
     * @returns {number}
     */
    static #countSentences(text) {
      if (text.trim() === "") return 0;
      const protectedText = text.replace(DECIMAL_POINT_PATTERN, DECIMAL_PLACEHOLDER);
      let count = 0;
      for (const fragment of protectedText.split(SENTENCE_TERMINATOR_PATTERN)) {
        if (fragment.trim() !== "") {
          count += 1;
        }
      }
      return count;
    }

    /**
     * 空行区切りの非空段落数を数える
     * @param {string} text
     * @returns {number}
     */
    static #countParagraphs(text) {
      if (text.trim() === "") return 0;
      let count = 0;
      for (const segment of text.split(BLANK_LINE_PATTERN)) {
        if (segment.trim() !== "") {
          count += 1;
        }
      }
      return count;
    }
  }

  root.TextMetrics = TextMetrics;
})();
