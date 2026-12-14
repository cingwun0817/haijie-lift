"use client";

import { ExperimentOutlined, LoginOutlined, UserAddOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Empty, Flex, Space, Tag, Typography } from "antd";
import Link from "next/link";
import { useState, useTransition } from "react";
import type { Role, UserStatus } from "@/reservation/types";
import { SiteFooter } from "../../site-footer";
import { USER_ROLE, USER_STATUS } from "../../user-status";
import { devLineLoginAction } from "./actions";

type DevUser = { lineUserId: string; name: string; status: UserStatus; role: Role };

/** 開發模式：選一位使用者，模擬他用 LINE 登入平台 */
export function DevLogin({ users }: { users: DevUser[] }) {
  const [pending, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);

  const loginAs = (lineUserId: string) => {
    setBusyId(lineUserId);
    startTransition(() => devLineLoginAction(lineUserId));
  };

  return (
    <Flex vertical align="center" gap={24} style={{ minHeight: "100vh", padding: "48px 16px 24px", background: "#f5f7fb" }}>
      <Card variant="borderless" style={{ width: 560, maxWidth: "100%", borderRadius: 16 }}>
        <Flex vertical gap={16}>
          <div>
            <Space>
              <ExperimentOutlined style={{ color: "#d97706" }} />
              <Typography.Title level={4} style={{ margin: 0 }}>
                模擬 LINE 登入
              </Typography.Title>
              <Tag color="gold" variant="filled">
                開發模式
              </Tag>
            </Space>
            <Typography.Paragraph type="secondary" style={{ margin: "4px 0 0" }}>
              選一位使用者，當作他用 LINE 登入平台。登入後的流程和真正的 LINE 登入相同：待啟用、已停用的人會看到說明頁。
            </Typography.Paragraph>
          </div>
          <Alert type="warning" showIcon title="正式環境一定關閉，這一頁不存在" />
          {users.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="還沒有使用者，先到 LINE 模擬器加好友" />
          ) : (
            <Flex vertical>
              {users.map((u, i) => (
                <Flex
                  key={u.lineUserId}
                  align="center"
                  justify="space-between"
                  gap={12}
                  style={{ padding: "12px 0", borderTop: i === 0 ? undefined : "1px solid #f0f0f0" }}
                >
                  <Flex vertical gap={4}>
                    <Typography.Text strong>{u.name}</Typography.Text>
                    <Space size={4} wrap>
                      <Tag color={USER_ROLE[u.role].color} variant="filled">
                        {USER_ROLE[u.role].label}
                      </Tag>
                      <Tag color={USER_STATUS[u.status].color} variant="filled">
                        {USER_STATUS[u.status].label}
                      </Tag>
                    </Space>
                  </Flex>
                  <Button
                    type="primary"
                    ghost
                    size="small"
                    icon={<LoginOutlined />}
                    loading={pending && busyId === u.lineUserId}
                    disabled={pending}
                    onClick={() => loginAs(u.lineUserId)}
                    aria-label={`以 ${u.name} 登入`}
                  >
                    登入
                  </Button>
                </Flex>
              ))}
            </Flex>
          )}
          <Flex wrap gap={8} justify="space-between">
            <Button
              icon={<UserAddOutlined />}
              disabled={pending}
              loading={pending && busyId === "not-joined"}
              onClick={() => {
                setBusyId("not-joined");
                startTransition(() => devLineLoginAction(`Udevnotjoined${Date.now()}`));
              }}
            >
              模擬尚未加入的 LINE 帳號
            </Button>
            <Space>
              <Link href="/dev/line">
                <Button type="link">LINE 模擬器</Button>
              </Link>
              <Link href="/login">
                <Button type="link">回登入頁</Button>
              </Link>
            </Space>
          </Flex>
        </Flex>
      </Card>
      <SiteFooter />
    </Flex>
  );
}
