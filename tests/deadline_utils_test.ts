import { test } from "bun:test";
import assert from "node:assert/strict";
import { DeadlineUtils } from "../src/shared/deadline_utils.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

test("DeadlineUtils.parseDeadline: 日時あり・日付のみの文字列をローカル時刻の epoch ms に変換する", () => {
  const withTime = DeadlineUtils.parseDeadline("2026-12-01 23:59");
  assert.ok(typeof withTime === "number" && Number.isFinite(withTime));
  const dt = new Date(withTime);
  assert.equal(dt.getFullYear(), 2026);
  assert.equal(dt.getMonth(), 11);
  assert.equal(dt.getDate(), 1);
  assert.equal(dt.getHours(), 23);
  assert.equal(dt.getMinutes(), 59);
  assert.equal(dt.getSeconds(), 0);

  const dateOnly = DeadlineUtils.parseDeadline("2026-12-01");
  assert.ok(typeof dateOnly === "number" && Number.isFinite(dateOnly));
  const dateOnlyDt = new Date(dateOnly);
  assert.equal(dateOnlyDt.getFullYear(), 2026);
  assert.equal(dateOnlyDt.getMonth(), 11);
  assert.equal(dateOnlyDt.getDate(), 1);
  assert.equal(dateOnlyDt.getHours(), 0);
  assert.equal(dateOnlyDt.getMinutes(), 0);

  // 前後に余計な文字列があっても日時部分を抽出する
  const embedded = DeadlineUtils.parseDeadline("受付終了日時: 2026-12-01 23:59 まで");
  assert.equal(embedded, withTime);
});

test("DeadlineUtils.parseDeadline: 空文字・不正日付・範囲外の月日は null を返す", () => {
  assert.equal(DeadlineUtils.parseDeadline(""), null);
  assert.equal(DeadlineUtils.parseDeadline("   "), null);
  assert.equal(DeadlineUtils.parseDeadline("未設定"), null);
  assert.equal(DeadlineUtils.parseDeadline("2026/12/01"), null);
  assert.equal(DeadlineUtils.parseDeadline("2026-13-01"), null); // 月が範囲外
  assert.equal(DeadlineUtils.parseDeadline("2026-00-10"), null);
  assert.equal(DeadlineUtils.parseDeadline("2026-02-30"), null); // 存在しない日
  assert.equal(DeadlineUtils.parseDeadline("2026-12-32"), null);
  assert.equal(DeadlineUtils.parseDeadline("2026-12-01 24:00"), null); // 時が範囲外
  assert.equal(DeadlineUtils.parseDeadline("2026-12-01 23:60"), null); // 分が範囲外
  assert.equal(DeadlineUtils.parseDeadline(null), null);
  assert.equal(DeadlineUtils.parseDeadline(undefined), null);
});

test("DeadlineUtils.formatRemaining: 非有限の締切には null を返す", () => {
  assert.equal(DeadlineUtils.formatRemaining(Number.NaN), null);
  assert.equal(DeadlineUtils.formatRemaining(Number.POSITIVE_INFINITY), null);
  assert.equal(DeadlineUtils.formatRemaining(undefined), null);
  assert.equal(DeadlineUtils.formatRemaining(null), null);
});

test("DeadlineUtils.formatRemaining: 期限切れ (overdue) を判定する", () => {
  const now = 1_700_000_000_000;
  const result = DeadlineUtils.formatRemaining(now - 1, now);
  assert.ok(result);
  assert.equal(result.urgency, "overdue");
  assert.equal(result.label, "期限切れ");
  assert.equal(result.diffMs, -1);

  const longOverdue = DeadlineUtils.formatRemaining(now - 30 * DAY_MS, now);
  assert.ok(longOverdue);
  assert.equal(longOverdue.urgency, "overdue");
  assert.equal(longOverdue.label, "期限切れ");
});

test("DeadlineUtils.formatRemaining: 24時間以内 (urgent) のラベルを判定する", () => {
  const now = 1_700_000_000_000;

  const hoursAndMinutes = DeadlineUtils.formatRemaining(now + 5 * HOUR_MS + 30 * 60_000, now);
  assert.ok(hoursAndMinutes);
  assert.equal(hoursAndMinutes.urgency, "urgent");
  assert.equal(hoursAndMinutes.label, "あと5時間30分");

  const minutesOnly = DeadlineUtils.formatRemaining(now + 45 * 60_000, now);
  assert.ok(minutesOnly);
  assert.equal(minutesOnly.urgency, "urgent");
  assert.equal(minutesOnly.label, "あと45分");

  const exactHours = DeadlineUtils.formatRemaining(now + 3 * HOUR_MS, now);
  assert.ok(exactHours);
  assert.equal(exactHours.urgency, "urgent");
  assert.equal(exactHours.label, "あと3時間");

  // ちょうど24時間は urgent の境界
  const boundary = DeadlineUtils.formatRemaining(now + DAY_MS, now);
  assert.ok(boundary);
  assert.equal(boundary.urgency, "urgent");
  assert.equal(boundary.label, "あと24時間");
});

test("DeadlineUtils.formatRemaining: 72時間以内 (soon) のラベルを判定する", () => {
  const now = 1_700_000_000_000;

  const result = DeadlineUtils.formatRemaining(now + DAY_MS + 2 * HOUR_MS, now);
  assert.ok(result);
  assert.equal(result.urgency, "soon");
  assert.equal(result.label, "あと1日2時間");

  const exactDays = DeadlineUtils.formatRemaining(now + 2 * DAY_MS, now);
  assert.ok(exactDays);
  assert.equal(exactDays.urgency, "soon");
  assert.equal(exactDays.label, "あと2日");

  // ちょうど72時間は soon の境界
  const boundary = DeadlineUtils.formatRemaining(now + 3 * DAY_MS, now);
  assert.ok(boundary);
  assert.equal(boundary.urgency, "soon");
  assert.equal(boundary.label, "あと3日");
});

test("DeadlineUtils.formatRemaining: 7日以内 (upcoming) とそれ以上 (normal) を判定する", () => {
  const now = 1_700_000_000_000;

  const upcoming = DeadlineUtils.formatRemaining(now + 5 * DAY_MS, now);
  assert.ok(upcoming);
  assert.equal(upcoming.urgency, "upcoming");
  assert.equal(upcoming.label, "あと5日");

  const boundary = DeadlineUtils.formatRemaining(now + 7 * DAY_MS, now);
  assert.ok(boundary);
  assert.equal(boundary.urgency, "upcoming");
  assert.equal(boundary.label, "あと7日");

  const normal = DeadlineUtils.formatRemaining(now + 30 * DAY_MS, now);
  assert.ok(normal);
  assert.equal(normal.urgency, "normal");
  assert.equal(normal.label, "あと30日");

  const justOver = DeadlineUtils.formatRemaining(now + 7 * DAY_MS + 1, now);
  assert.ok(justOver);
  assert.equal(justOver.urgency, "normal");
});

test("DeadlineUtils.sortAssignmentsByDeadline: 締切昇順・締切なしは末尾・元配列を破壊しない", () => {
  const now = 1_700_000_000_000;
  const assignments = [
    { title: "締切なし", deadlineMs: null },
    { title: "遅い", deadlineMs: now + 5 * DAY_MS },
    { title: "無効", deadlineMs: Number.NaN },
    { title: "早い", deadlineMs: now + DAY_MS },
    { title: "期限切れ", deadlineMs: now - DAY_MS },
    { title: "文字列締切", deadline: "2026-12-01 23:59" },
  ];
  const originalOrder = [...assignments];

  const sorted = DeadlineUtils.sortAssignmentsByDeadline(assignments, now);

  // 元配列は破壊されない
  assert.deepEqual(assignments, originalOrder);
  assert.notEqual(sorted, assignments);

  const titles = sorted.map((a) => a.title);
  // 期限切れ → 早い → 遅い → 文字列締切(2026-12-01) → 締切なし・無効は末尾（元順序を維持）
  assert.deepEqual(titles.slice(0, 3), ["期限切れ", "早い", "遅い"]);
  assert.equal(titles[3], "文字列締切");
  assert.deepEqual(titles.slice(4), ["締切なし", "無効"]);

  // deadlineMs が同じ場合は元の順序を維持する（安定ソート）
  const sameDeadline = [
    { title: "A", deadlineMs: now + DAY_MS },
    { title: "B", deadlineMs: now + DAY_MS },
  ];
  assert.deepEqual(
    DeadlineUtils.sortAssignmentsByDeadline(sameDeadline, now).map((a) => a.title),
    ["A", "B"],
  );

  // 空配列・非配列でも安全に動作する
  assert.deepEqual(DeadlineUtils.sortAssignmentsByDeadline([], now), []);
  assert.deepEqual(DeadlineUtils.sortAssignmentsByDeadline(null, now), []);
});

test("DeadlineUtils.escapeIcsText: RFC 5545 のエスケープを行う", () => {
  assert.equal(DeadlineUtils.escapeIcsText("plain"), "plain");
  assert.equal(DeadlineUtils.escapeIcsText("a;b"), "a\\;b");
  assert.equal(DeadlineUtils.escapeIcsText("a,b"), "a\\,b");
  assert.equal(DeadlineUtils.escapeIcsText("a\\b"), "a\\\\b");
  assert.equal(DeadlineUtils.escapeIcsText("line1\nline2"), "line1\\nline2");
  assert.equal(DeadlineUtils.escapeIcsText("line1\r\nline2"), "line1\\nline2");
  assert.equal(DeadlineUtils.escapeIcsText("a;b,c\\d\ne"), "a\\;b\\,c\\\\d\\ne");
  assert.equal(DeadlineUtils.escapeIcsText(null), "");
});

test("DeadlineUtils.buildIcsContent: RFC 5545 構造 (CRLF / VEVENT / VALARM) を生成する", () => {
  const now = Date.UTC(2026, 0, 5, 3, 0, 0); // 2026-01-05T03:00:00Z
  const deadlineMs = Date.UTC(2026, 0, 8, 14, 59, 0); // 2026-01-08T14:59:00Z
  const ics = DeadlineUtils.buildIcsContent(
    [
      {
        assignmentId: "1001",
        courseName: "コースA",
        title: "課題A",
        deadlineMs,
        url: "https://cit.manaba.jp/ct/course_1671612_report_1001",
        typeLabel: "レポート",
      },
    ],
    { nowMs: now },
  );

  // 改行はすべて CRLF
  assert.ok(ics.endsWith("\r\n"));
  const lines = ics.split("\r\n");
  assert.ok(!ics.replaceAll("\r\n", "").includes("\n"), "CRLF 以外の改行を含まない");

  // ヘッダ
  assert.equal(lines[0], "BEGIN:VCALENDAR");
  assert.ok(lines.includes("VERSION:2.0"));
  assert.ok(lines.includes("PRODID:-//manaba-extension//JP"));
  assert.ok(lines.includes("CALSCALE:GREGORIAN"));
  assert.ok(lines.includes("METHOD:PUBLISH"));
  assert.equal(lines[lines.length - 2], "END:VCALENDAR");

  // VEVENT
  assert.ok(lines.includes("BEGIN:VEVENT"));
  assert.ok(lines.includes("END:VEVENT"));
  assert.ok(lines.includes("UID:1001@manaba-extension.local"));
  assert.ok(lines.includes("DTSTAMP:20260105T030000Z"));
  assert.ok(lines.includes("DTSTART:20260108T145900Z"));
  // DTEND は既定で30分後
  assert.ok(lines.includes("DTEND:20260108T152900Z"));
  assert.ok(lines.includes("SUMMARY:[コースA] 課題A"));
  const description = lines.find((line) => line.startsWith("DESCRIPTION:"));
  assert.ok(description);
  assert.ok(description.includes("コース: コースA"));
  assert.ok(description.includes("URL: https://cit.manaba.jp/ct/course_1671612_report_1001"));
  assert.ok(lines.includes("URL:https://cit.manaba.jp/ct/course_1671612_report_1001"));

  // VALARM (-PT24H / -PT1H)
  const alarmCount = lines.filter((line) => line === "BEGIN:VALARM").length;
  assert.equal(alarmCount, 2);
  assert.ok(lines.includes("TRIGGER:-PT24H"));
  assert.ok(lines.includes("TRIGGER:-PT1H"));
  assert.equal(lines.filter((line) => line === "END:VALARM").length, 2);
  assert.ok(lines.includes("ACTION:DISPLAY"));
});

test("DeadlineUtils.buildIcsContent: 締切なしの課題はスキップし、エスケープを適用する", () => {
  const now = Date.UTC(2026, 0, 5, 3, 0, 0);
  const ics = DeadlineUtils.buildIcsContent(
    [
      { assignmentId: "1", title: "締切なし", deadlineMs: null },
      { assignmentId: "2", title: "無効", deadlineMs: Number.NaN },
      { assignmentId: "3", title: "文字列のみ", deadline: "未設定" },
      {
        assignmentId: "4",
        courseName: "コース,B",
        title: "課題;C\\D",
        deadlineMs: Date.UTC(2026, 0, 10, 0, 0, 0),
        url: "https://cit.manaba.jp/ct/course_1_report_4",
      },
    ],
    { nowMs: now },
  );

  const eventCount = ics.split("\r\n").filter((line) => line === "BEGIN:VEVENT").length;
  assert.equal(eventCount, 1);
  assert.ok(ics.includes("UID:4@manaba-extension.local"));
  assert.ok(!ics.includes("UID:1@"));
  assert.ok(!ics.includes("UID:2@"));
  assert.ok(!ics.includes("UID:3@"));
  // SUMMARY のカンマ・セミコロン・バックスラッシュがエスケープされる
  assert.ok(ics.includes("SUMMARY:[コース\\,B] 課題\\;C\\\\D"));

  // 締切が1件もない場合は VCALENDAR の骨組みだけを返す
  const empty = DeadlineUtils.buildIcsContent([{ title: "なし" }], { nowMs: now });
  assert.ok(empty.includes("BEGIN:VCALENDAR"));
  assert.ok(empty.includes("END:VCALENDAR"));
  assert.ok(!empty.includes("BEGIN:VEVENT"));
});
