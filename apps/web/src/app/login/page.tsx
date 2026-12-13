"use client";
import { Button, Input, Label } from "@hass/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { apiFetch, setToken, setRefreshToken, ApiClientError } from "../../lib/api";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ token: string; refreshToken: string }>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password, ...(totpCode ? { totpCode } : {}) }),
      });
      setToken(res.data.token);
      setRefreshToken(res.data.refreshToken);
      toast.success("Đăng nhập thành công");
      router.push("/app/task");
    } catch (error) {
      toast.error(error instanceof ApiClientError ? error.message : "Đăng nhập thất bại");
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <form
        className="w-full max-w-[360px] space-y-4 rounded-lg border border-border p-6"
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
      >
        <div>
          <h1 className="text-[18px] font-semibold">Đăng nhập Hass ERP</h1>
          <p className="text-muted-foreground">Dùng tài khoản doanh nghiệp của bạn.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="email">Email</Label>
          <Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="password">Mật khẩu</Label>
          <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="totp">Mã xác thực hai lớp (nếu đã bật)</Label>
          <Input id="totp" inputMode="numeric" autoComplete="one-time-code" value={totpCode} onChange={(e) => setTotpCode(e.target.value)} placeholder="6 số" />
        </div>
        <Button type="submit" className="w-full" disabled={busy}>Đăng nhập</Button>
      </form>
    </main>
  );
}
