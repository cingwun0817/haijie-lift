"use client";

/* eslint-disable no-restricted-imports -- 只有這裡直接用 antd 的 DatePicker，其他地方用下面兩個元件 */
import { DatePicker, type DatePickerProps } from "antd";
import type { RangePickerProps } from "antd/es/date-picker";
import type { Dayjs } from "dayjs";
import styles from "./date-pickers.module.css";

const fieldClass = (className?: string) => (className ? `${styles.field} ${className}` : styles.field);

/** 選一天或一個月；手機上輸入框字級 16px，點了不會觸發 iPhone 自動放大（#166） */
export function SingleDatePicker({ className, ...props }: Omit<DatePickerProps<Dayjs, false>, "classNames">) {
  return <DatePicker {...props} className={fieldClass(className)} />;
}

/** 選日期範圍；小於 768px 時日曆一次只顯示一個月，才不會超出手機畫面（#166） */
export function DateRangePicker({ className, ...props }: Omit<RangePickerProps, "classNames">) {
  // 日曆掛在 body 底下，各頁容器裡的樣式選不到，要另外給它 class
  return <DatePicker.RangePicker {...props} className={fieldClass(className)} classNames={{ popup: { root: styles.popup } }} />;
}
