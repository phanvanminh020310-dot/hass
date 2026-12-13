"use client";
import { X } from "lucide-react";
import * as React from "react";
import { Button } from "./button.js";

export function PeekPanel({
  open, title, onClose, children, footer,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const ref = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab" && ref.current) {
        const focusables = ref.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previouslyFocused?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <aside
      ref={ref}
      tabIndex={-1}
      role="complementary"
      aria-label={`Xem nhanh ${title}`}
      className="fixed inset-y-0 right-0 z-40 flex w-[min(420px,94vw)] flex-col border-l border-border bg-background shadow-popover outline-none duration-220 animate-in slide-in-from-right motion-reduce:animate-none"
      style={{ animationDuration: "220ms", animationTimingFunction: "cubic-bezier(.16,1,.3,1)" }}
    >
      <div className="flex h-12 items-center justify-between gap-2 border-b border-border px-4">
        <h2 className="truncate text-[15px] font-semibold">{title}</h2>
        <Button variant="ghost" size="icon" className="size-7" aria-label="Đóng xem nhanh" onClick={onClose}>
          <X className="size-4" />
        </Button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-3">{children}</div>
      {footer ? <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">{footer}</div> : null}
    </aside>
  );
}
