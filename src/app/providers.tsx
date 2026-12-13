"use client";

import { App, ConfigProvider } from "antd";
import zhTW from "antd/locale/zh_TW";

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ConfigProvider
      locale={zhTW}
      theme={{
        token: {
          fontFamily: 'system-ui, -apple-system, "PingFang TC", "Noto Sans TC", sans-serif',
        },
      }}
    >
      {/* App 提供 message / modal 的 context，讓 App.useApp() 可以使用主題 */}
      <App>{children}</App>
    </ConfigProvider>
  );
}
