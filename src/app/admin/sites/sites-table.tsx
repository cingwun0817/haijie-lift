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
  type TableColumnsType,
} from "antd";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { SITE_NAME_MAX_LENGTH, SITE_STATUS_LABEL, type Site } from "@/reservation/types";
import {
  createSiteAction,
  disableSiteAction,
  enableSiteAction,
  updateSiteAction,
  type SiteActionResult,
} from "./actions";

/** 列表的一列：廠區，加上未除役和已除役的自走車台數 */
export type SiteRow = Site & { lifts: number; retired: number };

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

export function SitesTable({ sites }: { sites: SiteRow[] }) {
  const { message } = App.useApp();
  const router = useRouter();
  const [editing, setEditing] = useState<Editing>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [openCount, setOpenCount] = useState(0);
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

  const columns: TableColumnsType<SiteRow> = [
    {
      title: "名稱",
      dataIndex: "name",
      ellipsis: true,
      render: (name: string, site) => (
        <Typography.Text strong type={site.status === "disabled" ? "secondary" : undefined}>
          {name}
        </Typography.Text>
      ),
    },
    {
      title: "狀態",
      dataIndex: "status",
      width: 110,
      render: (_, site) => (
        <Tag color={site.status === "active" ? "success" : "default"} variant="filled">
          {SITE_STATUS_LABEL[site.status]}
        </Tag>
      ),
    },
    {
      title: "自走車",
      key: "lifts",
      width: 180,
      render: (_, site) =>
        site.lifts === 0 && site.retired === 0 ? (
          <Typography.Text type="secondary">—</Typography.Text>
        ) : (
          <span>
            {site.lifts} 台
            {site.retired > 0 && <Typography.Text type="secondary">（另有 {site.retired} 台已除役）</Typography.Text>}
          </span>
        ),
    },
    {
      title: "",
      key: "actions",
      width: 190,
      align: "right",
      fixed: "right",
      render: (_, site) => (
        <Space size={4}>
          <Button type="text" size="small" icon={<EditOutlined />} onClick={() => openDialog({ mode: "edit", site })}>
            編輯
          </Button>
          {site.status === "active" ? (
            <Popconfirm
              title={`停用 ${site.name}？`}
              description={
                site.lifts > 0
                  ? `這個廠區還有 ${site.lifts} 台未除役的自走車，要先除役或換到別的廠區才能停用。`
                  : "停用後不能再把自走車放進這個廠區，之後可以重新啟用。"
              }
              okText="停用"
              okButtonProps={{ danger: true }}
              cancelText="取消"
              onConfirm={() => toggle(site)}
            >
              <Button type="text" size="small" danger icon={<StopOutlined />} loading={busyId === site.id}>
                停用
              </Button>
            </Popconfirm>
          ) : (
            <Button type="text" size="small" icon={<UndoOutlined />} loading={busyId === site.id} onClick={() => toggle(site)}>
              重新啟用
            </Button>
          )}
        </Space>
      ),
    },
  ];

  return (
    <Flex vertical gap={20}>
      <Flex align="flex-end" justify="space-between" wrap gap={16}>
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            廠區
          </Typography.Title>
          <Typography.Text type="secondary">自走車所在的工地或廠房；廠區不能刪除，只能停用</Typography.Text>
        </div>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openDialog({ mode: "create" })}>
          新增廠區
        </Button>
      </Flex>

      <Card variant="borderless" styles={{ body: { padding: 0 } }}>
        <Table<SiteRow>
          rowKey="id"
          columns={columns}
          dataSource={sites}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          scroll={{ x: 640 }}
          locale={{
            emptyText: (
              <Empty
                image={<EnvironmentOutlined style={{ fontSize: 40, color: "#cbd5e1" }} />}
                styles={{ image: { height: 48 } }}
                description="還沒有廠區；新增自走車前要先建立廠區"
              >
                <Button type="primary" icon={<PlusOutlined />} onClick={() => openDialog({ mode: "create" })}>
                  新增第一個廠區
                </Button>
              </Empty>
            ),
          }}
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
