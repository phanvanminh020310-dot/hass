"use client";
import { CommandPalette, ShortcutHelp, type PaletteItem } from "@hass/ui";
import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { NAV_GROUPS } from "./shell";

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

export function Palette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    const openPalette = () => setOpen(true);
    window.addEventListener("hass:open-palette", openPalette);
    let gPending = false;
    let gTimer: ReturnType<typeof setTimeout> | undefined;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
        return;
      }
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (gPending) {
        gPending = false;
        if (e.key.toLowerCase() === "a") router.push("/app/asset");
        if (e.key.toLowerCase() === "t") router.push("/app/task");
        return;
      }
      switch (e.key) {
        case "/":
          e.preventDefault();
          setOpen(true);
          break;
        case "?":
          setHelpOpen(true);
          break;
        case "c":
          router.push("/app/task/new");
          break;
        case "g":
          gPending = true;
          gTimer = setTimeout(() => (gPending = false), 800);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("hass:open-palette", openPalette);
      window.removeEventListener("keydown", onKey);
      if (gTimer) clearTimeout(gTimer);
    };
  }, [router]);

  const items: PaletteItem[] = [
    ...NAV_GROUPS.flatMap((g) =>
      g.items.map((i) => ({
        id: `nav:${i.href}`,
        label: i.label,
        group: "Điều hướng",
        icon: i.icon,
        ...(i.shortcut ? { shortcut: i.shortcut } : {}),
        onSelect: () => router.push(i.href),
      })),
    ),
    { id: "create:task", label: "Tạo Công việc", group: "Tạo mới", icon: Plus, shortcut: "C", onSelect: () => router.push("/app/task/new") },
    { id: "help:shortcuts", label: "Xem phím tắt", group: "Hành động", shortcut: "?", onSelect: () => setHelpOpen(true) },
  ];

  return (
    <>
      <CommandPalette open={open} onOpenChange={setOpen} items={items} />
      <ShortcutHelp open={helpOpen} onOpenChange={setHelpOpen} />
    </>
  );
}
