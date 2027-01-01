"use client";

import { motion } from "framer-motion";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Landmark,
  Lock,
  ShieldCheck,
  WifiOff,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/contexts/AuthContext";
import { ThemeToggle } from "@/components/theme-toggle";

const PILLARS = [
  {
    index: "01",
    eyebrow: "AtlasBank Digital Core",
    title: "Virtual NUBANs backed by double-entry accounting.",
    description:
      "Provision dedicated Nigerian bank accounts, execute NIP transfers with live Name Enquiry, pay prepaid electricity & airtime bills, and enforce locked target vaults—every kobo reconciled in PostgreSQL.",
    href: "/wallet",
    cta: "Explore AtlasBank Wallet",
    metrics: ["Integer-kobo ACID ledger", "20-digit STS power tokens", "CBN Tier 1 / 2 / 3 limits"],
  },
  {
    index: "02",
    eyebrow: "Pre-Transfer Scam Shield",
    title: "Intercept financial fraud before money leaves your account.",
    description:
      "Every outgoing NIP transfer and pasted SMS or WhatsApp pitch is screened for phishing triggers, Ponzi promises, and BVN/OTP traps before your PIN ever authorizes settlement.",
    href: "/scam-checker",
    cta: "Open Scam Shield",
    metrics: ["Real-time transfer intercept", "Zero-latency offline heuristics", "Scrypt 4-digit PIN lockout"],
  },
  {
    index: "03",
    eyebrow: "Offline-First AI Intelligence",
    title: "A financial advisor that reads your live cash flow.",
    description:
      "Atlas Coach analyzes your actual daily budget ledger, 50/30/20 allocation, and 5-pillar report card—seamlessly switching between Gemini cloud intelligence and local engines when offline.",
    href: "/dashboard",
    cta: "Launch Command Center",
    metrics: ["50/30/20 allocation engine", "30-day execution roadmaps", "Works with zero signal"],
  },
];

const LEDGER_PREVIEW = [
  { ref: "DEP-8F2A", account: "wallet:atlas_01", dir: "CREDIT", amount: "+₦50,000.00", note: "Monnify Reserved NUBAN Inflow" },
  { ref: "VLT-10PC", account: "vault:tuition_lock", dir: "CREDIT", amount: "₦5,000.00", note: "10% Automatic Vault Rule" },
  { ref: "NIP-4C91", account: "clearing:nip", dir: "DEBIT", amount: "-₦12,500.00", note: "Verified NIP Transfer • GTBank" },
  { ref: "BILL-7E3", account: "clearing:bills", dir: "DEBIT", amount: "-₦4,000.00", note: "IKEDC Prepaid • STS Token Issued" },
];

export default function Home() {
  const router = useRouter();
  const { user, isGuest, continueAsGuest } = useAuth();
  const hasSession = Boolean(user || isGuest);

  const handleInstantDemo = () => {
    if (!hasSession) {
      continueAsGuest("Atlas Scholar");
    }
    router.push("/wallet");
  };

  return (
    <div className="min-h-screen bg-background text-foreground selection:bg-primary/20">
      {/* Top Navigation */}
      <header className="fixed top-0 left-0 right-0 z-50 glass">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg bg-foreground text-background flex items-center justify-center font-mono text-xs font-bold tracking-tighter">
              AL
            </span>
            <div className="flex items-baseline gap-1.5">
              <span className="text-[15px] font-bold tracking-tight text-foreground">
                AtlasLearn
              </span>
              <span className="text-[11px] font-mono uppercase tracking-widest text-primary font-semibold">
                Bank &amp; OS
              </span>
            </div>
          </Link>

          <nav className="hidden md:flex items-center gap-8 text-[13px] font-medium text-muted-foreground">
            <a href="#pillars" className="hover:text-foreground transition-colors">
              Banking &amp; AI
            </a>
            <a href="#architecture" className="hover:text-foreground transition-colors">
              Ledger Architecture
            </a>
            <a href="#offline" className="hover:text-foreground transition-colors">
              Offline Readiness
            </a>
          </nav>

          <div className="flex items-center gap-2.5">
            <ThemeToggle />
            {hasSession ? (
              <Link
                href="/wallet"
                className="bg-foreground text-background px-4 py-2 rounded-lg text-xs font-semibold hover:opacity-90 transition-opacity inline-flex items-center gap-1.5"
              >
                <span>Open Workspace</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            ) : (
              <>
                <Link
                  href="/login"
                  className="hidden sm:inline-block text-xs font-semibold text-muted-foreground hover:text-foreground px-3 py-2 transition-colors"
                >
                  Sign in
                </Link>
                <Link
                  href="/signup"
                  className="bg-primary text-primary-foreground px-4 py-2 rounded-lg text-xs font-semibold hover:opacity-95 transition-opacity inline-flex items-center gap-1.5"
                >
                  <span>Open Account</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="hero-canvas">
        {/* Editorial Hero Section */}
        <section className="pt-28 sm:pt-36 pb-20 sm:pb-28 px-5 sm:px-8">
          <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-10 items-center">
            {/* Left 7 Columns: Typographic Thesis */}
            <motion.div
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45 }}
              className="lg:col-span-7 space-y-6"
            >
              <p className="text-[11px] font-mono uppercase tracking-[0.2em] text-primary font-semibold">
                Nigeria&apos;s Student &amp; Young-Professional Finance OS
              </p>

              <h1 className="text-4xl sm:text-5xl lg:text-[60px] font-extrabold tracking-[-0.035em] leading-[1.05] text-foreground">
                Private-bank precision for{" "}
                <span className="font-serif-display italic font-normal text-primary tracking-[-0.01em]">
                  every Naira you earn.
                </span>
              </h1>

              <p className="text-base sm:text-lg text-muted-foreground max-w-xl leading-relaxed">
                Hold a dedicated Nigerian Virtual NUBAN, send scam-screened NIP transfers, automate locked savings vaults, and consult your context-aware AI financial coach—backed by an ACID PostgreSQL ledger that still works offline.
              </p>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-2">
                <Link
                  href={hasSession ? "/wallet" : "/signup"}
                  id="hero-primary-cta"
                  className="inline-flex items-center justify-center gap-2 bg-primary text-primary-foreground px-6 py-3.5 rounded-xl text-sm font-semibold hover:opacity-95 transition-opacity"
                >
                  <span>{hasSession ? "Open AtlasBank Wallet" : "Create Free Account"}</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
                <button
                  type="button"
                  id="hero-demo-cta"
                  onClick={handleInstantDemo}
                  className="inline-flex items-center justify-center gap-2 surface-card hover:bg-muted px-6 py-3.5 rounded-xl text-sm font-semibold text-foreground transition-colors"
                >
                  <Landmark className="w-4 h-4 text-primary" />
                  <span>Try Live Banking Workspace</span>
                </button>
              </div>

              {/* Quiet Institutional Spec Strip */}
              <div className="pt-6 border-t border-border grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                {[
                  { label: "Ledger Engine", value: "Neon ACID Postgres" },
                  { label: "NUBAN & NIP", value: "Monnify / Anchor" },
                  { label: "Fraud Guard", value: "Pre-Transfer Shield" },
                  { label: "Availability", value: "Offline-First PWA" },
                ].map((spec) => (
                  <div key={spec.label}>
                    <p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
                      {spec.label}
                    </p>
                    <p className="font-semibold text-foreground mt-0.5">{spec.value}</p>
                  </div>
                ))}
              </div>
            </motion.div>

            {/* Right 5 Columns: Brushed Obsidian AtlasBank Card + Live Audit Strip */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, delay: 0.08 }}
              className="lg:col-span-5 space-y-4"
            >
              {/* Metallic Virtual Card */}
              <div className="bank-card-surface rounded-2xl p-6 sm:p-7 space-y-7 relative overflow-hidden">
                <div className="flex items-start justify-between">
                  <div>
                    <p className="text-[10px] font-mono uppercase tracking-[0.2em] text-emerald-400">
                      AtlasBank Virtual NUBAN
                    </p>
                    <p className="text-xs text-zinc-400 mt-1">Moniepoint / Sterling MFB Rail</p>
                  </div>
                  <span className="text-[10px] font-mono px-2.5 py-1 rounded-md bg-white/10 text-zinc-200 border border-white/10">
                    CBN TIER 2
                  </span>
                </div>

                <div>
                  <p className="text-[11px] text-zinc-400 font-medium">Available Balance</p>
                  <p className="text-3xl sm:text-[34px] font-bold font-mono tracking-tight tabular-nums text-white mt-1">
                    ₦248,500<span className="text-zinc-500 text-xl">.00</span>
                  </p>
                </div>

                <div className="pt-4 border-t border-white/10 flex items-end justify-between gap-4">
                  <div>
                    <p className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                      Account Number
                    </p>
                    <p className="text-sm font-mono font-semibold tracking-[0.16em] text-zinc-100 mt-0.5 tabular-nums">
                      2242 6221 77
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                      Locked Vaults
                    </p>
                    <p className="text-sm font-mono font-semibold text-emerald-400 mt-0.5 tabular-nums">
                      ₦85,000.00
                    </p>
                  </div>
                </div>
              </div>

              {/* Crisp Protection & Balance Proof Strip */}
              <div className="surface-card rounded-2xl p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-2 font-semibold text-foreground">
                    <ShieldCheck className="w-4 h-4 text-primary" />
                    Double-Entry Integrity Proof
                  </span>
                  <span className="font-mono text-[11px] text-primary font-semibold">
                    BALANCED · ₦0.00 DRIFT
                  </span>
                </div>
                <div className="h-px bg-border" />
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Pre-Transfer Scam Shield</span>
                  <span className="font-mono text-foreground font-medium">Active on every NIP send</span>
                </div>
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Auto-Save Rule (Tuition Vault)</span>
                  <span className="font-mono text-primary font-medium">10% of every deposit</span>
                </div>
              </div>
            </motion.div>
          </div>
        </section>

        {/* Three Editorial Pillars */}
        <section id="pillars" className="py-20 sm:py-24 px-5 sm:px-8 border-t border-border">
          <div className="max-w-6xl mx-auto">
            <div className="max-w-2xl mb-14">
              <p className="text-[11px] font-mono uppercase tracking-[0.2em] text-primary font-semibold">
                Unified Platform
              </p>
              <h2 className="text-3xl sm:text-4xl font-extrabold tracking-[-0.03em] mt-2 text-foreground">
                One disciplined workspace for banking, budgeting, and financial growth.
              </h2>
            </div>

            <div className="divide-y divide-border border-y border-border">
              {PILLARS.map((pillar) => (
                <div
                  key={pillar.index}
                  className="py-10 grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start"
                >
                  <div className="lg:col-span-3 flex items-baseline gap-3">
                    <span className="font-mono text-xs text-muted-foreground">{pillar.index}</span>
                    <span className="text-xs font-semibold uppercase tracking-wider text-primary">
                      {pillar.eyebrow}
                    </span>
                  </div>

                  <div className="lg:col-span-5 space-y-2.5">
                    <h3 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground">
                      {pillar.title}
                    </h3>
                    <p className="text-sm text-muted-foreground leading-relaxed">
                      {pillar.description}
                    </p>
                  </div>

                  <div className="lg:col-span-4 flex flex-col justify-between gap-4 lg:items-end">
                    <ul className="space-y-1.5 text-xs text-muted-foreground">
                      {pillar.metrics.map((m) => (
                        <li key={m} className="flex items-center gap-2 lg:justify-end">
                          <Check className="w-3.5 h-3.5 text-primary shrink-0" />
                          <span className="text-foreground font-medium">{m}</span>
                        </li>
                      ))}
                    </ul>
                    <Link
                      href={pillar.href}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline underline-offset-4"
                    >
                      <span>{pillar.cta}</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Double-Entry Ledger & Offline Architecture Section */}
        <section id="architecture" className="py-20 sm:py-24 px-5 sm:px-8">
          <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-5 space-y-5">
              <p className="text-[11px] font-mono uppercase tracking-[0.2em] text-primary font-semibold">
                Engineered Like A Bank
              </p>
              <h2 className="text-3xl font-extrabold tracking-[-0.03em] leading-tight">
                Zero floating-point rounding. Zero silent balance drift.
              </h2>
              <p className="text-sm text-muted-foreground leading-relaxed">
                Every deposit, transfer, utility bill, and savings lock is stored as an integer kobo{" "}
                <code className="font-mono text-xs text-foreground">BIGINT</code> inside an ACID PostgreSQL transaction with row-level locks, idempotency keys, and symmetric debit/credit journal lines.
              </p>

              <div id="offline" className="pt-2 space-y-3">
                {[
                  {
                    icon: Lock,
                    title: "Salted Scrypt PIN & 5-Attempt Lockout",
                    desc: "Weak PINs are blocked and 5 incorrect tries trigger an automatic 15-minute cooldown.",
                  },
                  {
                    icon: WifiOff,
                    title: "Offline-First Budget, Quiz & Scam Shield",
                    desc: "Keep logging expenses, running fraud checks, and completing 30-day roadmaps with zero signal.",
                  },
                ].map((item) => (
                  <div key={item.title} className="flex items-start gap-3">
                    <div className="w-8 h-8 rounded-lg bg-muted flex items-center justify-center text-primary shrink-0 mt-0.5">
                      <item.icon className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-foreground">{item.title}</h3>
                      <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                        {item.desc}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-7 surface-card rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-border flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">
                    Live Double-Entry Journal Sample
                  </h3>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Every transaction automatically syncs to your personal Budget Ledger
                  </p>
                </div>
                <span className="font-mono text-[11px] text-primary font-semibold">
                  PostgreSQL · ACID
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
                      <th className="px-5 py-3 font-medium">Reference</th>
                      <th className="px-4 py-3 font-medium">Ledger Account</th>
                      <th className="px-4 py-3 font-medium">Entry</th>
                      <th className="px-5 py-3 font-medium text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border font-mono">
                    {LEDGER_PREVIEW.map((row) => (
                      <tr key={row.ref} className="hover:bg-muted/40 transition-colors">
                        <td className="px-5 py-3.5">
                          <span className="text-foreground font-semibold block">{row.ref}</span>
                          <span className="font-sans text-[11px] text-muted-foreground">
                            {row.note}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-muted-foreground">{row.account}</td>
                        <td className="px-4 py-3.5">
                          <span
                            className={
                              row.dir === "CREDIT"
                                ? "text-primary font-semibold"
                                : "text-muted-foreground font-semibold"
                            }
                          >
                            {row.dir}
                          </span>
                        </td>
                        <td className="px-5 py-3.5 text-right font-semibold tabular-nums text-foreground">
                          {row.amount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>

        {/* Closing Obsidian CTA Band */}
        <section className="py-16 sm:py-24 px-5 sm:px-8">
          <div className="max-w-6xl mx-auto bank-card-surface rounded-3xl p-8 sm:p-14 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-8">
            <div className="max-w-xl space-y-3">
              <p className="text-[11px] font-mono uppercase tracking-[0.2em] text-emerald-400">
                Ready In Seconds
              </p>
              <h2 className="text-3xl sm:text-4xl font-extrabold tracking-[-0.03em] text-white">
                Take full command of your money today.
              </h2>
              <p className="text-sm text-zinc-400 leading-relaxed">
                Open your account with Firebase sync or launch directly into the workspace to test Virtual NUBAN transfers, locked vaults, and AI coaching.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-3 w-full lg:w-auto">
              <Link
                href={hasSession ? "/wallet" : "/signup"}
                className="inline-flex items-center justify-center gap-2 bg-emerald-500 text-zinc-950 px-6 py-3.5 rounded-xl text-sm font-bold hover:bg-emerald-400 transition-colors"
              >
                <span>{hasSession ? "Open Wallet" : "Get Started Free"}</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
              <button
                type="button"
                onClick={handleInstantDemo}
                className="inline-flex items-center justify-center gap-2 bg-white/10 hover:bg-white/15 text-white border border-white/15 px-6 py-3.5 rounded-xl text-sm font-semibold transition-colors"
              >
                <span>Explore Live Demo</span>
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* Minimal Institutional Footer */}
      <footer className="border-t border-border py-10 px-5 sm:px-8">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-muted-foreground">
          <div className="flex items-center gap-2.5">
            <span className="w-6 h-6 rounded-md bg-foreground text-background flex items-center justify-center font-mono text-[10px] font-bold">
              AL
            </span>
            <span className="font-semibold text-foreground">AtlasLearn AI</span>
            <span>·</span>
            <span>© {new Date().getFullYear()}</span>
          </div>
          <div className="flex items-center gap-6 font-medium">
            <Link href="/wallet" className="hover:text-foreground transition-colors">
              AtlasBank Wallet
            </Link>
            <Link href="/dashboard" className="hover:text-foreground transition-colors">
              Dashboard
            </Link>
            <Link href="/scam-checker" className="hover:text-foreground transition-colors">
              Scam Shield
            </Link>
            <Link href="/quiz" className="hover:text-foreground transition-colors">
              Finance Quiz
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
