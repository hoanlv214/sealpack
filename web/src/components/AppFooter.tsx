import type { MouseEvent } from "react";
import { ExternalLink } from "lucide-react";
import { LEGAL_META, type LegalDocId } from "../config/legalContent";
import { useNetwork } from "../context/NetworkContext";
import { soundEngine } from "../services/sound";
import { cn } from "../utils/cn";

export interface AppFooterProps {
  activeLegalDoc: LegalDocId | null;
  onOpenLegal: (doc: LegalDocId) => void;
}

export function AppFooter({ activeLegalDoc, onOpenLegal }: AppFooterProps) {
  const { networkConfig } = useNetwork();

  const handleLegalClick = (e: MouseEvent<HTMLAnchorElement>, doc: LegalDocId) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    soundEngine.playClick();
    onOpenLegal(doc);
  };

  return (
    <footer
      className="border-t border-white/[0.07] bg-[#0B1015]/80 mt-auto"
      data-testid="app-footer"
    >
      <div className="max-w-[1360px] mx-auto px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-[12px] text-slate-400">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="font-semibold text-slate-200">
            © 2026 {LEGAL_META.brandName}
          </span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className="mono inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-[#11171D] px-2 py-0.5 text-[10.5px] text-slate-300">
            <span
              className={cn("net-dot", networkConfig.isMainnet && "is-mainnet")}
              aria-hidden="true"
            />
            <span>{networkConfig.displayName}</span>
          </span>
          <span className="hidden md:inline text-slate-500">
            Provably Fair Sealed Gacha on Arc &amp; Walrus
          </span>
        </div>

        <nav
          aria-label="Legal and explorer links"
          className="flex flex-wrap items-center gap-4"
        >
          <a
            href="/terms"
            onClick={(e) => handleLegalClick(e, "terms")}
            data-testid="footer-terms-link"
            className={cn(
              "no-underline transition-colors",
              activeLegalDoc === "terms"
                ? "text-[#C7F284] font-semibold"
                : "text-slate-400 hover:text-white",
            )}
          >
            Terms of Use
          </a>
          <a
            href="/privacy"
            onClick={(e) => handleLegalClick(e, "privacy")}
            data-testid="footer-privacy-link"
            className={cn(
              "no-underline transition-colors",
              activeLegalDoc === "privacy"
                ? "text-[#C7F284] font-semibold"
                : "text-slate-400 hover:text-white",
            )}
          >
            Privacy Policy
          </a>
          <a
            href={networkConfig.arc.explorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-slate-400 hover:text-white no-underline transition-colors"
          >
            <span>{networkConfig.isMainnet ? "ArcScan" : "ArcScan Testnet"}</span>
            <ExternalLink size={11} />
          </a>
        </nav>
      </div>
    </footer>
  );
}
