"use client";

import { InfoCircleOutlined } from "@ant-design/icons";
import { Tooltip } from "antd";

const hintIcon = (label: string) => <InfoCircleOutlined aria-label={`${label}說明`} style={{ color: "#94a3b8" }} />;

/** Form.Item 的 tooltip 設定：標籤旁的 ⓘ，滑過（手機點一下）顯示說明 */
export const formItemHint = (label: string, text: string) => ({ title: text, icon: hintIcon(label) });

/** 不在 Form.Item 裡的標籤旁的 ⓘ，滑過（手機點一下）顯示說明 */
export function FieldHint({ label, text }: { label: string; text: string }) {
  return <Tooltip title={text}>{hintIcon(label)}</Tooltip>;
}
