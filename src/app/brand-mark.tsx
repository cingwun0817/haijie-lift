"use client";

import { CarFilled } from "@ant-design/icons";

/** 品牌標誌：藍色漸層圓角方塊加上自走車圖示。 */
export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <span
      aria-hidden
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: size * 0.28,
        background: "linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%)",
        color: "#fff",
        fontSize: size * 0.5,
        boxShadow: "0 4px 12px rgba(37, 99, 235, 0.25)",
        flexShrink: 0,
      }}
    >
      <CarFilled />
    </span>
  );
}
