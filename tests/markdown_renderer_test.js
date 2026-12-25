import assert from "node:assert/strict";

globalThis.__MANABA_EXT_TEST__ = true;
await import("../source_code/shared/markdown_renderer.js");

const { MarkdownRenderer } = globalThis.ManabaExt;

Deno.test("MarkdownRenderer.escapeHtml: HTML 特殊文字をすべてエスケープする", () => {
  assert.equal(
    MarkdownRenderer.escapeHtml(`<script>alert("x")</script>&'`),
    "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;",
  );
});

Deno.test("MarkdownRenderer.sanitizeLinkUrl: 安全なスキームのみ許可し危険なものは拒否する", () => {
  assert.equal(
    MarkdownRenderer.sanitizeLinkUrl("https://example.com/a?b=1"),
    "https://example.com/a?b=1",
  );
  assert.equal(MarkdownRenderer.sanitizeLinkUrl("http://example.com"), "http://example.com");
  assert.equal(
    MarkdownRenderer.sanitizeLinkUrl("mailto:test@example.com"),
    "mailto:test@example.com",
  );
  assert.equal(MarkdownRenderer.sanitizeLinkUrl("page_123c456"), "page_123c456");
  assert.equal(MarkdownRenderer.sanitizeLinkUrl("./relative/path.md"), "./relative/path.md");
  assert.equal(MarkdownRenderer.sanitizeLinkUrl("#section-1"), "#section-1");

  assert.equal(MarkdownRenderer.sanitizeLinkUrl("javascript:alert(1)"), "");
  assert.equal(MarkdownRenderer.sanitizeLinkUrl("JaVaScRiPt:alert(1)"), "");
  assert.equal(MarkdownRenderer.sanitizeLinkUrl("vbscript:msgbox(1)"), "");
  assert.equal(MarkdownRenderer.sanitizeLinkUrl("data:text/html;base64,PHNjcmlwdD4="), "");
  assert.equal(MarkdownRenderer.sanitizeLinkUrl("//evil.example.com/x"), "");
  assert.equal(MarkdownRenderer.sanitizeLinkUrl("java\nscript:alert(1)"), "");
  assert.equal(MarkdownRenderer.sanitizeLinkUrl("   "), "");
});

Deno.test("MarkdownRenderer.renderMarkdown: XSS ペイロードを完全に無害化する", () => {
  const malicious = [
    '<script>alert("xss")</script>',
    "<img src=x onerror=alert(1)>",
    "[click me](javascript:alert(1))",
    "[click me](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
    '<a href="javascript:alert(1)">x</a>',
    "**bold** <iframe src=//evil>",
  ].join("\n\n");

  const html = MarkdownRenderer.renderMarkdown(malicious);

  assert.equal(html.includes("<script"), false);
  assert.equal(html.includes("<img"), false);
  assert.equal(html.includes("<iframe"), false);
  assert.equal(html.includes('href="javascript:'), false);
  assert.equal(html.includes('href="data:'), false);
  assert.equal(html.includes("<a "), false);
  assert.equal(html.includes("&lt;script&gt;"), true);
  assert.equal(html.includes("&lt;img src=x onerror=alert(1)&gt;"), true);
  // 強調記法はエスケープ後も有効
  assert.equal(html.includes("<strong>bold</strong>"), true);
});

Deno.test("MarkdownRenderer.renderMarkdown: 見出し・リスト・引用・コードブロック・テーブル・水平線を描画する", () => {
  const markdown = [
    "# 見出し1",
    "## 見出し2",
    "###### 見出し6",
    "",
    "- 項目A",
    "- 項目B",
    "",
    "1. 第一",
    "2. 第二",
    "",
    "> 引用行1",
    "> 引用行2",
    "",
    "```js",
    "const x = 1 < 2;",
    "console.log(x);",
    "```",
    "",
    "| 名前 | 値 |",
    "| --- | --- |",
    "| a | 1 |",
    "| b | 2 |",
    "",
    "---",
    "",
    "段落「`インライン`」と **太字** と *斜体* と ~~打消~~ と [安全リンク](https://example.com)。",
  ].join("\n");

  const html = MarkdownRenderer.renderMarkdown(markdown);

  assert.equal(html.includes("<h1>見出し1</h1>"), true);
  assert.equal(html.includes("<h2>見出し2</h2>"), true);
  assert.equal(html.includes("<h6>見出し6</h6>"), true);
  assert.equal(html.includes("<ul><li>項目A</li><li>項目B</li></ul>"), true);
  assert.equal(html.includes("<ol><li>第一</li><li>第二</li></ol>"), true);
  assert.equal(html.includes("<blockquote>"), true);
  assert.equal(html.includes("引用行1"), true);
  assert.equal(html.includes('<pre class="manaba-ext-code" data-language="js"><code>'), true);
  assert.equal(html.includes("const x = 1 &lt; 2;"), true);
  assert.equal(html.includes("<table><thead><tr><th>名前</th><th>値</th></tr></thead>"), true);
  assert.equal(html.includes("<tbody><tr><td>a</td><td>1</td></tr>"), true);
  assert.equal(html.includes("<hr>"), true);
  assert.equal(
    html.includes(
      "<p>段落「<code>インライン</code>」と <strong>太字</strong> と <em>斜体</em> と <del>打消</del>",
    ),
    true,
  );
  assert.equal(
    html.includes(
      '<a href="https://example.com" rel="nofollow noopener noreferrer">安全リンク</a>',
    ),
    true,
  );
});

Deno.test("MarkdownRenderer.renderCode: 行番号用の行スパンを持ち内容を完全エスケープする", () => {
  const html = MarkdownRenderer.renderCode("line1\n<script>line2</script>\n", "py");
  assert.equal(html.startsWith('<pre class="manaba-ext-code" data-language="py"><code>'), true);
  assert.equal(html.includes("</code></pre>"), true);
  assert.equal((html.match(/<span class="code-line">/g) || []).length, 3);
  assert.equal(html.includes("&lt;script&gt;line2&lt;/script&gt;"), true);
  assert.equal(html.includes("<script>"), false);
});

Deno.test("MarkdownRenderer.detectKind: 拡張子から markdown / code / text を判定する", () => {
  assert.equal(MarkdownRenderer.detectKind("readme.md"), "markdown");
  assert.equal(MarkdownRenderer.detectKind("readme.markdown"), "markdown");
  assert.equal(MarkdownRenderer.detectKind("dir/第1回.MD"), "markdown");
  assert.equal(MarkdownRenderer.detectKind("script.py"), "code");
  assert.equal(MarkdownRenderer.detectKind("app.tsx"), "code");
  assert.equal(MarkdownRenderer.detectKind("data.json"), "code");
  assert.equal(MarkdownRenderer.detectKind("page.html?view=full"), "code");
  assert.equal(MarkdownRenderer.detectKind("notes.txt"), "text");
  assert.equal(MarkdownRenderer.detectKind("table.csv"), "text");
  assert.equal(MarkdownRenderer.detectKind("app.log"), "text");
  assert.equal(MarkdownRenderer.detectKind("no-extension"), "text");
});

Deno.test("MarkdownRenderer.buildPreviewHtmlDocument: CSP・セマンティック要素・テーマを備え <div> を使わない", () => {
  const html = MarkdownRenderer.buildPreviewHtmlDocument({
    filename: '第1回 "資料" <script>.md',
    text: "# タイトル\n\n本文 <img src=x onerror=alert(1)>",
    kind: "markdown",
    theme: "dark",
  });

  assert.equal(html.startsWith("<!DOCTYPE html>"), true);
  assert.equal(
    html.includes(
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src https: data:\">",
    ),
    true,
  );
  assert.equal(html.includes('data-theme="dark"'), true);
  assert.equal(html.includes("<main"), true);
  assert.equal(html.includes("<header"), true);
  assert.equal(html.includes("<article"), true);
  assert.equal(html.includes("<div"), false);
  assert.equal(html.includes("#id"), false);
  // ファイル名はタイトルと見出しでエスケープされる
  assert.equal(html.includes("&lt;script&gt;.md"), true);
  assert.equal(html.includes("<title>第1回 &quot;資料&quot; &lt;script&gt;.md</title>"), true);
  // 本文の生 HTML はエスケープされ、Markdown は描画される
  assert.equal(html.includes("<h1>タイトル</h1>"), true);
  assert.equal(html.includes("&lt;img src=x onerror=alert(1)&gt;"), true);
  // 行番号は CSS カウンタで表現される
  assert.equal(html.includes("counter(code-line)"), true);

  const lightHtml = MarkdownRenderer.buildPreviewHtmlDocument({
    filename: "a.py",
    text: "print(1)",
    kind: "code",
  });
  assert.equal(lightHtml.includes('data-theme="light"'), true);
  assert.equal(lightHtml.includes('data-language="py"'), true);
  assert.equal(lightHtml.includes('data-kind="code"'), true);
});
