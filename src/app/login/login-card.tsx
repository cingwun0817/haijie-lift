"use client";

import { LockOutlined, UserOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Flex, Form, Input, Tag, Typography } from "antd";
import { useState, useTransition } from "react";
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
    <Flex vertical align="center" justify="center" gap={24} style={{ minHeight: "100vh", background: "#f5f5f5", padding: 16 }}>
      <Card style={{ width: 360, maxWidth: "100%" }}>
        <Flex vertical align="center" gap={4} style={{ marginBottom: 24 }}>
          <Typography.Title level={3} style={{ margin: 0 }}>
            自走車預約管理
          </Typography.Title>
          <Typography.Text type="secondary">管理者登入</Typography.Text>
          {isDev && <Tag color="gold">開發環境</Tag>}
        </Flex>
        <Form<LoginInput> layout="vertical" onFinish={onFinish} requiredMark={false} disabled={pending}>
          <Form.Item name="username" label="帳號" rules={[{ required: true, message: "請輸入帳號" }]}>
            <Input prefix={<UserOutlined />} autoComplete="username" autoFocus />
          </Form.Item>
          <Form.Item name="password" label="密碼" rules={[{ required: true, message: "請輸入密碼" }]}>
            <Input.Password prefix={<LockOutlined />} autoComplete="current-password" />
          </Form.Item>
          {error && <Alert type="error" title={error} showIcon style={{ marginBottom: 16 }} />}
          <Button type="primary" htmlType="submit" block loading={pending}>
            登入
          </Button>
        </Form>
      </Card>
      <SiteFooter />
    </Flex>
  );
}
