import type { Metadata, Viewport } from "next";
import { PwaRegister } from "@/components/pwa-register";
import "./globals.css";

export const metadata: Metadata = {
  title: "IronPulse AI",
  description: "Your intelligent, offline-first training companion.",
  manifest: "/manifest.json",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "IronPulse" },
  icons: { icon: "/icon.svg", apple: "/icon.svg" },
};

// Request-time rendering lets middleware apply a fresh CSP nonce to Next scripts.
export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  themeColor: "#09090b",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        {children}
        <PwaRegister />
      </body>
    </html>
  );
}
