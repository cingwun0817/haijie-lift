"use client";

import { FileSearchOutlined } from "@ant-design/icons";
import { Button, Card, Flex, Result } from "antd";
import Link from "next/link";
import { SiteFooter } from "./site-footer";

/**
 * 不存在的網址，和各頁面呼叫 notFound() 時看到的 404 頁。
 * Next.js 內建的 404 頁會跟著系統的深色模式把背景變黑，但 antd 的文字固定是深色，所以用自己的（#195）。
 */
export default function NotFound() {
  return (
    <Flex vertical align="center" justify="center" gap={24} style={{ minHeight: "100vh", padding: 16, background: "#f5f7fb" }}>
      <Card variant="borderless" style={{ width: 480, maxWidth: "100%", borderRadius: 16 }}>
        <Result
          icon={<FileSearchOutlined style={{ color: "#94a3b8" }} />}
          title="找不到頁面"
          subTitle="網址可能有誤，或這個頁面已經不存在。"
          extra={
            // 首頁會依身分導向，沒登入的人會到登入頁
            <Link href="/">
              <Button type="primary">回首頁</Button>
            </Link>
          }
        />
      </Card>
      <SiteFooter />
    </Flex>
  );
}
