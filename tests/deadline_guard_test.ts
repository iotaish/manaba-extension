import { test } from "bun:test";
import assert from "node:assert/strict";
import { DeadlineGuard } from "../src/shared/deadline_guard.ts";

test("DeadlineGuard.parseDeadlineMs: manaba の受付終了日時と未設定を正しく扱う", () => {
  const ms = DeadlineGuard.parseDeadlineMs("2026-12-01 23:59");
  assert.ok(typeof ms === "number" && ms > 0);
  const dt = new Date(ms);
  assert.equal(dt.getFullYear(), 2026);
  assert.equal(dt.getMonth(), 11);
  assert.equal(dt.getDate(), 1);
  assert.equal(dt.getHours(), 23);
  assert.equal(dt.getMinutes(), 59);
  assert.equal(dt.getSeconds(), 59);

  assert.equal(DeadlineGuard.parseDeadlineMs("未設定"), null);
  assert.equal(DeadlineGuard.parseDeadlineMs(""), null);
});

test("DeadlineGuard.evaluate: upload_first は残り30秒+転送見積未満で拒否する", () => {
  const now = 1_700_000_000_000;
  const deadline = now + 20_000; // 20秒後

  const denied = DeadlineGuard.evaluate({
    mode: "upload_first",
    deadlineMs: deadline,
    localNowMs: now,
    fileSizeBytes: 1024,
  });
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, "insufficient_margin_for_upload_first");

  const allowed = DeadlineGuard.evaluate({
    mode: "upload_first",
    deadlineMs: now + 60_000,
    localNowMs: now,
    fileSizeBytes: 1024,
  });
  assert.equal(allowed.allowed, true);
});

test("DeadlineGuard.evaluate: delete_fallback は締切不明時フェイルクローズ、かつ90秒+見積未満を拒否する", () => {
  const now = 1_700_000_000_000;

  const unknown = DeadlineGuard.evaluate({
    mode: "delete_fallback",
    deadlineMs: null,
    localNowMs: now,
  });
  assert.equal(unknown.allowed, false);
  assert.equal(unknown.reason, "deadline_unknown_fail_closed");

  const tooClose = DeadlineGuard.evaluate({
    mode: "delete_fallback",
    deadlineMs: now + 60_000,
    localNowMs: now,
  });
  assert.equal(tooClose.allowed, false);
  assert.equal(tooClose.reason, "insufficient_margin_for_delete_fallback");

  const safe = DeadlineGuard.evaluate({
    mode: "delete_fallback",
    deadlineMs: now + 180_000,
    localNowMs: now,
  });
  assert.equal(safe.allowed, true);
});

test("DeadlineGuard.evaluate: pre_rename は締切直前でも中止せず near_deadline を通知する", () => {
  const now = 1_700_000_000_000;
  const res = DeadlineGuard.evaluate({
    mode: "pre_rename",
    deadlineMs: now + 5_000,
    localNowMs: now,
  });
  assert.equal(res.allowed, true);
  assert.equal(res.isNearDeadline, true);
});
