"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  LayoutDashboard,
  Wallet,
  BrainCircuit,
  ShieldAlert,
  Menu,
  X,
  LogOut,
  LogIn,
  UserPlus,
  Flame,
  UserRound,
  Map,
  ClipboardList,
  Bot,
  Wifi,
  WifiOff,
  ChevronRight,
  Landmark,
} from "lucide-react";
import Image from "next/image";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";
import { useAuth } from "@/contexts/AuthContext";
import { useStreak } from "@/contexts/StreakContext";
import { useGamification, getLevelFromXP } from "@/contexts/GamificationContext";
import { ThemeToggle } from "@/components/theme-toggle";

const navSections = [
  {
    label: "Banking & Ledger",
    items: [
      { name: "Overview", href: "/dashboard", icon: LayoutDashboard, badge: null },
      { name: "AtlasBank Wallet", href: "/wallet", icon: Landmark, badge: "LIVE" },
      { name: "Budget Ledger", href: "/budget", icon: Wallet, badge: null },
      { name: "Health Report", href: "/report", icon: ClipboardList, badge: null },
    ],
  },
  {
    label: "Intelligence",
    items: [
      { name: "Atlas Coach", href: "/chatbot", icon: Bot, badge: "AI" },
      { name: "30-Day Roadmap", href: "/roadmap", icon: Map, badge: null },
    ],
  },
  {
    label: "Defense & Growth",
    items: [
      { name: "Scam Shield", href: "/scam-checker", icon: ShieldAlert, badge: null },
      { name: "Finance Quiz", href: "/quiz", icon: BrainCircuit, badge: "+XP" },
      { name: "Profile", href: "/profile", icon: UserRound, badge: null },
    ],
  },
];

const mobileQuickTabs = [
  { name: "Overview", href: "/dashboard", icon: LayoutDashboard },
  { name: "Wallet", href: "/wallet", icon: Landmark },
  { name: "Budget", href: "/budget", icon: Wallet },
  { name: "Coach", href: "/chatbot", icon: Bot },
];

export function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, isGuest, guestName, isOnline, logout } = useAuth();
  const { streak } = useStreak();
  const { progress } = useGamification();

  const handleLogout = async () => {
    await logout();
    router.push("/");
  };

  const hasSession = Boolean(user || isGuest);
  const displayName = user?.displayName || (isGuest ? guestName : "Atlas User");
  const displaySubtext = user?.email || (isGuest ? "Local Offline Vault" : "");

  const lvlInfo = getLevelFromXP(progress.xp);
  const range = lvlInfo.nextXP - lvlInfo.prevXP;
  const currentInLevel = progress.xp - lvlInfo.prevXP;
  const levelPct = range > 0 ? Math.min((currentInLevel / range) * 100, 100) : 100;

  return (
    <aside className="hidden md:flex flex-col w-60 border-r border-border bg-card/95 h-screen fixed top-0 left-0 z-30 select-none">
      {/* Brand Header */}
      <div className="h-14 px-4 border-b border-border flex items-center justify-between shrink-0">
        <Link href="/dashboard" className="flex items-center gap-2.5 group">
          <span className="w-7 h-7 rounded-lg bg-foreground text-background flex items-center justify-center font-mono text-[11px] font-bold tracking-tighter">
            AL
          </span>
          <div className="flex flex-col">
            <span className="text-[13px] font-bold tracking-tight leading-none text-foreground">
              AtlasLearn
            </span>
            <span className="text-[10px] font-mono uppercase tracking-wider text-primary font-semibold mt-0.5">
              Finance OS
            </span>
          </div>
        </Link>

        <span
          title={isOnline ? "Cloud Synced" : "Offline Mode — Saved Locally"}
          className={cn(
            "inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold",
            isOnline
              ? "bg-primary/10 text-primary"
              : "bg-amber-500/10 text-amber-500"
          )}
        >
          {isOnline ? <Wifi className="w-2.5 h-2.5" /> : <WifiOff className="w-2.5 h-2.5" />}
          <span>{isOnline ? "Sync" : "Off"}</span>
        </span>
      </div>

      {/* Navigation Sections */}
      <nav className="flex-1 px-2.5 py-4 space-y-5 overflow-y-auto no-scrollbar">
        {navSections.map((section) => (
          <div key={section.label} className="space-y-0.5">
            <p className="px-2.5 text-[10px] font-mono font-semibold uppercase tracking-[0.14em] text-muted-foreground/75 mb-1.5">
              {section.label}
            </p>
            {section.items.map((item) => {
              const isActive =
                pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.name}
                  href={item.href}
                  className={cn(
                    "flex items-center justify-between px-2.5 py-2 rounded-lg text-[13px] transition-colors group relative",
                    isActive
                      ? "text-foreground bg-muted font-semibold"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground font-medium"
                  )}
                >
                  {isActive && (
                    <span className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r-full bg-primary" />
                  )}
                  <div className="flex items-center gap-2.5 min-w-0">
                    <item.icon
                      className={cn(
                        "w-4 h-4 shrink-0 transition-colors",
                        isActive
                          ? "text-primary"
                          : "text-muted-foreground group-hover:text-foreground"
                      )}
                    />
                    <span className="truncate">{item.name}</span>
                  </div>
                  {item.badge && (
                    <span
                      className={cn(
                        "text-[9px] font-mono font-bold px-1.5 py-0.5 rounded leading-none tracking-wider",
                        isActive
                          ? "bg-primary text-primary-foreground"
                          : "bg-background text-muted-foreground border border-border"
                      )}
                    >
                      {item.badge}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        ))}

        {/* Compact Progress Strip */}
        {hasSession && (
          <div className="pt-2 px-1">
            <div className="rounded-xl border border-border bg-background/70 p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-6 h-6 rounded-md bg-foreground text-background flex items-center justify-center font-mono text-[11px] font-bold">
                    L{progress.level}
                  </span>
                  <div>
                    <p className="text-xs font-semibold text-foreground leading-none">
                      {lvlInfo.name}
                    </p>
                    <p className="text-[10px] text-muted-foreground font-mono mt-0.5 tabular-nums">
                      {progress.xp} XP
                    </p>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 text-[11px] font-mono font-bold text-amber-500 tabular-nums">
                  <Flame className="w-3 h-3 fill-current" />
                  {streak?.currentStreak ?? 0}d
                </span>
              </div>
              <div className="h-1 w-full rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full bg-primary rounded-full transition-all duration-500"
                  style={{ width: `${levelPct}%` }}
                />
              </div>
            </div>
          </div>
        )}
      </nav>

      {/* Account Footer */}
      <div className="p-2.5 border-t border-border flex flex-col gap-1">
        {hasSession && (
          <Link
            href="/profile"
            className="flex items-center gap-2.5 px-2 py-2 rounded-lg hover:bg-muted transition-colors group"
          >
            {user?.photoURL ? (
              <Image
                src={user.photoURL}
                alt="avatar"
                width={30}
                height={30}
                unoptimized
                className="w-7 h-7 rounded-md object-cover border border-border"
              />
            ) : (
              <div className="w-7 h-7 rounded-md bg-muted border border-border flex items-center justify-center text-foreground font-mono font-bold text-xs shrink-0">
                {(displayName || "U")[0].toUpperCase()}
              </div>
            )}
            <div className="overflow-hidden flex-1 min-w-0">
              <p className="text-xs font-semibold text-foreground truncate leading-tight">
                {displayName}
              </p>
              <p className="text-[10px] text-muted-foreground truncate leading-tight mt-0.5">
                {displaySubtext}
              </p>
            </div>
            <ChevronRight className="w-3.5 h-3.5 text-muted-foreground group-hover:translate-x-0.5 transition-transform shrink-0" />
          </Link>
        )}

        {hasSession ? (
          <button
            type="button"
            onClick={handleLogout}
            className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-xs font-medium text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors w-full text-left"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{isGuest ? "Exit Guest Mode" : "Sign Out"}</span>
          </button>
        ) : (
          <Link
            href="/login"
            className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-xs font-semibold text-primary hover:bg-primary/10 transition-colors"
          >
            <LogIn className="w-3.5 h-3.5" />
            <span>Sign In</span>
          </Link>
        )}
      </div>
    </aside>
  );
}

export function MobileNav() {
  const pathname = usePathname();
  const router = useRouter();
  const [openPath, setOpenPath] = React.useState<string | null>(null);
  const isOpen = openPath === pathname;
  const setIsOpen = (next: boolean) => setOpenPath(next ? pathname : null);
  const { user, isGuest, guestName, isOnline, logout } = useAuth();

  const hasSession = Boolean(user || isGuest);
  const displayName = user?.displayName || (isGuest ? guestName : "Atlas User");
  const displaySubtext = user?.email || (isGuest ? "Local Offline Vault" : "");

  const handleLogout = async () => {
    await logout();
    router.push("/");
    setIsOpen(false);
  };

  return (
    <div className="md:hidden">
      {/* Top Compact Bar */}
      <div className="fixed top-0 left-0 right-0 h-14 glass z-40 flex items-center justify-between px-4">
        <Link href="/dashboard" className="flex items-center gap-2">
          <span className="w-7 h-7 rounded-lg bg-foreground text-background flex items-center justify-center font-mono text-[11px] font-bold">
            AL
          </span>
          <span className="text-sm font-bold tracking-tight text-foreground">AtlasLearn</span>
        </Link>

        <div className="flex items-center gap-2">
          <span
            className={cn(
              "inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold",
              isOnline ? "bg-primary/10 text-primary" : "bg-amber-500/10 text-amber-500"
            )}
          >
            {isOnline ? <Wifi className="w-2.5 h-2.5" /> : <WifiOff className="w-2.5 h-2.5" />}
            {isOnline ? "Live" : "Off"}
          </span>
          <ThemeToggle />
          <button
            type="button"
            onClick={() => setIsOpen(!isOpen)}
            className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-border bg-card text-foreground"
            aria-label="Toggle Menu"
          >
            {isOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Native-App Style Bottom Tab Bar */}
      <nav className="fixed bottom-0 left-0 right-0 h-16 glass border-t border-border z-40 grid grid-cols-5 px-2 print:hidden">
        {mobileQuickTabs.map((tab) => {
          const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={cn(
                "flex flex-col items-center justify-center gap-1 text-[10px] font-semibold transition-colors",
                active ? "text-primary" : "text-muted-foreground"
              )}
            >
              <tab.icon className="w-4 h-4" />
              <span>{tab.name}</span>
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className={cn(
            "flex flex-col items-center justify-center gap-1 text-[10px] font-semibold transition-colors",
            isOpen ? "text-primary" : "text-muted-foreground"
          )}
        >
          <Menu className="w-4 h-4" />
          <span>More</span>
        </button>
      </nav>

      {/* Full Drawer Menu */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="fixed inset-0 top-14 bottom-16 bg-background z-30 flex flex-col"
          >
            <nav className="flex-1 p-4 space-y-5 overflow-y-auto">
              {navSections.map((section) => (
                <div key={section.label} className="space-y-1">
                  <p className="px-3 text-[10px] font-mono font-semibold uppercase tracking-widest text-muted-foreground">
                    {section.label}
                  </p>
                  {section.items.map((item) => {
                    const isActive =
                      pathname === item.href || pathname.startsWith(`${item.href}/`);
                    return (
                      <Link
                        key={item.name}
                        href={item.href}
                        className={cn(
                          "flex items-center justify-between px-3.5 py-3 rounded-xl text-sm font-medium transition-colors",
                          isActive
                            ? "text-foreground bg-muted font-semibold"
                            : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                        )}
                      >
                        <div className="flex items-center gap-3">
                          <item.icon
                            className={cn(
                              "w-4 h-4",
                              isActive ? "text-primary" : "text-muted-foreground"
                            )}
                          />
                          <span>{item.name}</span>
                        </div>
                        {item.badge && (
                          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-background border border-border text-muted-foreground">
                            {item.badge}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              ))}
            </nav>

            <div className="p-4 border-t border-border flex flex-col gap-2">
              {hasSession ? (
                <>
                  <Link
                    href="/profile"
                    className="flex items-center gap-3 px-3.5 py-2.5 rounded-xl bg-muted/60"
                  >
                    <div className="w-8 h-8 rounded-lg bg-foreground text-background flex items-center justify-center font-mono font-bold text-xs">
                      {(displayName || "U")[0].toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-foreground truncate">{displayName}</p>
                      <p className="text-xs text-muted-foreground truncate">{displaySubtext}</p>
                    </div>
                  </Link>
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl text-sm font-medium text-destructive hover:bg-destructive/10 transition-colors w-full"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>{isGuest ? "Exit Guest Mode" : "Sign Out"}</span>
                  </button>
                </>
              ) : (
                <div className="flex gap-2">
                  <Link
                    href="/login"
                    className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium border border-border text-foreground"
                  >
                    <LogIn className="w-4 h-4" />
                    <span>Sign In</span>
                  </Link>
                  <Link
                    href="/signup"
                    className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium bg-primary text-primary-foreground"
                  >
                    <UserPlus className="w-4 h-4" />
                    <span>Sign Up</span>
                  </Link>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
