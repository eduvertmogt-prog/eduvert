import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Fraunces, Geist, Inter } from "next/font/google";
import "./globals.css";

const geist = Geist({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-geist",
});

const display = Fraunces({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  display: "swap",
  variable: "--font-display",
});

const heroSans = Inter({
  subsets: ["latin"],
  weight: ["400", "600", "900"],
  display: "swap",
  variable: "--font-inter",
});

/** Staff-only application: never indexed. */
export const metadata: Metadata = {
  title: {
    default: "EduVert CRM",
    template: "%s | EduVert CRM",
  },
  description: "EduVert's admissions CRM for the Digital Marketing and Study Abroad teams.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN" className={`${geist.variable} ${display.variable} ${heroSans.variable} h-full antialiased`}>
      <body className="min-h-full font-sans text-ink">{children}</body>
    </html>
  );
}
