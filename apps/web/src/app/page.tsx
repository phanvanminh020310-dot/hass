import { Button } from "@hass/ui";

export default function HomePage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background">
      <div className="flex flex-col items-start gap-3">
        <h1 className="text-[18px] font-semibold tracking-[-0.01em]">Hass ERP</h1>
        <p className="text-muted-foreground">
          Nền tảng M0: Next.js 15, shadcn/ui, token Linear.
        </p>
        <Button>Bắt đầu</Button>
      </div>
    </main>
  );
}
