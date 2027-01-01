import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans, Instrument_Serif, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "@/components/theme-provider";
import { AuthProvider } from "@/contexts/AuthContext";
import { StreakProvider } from "@/contexts/StreakContext";
import { GamificationProvider } from "@/contexts/GamificationContext";
import GlobalChatbot from "@/components/GlobalChatbot";
import { PWAInstallPrompt } from "@/components/PWAInstallPrompt";
import { OfflineServiceWorker } from "@/components/OfflineServiceWorker";

const jakartaSans = Plus_Jakarta_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
});

const instrumentSerif = Instrument_Serif({
  variable: "--font-serif",
  subsets: ["latin"],
  weight: ["400"],
  style: ["normal", "italic"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "AtlasLearn AI — Digital Banking & Personal Finance OS",
  description:
    "Private-bank precision for Nigerian students and young professionals: Virtual NUBAN banking, ACID double-entry ledger, real-time Scam Shield, and offline-first AI financial coaching.",
  manifest: "/manifest.json",
};

export const viewport: Viewport = {
  themeColor: "#090a0c",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="apple-touch-icon" href="/icons/icon-192x192.png" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
      </head>
      <body
        suppressHydrationWarning
        className={`${jakartaSans.variable} ${instrumentSerif.variable} ${jetbrainsMono.variable} min-h-screen flex flex-col font-sans antialiased`}
      >
        <ThemeProvider
          attribute="class"
          defaultTheme="dark"
          enableSystem
          disableTransitionOnChange
        >
          <AuthProvider>
            <StreakProvider>
              <GamificationProvider>
                <OfflineServiceWorker />
                {children}
                <GlobalChatbot />
                <PWAInstallPrompt />
              </GamificationProvider>
            </StreakProvider>
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
