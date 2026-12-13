import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { PwaRegister } from "@/components/pwa-register";
import { AppProvider } from "@/components/app/AppProvider";
import { displayPreferenceScript } from "@/lib/app/display-preferences";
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
  themeColor: "#171A16",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="ar" dir="rtl" data-theme="dark" data-senior="false" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: displayPreferenceScript }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
      </head>
      <body>
        <AppProvider>{children}</AppProvider>
        <PwaRegister />
      </body>
    </html>
  );
}
