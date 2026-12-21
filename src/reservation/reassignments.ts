// 一筆預約的來源和改派經過：從操作紀錄和拆段來源推算（GLOSSARY.md「改派」）。純函式，不讀資料庫，也不改操作紀錄。

import type { AuditEntry, Reservation, ReservationOrigin } from "./types";

/** 拆段來源：這筆預約從哪一筆拆出來；不是拆出來的是 null */
export type SplitSource = Pick<Reservation, "id" | "splitFromId">;

/** 改派經過依操作紀錄的順序由舊到新 */
export type ReassignmentEntries = {
  origin: ReservationOrigin;
  /** 換車：這筆預約現在的日子換過車，包括拆段之前的 */
  moved: AuditEntry[];
  /** 改派出去：這筆預約的某幾天搬到新預約 */
  movedOut: AuditEntry[];
};

/**
 * 只看拆段來源判斷的來源：查不到是哪一次操作拆出來的時候，分不出改派和拆出，一律當作拆出，不會誤認成建立
 */
export function originWithoutEntry(source: Pick<Reservation, "splitFromId">): ReservationOrigin {
  return source.splitFromId === null ? "created" : "split";
}

/**
 * 回傳查一筆預約來源和改派經過的函式。sources 要包含這筆預約和一路往上的來源，entries 是對這些預約的操作紀錄。
 * - 整段改派（沒有產生新預約）是那筆預約的一次換車；只改派其中幾天是新預約的一次換車，也是原預約的一次改派出去。
 * - 拆出來的預約帶著原預約在拆段之前的換車，一路往上追；原預約的改派出去、拆段之後才發生的改派都不帶。
 * - 單純拆出來的後半段（改派或取消中間幾天），不把造成拆段的那次操作算成自己的換車。
 */
export function reassignmentHistory(
  sources: readonly SplitSource[],
  entries: readonly AuditEntry[],
): (reservationId: number) => ReassignmentEntries {
  const splitFrom = new Map(sources.map((s) => [s.id, s.splitFromId]));
  const moves = new Map<number, AuditEntry[]>();
  const movedOut = new Map<number, AuditEntry[]>();
  /** 每筆拆出來的預約是哪一次操作拆出來的 */
  const createdBy = new Map<number, AuditEntry>();
  const push = (map: Map<number, AuditEntry[]>, id: number, entry: AuditEntry) => {
    const list = map.get(id);
    if (list) list.push(entry);
    else map.set(id, [entry]);
  };
  // 先後以操作紀錄的順序（id）為準，不看時間
  for (const entry of [...entries].sort((a, b) => a.id - b.id)) {
    if (entry.target.type !== "reservation") continue;
    const { reassignedReservationId: reassigned, splitReservationId: split } = entry.summary;
    if (typeof split === "number") createdBy.set(split, entry);
    if (entry.action !== "reservation.reassigned") continue;
    if (typeof reassigned === "number") {
      createdBy.set(reassigned, entry);
      push(movedOut, entry.target.id, entry);
    } else {
      push(moves, entry.target.id, entry);
    }
  }

  return (reservationId) => {
    const moved: AuditEntry[] = [];
    let before = Infinity;
    // 由下往上：每往上一層，只取拆段之前的換車
    for (let id: number | null = reservationId; id !== null; ) {
      moved.push(...(moves.get(id) ?? []).filter((e) => e.id < before));
      const created = createdBy.get(id);
      const parent: number | null = splitFrom.get(id) ?? null;
      // 找不到是哪一次操作拆出來的，就不知道哪些改派在拆段之前，不往上帶
      if (parent === null || !created) break;
      if (created.summary.reassignedReservationId === id) moved.push(created);
      before = created.id;
      id = parent;
    }
    const origin =
      createdBy.get(reservationId)?.summary.reassignedReservationId === reservationId
        ? "reassigned"
        : originWithoutEntry({ splitFromId: splitFrom.get(reservationId) ?? null });
    return { origin, moved: moved.sort((a, b) => a.id - b.id), movedOut: movedOut.get(reservationId) ?? [] };
  };
}
