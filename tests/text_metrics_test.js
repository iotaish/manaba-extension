globalThis.__MANABA_EXT_TEST__ = true;

import assert from "node:assert/strict";
import "../source_code/shared/text_metrics.js";

const { TextMetrics } = globalThis.ManabaExt;

Deno.test("TextMetrics.analyze: 日本語テキストの各メトリクスを算出する", () => {
  const result = TextMetrics.analyze("こんにちは。今日は良い天気です。");
  assert.equal(result.charsWithSpaces, 16);
  assert.equal(result.charsWithoutSpaces, 16);
  assert.equal(result.words, 0);
  assert.equal(result.sentences, 2);
  assert.equal(result.lines, 1);
  assert.equal(result.paragraphs, 1);
});

Deno.test("TextMetrics.analyze: 英語テキストの単語数・文数を算出する", () => {
  const result = TextMetrics.analyze("Hello world. This is a test.");
  assert.equal(result.charsWithSpaces, 28);
  assert.equal(result.charsWithoutSpaces, 23);
  assert.equal(result.words, 6);
  assert.equal(result.sentences, 2);
  assert.equal(result.lines, 1);
  assert.equal(result.paragraphs, 1);
});

Deno.test("TextMetrics.analyze: アポストロフィ・ハイフン接続の語を 1 語として数える", () => {
  assert.equal(TextMetrics.analyze("I don't know").words, 3);
  assert.equal(TextMetrics.analyze("state-of-the-art").words, 1);
  assert.equal(TextMetrics.analyze("これはpenです").words, 1);
});

Deno.test("TextMetrics.analyze: サロゲートペアを 1 文字として数える", () => {
  assert.equal(TextMetrics.analyze("😀").charsWithSpaces, 1);
  assert.equal(TextMetrics.analyze("a😀b").charsWithSpaces, 3);
  assert.equal(TextMetrics.analyze("😀😀").charsWithSpaces, 2);
  assert.equal(TextMetrics.analyze("😀").charsWithoutSpaces, 1);
});

Deno.test("TextMetrics.analyze: 空白・改行を除外した文字数を算出する", () => {
  const result = TextMetrics.analyze("a b\nc");
  assert.equal(result.charsWithSpaces, 5);
  assert.equal(result.charsWithoutSpaces, 3);
});

Deno.test("TextMetrics.analyze: 小数点を文終端として過カウントしない", () => {
  assert.equal(TextMetrics.analyze("円周率は3.14です。").sentences, 1);
  assert.equal(TextMetrics.analyze("3.14").sentences, 1);
  assert.equal(TextMetrics.analyze("値は3.14。次の文。").sentences, 2);
  assert.equal(TextMetrics.analyze("バージョン1.2.3を提出。").sentences, 1);
});

Deno.test("TextMetrics.analyze: 文終端記号の連続を 1 文終端として数え空文は数えない", () => {
  assert.equal(TextMetrics.analyze("。。。").sentences, 0);
  assert.equal(TextMetrics.analyze("こんにちは。。。").sentences, 1);
  assert.equal(TextMetrics.analyze("えっ？！").sentences, 1);
  assert.equal(TextMetrics.analyze("本当！？嘘？").sentences, 2);
  // 文終端記号で終わらない末尾のテキストも内容があれば 1 文として数える
  assert.equal(TextMetrics.analyze("Hello").sentences, 1);
});

Deno.test("TextMetrics.analyze: 空文字・空白のみのテキストはすべて 0 を返す", () => {
  const empty = TextMetrics.analyze("");
  assert.deepEqual(empty, {
    charsWithSpaces: 0,
    charsWithoutSpaces: 0,
    words: 0,
    sentences: 0,
    lines: 0,
    paragraphs: 0,
  });
  const whitespace = TextMetrics.analyze("   \n  ");
  assert.equal(whitespace.sentences, 0);
  assert.equal(whitespace.paragraphs, 0);
  assert.equal(whitespace.words, 0);
  assert.equal(whitespace.lines, 2);
});

Deno.test("TextMetrics.analyze: 改行区切りの行数を算出する（CRLF/CR も \\n に正規化）", () => {
  assert.equal(TextMetrics.analyze("a\nb\nc").lines, 3);
  assert.equal(TextMetrics.analyze("a").lines, 1);
  assert.equal(TextMetrics.analyze("a\n").lines, 2);
  const crlf = TextMetrics.analyze("a\r\nb\rc");
  assert.equal(crlf.charsWithSpaces, 5);
  assert.equal(crlf.lines, 3);
});

Deno.test("TextMetrics.analyze: 空行区切りの段落数を算出する", () => {
  const result = TextMetrics.analyze("段落1です。\n\n段落2です。\n\n\n段落3です。");
  assert.equal(result.paragraphs, 3);
  assert.equal(result.lines, 6);
  assert.equal(result.sentences, 3);
  assert.equal(TextMetrics.analyze("a\nb").paragraphs, 1);
  assert.equal(TextMetrics.analyze("a\n \nb").paragraphs, 2);
  assert.equal(TextMetrics.analyze("a\n\n").paragraphs, 1);
});

Deno.test("TextMetrics.analyze: 日本語と英語の混在テキストを解析する", () => {
  const result = TextMetrics.analyze("This is a pen。これはペンです。");
  assert.equal(result.words, 4);
  assert.equal(result.sentences, 2);
  assert.equal(result.lines, 1);
  assert.equal(result.paragraphs, 1);
});
