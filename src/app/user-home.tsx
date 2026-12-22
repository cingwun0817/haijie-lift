"use client";

import { CalendarOutlined, CheckCircleOutlined, EnvironmentOutlined, LogoutOutlined, ThunderboltOutlined, ToolOutlined, UnorderedListOutlined } from "@ant-design/icons";
import { Button, Card, Empty, Flex, Select, Tag, Typography } from "antd";
import dayjs from "dayjs";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition, type ReactNode } from "react";
import { formatDateLabel, formatMonthLabel, formatShortRangeLabel, formatTaipeiDateTime } from "@/lib/taipei-time";
import type { UserLiftDay, UserPlatformView } from "@/platform/user-view";
import { LIFT_PENDING_CHECK_LABEL, liftLabel } from "@/reservation/types";
import { BrandMark } from "./brand-mark";
import { SingleDatePicker } from "./date-pickers";
import { logoutAction } from "./session-actions";
import { SiteFooter } from "./site-footer";

/** 清單的一列：左邊是內容，右邊是標籤；列與列之間有分隔線 */
function Row({ children, extra, first }: { children: ReactNode; extra?: ReactNode; first: boolean }) {
  return (
    <Flex align="center" justify="space-between" gap={12} style={{ padding: "10px 0", borderTop: first ? "none" : "1px solid #f0f0f0" }}>
      <Flex vertical style={{ minWidth: 0 }}>
        {children}
      </Flex>
      {extra}
    </Flex>
  );
}

/** 改變網址上的篩選條件（日期、廠區）；值是 null 時從網址拿掉 */
function useFilterNavigation() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const go = (key: "date" | "site", value: string | null) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value === null) params.delete(key);
    else params.set(key, value);
    const query = params.toString();
    startTransition(() => router.push(query ? `${pathname}?${query}` : pathname, { scroll: false }));
  };
  return { go, pending };
}

function StateTag({ day }: { day: UserLiftDay }) {
  // 進場檢查中（還沒有車號）的車不能被預約
  if (day.state === "pending_check") {
    return (
      <Tag variant="filled" style={{ marginInlineEnd: 0 }}>
        {LIFT_PENDING_CHECK_LABEL}
      </Tag>
    );
  }
  if (day.state === "maintenance") {
    return (
      <Tag icon={<ToolOutlined />} color="orange" variant="filled" style={{ marginInlineEnd: 0 }}>
        維修中
      </Tag>
    );
  }
  if (day.state === "reserved") {
    return (
      <Tag color={day.mine ? "green" : "blue"} variant="filled" style={{ marginInlineEnd: 0 }}>
        {day.mine ? "你的預約" : `已被 ${day.holderName ?? ""} 預約`}
      </Tag>
    );
  }
  return (
    <Tag color="green" variant="outlined" style={{ marginInlineEnd: 0 }}>
      可預約
    </Tag>
  );
}

function DayStatus({ view }: { view: UserPlatformView }) {
  const { go, pending } = useFilterNavigation();
  const today = view.window.from;
  return (
    <Card
      variant="borderless"
      title={
        <Flex align="center" gap={8}>
          <CalendarOutlined style={{ color: "#2563eb" }} />
          <span>車況</span>
        </Flex>
      }
    >
      <Flex vertical gap={14}>
        <Flex align="center" gap={8} wrap>
          <SingleDatePicker
            aria-label="選擇日期"
            allowClear={false}
            value={dayjs(view.date)}
            format="YYYY/MM/DD dd"
            // 只能看今天到 14 天後，看不到過去
            disabledDate={(d) => {
              const s = d.format("YYYY-MM-DD");
              return s < view.window.from || s > view.window.to;
            }}
            onChange={(d) => d && go("date", d.format("YYYY-MM-DD") === today ? null : d.format("YYYY-MM-DD"))}
            style={{ width: 160 }}
          />
          <Select<number | "all">
            aria-label="選擇廠區"
            value={view.siteId ?? "all"}
            onChange={(v) => go("site", v === "all" ? null : String(v))}
            loading={pending}
            prefix={<EnvironmentOutlined style={{ color: "#94a3b8" }} />}
            options={[{ value: "all", label: "全部廠區" }, ...view.sites.map((s) => ({ value: s.id, label: s.name }))]}
            style={{ width: 180 }}
          />
          <Typography.Text type="secondary">{view.date === today ? "今天" : formatDateLabel(view.date)}</Typography.Text>
        </Flex>
        <div style={{ opacity: pending ? 0.5 : 1, transition: "opacity .15s" }}>
          {view.days.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="沒有自走車" />
          ) : (
            <div>
              {view.days.map((day, i) => (
                <Row key={day.liftId} first={i === 0} extra={<StateTag day={day} />}>
                  <Typography.Text strong>{liftLabel(day.siteName, day.code)}</Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {day.name}
                    {day.reported && " · 已有人報修"}
                  </Typography.Text>
                </Row>
              ))}
            </div>
          )}
        </div>
      </Flex>
    </Card>
  );
}

function MyReservations({ view }: { view: UserPlatformView }) {
  // 台灣時間的今天，由伺服器算好
  const today = view.window.from;
  return (
    <Card
      variant="borderless"
      title={
        <Flex align="center" gap={8}>
          <UnorderedListOutlined style={{ color: "#16a34a" }} />
          <span>我的預約</span>
        </Flex>
      }
    >
      {view.mine.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="今天以後沒有預約" />
      ) : (
        <div>
          {view.mine.map((r, i) => (
            <Row
              key={r.id}
              first={i === 0}
              extra={
                r.cancellable ? null : (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {r.endableEarly ? "可在聊天室提早結束" : "已過取消期限"}
                  </Typography.Text>
                )
              }
            >
              <Typography.Text strong>
                {formatShortRangeLabel({ from: r.date, to: r.endDate }, today)}
                <Typography.Text type="secondary" style={{ marginLeft: 8, fontSize: 12, fontWeight: 400 }}>
                  共 {r.activeDays} 天
                </Typography.Text>
              </Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {liftLabel(r.siteName, r.code)}（{r.name}）
              </Typography.Text>
              {r.note && (
                <Typography.Text style={{ fontSize: 12, overflowWrap: "anywhere" }}>備註：{r.note}</Typography.Text>
              )}
            </Row>
          ))}
        </div>
      )}
    </Card>
  );
}

/** 自己本月的未充電違規（依使用日）和次數；本月和上個月有標記罰款收訖的各顯示一行，本月在上。沒有違規時顯示本月沒有違規 */
function MyUncharged({ view }: { view: UserPlatformView }) {
  const { month, count, violations, fineReceived, lastMonth } = view.uncharged;
  const receivedMonths = [{ month, fineReceived }, lastMonth].filter((f) => f.fineReceived).map((f) => f.month);
  return (
    <Card
      variant="borderless"
      title={
        <Flex align="center" gap={8}>
          <ThunderboltOutlined style={{ color: "#ea580c" }} />
          <span>本月未充電違規</span>
        </Flex>
      }
      extra={
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {formatMonthLabel(month)}共 {count} 次
        </Typography.Text>
      }
    >
      {receivedMonths.map((received) => (
        <Flex key={received} align="center" gap={8} style={{ marginBottom: 12 }}>
          <Tag color="green" variant="filled" icon={<CheckCircleOutlined />}>
            罰款已收訖
          </Tag>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {`${formatMonthLabel(received)}的未充電罰款已收訖`}
          </Typography.Text>
        </Flex>
      ))}
      {violations.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="本月沒有未充電違規" />
      ) : (
        <div>
          {violations.map((v, i) => (
            <Row key={v.id} first={i === 0}>
              <Typography.Text strong>使用日 {formatDateLabel(v.usageDate)}</Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {liftLabel(v.siteName, v.liftCode)} · 回報時間 {formatTaipeiDateTime(v.reportedAt)}
              </Typography.Text>
            </Row>
          ))}
        </div>
      )}
    </Card>
  );
}

/**
 * 角色為使用者的人登入平台後看到的唯讀頁面：我的預約（今天以後）、本月未充電違規和某天車況。
 * 預約、取消、報修都在 LINE 聊天室進行。
 */
export function UserHome({ name, roleLabel, view }: { name: string; roleLabel: string; view: UserPlatformView }) {
  const [loggingOut, startLogout] = useTransition();
  return (
    <Flex vertical align="center" gap={16} style={{ minHeight: "100vh", padding: 16, background: "#f5f7fb" }}>
      <Flex vertical gap={16} style={{ width: 640, maxWidth: "100%" }}>
        <Flex align="center" justify="space-between" gap={12}>
          <Flex align="center" gap={12}>
            <BrandMark size={36} />
            <div>
              <Typography.Title level={5} style={{ margin: 0 }}>
                {name}，你好
              </Typography.Title>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {roleLabel}
              </Typography.Text>
            </div>
          </Flex>
          <Button icon={<LogoutOutlined />} loading={loggingOut} onClick={() => startLogout(() => logoutAction())}>
            登出
          </Button>
        </Flex>
        <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
          這裡只能查看。預約、取消和報修請在 LINE 官方帳號的聊天室裡，點下方的選單操作。
        </Typography.Paragraph>
        <MyReservations view={view} />
        <MyUncharged view={view} />
        <DayStatus view={view} />
      </Flex>
      <SiteFooter />
    </Flex>
  );
}
