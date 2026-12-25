// shared/markdown_renderer.js — 100% XSS 安全な純 JS Markdown / コードレンダラ

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  const CODE_EXTENSIONS = new Set([
    "js",
    "mjs",
    "ts",
    "tsx",
    "jsx",
    "py",
    "c",
    "cpp",
    "h",
    "java",
    "go",
    "rs",
    "rb",
    "php",
    "sh",
    "html",
    "htm",
    "css",
    "json",
    "yaml",
    "yml",
    "xml",
    "toml",
    "sql",
  ]);

  const ALLOWED_SCHEMES = new Set(["https", "http", "mailto"]);

  const PREVIEW_CSS = `
:root {
  --manaba-ext-preview-bg: #ffffff;
  --manaba-ext-preview-fg: #1f1f1f;
  --manaba-ext-preview-muted: #5f6368;
  --manaba-ext-preview-border: #dadce0;
  --manaba-ext-preview-accent: #0b57d0;
  --manaba-ext-preview-code-bg: #f8f9fa;
}
[data-theme="dark"] {
  --manaba-ext-preview-bg: #1f1f1f;
  --manaba-ext-preview-fg: #e8eaed;
  --manaba-ext-preview-muted: #9aa0a6;
  --manaba-ext-preview-border: #5f6368;
  --manaba-ext-preview-accent: #8ab4f8;
  --manaba-ext-preview-code-bg: #2d2e30;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 1.5rem;
  background: var(--manaba-ext-preview-bg);
  color: var(--manaba-ext-preview-fg);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif;
  line-height: 1.7;
}
.manaba-ext-preview { max-width: 60rem; margin: 0 auto; }
.manaba-ext-preview-header {
  margin-bottom: 1rem;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid var(--manaba-ext-preview-border);
}
.manaba-ext-preview-header h1 { margin: 0; font-size: 1.25rem; word-break: break-all; }
.manaba-ext-preview-body h1, .manaba-ext-preview-body h2, .manaba-ext-preview-body h3,
.manaba-ext-preview-body h4, .manaba-ext-preview-body h5, .manaba-ext-preview-body h6 {
  margin: 1.2em 0 0.5em;
  line-height: 1.3;
}
.manaba-ext-preview-body p { margin: 0.6em 0; }
.manaba-ext-preview-body a { color: var(--manaba-ext-preview-accent); }
.manaba-ext-preview-body blockquote {
  margin: 0.8em 0;
  padding: 0.2em 1em;
  border-left: 4px solid var(--manaba-ext-preview-border);
  color: var(--manaba-ext-preview-muted);
}
.manaba-ext-preview-body table {
  border-collapse: collapse;
  margin: 0.8em 0;
  width: 100%;
}
.manaba-ext-preview-body th, .manaba-ext-preview-body td {
  border: 1px solid var(--manaba-ext-preview-border);
  padding: 0.4em 0.7em;
  text-align: left;
}
.manaba-ext-preview-body th { background: var(--manaba-ext-preview-code-bg); }
.manaba-ext-preview-body hr {
  border: none;
  border-top: 1px solid var(--manaba-ext-preview-border);
  margin: 1.2em 0;
}
.manaba-ext-preview-body code {
  background: var(--manaba-ext-preview-code-bg);
  border-radius: 4px;
  padding: 0.1em 0.3em;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
  font-size: 0.92em;
}
.manaba-ext-code {
  counter-reset: code-line;
  background: var(--manaba-ext-preview-code-bg);
  border: 1px solid var(--manaba-ext-preview-border);
  border-radius: 6px;
  padding: 0.8em 1em;
  overflow-x: auto;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
  font-size: 0.9em;
  line-height: 1.6;
}
.manaba-ext-code .code-line {
  display: block;
  counter-increment: code-line;
  white-space: pre;
}
.manaba-ext-code .code-line::before {
  content: counter(code-line);
  display: inline-block;
  width: 3em;
  margin-right: 1em;
  text-align: right;
  color: var(--manaba-ext-preview-muted);
  user-select: none;
}
.manaba-ext-code[data-language]::after {
  content: attr(data-language);
  display: block;
  margin-top: 0.5em;
  text-align: right;
  font-size: 0.8em;
  color: var(--manaba-ext-preview-muted);
}
`;

  /**
   * 生 HTML を一切許さないエスケープベースの Markdown / コードレンダラ
   */
  class MarkdownRenderer {
    /**
     * HTML 特殊文字をエスケープする
     * @param {string} text
     * @returns {string}
     */
    static escapeHtml(text) {
      return String(text ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
    }

    /**
     * リンク URL を検査し、安全なものだけを返す（危険なスキームは "" を返す）
     * @param {string} url
     * @returns {string}
     */
    static sanitizeLinkUrl(url) {
      const trimmed = String(url ?? "").trim();
      if (!trimmed) return "";
      // ブラウザが URL から除去する制御文字・空白を取り除いた上でスキームを判定する
      const normalized = [...trimmed]
        .filter((ch) => {
          const code = ch.codePointAt(0);
          return code > 0x20 && code !== 0x7f;
        })
        .join("");
      if (!normalized) return "";
      if (normalized.startsWith("#")) return trimmed;
      const schemeMatch = normalized.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
      if (schemeMatch) {
        return ALLOWED_SCHEMES.has(schemeMatch[1].toLowerCase()) ? trimmed : "";
      }
      if (normalized.startsWith("//")) return "";
      return trimmed;
    }

    /**
     * インライン記法（コード・リンク・強調）を安全な HTML に変換する
     * @param {string} text
     * @returns {string}
     */
    static renderInline(text) {
      const raw = String(text ?? "");
      const pattern = /(`+)([^`]+)\1|\[([^\]]*)\]\(([^)\s]*)\)/g;
      let result = "";
      let lastIndex = 0;
      for (const match of raw.matchAll(pattern)) {
        result += MarkdownRenderer.#renderEmphasis(raw.slice(lastIndex, match.index));
        if (match[2] !== undefined) {
          result += `<code>${MarkdownRenderer.escapeHtml(match[2])}</code>`;
        } else {
          const labelHtml = MarkdownRenderer.#renderEmphasis(match[3]);
          const url = MarkdownRenderer.sanitizeLinkUrl(match[4]);
          result += url
            ? `<a href="${
              MarkdownRenderer.escapeHtml(url)
            }" rel="nofollow noopener noreferrer">${labelHtml}</a>`
            : labelHtml;
        }
        lastIndex = match.index + match[0].length;
      }
      result += MarkdownRenderer.#renderEmphasis(raw.slice(lastIndex));
      return result;
    }

    /**
     * Markdown テキストを安全な HTML に変換する（生 HTML タグは完全エスケープ）
     * @param {string} text
     * @returns {string}
     */
    static renderMarkdown(text) {
      const lines = String(text ?? "")
        .replaceAll("\r\n", "\n")
        .replaceAll("\r", "\n")
        .split("\n");
      const parts = [];
      let i = 0;
      while (i < lines.length) {
        const line = lines[i];

        const fence = line.match(/^```([a-zA-Z0-9+#-]*)\s*$/);
        if (fence) {
          const language = fence[1] || "";
          const codeLines = [];
          i++;
          while (i < lines.length && !/^```\s*$/.test(lines[i])) {
            codeLines.push(lines[i]);
            i++;
          }
          i++;
          parts.push(MarkdownRenderer.renderCode(codeLines.join("\n"), language));
          continue;
        }

        if (/^\s*$/.test(line)) {
          i++;
          continue;
        }

        const heading = line.match(/^(#{1,6})\s+(.*)$/);
        if (heading) {
          const level = heading[1].length;
          parts.push(`<h${level}>${MarkdownRenderer.renderInline(heading[2])}</h${level}>`);
          i++;
          continue;
        }

        if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
          parts.push("<hr>");
          i++;
          continue;
        }

        if (/^\s*>\s?/.test(line)) {
          const quoteLines = [];
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
            quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
            i++;
          }
          parts.push(
            `<blockquote>${MarkdownRenderer.renderMarkdown(quoteLines.join("\n"))}</blockquote>`,
          );
          continue;
        }

        if (
          line.includes("|") && i + 1 < lines.length &&
          MarkdownRenderer.#isTableSeparator(lines[i + 1])
        ) {
          const headerCells = MarkdownRenderer.#splitTableRow(line);
          i += 2;
          const rows = [];
          while (i < lines.length && lines[i].includes("|") && !/^\s*$/.test(lines[i])) {
            rows.push(MarkdownRenderer.#splitTableRow(lines[i]));
            i++;
          }
          const headHtml = headerCells
            .map((cell) => `<th>${MarkdownRenderer.renderInline(cell)}</th>`)
            .join("");
          const bodyHtml = rows
            .map((row) =>
              `<tr>${
                row.map((cell) => `<td>${MarkdownRenderer.renderInline(cell)}</td>`).join("")
              }</tr>`
            )
            .join("");
          parts.push(
            `<table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table>`,
          );
          continue;
        }

        if (/^\s*[-*]\s+/.test(line)) {
          const items = [];
          while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
            items.push(lines[i].replace(/^\s*[-*]\s+/, ""));
            i++;
          }
          parts.push(
            `<ul>${
              items.map((item) => `<li>${MarkdownRenderer.renderInline(item)}</li>`).join("")
            }</ul>`,
          );
          continue;
        }

        if (/^\s*\d+\.\s+/.test(line)) {
          const items = [];
          while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
            items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
            i++;
          }
          parts.push(
            `<ol>${
              items.map((item) => `<li>${MarkdownRenderer.renderInline(item)}</li>`).join("")
            }</ol>`,
          );
          continue;
        }

        const paragraphLines = [];
        while (
          i < lines.length && !/^\s*$/.test(lines[i]) &&
          !MarkdownRenderer.#isBlockStart(lines[i], lines[i + 1])
        ) {
          paragraphLines.push(lines[i]);
          i++;
        }
        parts.push(
          `<p>${paragraphLines.map((l) => MarkdownRenderer.renderInline(l)).join("<br>")}</p>`,
        );
      }
      return parts.join("\n");
    }

    /**
     * 行番号付きの <pre><code> HTML を返す（内容は完全エスケープ、行番号は CSS カウンタ）
     * @param {string} text
     * @param {string} [language]
     * @returns {string}
     */
    static renderCode(text, language = "") {
      const lines = String(text ?? "").split("\n");
      const langAttr = language ? ` data-language="${MarkdownRenderer.escapeHtml(language)}"` : "";
      const body = lines
        .map((line) => `<span class="code-line">${MarkdownRenderer.escapeHtml(line) || " "}</span>`)
        .join("\n");
      return `<pre class="manaba-ext-code"${langAttr}><code>${body}</code></pre>`;
    }

    /**
     * ファイル名からプレビュー種別（"markdown" / "code" / "text"）を判定する
     * @param {string} filename
     * @returns {"markdown" | "code" | "text"}
     */
    static detectKind(filename) {
      const clean = String(filename ?? "").split(/[?#]/)[0];
      const segment = clean.split("/").pop() || "";
      const dotIndex = segment.lastIndexOf(".");
      const ext = dotIndex > 0 ? segment.slice(dotIndex + 1).toLowerCase() : "";
      if (ext === "md" || ext === "markdown") return "markdown";
      if (CODE_EXTENSIONS.has(ext)) return "code";
      return "text";
    }

    /**
     * CSP メタタグとライト／ダーク対応 CSS を内蔵した完全な HTML5 プレビュー文書を返す
     * @param {{filename?: string, text?: string, kind?: string, theme?: string}} options
     * @returns {string}
     */
    static buildPreviewHtmlDocument({ filename, text, kind, theme = "light" } = {}) {
      const safeTheme = theme === "dark" ? "dark" : "light";
      const safeFilename = String(filename ?? "preview.txt");
      const safeKind = kind === "markdown" || kind === "code" ? kind : "text";
      let bodyHtml;
      if (safeKind === "markdown") {
        bodyHtml = MarkdownRenderer.renderMarkdown(text);
      } else if (safeKind === "code") {
        const segment = safeFilename.split(/[?#]/)[0].split("/").pop() || "";
        const dotIndex = segment.lastIndexOf(".");
        const language = dotIndex > 0 ? segment.slice(dotIndex + 1) : "";
        bodyHtml = MarkdownRenderer.renderCode(String(text ?? ""), language);
      } else {
        bodyHtml = MarkdownRenderer.renderCode(String(text ?? ""), "");
      }
      return `<!DOCTYPE html>
<html lang="ja" data-theme="${safeTheme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: data:">
<title>${MarkdownRenderer.escapeHtml(safeFilename)}</title>
<style>${PREVIEW_CSS}</style>
</head>
<body>
<main class="manaba-ext-preview">
<header class="manaba-ext-preview-header">
<h1>${MarkdownRenderer.escapeHtml(safeFilename)}</h1>
</header>
<article class="manaba-ext-preview-body" data-kind="${safeKind}">
${bodyHtml}
</article>
</main>
</body>
</html>`;
    }

    /**
     * エスケープ済みテキストへ強調記法を適用する
     * @param {string} text
     * @returns {string}
     */
    static #renderEmphasis(text) {
      let html = MarkdownRenderer.escapeHtml(text);
      html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      html = html.replace(/~~([^~]+)~~/g, "<del>$1</del>");
      html = html.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
      return html;
    }

    /**
     * テーブル区切り行（|---|---|）かどうかを判定する
     * @param {string} line
     * @returns {boolean}
     */
    static #isTableSeparator(line) {
      const trimmed = String(line ?? "").trim();
      if (!trimmed.includes("-")) return false;
      const cells = MarkdownRenderer.#splitTableRow(trimmed);
      return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell));
    }

    /**
     * テーブル行をセル配列に分割する
     * @param {string} line
     * @returns {string[]}
     */
    static #splitTableRow(line) {
      const trimmed = String(line ?? "").trim();
      const inner = trimmed.replace(/^\|/, "").replace(/\|$/, "");
      return inner.split("|").map((cell) => cell.trim());
    }

    /**
     * 段落を打ち切るブロック開始行かどうかを判定する
     * @param {string} line
     * @param {string | undefined} nextLine
     * @returns {boolean}
     */
    static #isBlockStart(line, nextLine) {
      return /^```/.test(line) || /^(#{1,6})\s+/.test(line) ||
        /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line) || /^\s*>\s?/.test(line) ||
        /^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line) ||
        (line.includes("|") && nextLine !== undefined &&
          MarkdownRenderer.#isTableSeparator(nextLine));
    }
  }

  root.MarkdownRenderer = MarkdownRenderer;
})();
