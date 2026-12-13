import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Autotask Ticket Health & Metrics",
  description: "Daily Action Queue, Keep-Alive Detection, and 30/90-Day Scorecards",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-slate-50 text-slate-900 antialiased">{children}</body>
    </html>
  );
}
