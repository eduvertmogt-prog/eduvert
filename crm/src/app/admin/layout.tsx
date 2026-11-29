import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Inter } from "next/font/google";

// CRM-scoped Inter. The root layout's Inter serves the public site and stays as it is. latin-ext carries the rupee sign
// (U+20B9), so amounts do not swap in late. Weight 500 is used for meta text and labels.
const crmFace = Inter({
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600"],
  display: "swap",
  variable: "--font-crm-face",
});

export const metadata: Metadata = {
  title: { absolute: "EduVert CRM" },
  robots: { index: false, follow: false },
};

// The browser chrome takes the CRM canvas colour. A meta tag cannot read a CSS variable, so this repeats --bg.
export const viewport: Viewport = {
  themeColor: "#ffffff",
};

export default function AdminLayout({ children }: { children: ReactNode }) {
  return <div className={`crm ${crmFace.variable} min-h-dvh bg-card font-crm text-ink`}>{children}</div>;
}
