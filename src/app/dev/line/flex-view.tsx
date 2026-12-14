"use client";

import type { CSSProperties } from "react";
import type { FlexBox, FlexBubble, FlexComponent, FlexMessage, LineAction } from "@/line/client";

// 開發模式用：畫出 LINE 轉接層實際用到的 Flex 元件（box、text、button、separator）。
// 不是完整的 Flex 實作，只求外觀接近，讓模擬時看得出卡片的樣子、按鈕可以按。

const SIZE: Record<string, number> = { xxs: 10, xs: 11, sm: 13, md: 15, lg: 17, xl: 20, xxl: 24 };
const GAP: Record<string, number> = { none: 0, xs: 2, sm: 4, md: 8, lg: 12, xl: 16, xxl: 20 };
const BUBBLE_WIDTH: Record<string, number> = { nano: 120, micro: 160, deca: 200, hecto: 220, kilo: 260, mega: 300, giga: 380 };

type OnAction = (action: LineAction) => void;

/** flex 比例；LINE 在 horizontal box 裡預設是 1，vertical box 裡預設是 0 */
function flexStyle(flex: number | undefined, horizontal: boolean): CSSProperties {
  if (flex !== undefined) return { flex: `${flex} ${flex} 0`, minWidth: 0 };
  return horizontal ? { flex: "1 1 0", minWidth: 0 } : {};
}

function Component({
  node,
  onAction,
  disabled,
  horizontal,
}: {
  node: FlexComponent;
  onAction: OnAction;
  disabled: boolean;
  horizontal: boolean;
}) {
  switch (node.type) {
    case "box":
      return <Box box={node} onAction={onAction} disabled={disabled} style={flexStyle(node.flex, horizontal)} />;
    case "text":
      return (
        <div
          style={{
            ...flexStyle(node.flex, horizontal),
            fontSize: SIZE[node.size ?? "md"],
            fontWeight: node.weight === "bold" ? 600 : 400,
            color: node.color ?? "#0f172a",
            whiteSpace: node.wrap ? "pre-wrap" : "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            textAlign: node.align === "end" ? "right" : node.align === "center" ? "center" : "left",
            alignSelf: node.gravity === "center" ? "center" : undefined,
            marginTop: node.margin ? GAP[node.margin] : undefined,
            lineHeight: 1.4,
          }}
        >
          {node.text}
        </div>
      );
    case "separator":
      return <hr style={{ border: 0, borderTop: `1px solid ${node.color ?? "#e2e8f0"}`, margin: `${GAP[node.margin ?? "sm"]}px 0`, alignSelf: "stretch" }} />;
    case "button": {
      const style = node.style ?? "link";
      const css: CSSProperties = {
        ...flexStyle(node.flex, horizontal),
        width: horizontal ? undefined : "100%",
        alignSelf: node.gravity === "center" ? "center" : undefined,
        height: node.height === "sm" ? 34 : 44,
        border: 0,
        borderRadius: 8,
        padding: "0 8px",
        fontSize: 14,
        fontWeight: 600,
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.6 : 1,
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        background: style === "primary" ? (node.color ?? "#2563eb") : style === "secondary" ? "#f1f5f9" : "transparent",
        color: style === "primary" ? "#fff" : (node.color ?? "#2563eb"),
      };
      return (
        <button type="button" style={css} disabled={disabled} onClick={() => onAction(node.action)}>
          {node.action.label}
        </button>
      );
    }
  }
}

function Box({ box, onAction, disabled, style }: { box: FlexBox; onAction: OnAction; disabled: boolean; style?: CSSProperties }) {
  const horizontal = box.layout !== "vertical";
  return (
    <div
      style={{
        display: "flex",
        flexDirection: horizontal ? "row" : "column",
        alignItems: box.layout === "baseline" ? "baseline" : (box.alignItems ?? (horizontal ? "stretch" : undefined)),
        gap: GAP[box.spacing ?? "none"],
        marginTop: box.margin ? GAP[box.margin] : undefined,
        padding: box.paddingAll ? GAP[box.paddingAll] : undefined,
        background: box.backgroundColor,
        borderRadius: box.cornerRadius ? GAP[box.cornerRadius] : undefined,
        minWidth: 0,
        ...style,
      }}
    >
      {box.contents.map((c, i) => (
        <Component key={i} node={c} onAction={onAction} disabled={disabled} horizontal={horizontal} />
      ))}
    </div>
  );
}

function Bubble({ bubble, onAction, disabled }: { bubble: FlexBubble; onAction: OnAction; disabled: boolean }) {
  return (
    <div
      style={{
        width: BUBBLE_WIDTH[bubble.size ?? "mega"],
        maxWidth: "100%",
        flexShrink: 0,
        background: "#fff",
        borderRadius: 16,
        overflow: "hidden",
        boxShadow: "0 1px 2px rgba(15, 23, 42, 0.08)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {bubble.header && (
        <Box
          box={bubble.header}
          onAction={onAction}
          disabled={disabled}
          style={{ padding: 16, paddingBottom: bubble.styles?.header?.backgroundColor ? 16 : 0, background: bubble.styles?.header?.backgroundColor }}
        />
      )}
      {bubble.body && <Box box={bubble.body} onAction={onAction} disabled={disabled} style={{ padding: 16, flex: 1 }} />}
      {bubble.footer && <Box box={bubble.footer} onAction={onAction} disabled={disabled} style={{ padding: "0 16px 16px" }} />}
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
