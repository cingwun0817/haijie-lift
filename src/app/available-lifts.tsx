"use client";

import { CarOutlined, EnvironmentOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Empty, Flex, Tag, Typography } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { formatShortRangeLabel } from "@/lib/taipei-time";
import type { UserAvailableLift, UserHeldReservation, UserPlatformView, UserSite } from "@/platform/user-view";
import { dayCount } from "@/reservation/reservation-days";
import { liftLabel, type DateRange } from "@/reservation/types";
import { reserveOtherEnd } from "./admin/reservations/reservation-rows";
import { isUserDateDisabled } from "./available-lifts-input";
import styles from "./available-lifts.module.css";
import { DateRangePicker } from "./date-pickers";
import { ReservePanel, type ReserveTarget } from "./reserve-panel";

/** 提醒最多列出幾筆已經有的預約 */
const HELD_MAX = 5;

const toDate = (d: Dayjs) => d.format("YYYY-MM-DD");

/** 改變網址上的日期和廠區；值是 null 時從網址拿掉 */
function useFilterNavigation() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const go = (values: Partial<Record<"start" | "end" | "site", string | null>>) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(values)) {
      if (value === null) params.delete(key);
      else params.set(key, value);
    }
    const query = params.toString();
    startTransition(() => router.push(query ? `${pathname}?${query}` : pathname, { scroll: false }));
  };
  return { go, pending };
}

/** 頁面重新回到前景（例如從 LINE 聊天室切回來）時重新讀取，避免看到已經被預約的車 */
function useRefreshOnReturn() {
  const router = useRouter();
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    // 按「上一頁」回來時，瀏覽器可能直接還原整個頁面
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) router.refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [router]);
}

function DatesField({
  range: { from, to },
  startWindow,
  disabled,
  onChange,
}: {
  range: DateRange;
  startWindow: DateRange;
  disabled: boolean;
  onChange: (range: DateRange) => void;
}) {
  // 選到一半時這裡會重新 render；value 換成新的陣列，選擇器就會把剛選的開始日還原，所以日期沒變時要用同一個陣列
  const value = useMemo<[Dayjs, Dayjs]>(() => [dayjs(from), dayjs(to)], [from, to]);
  const [picking, setPicking] = useState<"start" | "end">("start");
  // 選擇器目前的開始日；還沒動過時是 null。取消選擇時選擇器會用 onCalendarChange 還原，不用自己清
  const [pickedStart, setPickedStart] = useState<string | null>(null);
  return (
    <div>
      <DateRangePicker
        aria-label="開始日和結束日"
        format="YYYY/MM/DD dd"
        allowClear={false}
        // 點了不跳出手機鍵盤，直接用日曆選
        inputReadOnly
        className={styles.dates}
        value={value}
        disabled={disabled}
        onFocus={(_, info) => setPicking(info.range ?? "start")}
        onCalendarChange={(dates) => setPickedStart(dates?.[0] ? toDate(dates[0]) : null)}
        // 選擇器送出時也用這個函式驗整段，另一端怎麼決定見 reserveOtherEnd；月份、年份面板不限制
        disabledDate={(current, info) => {
          if (info.type !== "date") return false;
          const other = reserveOtherEnd({ from: info.from ? toDate(info.from) : null, picking, pickedStart, formStart: from });
          return isUserDateDisabled(toDate(current), other, startWindow);
        }}
        onChange={(dates) => {
          if (dates?.[0] && dates[1]) onChange({ from: toDate(dates[0]), to: toDate(dates[1]) });
        }}
      />
      <Typography.Text type="secondary" style={{ display: "block", marginTop: 6 }}>
        共 {dayCount({ from, to })} 天
      </Typography.Text>
    </div>
  );
}

function SiteButtons({ sites, disabled, onPick }: { sites: UserSite[]; disabled: boolean; onPick: (site: UserSite) => void }) {
  return (
    <div className={styles.siteList}>
      {sites.map((s) => (
        <Button key={s.id} className={styles.siteButton} disabled={disabled} onClick={() => onPick(s)}>
          <span className={styles.siteName}>{s.name}</span>
          <span className={styles.siteCount} style={{ color: s.available > 0 ? "#15803d" : "#64748b" }}>
            {s.available > 0 ? `${s.available} 台可預約` : "已無空車"}
          </span>
        </Button>
      ))}
    </div>
  );
}

function HeldReminder({ held, today }: { held: UserHeldReservation[]; today: string }) {
  const listed = held
    .slice(0, HELD_MAX)
    .map((h) => `${formatShortRangeLabel(h.range, today)}已經預約了 ${liftLabel(h.siteName, h.code)}`)
    .join("、");
  return <Alert type="info" showIcon title={`提醒：你在 ${listed}${held.length > HELD_MAX ? `，等 ${held.length} 筆預約` : ""}。`} />;
}

/** 可以預約的車都有車號；型別上可能沒有，這時產生不出預約文字，不顯示按鈕 */
function LiftReserveButton({
  lift,
  disabled,
  onReserve,
}: {
  lift: UserAvailableLift;
  disabled: boolean;
  onReserve: (lift: UserAvailableLift, code: string) => void;
}) {
  const { code } = lift;
  if (code === null) return null;
  return (
    <Button
      type="primary"
      className={styles.reserveButton}
      disabled={disabled}
      aria-label={`預約 ${code}`}
      onClick={() => onReserve(lift, code)}
    >
      預約
    </Button>
  );
}

/** 選好廠區後的車：沒有空車時改列其他有空車的廠區 */
function LiftList({
  view,
  site,
  disabled,
  onPick,
  onReserve,
}: {
  view: UserPlatformView;
  site: UserSite;
  disabled: boolean;
  onPick: (site: UserSite) => void;
  onReserve: (lift: UserAvailableLift, code: string) => void;
}) {
  if (view.lifts.length === 0) {
    const others = view.sites.filter((s) => s.available > 0);
    return (
      <Flex vertical gap={12}>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`這段日期${site.name}沒有可預約的自走車`} style={{ margin: "4px 0" }} />
        <Typography.Text type="secondary">
          {others.length > 0 ? "其他廠區還有空車：" : "其他廠區也沒有空車，請換一段日期。"}
        </Typography.Text>
        <SiteButtons sites={others} disabled={disabled} onPick={onPick} />
      </Flex>
    );
  }
  return (
    <Flex vertical gap={8}>
      {view.lifts.map((l) => (
        <div key={l.liftId} className={styles.lift}>
          <div className={styles.liftInfo}>
            <Flex align="center" gap={8} wrap>
              <span className={styles.code}>{l.code}</span>
              {l.reported && <Tag color="gold">已有人報修</Tag>}
            </Flex>
            <Typography.Text type="secondary">{l.name}</Typography.Text>
          </div>
          <LiftReserveButton lift={l} disabled={disabled} onReserve={onReserve} />
        </div>
      ))}
    </Flex>
  );
}

/** 可預約的自走車：選一段日期 → 選廠區 → 只列這個廠區整段都可以預約的車（docs/spec.md 5.1） */
export function AvailableLifts({ view, accountId }: { view: UserPlatformView; accountId: string | null }) {
  const { go, pending } = useFilterNavigation();
  // 按了「更換」，正在重新選廠區
  const [changing, setChanging] = useState(false);
  useRefreshOnReturn();

  const pick = (site: UserSite) => {
    // 記不住也不影響這次的選擇
    void fetch(`/api/remember-site?site=${site.id}`, { method: "POST", keepalive: true }).catch(() => {});
    setChanging(false);
    go({ site: String(site.id) });
  };
  const changeDates = ({ from, to }: DateRange) => {
    const isToday = from === view.today && to === view.today;
    go({ start: isToday ? null : from, end: isToday ? null : to });
  };
  const site = changing ? null : view.site;

  const [target, setTarget] = useState<(ReserveTarget & { liftId: number }) | null>(null);
  const [confirming, setConfirming] = useState(false);
  // 重新讀取後這台車已經不能預約（例如剛在 LINE 完成預約），收起確認面板
  if (confirming && !view.lifts.some((l) => l.liftId === target?.liftId)) setConfirming(false);

  return (
    <Card
      variant="borderless"
      title={
        <Flex align="center" gap={8}>
          <CarOutlined style={{ color: "#16a34a" }} />
          <span>可預約的自走車</span>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        {/* 換廠區、換日期還沒完成時停用：網址還是舊的，這時再改會蓋掉剛選的 */}
        <DatesField range={view.range} startWindow={view.startWindow} disabled={pending} onChange={changeDates} />
        <div style={{ opacity: pending ? 0.5 : 1, transition: "opacity .15s" }}>
          {view.sites.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="沒有自走車" />
          ) : site ? (
            <Flex vertical gap={12}>
              <Flex align="center" justify="space-between" gap={12}>
                <Typography.Text className={styles.siteName}>
                  <EnvironmentOutlined style={{ color: "#94a3b8", marginInlineEnd: 6 }} />
                  <strong>{site.name}</strong>
                  {` · ${site.total} 台中有 ${site.available} 台可預約`}
                </Typography.Text>
                <Button className={styles.change} disabled={pending} onClick={() => setChanging(true)}>
                  更換
                </Button>
              </Flex>
              {view.held.length > 0 && <HeldReminder held={view.held} today={view.today} />}
              <LiftList
                view={view}
                site={site}
                disabled={pending}
                onPick={pick}
                onReserve={(lift, code) => {
                  setTarget({ liftId: lift.liftId, siteName: site.name, code });
                  setConfirming(true);
                }}
              />
            </Flex>
          ) : (
            <Flex vertical gap={8}>
              <Typography.Text strong>選擇廠區</Typography.Text>
              <SiteButtons sites={view.sites} disabled={pending} onPick={pick} />
              {view.sites.every((s) => s.available === 0) && (
                <Typography.Text type="secondary">這段日期所有廠區都沒有空車，請換一段日期。</Typography.Text>
              )}
            </Flex>
          )}
        </div>
      </Flex>
      <ReservePanel
        lift={target}
        open={confirming}
        range={view.range}
        today={view.today}
        accountId={accountId}
        onClose={() => setConfirming(false)}
      />
    </Card>
  );
}
