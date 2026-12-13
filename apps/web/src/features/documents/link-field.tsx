"use client";
import { Input } from "@hass/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "../../lib/api";

interface LinkOption { value: string; label: string; id: string }

export function LinkField({ doctype, value, disabled, label, onChange }: {
  doctype: string; value: string; disabled: boolean; label: string;
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const options = useQuery({
    queryKey: ["link", doctype, search],
    enabled: open && !disabled && !!doctype,
    queryFn: async () =>
      (await apiFetch<LinkOption[]>(`/api/link/${encodeURIComponent(doctype)}?search=${encodeURIComponent(search)}`)).data,
  });
  return (
    <div className="relative">
      <Input
        aria-label={label}
        disabled={disabled}
        readOnly={disabled}
        value={open ? search : value}
        placeholder={`Chọn ${label.toLowerCase()}…`}
        onFocus={() => { setSearch(value); setOpen(true); }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => setSearch(e.target.value)}
      />
      {open && !disabled && (
        <ul aria-label={`Gợi ý ${label}`} className="absolute z-30 mt-1 max-h-56 w-full overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-popover">
          {(options.data ?? []).map((option) => (
            <li key={option.id}>
              <button
                type="button"
                className="flex h-7 w-full items-center rounded-md px-2 text-left text-[13px] hover:bg-accent-soft"
                onMouseDown={(e) => { e.preventDefault(); onChange(option.value); setOpen(false); }}
              >
                {option.label}
              </button>
            </li>
          ))}
          {options.isSuccess && options.data.length === 0 && (
            <li className="px-2 py-2 text-muted-foreground">Không có kết quả phù hợp.</li>
          )}
          {options.isError && <li className="px-2 py-2 text-danger">Không tải được gợi ý.</li>}
        </ul>
      )}
    </div>
  );
}
