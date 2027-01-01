// shared/deadline_utils.ts — ホームダッシュボード用の締切日時ユーティリティ (parse / 残り時間 / ICS 生成)

const DEADLINE_TEXT_RE = /(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const URGENT_THRESHOLD_MS = DAY_MS;
const SOON_THRESHOLD_MS = 3 * DAY_MS;
const UPCOMING_THRESHOLD_MS = 7 * DAY_MS;
const DEFAULT_EVENT_DURATION_MS = 30 * 60_000;
const ICS_PRODID = "-//manaba-extension//JP";
const DEFAULT_UID_DOMAIN = "manaba-extension.local";
const DEFAULT_ALARM_DESCRIPTION = "課題の締切が近づいています";

export type DeadlineUrgency = "overdue" | "urgent" | "soon" | "upcoming" | "normal";

export interface RemainingDeadlineInfo {
  label: string;
  urgency: DeadlineUrgency;
  diffMs: number;
}

export interface DeadlineAssignmentLike {
  assignmentId?: string;
  key?: string;
  courseName?: string;
  title?: string;
  typeLabel?: string;
  url?: string;
  deadline?: string | null;
  deadlineMs?: number | null;
}

export interface BuildIcsOptions {
  nowMs?: number;
  uidDomain?: string;
  eventDurationMs?: number;
  alarmDescription?: string;
}

/**
 * "YYYY-MM-DD HH:MM" / "YYYY-MM-DD" 形式の文字列をローカル時刻の epoch ms に変換する。
 * 前後に余計な文字列があっても日時部分を抽出する。空文字・不正日付・範囲外の月日は null。
 */
function parseDeadline(text: string | null | undefined): number | null {
  const source = String(text ?? "");
  if (!source.trim()) return null;
  const match = source.match(DEADLINE_TEXT_RE);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] != null ? Number(match[4]) : 0;
  const minute = match[5] != null ? Number(match[5]) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    return null;
  }
  // new Date(year, ...) は year が 0-99 のとき 1900+year と解釈するため setFullYear で明示する
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(hour, minute, 0, 0);
  // 範囲外指定（例: 2月30日）は繰り上がるため、往復チェックで弾く
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null;
  }
  const ms = date.getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 課題オブジェクトから締切 epoch ms を解決する（deadlineMs 優先、なければ deadline 文字列を解析）
 */
function resolveDeadlineMs(assignment: DeadlineAssignmentLike | null | undefined): number | null {
  if (!assignment || typeof assignment !== "object") return null;
  if (typeof assignment.deadlineMs === "number" && Number.isFinite(assignment.deadlineMs)) {
    return assignment.deadlineMs;
  }
  return parseDeadline(assignment.deadline);
}

/**
 * 締切までの残り時間をラベルと緊急度に変換する
 */
function formatRemaining(
  deadlineMs: number | null | undefined,
  nowMs = Date.now(),
): RemainingDeadlineInfo | null {
  if (deadlineMs === null || deadlineMs === undefined || !Number.isFinite(deadlineMs)) {
    return null;
  }
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const diffMs = deadlineMs - now;
  if (diffMs < 0) {
    return { label: "期限切れ", urgency: "overdue", diffMs };
  }
  if (diffMs <= URGENT_THRESHOLD_MS) {
    const hours = Math.floor(diffMs / HOUR_MS);
    const minutes = Math.floor((diffMs % HOUR_MS) / 60_000);
    const label =
      hours <= 0
        ? `あと${minutes}分`
        : minutes <= 0
          ? `あと${hours}時間`
          : `あと${hours}時間${minutes}分`;
    return { label, urgency: "urgent", diffMs };
  }
  if (diffMs <= SOON_THRESHOLD_MS) {
    const days = Math.floor(diffMs / DAY_MS);
    const hours = Math.floor((diffMs % DAY_MS) / HOUR_MS);
    const label = hours <= 0 ? `あと${days}日` : `あと${days}日${hours}時間`;
    return { label, urgency: "soon", diffMs };
  }
  const days = Math.floor(diffMs / DAY_MS);
  if (diffMs <= UPCOMING_THRESHOLD_MS) {
    return { label: `あと${days}日`, urgency: "upcoming", diffMs };
  }
  return { label: `あと${days}日`, urgency: "normal", diffMs };
}

/**
 * 課題配列を締切昇順にソートした新しい配列を返す（締切なし・無効は末尾、元配列は破壊しない）
 */
function sortAssignmentsByDeadline<T extends DeadlineAssignmentLike>(
  assignments: readonly T[] | null | undefined,
  nowMs = Date.now(),
): T[] {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const list = Array.isArray(assignments) ? assignments : [];
  const decorated = list.map((assignment, index) => {
    const deadlineMs = resolveDeadlineMs(assignment);
    return {
      assignment,
      index,
      diffMs: deadlineMs !== null && Number.isFinite(deadlineMs) ? deadlineMs - now : null,
    };
  });
  decorated.sort((a, b) => {
    if (a.diffMs !== null && b.diffMs !== null) {
      return a.diffMs - b.diffMs || a.index - b.index;
    }
    if (a.diffMs !== null) return -1;
    if (b.diffMs !== null) return 1;
    return a.index - b.index;
  });
  return decorated.map((entry) => entry.assignment);
}

/**
 * RFC 5545 のテキスト値エスケープ（\ ; , と改行）
 */
function escapeIcsText(text: string | null | undefined): string {
  return String(text ?? "")
    .replaceAll("\\", "\\\\")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replaceAll(/\r\n|\r|\n/g, "\\n");
}

/**
 * epoch ms を UTC の ICS 日時形式 (YYYYMMDDTHHMMSSZ) に変換する
 */
function formatIcsUtc(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1)}${pad(
    date.getUTCDate(),
  )}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

/**
 * 締切日時ユーティリティ。ホームダッシュボードの締切ウィジェットと ICS エクスポートで共有する。
 */
export class DeadlineUtils {
  static parseDeadline(text: string | null | undefined): number | null {
    return parseDeadline(text);
  }

  static formatRemaining(
    deadlineMs: number | null | undefined,
    nowMs = Date.now(),
  ): RemainingDeadlineInfo | null {
    return formatRemaining(deadlineMs, nowMs);
  }

  static sortAssignmentsByDeadline<T extends DeadlineAssignmentLike>(
    assignments: readonly T[] | null | undefined,
    nowMs = Date.now(),
  ): T[] {
    return sortAssignmentsByDeadline(assignments, nowMs);
  }

  static escapeIcsText(text: string | null | undefined): string {
    return escapeIcsText(text);
  }

  /**
   * 課題一覧から RFC 5545 準拠の .ics 文字列を生成する（改行は CRLF）。
   * 締切が無い・無効な課題はスキップする。
   */
  static buildIcsContent(
    assignments: readonly DeadlineAssignmentLike[] | null | undefined,
    options: BuildIcsOptions = {},
  ): string {
    const nowMs =
      typeof options.nowMs === "number" && Number.isFinite(options.nowMs)
        ? options.nowMs
        : Date.now();
    const uidDomain = options.uidDomain || DEFAULT_UID_DOMAIN;
    const durationMs =
      typeof options.eventDurationMs === "number" && Number.isFinite(options.eventDurationMs)
        ? options.eventDurationMs
        : DEFAULT_EVENT_DURATION_MS;
    const alarmDescription = options.alarmDescription || DEFAULT_ALARM_DESCRIPTION;
    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      `PRODID:${ICS_PRODID}`,
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
    ];
    const list = Array.isArray(assignments) ? assignments : [];
    let eventIndex = 0;
    for (const assignment of list) {
      const deadlineMs = resolveDeadlineMs(assignment);
      if (deadlineMs === null || !Number.isFinite(deadlineMs)) continue;
      eventIndex += 1;
      const courseName = String(assignment?.courseName ?? "").trim();
      const title = String(assignment?.title ?? "").trim();
      const summary = courseName ? `[${courseName}] ${title}` : title;
      const descriptionParts: string[] = [];
      if (courseName) descriptionParts.push(`コース: ${courseName}`);
      if (assignment?.typeLabel) descriptionParts.push(`タイプ: ${assignment.typeLabel}`);
      if (assignment?.url) descriptionParts.push(`URL: ${assignment.url}`);
      const uidSeed = String(
        assignment?.assignmentId ?? assignment?.key ?? `event-${eventIndex}`,
      ).replaceAll(/[^A-Za-z0-9._-]/g, "-");
      lines.push(
        "BEGIN:VEVENT",
        `UID:${uidSeed}@${uidDomain}`,
        `DTSTAMP:${formatIcsUtc(nowMs)}`,
        `DTSTART:${formatIcsUtc(deadlineMs)}`,
        `DTEND:${formatIcsUtc(deadlineMs + durationMs)}`,
        `SUMMARY:${escapeIcsText(summary)}`,
        `DESCRIPTION:${escapeIcsText(descriptionParts.join("\n"))}`,
      );
      if (assignment?.url) {
        lines.push(`URL:${escapeIcsText(assignment.url)}`);
      }
      for (const trigger of ["-PT24H", "-PT1H"]) {
        lines.push(
          "BEGIN:VALARM",
          `TRIGGER:${trigger}`,
          "ACTION:DISPLAY",
          `DESCRIPTION:${escapeIcsText(alarmDescription)}`,
          "END:VALARM",
        );
      }
      lines.push("END:VEVENT");
    }
    lines.push("END:VCALENDAR");
    return `${lines.join("\r\n")}\r\n`;
  }
}
