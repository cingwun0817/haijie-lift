"use client";

import { CalendarOutlined, CarOutlined, DownOutlined, EnvironmentOutlined, HistoryOutlined, LogoutOutlined, MenuOutlined, MessageOutlined, ScheduleOutlined, TeamOutlined, ThunderboltOutlined, ToolOutlined } from "@ant-design/icons";
import { Avatar, Badge, Button, Drawer, Dropdown, Flex, Grid, Layout, Menu, Tag, Tooltip, Typography, theme } from "antd";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useTransition } from "react";
import { BrandMark } from "../brand-mark";
import { SiteFooter } from "../site-footer";
import { logoutAction } from "../session-actions";
import { DESKTOP_CONTENT_PADDING_X, SIDER_WIDTH } from "./layout-size";
import { UNCHARGED_PATH, type UnchargedNav } from "./uncharged-nav";

function navItems(pendingUsers: number, openRepairs: number, uncharged: UnchargedNav, canManageSites: boolean) {
  return [
    { key: "/admin", icon: <CalendarOutlined />, label: <Link href="/admin">車況表</Link> },
    { key: "/admin/reservations", icon: <ScheduleOutlined />, label: <Link href="/admin/reservations">預約</Link> },
    { key: "/admin/lifts", icon: <CarOutlined />, label: <Link href="/admin/lifts">自走車</Link> },
    {
      key: "/admin/repairs",
      icon: <ToolOutlined />,
      label: (
        <Link href="/admin/repairs">
          <Flex align="center" justify="space-between">
            <span>報修</span>
            {openRepairs > 0 && (
              <Tooltip title={`待處理報修 ${openRepairs} 件`} placement="right">
                <Badge count={openRepairs} color="#dc2626" aria-label={`待處理報修 ${openRepairs} 件`} />
              </Tooltip>
            )}
          </Flex>
        </Link>
      ),
    },
    {
      // key 不帶月份：目前的頁面只用路徑判斷，連到上個月時也照樣標示
      key: UNCHARGED_PATH,
      icon: <ThunderboltOutlined />,
      label: (
        <Link href={uncharged.href}>
          <Flex align="center" justify="space-between">
            <span>未充電違規</span>
            {uncharged.people > 0 && (
              <Tooltip title={uncharged.text} placement="right">
                <Badge count={uncharged.people} color="#dc2626" aria-label={uncharged.text} />
              </Tooltip>
            )}
          </Flex>
        </Link>
      ),
    },
    // 廠區清單只有最高管理者和系統管理員能維護
    ...(canManageSites
      ? [{ key: "/admin/sites", icon: <EnvironmentOutlined />, label: <Link href="/admin/sites">廠區</Link> }]
      : []),
    {
      key: "/admin/users",
      icon: <TeamOutlined />,
      label: (
        <Link href="/admin/users">
          <Flex align="center" justify="space-between">
            <span>使用者</span>
            {pendingUsers > 0 && (
              <Tooltip title={`${pendingUsers} 位待啟用`} placement="right">
                <Badge count={pendingUsers} color="#f59e0b" aria-label={`${pendingUsers} 位待啟用`} />
              </Tooltip>
            )}
          </Flex>
        </Link>
      ),
    },
    { key: "/admin/audit-log", icon: <HistoryOutlined />, label: <Link href="/admin/audit-log">操作紀錄</Link> },
  ];
}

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
  roleLabel,
  isDev,
  devMode,
  pendingUsers,
  openRepairs,
  uncharged,
  canManageSites,
  children,
}: {
  username: string;
  /** 目前登入者的角色名稱，例如「系統管理員」 */
  roleLabel: string;
  isDev: boolean;
  /** 開發模式開啟時，頂端列多一個 LINE 模擬器的連結 */
  devMode: boolean;
  /** 導覽列顯示的待啟用人數 */
  pendingUsers: number;
  /** 導覽列顯示的待處理報修件數 */
  openRepairs: number;
  /** 導覽列「未充電違規」的達 3 次未收訖人數、提示文字和連結 */
  uncharged: UnchargedNav;
  /** 最高管理者和系統管理員才看得到「廠區」 */
  canManageSites: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { token } = theme.useToken();
  const [loggingOut, startLogout] = useTransition();
  const items = navItems(pendingUsers, openRepairs, uncharged, canManageSites);
  // 首頁（/admin）只在完全相同時選取，其他頁面包含子路徑
  const selected = items
    .filter((item) => (item.key === "/admin" ? pathname === item.key : pathname.startsWith(item.key)))
    .map((item) => item.key);
  // 伺服器端還不知道螢幕寬度，先當作大螢幕，避免第一次渲染閃爍
  const screens = Grid.useBreakpoint();
  const isDesktop = screens.lg ?? true;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const padding = isDesktop ? `28px ${DESKTOP_CONTENT_PADDING_X}px` : "16px";

  const nav = (
    <Menu
      mode="inline"
      selectedKeys={selected}
      items={items}
      onClick={() => setDrawerOpen(false)}
      style={{ borderInlineEnd: "none", padding: "8px 12px" }}
    />
  );

  return (
    <Layout style={{ minHeight: "100vh" }}>
      {/* 大螢幕：固定的側邊欄；小螢幕：從頂端列的選單按鈕打開抽屜 */}
      {isDesktop ? (
        <Layout.Sider width={SIDER_WIDTH} style={{ borderRight: `1px solid ${token.colorBorderSecondary}` }}>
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
                // 導覽列收在抽屜裡時，選單按鈕上也要看得到待啟用人數、待處理報修件數和達 3 次未收訖的人數
                <Badge count={pendingUsers + openRepairs + uncharged.people} size="small" color="#f59e0b" offset={[-4, 4]}>
                  <Button type="text" icon={<MenuOutlined />} aria-label="開啟選單" onClick={() => setDrawerOpen(true)} />
                </Badge>
              )}
              {isDev && <Tag color="gold">開發環境</Tag>}
              {devMode && (
                <Link href="/dev/line" target="_blank">
                  <Button size="small" icon={<MessageOutlined />}>
                    LINE 模擬器
                  </Button>
                </Link>
              )}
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
                <Flex vertical style={{ lineHeight: 1.2 }}>
                  <Typography.Text>{username}</Typography.Text>
                  {isDesktop && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {roleLabel}
                    </Typography.Text>
                  )}
                </Flex>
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
