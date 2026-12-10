import {
  AlertTriangle,
  ArrowLeft,
  ExternalLink,
  FileText,
  Info,
  Mail,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  LEGAL_DOCUMENTS,
  LEGAL_META,
  type LegalCallout,
  type LegalDocId,
} from "../config/legalContent";
import { useNetwork } from "../context/NetworkContext";
import { soundEngine } from "../services/sound";
import { cn } from "../utils/cn";

export interface LegalDocumentPageProps {
  activeDoc: LegalDocId;
  onSelectDoc: (doc: LegalDocId) => void;
  onBack: () => void;
}

function CalloutBox({ callout }: { callout: LegalCallout }) {
  const styles =
    callout.tone === "warning"
      ? "border-amber-400/35 bg-amber-400/10 text-amber-100"
      : callout.tone === "lime"
        ? "border-[#C7F284]/35 bg-[#C7F284]/10 text-slate-100"
        : "border-cyan-400/30 bg-cyan-400/10 text-slate-100";

  const Icon =
    callout.tone === "warning"
      ? AlertTriangle
      : callout.tone === "lime"
        ? Sparkles
        : Info;

  const iconColor =
    callout.tone === "warning"
      ? "text-amber-300"
      : callout.tone === "lime"
        ? "text-[#C7F284]"
        : "text-cyan-300";

  return (
    <div className={cn("mt-3.5 rounded-xl border px-3.5 py-3 text-[12.5px] leading-relaxed", styles)}>
      <div className="flex items-center gap-2 font-bold text-white mb-1">
        <Icon size={14} className={iconColor} />
        <span>{callout.title}</span>
      </div>
      <p className="m-0 text-slate-200/90">{callout.body}</p>
    </div>
  );
}

export function LegalDocumentPage({
  activeDoc,
  onSelectDoc,
  onBack,
}: LegalDocumentPageProps) {
  const { networkConfig } = useNetwork();
  const doc = LEGAL_DOCUMENTS[activeDoc];

  const scrollToSection = (sectionId: string) => {
    soundEngine.playClick();
    const el = document.getElementById(`legal-sec-${sectionId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const explorerBase = networkConfig.arc.explorerUrl.replace(/\/$/, "");
  const suiExplorerBase = networkConfig.walrus.suiExplorerUrl.replace(/\/$/, "");

  const contractRows: Array<{ label: string; value: string; href?: string }> = [
    {
      label: "Active Network",
      value: `${networkConfig.arc.chainName} (Chain ID ${networkConfig.arc.chainId})`,
      href: explorerBase,
    },
    {
      label: "Arc USDC Token",
      value: networkConfig.arc.usdcAddress,
      href: `${explorerBase}/address/${networkConfig.arc.usdcAddress}`,
    },
    ...(networkConfig.arc.vaultRouterAddress
      ? [
          {
            label: "SealPackVaultRouter (Escrow & Buyback)",
            value: networkConfig.arc.vaultRouterAddress,
            href: `${explorerBase}/address/${networkConfig.arc.vaultRouterAddress}`,
          },
        ]
      : []),
    ...(networkConfig.arc.slabContractAddress
      ? [
          {
            label: "SealPackSlab (ERC-721)",
            value: networkConfig.arc.slabContractAddress,
            href: `${explorerBase}/address/${networkConfig.arc.slabContractAddress}`,
          },
        ]
      : []),
    ...(networkConfig.walrus.publicationId
      ? [
          {
            label: "Morse / Walrus Publication",
            value: networkConfig.walrus.publicationId,
            href: `${suiExplorerBase}/object/${networkConfig.walrus.publicationId}`,
          },
        ]
      : []),
  ];

  return (
    <div
      className="flex flex-col gap-5"
      data-testid="legal-document-page"
      data-doc={activeDoc}
    >
      {/* Top Bar: Back + Document Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            soundEngine.playClick();
            onBack();
          }}
        >
          <ArrowLeft size={14} />
          <span>Back to SealPack</span>
        </button>

        <div
          className="inline-flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#0B1015] p-1"
          role="tablist"
          aria-label="Legal documents"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeDoc === "terms"}
            onClick={() => {
              soundEngine.playClick();
              onSelectDoc("terms");
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold transition-colors cursor-pointer border-0",
              activeDoc === "terms"
                ? "bg-[#C7F284] text-[#090D10]"
                : "bg-transparent text-slate-300 hover:text-white hover:bg-white/[0.05]",
            )}
          >
            <FileText size={13} />
            <span>Terms of Use</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeDoc === "privacy"}
            onClick={() => {
              soundEngine.playClick();
              onSelectDoc("privacy");
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold transition-colors cursor-pointer border-0",
              activeDoc === "privacy"
                ? "bg-[#C7F284] text-[#090D10]"
                : "bg-transparent text-slate-300 hover:text-white hover:bg-white/[0.05]",
            )}
          >
            <ShieldCheck size={13} />
            <span>Privacy Policy</span>
          </button>
        </div>
      </div>

      {/* Header Banner */}
      <section className="panel flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mono inline-flex items-center gap-1.5 rounded-full border border-[#C7F284]/35 bg-[#C7F284]/10 px-2.5 py-0.5 text-[10.5px] font-semibold text-[#C7F284]">
              {activeDoc === "terms" ? <FileText size={11} /> : <ShieldCheck size={11} />}
              <span>{LEGAL_META.brandName.toUpperCase()} LEGAL</span>
            </span>
            <span className="mono rounded-full border border-white/10 bg-[#0B1015] px-2.5 py-0.5 text-[10.5px] text-slate-300">
              Effective: {doc.effectiveDate}
            </span>
            <span className="mono rounded-full border border-white/10 bg-[#0B1015] px-2.5 py-0.5 text-[10.5px] text-slate-400">
              {doc.version}
            </span>
          </div>

          <span className="mono inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#0B1015] px-2.5 py-0.5 text-[10.5px] text-slate-300">
            <span className={cn("net-dot", networkConfig.isMainnet && "is-mainnet")} aria-hidden="true" />
            <span>{networkConfig.displayName}</span>
          </span>
        </div>

        <div>
          <h1 className="m-0 text-[24px] sm:text-[28px] font-extrabold tracking-tight text-white">
            {doc.title}
          </h1>
          <p className="mt-1.5 mb-0 text-[13.5px] text-slate-300 leading-relaxed max-w-3xl">
            {doc.subtitle}
          </p>
        </div>

        <div className="rounded-xl border border-white/[0.07] bg-[#0B1015] px-3.5 py-2.5 text-[12.5px] text-slate-300 leading-relaxed">
          {doc.introNotice}
        </div>

        {!networkConfig.isMainnet && (
          <div className="rounded-xl border border-amber-400/30 bg-amber-400/10 px-3.5 py-2.5 text-[12px] text-amber-100 leading-relaxed flex items-start gap-2">
            <AlertTriangle size={15} className="text-amber-300 shrink-0 mt-0.5" />
            <span>
              <strong>Active Environment: {networkConfig.displayName}.</strong> Testnet USDC, Promo Pass codes,
              Sponsored Demo credits, and Testnet slabs are for evaluation only and hold no guaranteed monetary value.
            </span>
          </div>
        )}
      </section>

      {/* Main 2-Column Content: Sticky ToC + Sections */}
      <div className="grid grid-cols-1 lg:grid-cols-[240px_minmax(0,1fr)] gap-6 items-start">
        {/* Left Sticky Table of Contents */}
        <aside className="panel lg:sticky lg:top-[76px] flex flex-col gap-3">
          <div className="mono text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
            Contents
          </div>
          <nav aria-label="Document sections" className="flex flex-col gap-1">
            {doc.sections.map((sec) => (
              <button
                key={sec.id}
                type="button"
                onClick={() => scrollToSection(sec.id)}
                className="text-left rounded-lg px-2.5 py-1.5 text-[12px] text-slate-300 hover:text-white hover:bg-white/[0.05] transition-colors cursor-pointer border-0 bg-transparent flex items-start gap-2"
              >
                <span className="mono text-[11px] text-slate-500 shrink-0 mt-[1px]">
                  {sec.number.padStart(2, "0")}
                </span>
                <span className="leading-snug">{sec.title}</span>
              </button>
            ))}
          </nav>

          <div className="border-t border-white/[0.07] pt-3 flex flex-col gap-1.5 text-[11.5px] text-slate-400">
            <div className="mono text-[10px] uppercase tracking-wider text-slate-500">
              Operator &amp; Contact
            </div>
            <div className="text-slate-200 font-semibold">{LEGAL_META.operatorName}</div>
            <a
              href={`mailto:${activeDoc === "terms" ? LEGAL_META.legalEmail : LEGAL_META.privacyEmail}`}
              className="inline-flex items-center gap-1.5 text-[#C7F284] hover:underline no-underline break-all"
            >
              <Mail size={12} />
              <span>{activeDoc === "terms" ? LEGAL_META.legalEmail : LEGAL_META.privacyEmail}</span>
            </a>
          </div>
        </aside>

        {/* Right Legal Sections */}
        <div className="flex flex-col gap-4">
          {doc.sections.map((sec) => (
            <article
              key={sec.id}
              id={`legal-sec-${sec.id}`}
              className="panel scroll-mt-20"
            >
              <div className="flex items-baseline gap-2.5 mb-2.5">
                <span className="mono text-[11.5px] font-bold text-[#C7F284] rounded-md border border-[#C7F284]/30 bg-[#C7F284]/10 px-2 py-0.5 shrink-0">
                  §{sec.number}
                </span>
                <h2 className="m-0 text-[16.5px] font-bold tracking-tight text-white">
                  {sec.title}
                </h2>
              </div>

              <div className="flex flex-col gap-2.5 text-[13px] text-slate-300 leading-relaxed">
                {sec.paragraphs.map((p, idx) => (
                  <p key={idx} className="m-0">
                    {p}
                  </p>
                ))}
              </div>

              {sec.bullets && sec.bullets.length > 0 && (
                <ul className="mt-3 mb-0 pl-5 flex flex-col gap-1.5 text-[13px] text-slate-300 leading-relaxed list-disc">
                  {sec.bullets.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              )}

              {sec.table && (
                <div className="mt-3.5 overflow-x-auto rounded-xl border border-white/[0.08] bg-[#0B1015]">
                  <table className="w-full border-collapse text-left text-[12px]">
                    <thead>
                      <tr className="border-b border-white/[0.08] bg-white/[0.03]">
                        {sec.table.headers.map((h) => (
                          <th
                            key={h}
                            className="px-3 py-2.5 font-bold text-slate-200 whitespace-nowrap"
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sec.table.rows.map((row, rIdx) => (
                        <tr
                          key={rIdx}
                          className="border-b border-white/[0.05] last:border-b-0 align-top"
                        >
                          {row.map((cell, cIdx) => (
                            <td
                              key={cIdx}
                              className={cn(
                                "px-3 py-2.5 leading-relaxed",
                                cIdx === 0 ? "font-semibold text-white whitespace-nowrap" : "text-slate-300",
                              )}
                            >
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {sec.callout && <CalloutBox callout={sec.callout} />}
            </article>
          ))}

          {/* Live Network & Smart Contract Disclosures */}
          <section className="panel" data-testid="legal-contract-disclosures">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h2 className="m-0 text-[15.5px] font-bold text-white">
                  Active Network &amp; Protocol Disclosures
                </h2>
                <p className="mt-1 mb-0 text-[12px] text-slate-400">
                  Live contract and Walrus publication identifiers for the currently selected network ({networkConfig.displayName}).
                </p>
              </div>
              <a
                href={explorerBase}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-sm no-underline"
              >
                <span>Open Explorer</span>
                <ExternalLink size={13} />
              </a>
            </div>

            <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-[#0B1015]">
              {contractRows.map((row) => (
                <div
                  key={row.label}
                  className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 px-3.5 py-2.5 text-[12px]"
                >
                  <span className="text-slate-400 font-medium">{row.label}</span>
                  {row.href ? (
                    <a
                      href={row.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mono text-[11.5px] text-[#C7F284] hover:underline no-underline inline-flex items-center gap-1.5 break-all"
                    >
                      <span>{row.value}</span>
                      <ExternalLink size={11} className="shrink-0" />
                    </a>
                  ) : (
                    <span className="mono text-[11.5px] text-slate-200 break-all">{row.value}</span>
                  )}
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
