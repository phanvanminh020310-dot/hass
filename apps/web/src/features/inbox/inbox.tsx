"use client";
import { Button, DataSkeleton, EmptyState, ErrorState, PageHeader } from "@hass/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck, Inbox } from "lucide-react";
import { useRouter } from "next/navigation";
import { apiFetch, getToken } from "../../lib/api";
import { slugForDoctype } from "../../lib/types";

interface NotificationItem {
  id: string; type: string; title: string; body: string;
  doctype: string | null; documentId: string | null; documentName: string | null;
  readAt: string | null; createdAt: string;
}

const TYPE_LABEL: Record<string, string> = {
  assignment: "Giao việc", mention: "Được nhắc",
};

/** Chuông thông báo ở topbar: badge số chưa đọc thật từ API (M10-X1). */
export function NotificationBell() {
  const router = useRouter();
  const query = useQuery({
    queryKey: ["notifications", "unread-count"],
    enabled: typeof window !== "undefined" && !!getToken(),
    refetchInterval: 30_000,
    queryFn: async () =>
      (await apiFetch<{ unreadCount: number }>("/api/notifications/unread-count")).data,
  });
  const count = query.data?.unreadCount ?? 0;
  return (
    <Button
      variant="ghost" size="sm" className="relative"
      aria-label={count > 0 ? `Hộp thư, ${count} thông báo chưa đọc` : "Hộp thư"}
      onClick={() => router.push("/app/inbox")}
    >
      <Bell className="size-4" />
      {count > 0 ? (
        <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold text-white">
          {count > 99 ? "99+" : count}
        </span>
      ) : null}
    </Button>
  );
}

/** Trang hộp thư: danh sách notification thật, 4 trạng thái (§5). */
export function InboxPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["notifications", "list"],
    queryFn: async () =>
      (await apiFetch<{ items: NotificationItem[]; unreadCount: number }>(
        "/api/notifications?limit=100")).data,
  });
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["notifications"] });
  };
  const markRead = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/notifications/${id}/read`, { method: "POST", body: "{}" }),
    onSuccess: invalidate,
  });
  const markAll = useMutation({
    mutationFn: () => apiFetch("/api/notifications/read-all", { method: "POST", body: "{}" }),
    onSuccess: invalidate,
  });

  const open = (item: NotificationItem) => {
    if (!item.readAt) markRead.mutate(item.id);
    if (item.doctype && item.documentId) {
      router.push(`/app/${slugForDoctype(item.doctype)}/${item.documentId}`);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl">
      <PageHeader
        title="Hộp thư"
        description={query.data
          ? `${query.data.unreadCount} thông báo chưa đọc`
          : "Thông báo giao việc và nhắc tên"}
        actions={
          <Button
            variant="outline" size="sm"
            disabled={!query.data || query.data.unreadCount === 0 || markAll.isPending}
            onClick={() => markAll.mutate()}
          >
            <CheckCheck className="size-4" /> Đánh dấu tất cả đã đọc
          </Button>
        }
      />
      <div className="px-4 py-4">
      {query.isPending ? <DataSkeleton rows={6} /> : null}
      {query.isError ? (
        <ErrorState
          message="Không tải được hộp thư. Kiểm tra kết nối tới máy chủ API."
          onRetry={() => void query.refetch()}
        />
      ) : null}
      {query.data && query.data.items.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title="Chưa có thông báo nào. Giao việc hoặc nhắc tên bạn trong bình luận sẽ hiện ở đây."
        />
      ) : null}
      {query.data && query.data.items.length > 0 ? (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {query.data.items.map((item) => (
            <li key={item.id}>
              <Button
                variant="ghost"
                className="h-auto w-full justify-start gap-3 rounded-none px-4 py-3 text-left"
                onClick={() => open(item)}
              >
                <span
                  aria-hidden
                  className={`size-2 shrink-0 rounded-full ${item.readAt ? "bg-border" : "bg-accent"}`}
                />
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-[13px] ${item.readAt ? "text-muted-foreground" : "font-medium"}`}>
                    {item.title}
                  </span>
                  {item.body ? (
                    <span className="block truncate text-[12px] text-muted-foreground">{item.body}</span>
                  ) : null}
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {TYPE_LABEL[item.type] ?? item.type} ·{" "}
                  {new Date(item.createdAt).toLocaleString("vi-VN")}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      </div>
    </div>
  );
}
