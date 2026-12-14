/**
 * 報修進行到一半的狀態：使用者選好自走車後，下一則文字訊息就是故障描述。
 * 只放在記憶體裡（不寫資料庫）：伺服器重新啟動時會遺失，使用者重新點「報修」即可。
 */
export type RepairDraft = { liftId: number; expiresAt: Date };

export interface RepairDrafts {
  /** 沒有草稿或已經過期時回傳 null */
  get(lineUserId: string, now: Date): RepairDraft | null;
  set(lineUserId: string, liftId: number, now: Date): void;
  delete(lineUserId: string): void;
}

/** 選好車後多久內要輸入故障描述；過期後傳來的文字不會被當成報修 */
export const REPAIR_DRAFT_TTL_MS = 30 * 60 * 1000;

export function createMemoryRepairDrafts(ttlMs = REPAIR_DRAFT_TTL_MS): RepairDrafts {
  const drafts = new Map<string, RepairDraft>();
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
    set(lineUserId, liftId, now) {
      // 順便清掉過期的草稿，避免一直累積
      for (const [id, d] of drafts) if (d.expiresAt.getTime() <= now.getTime()) drafts.delete(id);
      drafts.set(lineUserId, { liftId, expiresAt: new Date(now.getTime() + ttlMs) });
    },
    delete(lineUserId) {
      drafts.delete(lineUserId);
    },
  };
}
