"use client";

import { DownOutlined, ExperimentOutlined, LockOutlined, UserOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Collapse, Flex, Form, Input, Tag, Typography } from "antd";
import Link from "next/link";
import { useState, useTransition } from "react";
import { BrandMark } from "../brand-mark";
import { SiteFooter } from "../site-footer";
import { loginAction, type LoginInput } from "./actions";

export type LoginError = "line_not_configured" | "line_cancelled" | "line_failed";

const ERROR_MESSAGE: Record<LoginError, string> = {
  line_not_configured: "LINE 登入尚未設定，請聯絡系統管理員",
  line_cancelled: "已取消 LINE 登入",
  line_failed: "LINE 登入沒有完成，請再試一次",
};

/** LINE 的品牌綠色 */
const LINE_GREEN = "#06C755";

function LineIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="M12 3C6.48 3 2 6.6 2 11.04c0 3.98 3.55 7.31 8.35 7.94.33.07.77.21.88.49.1.25.07.65.03.9l-.14.85c-.04.25-.2.98.86.53 1.06-.45 5.72-3.37 7.8-5.77C21.21 14.4 22 12.8 22 11.04 22 6.6 17.52 3 12 3Zm-3.6 10.4H6.43a.52.52 0 0 1-.52-.52V8.94a.52.52 0 0 1 1.04 0v3.42h1.45a.52.52 0 0 1 0 1.04Zm2.04-.52a.52.52 0 0 1-1.04 0V8.94a.52.52 0 0 1 1.04 0v3.94Zm4.75 0a.52.52 0 0 1-.94.31l-2.02-2.75v2.44a.52.52 0 0 1-1.04 0V8.94a.52.52 0 0 1 .94-.31l2.02 2.75V8.94a.52.52 0 0 1 1.04 0v3.94Zm3.18-2.49a.52.52 0 0 1 0 1.04h-1.45v.93h1.45a.52.52 0 0 1 0 1.04h-1.97a.52.52 0 0 1-.52-.52V8.94c0-.29.23-.52.52-.52h1.97a.52.52 0 0 1 0 1.04h-1.45v.93h1.45Z" />
    </svg>
  );
}

function SystemAdminForm() {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const onFinish = (values: LoginInput) =>
    startTransition(async () => {
      setError(null);
      const result = await loginAction(values);
      // 成功時伺服器會導向管理頁面，只有失敗才會回到這裡
      if (result?.error) setError(result.error);
    });

  return (
    <Form<LoginInput> layout="vertical" onFinish={onFinish} requiredMark={false} disabled={pending}>
      <Form.Item name="username" label="帳號" rules={[{ required: true, message: "請輸入帳號" }]}>
        <Input prefix={<UserOutlined style={{ color: "#94a3b8" }} />} autoComplete="username" />
      </Form.Item>
      <Form.Item name="password" label="密碼" rules={[{ required: true, message: "請輸入密碼" }]}>
        <Input.Password prefix={<LockOutlined style={{ color: "#94a3b8" }} />} autoComplete="current-password" />
      </Form.Item>
      {error && <Alert type="error" title={error} showIcon style={{ marginBottom: 16 }} />}
      <Button htmlType="submit" block loading={pending}>
        以系統管理員登入
      </Button>
    </Form>
  );
}

export function LoginCard({
  isDev,
  lineLoginEnabled,
  devMode,
  error,
}: {
  isDev: boolean;
  /** 有設定 LINE Login channel 時才能按 LINE 登入 */
  lineLoginEnabled: boolean;
  /** 開發模式：顯示模擬 LINE Login 的入口 */
  devMode: boolean;
  error: LoginError | null;
}) {
  return (
    <Flex
      vertical
      align="center"
      justify="center"
      gap={24}
      style={{
        minHeight: "100vh",
        padding: 16,
        background:
          "radial-gradient(1200px 600px at 10% -10%, #dbeafe 0%, transparent 60%), radial-gradient(900px 500px at 110% 110%, #e0e7ff 0%, transparent 55%), #f5f7fb",
      }}
    >
      <Card
        style={{ width: 400, maxWidth: "100%", borderRadius: 16, boxShadow: "0 12px 40px rgba(15, 23, 42, 0.08)" }}
        styles={{ body: { padding: "40px 32px 28px" } }}
        variant="borderless"
      >
        <Flex vertical align="center" gap={12} style={{ marginBottom: 28 }}>
          <BrandMark size={48} />
          <Flex vertical align="center" gap={2}>
            <Typography.Title level={3} style={{ margin: 0 }}>
              自走車預約
            </Typography.Title>
            <Typography.Text type="secondary">用加入官方帳號的 LINE 帳號登入</Typography.Text>
          </Flex>
          {isDev && (
            <Tag color="gold" variant="filled" style={{ marginInlineEnd: 0 }}>
              開發環境
            </Tag>
          )}
        </Flex>

        <Flex vertical gap={12}>
          {error && <Alert type={error === "line_cancelled" ? "info" : "error"} title={ERROR_MESSAGE[error]} showIcon />}
          <Button
            type="primary"
            size="large"
            block
            icon={<LineIcon />}
            href={lineLoginEnabled ? "/api/auth/line/start" : undefined}
            disabled={!lineLoginEnabled}
            style={lineLoginEnabled ? { background: LINE_GREEN, borderColor: LINE_GREEN } : undefined}
          >
            用 LINE 登入
          </Button>
          {!lineLoginEnabled && (
            <Typography.Text type="secondary" style={{ fontSize: 12, textAlign: "center" }}>
              LINE 登入尚未設定（LINE_LOGIN_CHANNEL_ID、LINE_LOGIN_CHANNEL_SECRET、APP_BASE_URL）
            </Typography.Text>
          )}
          {devMode && (
            <Link href="/dev/login">
              <Button size="large" block icon={<ExperimentOutlined />}>
                模擬 LINE 登入（開發模式）
              </Button>
            </Link>
          )}
        </Flex>

        <Collapse
          ghost
          size="small"
          style={{ marginTop: 20 }}
          expandIcon={({ isActive }) => <DownOutlined rotate={isActive ? 180 : 0} style={{ fontSize: 10 }} />}
          expandIconPlacement="end"
          items={[
            {
              key: "system-admin",
              label: (
                <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                  系統管理員登入
                </Typography.Text>
              ),
              children: <SystemAdminForm />,
            },
          ]}
        />
      </Card>
      <SiteFooter />
    </Flex>
  );
}
