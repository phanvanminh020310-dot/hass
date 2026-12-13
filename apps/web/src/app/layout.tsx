import type { Metadata } from "next";
import { Geist_Mono, Inter } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";
import { Providers } from "../features/shell/providers";
import { Shell } from "../features/shell/shell";

const inter = Inter({ subsets: ["latin", "vietnamese"], variable: "--font-inter" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });

export const metadata: Metadata = {
  title: "Hass ERP",
  description: "Hệ điều hành doanh nghiệp thế hệ mới",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="vi" className={`${inter.variable} ${geistMono.variable}`}>
      <body className="font-sans antialiased">
        <script dangerouslySetInnerHTML={{ __html: "if(localStorage.getItem('hass:theme')==='dark')document.documentElement.classList.add('dark')" }} /><Providers><Shell>{children}</Shell></Providers></body>
    </html>
  );
}
