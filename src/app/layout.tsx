import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "自走車預約管理" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-Hant-TW">
      <body>
        {process.env.NODE_ENV !== "production" && <div className="dev-banner">開發環境</div>}
        {children}
      </body>
    </html>
  );
}
