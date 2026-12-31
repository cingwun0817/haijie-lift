import { Typography } from "antd";
import type { ReactNode } from "react";
import type { LiftStatus } from "@/reservation/types";

const NOTE: Record<LiftStatus, ReactNode> = {
  maintenance: "維修中的自走車不能被預約，LINE 選車卡片不會列出，車況表會標示「維修中」。之後可以再解除維修中，重新開放預約。",
  retired: (
    <>
      除役後<Typography.Text strong>不能復原</Typography.Text>
      。這台車不再出現在 LINE 選車卡片上；車況表只在過去有預約的日子列出，整排只能看。過去的預約和操作紀錄會保留。除役後只能改備註，車號仍然占用；出廠序號不再占用，同廠區可以再用它新增自走車。要改請先改好再除役。
    </>
  ),
  available: "解除後這台車重新開放預約。維修期間被取消的預約不會恢復。",
};

/** 變更狀態的確認框裡，說明變更後會怎樣的文字 */
export function StatusNote({ to }: { to: LiftStatus }) {
  return <Typography.Paragraph style={{ margin: 0 }}>{NOTE[to]}</Typography.Paragraph>;
}
