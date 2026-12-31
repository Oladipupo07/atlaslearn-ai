"use client";

import { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Landmark,
  Copy,
  Check,
  Eye,
  EyeOff,
  Send,
  Zap,
  Lock,
  ShieldCheck,
  ShieldAlert,
  ArrowUpRight,
  ArrowDownLeft,
  Plus,
  KeyRound,
  BookOpenCheck,
  Loader2,
  AlertTriangle,
  BadgeCheck,
  Smartphone,
  Tv,
  Wifi,
  RefreshCw,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useGamification } from "@/contexts/GamificationContext";
import { getScopedItem, setScopedItem } from "@/lib/storage";
import {
  formatNairaFromKobo,
  KYC_TIER_POLICIES,
  nairaToKobo,
  type BillCategory,
  type NigerianBank,
  type WalletSnapshot,
  type WalletTransactionRecord,
} from "@/lib/banking/types";
import { cn } from "@/lib/utils";

type WalletTab = "transfer" | "bills" | "vaults" | "security";

interface ScamWarningState {
  riskLevel: string;
  confidence: number;
  triggers: string[];
  explanation: string;
  tips: string[];
  pendingPayload: Record<string, unknown>;
}

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function todayLocalKey(): string {
  return new Date().toLocaleDateString("en-CA");
}

export default function WalletPage() {
  const { user, guestName } = useAuth();
  const { addXP } = useGamification();
  const userId = user?.uid;
  const userDisplayName = user?.displayName;

  const [snapshot, setSnapshot] = useState<WalletSnapshot | null>(null);
  const [runtimeMode, setRuntimeMode] = useState<{
    storage: "postgres" | "memory";
    provider: "sandbox" | "monnify" | "anchor" | "bloc";
    billsProvider: "vtpass" | "sandbox";
    kycProvider: "dojah" | "monnify" | "sandbox";
    authMode: string;
    rateLimitStore: "upstash-redis" | "memory";
    webhooksConfigured: boolean;
  } | null>(null);
  const [nowTs, setNowTs] = useState(0);
  const [banks, setBanks] = useState<NigerianBank[]>([]);
  const [billProviders, setBillProviders] = useState<Record<BillCategory, string[]>>({
    AIRTIME: ["MTN Nigeria", "Airtel Nigeria", "Globacom (Glo)", "9mobile"],
    DATA: ["MTN SME Data", "Airtel Data", "Glo Data", "9mobile Data"],
    ELECTRICITY: ["IKEDC Prepaid", "EKEDC Prepaid", "AEDC Prepaid", "IBEDC Prepaid"],
    CABLE: ["DStv", "GOtv", "StarTimes"],
  });

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<WalletTab>("transfer");
  const [hideBalance, setHideBalance] = useState(false);
  const [copiedNuban, setCopiedNuban] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: "success" | "error" | "info" } | null>(null);
  const [lastToken, setLastToken] = useState<{ provider: string; token: string } | null>(null);

  // Deposit modal state
  const [showDepositModal, setShowDepositModal] = useState(false);
  const [depositAmount, setDepositAmount] = useState("25000");
  const [depositSender, setDepositSender] = useState("Freelance Stipend");

  // Transfer form state
  const [bankCode, setBankCode] = useState("058");
  const [accountNumber, setAccountNumber] = useState("");
  const [resolvedName, setResolvedName] = useState("");
  const [resolvingName, setResolvingName] = useState(false);
  const [transferAmount, setTransferAmount] = useState("");
  const [transferNarration, setTransferNarration] = useState("");
  const [transferPin, setTransferPin] = useState("");
  const [scamWarning, setScamWarning] = useState<ScamWarningState | null>(null);

  // Bill payment state
  const [billCategory, setBillCategory] = useState<BillCategory>("AIRTIME");
  const [billProvider, setBillProvider] = useState("MTN Nigeria");
  const [billCustomerRef, setBillCustomerRef] = useState("");
  const [billAmount, setBillAmount] = useState("1000");
  const [billPin, setBillPin] = useState("");

  // Vault state
  const [vaultName, setVaultName] = useState("");
  const [vaultTarget, setVaultTarget] = useState("100000");
  const [vaultLockDays, setVaultLockDays] = useState("30");
  const [vaultAutoSavePct, setVaultAutoSavePct] = useState("20");
  const [vaultActionAmounts, setVaultActionAmounts] = useState<Record<string, string>>({});
  const [vaultPin, setVaultPin] = useState("");

  // Security & KYC state
  const [newPin, setNewPin] = useState("");
  const [currentPin, setCurrentPin] = useState("");
  const [kycType, setKycType] = useState<"BVN" | "NIN">("BVN");
  const [kycNumber, setKycNumber] = useState("");

  const showToast = (message: string, type: "success" | "error" | "info" = "success") => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4500);
  };

  const getCallerHeaders = useCallback(async (): Promise<Record<string, string>> => {
    let callerId = userId;
    if (!callerId && typeof window !== "undefined") {
      let guestId = localStorage.getItem("atlaslearn_guest_wallet_id");
      if (!guestId) {
        guestId = `guest_${Math.random().toString(36).slice(2, 10)}`;
        localStorage.setItem("atlaslearn_guest_wallet_id", guestId);
      }
      callerId = guestId;
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "x-atlas-user-id": callerId || "guest_default",
      "x-atlas-user-name": userDisplayName || guestName || "Atlas Scholar",
    };

    if (user && typeof user.getIdToken === "function") {
      try {
        const idToken = await user.getIdToken();
        if (idToken) {
          headers.Authorization = `Bearer ${idToken}`;
        }
      } catch {
        // Fall back to scoped headers in offline/sandbox mode
      }
    }

    return headers;
  }, [user, userId, userDisplayName, guestName]);

  const syncTransactionToBudgetLedger = useCallback(
    (tx: WalletTransactionRecord) => {
      if (typeof window === "undefined") return;
      const dateKey = todayLocalKey();

      if (tx.type === "TRANSFER_OUT" || tx.type === "BILL_PAYMENT") {
        const expEntry = {
          id: `wal_${tx.id}`,
          name: `${tx.counterpartyName} — ${tx.narration}`.slice(0, 60),
          amount: Math.round((tx.amountKobo + tx.feeKobo) / 100),
          category: tx.budgetCategory,
          createdAt: Date.now(),
        };
        const dailyKey = `atlaslearn_budget_${dateKey}_expenses`;
        try {
          const existingRaw = getScopedItem(dailyKey, userId);
          const existing = existingRaw ? (JSON.parse(existingRaw) as { id: string }[]) : [];
          if (!existing.some((e) => e.id === expEntry.id)) {
            const next = [expEntry, ...existing];
            setScopedItem(dailyKey, JSON.stringify(next), userId);
            setScopedItem("atlaslearn_expenses", JSON.stringify(next), userId);
          }
        } catch {}
      } else if (tx.type === "DEPOSIT") {
        const dailyIncKey = `atlaslearn_budget_${dateKey}_income`;
        const current = Number(getScopedItem(dailyIncKey, userId) || getScopedItem("atlaslearn_income", userId) || 0);
        const updated = current + Math.round(tx.amountKobo / 100);
        setScopedItem(dailyIncKey, String(updated), userId);
        setScopedItem("atlaslearn_income", String(updated), userId);
      }
    },
    [userId]
  );

  const loadWallet = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getCallerHeaders();
      const res = await fetch("/api/wallet", {
        headers,
        cache: "no-store",
      });
      if (res.ok) {
        const data = await res.json();
        setSnapshot({
          account: data.account,
          transactions: data.transactions,
          ledgerEntries: data.ledgerEntries,
          vaults: data.vaults,
          ledgerBalanced: data.ledgerBalanced,
          totalDebitsKobo: data.totalDebitsKobo,
          totalCreditsKobo: data.totalCreditsKobo,
        });
        if (data.runtimeMode) setRuntimeMode(data.runtimeMode);
        setNowTs(Date.now());
        if (Array.isArray(data.banks)) setBanks(data.banks);
        if (data.billProviders) setBillProviders(data.billProviders);
        setScopedItem("atlaslearn_wallet_snapshot", JSON.stringify(data), userId);
      }
    } catch {
      const cached = getScopedItem("atlaslearn_wallet_snapshot", userId);
      if (cached) {
        try {
          const parsed = JSON.parse(cached);
          setSnapshot(parsed);
          setNowTs(Date.now());
        } catch {}
      }
    } finally {
      setLoading(false);
    }
  }, [getCallerHeaders, userId]);

  useEffect(() => {
    queueMicrotask(() => {
      void loadWallet();
    });
  }, [loadWallet]);

  // Automatic NUBAN Name Enquiry when 10 digits entered
  useEffect(() => {
    if (!/^\d{10}$/.test(accountNumber)) {
      queueMicrotask(() => setResolvedName(""));
      return;
    }
    let cancelled = false;
    queueMicrotask(() => setResolvingName(true));
    getCallerHeaders()
      .then((headers) =>
        fetch(
          `/api/wallet/transfer?bankCode=${encodeURIComponent(bankCode)}&accountNumber=${encodeURIComponent(accountNumber)}`,
          { headers }
        )
      )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled) {
          setResolvedName(data?.accountName || "");
        }
      })
      .catch(() => {
        if (!cancelled) setResolvedName("");
      })
      .finally(() => {
        if (!cancelled) setResolvingName(false);
      });
    return () => {
      cancelled = true;
    };
  }, [accountNumber, bankCode, getCallerHeaders]);

  const handleCopyNuban = () => {
    if (!snapshot) return;
    navigator.clipboard.writeText(snapshot.account.accountNumber);
    setCopiedNuban(true);
    setTimeout(() => setCopiedNuban(false), 2000);
  };

  const handleDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amtNaira = Number(depositAmount);
    if (!Number.isFinite(amtNaira) || amtNaira <= 0) return;

    setBusy(true);
    try {
      const res = await fetch("/api/wallet/deposit", {
        method: "POST",
        headers: await getCallerHeaders(),
        body: JSON.stringify({
          amountKobo: nairaToKobo(amtNaira),
          senderName: depositSender.trim() || "Sandbox NIP Inflow",
          narration: `NIP Inflow from ${depositSender.trim() || "Sender"}`,
          idempotencyKey: makeIdempotencyKey("dep"),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Deposit failed.", "error");
        return;
      }
      setSnapshot(data.snapshot);
      if (data.transaction) syncTransactionToBudgetLedger(data.transaction);
      setShowDepositModal(false);
      showToast(`Credited ${formatNairaFromKobo(nairaToKobo(amtNaira))} to your virtual NUBAN!`);
    } finally {
      setBusy(false);
    }
  };

  const submitTransfer = async (payload: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = await fetch("/api/wallet/transfer", {
        method: "POST",
        headers: await getCallerHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json();

      if (res.status === 409 && data.code === "SCAM_RISK_WARNING") {
        setScamWarning({
          riskLevel: data.details?.riskLevel || "High",
          confidence: Number(data.details?.confidence || 95),
          triggers: Array.isArray(data.details?.triggers) ? data.details.triggers : [],
          explanation: data.details?.explanation || data.error,
          tips: Array.isArray(data.details?.tips) ? data.details.tips : [],
          pendingPayload: payload,
        });
        return;
      }

      if (!res.ok) {
        showToast(data.error || "Transfer failed.", "error");
        return;
      }

      setSnapshot(data.snapshot);
      if (data.transaction) syncTransactionToBudgetLedger(data.transaction);
      setScamWarning(null);
      setAccountNumber("");
      setResolvedName("");
      setTransferAmount("");
      setTransferNarration("");
      setTransferPin("");
      showToast(
        `Transfer of ${formatNairaFromKobo(data.transaction.amountKobo)} sent & synced to Budget Ledger!`
      );
    } finally {
      setBusy(false);
    }
  };

  const handleTransferForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const amtNaira = Number(transferAmount);
    if (!Number.isFinite(amtNaira) || amtNaira <= 0) return;

    await submitTransfer({
      bankCode,
      accountNumber,
      recipientName: resolvedName || "Verified Recipient",
      amountKobo: nairaToKobo(amtNaira),
      narration: transferNarration.trim() || "NIP Transfer",
      pin: transferPin,
      idempotencyKey: makeIdempotencyKey("trf"),
      confirmHighRisk: false,
    });
  };

  const handlePayBill = async (e: React.FormEvent) => {
    e.preventDefault();
    const amtNaira = Number(billAmount);
    if (!Number.isFinite(amtNaira) || amtNaira <= 0) return;

    setBusy(true);
    try {
      const res = await fetch("/api/wallet/bills", {
        method: "POST",
        headers: await getCallerHeaders(),
        body: JSON.stringify({
          category: billCategory,
          provider: billProvider,
          customerRef: billCustomerRef.trim(),
          amountKobo: nairaToKobo(amtNaira),
          pin: billPin,
          idempotencyKey: makeIdempotencyKey("bill"),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Bill payment failed.", "error");
        return;
      }
      setSnapshot(data.snapshot);
      if (data.transaction) {
        syncTransactionToBudgetLedger(data.transaction);
        if (data.transaction.token) {
          setLastToken({ provider: billProvider, token: data.transaction.token });
        }
      }
      setBillCustomerRef("");
      setBillPin("");
      showToast(`${billProvider} payment completed & logged to Budget Ledger!`);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateVault = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetNaira = Number(vaultTarget);
    if (!vaultName.trim() || !Number.isFinite(targetNaira) || targetNaira <= 0) return;

    setBusy(true);
    try {
      const res = await fetch("/api/wallet/vaults", {
        method: "POST",
        headers: await getCallerHeaders(),
        body: JSON.stringify({
          action: "CREATE",
          name: vaultName.trim(),
          targetKobo: nairaToKobo(targetNaira),
          lockDays: Number(vaultLockDays) || 0,
          autoSavePct: Number(vaultAutoSavePct) || 0,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Could not create vault.", "error");
        return;
      }
      setSnapshot(data.snapshot);
      setVaultName("");
      addXP(15, "Target Savings Vault Created");
      showToast(`Created Target Vault "${data.vault.name}"!`);
    } finally {
      setBusy(false);
    }
  };

  const handleVaultMove = async (vaultId: string, action: "FUND" | "WITHDRAW") => {
    const amtNaira = Number(vaultActionAmounts[vaultId] || 0);
    if (!Number.isFinite(amtNaira) || amtNaira <= 0) {
      showToast("Enter a valid Naira amount for this vault.", "info");
      return;
    }
    if (!/^\d{4}$/.test(vaultPin)) {
      showToast("Enter your 4-digit transaction PIN first.", "info");
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/wallet/vaults", {
        method: "POST",
        headers: await getCallerHeaders(),
        body: JSON.stringify({
          action,
          vaultId,
          amountKobo: nairaToKobo(amtNaira),
          pin: vaultPin,
          idempotencyKey: makeIdempotencyKey(action.toLowerCase()),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || `Vault ${action.toLowerCase()} failed.`, "error");
        return;
      }
      setSnapshot(data.snapshot);
      setVaultActionAmounts((prev) => ({ ...prev, [vaultId]: "" }));
      showToast(
        action === "FUND"
          ? `Locked ${formatNairaFromKobo(nairaToKobo(amtNaira))} into savings vault!`
          : `Withdrew ${formatNairaFromKobo(nairaToKobo(amtNaira))} back to wallet.`
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSetPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/wallet/pin", {
        method: "POST",
        headers: await getCallerHeaders(),
        body: JSON.stringify({
          pin: newPin,
          ...(snapshot?.account.hasPin ? { currentPin } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Unable to update PIN.", "error");
        return;
      }
      setSnapshot(data.snapshot);
      setNewPin("");
      setCurrentPin("");
      showToast("4-digit Transaction PIN hashed & saved securely!");
    } finally {
      setBusy(false);
    }
  };

  const handleKycUpgrade = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/wallet/kyc", {
        method: "POST",
        headers: await getCallerHeaders(),
        body: JSON.stringify({ idType: kycType, idNumber: kycNumber }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "KYC verification failed.", "error");
        return;
      }
      setSnapshot(data.snapshot);
      setKycNumber("");
      addXP(25, "KYC Tier Upgraded");
      showToast(`${kycType} verified! Account upgraded to ${KYC_TIER_POLICIES[data.snapshot.account.kycTier as keyof typeof KYC_TIER_POLICIES].label}.`);
    } finally {
      setBusy(false);
    }
  };

  if (loading || !snapshot) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="flex flex-col items-center gap-3 text-muted-foreground">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
          <p className="text-xs font-medium">Provisioning Virtual NUBAN & Double-Entry Ledger...</p>
        </div>
      </div>
    );
  }

  const { account } = snapshot;
  const tierPolicy = KYC_TIER_POLICIES[account.kycTier];
  const dailyPct = Math.min(
    100,
    Math.round((account.dailyOutflowUsedKobo / account.dailyOutflowLimitKobo) * 100)
  );

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-14">
      {/* Toast Notification */}
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            className={cn(
              "fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl border text-xs font-semibold shadow-2xl flex items-center gap-2 backdrop-blur-xl max-w-md",
              toast.type === "error"
                ? "bg-destructive/15 text-destructive border-destructive/30"
                : toast.type === "success"
                ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                : "bg-card text-foreground border-border"
            )}
          >
            {toast.type === "error" ? (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            ) : (
              <ShieldCheck className="w-4 h-4 shrink-0" />
            )}
            <span>{toast.message}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* PIN Setup Reminder Banner */}
      {!account.hasPin && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <KeyRound className="w-5 h-5 text-amber-500 shrink-0" />
            <div>
              <p className="text-sm font-bold text-foreground">Set your 4-digit Transaction PIN</p>
              <p className="text-xs text-muted-foreground">
                Required before sending NIP transfers, paying bills, or locking Target Savings Vaults.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab("security")}
            className="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 font-bold text-xs hover:opacity-95 transition shrink-0"
          >
            Set PIN Now
          </button>
        </div>
      )}

      {/* Hero Virtual NUBAN Banking Card */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-3xl border border-primary/25 bg-gradient-to-br from-emerald-950/80 via-card to-card p-6 md:p-7 shadow-xl relative overflow-hidden">
          <div className="absolute -right-12 -top-12 w-52 h-52 rounded-full bg-primary/15 blur-3xl pointer-events-none" />

          <div className="flex items-start justify-between gap-3 flex-wrap relative z-10">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-primary/15 border border-primary/30 flex items-center justify-center text-primary">
                <Landmark className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-primary">
                    {account.bankName}
                  </span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/25">
                    {runtimeMode && runtimeMode.provider !== "sandbox"
                      ? `Live ${runtimeMode.provider.toUpperCase()} Rail`
                      : runtimeMode?.storage === "postgres"
                        ? "Stage 3 PostgreSQL + Sandbox"
                        : "Stage 3 Ready (Sandbox)"}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">{account.holderName}</p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-full bg-card/80 border border-border text-foreground">
                <BadgeCheck className="w-3.5 h-3.5 text-primary" />
                {tierPolicy.label}
              </span>
              <button
                type="button"
                onClick={loadWallet}
                className="p-2 rounded-xl border border-border bg-card/70 hover:bg-muted transition"
                title="Refresh ledger"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="mt-6 flex flex-col sm:flex-row sm:items-end justify-between gap-5 relative z-10">
            <div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground font-medium">
                <span>Available Naira Balance</span>
                <button
                  type="button"
                  onClick={() => setHideBalance((v) => !v)}
                  className="hover:text-foreground transition"
                  aria-label="Toggle balance visibility"
                >
                  {hideBalance ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                </button>
              </div>
              <p className="text-3xl md:text-4xl font-black tracking-tight tabular-nums mt-1">
                {hideBalance ? "₦••••••" : formatNairaFromKobo(account.balanceKobo)}
              </p>
              <div className="flex items-center gap-3 mt-3 flex-wrap">
                <button
                  type="button"
                  onClick={handleCopyNuban}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-background/70 border border-border hover:border-primary/40 text-xs font-mono transition"
                >
                  <span className="text-muted-foreground">NUBAN:</span>
                  <span className="font-bold text-foreground">{account.accountNumber}</span>
                  {copiedNuban ? (
                    <Check className="w-3.5 h-3.5 text-primary" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-muted-foreground" />
                  )}
                </button>
                <span className="text-xs text-muted-foreground">
                  Locked in Vaults:{" "}
                  <strong className="text-foreground font-mono">
                    {hideBalance ? "₦••••" : formatNairaFromKobo(account.totalVaultBalanceKobo)}
                  </strong>
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              {runtimeMode && runtimeMode.provider !== "sandbox" ? (
                <button
                  type="button"
                  onClick={handleCopyNuban}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-95 transition shadow-md shadow-primary/20"
                >
                  {copiedNuban ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  {copiedNuban ? "NUBAN Copied" : "Copy NUBAN to Fund"}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowDepositModal(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-95 transition shadow-md shadow-primary/20"
                >
                  <Plus className="w-4 h-4" />
                  Fund Wallet
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveTab("transfer")}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold transition"
              >
                <Send className="w-3.5 h-3.5 text-primary" />
                Transfer
              </button>
            </div>
          </div>
        </div>

        {/* Right Telemetry Card: Daily CBN Limit + Double-Entry Proof */}
        <div className="surface-card rounded-3xl p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                CBN Daily Outflow Limit
              </span>
              <span className="text-xs font-mono font-bold text-primary">{dailyPct}%</span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-muted overflow-hidden">
              <div
                className={cn(
                  "h-full rounded-full transition-all duration-500",
                  dailyPct > 85 ? "bg-destructive" : "bg-primary"
                )}
                style={{ width: `${dailyPct}%` }}
              />
            </div>
            <div className="flex justify-between text-[11px] text-muted-foreground tabular-nums">
              <span>Used: {formatNairaFromKobo(account.dailyOutflowUsedKobo)}</span>
              <span>Limit: {formatNairaFromKobo(account.dailyOutflowLimitKobo)}</span>
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-muted/40 border border-border space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-foreground flex items-center gap-1.5">
                <BookOpenCheck className="w-4 h-4 text-primary" />
                Double-Entry Integrity
              </span>
              <span
                className={cn(
                  "text-[10px] font-bold px-2 py-0.5 rounded-full border",
                  snapshot.ledgerBalanced
                    ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                    : "bg-destructive/10 text-destructive border-destructive/20"
                )}
              >
                {snapshot.ledgerBalanced ? "BALANCED" : "IMBALANCED"}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground font-mono">
              Debits = Credits = {formatNairaFromKobo(snapshot.totalDebitsKobo)}
            </p>
            <p className="text-[11px] text-muted-foreground">
              Integer kobo accounting • Idempotency enforced • Auto-syncs to Budget Ledger
            </p>
          </div>
        </div>
      </div>

      {/* Electricity Token Banner (when purchased) */}
      {lastToken && (
        <div className="surface-card rounded-2xl p-4 border-primary/30 bg-primary/5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-primary">
              Prepaid Electricity Token ({lastToken.provider})
            </p>
            <p className="text-lg font-mono font-black tracking-widest mt-1 text-foreground">
              {lastToken.token}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(lastToken.token);
              showToast("Electricity token copied!");
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold"
          >
            <Copy className="w-3.5 h-3.5" /> Copy Token
          </button>
        </div>
      )}

      {/* Action Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-border pb-3">
        {[
          { id: "transfer" as const, label: "Send Money (NIP)", icon: Send },
          { id: "bills" as const, label: "Pay Bills", icon: Zap },
          { id: "vaults" as const, label: `Savings Vaults (${snapshot.vaults.length})`, icon: Lock },
          { id: "security" as const, label: "PIN, KYC & Ledger", icon: ShieldCheck },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={cn(
              "inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold border transition-all",
              activeTab === tab.id
                ? "bg-primary text-primary-foreground border-primary shadow-sm"
                : "bg-card border-border text-muted-foreground hover:text-foreground hover:bg-muted"
            )}
          >
            <tab.icon className="w-3.5 h-3.5" />
            {tab.label}
          </button>
        ))}
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left 2 Columns: Active Banking Action */}
        <div className="lg:col-span-2 space-y-6">
          {activeTab === "transfer" && (
            <div className="surface-card rounded-2xl p-6 space-y-5">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h2 className="text-lg font-bold">Instant Nigerian Bank Transfer (NIP)</h2>
                  <p className="text-xs text-muted-foreground">
                    Protected by Pre-Transfer Scam Shield & 4-digit scrypt PIN verification.
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-500 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-full">
                  <ShieldCheck className="w-3.5 h-3.5" /> Scam Shield Active
                </span>
              </div>

              <form onSubmit={handleTransferForm} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-semibold text-muted-foreground block mb-1.5">
                      Destination Bank
                    </label>
                    <select
                      value={bankCode}
                      onChange={(e) => setBankCode(e.target.value)}
                      className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm outline-none focus:ring-2 focus:ring-primary/40"
                    >
                      {banks.map((b) => (
                        <option key={b.code} value={b.code}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-muted-foreground block mb-1.5">
                      10-Digit NUBAN Account Number
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={10}
                      placeholder="0123456789"
                      value={accountNumber}
                      onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, ""))}
                      className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm font-mono outline-none focus:ring-2 focus:ring-primary/40"
                      required
                    />
                  </div>
                </div>

                {/* Resolved Name Enquiry Result */}
                {(resolvingName || resolvedName) && (
                  <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">Account Name Enquiry:</span>
                    {resolvingName ? (
                      <span className="inline-flex items-center gap-1.5 text-primary font-semibold">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" /> Resolving...
                      </span>
                    ) : (
                      <span className="font-bold text-emerald-400">{resolvedName}</span>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-semibold text-muted-foreground block mb-1.5">
                      Amount (₦)
                    </label>
                    <input
                      type="number"
                      min="100"
                      step="any"
                      placeholder="5000"
                      value={transferAmount}
                      onChange={(e) => setTransferAmount(e.target.value)}
                      className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm font-mono outline-none focus:ring-2 focus:ring-primary/40"
                      required
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-muted-foreground block mb-1.5">
                      4-Digit Transaction PIN
                    </label>
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={4}
                      placeholder="••••"
                      value={transferPin}
                      onChange={(e) => setTransferPin(e.target.value.replace(/\D/g, ""))}
                      className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm font-mono tracking-widest outline-none focus:ring-2 focus:ring-primary/40"
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold text-muted-foreground block mb-1.5">
                    Narration (Tip: Try typing &ldquo;urgent ponzi double your money activation fee&rdquo; to test Scam Shield!)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Lunch at Chicken Republic or Hostel Rent"
                    value={transferNarration}
                    onChange={(e) => setTransferNarration(e.target.value)}
                    className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm outline-none focus:ring-2 focus:ring-primary/40"
                    required
                  />
                </div>

                <button
                  type="submit"
                  disabled={busy || accountNumber.length !== 10 || transferPin.length !== 4}
                  className="w-full py-3 rounded-xl bg-primary text-primary-foreground font-bold text-sm hover:opacity-95 transition flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  Send Money Instantly
                </button>
              </form>
            </div>
          )}

          {activeTab === "bills" && (
            <div className="surface-card rounded-2xl p-6 space-y-5">
              <div>
                <h2 className="text-lg font-bold">Bills &amp; Utilities (VTpass Sandbox)</h2>
                <p className="text-xs text-muted-foreground">
                  Buy Airtime, Data, Prepaid Electricity (with 20-digit STS token), or Cable TV.
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(
                  [
                    { id: "AIRTIME", label: "Airtime", icon: Smartphone },
                    { id: "DATA", label: "Data", icon: Wifi },
                    { id: "ELECTRICITY", label: "Electricity", icon: Zap },
                    { id: "CABLE", label: "Cable TV", icon: Tv },
                  ] as const
                ).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      setBillCategory(cat.id);
                      setBillProvider(billProviders[cat.id][0]);
                    }}
                    className={cn(
                      "p-3 rounded-xl border text-xs font-semibold flex flex-col items-center gap-1.5 transition",
                      billCategory === cat.id
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-background hover:bg-muted text-muted-foreground"
                    )}
                  >
                    <cat.icon className="w-4 h-4" />
                    {cat.label}
                  </button>
                ))}
              </div>

              <form onSubmit={handlePayBill} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-semibold text-muted-foreground block mb-1.5">
                      Provider
                    </label>
                    <select
                      value={billProvider}
                      onChange={(e) => setBillProvider(e.target.value)}
                      className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm outline-none focus:ring-2 focus:ring-primary/40"
                    >
                      {billProviders[billCategory].map((prov) => (
                        <option key={prov} value={prov}>
                          {prov}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-muted-foreground block mb-1.5">
                      {billCategory === "ELECTRICITY"
                        ? "Prepaid Meter Number"
                        : billCategory === "CABLE"
                        ? "Smartcard / IUC Number"
                        : "Phone Number"}
                    </label>
                    <input
                      type="text"
                      placeholder={
                        billCategory === "ELECTRICITY" ? "45012345678" : "08012345678"
                      }
                      value={billCustomerRef}
                      onChange={(e) => setBillCustomerRef(e.target.value)}
                      className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm font-mono outline-none focus:ring-2 focus:ring-primary/40"
                      required
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-semibold text-muted-foreground block mb-1.5">
                      Amount (₦)
                    </label>
                    <input
                      type="number"
                      min="100"
                      value={billAmount}
                      onChange={(e) => setBillAmount(e.target.value)}
                      className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm font-mono outline-none focus:ring-2 focus:ring-primary/40"
                      required
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-muted-foreground block mb-1.5">
                      4-Digit Transaction PIN
                    </label>
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={4}
                      placeholder="••••"
                      value={billPin}
                      onChange={(e) => setBillPin(e.target.value.replace(/\D/g, ""))}
                      className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm font-mono tracking-widest outline-none focus:ring-2 focus:ring-primary/40"
                      required
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={busy || billPin.length !== 4}
                  className="w-full py-3 rounded-xl bg-primary text-primary-foreground font-bold text-sm hover:opacity-95 transition flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
                  Pay {billProvider}
                </button>
              </form>
            </div>
          )}

          {activeTab === "vaults" && (
            <div className="space-y-6">
              <div className="surface-card rounded-2xl p-6 space-y-4">
                <div>
                  <h2 className="text-lg font-bold">Create Target Savings Vault</h2>
                  <p className="text-xs text-muted-foreground">
                    Enforce your 50/30/20 rule with time-locked vaults and optional deposit auto-save.
                  </p>
                </div>

                <form onSubmit={handleCreateVault} className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <input
                    type="text"
                    placeholder="Vault Name (e.g. School Fees / Rent)"
                    value={vaultName}
                    onChange={(e) => setVaultName(e.target.value)}
                    className="sm:col-span-2 bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm outline-none focus:ring-2 focus:ring-primary/40"
                    required
                  />
                  <div>
                    <label className="text-[11px] text-muted-foreground block mb-1">Target Amount (₦)</label>
                    <input
                      type="number"
                      min="1000"
                      value={vaultTarget}
                      onChange={(e) => setVaultTarget(e.target.value)}
                      className="w-full bg-background border border-border rounded-xl px-3.5 py-2 text-sm font-mono outline-none"
                      required
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[11px] text-muted-foreground block mb-1">Lock (Days)</label>
                      <input
                        type="number"
                        min="0"
                        max="365"
                        value={vaultLockDays}
                        onChange={(e) => setVaultLockDays(e.target.value)}
                        className="w-full bg-background border border-border rounded-xl px-3 py-2 text-sm font-mono outline-none"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-muted-foreground block mb-1">Auto-Save %</label>
                      <input
                        type="number"
                        min="0"
                        max="50"
                        value={vaultAutoSavePct}
                        onChange={(e) => setVaultAutoSavePct(e.target.value)}
                        className="w-full bg-background border border-border rounded-xl px-3 py-2 text-sm font-mono outline-none"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="sm:col-span-2 py-2.5 rounded-xl bg-primary text-primary-foreground font-bold text-xs hover:opacity-95 transition"
                  >
                    Create Locked Vault (+15 XP)
                  </button>
                </form>
              </div>

              {snapshot.vaults.length > 0 && (
                <div className="surface-card rounded-2xl p-6 space-y-4">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <h3 className="text-sm font-bold">Your Active Vaults</h3>
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={4}
                      placeholder="Enter 4-digit PIN for vault moves"
                      value={vaultPin}
                      onChange={(e) => setVaultPin(e.target.value.replace(/\D/g, ""))}
                      className="bg-background border border-border rounded-xl px-3 py-1.5 text-xs font-mono outline-none w-56"
                    />
                  </div>

                  <div className="space-y-3">
                    {snapshot.vaults.map((v) => {
                      const pct = Math.min(100, Math.round((v.balanceKobo / Math.max(1, v.targetKobo)) * 100));
                      const isLocked = Boolean(
                        v.lockedUntil && (nowTs === 0 || new Date(v.lockedUntil).getTime() > nowTs)
                      );
                      return (
                        <div key={v.id} className="p-4 rounded-2xl border border-border bg-background/60 space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="text-sm font-bold text-foreground flex items-center gap-1.5">
                                <Lock className="w-3.5 h-3.5 text-primary" /> {v.name}
                              </p>
                              <p className="text-[11px] text-muted-foreground mt-0.5">
                                {isLocked && v.lockedUntil
                                  ? `Locked until ${new Date(v.lockedUntil).toLocaleDateString()}`
                                  : "Flexible (unlocked)"}
                                {v.autoSavePct > 0 ? ` • Auto-saves ${v.autoSavePct}% of deposits` : ""}
                              </p>
                            </div>
                            <div className="text-right font-mono">
                              <p className="text-sm font-bold text-emerald-500">
                                {formatNairaFromKobo(v.balanceKobo)}
                              </p>
                              <p className="text-[10px] text-muted-foreground">
                                of {formatNairaFromKobo(v.targetKobo)} ({pct}%)
                              </p>
                            </div>
                          </div>

                          <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                            <div className="h-full bg-primary rounded-full" style={{ width: `${pct}%` }} />
                          </div>

                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              min="100"
                              placeholder="Amount (₦)"
                              value={vaultActionAmounts[v.id] || ""}
                              onChange={(e) =>
                                setVaultActionAmounts((prev) => ({ ...prev, [v.id]: e.target.value }))
                              }
                              className="flex-1 bg-card border border-border rounded-lg px-3 py-1.5 text-xs font-mono outline-none"
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleVaultMove(v.id, "FUND")}
                              className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold"
                            >
                              Lock Funds
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleVaultMove(v.id, "WITHDRAW")}
                              className="px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-muted text-xs font-semibold"
                            >
                              Withdraw
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === "security" && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* PIN Card */}
                <div className="surface-card rounded-2xl p-6 space-y-4">
                  <div className="flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-primary" />
                    <h3 className="text-sm font-bold">
                      {account.hasPin ? "Change Transaction PIN" : "Create Transaction PIN"}
                    </h3>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Hashed server-side using salted <code className="font-mono">scrypt</code> with 5-attempt lockout protection.
                  </p>
                  <form onSubmit={handleSetPin} className="space-y-3">
                    {account.hasPin && (
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={4}
                        placeholder="Current 4-digit PIN"
                        value={currentPin}
                        onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, ""))}
                        className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm font-mono tracking-widest outline-none"
                        required
                      />
                    )}
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={4}
                      placeholder="New 4-digit PIN (avoid 1234/0000)"
                      value={newPin}
                      onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ""))}
                      className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm font-mono tracking-widest outline-none"
                      required
                    />
                    <button
                      type="submit"
                      disabled={busy || newPin.length !== 4}
                      className="w-full py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold disabled:opacity-50"
                    >
                      {account.hasPin ? "Update PIN" : "Save Transaction PIN"}
                    </button>
                  </form>
                </div>

                {/* KYC Upgrade Card */}
                <div className="surface-card rounded-2xl p-6 space-y-4">
                  <div className="flex items-center gap-2">
                    <BadgeCheck className="w-4 h-4 text-primary" />
                    <h3 className="text-sm font-bold">CBN KYC Tier Upgrade (Dojah Sandbox)</h3>
                  </div>
                  <div className="text-xs text-muted-foreground space-y-1">
                    <p>
                      BVN: {account.bvnVerified ? <strong className="text-emerald-500">Verified (••••{account.bvnLast4})</strong> : "Not verified"}
                    </p>
                    <p>
                      NIN: {account.ninVerified ? <strong className="text-emerald-500">Verified (••••{account.ninLast4})</strong> : "Not verified"}
                    </p>
                  </div>
                  <form onSubmit={handleKycUpgrade} className="space-y-3">
                    <div className="flex gap-2">
                      {(["BVN", "NIN"] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setKycType(t)}
                          className={cn(
                            "flex-1 py-1.5 rounded-lg text-xs font-bold border",
                            kycType === t
                              ? "border-primary bg-primary/10 text-primary"
                              : "border-border bg-background text-muted-foreground"
                          )}
                        >
                          Verify {t}
                        </button>
                      ))}
                    </div>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={11}
                      placeholder={`Enter 11-digit sandbox ${kycType}`}
                      value={kycNumber}
                      onChange={(e) => setKycNumber(e.target.value.replace(/\D/g, ""))}
                      className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm font-mono outline-none"
                      required
                    />
                    <button
                      type="submit"
                      disabled={busy || kycNumber.length !== 11}
                      className="w-full py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold disabled:opacity-50"
                    >
                      Verify {kycType} &amp; Upgrade Limit (+25 XP)
                    </button>
                  </form>
                </div>
              </div>

              {/* Double-Entry Ledger Audit Table */}
              <div className="surface-card rounded-2xl p-6 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold flex items-center gap-2">
                    <BookOpenCheck className="w-4 h-4 text-primary" /> Double-Entry Ledger Audit Log
                  </h3>
                  <span className="text-[11px] font-mono text-emerald-500 font-bold">
                    {snapshot.ledgerEntries.length} rows • Balanced
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border">
                      <tr>
                        <th className="py-2 pr-3">Reference</th>
                        <th className="py-2 pr-3">Ledger Account</th>
                        <th className="py-2 pr-3">Side</th>
                        <th className="py-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50 font-mono">
                      {snapshot.ledgerEntries.slice(0, 14).map((entry) => (
                        <tr key={entry.id}>
                          <td className="py-2 pr-3 text-muted-foreground">{entry.reference}</td>
                          <td className="py-2 pr-3 text-foreground">{entry.ledgerAccount}</td>
                          <td className="py-2 pr-3">
                            <span
                              className={cn(
                                "px-1.5 py-0.5 rounded text-[10px] font-bold",
                                entry.direction === "CREDIT"
                                  ? "bg-emerald-500/10 text-emerald-500"
                                  : "bg-rose-500/10 text-rose-500"
                              )}
                            >
                              {entry.direction}
                            </span>
                          </td>
                          <td className="py-2 text-right">{formatNairaFromKobo(entry.amountKobo)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {runtimeMode && (
                <div className="surface-card rounded-2xl p-6 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <h3 className="text-sm font-bold">Stage 3 Live Infrastructure Status</h3>
                      <p className="text-[11px] text-muted-foreground">
                        Auto-switches from Sandbox to Live rails as soon as environment keys are configured.
                      </p>
                    </div>
                    <span className="text-[10px] font-mono px-2.5 py-1 rounded-full bg-primary/10 text-primary border border-primary/20">
                      Webhook: /api/wallet/webhooks/baas
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                    {[
                      {
                        label: "Ledger DB",
                        value: runtimeMode.storage === "postgres" ? "PostgreSQL ACID" : "Sandbox Memory",
                        live: runtimeMode.storage === "postgres",
                      },
                      {
                        label: "BaaS Rail",
                        value: runtimeMode.provider.toUpperCase(),
                        live: runtimeMode.provider !== "sandbox",
                      },
                      {
                        label: "Bills Engine",
                        value: runtimeMode.billsProvider === "vtpass" ? "VTpass Live" : "Sandbox",
                        live: runtimeMode.billsProvider === "vtpass",
                      },
                      {
                        label: "KYC Engine",
                        value:
                          runtimeMode.kycProvider === "dojah"
                            ? "Dojah Live"
                            : runtimeMode.kycProvider === "monnify"
                              ? "Monnify Live"
                              : "Sandbox",
                        live: runtimeMode.kycProvider !== "sandbox",
                      },
                      {
                        label: "Auth Mode",
                        value:
                          runtimeMode.authMode === "firebase-jwt-strict"
                            ? "Firebase JWT Strict"
                            : runtimeMode.authMode === "firebase-jwt-optional"
                              ? "Firebase JWT Ready"
                              : "Sandbox Header",
                        live: runtimeMode.authMode.startsWith("firebase-jwt"),
                      },
                      {
                        label: "Rate Limiter & Hooks",
                        value:
                          runtimeMode.rateLimitStore === "upstash-redis" && runtimeMode.webhooksConfigured
                            ? "Redis + HMAC Armed"
                            : runtimeMode.webhooksConfigured
                              ? "HMAC Webhooks Armed"
                              : "Local Window",
                        live: runtimeMode.rateLimitStore === "upstash-redis" || runtimeMode.webhooksConfigured,
                      },
                    ].map((item) => (
                      <div
                        key={item.label}
                        className="p-3 rounded-xl border border-border bg-background/60 flex flex-col gap-1"
                      >
                        <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
                          {item.label}
                        </span>
                        <span
                          className={cn(
                            "text-xs font-bold font-mono",
                            item.live ? "text-emerald-500" : "text-amber-500"
                          )}
                        >
                          {item.value}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Column: Live Wallet Transaction Feed */}
        <div className="surface-card rounded-2xl p-6 flex flex-col">
          <div className="flex items-center justify-between pb-3 border-b border-border mb-4">
            <div>
              <h3 className="text-sm font-bold">Recent Banking Activity</h3>
              <p className="text-[11px] text-muted-foreground">Auto-synced with Budget Ledger</p>
            </div>
            <span className="text-[11px] font-mono text-muted-foreground">
              {snapshot.transactions.length} txns
            </span>
          </div>

          <div className="space-y-2.5 flex-1 overflow-y-auto max-h-[540px] pr-1">
            {snapshot.transactions.map((tx) => {
              const isCredit = tx.type === "DEPOSIT" || tx.type === "TRANSFER_IN" || tx.type === "VAULT_UNLOCK";
              return (
                <div
                  key={tx.id}
                  className="p-3 rounded-xl border border-border/70 bg-background/60 flex items-start justify-between gap-2.5"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className={cn(
                        "w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5",
                        isCredit
                          ? "bg-emerald-500/10 text-emerald-500"
                          : "bg-rose-500/10 text-rose-500"
                      )}
                    >
                      {isCredit ? (
                        <ArrowDownLeft className="w-4 h-4" />
                      ) : (
                        <ArrowUpRight className="w-4 h-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-foreground truncate">
                        {tx.counterpartyName}
                      </p>
                      <p className="text-[11px] text-muted-foreground truncate">{tx.narration}</p>
                      <p className="text-[10px] text-muted-foreground font-mono mt-0.5">
                        {tx.reference}
                        {tx.feeKobo > 0 ? ` • Fee ${formatNairaFromKobo(tx.feeKobo)}` : ""}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0 font-mono">
                    <p
                      className={cn(
                        "text-xs font-bold",
                        isCredit ? "text-emerald-500" : "text-foreground"
                      )}
                    >
                      {isCredit ? "+" : "-"}
                      {formatNairaFromKobo(tx.amountKobo)}
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      {new Date(tx.createdAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Simulated NIP Deposit Modal */}
      <AnimatePresence>
        {showDepositModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/80 backdrop-blur-md">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="w-full max-w-md rounded-3xl border border-border bg-card p-6 shadow-2xl space-y-4"
            >
              <div>
                <h3 className="text-lg font-bold">Simulate Incoming NIP Deposit</h3>
                <p className="text-xs text-muted-foreground mt-1">
                  Credits your virtual NUBAN ({account.accountNumber}) through the double-entry ledger.
                </p>
              </div>
              <form onSubmit={handleDeposit} className="space-y-3">
                <div>
                  <label className="text-xs font-semibold text-muted-foreground block mb-1">
                    Sender Name
                  </label>
                  <input
                    type="text"
                    value={depositSender}
                    onChange={(e) => setDepositSender(e.target.value)}
                    className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm outline-none"
                    required
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-muted-foreground block mb-1">
                    Amount (₦)
                  </label>
                  <input
                    type="number"
                    min="500"
                    value={depositAmount}
                    onChange={(e) => setDepositAmount(e.target.value)}
                    className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm font-mono outline-none"
                    required
                  />
                </div>
                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowDepositModal(false)}
                    className="flex-1 py-2.5 rounded-xl border border-border text-xs font-semibold hover:bg-muted"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="flex-1 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold disabled:opacity-50"
                  >
                    Credit Wallet
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Pre-Transfer Scam Shield Intercept Modal */}
      <AnimatePresence>
        {scamWarning && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/85 backdrop-blur-md">
            <motion.div
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.94 }}
              className="w-full max-w-md rounded-3xl border border-destructive/40 bg-card p-6 shadow-2xl space-y-4"
            >
              <div className="flex items-center gap-3 text-destructive">
                <div className="w-11 h-11 rounded-2xl bg-destructive/15 border border-destructive/30 flex items-center justify-center">
                  <ShieldAlert className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-base font-black uppercase">Scam Shield Intercept</h3>
                  <p className="text-xs text-muted-foreground">
                    {scamWarning.riskLevel} Risk ({scamWarning.confidence}% confidence)
                  </p>
                </div>
              </div>

              <p className="text-xs text-foreground leading-relaxed">{scamWarning.explanation}</p>

              {scamWarning.triggers.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {scamWarning.triggers.map((kw) => (
                    <span
                      key={kw}
                      className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-destructive/10 text-destructive border border-destructive/20"
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              )}

              <div className="flex flex-col gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setScamWarning(null)}
                  className="w-full py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold"
                >
                  Cancel Transfer (Recommended)
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    submitTransfer({ ...scamWarning.pendingPayload, confirmHighRisk: true })
                  }
                  className="w-full py-2 rounded-xl border border-destructive/30 text-destructive text-xs font-semibold hover:bg-destructive/10"
                >
                  I Verified Recipient — Proceed Anyway
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
