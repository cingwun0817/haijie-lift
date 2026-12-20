"use client";

import { MoreOutlined } from "@ant-design/icons";
import { Button, Dropdown, Pagination, type MenuProps } from "antd";
import type { ReactNode } from "react";
import styles from "./card-list.module.css";
import { clampPage, itemsOnPage, LIST_PAGE_SIZE } from "./paging";

/** 同一份列表的兩種畫面：小於 768px 顯示 cards，大於等於 768px 顯示 table；兩者都輸出到頁面，由 CSS 切換 */
export function ResponsiveList({ cards, table }: { cards: ReactNode; table: ReactNode }) {
  return (
    <>
      <div className={styles.mobileOnly} data-list-view="cards">
        {cards}
      </div>
      <div className={styles.desktopOnly} data-list-view="table">
        {table}
      </div>
    </>
  );
}

/** 手機的卡片清單：目前這一頁的卡片和簡潔版頁碼（頁碼跟表格共用）；沒有資料時顯示 empty */
export function CardList<T>({
  items,
  page,
  onPageChange,
  empty,
  renderCard,
}: {
  items: T[];
  page: number;
  onPageChange: (page: number) => void;
  empty: ReactNode;
  /** 一筆資料的卡片；要自己帶 key */
  renderCard: (item: T) => ReactNode;
}) {
  if (items.length === 0) return <div className={styles.empty}>{empty}</div>;
  return (
    <>
      <div className={styles.cardList}>{itemsOnPage(items, page).map(renderCard)}</div>
      <div className={styles.pager}>
        <Pagination
          simple
          current={clampPage(page, items.length)}
          pageSize={LIST_PAGE_SIZE}
          total={items.length}
          hideOnSinglePage
          // 每頁筆數固定；antd 超過 50 筆時預設會多出每頁筆數的選單
          showSizeChanger={false}
          onChange={onPageChange}
        />
      </div>
    </>
  );
}

/** 一張卡片：第一行是標題、狀態標籤和右上角的「⋯」（沒有選單的列表不用給），其他內容由 children 往下排 */
export function ListCard({ title, tag, more, children }: { title: ReactNode; tag: ReactNode; more?: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        {title}
        {tag}
        {more}
      </div>
      {children}
    </div>
  );
}

/** 卡片右上角的「⋯」選單；name 是操作的對象，讓螢幕閱讀器讀得出是哪一筆；處理中時按鈕顯示讀取中、不能按 */
export function MoreMenu({
  name,
  items,
  onSelect,
  loading,
  className,
}: {
  name: string;
  items: MenuProps["items"];
  onSelect: (key: string) => void;
  loading?: boolean;
  className?: string;
}) {
  return (
    <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items, onClick: ({ key }) => onSelect(key) }}>
      <Button
        type="text"
        size="small"
        className={className}
        icon={<MoreOutlined />}
        loading={loading}
        aria-label={`${name} 的操作`}
      />
    </Dropdown>
  );
}
