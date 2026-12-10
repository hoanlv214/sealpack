import { useEffect } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeftRight,
  BookOpen,
  Coins,
  ExternalLink,
  Gift,
  HelpCircle,
  Sparkles,
  Swords,
  Trophy,
  X,
} from "lucide-react";
import { useNetwork } from "../context/NetworkContext";

interface HowItWorksModalProps {
  onClose: () => void;
}

const TERMS = [
  {
    icon: Sparkles,
    title: "Pre-Sealed Packs (Arc + Walrus)",
    desc: "Every 100-slot batch is shuffled and sealed on Walrus before anyone pays. When you pay with Arc Testnet USDC, your transaction block hash picks a slot deterministically so odds cannot be rigged.",
  },
  {
    icon: Gift,
    title: "Daily Free Capsule & Streaks (00:00 UTC)",
    desc: "Claim 1 free collectible-only slab every UTC calendar day with zero USDC required to build Daily Streaks (+20–50 XP) and unlock streak cosmetics. Excluded from USDC buybacks.",
  },
  {
    icon: Coins,
    title: "Instant Buyback (90–92% FMV · Real USDC Only)",
    desc: "Cards pulled with Real USDC carry a Fair Market Value (FMV) and can be sold back to Treasury within 7 days for instant Arc USDC payout. Free, Bot & Promo cards are strictly Collectible-Only.",
  },
  {
    icon: Swords,
    title: "Pack Battles & 3-Step Tie-Breaker",
    desc: "Compete 1V1, 3P, or 4P (Highest or Lowest FMV) for Winner Takes All. Exact ties resolve by: 1) Total FMV → 2) Best single card FMV → 3) Deterministic SHA-256(battleSeed:tie) % tiedSeats.",
  },
  {
    icon: Trophy,
    title: "Grail Vault (Crowd-Funded 1/1 Mythic)",
    desc: "Co-fund a sealed 1/1 Mythic crate starting at $0.05 USDC. When funding reaches 100%, Walrus unseals rev 1 and draws one winner weighted by each contributor's USDC share.",
  },
  {
    icon: ArrowLeftRight,
    title: "Exchange: P2P Trades & Gift Packs",
    desc: "Propose $0-fee atomic 1–6 slab swaps (offered cards lock in TRADE_PENDING until accepted/cancelled) or send sealed Gift Packs that friends open gas-free (7-day refund window if unclaimed).",
  },
  {
    icon: BookOpen,
    title: "Set Binder, Score v1 & Opt-In Public Showcase",
    desc: "Hold unique slabs for rarity points + 25%–100% set bonuses, complete Daily/Weekly Missions, and optionally publish your Collector Profile (#/collector/:wallet) from My Slabs → Share Showcase.",
  },
];

export function HowItWorksModal({ onClose }: HowItWorksModalProps) {
  const { networkConfig } = useNetwork();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const modalContent = (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="How SealPack Works"
      data-testid="how-it-works-modal"
      onClick={onClose}
    >
      <div
        className="modal-card"
        style={{ width: "min(600px, 100%)", maxHeight: "88vh", overflowY: "auto" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <HelpCircle size={19} className="text-[#C7F284]" />
            <h3 className="m-0 text-[17px] font-extrabold text-white">How SealPack Works</h3>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose} aria-label="Close guide">
            <X size={15} />
          </button>
        </div>

        <p className="text-[12.5px] text-slate-300 leading-relaxed m-0 mb-3.5">
          SealPack is a provably fair collectible card-pack machine powered by{" "}
          <strong className="text-white">Arc Testnet USDC</strong> for instant settlement and{" "}
          <strong className="text-white">Walrus</strong> for tamper-proof pre-sealed pack proofs.
        </p>

        <div className="grid gap-2.5">
          {TERMS.map(({ icon: Icon, title, desc }) => (
            <div
              key={title}
              className="rounded-xl border border-white/[0.08] bg-[#0B1015] p-3 flex items-start gap-3"
            >
              <div className="w-8 h-8 rounded-lg bg-[#C7F284]/10 border border-[#C7F284]/25 flex items-center justify-center shrink-0 mt-0.5">
                <Icon size={15} className="text-[#C7F284]" />
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-bold text-white">{title}</div>
                <p className="m-0 mt-0.5 text-[12px] text-slate-400 leading-relaxed">{desc}</p>
              </div>
            </div>
          ))}
        </div>

        {networkConfig.arc.faucetUrl && (
          <div className="mt-4 rounded-xl border border-emerald-400/25 bg-emerald-400/[0.06] p-3 flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0">
              <div className="text-[12px] font-bold text-emerald-300">Need free Testnet USDC?</div>
              <div className="text-[11.5px] text-slate-300">
                Grab 20 free {networkConfig.arc.chainName} USDC from Circle Faucet to try packs, battles, and buybacks.
              </div>
            </div>
            <a
              href={networkConfig.arc.faucetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-primary btn-sm shrink-0"
              style={{ textDecoration: "none" }}
            >
              <span>Circle Faucet</span>
              <ExternalLink size={12} />
            </a>
          </div>
        )}
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(modalContent, document.body) : modalContent;
}
