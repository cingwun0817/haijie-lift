"use client";

/* eslint-disable no-restricted-imports -- 只有這裡直接用 antd 的 DatePicker，其他地方用下面兩個元件 */
import { DatePicker, Grid, type DatePickerProps } from "antd";
import type { RangePickerProps } from "antd/es/date-picker";
import type { Dayjs } from "dayjs";
import { useState } from "react";
import styles from "./date-pickers.module.css";

const fieldClass = (className?: string) => (className ? `${styles.field} ${className}` : styles.field);

/** 選一天或一個月；手機上輸入框字級 16px，點了不會觸發 iPhone 自動放大（#166） */
export function SingleDatePicker({ className, ...props }: Omit<DatePickerProps<Dayjs, false>, "classNames">) {
  return <DatePicker {...props} className={fieldClass(className)} />;
}

type RangeDates = [Dayjs | null | undefined, Dayjs | null | undefined];

/**
 * 只顯示一個月時，打開日曆或換到另一端時停在哪個月（開始日、結束日各一）：
 * 這次剛選好一端就留在那個月，接著選另一端；還沒選時停在那一端目前的日子。
 * antd 以為並排兩個月，自己算的月份會讓結束日落在被藏掉的第二個月。
 */
export function singlePanelMonths(value: RangeDates | null | undefined, picked: Dayjs | null): RangeDates {
  return picked ? [picked, picked] : [value?.[0], value?.[1]];
}

/** 選日期範圍；小於 768px 時日曆一次只顯示一個月，才不會超出手機畫面（#166）。目前的日期要用 value 傳入 */
export function DateRangePicker({ className, onOpenChange, onCalendarChange, ...props }: Omit<RangePickerProps, "classNames" | "defaultPickerValue">) {
  const singlePanel = Grid.useBreakpoint().md === false;
  // 這次打開日曆後最近選的日子
  const [picked, setPicked] = useState<Dayjs | null>(null);
  return (
    <DatePicker.RangePicker
      {...props}
      className={fieldClass(className)}
      // 日曆掛在 body 底下，各頁容器裡的樣式選不到，要另外給它 class
      classNames={{ popup: { root: styles.popup } }}
      defaultPickerValue={singlePanel ? (singlePanelMonths(props.value, picked) as [Dayjs, Dayjs]) : undefined}
      onOpenChange={(open) => {
        setPicked(null);
        onOpenChange?.(open);
      }}
      onCalendarChange={(dates, texts, info) => {
        setPicked(dates?.[info.range === "end" ? 1 : 0] ?? null);
        onCalendarChange?.(dates, texts, info);
      }}
    />
  );
}
