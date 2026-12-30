// 使用者的唯讀平台（docs/spec.md 5.1）：可預約的自走車、我的預約（今天以後）與自己本月的未充電違規、本月和上個月的罰款收訖狀態。
// 只把畫面需要的欄位帶出來：不能預約的車只算進廠區的台數，不含別人的名字、電話、工種和預約備註，不含報修內容、操作紀錄或過去的預約。

import { previousMonth, taipeiDate, taipeiMonth } from "@/lib/taipei-time";
import type { Viewer } from "@/auth/platform";
import { can } from "@/reservation/permissions";
import { overlapOf } from "@/reservation/reservation-days";
import { checkUserReservableRange, userStartWindow, type ReservationRules } from "@/reservation/rules";
import type { DateRange, Site } from "@/reservation/types";

/** 整段日期都可以預約的一台自走車 */
export type UserAvailableLift = {
  liftId: number;
  /** 車子現在的出廠序號；畫面以它稱呼車子 */
  serialNumber: string;
  name: string;
  /** 有待處理的報修（只有標示，看不到報修內容）；仍然可以預約 */
  reported: boolean;
};

/** 可以選的廠區。total 是所有未除役的車（包含維修中、進場檢查中），available 是整段日期都可以預約的車 */
export type UserSite = { id: number; name: string; total: number; available: number };

/** 自己在選的日期裡已經有的預約；range 只算落在選的日期裡的日子；serialNumber 是車子現在的出廠序號，siteName 是預約當時的廠區 */
export type UserHeldReservation = { range: DateRange; serialNumber: string; siteName: string };

/** 我的預約的一筆 */
export type UserReservation = {
  id: number;
  /** 有效的第一天和最後一天（只有一天時相同）：提早結束、管理者取消開頭或結尾幾天之後，只列出還有效的日子 */
  date: string;
  endDate: string;
  /** 有效的天數 */
  activeDays: number;
  /** 車子現在的出廠序號（不用預約記下的） */
  serialNumber: string;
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

/** 本月未充電違規的一筆：使用日、回報當時的廠區、車子現在的出廠序號、回報時間 */
export type UserUnchargedViolation = { id: number; usageDate: string; siteName: string; serialNumber: string; reportedAt: Date };

export type UserPlatformView = {
  /** 台灣時間的今天 */
  today: string;
  /** 可以選的開始日：今天到 30 天後，和聊天室相同 */
  startWindow: DateRange;
  /** 目前選的日期（含頭尾） */
  range: DateRange;
  /** 有未除役自走車的廠區，依名稱排序 */
  sites: UserSite[];
  /** 目前選的廠區；null 是還沒選 */
  site: UserSite | null;
  /** 選的廠區裡整段日期都可以預約的車，依出廠序號自然排序；還沒選廠區時是空的 */
  lifts: UserAvailableLift[];
  held: UserHeldReservation[];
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
 * 要看哪一段日期：和聊天室能預約的範圍相同；只有開始日時看那一天。
 * 沒有指定、格式不對、過去的日期或超過範圍時，一律看今天一天。使用者在平台上看不到過去的紀錄。
 */
export function userViewRange(start: string | undefined, end: string | undefined, now: Date): DateRange {
  const range = { from: start ?? "", to: end ?? start ?? "" };
  if (checkUserReservableRange(now, range) === null) return range;
  const today = taipeiDate(now);
  return { from: today, to: today };
}

/** 每個有未除役自走車、使用中的廠區和台數；依車況的順序（廠區名稱） */
function countBySite(lifts: { site: Site }[], available: { site: Site }[]): UserSite[] {
  const sites = new Map<number, UserSite>();
  for (const { site } of lifts) {
    if (site.status !== "active") continue;
    const counted = sites.get(site.id) ?? { id: site.id, name: site.name, total: 0, available: 0 };
    counted.total += 1;
    sites.set(site.id, counted);
  }
  for (const { site } of available) {
    const counted = sites.get(site.id);
    if (counted) counted.available += 1;
  }
  return [...sites.values()];
}

/**
 * 讀出使用者唯讀平台要顯示的資料；沒有平台權限時丟出錯誤（呼叫端應先用 requireViewer 檢查）。
 * rememberedSite 是這台裝置上次選的廠區，沒有指定 site 時才用；不認得或已停用的廠區當作還沒選。
 */
export async function loadUserPlatform(
  rules: ReservationRules,
  viewer: Pick<Viewer, "operator">,
  input: { start?: string; end?: string; site?: string; rememberedSite?: string },
  now: Date,
): Promise<UserPlatformView> {
  if (!can(viewer.operator, "platform.view")) throw new Error("沒有平台權限");
  const range = userViewRange(input.start, input.end, now);
  const userId = viewer.operator.userId;
  const month = taipeiMonth(now);
  const previous = previousMonth(month);
  // 系統管理員不是使用者，沒有自己的違規，也沒有收訖標記
  const unchargedIn = (m: string) =>
    userId === null ? Promise.resolve({ month: m, count: 0, violations: [], fineReceived: false }) : rules.queries.userUnchargedMonth(userId, m);
  const [days, available, reservations, uncharged, lastUncharged] = await Promise.all([
    // 和聊天室選車相同的查詢：每台未除役的車，和整段都可以預約的車
    rules.queries.dayStatus(range.from),
    rules.queries.availableLiftsForRange(range),
    // 系統管理員不是使用者，沒有自己的預約
    userId === null ? Promise.resolve([]) : rules.queries.myReservations(userId, now),
    unchargedIn(month),
    unchargedIn(previous),
  ]);
  const sites = countBySite(days, available);
  const siteId = input.site ?? input.rememberedSite;
  const site = sites.find((s) => String(s.id) === siteId) ?? null;
  return {
    today: taipeiDate(now),
    startWindow: userStartWindow(now),
    range,
    sites,
    site,
    lifts: available
      .filter((a) => a.site.id === site?.id)
      .map(({ lift, openRepairs }) => ({ liftId: lift.id, serialNumber: lift.serialNumber, name: lift.name, reported: openRepairs > 0 })),
    held: reservations.flatMap(({ reservation, lift, site: at }) => {
      const overlap = reservation.activeRange && overlapOf(reservation.activeRange, range);
      return overlap ? [{ range: overlap, serialNumber: lift.serialNumber, siteName: at.name }] : [];
    }),
    mine: reservations.map(({ reservation, lift, site: at, cancellable, endableEarly }) => ({
      id: reservation.id,
      // 我的預約只列出還有有效日子的預約
      date: reservation.activeRange?.from ?? reservation.startDate,
      endDate: reservation.activeRange?.to ?? reservation.endDate,
      activeDays: reservation.activeDays,
      serialNumber: lift.serialNumber,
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
        serialNumber: v.serialNumber,
        reportedAt: v.reportedAt,
      })),
      fineReceived: uncharged.fineReceived,
      lastMonth: { month: previous, fineReceived: lastUncharged.fineReceived },
    },
  };
}
