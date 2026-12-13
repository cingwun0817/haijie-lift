"use client";

import { CarOutlined, LogoutOutlined, UserOutlined } from "@ant-design/icons";
import { Button, Flex, Layout, Menu, Tag, Typography, theme } from "antd";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { SiteFooter } from "../site-footer";
import { logoutAction } from "./actions";

const NAV_ITEMS = [{ key: "/admin/lifts", icon: <CarOutlined />, label: <Link href="/admin/lifts">自走車</Link> }];

export function AdminShell({
  username,
  isDev,
  children,
}: {
  username: string;
  isDev: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { token } = theme.useToken();
  const selected = NAV_ITEMS.filter((item) => pathname.startsWith(item.key)).map((item) => item.key);

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Layout.Sider breakpoint="lg" collapsedWidth={0} width={208}>
        <div style={{ padding: "20px 24px", color: "#fff", fontWeight: 600, fontSize: 16 }}>自走車預約管理</div>
        <Menu theme="dark" mode="inline" selectedKeys={selected} items={NAV_ITEMS} />
      </Layout.Sider>
      <Layout>
        <Layout.Header
          style={{
            background: token.colorBgContainer,
            padding: "0 24px",
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Flex align="center" justify="space-between" style={{ height: "100%" }}>
            <div>{isDev && <Tag color="gold">開發環境</Tag>}</div>
            <Flex align="center" gap={16}>
              <Typography.Text>
                <UserOutlined /> {username}
              </Typography.Text>
              <form action={logoutAction}>
                <Button htmlType="submit" type="text" icon={<LogoutOutlined />}>
                  登出
                </Button>
              </form>
            </Flex>
          </Flex>
        </Layout.Header>
        <Layout.Content style={{ padding: 24 }}>{children}</Layout.Content>
        <Layout.Footer style={{ padding: "16px 24px" }}>
          <SiteFooter />
        </Layout.Footer>
      </Layout>
    </Layout>
  );
}
