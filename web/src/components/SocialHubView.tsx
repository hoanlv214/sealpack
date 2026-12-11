import { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, CheckCircle2, ExternalLink, Gift, Lock, RefreshCw, Search, Send, Sparkles, Wallet, XCircle } from "lucide-react";
import { toast } from "sonner";
import { useNetwork } from "../context/NetworkContext";
import {
  api,
  type GiftPackDTO,
  type GiftStatus,
  type MachineSummary,
  type PaginationMeta,
  type PullRecord,
  type TradeOfferDTO,
  type TradeStatus,
  type TreasuryStatus,
} from "../services/api";
import { soundEngine } from "../services/sound";
import { shortAddr } from "../services/wallet";
import { friendlyError } from "../utils/errors";
import { PaginationBar } from "./PaginationBar";
import { RulesGuideBox } from "./RulesGuideBox";

interface SocialHubViewProps {
  machines: MachineSummary[];
  gifts: GiftPackDTO[];
  giftsPagination?: PaginationMeta | null;
  giftsStatusFilter?: "ALL" | GiftStatus;
  onGiftsStatusFilterChange?: (next: "ALL" | GiftStatus) => void;
  onGiftsPageChange?: (page: number) => void;
  giftsLoading?: boolean;
  trades: TradeOfferDTO[];
  tradesPagination?: PaginationMeta | null;
  tradesStatusFilter?: "ALL" | TradeStatus;
  onTradesStatusFilterChange?: (next: "ALL" | TradeStatus) => void;
  onTradesPageChange?: (page: number) => void;
  tradesLoading?: boolean;
  ownedItems: PullRecord[];
  walletAddress: string;
  treasury: TreasuryStatus | null;
  isConnected: boolean;
  onCreateGift: (params: {
    machineId: "spark" | "nova" | "sovereign";
    quantity: 1 | 3 | 5;
    recipientWallet: string;
    message?: string;
    totalCostUsdc: number;
    useSponsored: boolean;
  }) => Promise<GiftPackDTO>;
  onClaimGift: (giftId: string) => Promise<GiftPackDTO>;
  onCancelGift: (giftId: string) => Promise<GiftPackDTO>;
  onCreateTrade: (params: {
    counterpartyWallet: string;
    offeredCardIds: string[];
    requestedCardIds: string[];
    note?: string;
  }) => Promise<TradeOfferDTO>;
  onAcceptTrade: (tradeId: string) => Promise<TradeOfferDTO>;
  onCancelTrade: (tradeId: string) => Promise<TradeOfferDTO>;
  onSelectCard: (cardInstanceId: string) => void;
  onRefresh: () => void;
  onOpenConnect?: () => void;
  activeSubTab?: "gifts" | "trades";
  onSubTabChange?: (next: "gifts" | "trades") => void;
  hideInternalTabs?: boolean;
  isPromoSession?: boolean;
}

function giftStatusClass(status: GiftPackDTO["status"]): string {
  if (status === "OPENED" || status === "CLAIMED") return "is-opened";
  if (status === "CANCELLED" || status === "EXPIRED" || status === "REFUNDED") return "is-cancelled";
  return "is-pending";
}

function tradeStatusClass(status: TradeOfferDTO["status"]): string {
  if (status === "ACCEPTED") return "is-accepted";
  if (status === "CANCELLED" || status === "EXPIRED") return "is-cancelled";
  return "is-open";
}

export function SocialHubView({
  machines,
  gifts,
  giftsPagination,
  giftsStatusFilter = "ALL",
  onGiftsStatusFilterChange,
  onGiftsPageChange,
  giftsLoading = false,
  trades,
  tradesPagination,
  tradesStatusFilter = "ALL",
  onTradesStatusFilterChange,
  onTradesPageChange,
  tradesLoading = false,
  ownedItems,
  walletAddress,
  treasury,
  isConnected,
  onCreateGift,
  onClaimGift,
  onCancelGift,
  onCreateTrade,
  onAcceptTrade,
  onCancelTrade,
  onSelectCard,
  onRefresh,
  onOpenConnect,
  activeSubTab,
  onSubTabChange,
  hideInternalTabs = false,
  isPromoSession = false,
}: SocialHubViewProps) {
  const { isMainnet } = useNetwork();
  const [internalSubTab, setInternalSubTab] = useState<"gifts" | "trades">("gifts");
  const subTab = activeSubTab ?? internalSubTab;
  const setSubTab = (next: "gifts" | "trades") => {
    if (onSubTabChange) onSubTabChange(next);
    setInternalSubTab(next);
  };

  // Gift Pack composer state
  const [machineId, setMachineId] = useState<"spark" | "nova" | "sovereign">("spark");
  const [quantity, setQuantity] = useState<1 | 3 | 5>(1);
  const [recipientWallet, setRecipientWallet] = useState("");
  const [giftMessage, setGiftMessage] = useState("");
  const [giftBusy, setGiftBusy] = useState(false);
  const [giftActionId, setGiftActionId] = useState<string | null>(null);

  // P2P Trading composer state
  const [counterpartyWallet, setCounterpartyWallet] = useState("");
  const [counterpartyItems, setCounterpartyItems] = useState<PullRecord[]>([]);
  const [loadingCounterparty, setLoadingCounterparty] = useState(false);
  const [offeredSearch, setOfferedSearch] = useState("");
  const [offeredPickerPage, setOfferedPickerPage] = useState(1);
  const [requestedSearch, setRequestedSearch] = useState("");
  const [requestedPickerPage, setRequestedPickerPage] = useState(1);
  const [offeredIds, setOfferedIds] = useState<string[]>([]);
  const [requestedIds, setRequestedIds] = useState<string[]>([]);
  const [tradeNote, setTradeNote] = useState("");
  const [tradeBusy, setTradeBusy] = useState(false);
  const [tradeActionId, setTradeActionId] = useState<string | null>(null);

  const selectedMachine = useMemo(
    () => machines.find((m) => m.config.id === machineId) || machines[0],
    [machines, machineId],
  );
  const giftCostUsdc = useMemo(() => {
    const unit = selectedMachine?.config.packPriceUsdc ?? 0.5;
    return Math.round(unit * quantity * 1e6) / 1e6;
  }, [selectedMachine, quantity]);

  const myOwnedForTrade = useMemo(
    () =>
      ownedItems.filter(
        (item) =>
          item.status === "OWNED" && item.fundingSource !== "FREE_DAILY" && item.machineId !== "daily_capsule",
      ),
    [ownedItems],
  );

  const PICKER_PAGE_SIZE = 12;
  const filteredMyOwnedForTrade = useMemo(() => {
    const q = offeredSearch.trim().toLowerCase();
    return q ? myOwnedForTrade.filter((i) => i.card.name.toLowerCase().includes(q)) : myOwnedForTrade;
  }, [myOwnedForTrade, offeredSearch]);
  const pagedMyOwnedForTrade = useMemo(() => {
    const start = (offeredPickerPage - 1) * PICKER_PAGE_SIZE;
    return filteredMyOwnedForTrade.slice(start, start + PICKER_PAGE_SIZE);
  }, [filteredMyOwnedForTrade, offeredPickerPage]);

  const filteredCounterpartyItems = useMemo(() => {
    const q = requestedSearch.trim().toLowerCase();
    return q ? counterpartyItems.filter((i) => i.card.name.toLowerCase().includes(q)) : counterpartyItems;
  }, [counterpartyItems, requestedSearch]);
  const pagedCounterpartyItems = useMemo(() => {
    const start = (requestedPickerPage - 1) * PICKER_PAGE_SIZE;
    return filteredCounterpartyItems.slice(start, start + PICKER_PAGE_SIZE);
  }, [filteredCounterpartyItems, requestedPickerPage]);

  const loadCounterpartyCollection = async (targetWallet: string) => {
    const clean = targetWallet.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(clean)) {
      toast.error("Enter a valid counterparty EVM wallet (0x...)");
      return;
    }
    setLoadingCounterparty(true);
    try {
      const res = await api.getCollection(clean, { status: "OWNED", page: 1, pageSize: 100 });
      setCounterpartyItems(
        (res.items || []).filter(
          (i) => i.status === "OWNED" && i.fundingSource !== "FREE_DAILY" && i.machineId !== "daily_capsule",
        ),
      );
      setRequestedIds([]);
      setRequestedPickerPage(1);
    } catch (err) {
      toast.error(friendlyError(err, "Failed to load counterparty cards"));
      setCounterpartyItems([]);
    } finally {
      setLoadingCounterparty(false);
    }
  };

  useEffect(() => {
    if (subTab === "trades" && /^0x[0-9a-fA-F]{40}$/.test(counterpartyWallet.trim()) && counterpartyItems.length === 0) {
      void loadCounterpartyCollection(counterpartyWallet);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab]);

  const toggleId = (list: string[], id: string, setter: (next: string[]) => void) => {
    soundEngine.playClick();
    if (list.includes(id)) {
      setter(list.filter((x) => x !== id));
    } else if (list.length >= 6) {
      toast.info("Maximum 6 cards per trade side.");
    } else {
      setter([...list, id]);
    }
  };

  const handleGiftSubmit = async (useSponsored: boolean) => {
    if (!/^0x[0-9a-fA-F]{40}$/.test(recipientWallet.trim())) {
      toast.error("Valid recipient wallet (0x...) is required.");
      return;
    }
    if (walletAddress && recipientWallet.trim().toLowerCase() === walletAddress.toLowerCase()) {
      toast.error("Recipient must differ from your active wallet.");
      return;
    }
    setGiftBusy(true);
    try {
      await onCreateGift({
        machineId,
        quantity,
        recipientWallet: recipientWallet.trim(),
        message: giftMessage.trim() || undefined,
        totalCostUsdc: giftCostUsdc,
        useSponsored,
      });
      setGiftMessage("");
    } catch {
      // error toast handled by caller
    } finally {
      setGiftBusy(false);
    }
  };

  const handleTradeSubmit = async () => {
    if (!/^0x[0-9a-fA-F]{40}$/.test(counterpartyWallet.trim())) {
      toast.error("Valid counterparty wallet (0x...) is required.");
      return;
    }
    if (walletAddress && counterpartyWallet.trim().toLowerCase() === walletAddress.toLowerCase()) {
      toast.error("Counterparty must differ from your active wallet.");
      return;
    }
    if (offeredIds.length === 0 || requestedIds.length === 0) {
      toast.error("Select at least 1 card to offer and 1 card to request.");
      return;
    }
    setTradeBusy(true);
    try {
      await onCreateTrade({
        counterpartyWallet: counterpartyWallet.trim(),
        offeredCardIds: offeredIds,
        requestedCardIds: requestedIds,
        note: tradeNote.trim() || undefined,
      });
      setOfferedIds([]);
      setRequestedIds([]);
      setTradeNote("");
    } catch {
      // error toast handled by caller
    } finally {
      setTradeBusy(false);
    }
  };

  const walletLower = walletAddress.toLowerCase();

  return (
    <div className="ax-social-shell" data-testid="social-hub-view">
      {/* Header panel */}
      <div className="panel ax-toolbar-card">
        <div className="ax-toolbar-head">
          <div style={{ minWidth: 0 }}>
            <h2 className="ax-title" style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
              <Sparkles size={18} style={{ color: "var(--primary)", flexShrink: 0 }} />
              <span>
                {hideInternalTabs
                  ? subTab === "trades"
                    ? "P2P Card Trading"
                    : "Sealed Gift Packs"
                  : "Social Exchange Hub"}
              </span>
            </h2>
            <p className="ax-subtitle" style={{ margin: "4px 0 0" }}>
              {hideInternalTabs
                ? subTab === "trades"
                  ? "Propose and accept atomic P2P Card Swaps sealed on Walrus (+50 XP)."
                  : "Send Arc-settled Gift Packs (+30/+25 XP) to any collector wallet."
                : "Send Arc-settled Gift Packs (+30/+25 XP) or propose atomic P2P Card Swaps sealed on Walrus (+50 XP)."}
            </p>
          </div>
          <div className="ax-social-tabs">
            {!hideInternalTabs && (
              <>
                <button
                  type="button"
                  data-testid="social-subtab-gifts"
                  className={`btn btn-sm ${subTab === "gifts" ? "btn-primary" : ""}`}
                  onClick={() => {
                    soundEngine.playClick();
                    setSubTab("gifts");
                  }}
                >
                  <Gift size={14} />
                  <span>Gift Packs ({giftsPagination?.total ?? gifts.length})</span>
                </button>
                <button
                  type="button"
                  data-testid="social-subtab-trades"
                  className={`btn btn-sm ${subTab === "trades" ? "btn-primary" : ""}`}
                  onClick={() => {
                    soundEngine.playClick();
                    setSubTab("trades");
                  }}
                >
                  <ArrowLeftRight size={14} />
                  <span>P2P Trading ({tradesPagination?.total ?? trades.length})</span>
                </button>
              </>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                soundEngine.playClick();
                onRefresh();
              }}
              aria-label="Refresh exchange"
            >
              <RefreshCw size={14} />
            </button>
          </div>
        </div>
      </div>

      {subTab === "gifts" && (
        <>
          <RulesGuideBox
            testId="gifts-rules-guide"
            title="How Sealed Gift Packs Work"
            summary="Buy sealed packs for any EVM wallet. Recipients unseal gas-free; unclaimed gifts can be cancelled or expire after 7 days."
            rules={[
              {
                label: "Send to Any EVM Address",
                detail:
                  "Choose Spark, Nova, or Sovereign (1x, 3x, or 5x packs) and enter another wallet address. Self-gifting is blocked.",
              },
              {
                label: "Zero-Gas Claim & Reveal",
                detail:
                  "Only the designated recipient wallet can claim and unseal the gift. Cards are drawn from the sealed Walrus pool and written directly into their Vault.",
              },
              {
                label: "7-Day Expiry & Refund",
                detail:
                  "While a gift stays PENDING, the sender can cancel anytime. Real USDC gifts refund back to the sender on-chain from the VaultRouter escrow.",
              },
              {
                label: "Provenance Isolation",
                detail:
                  "Real USDC gifts stay eligible for Instant Buyback by the recipient; Promo/Sponsored demo gifts remain Collectible-Only.",
              },
            ]}
          />
          <div className="ax-social-grid">
          {/* Gift Composer */}
          <div className="panel" style={{ padding: 16, display: "grid", gap: 14, minWidth: 0 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800 }}>Send a Sealed Gift Pack</h3>
              <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--t2)" }}>
                Recipient opens the committed pack slot later with zero gas friction.
              </p>
            </div>

            <div style={{ display: "grid", gap: 6 }}>
              <label style={{ fontSize: 11.5, color: "var(--t2)", fontWeight: 600 }}>Machine</label>
              <div className="ax-social-tabs">
                {machines.map((m) => (
                  <button
                    key={m.config.id}
                    type="button"
                    className={`btn btn-sm ${machineId === m.config.id ? "btn-primary" : ""}`}
                    onClick={() => {
                      soundEngine.playClick();
                      setMachineId(m.config.id);
                    }}
                  >
                    <span>{m.config.name}</span>
                    <span className="mono" style={{ opacity: 0.8 }}>${m.config.packPriceUsdc.toFixed(2)}</span>
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: "grid", gap: 6 }}>
              <label style={{ fontSize: 11.5, color: "var(--t2)", fontWeight: 600 }}>Pack Count</label>
              <div className="ax-social-tabs">
                {([1, 3, 5] as const).map((q) => (
                  <button
                    key={q}
                    type="button"
                    className={`btn btn-sm ${quantity === q ? "btn-primary" : ""}`}
                    onClick={() => {
                      soundEngine.playClick();
                      setQuantity(q);
                    }}
                  >
                    {q}x Pack{q > 1 ? "s" : ""}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: "grid", gap: 6 }}>
              <label htmlFor="gift-recipient-input" style={{ fontSize: 11.5, color: "var(--t2)", fontWeight: 600 }}>
                Recipient Wallet (Arc / EVM)
              </label>
              <input
                id="gift-recipient-input"
                data-testid="gift-recipient-input"
                className="ax-input mono"
                value={recipientWallet}
                onChange={(e) => setRecipientWallet(e.target.value)}
                placeholder="0x..."
              />
            </div>

            <div style={{ display: "grid", gap: 6 }}>
              <label htmlFor="gift-note-input" style={{ fontSize: 11.5, color: "var(--t2)", fontWeight: 600 }}>
                Note (optional)
              </label>
              <input
                id="gift-note-input"
                className="ax-input"
                maxLength={180}
                value={giftMessage}
                onChange={(e) => setGiftMessage(e.target.value)}
                placeholder="Good luck pulling a Mythic Grail!"
              />
            </div>

            <div className="ax-social-actions">
              {!isConnected || !walletAddress ? (
                <button
                  type="button"
                  data-testid="gift-connect-btn"
                  className="btn btn-primary"
                  onClick={() => onOpenConnect?.()}
                  style={{ flex: "1 1 160px" }}
                >
                  <Wallet size={14} />
                  <span>Connect Wallet to Send Gift</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={giftBusy || isPromoSession}
                    title={isPromoSession ? "Promo Pass · Connect a real wallet for real USDC" : undefined}
                    onClick={() => void handleGiftSubmit(false)}
                    style={{ flex: "1 1 160px" }}
                  >
                    <Send size={14} />
                    <span>
                      {isPromoSession
                        ? "Real USDC Disabled (Promo Pass)"
                        : giftBusy
                          ? "Sending..."
                          : `Pay $${giftCostUsdc.toFixed(2)} USDC`}
                    </span>
                  </button>
                  {!isMainnet && (isPromoSession || treasury?.sponsoredDemoAvailable) && (
                    <button
                      type="button"
                      data-testid="gift-send-sponsored-btn"
                      className="btn btn-gold"
                      disabled={giftBusy}
                      onClick={() => void handleGiftSubmit(true)}
                      style={{ flex: "1 1 160px" }}
                    >
                      <Gift size={14} />
                      <span>{giftBusy ? "Sponsoring..." : `Sponsored Gift ($${giftCostUsdc.toFixed(2)})`}</span>
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Gift List */}
          <div className="ax-social-card-list" data-testid="gift-list">
            {onGiftsStatusFilterChange ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter gifts by status">
                  {(
                    [
                      { id: "ALL", label: "All" },
                      { id: "PENDING", label: "Pending" },
                      { id: "OPENED", label: "Opened" },
                      { id: "CANCELLED", label: "Cancelled" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={giftsStatusFilter === tab.id}
                      data-testid={`gift-status-${tab.id.toLowerCase()}`}
                      onClick={() => onGiftsStatusFilterChange(tab.id)}
                      className={`btn btn-sm ${giftsStatusFilter === tab.id ? "btn-primary" : ""}`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <span className="mono text-[11px] text-slate-400">
                  {giftsPagination?.total ?? gifts.length} gifts
                </span>
              </div>
            ) : null}

            {gifts.length === 0 ? (
              <div className="panel" style={{ padding: 24, textAlign: "center", color: "var(--t3)" }}>
                No Gift Packs match this status yet. Send one to kick off +30 XP and unlock the Emerald Exchange frame.
              </div>
            ) : (
              gifts.map((gift) => {
                const isRecipient = Boolean(walletLower) && gift.recipientWallet.toLowerCase() === walletLower;
                const isSender = Boolean(walletLower) && gift.senderWallet.toLowerCase() === walletLower;
                const busyThis = giftActionId === gift.giftId;

                return (
                  <div key={gift.giftId} className="ax-social-card" data-testid={`gift-card-${gift.giftId}`}>
                    <div className="ax-social-card-head">
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 800, fontSize: 14, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span style={{ textTransform: "uppercase" }}>{gift.machineId}</span>
                          <span>· {gift.quantity}x Pack{gift.quantity > 1 ? "s" : ""}</span>
                          <span className="mono" style={{ color: "var(--gold)" }}>${gift.totalCostUsdc.toFixed(2)}</span>
                        </div>
                        <div className="ax-social-meta-row" style={{ marginTop: 4 }}>
                          <span className="mono">From: {shortAddr(gift.senderWallet)}</span>
                          <span className="mono">To: {shortAddr(gift.recipientWallet)}</span>
                          <span>{new Date(gift.createdAt).toLocaleString()}</span>
                        </div>
                      </div>
                      <span className={`ax-status-pill mono ${giftStatusClass(gift.status)}`}>
                        {gift.status}
                      </span>
                    </div>

                    {gift.message && (
                      <div style={{ fontSize: 12.5, color: "var(--t2)", fontStyle: "italic" }}>
                        “{gift.message}”
                      </div>
                    )}

                    {gift.revealedCards.length > 0 && (
                      <div className="ax-social-actions">
                        {gift.revealedCards.map((rc) => (
                          <button
                            key={rc.cardInstanceId}
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onSelectCard(rc.cardInstanceId)}
                          >
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                              {rc.card.name} (${rc.card.fmvUsdc.toFixed(2)})
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="ax-social-actions">
                      {gift.status === "PENDING" && isRecipient && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busyThis}
                          onClick={async () => {
                            setGiftActionId(gift.giftId);
                            try {
                              await onClaimGift(gift.giftId);
                            } finally {
                              setGiftActionId(null);
                            }
                          }}
                        >
                          <Gift size={13} />
                          <span>{busyThis ? "Opening..." : "Claim & Open Gift (+25 XP)"}</span>
                        </button>
                      )}

                      {gift.status === "PENDING" && isSender && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busyThis}
                          onClick={async () => {
                            setGiftActionId(gift.giftId);
                            try {
                              await onCancelGift(gift.giftId);
                            } finally {
                              setGiftActionId(null);
                            }
                          }}
                        >
                          <XCircle size={13} />
                          <span>{busyThis ? "Cancelling..." : "Cancel Gift"}</span>
                        </button>
                      )}

                      {gift.arcExplorerUrl && (
                        <a
                          href={gift.arcExplorerUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-sm"
                          style={{ textDecoration: "none" }}
                        >
                          <span>Arc Tx</span>
                          <ExternalLink size={12} />
                        </a>
                      )}
                      {gift.walrusUrl && (
                        <a
                          href={gift.walrusUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-sm"
                          style={{ textDecoration: "none" }}
                        >
                          <span>Walrus Receipt</span>
                          <ExternalLink size={12} />
                        </a>
                      )}
                    </div>
                  </div>
                );
              })
            )}
            {giftsPagination && onGiftsPageChange ? (
              <PaginationBar
                page={giftsPagination.page}
                pageSize={giftsPagination.pageSize}
                total={giftsPagination.total}
                totalPages={giftsPagination.totalPages}
                hasNext={giftsPagination.hasNext}
                hasPrev={giftsPagination.hasPrev}
                loading={giftsLoading}
                itemLabel="gifts"
                testIdPrefix="gifts-pagination"
                onPageChange={onGiftsPageChange}
              />
            ) : null}
          </div>
        </div>
        </>
      )}

      {subTab === "trades" && (
        <>
          <RulesGuideBox
            testId="trades-rules-guide"
            title="How P2P Card Trading Works"
            summary="Swap 1–6 held slabs directly with another wallet for $0 fee. Offered cards lock safely until accepted, cancelled, or 48h expiry."
            rules={[
              {
                label: "1–6 Held Slabs per Side",
                detail:
                  "Select up to 6 unwithdrawn OWNED slabs from your Vault and request 1–6 slabs held by any counterparty wallet.",
              },
              {
                label: "Atomic Custody Lock",
                detail:
                  "Offered slabs enter TRADE_PENDING state when proposed so they cannot be sold or double-traded while an offer is OPEN.",
              },
              {
                label: "$0 Platform Fee & Instant Cancel",
                detail:
                  "When the counterparty accepts, both sides swap custody atomically in Postgres and anchor a Walrus trade receipt. Cancel anytime to unlock offered slabs.",
              },
              {
                label: "Provenance Always Preserved",
                detail:
                  "Trading never alters a slab's fundingSource: FREE_DAILY slabs are Soulbound (non-tradeable) and SPONSORED_DEMO slabs stay Collectible-Only after trading.",
              },
            ]}
          />
          <div className="ax-social-grid">
          {/* Trade Composer */}
          <div className="panel" style={{ padding: 16, display: "grid", gap: 14, minWidth: 0 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800 }}>Propose P2P Card Swap</h3>
              <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--t2)" }}>
                Offered cards enter escrow (<span className="mono">TRADE_PENDING</span>) until settled or cancelled.
              </p>
            </div>

            <div style={{ display: "grid", gap: 6 }}>
              <label htmlFor="trade-counterparty-input" style={{ fontSize: 11.5, color: "var(--t2)", fontWeight: 600 }}>
                Counterparty Wallet
              </label>
              <div style={{ display: "flex", gap: 8, minWidth: 0 }}>
                <input
                  id="trade-counterparty-input"
                  data-testid="trade-counterparty-input"
                  className="ax-input mono"
                  value={counterpartyWallet}
                  onChange={(e) => setCounterpartyWallet(e.target.value)}
                  placeholder="0x..."
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={loadingCounterparty}
                  onClick={() => void loadCounterpartyCollection(counterpartyWallet)}
                  style={{ flexShrink: 0 }}
                >
                  {loadingCounterparty ? "..." : "Load"}
                </button>
              </div>
            </div>

            <div style={{ display: "grid", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--t2)" }}>
                <span>Your Owned Cards ({offeredIds.length} selected)</span>
                <span className="mono">{myOwnedForTrade.length} available</span>
              </div>
              {myOwnedForTrade.length > 0 && (
                <div className="relative">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
                  <input
                    type="text"
                    value={offeredSearch}
                    onChange={(e) => {
                      setOfferedSearch(e.target.value);
                      setOfferedPickerPage(1);
                    }}
                    placeholder="Search your tradable cards..."
                    className="ax-input"
                    style={{ paddingLeft: 28, fontSize: 12 }}
                  />
                </div>
              )}
              {myOwnedForTrade.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--t3)", padding: "8px 0" }}>
                  Rip a pack first to hold tradable OWNED cards.
                </div>
              ) : pagedMyOwnedForTrade.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--t3)", padding: "8px 0" }}>
                  No owned cards match &ldquo;{offeredSearch}&rdquo;.
                </div>
              ) : (
                <>
                  <div className="ax-picker-grid">
                    {pagedMyOwnedForTrade.map((item) => (
                      <button
                        key={item.pullId}
                        type="button"
                        className={`ax-picker-chip ${offeredIds.includes(item.pullId) ? "is-selected" : ""}`}
                        onClick={() => toggleId(offeredIds, item.pullId, setOfferedIds)}
                      >
                        <span className="ax-picker-chip-text">{item.card.name}</span>
                        <span className="mono" style={{ color: "var(--gold)", flexShrink: 0 }}>
                          ${item.card.fmvUsdc.toFixed(2)}
                        </span>
                      </button>
                    ))}
                  </div>
                  <PaginationBar
                    variant="compact"
                    page={offeredPickerPage}
                    pageSize={PICKER_PAGE_SIZE}
                    total={filteredMyOwnedForTrade.length}
                    totalPages={Math.ceil(filteredMyOwnedForTrade.length / PICKER_PAGE_SIZE)}
                    itemLabel="cards"
                    testIdPrefix="trade-offered-picker-pagination"
                    onPageChange={setOfferedPickerPage}
                  />
                </>
              )}
            </div>

            <div style={{ display: "grid", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--t2)" }}>
                <span>Requested Counterparty Cards ({requestedIds.length} selected)</span>
                <span className="mono">{counterpartyItems.length} available</span>
              </div>
              {counterpartyItems.length > 0 && (
                <div className="relative">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
                  <input
                    type="text"
                    value={requestedSearch}
                    onChange={(e) => {
                      setRequestedSearch(e.target.value);
                      setRequestedPickerPage(1);
                    }}
                    placeholder="Search counterparty cards..."
                    className="ax-input"
                    style={{ paddingLeft: 28, fontSize: 12 }}
                  />
                </div>
              )}
              {counterpartyItems.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--t3)", padding: "8px 0" }}>
                  Click Load to inspect counterparty&apos;s tradable cards.
                </div>
              ) : pagedCounterpartyItems.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--t3)", padding: "8px 0" }}>
                  No counterparty cards match &ldquo;{requestedSearch}&rdquo;.
                </div>
              ) : (
                <>
                  <div className="ax-picker-grid">
                    {pagedCounterpartyItems.map((item) => (
                      <button
                        key={item.pullId}
                        type="button"
                        className={`ax-picker-chip ${requestedIds.includes(item.pullId) ? "is-selected" : ""}`}
                        onClick={() => toggleId(requestedIds, item.pullId, setRequestedIds)}
                      >
                        <span className="ax-picker-chip-text">{item.card.name}</span>
                        <span className="mono" style={{ color: "var(--gold)", flexShrink: 0 }}>
                          ${item.card.fmvUsdc.toFixed(2)}
                        </span>
                      </button>
                    ))}
                  </div>
                  <PaginationBar
                    variant="compact"
                    page={requestedPickerPage}
                    pageSize={PICKER_PAGE_SIZE}
                    total={filteredCounterpartyItems.length}
                    totalPages={Math.ceil(filteredCounterpartyItems.length / PICKER_PAGE_SIZE)}
                    itemLabel="cards"
                    testIdPrefix="trade-requested-picker-pagination"
                    onPageChange={setRequestedPickerPage}
                  />
                </>
              )}
            </div>

            <div style={{ display: "grid", gap: 6 }}>
              <label htmlFor="trade-note-input" style={{ fontSize: 11.5, color: "var(--t2)", fontWeight: 600 }}>
                Trade Note (optional)
              </label>
              <input
                id="trade-note-input"
                className="ax-input"
                maxLength={180}
                value={tradeNote}
                onChange={(e) => setTradeNote(e.target.value)}
                placeholder="1-for-1 Sovereign swap for Binder set completion"
              />
            </div>

            {!isConnected || !walletAddress ? (
              <button
                type="button"
                data-testid="trade-connect-btn"
                className="btn btn-primary"
                onClick={() => onOpenConnect?.()}
              >
                <Wallet size={14} />
                <span>Connect Wallet to Propose Swap</span>
              </button>
            ) : isPromoSession ? (
              <button
                type="button"
                data-testid="trade-connect-btn"
                className="btn"
                onClick={() => onOpenConnect?.()}
              >
                <Wallet size={14} />
                <span>Promo Pass · Connect Real Wallet for P2P Swaps</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="trade-propose-btn"
                className="btn btn-primary"
                disabled={tradeBusy || offeredIds.length === 0 || requestedIds.length === 0}
                onClick={() => void handleTradeSubmit()}
              >
                <ArrowLeftRight size={14} />
                <span>{tradeBusy ? "Escrowing Cards..." : "Propose P2P Swap"}</span>
              </button>
            )}
          </div>

          {/* Trade Offers List */}
          <div className="ax-social-card-list" data-testid="trade-list">
            {onTradesStatusFilterChange ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter trades by status">
                  {(
                    [
                      { id: "ALL", label: "All" },
                      { id: "OPEN", label: "Open" },
                      { id: "ACCEPTED", label: "Accepted" },
                      { id: "CANCELLED", label: "Cancelled" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={tradesStatusFilter === tab.id}
                      data-testid={`trade-status-${tab.id.toLowerCase()}`}
                      onClick={() => onTradesStatusFilterChange(tab.id)}
                      className={`btn btn-sm ${tradesStatusFilter === tab.id ? "btn-primary" : ""}`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <span className="mono text-[11px] text-slate-400">
                  {tradesPagination?.total ?? trades.length} swaps
                </span>
              </div>
            ) : null}

            {trades.length === 0 ? (
              <div className="panel" style={{ padding: 24, textAlign: "center", color: "var(--t3)" }}>
                No P2P trades match this status yet. Propose an atomic swap to exchange duplicate pulls.
              </div>
            ) : (
              trades.map((trade) => {
                const isCounterparty = Boolean(walletLower) && trade.counterpartyWallet.toLowerCase() === walletLower;
                const isProposer = Boolean(walletLower) && trade.proposerWallet.toLowerCase() === walletLower;
                const busyThis = tradeActionId === trade.tradeId;

                return (
                  <div key={trade.tradeId} className="ax-social-card" data-testid={`trade-card-${trade.tradeId}`}>
                    <div className="ax-social-card-head">
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 800, fontSize: 14, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span className="mono">{shortAddr(trade.proposerWallet)}</span>
                          <ArrowLeftRight size={13} style={{ color: "var(--primary)" }} />
                          <span className="mono">{shortAddr(trade.counterpartyWallet)}</span>
                        </div>
                        <div className="ax-social-meta-row" style={{ marginTop: 4 }}>
                          <span className="mono">{trade.tradeId}</span>
                          <span>{new Date(trade.createdAt).toLocaleString()}</span>
                        </div>
                      </div>
                      <span className={`ax-status-pill mono ${tradeStatusClass(trade.status)}`}>
                        {trade.status}
                      </span>
                    </div>

                    {trade.note && (
                      <div style={{ fontSize: 12.5, color: "var(--t2)", fontStyle: "italic" }}>
                        “{trade.note}”
                      </div>
                    )}

                    <div className="ax-trade-sides">
                      <div className="ax-trade-side-box">
                        <div style={{ fontSize: 11, fontWeight: 700, color: "var(--t2)", textTransform: "uppercase", display: "flex", alignItems: "center", gap: 6 }}>
                          <span>Offered ({trade.offeredItems.length})</span>
                          {trade.status === "OPEN" && <Lock size={11} style={{ color: "#38bdf8" }} />}
                        </div>
                        <div className="ax-social-actions">
                          {trade.offeredItems.map((it) => (
                            <button
                              key={`${trade.tradeId}-off-${it.cardInstanceId}`}
                              type="button"
                              className="btn btn-sm"
                              onClick={() => onSelectCard(it.cardInstanceId)}
                            >
                              <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                                {it.card.name} (${it.card.fmvUsdc.toFixed(2)})
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="ax-trade-side-box">
                        <div style={{ fontSize: 11, fontWeight: 700, color: "var(--t2)", textTransform: "uppercase" }}>
                          Requested ({trade.requestedItems.length})
                        </div>
                        <div className="ax-social-actions">
                          {trade.requestedItems.map((it) => (
                            <button
                              key={`${trade.tradeId}-req-${it.cardInstanceId}`}
                              type="button"
                              className="btn btn-sm"
                              onClick={() => onSelectCard(it.cardInstanceId)}
                            >
                              <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                                {it.card.name} (${it.card.fmvUsdc.toFixed(2)})
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="ax-social-actions">
                      {trade.status === "OPEN" && isCounterparty && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busyThis}
                          onClick={async () => {
                            setTradeActionId(trade.tradeId);
                            try {
                              await onAcceptTrade(trade.tradeId);
                            } finally {
                              setTradeActionId(null);
                            }
                          }}
                        >
                          <CheckCircle2 size={13} />
                          <span>{busyThis ? "Swapping..." : "Accept Swap (+50 XP)"}</span>
                        </button>
                      )}

                      {trade.status === "OPEN" && (isProposer || isCounterparty) && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busyThis}
                          onClick={async () => {
                            setTradeActionId(trade.tradeId);
                            try {
                              await onCancelTrade(trade.tradeId);
                            } finally {
                              setTradeActionId(null);
                            }
                          }}
                        >
                          <XCircle size={13} />
                          <span>{busyThis ? "..." : isProposer ? "Cancel Offer" : "Decline"}</span>
                        </button>
                      )}

                      {trade.walrusUrl && (
                        <a
                          href={trade.walrusUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-sm"
                          style={{ textDecoration: "none" }}
                        >
                          <span>Walrus Receipt</span>
                          <ExternalLink size={12} />
                        </a>
                      )}
                    </div>
                  </div>
                );
              })
            )}
            {tradesPagination && onTradesPageChange ? (
              <PaginationBar
                page={tradesPagination.page}
                pageSize={tradesPagination.pageSize}
                total={tradesPagination.total}
                totalPages={tradesPagination.totalPages}
                hasNext={tradesPagination.hasNext}
                hasPrev={tradesPagination.hasPrev}
                loading={tradesLoading}
                itemLabel="swaps"
                testIdPrefix="trades-pagination"
                onPageChange={onTradesPageChange}
              />
            ) : null}
          </div>
        </div>
        </>
      )}
    </div>
  );
}
