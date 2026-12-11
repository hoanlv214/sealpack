import { useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, History, Lock, RefreshCw, ShieldAlert, Sparkles, Unlock, Users } from "lucide-react";
import { useNetwork } from "../context/NetworkContext";
import type { PaginationMeta, TreasuryStatus, VaultState } from "../services/api";
import { shortAddr } from "../services/wallet";
import { CardSlab } from "./CardArtwork";
import { PaginationBar } from "./PaginationBar";
import { RulesGuideBox } from "./RulesGuideBox";
import { GrailVaultSkeleton } from "./SkeletonScreens";
import { friendlyError } from "../utils/errors";

interface GrailVaultViewProps {
  vault: VaultState | null;
  archivedVaults?: VaultState[];
  archivedPagination?: PaginationMeta | null;
  archivedLoading?: boolean;
  onArchivedPageChange?: (page: number) => void;
  treasury: TreasuryStatus | null;
  walletAddress: string;
  onContributeWallet: (vaultId: string, amountUsdc: number) => Promise<void>;
  onContributeSponsored: (vaultId: string, amountUsdc: number) => Promise<void>;
  onResetVault: () => Promise<void>;
  isPromoSession?: boolean;
}

export function GrailVaultView({
  vault,
  archivedVaults = [],
  archivedPagination,
  archivedLoading = false,
  onArchivedPageChange,
  treasury,
  walletAddress,
  onContributeWallet,
  onContributeSponsored,
  onResetVault,
  isPromoSession = false,
}: GrailVaultViewProps) {
  const { networkConfig, isMainnet } = useNetwork();
  const [amount, setAmount] = useState(0.5);
  const [busy, setBusy] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [contribPage, setContribPage] = useState(1);
  const [err, setErr] = useState("");

  useEffect(() => {
    setContribPage(1);
  }, [vault?.vaultId]);

  if (!vault) {
    return <GrailVaultSkeleton />;
  }

  const isRevealed = vault.status === "REVEALED";
  const crateNum = vault.crateNumber || 1;
  const remaining = Math.max(0, Math.round((vault.targetUsdc - vault.fundedUsdc) * 1000) / 1000);
  const sealThresholds = [25, 50, 75, 100];
  const hasSponsored = Boolean(vault.hasSponsoredContributions || vault.contributions.some((c) => c.arcPayment?.sponsored));
  const hasReal = Boolean(vault.hasRealContributions || vault.contributions.some((c) => !c.arcPayment?.sponsored));

  const handleAction = async (sponsored: boolean) => {
    setBusy(true);
    setErr("");
    try {
      const effective = Math.min(amount, Math.max(0.05, remaining));
      if (sponsored) {
        await onContributeSponsored(vault.vaultId, effective);
      } else {
        await onContributeWallet(vault.vaultId, effective);
      }
    } catch (e) {
      setErr(friendlyError(e, "Vault contribution failed"));
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    if (resetBusy || busy) return;
    setResetBusy(true);
    setErr("");
    try {
      await onResetVault();
    } catch (e) {
      setErr(friendlyError(e, "Failed to rotate Grail Crate"));
    } finally {
      setResetBusy(false);
    }
  };

  return (
    <div style={{ display: "grid", gap: 20 }}>
      <RulesGuideBox
        testId="vault-rules-guide"
        title="How Grail Vault (Crowd Crate) Works"
        summary="Co-fund a sealed 1/1 Mythic slab from $0.05 USDC. Higher share = higher win odds when the crate hits 100%."
        rules={[
          {
            label: "Pre-Sealed 1/1 Mythic Crate",
            detail:
              "Each crate hides a 1-of-1 Mythic slab whose grade and commitment are anchored on Walrus (rev 0) before the first USDC deposit.",
          },
          {
            label: "Weighted Win Probability",
            detail:
              "Your chance to win equals (Your Contributed USDC) / (Total Crate Target). Contribute $0.05+ USDC or add multiple entries to raise your share.",
          },
          {
            label: "100% Auto-Unseal & Random Draw",
            detail:
              "The contribution that reaches 100% triggers Walrus rev 1 decryption. A winner is drawn verifiably from the closing block hash + hidden vault salt.",
          },
          {
            label: "Strict Real USDC Isolation",
            detail:
              "Crates funded strictly with Real USDC qualify for Instant Buyback (90% FMV). If sponsored demo contributions are mixed in, the prize becomes Collectible-Only.",
          },
        ]}
        tip="After a crate is won, anyone can rotate to a fresh Crate once the short winner cooldown finishes."
      />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <section className="panel">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span
                className="mono"
                style={{
                  fontSize: 11,
                  padding: "4px 9px",
                  borderRadius: 999,
                  background: isRevealed ? "rgba(16,185,129,0.14)" : "rgba(245,158,11,0.14)",
                  color: isRevealed ? "#34d399" : "#fbbf24",
                  border: `1px solid ${isRevealed ? "rgba(16,185,129,0.35)" : "rgba(245,158,11,0.35)"}`,
                }}
              >
                CRATE #{crateNum} · {isRevealed ? "UNSEALED · WALRUS REV 1" : "LOCKED · MORSE SEAL REV 0"}
              </span>
              {hasSponsored ? (
                <span
                  className="mono"
                  style={{
                    fontSize: 10.5,
                    padding: "3px 8px",
                    borderRadius: 999,
                    background: "rgba(56,189,248,0.12)",
                    color: "#7dd3fc",
                    border: "1px solid rgba(56,189,248,0.3)",
                  }}
                >
                  Testnet Sponsored · Collectible Only
                </span>
              ) : hasReal ? (
                <span
                  className="mono"
                  style={{
                    fontSize: 10.5,
                    padding: "3px 8px",
                    borderRadius: 999,
                    background: "rgba(16,185,129,0.12)",
                    color: "#6ee7b7",
                    border: "1px solid rgba(16,185,129,0.3)",
                  }}
                >
                  Real Arc USDC Pool
                </span>
              ) : null}
            </div>
            <span className="mono" style={{ fontSize: 12, color: "var(--t3)" }}>
              Goal: ${vault.targetUsdc.toFixed(2)} USDC
            </span>
          </div>

          <h2 style={{ margin: "12px 0 4px", fontSize: 22, fontWeight: 800 }}>
            {vault.title}
          </h2>
          <p style={{ margin: 0, fontSize: 13, color: "var(--t2)" }}>{vault.subtitle}</p>
          <div className="mono" style={{ fontSize: 10.5, color: "var(--t3)", marginTop: 4 }}>
            Vault ID: {vault.vaultId}
          </div>

          {/* Progress & 4 Seal Locks */}
          <div style={{ marginTop: 18 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }} className="mono">
              <span>
                Funded: <strong style={{ color: "var(--accent-2)" }}>${vault.fundedUsdc.toFixed(2)}</strong> / $
                {vault.targetUsdc.toFixed(2)} USDC
              </span>
              <strong>{vault.progressPct.toFixed(1)}%</strong>
            </div>
            <div className="vault-progress-track">
              <div className="vault-progress-fill" style={{ width: `${vault.progressPct}%` }} />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8 }}>
              {sealThresholds.map((pct, i) => {
                const broken = vault.progressPct >= pct;
                return (
                  <div
                    key={pct}
                    style={{
                      padding: "8px 6px",
                      borderRadius: 10,
                      border: `1px solid ${broken ? "rgba(16,185,129,0.4)" : "var(--bdr)"}`,
                      background: broken ? "rgba(16,185,129,0.1)" : "rgba(255,255,255,0.02)",
                      textAlign: "center",
                      fontSize: 11,
                    }}
                    className="mono"
                  >
                    {broken ? (
                      <Unlock size={13} style={{ color: "#34d399", marginBottom: 3 }} />
                    ) : (
                      <Lock size={13} style={{ color: "var(--t3)", marginBottom: 3 }} />
                    )}
                    <div>Seal {i + 1} ({pct}%)</div>
                  </div>
                );
              })}
            </div>
          </div>

          {!isRevealed ? (
            <div style={{ marginTop: 18 }}>
              <div style={{ fontSize: 12, color: "var(--t2)", marginBottom: 8 }}>Choose Arc USDC Contribution</div>
              <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                {[0.25, 0.5, 1.0].map((val) => (
                  <button
                    key={val}
                    type="button"
                    className={`btn btn-sm ${amount === val ? "btn-primary" : ""}`}
                    onClick={() => setAmount(val)}
                  >
                    ${val.toFixed(2)} USDC
                  </button>
                ))}
              </div>

              {err ? <div style={{ color: "#fda4af", fontSize: 12.5, marginBottom: 10 }}>{err}</div> : null}

              <div style={{ display: "grid", gap: 10 }}>
                <button
                  type="button"
                  className="btn btn-gold"
                  disabled={busy || resetBusy || hasSponsored || isPromoSession}
                  title={
                    isPromoSession
                      ? "Promo Pass · Connect a real wallet for real USDC"
                      : hasSponsored
                        ? "Wait for next real USDC crate"
                        : undefined
                  }
                  onClick={() => handleAction(false)}
                >
                  <Sparkles size={15} />
                  <span>
                    {isPromoSession
                      ? "Real USDC Disabled (Promo Pass Sandbox)"
                      : hasSponsored
                        ? "Real USDC Disabled (Sponsored Testnet Crate)"
                        : busy
                          ? "Settling Arc Contribution..."
                          : walletAddress
                            ? `Contribute $${Math.min(amount, Math.max(0.05, remaining)).toFixed(2)} USDC (Arc Wallet)`
                            : `Connect Wallet & Fund Vault`}
                  </span>
                </button>

                {Boolean(!isMainnet && walletAddress && (isPromoSession || treasury?.sponsoredDemoAvailable)) ? (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || resetBusy || hasReal}
                    title={hasReal ? "Cannot mix sponsored testnet tx into a real USDC crate" : undefined}
                    onClick={() => handleAction(true)}
                  >
                    {hasReal ? (
                      <ShieldAlert size={15} style={{ color: "var(--t3)" }} />
                    ) : (
                      <CheckCircle2 size={15} style={{ color: "var(--accent-2)" }} />
                    )}
                    <span>
                      {hasReal
                        ? "Sponsored Demo Locked (Real USDC Active)"
                        : `Quick Testnet Fund ($${Math.min(0.5, Math.max(0.05, remaining)).toFixed(2)} Sponsored · No USDC Buyback)`}
                    </span>
                  </button>
                ) : null}
              </div>

              <div style={{ marginTop: 10, fontSize: 11.5, color: "var(--t3)" }}>
                Weighted draw uses final Arc tx + blockHash entropy — higher USDC share = higher win chance.
                Sponsored crates cannot mix with real USDC and award collectible slabs without USDC buyback.
              </div>
            </div>
          ) : (
            <div style={{ marginTop: 18, display: "grid", gap: 10 }}>
              <div
                style={{
                  padding: 12,
                  borderRadius: 12,
                  background: "rgba(16,185,129,0.12)",
                  border: "1px solid rgba(16,185,129,0.35)",
                  fontSize: 13,
                }}
              >
                <strong>Crate #{crateNum} Unsealed!</strong> Winner:{" "}
                <span className="mono">{shortAddr(vault.winnerWallet)}</span> · Added to winner&apos;s Collection!
              </div>
              {err ? <div style={{ color: "#fda4af", fontSize: 12.5 }}>{err}</div> : null}
              <button
                type="button"
                className="btn btn-primary"
                disabled={resetBusy || busy}
                data-testid="vault-reset-btn"
                onClick={handleReset}
              >
                <RefreshCw size={15} className={resetBusy ? "animate-spin" : ""} />
                <span>{resetBusy ? "Sealing Fresh Crate on Walrus..." : `Seal Fresh Crate #${crateNum + 1}`}</span>
              </button>
            </div>
          )}

          <div className="mono" style={{ marginTop: 14, fontSize: 11, color: "var(--t3)", display: "flex", gap: 14, flexWrap: "wrap" }}>
            {vault.walrusSeal?.suiTxUrl && (
              <a href={vault.walrusSeal.suiTxUrl} target="_blank" rel="noopener noreferrer" className="tx-link">
                Vault Seal rev 0 <ExternalLink size={11} style={{ display: "inline" }} />
              </a>
            )}
            {vault.walrusReveal?.suiTxUrl && (
              <a href={vault.walrusReveal.suiTxUrl} target="_blank" rel="noopener noreferrer" className="tx-link">
                Vault Reveal rev 1 <ExternalLink size={11} style={{ display: "inline" }} />
              </a>
            )}
            {vault.walrusReveal?.walrusUrl && (
              <a href={vault.walrusReveal.walrusUrl} target="_blank" rel="noopener noreferrer" className="tx-link">
                Walrus Reveal Blob <ExternalLink size={11} style={{ display: "inline" }} />
              </a>
            )}
          </div>
        </section>

        {/* Right column: Mystery/Revealed Card + Contributors */}
        <section className="panel">
          <h3 style={{ margin: "0 0 12px", fontSize: 16, fontWeight: 800 }}>
            {isRevealed ? `Revealed Crate #${crateNum} Grail Slab` : "Locked Mystery Grail Inside"}
          </h3>

          {isRevealed && vault.prizeCard ? (
            <div className="reveal-flip" style={{ maxWidth: 232, margin: "0 auto 18px" }}>
              <CardSlab card={vault.prizeCard} interactive />
            </div>
          ) : (
            <div
              style={{
                padding: "28px 18px",
                borderRadius: 16,
                border: "1.5px dashed rgba(245,158,11,0.45)",
                background: "radial-gradient(circle at 50% 45%, rgba(245,158,11,0.14), rgba(7,9,15,0.85))",
                textAlign: "center",
                marginBottom: 18,
              }}
            >
              <Lock size={34} style={{ color: "var(--gold)", marginBottom: 8 }} />
              <div style={{ fontWeight: 800, fontSize: 16 }}>Encrypted with Morse Seal</div>
              <div className="mono" style={{ fontSize: 12, color: "var(--t2)", marginTop: 4 }}>
                Est. Value: ${(vault.maskedPrize?.estimatedFmvUsdc ?? 5.0).toFixed(2)} USDC ·{" "}
                {vault.maskedPrize?.grade || "SEALED · GRADE 10 MYTHIC"}
              </div>
              <div className="mono" style={{ fontSize: 10.5, color: "var(--t3)", marginTop: 8 }}>
                Commitment: {vault.secretCommitment.slice(0, 24)}…
              </div>
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 7, marginBottom: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
              <Users size={15} style={{ color: "var(--accent)" }} />
              <strong style={{ fontSize: 13 }}>Contributors ({vault.contributions.length})</strong>
            </div>
            {vault.fundedUsdc > 0 && (
              <span className="mono" style={{ fontSize: 10.5, color: "var(--t3)" }}>Share / Win Odds</span>
            )}
          </div>

          {vault.contributions.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--t3)" }}>
              Be the first to fund this Grail Vault on {networkConfig.arc.chainName}.
            </div>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              <div style={{ display: "grid", gap: 6 }}>
                {vault.contributions
                  .slice((contribPage - 1) * 10, contribPage * 10)
                  .map((c) => {
                    const winOddsPct = vault.fundedUsdc > 0 ? (c.amountUsdc / vault.fundedUsdc) * 100 : 0;
                    return (
                      <div
                        key={c.contributionId}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          padding: "8px 10px",
                          borderRadius: 9,
                          background: "rgba(255,255,255,0.025)",
                          fontSize: 12,
                          gap: 8,
                        }}
                      >
                        <span className="mono">{shortAddr(c.contributorWallet)}</span>
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <span className="mono" style={{ fontSize: 11, color: "var(--t3)" }}>
                            {winOddsPct.toFixed(1)}%
                          </span>
                          <strong className="mono" style={{ color: "var(--accent-2)" }}>
                            +${c.amountUsdc.toFixed(2)}
                          </strong>
                          <a href={c.arcPayment.explorerUrl} target="_blank" rel="noopener noreferrer" className="tx-link">
                            Arc Tx ↗
                          </a>
                        </div>
                      </div>
                    );
                  })}
              </div>
              <PaginationBar
                variant="compact"
                page={contribPage}
                pageSize={10}
                total={vault.contributions.length}
                totalPages={Math.ceil(vault.contributions.length / 10)}
                itemLabel="entries"
                testIdPrefix="vault-contributors-pagination"
                onPageChange={setContribPage}
              />
            </div>
          )}
        </section>
      </div>

      {archivedVaults.length > 0 && (
        <section className="panel" data-testid="archived-vaults-panel" style={{ display: "grid", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <History size={16} style={{ color: "var(--gold)" }} />
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800 }}>
              Recent Unsealed Crates ({archivedPagination?.total ?? archivedVaults.length})
            </h3>
          </div>
          <div
            className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3"
            style={archivedLoading ? { opacity: 0.65, transition: "opacity 150ms ease" } : undefined}
          >
            {archivedVaults.map((arch) => (
              <div
                key={arch.vaultId}
                style={{
                  padding: "12px 14px",
                  borderRadius: 12,
                  border: "1px solid var(--bdr)",
                  background: "rgba(255,255,255,0.02)",
                  display: "grid",
                  gap: 6,
                  fontSize: 12,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }} className="mono">
                  <span style={{ color: "var(--gold)", fontWeight: 700 }}>Crate #{arch.crateNumber || "?"}</span>
                  <span style={{ color: "var(--t3)", fontSize: 10.5 }}>
                    ${arch.fundedUsdc.toFixed(2)} / ${arch.targetUsdc.toFixed(2)}
                  </span>
                </div>
                <div style={{ fontWeight: 700, color: "var(--t1)" }}>
                  {arch.prizeCard?.name || "Unsealed Grail"}
                </div>
                <div className="mono" style={{ fontSize: 11, color: "var(--t2)" }}>
                  FMV ${(arch.prizeCard?.fmvUsdc ?? 0).toFixed(2)} · {arch.prizeCard?.grade || "MYTHIC"}
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11 }} className="mono">
                  <span style={{ color: "var(--t3)" }}>Winner: {shortAddr(arch.winnerWallet)}</span>
                  {arch.walrusReveal?.walrusUrl && (
                    <a href={arch.walrusReveal.walrusUrl} target="_blank" rel="noopener noreferrer" className="tx-link">
                      Walrus ↗
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
          {archivedPagination && onArchivedPageChange ? (
            <PaginationBar
              variant="compact"
              page={archivedPagination.page}
              pageSize={archivedPagination.pageSize}
              total={archivedPagination.total}
              totalPages={archivedPagination.totalPages}
              hasNext={archivedPagination.hasNext}
              hasPrev={archivedPagination.hasPrev}
              loading={archivedLoading}
              itemLabel="crates"
              testIdPrefix="archived-vaults-pagination"
              onPageChange={onArchivedPageChange}
            />
          ) : null}
        </section>
      )}
    </div>
  );
}
