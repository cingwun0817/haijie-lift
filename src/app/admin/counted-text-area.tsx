"use client";

import { Input, theme } from "antd";
import type { TextAreaProps } from "antd/es/input";

/**
 * 有字數計數的多行輸入框。
 *
 * antd 的字數計數用絕對定位掛在輸入框下方，不佔版面，Form.Item 的說明文字（extra）
 * 會和它疊在一起。這裡在輸入框底下留出一行計數的高度，說明文字就排到計數下方。
 */
export function CountedTextArea({ style, ...props }: Omit<TextAreaProps, "showCount">) {
  const { token } = theme.useToken();
  return <Input.TextArea {...props} showCount style={{ ...style, marginBottom: token.fontSize * token.lineHeight }} />;
}
