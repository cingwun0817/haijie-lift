"use client";

import { CarOutlined, DownOutlined, LogoutOutlined, MenuOutlined } from "@ant-design/icons";
import { Avatar, Button, Drawer, Dropdown, Flex, Grid, Layout, Menu, Tag, Typography, theme } from "antd";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useTransition } from "react";
import { BrandMark } from "../brand-mark";
import { SiteFooter } from "../site-footer";
import { logoutAction } from "./actions";

const NAV_ITEMS = [{ key: "/admin/lifts", icon: <CarOutlined />, label: <Link href="/admin/lifts">自走車</Link> }];

function Brand() {
  return (
    <Flex align="center" gap={10} style={{ height: 56, padding: "0 20px" }}>
      <BrandMark size={30} />
      <Flex vertical style={{ lineHeight: 1.25 }}>
        <Typography.Text strong style={{ fontSize: 15 }}>
          自走車預約
        </Typography.Text>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          管理後台
        </Typography.Text>
      </Flex>
    </Flex>
  );
}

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
  const [loggingOut, startLogout] = useTransition();
  const selected = NAV_ITEMS.filter((item) => pathname.startsWith(item.key)).map((item) => item.key);
  // 伺服器端還不知道螢幕寬度，先當作大螢幕，避免第一次渲染閃爍
  const screens = Grid.useBreakpoint();
  const isDesktop = screens.lg ?? true;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const padding = isDesktop ? "28px 32px" : "16px";

  const nav = (
    <Menu
      mode="inline"
      selectedKeys={selected}
      items={NAV_ITEMS}
      onClick={() => setDrawerOpen(false)}
      style={{ borderInlineEnd: "none", padding: "8px 12px" }}
    />
  );

  return (
    <Layout style={{ minHeight: "100vh" }}>
      {/* 大螢幕：固定的側邊欄；小螢幕：從頂端列的選單按鈕打開抽屜 */}
      {isDesktop ? (
        <Layout.Sider width={232} style={{ borderRight: `1px solid ${token.colorBorderSecondary}` }}>
          <Brand />
          {nav}
        </Layout.Sider>
      ) : (
        <Drawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          placement="left"
          size={260}
          closable={false}
          styles={{ body: { padding: 0 } }}
        >
          <Brand />
          {nav}
        </Drawer>
      )}
      <Layout>
        <Layout.Header
          style={{ borderBottom: `1px solid ${token.colorBorderSecondary}`, padding: isDesktop ? "0 24px" : "0 12px" }}
        >
          <Flex align="center" justify="space-between" style={{ height: "100%" }}>
            <Flex align="center" gap={8}>
              {!isDesktop && (
                <Button type="text" icon={<MenuOutlined />} aria-label="開啟選單" onClick={() => setDrawerOpen(true)} />
              )}
              {isDev && <Tag color="gold">開發環境</Tag>}
            </Flex>
            <Dropdown
              trigger={["click"]}
              menu={{
                items: [
                  {
                    key: "logout",
                    icon: <LogoutOutlined />,
                    label: "登出",
                    disabled: loggingOut,
                    onClick: () => startLogout(() => logoutAction()),
                  },
                ],
              }}
            >
              <Flex
                align="center"
                gap={8}
                style={{ cursor: "pointer", padding: "4px 8px", borderRadius: token.borderRadius }}
                role="button"
                aria-label="帳號選單"
              >
                <Avatar size={28} style={{ background: token.colorPrimary }}>
                  {username.slice(0, 1).toUpperCase()}
                </Avatar>
                <Typography.Text>{username}</Typography.Text>
                <DownOutlined style={{ fontSize: 10, color: token.colorTextTertiary }} />
              </Flex>
            </Dropdown>
          </Flex>
        </Layout.Header>
        <Layout.Content style={{ padding, maxWidth: 1280, width: "100%", margin: "0 auto" }}>
          {children}
        </Layout.Content>
        <Layout.Footer style={{ padding: "16px 24px", background: "transparent" }}>
          <SiteFooter />
        </Layout.Footer>
      </Layout>
    </Layout>
  );
}
