"use client";

import { CheckCircleOutlined, LogoutOutlined, ThunderboltOutlined, UnorderedListOutlined } from "@ant-design/icons";
import { Button, Card, Empty, Flex, Tag, Typography } from "antd";
import { useTransition, type ReactNode } from "react";
import { formatDateLabel, formatMonthLabel, formatShortRangeLabel, formatTaipeiDateTime } from "@/lib/taipei-time";
import type { UserPlatformView } from "@/platform/user-view";
import { liftSerialLabel } from "@/reservation/types";
import { AvailableLifts } from "./available-lifts";
import { BrandMark } from "./brand-mark";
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

function MyReservations({ view }: { view: UserPlatformView }) {
  // 台灣時間的今天，由伺服器算好
  const today = view.today;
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
                {liftSerialLabel(r.siteName, r.serialNumber)}（{r.name}）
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
                {liftSerialLabel(v.siteName, v.serialNumber)} · 回報時間 {formatTaipeiDateTime(v.reportedAt)}
              </Typography.Text>
            </Row>
          ))}
        </div>
      )}
    </Card>
  );
}

/**
 * 角色為使用者的人登入平台後看到的唯讀頁面：我的預約（今天以後）、本月未充電違規和可預約的自走車。
 * 預約、取消、報修都在 LINE 聊天室進行；「預約」按鈕只是把內容帶進聊天室。
 */
export function UserHome({
  name,
  roleLabel,
  view,
  accountId,
}: {
  name: string;
  roleLabel: string;
  view: UserPlatformView;
  /** 官方帳號 ID（@ 開頭），開啟聊天室用；設定取不出來時是 null */
  accountId: string | null;
}) {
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
          這裡可以找空車，按「預約」後到 LINE 完成。取消和報修請在 LINE 官方帳號的聊天室裡，點下方的選單操作。
        </Typography.Paragraph>
        <MyReservations view={view} />
        <MyUncharged view={view} />
        <AvailableLifts view={view} accountId={accountId} />
      </Flex>
      <SiteFooter />
    </Flex>
  );
}
