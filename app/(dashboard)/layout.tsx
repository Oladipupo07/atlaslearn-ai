"use client";

import { usePathname } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/contexts/AuthContext";
import { useStreak } from "@/contexts/StreakContext";
import { useGamification } from "@/contexts/GamificationContext";
import { Sidebar, MobileNav } from "@/components/navigation";
import { ThemeToggle } from "@/components/theme-toggle";
import {
  WifiOff,
  Flame,
  Landmark,
  Bot,
} from "lucide-react";

const PAGE_TITLES: Record<string, { title: string; subtitle: string }> = {
  "/dashboard": {
    title: "Overview",
    subtitle: "Cash flow telemetry, savings velocity, and daily intelligence",
  },
  "/wallet": {
    title: "AtlasBank Digital Wallet",
    subtitle: "Virtual NUBAN, NIP transfers with Scam Shield, bills & locked vaults",
  },
  "/budget": {
    title: "Budget & Expense Ledger",
    subtitle: "Daily income allocation, recurring bills, and spending breakdown",
  },
  "/roadmap": {
    title: "30-Day Financial Roadmap",
    subtitle: "Structured weekly execution plan tailored to your goals",
  },
  "/report": {
    title: "Financial Health Report",
    subtitle: "Multi-dimensional credit & habit grading across 5 core pillars",
  },
  "/chatbot": {
    title: "Atlas AI Coach",
    subtitle: "Context-aware personal finance advisor synced to your ledger",
  },
  "/quiz": {
    title: "Financial IQ Assessment",
    subtitle: "Timed scenario challenges to compound your financial literacy",
  },
  "/scam-checker": {
    title: "Scam & Phishing Shield",
    subtitle: "Real-time heuristic and AI threat analysis for SMS & investment pitches",
  },
  "/profile": {
    title: "Scholar Profile",
    subtitle: "XP progression, earned badges, and streak consistency",
  },
};

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { isOnline } = useAuth();
  const { streak } = useStreak();
  const { progress } = useGamification();
  const pathname = usePathname();

  const currentMeta = PAGE_TITLES[pathname] || {
    title: "AtlasLearn Workspace",
    subtitle: "Personal Finance OS",
  };

  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      <MobileNav />
      <main className="flex-1 md:pl-60 flex flex-col pt-14 pb-20 md:pt-0 md:pb-0 min-w-0">
        {/* Desktop Top Utility Header */}
        <header className="hidden md:flex h-14 glass px-7 items-center justify-between sticky top-0 z-20 print:hidden">
          <div className="flex items-baseline gap-3 min-w-0">
            <h1 className="text-sm font-bold text-foreground tracking-tight truncate">
              {currentMeta.title}
            </h1>
            <span className="hidden xl:inline text-xs text-muted-foreground truncate">
              {currentMeta.subtitle}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Link
              href="/wallet"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-border bg-card hover:bg-muted text-foreground transition-colors"
            >
              <Landmark className="w-3.5 h-3.5 text-primary" />
              <span>AtlasBank</span>
            </Link>

            <Link
              href="/chatbot"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-primary text-primary-foreground hover:opacity-95 transition-opacity"
            >
              <Bot className="w-3.5 h-3.5" />
              <span>Ask Coach</span>
            </Link>

            <div className="h-4 w-px bg-border mx-1" />

            <Link
              href="/profile"
              className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-border bg-card hover:bg-muted transition-colors text-xs font-mono font-semibold tabular-nums"
              title="XP & Active Streak"
            >
              <span className="text-primary">{progress.xp} XP</span>
              <span className="text-border">/</span>
              <span className="inline-flex items-center gap-1 text-amber-500">
                <Flame className="w-3 h-3 fill-current" />
                {streak?.currentStreak ?? 0}d
              </span>
            </Link>

            <ThemeToggle />
          </div>
        </header>

        {/* Offline Banner */}
        {!isOnline && (
          <div className="bg-amber-500/10 border-b border-amber-500/20 px-4 py-2 text-xs font-medium text-amber-500 flex items-center justify-center gap-2 print:hidden">
            <WifiOff className="w-3.5 h-3.5 shrink-0" />
            <span>
              Offline Mode — All ledgers, quizzes, roadmaps, report cards, and Scam Shield run locally on your device.
            </span>
          </div>
        )}

        <div className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 md:px-8 py-6 md:py-8 flex flex-col">
          {children}
        </div>
      </main>
    </div>
  );
}
