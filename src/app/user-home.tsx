"use client";

import { LogoutOutlined } from "@ant-design/icons";
import { Button, Card, Flex, Typography } from "antd";
import { useTransition } from "react";
import { BrandMark } from "./brand-mark";
import { logoutAction } from "./session-actions";
import { SiteFooter } from "./site-footer";

/** 角色為使用者的人登入平台後看到的首頁。預約、取消、報修都在 LINE 聊天室進行。 */
export function UserHome({ name, roleLabel }: { name: string; roleLabel: string }) {
  const [loggingOut, startLogout] = useTransition();
  return (
    <Flex vertical align="center" justify="center" gap={24} style={{ minHeight: "100vh", padding: 16, background: "#f5f7fb" }}>
      <Card variant="borderless" style={{ width: 440, maxWidth: "100%", borderRadius: 16 }} styles={{ body: { padding: 32 } }}>
        <Flex vertical align="center" gap={16} style={{ textAlign: "center" }}>
          <BrandMark size={44} />
          <div>
            <Typography.Title level={4} style={{ margin: 0 }}>
              {name}，你好
            </Typography.Title>
            <Typography.Text type="secondary">{roleLabel}</Typography.Text>
          </div>
          <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
            預約、查看和取消預約都在 LINE 官方帳號的聊天室裡進行，請點聊天室下方的選單。
          </Typography.Paragraph>
          <Button icon={<LogoutOutlined />} loading={loggingOut} onClick={() => startLogout(() => logoutAction())}>
            登出
          </Button>
        </Flex>
      </Card>
      <SiteFooter />
    </Flex>
  );
}
