"use client";
import { Button, ConfirmDialog } from "@hass/ui";
import { useEffect, useState } from "react";

export function ActionBar({ docstatus, permissions, isNew, saving, onSave, onAction }: {
  docstatus: number;
  permissions: Record<string, boolean>;
  isNew: boolean;
  saving: boolean;
  onSave: () => void;
  onAction: (name: "submit" | "cancel" | "amend") => void;
}) {
  const [confirm, setConfirm] = useState<"submit" | "cancel" | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); onSave(); }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && docstatus === 0 && !isNew) {
        e.preventDefault(); setConfirm("submit");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [docstatus, isNew, onSave]);

  return (
    <div className="flex items-center gap-2">
      {(isNew || docstatus === 0 || permissions["can_write"]) && (
        <Button size="sm" variant="outline" disabled={saving} onClick={onSave}>
          {saving ? "Đang lưu…" : "Lưu"}
        </Button>
      )}
      {!isNew && docstatus === 0 && permissions["can_submit"] && (
        <Button size="sm" onClick={() => setConfirm("submit")}>Ghi sổ</Button>
      )}
      {!isNew && docstatus === 1 && permissions["can_cancel"] && (
        <Button size="sm" variant="destructive" onClick={() => setConfirm("cancel")}>Hủy chứng từ</Button>
      )}
      {!isNew && docstatus === 2 && permissions["can_amend"] && (
        <Button size="sm" onClick={() => onAction("amend")}>Sửa đổi</Button>
      )}
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(v) => !v && setConfirm(null)}
        title={confirm === "submit" ? "Ghi sổ chứng từ?" : "Hủy chứng từ?"}
        description={confirm === "submit"
          ? "Sau khi ghi sổ, chỉ sửa được trường cho phép. Kiểm tra kỹ số liệu."
          : "Hủy sẽ ghi bút toán đảo cho mọi sổ cái liên quan."}
        confirmLabel={confirm === "submit" ? "Ghi sổ" : "Hủy chứng từ"}
        destructive={confirm === "cancel"}
        onConfirm={() => confirm && onAction(confirm)}
      />
    </div>
  );
}
