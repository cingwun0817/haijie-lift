/**
 * 預約進行到一半的狀態：使用者按下「預約」或傳送預約文字後，官方帳號問「要加備註嗎？」，
 * 下一則文字訊息就是備註，收到後才建立預約；按「不用備註」則直接建立。
 * 只放在記憶體裡（不寫資料庫）：伺服器重新啟動時會遺失，使用者重新按「預約」即可。
 */
/** 要預約的車和一段日期（含頭尾；只預約一天時 startDate 和 endDate 相同） */
export type ReservationBooking = { liftId: number; startDate: string; endDate: string };

export type ReservationNoteDraft = ReservationBooking & { expiresAt: Date };

export interface ReservationNoteDrafts {
  /** 沒有草稿或已經過期時回傳 null */
  get(lineUserId: string, now: Date): ReservationNoteDraft | null;
  set(lineUserId: string, booking: ReservationBooking, now: Date): void;
  delete(lineUserId: string): void;
}

/** 按下「預約」後多久內要回覆備註；過期後傳來的文字不會被當成備註 */
export const RESERVATION_NOTE_DRAFT_TTL_MS = 30 * 60 * 1000;

export function createMemoryReservationNoteDrafts(ttlMs = RESERVATION_NOTE_DRAFT_TTL_MS): ReservationNoteDrafts {
  const drafts = new Map<string, ReservationNoteDraft>();
  return {
    get(lineUserId, now) {
      const draft = drafts.get(lineUserId);
      if (!draft) return null;
      if (draft.expiresAt.getTime() <= now.getTime()) {
        drafts.delete(lineUserId);
        return null;
      }
      return { ...draft };
    },
    set(lineUserId, { liftId, startDate, endDate }, now) {
      // 順便清掉過期的草稿，避免一直累積
      for (const [id, d] of drafts) if (d.expiresAt.getTime() <= now.getTime()) drafts.delete(id);
      drafts.set(lineUserId, { liftId, startDate, endDate, expiresAt: new Date(now.getTime() + ttlMs) });
    },
    delete(lineUserId) {
      drafts.delete(lineUserId);
    },
  };
}
