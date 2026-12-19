// 操作紀錄下載 CSV：欄位與順序見 docs/spec.md 5.8。純函式，不讀資料庫。
// UTF-8 加 BOM（Excel 直接開中文不亂碼），每列以 CRLF 結尾；時間用台灣時間。

import { formatTaipeiDateTimeSeconds } from "@/lib/taipei-time";
import type { AuditEntryView } from "./audit-view";

const BOM = "﻿";

const COLUMNS: [header: string, value: (row: AuditEntryView) => string][] = [
  ["紀錄編號", (r) => String(r.entry.id)],
  ["時間", (r) => formatTaipeiDateTimeSeconds(r.entry.occurredAt)],
  ["操作者", (r) => r.actorName],
  ["操作者角色", (r) => r.actorRoleLabel],
  ["操作管道", (r) => r.channelLabel],
  ["動作", (r) => r.actionLabel],
  ["廠區", (r) => r.siteName],
  ["車號", (r) => r.liftCode],
  ["出廠序號", (r) => r.liftSerialNumber],
  ["自走車名稱", (r) => r.liftName],
  ["預約日期範圍", (r) => r.reservationDate],
  ["對象使用者", (r) => r.subjectName],
  ["內容說明", (r) => r.detail],
];

/**
 * 以 = + - @（或 Tab、CR）開頭的內容前面加上單引號，Excel 開啟時不會當成公式（名字、備註是使用者自己輸入的）。
 * 含逗號、雙引號或換行的欄位用雙引號包起來，裡面的雙引號重複一次（RFC 4180）。
 */
function field(raw: string): string {
  const value = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

const line = (values: string[]) => `${values.map(field).join(",")}\r\n`;

export function auditLogCsv(rows: readonly AuditEntryView[]): string {
  return BOM + line(COLUMNS.map(([header]) => header)) + rows.map((r) => line(COLUMNS.map(([, value]) => value(r)))).join("");
}
