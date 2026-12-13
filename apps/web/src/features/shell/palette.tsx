"use client";
import { CommandPalette, ShortcutHelp, type PaletteItem } from "@hass/ui";
import { FileSearch, Plus, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../lib/api";
import { slugForDoctype } from "../../lib/types";
import { NAV_GROUPS } from "./shell";

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

interface SearchHit {
  doctype: string; id: string; name: string; title: string; keywords: string;
}

export function Palette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Global search thật (M10-T03/X2): gõ ≥2 ký tự, debounce 250ms, quyền ở server.
  const onQueryChange = (query: string) => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    if (query.trim().length < 2) {
      setHits([]);
      return;
    }
    searchTimer.current = setTimeout(() => {
      void apiFetch<SearchHit[]>(`/api/search?q=${encodeURIComponent(query.trim())}&limit=8`)
        .then((res) => setHits(res.data))
        .catch(() => setHits([]));
    }, 250);
  };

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
    ...hits.map((hit) => ({
      id: `record:${hit.doctype}:${hit.id}`,
      label: `${hit.title} · ${hit.name}`,
      group: "Bản ghi",
      icon: FileSearch,
      keywords: hit.keywords,
      onSelect: () => router.push(`/app/${slugForDoctype(hit.doctype)}/${hit.id}`),
    })),
    { id: "create:task", label: "Tạo Công việc", group: "Tạo mới", icon: Plus, shortcut: "C", onSelect: () => router.push("/app/task/new") },
    { id: "ai:ask", label: "Hỏi AI", group: "Hành động", icon: Sparkles, onSelect: () => router.push("/app/ai") },
    { id: "help:shortcuts", label: "Xem phím tắt", group: "Hành động", shortcut: "?", onSelect: () => setHelpOpen(true) },
  ];

  return (
    <>
      <CommandPalette open={open} onOpenChange={setOpen} items={items} onQueryChange={onQueryChange} />
      <ShortcutHelp open={helpOpen} onOpenChange={setHelpOpen} />
    </>
  );
}
