"use client";

import { ClockCircleOutlined, MessageOutlined, StopOutlined, UserAddOutlined } from "@ant-design/icons";
import { Button, Card, Flex, Result, Typography } from "antd";
import Link from "next/link";
import type { BlockedReason } from "@/auth/platform";
import { SiteFooter } from "../../../site-footer";

const CONTENT: Record<BlockedReason, { icon: React.ReactNode; title: string; description: string }> = {
  not_joined: {
    icon: <UserAddOutlined style={{ color: "#2563eb" }} />,
    title: "你還沒有加入官方帳號",
    description: "請先用 LINE 加入官方帳號好友，依指示留下名字等資料，等管理者啟用後就能登入平台。",
  },
  pending: {
    icon: <ClockCircleOutlined style={{ color: "#f59e0b" }} />,
    title: "帳號等待啟用中",
    description: "你已經加入官方帳號，管理者啟用後會在 LINE 通知你，之後就能登入平台。",
  },
  disabled: {
    icon: <StopOutlined style={{ color: "#94a3b8" }} />,
    title: "帳號已停用",
    description: "你的帳號目前不能使用平台。如有需要，請聯絡管理者。",
  },
};

export function StatusCard({
  reason,
  addFriendUrl,
  devMode,
}: {
  reason: BlockedReason;
  /** 官方帳號的加好友連結（LINE_ADD_FRIEND_URL）；沒有設定時不顯示按鈕 */
  addFriendUrl: string | null;
  devMode: boolean;
}) {
  const content = CONTENT[reason];
  const extra: React.ReactNode[] = [];
  if (reason === "not_joined" && addFriendUrl) {
    extra.push(
      <Button key="add" type="primary" icon={<UserAddOutlined />} href={addFriendUrl} target="_blank" rel="noreferrer">
        加入官方帳號好友
      </Button>,
    );
  }
  if (reason === "not_joined" && devMode) {
    extra.push(
      <Link key="sim" href="/dev/line">
        <Button icon={<MessageOutlined />}>到 LINE 模擬器加好友（開發模式）</Button>
      </Link>,
    );
  }
  extra.push(
    <Link key="back" href="/login">
      <Button>回登入頁</Button>
    </Link>,
  );

  return (
    <Flex vertical align="center" justify="center" gap={24} style={{ minHeight: "100vh", padding: 16, background: "#f5f7fb" }}>
      <Card variant="borderless" style={{ width: 480, maxWidth: "100%", borderRadius: 16 }}>
        <Result
          icon={content.icon}
          title={content.title}
          subTitle={content.description}
          extra={<Flex vertical gap={8} align="center">{extra}</Flex>}
        />
        {reason === "not_joined" && !addFriendUrl && (
          <Typography.Paragraph type="secondary" style={{ textAlign: "center", fontSize: 12, marginBottom: 0 }}>
            加好友連結尚未設定（LINE_ADD_FRIEND_URL），請向管理者索取官方帳號的 QR code。
          </Typography.Paragraph>
        )}
      </Card>
      <SiteFooter />
    </Flex>
  );
}
