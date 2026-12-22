// 使用者的唯讀平台（docs/spec.md 5.1）：某天車況、我的預約（今天以後）與自己本月的未充電違規、本月和上個月的罰款收訖狀態。
// 只把畫面需要的欄位帶出來：不含預約人的電話、工種、別人預約的備註，不含報修內容、操作紀錄或過去的預約。

import { isDateString, previousMonth, taipeiDate, taipeiMonth } from "@/lib/taipei-time";
import type { Viewer } from "@/auth/platform";
import { can } from "@/reservation/permissions";
import { reservationWindow, type ReservationRules } from "@/reservation/rules";
import type { DateRange, LiftDayState } from "@/reservation/types";

/** 某天車況的一台自走車 */
export type UserLiftDay = {
  liftId: number;
  /** 車號；進場檢查中（還沒有車號）時是 null */
  code: string | null;
  name: string;
  siteName: string;
  state: LiftDayState;
  /** 已被預約時，預約人的名字（和聊天室車況卡片上的「已被 ○○ 預約」相同）；只有名字 */
  holderName: string | null;
  /** 這台車是不是自己預約的 */
  mine: boolean;
  /** 有待處理的報修（只有標示，看不到報修內容） */
  reported: boolean;
};

/** 我的預約的一筆 */
export type UserReservation = {
  id: number;
  /** 有效的第一天和最後一天（只有一天時相同）：提早結束、管理者取消開頭或結尾幾天之後，只列出還有效的日子 */
  date: string;
  endDate: string;
  /** 有效的天數 */
  activeDays: number;
  /** 預約記下的車號 */
  code: string;
  name: string;
  /** 預約當時的廠區 */
  siteName: string;
  /** 預約的備註；沒有時是空字串 */
  note: string;
  /** 還能不能在聊天室裡自己取消 */
  cancellable: boolean;
  /** 能不能在聊天室裡提早結束（已經開始、今天不是最後一天） */
  endableEarly: boolean;
};

/** 本月未充電違規的一筆：使用日、回報當時的廠區和車號、回報時間 */
export type UserUnchargedViolation = { id: number; usageDate: string; siteName: string; liftCode: string; reportedAt: Date };

export type UserPlatformView = {
  /** 可以查看的日期範圍：今天到 14 天後，和聊天室能預約的範圍相同 */
  window: DateRange;
  date: string;
  /** 目前選的廠區；null 是全部 */
  siteId: number | null;
  /** 篩選用的廠區：只列出使用中的廠區 */
  sites: { id: number; name: string }[];
  days: UserLiftDay[];
  mine: UserReservation[];
  /** 自己本月（台灣時間的自然月，依使用日）未撤銷的未充電違規和次數，以及本月是否已標記罰款收訖；看不到別人的。
   * lastMonth 是上個月有沒有有效的罰款收訖標記，不帶上個月的違規明細和次數 */
  uncharged: {
    month: string;
    count: number;
    violations: UserUnchargedViolation[];
    fineReceived: boolean;
    lastMonth: { month: string; fineReceived: boolean };
  };
};

/**
 * 要看哪一天：只能看今天到 14 天後；沒有指定、格式不對、過去的日期或超過範圍時，一律看今天。
 * 使用者在平台上看不到過去的紀錄。
 */
export function userViewDate(raw: string | undefined, now: Date): string {
  const range = reservationWindow(now);
  if (raw && isDateString(raw) && raw >= range.from && raw <= range.to) return raw;
  return taipeiDate(now);
}

/** 讀出使用者唯讀平台要顯示的資料；沒有平台權限時丟出錯誤（呼叫端應先用 requireViewer 檢查） */
export async function loadUserPlatform(
  rules: ReservationRules,
  viewer: Pick<Viewer, "operator">,
  input: { date?: string; site?: string },
  now: Date,
): Promise<UserPlatformView> {
  if (!can(viewer.operator, "platform.view")) throw new Error("沒有平台權限");
  const date = userViewDate(input.date, now);
  const sites = (await rules.queries.listSites()).filter((s) => s.status === "active");
  // 不認得的廠區一律當作「全部」
  const site = sites.find((s) => String(s.id) === input.site) ?? null;
  const userId = viewer.operator.userId;
  const month = taipeiMonth(now);
  const previous = previousMonth(month);
  // 系統管理員不是使用者，沒有自己的違規，也沒有收訖標記
  const unchargedIn = (m: string) =>
    userId === null ? Promise.resolve({ month: m, count: 0, violations: [], fineReceived: false }) : rules.queries.userUnchargedMonth(userId, m);
  const [days, reservations, openRepairs, uncharged, lastUncharged] = await Promise.all([
    rules.queries.dayStatus(date, { siteId: site?.id }),
    // 系統管理員不是使用者，沒有自己的預約
    userId === null ? Promise.resolve([]) : rules.queries.myReservations(userId, now),
    rules.queries.openRepairCounts(),
    unchargedIn(month),
    unchargedIn(previous),
  ]);
  return {
    window: reservationWindow(now),
    date,
    siteId: site?.id ?? null,
    sites: sites.map((s) => ({ id: s.id, name: s.name })),
    days: days.map((d) => ({
      liftId: d.lift.id,
      code: d.lift.code,
      name: d.lift.name,
      siteName: d.site.name,
      state: d.state,
      holderName: d.reservation?.userName ?? null,
      mine: userId !== null && d.reservation?.userId === userId,
      reported: (openRepairs[d.lift.id] ?? 0) > 0,
    })),
    mine: reservations.map(({ reservation, lift, site: at, cancellable, endableEarly }) => ({
      id: reservation.id,
      // 我的預約只列出還有有效日子的預約
      date: reservation.activeRange?.from ?? reservation.startDate,
      endDate: reservation.activeRange?.to ?? reservation.endDate,
      activeDays: reservation.activeDays,
      code: reservation.liftCode,
      name: lift.name,
      siteName: at.name,
      note: reservation.note,
      cancellable,
      endableEarly,
    })),
    uncharged: {
      month,
      count: uncharged.count,
      violations: uncharged.violations.map((v) => ({
        id: v.id,
        usageDate: v.usageDate,
        siteName: v.siteName,
        liftCode: v.liftCode,
        reportedAt: v.reportedAt,
      })),
      fineReceived: uncharged.fineReceived,
      lastMonth: { month: previous, fineReceived: lastUncharged.fineReceived },
    },
  };
}
