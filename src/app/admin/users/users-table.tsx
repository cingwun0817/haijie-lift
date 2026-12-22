"use client";

import { CheckCircleOutlined, EditOutlined, StopOutlined, LinkOutlined, PhoneOutlined, SearchOutlined } from "@ant-design/icons";
import {
  App,
  Button,
  Card,
  Divider,
  Empty,
  Flex,
  Form,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  Typography,
  type TableColumnsType,
} from "antd";
import { usePathname, useRouter } from "next/navigation";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { formatShortRangeLabel, formatTaipeiDateTime } from "@/lib/taipei-time";
import { normalizePhone, PHONE_EXAMPLE, PHONE_FORMAT_MESSAGE } from "@/reservation/phone";
import {
  ROLES,
  TRADE_LABEL,
  USER_NAME_MAX_LENGTH,
  type ReservationDayCount,
  type Role,
  type Trade,
  type User,
  type UserStatus,
} from "@/reservation/types";
import { USER_ROLE, USER_STATUS, USER_STATUS_ORDER } from "../../user-status";
import { TRADE_OPTIONS } from "./trade-options";
import { CardList, ListCard, MoreMenu, ResponsiveList } from "../card-list/card-list";
import cardStyles from "../card-list/card-list.module.css";
import { LIST_PAGE_SIZE } from "../card-list/paging";
import { CANNOT_MANAGE_HINT, userMenuItems, userRowActions, type RowActionSlot } from "./row-actions";
import { roleCellView, roleChangeConfirm } from "./role-change";
import { activateUserAction, changeUserRoleAction, disableUserAction, updateUserAction } from "./actions";
import { USER_COLUMN_WIDTH, USER_TABLE_SCROLL_X, userDetails } from "./table-layout";
import styles from "./users.module.css";

/**
 * 列表的一列：使用者，加上目前的操作者能不能處理他、能不能調整他的角色、是不是操作者本人，
 * 以及他的預約天數（本月和累計，照有效天數算，每台車各自算）
 */
export type UserRow = User & {
  canManage: boolean;
  canAssignRole: boolean;
  isSelf: boolean;
  reservationDays: ReservationDayCount;
};

/** 操作欄：按鈕間距和啟用、停用位置的寬度（放得下「重新啟用」） */
const ACTION_GAP = 12;
const ACTIVATE_SLOT_WIDTH = 104;
const DISABLE_SLOT_WIDTH = 72;
const DIVIDER_WIDTH = 1;


type Filter = UserStatus | "all";
type UserFormValues = { name: string; note?: string; phone?: string; trade?: Trade | null };

/** 電話和工種出現之前加入的使用者沒有這兩項，會在點選單時被引導補填 */
function Missing() {
  return (
    <Tooltip title="使用者點選單時會被引導補填">
      <Tag color="orange" variant="filled" style={{ marginInlineEnd: 0 }}>
        未填
      </Tag>
    </Tooltip>
  );
}


/** 名字欄：LINE 綁定和加入時間不放在表格（#147），滑過名字時顯示 */
function NameCell({ user }: { user: User }) {
  return (
    <Tooltip
      placement="topLeft"
      title={
        <Flex vertical gap={2}>
          <Typography.Text strong style={{ color: "inherit" }}>
            {user.name}
          </Typography.Text>
          {userDetails(user).map((d) => (
            <span key={d.label}>
              {d.label}：{d.value}
            </span>
          ))}
        </Flex>
      }
    >
      <Typography.Text strong>{user.name}</Typography.Text>
    </Tooltip>
  );
}

function withId(ids: ReadonlySet<number>, id: number): ReadonlySet<number> {
  return new Set(ids).add(id);
}

function withoutId(ids: ReadonlySet<number>, id: number): ReadonlySet<number> {
  return new Set([...ids].filter((i) => i !== id));
}

function StatusTag({ status }: { status: UserStatus }) {
  return (
    <Tag color={USER_STATUS[status].color} variant="filled">
      {USER_STATUS[status].label}
    </Tag>
  );
}

function Phone({ phone }: { phone: string | null }) {
  if (!phone) return <Missing />;
  return (
    <Typography.Text copyable={{ text: phone }} style={{ whiteSpace: "nowrap" }}>
      {phone}
    </Typography.Text>
  );
}

/** 預約天數：本月／累計 */
function ReservationDays({ days }: { days: ReservationDayCount }) {
  return (
    <Typography.Text style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
      {days.thisMonth}
      <Typography.Text type="secondary"> ／ {days.total}</Typography.Text>
    </Typography.Text>
  );
}

function RoleTag({ role }: { role: Role }) {
  return (
    <Tag color={USER_ROLE[role].color} variant="filled" style={{ marginInlineEnd: 0 }}>
      {USER_ROLE[role].label}
    </Tag>
  );
}

function RoleCell({
  user,
  pendingRole,
  onChange,
  saving,
}: {
  user: UserRow;
  pendingRole: Role | null;
  onChange: (role: Role) => void;
  saving: boolean;
}) {
  if (!user.canAssignRole) return <RoleTag role={user.role} />;
  const view = roleCellView(user.role, pendingRole);
  return (
    <Space size={6} wrap>
      <Select<Role>
        size="small"
        value={view.value}
        loading={saving}
        disabled={saving}
        onChange={onChange}
        popupMatchSelectWidth={false}
        aria-label={`${user.name} 的角色`}
        style={{ width: 116 }}
        options={ROLES.map((r) => ({ value: r, label: <RoleTag role={r} /> }))}
      />
      {view.pending && (
        <Tag color="gold" variant="filled" style={{ marginInlineEnd: 0 }}>
          待確認
        </Tag>
      )}
    </Space>
  );
}

function EditUserForm({ user, onCancel, onSaved }: { user: User; onCancel: () => void; onSaved: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<UserFormValues>();
  const [saving, startSaving] = useTransition();

  const submit = (values: UserFormValues) =>
    startSaving(async () => {
      const result = await updateUserAction(user.id, {
        name: values.name,
        note: values.note ?? "",
        phone: values.phone ?? "",
        trade: values.trade ?? null,
      });
      if (!result.ok) {
        if (result.error.code === "invalid_input") {
          // 依錯誤訊息標在對應的欄位上
          const field = result.error.message.startsWith("電話") ? "phone" : result.error.message.includes("工種") ? "trade" : "name";
          form.setFields([{ name: field, errors: [result.error.message] }]);
        } else {
          message.error(result.error.message);
        }
        return;
      }
      message.success("已儲存");
      onSaved();
    });

  return (
    <Form<UserFormValues>
      form={form}
      layout="vertical"
      initialValues={{ name: user.name, note: user.note, phone: user.phone ?? "", trade: user.trade }}
      onFinish={submit}
      disabled={saving}
      style={{ marginTop: 20 }}
    >
      <Form.Item
        name="name"
        label="名字"
        rules={[
          { required: true, whitespace: true, message: "請輸入名字" },
          { max: USER_NAME_MAX_LENGTH, message: `名字最多 ${USER_NAME_MAX_LENGTH} 個字` },
        ]}
      >
        <Input maxLength={USER_NAME_MAX_LENGTH} showCount placeholder="例如 王小明" />
      </Form.Item>
      <Flex gap={12} wrap>
        <Form.Item
          name="phone"
          label="電話"
          style={{ flex: "1 1 180px" }}
          rules={[
            {
              validator: (_, value?: string) =>
                !value?.trim() || normalizePhone(value) ? Promise.resolve() : Promise.reject(new Error(PHONE_FORMAT_MESSAGE)),
            },
          ]}
        >
          <Input prefix={<PhoneOutlined />} inputMode="tel" placeholder={`例如 ${PHONE_EXAMPLE}`} allowClear />
        </Form.Item>
        <Form.Item name="trade" label="工種" style={{ flex: "1 1 140px" }}>
          <Select<Trade> options={TRADE_OPTIONS} placeholder="選擇工種" allowClear />
        </Form.Item>
      </Flex>
      <Form.Item name="note" label="備註">
        <Input.TextArea rows={3} placeholder="選填，例如所屬班別" />
      </Form.Item>
      <Form.Item label="LINE 綁定" extra="LINE 綁定由使用者加入時建立，不能修改">
        <Input value={user.lineUserId} disabled prefix={<LinkOutlined />} />
      </Form.Item>
      <Form.Item label="加入時間">
        <Typography.Text type="secondary">{formatTaipeiDateTime(user.createdAt)}</Typography.Text>
      </Form.Item>
      <Flex justify="flex-end" gap={8}>
        <Button onClick={onCancel} disabled={false}>
          取消
        </Button>
        <Button type="primary" htmlType="submit" loading={saving}>
          儲存
        </Button>
      </Flex>
    </Form>
  );
}

/**
 * 一列的操作按鈕，依 userRowActions 的順序排列。啟用和停用各佔固定寬度，沒有停用的列在右邊留同樣寬的空白，
 * 不同狀態的列「編輯」都對齊在同一個位置（#58）。
 */
function RowActions({
  user,
  activating,
  disabling,
  onActivate,
  onDisable,
  onEdit,
}: {
  user: UserRow;
  activating: boolean;
  disabling: boolean;
  onActivate: () => void;
  onDisable: () => void;
  onEdit: () => void;
}) {
  const { slots, activateConfirm, disableConfirm } = userRowActions(user);
  const render = (slot: RowActionSlot) => {
    switch (slot) {
      case "activate":
        return (
          activateConfirm && (
            <div key={slot} style={{ width: ACTIVATE_SLOT_WIDTH, textAlign: "right" }}>
              <Popconfirm
                title={activateConfirm.title}
                description={activateConfirm.description}
                okText={activateConfirm.okText}
                cancelText="取消"
                onConfirm={onActivate}
              >
                <Button type="primary" ghost size="small" icon={<CheckCircleOutlined />} loading={activating}>
                  {activateConfirm.label}
                </Button>
              </Popconfirm>
            </div>
          )
        );
      case "edit":
        return (
          <Button key={slot} type="text" size="small" icon={<EditOutlined />} onClick={onEdit}>
            編輯
          </Button>
        );
      case "divider":
        return <Divider key={slot} orientation="vertical" style={{ margin: 0 }} />;
      case "disable":
        return (
          disableConfirm && (
            <div key={slot} style={{ width: DISABLE_SLOT_WIDTH }}>
              <Popconfirm
                title={disableConfirm.title}
                description={disableConfirm.description}
                okText={disableConfirm.okText}
                okButtonProps={{ danger: disableConfirm.danger }}
                cancelText="取消"
                onConfirm={onDisable}
              >
                <Button danger type="text" size="small" icon={<StopOutlined />} loading={disabling}>
                  停用
                </Button>
              </Popconfirm>
            </div>
          )
        );
    }
  };
  return (
    <Flex justify="flex-end" align="center" gap={ACTION_GAP}>
      {slots.map(render)}
      {!slots.includes("disable") && <div style={{ width: DIVIDER_WIDTH + ACTION_GAP + DISABLE_SLOT_WIDTH }} />}
    </Flex>
  );
}

function CardField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.field}>
      <Typography.Text type="secondary">{label}</Typography.Text>
      {children}
    </div>
  );
}

/** 手機的使用者卡片：第一行名字、狀態標籤和「⋯」，往下是角色、電話、工種、預約天數，有備註才顯示備註 */
function UserCard({
  user,
  roleCell,
  busy,
  onSelect,
}: {
  user: UserRow;
  roleCell: ReactNode;
  busy: boolean;
  onSelect: (key: string) => void;
}) {
  return (
    <ListCard
      title={<div className={cardStyles.cardTitle}>{user.name}</div>}
      tag={<StatusTag status={user.status} />}
      more={<MoreMenu name={user.name} items={userMenuItems(user)} onSelect={onSelect} loading={busy} />}
    >
      <CardField label="角色">{roleCell}</CardField>
      <CardField label="電話">
        <Phone phone={user.phone} />
      </CardField>
      <CardField label="工種">{user.trade ? TRADE_LABEL[user.trade] : <Missing />}</CardField>
      <CardField label="預約天數（本月／累計）">
        <ReservationDays days={user.reservationDays} />
      </CardField>
      {user.note && <div className={cardStyles.note}>{user.note}</div>}
    </ListCard>
  );
}

export function UsersTable({
  users,
  counts,
  status,
  today,
}: {
  users: UserRow[];
  counts: Record<UserStatus, number>;
  status: Filter;
  /** 台灣時間的今天（YYYY-MM-DD），由伺服器傳入，避免瀏覽器時區不同 */
  today: string;
}) {
  const { message, modal } = App.useApp();
  const router = useRouter();
  const pathname = usePathname();
  const [roleSavingId, setRoleSavingId] = useState<number | null>(null);
  const [savingRole, startSavingRole] = useTransition();
  // 選了新角色、確認框還開著時，那一列要改成的角色
  const [pendingRole, setPendingRole] = useState<{ userId: number; role: Role } | null>(null);
  // 關閉時保留 editing，讓對話框的關閉動畫期間內容不會消失
  const [editing, setEditing] = useState<User | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [filtering, startFiltering] = useTransition();
  // 啟用、停用處理中的人；可能同時處理好幾位，各自記錄，一位完成時不會清掉別人的
  const [activatingIds, setActivatingIds] = useState<ReadonlySet<number>>(new Set());
  const [disablingIds, setDisablingIds] = useState<ReadonlySet<number>>(new Set());
  // 表格和手機的卡片清單共用同一個頁碼；狀態篩選改變時（包含按上一頁回來）回到第 1 頁
  const [page, setPage] = useState(1);
  const [pageStatus, setPageStatus] = useState(status);
  if (pageStatus !== status) {
    setPageStatus(status);
    setPage(1);
  }
  const total = counts.pending + counts.active + counts.disabled;

  const visible = useMemo(() => {
    const k = keyword.trim().toLowerCase();
    const matched = k
      ? users.filter((u) => [u.name, u.note, u.phone ?? ""].some((v) => v.toLowerCase().includes(k)))
      : users;
    // 待啟用的排最前面，同狀態內新加入的在前
    return [...matched].sort(
      (a, b) =>
        USER_STATUS_ORDER.indexOf(a.status) - USER_STATUS_ORDER.indexOf(b.status) ||
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
  }, [users, keyword]);

  const openEdit = (user: User) => {
    setEditing(user);
    setEditOpen(true);
  };

  const changeFilter = (next: Filter) =>
    startFiltering(() => router.push(next === "all" ? pathname : `${pathname}?status=${next}`));

  const activate = async (user: User) => {
    setActivatingIds((ids) => withId(ids, user.id));
    try {
      const result = await activateUserAction(user.id);
      if (!result.ok) {
        message.error(result.error.message);
      } else if (result.notified) {
        message.success(`已啟用 ${user.name}，並推播通知他`);
      } else {
        message.warning(`已啟用 ${user.name}，但推播通知沒有送出`);
      }
      router.refresh();
    } finally {
      setActivatingIds((ids) => withoutId(ids, user.id));
    }
  };

  const disable = async (user: User) => {
    setDisablingIds((ids) => withId(ids, user.id));
    try {
      const result = await disableUserAction(user.id);
      if (!result.ok) {
        message.error(result.error.message);
      } else {
        message.success(`已停用 ${user.name}`);
        // 列出受影響的預約和被取消的日子（今天起；過去的日子保留）
        if (result.cancelled.length > 0) {
          modal.info({
            title: `已停用 ${user.name}，並取消了 ${result.cancelled.length} 筆預約`,
            content: (
              <Flex vertical gap={4} style={{ marginTop: 8 }}>
                <Typography.Text type="secondary">今天起的日子已取消，過去的日子保留；停用不推播通知。</Typography.Text>
                {result.cancelled.map((c) => (
                  <Typography.Text key={c.id}>
                    {c.liftLabel}：取消 {formatShortRangeLabel({ from: c.date, to: c.endDate }, today)}
                  </Typography.Text>
                ))}
              </Flex>
            ),
            okText: "知道了",
          });
        }
      }
      router.refresh();
    } finally {
      setDisablingIds((ids) => withoutId(ids, user.id));
    }
  };

  const changeRole = (user: UserRow, role: Role) => {
    const confirm = roleChangeConfirm(user, role, {
      clearPending: () => setPendingRole(null),
      notifyCancelled: (text) => message.info(text),
      submit: () => {
        setRoleSavingId(user.id);
        // 送出和之後重新整理列表都在同一個 transition 裡，期間那一列的角色選單顯示讀取中
        startSavingRole(async () => {
          const result = await changeUserRoleAction(user.id, role);
          if (!result.ok) message.error(result.error.message);
          else message.success(`已把 ${user.name} 改成${USER_ROLE[role].label}`);
          router.refresh();
        });
      },
    });
    if (!confirm) return;
    // 確認框開著時，那一列的選單顯示新角色並標示待確認
    setPendingRole({ userId: user.id, role });
    modal.confirm(confirm);
  };

  // 連線中斷或伺服器出錯時，手機的確認對話框已經關閉，要另外提示
  const requestFailed = (what: string) => message.error({ content: `${what}時發生錯誤，請重新整理確認狀態後再試`, duration: 6 });

  // 手機「⋯」選單的操作：啟用、停用先跳出畫面中央的確認對話框，內容跟電腦版的小確認框相同
  const selectFromMenu = (user: UserRow, key: string) => {
    const { activateConfirm, disableConfirm } = userRowActions(user);
    if (key === "edit") {
      openEdit(user);
    } else if (key === "activate" && activateConfirm) {
      modal.confirm({
        centered: true,
        title: activateConfirm.title,
        content: activateConfirm.description,
        okText: activateConfirm.okText,
        cancelText: "取消",
        // 不回傳 promise：對話框馬上關閉，處理中的狀態顯示在「⋯」按鈕上
        onOk: () => void activate(user).catch(() => requestFailed(`啟用 ${user.name}`)),
      });
    } else if (key === "disable" && disableConfirm) {
      modal.confirm({
        centered: true,
        title: disableConfirm.title,
        content: disableConfirm.description,
        okText: disableConfirm.okText,
        okButtonProps: { danger: disableConfirm.danger },
        cancelText: "取消",
        onOk: () => void disable(user).catch(() => requestFailed(`停用 ${user.name}`)),
      });
    }
  };

  // 角色選單；表格和卡片共用同一套確認和儲存流程
  const roleCell = (user: UserRow) => (
    <RoleCell
      user={user}
      pendingRole={pendingRole?.userId === user.id ? pendingRole.role : null}
      saving={roleSavingId === user.id && savingRole}
      onChange={(role) => changeRole(user, role)}
    />
  );

  // 沒有使用者時的提示；表格和卡片清單共用
  const empty = (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        total === 0
          ? "還沒有人透過 LINE 加入"
          : keyword
            ? "找不到符合的使用者"
            : `沒有${status === "all" ? "" : USER_STATUS[status].label}的使用者`
      }
    />
  );

  const columns: TableColumnsType<UserRow> = [
    {
      title: "名字",
      dataIndex: "name",
      width: USER_COLUMN_WIDTH.name,
      // 名字太長時截斷；完整名字在滑過時的提示裡
      ellipsis: { showTitle: false },
      render: (_: string, user) => <NameCell user={user} />,
    },
    {
      title: "狀態",
      dataIndex: "status",
      width: USER_COLUMN_WIDTH.status,
      render: (s: UserStatus) => <StatusTag status={s} />,
    },
    {
      title: "角色",
      dataIndex: "role",
      width: USER_COLUMN_WIDTH.role,
      render: (_: Role, user) => roleCell(user),
    },
    {
      title: "電話",
      dataIndex: "phone",
      width: USER_COLUMN_WIDTH.phone,
      render: (phone: string | null) => <Phone phone={phone} />,
    },
    {
      title: "工種",
      dataIndex: "trade",
      width: USER_COLUMN_WIDTH.trade,
      render: (trade: Trade | null) => (trade ? TRADE_LABEL[trade] : <Missing />),
    },
    {
      title: (
        <Tooltip title="每台車各自算天數：同一天預約 2 台算 2 天。照有效天數算：被取消和提早結束釋出的日子不算；本月包含本月還沒到的日期">
          <Flex vertical>
            <span>預約天數</span>
            <Typography.Text type="secondary" style={{ fontSize: 12, fontWeight: "normal" }}>
              本月／累計
            </Typography.Text>
          </Flex>
        </Tooltip>
      ),
      key: "reservationDays",
      width: USER_COLUMN_WIDTH.reservationDays,
      render: (_, user) => <ReservationDays days={user.reservationDays} />,
    },
    {
      title: "備註",
      dataIndex: "note",
      // 彈性欄：不設寬度，內容區比 scroll.x 寬時多出來的寬度都給備註；最小寬度 USER_COLUMN_WIDTH.note 算在 scroll.x 裡
      ellipsis: { showTitle: true },
      render: (note: string) => note || <Typography.Text type="secondary">—</Typography.Text>,
    },
    {
      title: "",
      key: "actions",
      width: USER_COLUMN_WIDTH.actions,
      align: "right",
      // 內容區比表格窄（小於 1440px 的螢幕）時要左右捲動；操作欄固定在右邊，不用捲動就按得到
      fixed: "right",
      render: (_, user) =>
        !user.canManage ? (
          <Tooltip title={CANNOT_MANAGE_HINT}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              無法處理
            </Typography.Text>
          </Tooltip>
        ) : (
          <RowActions
            user={user}
            activating={activatingIds.has(user.id)}
            disabling={disablingIds.has(user.id)}
            onActivate={() => activate(user)}
            onDisable={() => disable(user)}
            onEdit={() => openEdit(user)}
          />
        ),
    },
  ];

  const filterOptions: { value: Filter; label: string }[] = [
    { value: "all", label: `全部 ${total}` },
    ...USER_STATUS_ORDER.map((s) => ({ value: s, label: `${USER_STATUS[s].label} ${counts[s]}` })),
  ];

  return (
    <Flex vertical gap={20}>
      <div>
        <Typography.Title level={3} style={{ margin: 0 }}>
          使用者
        </Typography.Title>
        <Typography.Text type="secondary">啟用後才能預約</Typography.Text>
      </div>

      <Card variant="borderless" styles={{ body: { padding: 0 } }}>
        <Flex wrap gap={12} justify="space-between" align="center" className={styles.filters}>
          <Segmented<Filter>
            value={status}
            options={filterOptions}
            onChange={changeFilter}
            style={{ maxWidth: "100%", overflowX: "auto" }}
          />
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: "#94a3b8" }} />}
            placeholder="搜尋名字、電話或備註"
            value={keyword}
            onChange={(e) => {
              setKeyword(e.target.value);
              setPage(1);
            }}
            style={{ maxWidth: 280 }}
          />
        </Flex>
        <ResponsiveList
          cards={
            <Spin spinning={filtering}>
              <CardList
                items={visible}
                page={page}
                onPageChange={setPage}
                empty={empty}
                renderCard={(user) => (
                  <UserCard
                    key={user.id}
                    user={user}
                    roleCell={roleCell(user)}
                    busy={activatingIds.has(user.id) || disablingIds.has(user.id)}
                    onSelect={(key) => selectFromMenu(user, key)}
                  />
                )}
              />
            </Spin>
          }
          table={
            <Table<UserRow>
              rowKey="id"
              columns={columns}
              dataSource={visible}
              loading={filtering}
              pagination={{ current: page, pageSize: LIST_PAGE_SIZE, hideOnSinglePage: true, showSizeChanger: false, onChange: setPage }}
              scroll={{ x: USER_TABLE_SCROLL_X }}
              locale={{ emptyText: empty }}
            />
          }
        />
      </Card>

      <Modal
        title={editing ? `編輯使用者 ${editing.name}` : ""}
        open={editOpen}
        onCancel={() => setEditOpen(false)}
        footer={null}
        destroyOnHidden
      >
        {/* 每次開啟都重新掛載表單，不殘留上次取消時的輸入和錯誤 */}
        {editing && (
          <EditUserForm
            key={editing.id}
            user={editing}
            onCancel={() => setEditOpen(false)}
            onSaved={() => {
              setEditOpen(false);
              router.refresh();
            }}
          />
        )}
      </Modal>
    </Flex>
  );
}
