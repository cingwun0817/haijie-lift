"use client";

import { EditOutlined, EnvironmentOutlined, PlusOutlined, StopOutlined, UndoOutlined } from "@ant-design/icons";
import {
  App,
  Button,
  Card,
  Empty,
  Flex,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Table,
  Tag,
  Typography,
  type MenuProps,
  type TableColumnsType,
} from "antd";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { SITE_NAME_MAX_LENGTH, SITE_STATUS_LABEL, type Site } from "@/reservation/types";
import {
  createSiteAction,
  disableSiteAction,
  enableSiteAction,
  updateSiteAction,
  type SiteActionResult,
} from "./actions";
import { CardList, ListCard, MoreMenu, ResponsiveList } from "../card-list/card-list";
import cardStyles from "../card-list/card-list.module.css";
import { LIST_PAGE_SIZE } from "../card-list/paging";
import { siteActions, type SiteAction } from "./site-actions";

/** 列表的一列：廠區，加上未除役的自走車的出廠序號（停用的確認框要列出）和已除役的自走車台數 */
export type SiteRow = Site & { activeSerialNumbers: string[]; retired: number };

type Editing = { mode: "create" } | { mode: "edit"; site: SiteRow } | null;

function SiteForm({
  editing,
  onCancel,
  onSaved,
}: {
  editing: NonNullable<Editing>;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<{ name: string }>();
  const [pending, startTransition] = useTransition();
  const isEdit = editing.mode === "edit";

  const submit = ({ name }: { name: string }) =>
    startTransition(async () => {
      const result: SiteActionResult = isEdit
        ? await updateSiteAction(editing.site.id, { name })
        : await createSiteAction({ name });
      if (!result.ok) {
        // 名稱的問題顯示在欄位下方；其他錯誤用提示訊息
        if (result.error.code === "site_name_taken" || result.error.code === "invalid_input") {
          form.setFields([{ name: "name", errors: [result.error.message] }]);
        } else {
          message.error(result.error.message);
        }
        return;
      }
      message.success(isEdit ? "已儲存" : "已新增廠區");
      onSaved();
    });

  return (
    <Form
      form={form}
      layout="vertical"
      initialValues={{ name: isEdit ? editing.site.name : "" }}
      onFinish={submit}
      disabled={pending}
      style={{ marginTop: 20 }}
    >
      <Form.Item
        name="name"
        label="名稱"
        extra={isEdit ? "改名後，過去的預約也會顯示新名稱" : undefined}
        rules={[{ required: true, whitespace: true, message: "請輸入廠區名稱" }]}
      >
        <Input maxLength={SITE_NAME_MAX_LENGTH} showCount placeholder="例如 北區廠房" autoFocus />
      </Form.Item>
      <Flex justify="flex-end" gap={8}>
        <Button onClick={onCancel}>取消</Button>
        <Button type="primary" htmlType="submit" loading={pending}>
          {isEdit ? "儲存" : "新增"}
        </Button>
      </Flex>
    </Form>
  );
}

/** 各個操作的文字和圖示；電腦版的按鈕和手機的「⋯」選單共用 */
const ACTION: Record<SiteAction, { label: string; icon: ReactNode; danger?: boolean }> = {
  edit: { label: "編輯", icon: <EditOutlined /> },
  disable: { label: "停用", icon: <StopOutlined />, danger: true },
  enable: { label: "重新啟用", icon: <UndoOutlined /> },
};

/** 廠區名稱。直接回傳元素、不包成元件：表格的 ellipsis 要從元素的文字產生滑鼠停留時的完整名稱 */
function siteName(site: SiteRow) {
  return (
    <Typography.Text strong type={site.status === "disabled" ? "secondary" : undefined} style={{ fontSize: "inherit" }}>
      {site.name}
    </Typography.Text>
  );
}

function SiteStatusTag({ site }: { site: SiteRow }) {
  return (
    <Tag color={site.status === "active" ? "success" : "default"} variant="filled">
      {SITE_STATUS_LABEL[site.status]}
    </Tag>
  );
}

/** 未除役的自走車台數，有已除役的車時一併寫出；都沒有時是「—」 */
function LiftCount({ site }: { site: SiteRow }) {
  const active = site.activeSerialNumbers.length;
  if (active === 0 && site.retired === 0) return <Typography.Text type="secondary">—</Typography.Text>;
  return (
    <span>
      {active} 台
      {site.retired > 0 && <Typography.Text type="secondary">（另有 {site.retired} 台已除役）</Typography.Text>}
    </span>
  );
}

/** 手機的廠區卡片：第一行名稱、狀態標籤和「⋯」，第二行自走車台數 */
function SiteCard({ site, busy, onAction }: { site: SiteRow; busy: boolean; onAction: (action: SiteAction) => void }) {
  const items: MenuProps["items"] = siteActions(site).actions.map((a) => ({ key: a, ...ACTION[a] }));
  return (
    <ListCard
      title={
        <div className={cardStyles.cardTitle}>
          {siteName(site)}
        </div>
      }
      tag={<SiteStatusTag site={site} />}
      more={<MoreMenu name={site.name} items={items} onSelect={(key) => onAction(key as SiteAction)} loading={busy} />}
    >
      <div>
        <Typography.Text type="secondary">自走車</Typography.Text> <LiftCount site={site} />
      </div>
    </ListCard>
  );
}

export function SitesTable({ sites }: { sites: SiteRow[] }) {
  const { message, modal } = App.useApp();
  const router = useRouter();
  const [editing, setEditing] = useState<Editing>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [openCount, setOpenCount] = useState(0);
  // 表格和手機的卡片清單共用同一個頁碼
  const [page, setPage] = useState(1);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [, startTransition] = useTransition();

  const openDialog = (next: NonNullable<Editing>) => {
    setEditing(next);
    setOpenCount((n) => n + 1);
    setDialogOpen(true);
  };

  const toggle = (site: SiteRow) => {
    setBusyId(site.id);
    startTransition(async () => {
      const result = site.status === "active" ? await disableSiteAction(site.id) : await enableSiteAction(site.id);
      setBusyId(null);
      if (!result.ok) {
        message.error({ content: result.error.message, duration: 6 });
        return;
      }
      message.success(site.status === "active" ? `已停用 ${site.name}` : `已重新啟用 ${site.name}`);
      router.refresh();
    });
  };

  /** 執行操作；停用要先確認過才呼叫 */
  const runAction = (site: SiteRow, action: SiteAction) => {
    if (action === "edit") openDialog({ mode: "edit", site });
    else toggle(site);
  };

  // 手機「⋯」選單的操作：停用先跳出畫面中央的確認對話框，內容跟電腦版的小確認框相同
  const selectFromMenu = (site: SiteRow, action: SiteAction) => {
    const confirm = action === "disable" ? siteActions(site).disableConfirm : null;
    if (!confirm) {
      runAction(site, action);
      return;
    }
    // 還有自走車：只說明原因，只有「知道了」，不停用；按下去重新抓資料，台數過時（車已移走）時下次就能停用
    if (confirm.blocked) {
      modal.info({
        centered: true,
        title: confirm.title,
        content: confirm.description,
        okText: confirm.okText,
        onOk: () => router.refresh(),
      });
      return;
    }
    modal.confirm({
      centered: true,
      title: confirm.title,
      content: confirm.description,
      okText: confirm.okText,
      okButtonProps: { danger: confirm.danger },
      cancelText: "取消",
      onOk: () => runAction(site, action),
    });
  };

  // 沒有廠區時的提示；表格和卡片清單共用
  const empty = (
    <Empty
      image={<EnvironmentOutlined style={{ fontSize: 40, color: "#cbd5e1" }} />}
      styles={{ image: { height: 48 } }}
      description="還沒有廠區；新增自走車前要先建立廠區"
    >
      <Button type="primary" icon={<PlusOutlined />} onClick={() => openDialog({ mode: "create" })}>
        新增第一個廠區
      </Button>
    </Empty>
  );

  const columns: TableColumnsType<SiteRow> = [
    {
      title: "名稱",
      dataIndex: "name",
      ellipsis: true,
      render: (_, site) => siteName(site),
    },
    {
      title: "狀態",
      dataIndex: "status",
      width: 110,
      render: (_, site) => <SiteStatusTag site={site} />,
    },
    {
      title: "自走車",
      key: "lifts",
      width: 180,
      render: (_, site) => <LiftCount site={site} />,
    },
    {
      title: "",
      key: "actions",
      width: 190,
      align: "right",
      fixed: "right",
      render: (_, site) => {
        const { actions, disableConfirm } = siteActions(site);
        return (
          <Space size={4}>
            {actions.map((action) => {
              const { label, icon, danger } = ACTION[action];
              // 停用要先在按鈕旁的小確認框確認，不直接執行
              const confirm = action === "disable" ? disableConfirm : null;
              const button = (
                <Button
                  key={action}
                  type="text"
                  size="small"
                  danger={danger}
                  icon={icon}
                  loading={action !== "edit" && busyId === site.id}
                  onClick={confirm ? undefined : () => runAction(site, action)}
                >
                  {label}
                </Button>
              );
              if (!confirm) return button;
              return (
                <Popconfirm
                  key={action}
                  title={confirm.title}
                  description={confirm.description}
                  okText={confirm.okText}
                  okButtonProps={{ danger: confirm.danger }}
                  // 還有自走車時只有「知道了」：按下去關掉確認框、重新抓資料，不停用
                  showCancel={!confirm.blocked}
                  cancelText="取消"
                  onConfirm={confirm.blocked ? () => router.refresh() : () => runAction(site, action)}
                >
                  {button}
                </Popconfirm>
              );
            })}
          </Space>
        );
      },
    },
  ];

  return (
    <Flex vertical gap={20}>
      <Flex align="flex-end" justify="space-between" wrap gap={16}>
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            廠區
          </Typography.Title>
          <Typography.Text type="secondary">廠區不能刪除，只能停用</Typography.Text>
        </div>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openDialog({ mode: "create" })}>
          新增廠區
        </Button>
      </Flex>

      <Card variant="borderless" styles={{ body: { padding: 0 } }}>
        <ResponsiveList
          cards={
            <CardList
              items={sites}
              page={page}
              onPageChange={setPage}
              empty={empty}
              renderCard={(site) => (
                <SiteCard
                  key={site.id}
                  site={site}
                  busy={busyId === site.id}
                  onAction={(action) => selectFromMenu(site, action)}
                />
              )}
            />
          }
          table={
            <Table<SiteRow>
              rowKey="id"
              columns={columns}
              dataSource={sites}
              pagination={{ current: page, pageSize: LIST_PAGE_SIZE, hideOnSinglePage: true, showSizeChanger: false, onChange: setPage }}
              scroll={{ x: 640 }}
              locale={{ emptyText: empty }}
            />
          }
        />
      </Card>

      <Modal
        title={editing?.mode === "edit" ? `編輯廠區 ${editing.site.name}` : "新增廠區"}
        open={dialogOpen}
        onCancel={() => setDialogOpen(false)}
        footer={null}
        destroyOnHidden
      >
        {editing && (
          <SiteForm
            key={openCount}
            editing={editing}
            onCancel={() => setDialogOpen(false)}
            onSaved={() => {
              setDialogOpen(false);
              router.refresh();
            }}
          />
        )}
      </Modal>
    </Flex>
  );
}
