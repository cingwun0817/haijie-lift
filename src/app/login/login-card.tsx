"use client";

import { LockOutlined, UserOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Flex, Form, Input, Tag, Typography } from "antd";
import { useState, useTransition } from "react";
import { BrandMark } from "../brand-mark";
import { SiteFooter } from "../site-footer";
import { loginAction, type LoginInput } from "./actions";

export function LoginCard({ isDev }: { isDev: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const onFinish = (values: LoginInput) =>
    startTransition(async () => {
      setError(null);
      const result = await loginAction(values);
      // 成功時伺服器會導向後台，只有失敗才會回到這裡
      if (result?.error) setError(result.error);
    });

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
        styles={{ body: { padding: "40px 36px 32px" } }}
        variant="borderless"
      >
        <Flex vertical align="center" gap={12} style={{ marginBottom: 32 }}>
          <BrandMark size={48} />
          <Flex vertical align="center" gap={2}>
            <Typography.Title level={3} style={{ margin: 0 }}>
              自走車預約管理
            </Typography.Title>
            <Typography.Text type="secondary">請登入系統管理員帳號</Typography.Text>
          </Flex>
          {isDev && (
            <Tag color="gold" variant="filled" style={{ marginInlineEnd: 0 }}>
              開發環境
            </Tag>
          )}
        </Flex>
        <Form<LoginInput> layout="vertical" size="large" onFinish={onFinish} requiredMark={false} disabled={pending}>
          <Form.Item name="username" label="帳號" rules={[{ required: true, message: "請輸入帳號" }]}>
            <Input prefix={<UserOutlined style={{ color: "#94a3b8" }} />} autoComplete="username" autoFocus />
          </Form.Item>
          <Form.Item name="password" label="密碼" rules={[{ required: true, message: "請輸入密碼" }]}>
            <Input.Password prefix={<LockOutlined style={{ color: "#94a3b8" }} />} autoComplete="current-password" />
          </Form.Item>
          {error && <Alert type="error" title={error} showIcon style={{ marginBottom: 16 }} />}
          <Button type="primary" htmlType="submit" block loading={pending} style={{ marginTop: 8 }}>
            登入
          </Button>
        </Form>
      </Card>
      <SiteFooter />
    </Flex>
  );
}
