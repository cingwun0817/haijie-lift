"use client";

import { Flex, Typography } from "antd";

const COMPANY = {
  name: "海傑股份有限公司",
  taxId: "00010566",
  address: "臺中市梧棲區大智路一段226號",
};

// 年份依需求固定顯示 2027
const COPYRIGHT_YEAR = 2027;

/** 頁尾的公司資訊，登入頁和後台共用。 */
export function SiteFooter() {
  return (
    <Flex wrap justify="center" gap="2px 16px" style={{ fontSize: 12 }}>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        © {COPYRIGHT_YEAR} {COMPANY.name}
      </Typography.Text>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        統一編號 {COMPANY.taxId}
      </Typography.Text>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {COMPANY.address}
      </Typography.Text>
    </Flex>
  );
}
