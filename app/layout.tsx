import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "website-audit-agent — Website Audits with Human Approval",
  description:
    "Paste a business URL, audit speed, SEO, mobile and contactability, draft outreach, and approve it yourself. Nothing is ever sent by the app.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
