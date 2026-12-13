"use client";

import type { CSSProperties } from "react";
import type { FlexBox, FlexBubble, FlexComponent, FlexMessage, LineAction } from "@/line/client";

// 開發模式用：畫出 LINE 轉接層實際用到的 Flex 元件（box、text、button、separator）。
// 不是完整的 Flex 實作，只求外觀接近，讓模擬時看得出卡片的樣子。

const SIZE: Record<string, number> = { xs: 11, sm: 13, md: 15, lg: 17, xl: 20 };
const GAP: Record<string, number> = { xs: 2, sm: 4, md: 8, lg: 12 };
const BUBBLE_WIDTH: Record<string, number> = { micro: 160, kilo: 220, mega: 280 };

type OnAction = (action: LineAction) => void;

function Component({ node, onAction, disabled }: { node: FlexComponent; onAction: OnAction; disabled: boolean }) {
  switch (node.type) {
    case "box":
      return <Box box={node} onAction={onAction} disabled={disabled} />;
    case "text":
      return (
        <div
          style={{
            fontSize: SIZE[node.size ?? "md"],
            fontWeight: node.weight === "bold" ? 600 : 400,
            color: node.color ?? "#0f172a",
            whiteSpace: node.wrap ? "pre-wrap" : "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            textAlign: node.align === "end" ? "right" : node.align === "center" ? "center" : "left",
            flex: node.flex,
            lineHeight: 1.4,
          }}
        >
          {node.text}
        </div>
      );
    case "separator":
      return <hr style={{ border: 0, borderTop: "1px solid #e2e8f0", margin: `${GAP[node.margin ?? "sm"]}px 0` }} />;
    case "button": {
      const primary = node.style === "primary";
      const style: CSSProperties = {
        width: "100%",
        height: node.height === "sm" ? 36 : 44,
        border: 0,
        borderRadius: 8,
        fontSize: 14,
        fontWeight: 600,
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.6 : 1,
        background: primary ? (node.color ?? "#2563eb") : node.style === "secondary" ? "#f1f5f9" : "transparent",
        color: primary ? "#fff" : (node.color ?? "#2563eb"),
      };
      return (
        <button type="button" style={style} disabled={disabled} onClick={() => onAction(node.action)}>
          {node.action.label}
        </button>
      );
    }
  }
}

function Box({ box, onAction, disabled, style }: { box: FlexBox; onAction: OnAction; disabled: boolean; style?: CSSProperties }) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: box.layout === "vertical" ? "column" : "row",
        alignItems: box.layout === "baseline" ? "baseline" : undefined,
        gap: GAP[box.spacing ?? "xs"] ?? 0,
        marginTop: box.margin ? GAP[box.margin] : undefined,
        padding: box.paddingAll,
        background: box.backgroundColor,
        minWidth: 0,
        ...style,
      }}
    >
      {box.contents.map((c, i) => (
        <Component key={i} node={c} onAction={onAction} disabled={disabled} />
      ))}
    </div>
  );
}

function Bubble({ bubble, onAction, disabled }: { bubble: FlexBubble; onAction: OnAction; disabled: boolean }) {
  return (
    <div
      style={{
        width: BUBBLE_WIDTH[bubble.size ?? "mega"],
        flexShrink: 0,
        background: "#fff",
        borderRadius: 16,
        overflow: "hidden",
        boxShadow: "0 1px 2px rgba(15, 23, 42, 0.08)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {bubble.header && <Box box={bubble.header} onAction={onAction} disabled={disabled} style={{ padding: 16 }} />}
      {bubble.body && (
        <Box box={bubble.body} onAction={onAction} disabled={disabled} style={{ padding: 16, flex: 1 }} />
      )}
      {bubble.footer && (
        <Box box={bubble.footer} onAction={onAction} disabled={disabled} style={{ padding: "0 16px 16px" }} />
      )}
    </div>
  );
}

/** 畫出一則 Flex 訊息；按下按鈕時呼叫 onAction */
export function FlexView({ message, onAction, disabled }: { message: FlexMessage; onAction: OnAction; disabled: boolean }) {
  const bubbles = message.contents.type === "carousel" ? message.contents.contents : [message.contents];
  return (
    <div
      role="group"
      aria-label={message.altText}
      style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 4, maxWidth: "100%", scrollbarWidth: "thin" }}
    >
      {bubbles.map((b, i) => (
        <Bubble key={i} bubble={b} onAction={onAction} disabled={disabled} />
      ))}
    </div>
  );
}
