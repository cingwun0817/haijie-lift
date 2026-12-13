"use client";

import { App, ConfigProvider } from "antd";
import zhTW from "antd/locale/zh_TW";
import dayjs from "dayjs";
import "dayjs/locale/zh-tw";

// antd 的日期元件用 dayjs 顯示星期和月份，要和 antd 的語系一致
dayjs.locale("zh-tw");

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ConfigProvider
      locale={zhTW}
      // 兩個中文字的按鈕不要自動插入空格（「登 入」）
      button={{ autoInsertSpace: false }}
      theme={{
        token: {
          colorPrimary: "#2563eb",
          colorLink: "#2563eb",
          borderRadius: 8,
          colorBgLayout: "#f5f7fb",
          fontFamily: 'system-ui, -apple-system, "PingFang TC", "Noto Sans TC", sans-serif',
        },
        components: {
          Layout: { siderBg: "#ffffff", headerBg: "#ffffff", headerHeight: 56, headerPadding: "0 24px" },
          Menu: { itemBorderRadius: 8, itemSelectedBg: "#eff4ff", itemSelectedColor: "#2563eb", itemHeight: 40 },
          Table: { headerBg: "#f8fafc", headerColor: "#475569", rowHoverBg: "#f8fafc" },
          Card: { headerFontSize: 15 },
        },
      }}
    >
      {/* App 提供 message / modal 的 context，讓 App.useApp() 可以使用主題 */}
      <App>{children}</App>
    </ConfigProvider>
  );
}
