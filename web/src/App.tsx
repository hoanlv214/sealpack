import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AppHeader, type TabId } from "./components/AppHeader";
import { BattlesView } from "./components/BattlesView";
import { CardDetailModal } from "./components/CardDetailModal";
import { CollectionView } from "./components/CollectionView";
import { GachaReelMachine, type ReelPhase } from "./components/GachaReelMachine";
import { GrailVaultView } from "./components/GrailVaultView";
import { LeaderboardView } from "./components/LeaderboardView";
import { LiveFeedView } from "./components/LiveFeedView";
import { PackControlSidebar, PackStrip } from "./components/PackShelf";
import { ProofModal } from "./components/ProofModal";
import { WhatsInsideSection } from "./components/WhatsInsideSection";
import { useSealPackWallet } from "./hooks/useSealPackWallet";
import {
  api,
  type BattleDetail,
  type BattleMode,
  type BattleWinRule,
  type MachineSummary,
  type PullRecord,
  type TreasuryStatus,
  type VaultState,
} from "./services/api";
import { soundEngine } from "./services/sound";
import { shortAddr } from "./services/wallet";
import { friendlyError } from "./utils/errors";


export function App() {
  const [tab, setTab] = useState<TabId>("packs");
  const [machines, setMachines] = useState<MachineSummary[]>([]);
  const [selectedMachineId, setSelectedMachineId] = useState<"spark" | "nova" | "sovereign">("spark");
  const [treasury, setTreasury] = useState<TreasuryStatus | null>(null);
  const [vault, setVault] = useState<VaultState | null>(null);
  const [feed, setFeed] = useState<PullRecord[]>([]);
  const [battles, setBattles] = useState<BattleDetail[]>([]);
  const [battleCardId, setBattleCardId] = useState<string | null>(null);
  const [leaderboardTick, setLeaderboardTick] = useState(0);

  const {
    address: walletAddress,
    isConnected,
    isWrongNetwork,
    usdcBalance: walletBalance,
    refetchBalance,
    openConnectModal,
    openAccountModal,
    switchToArc,
    disconnectWallet,
    sendArcUsdc,
  } = useSealPackWallet();

  const [collection, setCollection] = useState<{
    totalOwned: number;
    totalPortfolioFmvUsdc: number;
    totalBuybackValueUsdc: number;
    items: PullRecord[];
  }>({ totalOwned: 0, totalPortfolioFmvUsdc: 0, totalBuybackValueUsdc: 0, items: [] });

  const [packQuantity, setPackQuantity] = useState<1 | 3 | 5>(1);
  const [turboMode, setTurboMode] = useState(false);
  const [reelPhase, setReelPhase] = useState<ReelPhase>("idle");
  const [landedPulls, setLandedPulls] = useState<PullRecord[]>([]);
  const [ripError, setRipError] = useState("");
  const [proofPullId, setProofPullId] = useState<string | null>(null);

  const effectiveWallet = walletAddress || treasury?.treasuryAddress || "";
  const ripBusy = reelPhase === "spinning" || reelPhase === "landing";

  const refreshAll = useCallback(async () => {
    try {
      const [healthRes, machRes, feedRes, vaultRes, battlesRes] = await Promise.all([
        api.getHealth(),
        api.getMachines(),
        api.getFeed(),
        api.getVaults(),
        api.getBattles(30).catch(() => ({ ok: true, battles: [] as BattleDetail[] })),
      ]);
      setTreasury(healthRes.treasury);
      setMachines(machRes.machines);
      setFeed(feedRes.items);
      setVault(vaultRes.activeVault);
      setBattles(battlesRes.battles || []);
      setLeaderboardTick((n) => n + 1);

      const owner = walletAddress || healthRes.treasury.treasuryAddress;
      if (owner) {
        const col = await api.getCollection(owner);
        setCollection(col);
      }
      if (walletAddress) {
        void refetchBalance();
      }
    } catch (err) {
      console.warn("Refresh error:", err);
    }
  }, [refetchBalance, walletAddress]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const handleOpenConnect = async () => {
    setRipError("");
    soundEngine.playClick();
    try {
      await openConnectModal();
    } catch (err) {
      const msg = friendlyError(err, "Failed to open wallet modal");
      setRipError(msg);
      toast.error(msg);
    }
  };

  const handleOpenAccount = async () => {
    soundEngine.playClick();
    try {
      await openAccountModal();
    } catch (err) {
      toast.error(friendlyError(err, "Failed to open wallet account"));
    }
  };

  const handleSwitchArc = async (): Promise<boolean> => {
    try {
      await switchToArc();
      return true;
    } catch (err) {
      toast.error(friendlyError(err, "Failed to switch to Arc Testnet"));
      return false;
    }
  };

  const selectedMachine = machines.find((m) => m.config.id === selectedMachineId) || machines[0];

  const handleCreateBattle = async (params: {
    machineId: "spark" | "nova" | "sovereign";
    mode: BattleMode;
    winRule: BattleWinRule;
    packsPerPlayer: number;
    fillWithBot: boolean;
    entryCostUsdc: number;
  }): Promise<BattleDetail> => {
    if (!effectiveWallet) {
      throw new Error("Connect a wallet or enable sponsored demo first.");
    }
    soundEngine.playPackTear();
    const toastId = toast.loading(
      params.fillWithBot ? "Launching Battle vs House Bot on Arc + Walrus..." : "Creating Open Battle Lobby...",
    );
    try {
      let res: { ok: boolean; battle: BattleDetail };
      if (isConnected && walletAddress && treasury) {
        const txHash = await sendArcUsdc(treasury.treasuryAddress, params.entryCostUsdc);
        res = await api.createBattle({
          machineId: params.machineId,
          mode: params.mode,
          winRule: params.winRule,
          packsPerPlayer: params.packsPerPlayer,
          fillWithBot: params.fillWithBot,
          playerWallet: walletAddress,
          txHash,
        });
      } else {
        res = await api.createBattle({
          machineId: params.machineId,
          mode: params.mode,
          winRule: params.winRule,
          packsPerPlayer: params.packsPerPlayer,
          fillWithBot: params.fillWithBot,
          playerWallet: effectiveWallet,
          demoSponsored: true,
        });
      }
      toast.success(
        res.battle.status === "SETTLED"
          ? `Battle Settled · Winner ${shortAddr(res.battle.winnerWallet || "")} (+$${res.battle.totalPotFmvUsdc.toFixed(2)})`
          : `Lobby ${res.battle.battleId} Open`,
        { id: toastId },
      );
      void refreshAll();
      return res.battle;
    } catch (err) {
      toast.error(friendlyError(err, "Battle creation failed"), { id: toastId });
      throw err;
    }
  };

  const handleJoinBattle = async (battle: BattleDetail): Promise<BattleDetail> => {
    if (!effectiveWallet) {
      throw new Error("Connect a wallet or enable sponsored demo first.");
    }
    const toastId = toast.loading("Joining Battle seat...");
    try {
      let res: { ok: boolean; battle: BattleDetail };
      if (isConnected && walletAddress && treasury) {
        const txHash = await sendArcUsdc(treasury.treasuryAddress, battle.entryCostUsdc);
        res = await api.joinBattle(battle.battleId, { playerWallet: walletAddress, txHash });
      } else {
        res = await api.joinBattle(battle.battleId, { playerWallet: effectiveWallet, demoSponsored: true });
      }
      toast.success(
        res.battle.status === "SETTLED"
          ? `Battle Settled · Winner ${shortAddr(res.battle.winnerWallet || "")}!`
          : "Joined Battle seat",
        { id: toastId },
      );
      void refreshAll();
      return res.battle;
    } catch (err) {
      toast.error(friendlyError(err, "Failed to join battle"), { id: toastId });
      throw err;
    }
  };

  const handleFillBattleBots = async (battleId: string): Promise<BattleDetail> => {
    const toastId = toast.loading("Filling remaining seats with House Bot & resolving...");
    try {
      const res = await api.fillBattleBots(battleId);
      toast.success(`Battle Settled · Winner ${shortAddr(res.battle.winnerWallet || "")}!`, { id: toastId });
      void refreshAll();
      return res.battle;
    } catch (err) {
      toast.error(friendlyError(err, "Failed to fill with bots"), { id: toastId });
      throw err;
    }
  };

  const handleRipWithWallet = async () => {
    if (!selectedMachine || !treasury) return;
    setRipError("");
    if (!isConnected || !walletAddress) {
      toast.info("Connect your wallet via Reown to rip with Arc USDC");
      await handleOpenConnect();
      return;
    }
    const totalCost = Math.round(selectedMachine.config.packPriceUsdc * packQuantity * 1e6) / 1e6;
    soundEngine.playPackTear();
    setLandedPulls([]);
    setReelPhase("spinning");
    const toastId = toast.loading("Confirm Arc USDC transfer in your wallet...");
    try {
      const txHash = await sendArcUsdc(treasury.treasuryAddress, totalCost);
      toast.loading("Confirming on Arc Testnet (~0.5s)...", { id: toastId });
      const res = await api.ripPack({
        machineId: selectedMachine.config.id,
        playerWallet: walletAddress,
        txHash,
        quantity: packQuantity,
        turboAutoBuyback: turboMode,
      });
      const pulledList = res.pulls?.length ? res.pulls : [res.pull];
      const topCard = res.bestPull || pulledList[pulledList.length - 1];
      setLandedPulls(pulledList);
      setReelPhase("landing");
      toast.success(
        pulledList.length > 1
          ? `Opened ${pulledList.length}x Combo Â· Top pull ${topCard.card.name}!`
          : `Pulled ${topCard.card.name} (${topCard.card.rarity.toUpperCase()})`,
        {
          id: toastId,
          description: `Slot #${topCard.slotIndex + 1} Â· FMV $${topCard.card.fmvUsdc.toFixed(2)} Â· Arc Block #${topCard.arcPayment.blockNumber}`,
          action: {
            label: "Inspect Proof",
            onClick: () => setProofPullId(topCard.pullId),
          },
        },
      );
      void refreshAll();
    } catch (err) {
      setReelPhase("idle");
      const msg = friendlyError(err, "Pack rip failed");
      setRipError(msg);
      toast.error(msg, { id: toastId });
    }
  };

  const handleRipSponsored = async () => {
    if (!selectedMachine || !effectiveWallet) return;
    setRipError("");
    soundEngine.playClick();
    setLandedPulls([]);
    setReelPhase("spinning");
    const toastId = toast.loading(
      `Ripping ${packQuantity > 1 ? `${packQuantity}x ` : ""}${selectedMachine.config.name} on Arc Testnet...`,
    );
    try {
      const res = await api.ripPack({
        machineId: selectedMachine.config.id,
        playerWallet: effectiveWallet,
        quantity: packQuantity,
        turboAutoBuyback: turboMode,
        demoSponsored: true,
      });
      const pulledList = res.pulls?.length ? res.pulls : [res.pull];
      const topCard = res.bestPull || pulledList[pulledList.length - 1];
      setLandedPulls(pulledList);
      setReelPhase("landing");
      toast.success(
        pulledList.length > 1
          ? `Opened ${pulledList.length}x Combo Â· Top pull ${topCard.card.name}!`
          : `Pulled ${topCard.card.name} (${topCard.card.rarity.toUpperCase()})`,
        {
          id: toastId,
          description: `Slot #${topCard.slotIndex + 1} Â· FMV $${topCard.card.fmvUsdc.toFixed(2)} Â· Arc Block #${topCard.arcPayment.blockNumber}`,
          action: {
            label: "Inspect Proof",
            onClick: () => setProofPullId(topCard.pullId),
          },
        },
      );
      void refreshAll();
    } catch (err) {
      setReelPhase("idle");
      const msg = friendlyError(err, "Sponsored pack rip failed");
      setRipError(msg);
      toast.error(msg, { id: toastId });
    }
  };

  const handleTapCenterPack = () => {
    if (isConnected && walletAddress) {
      void handleRipWithWallet();
    } else if (treasury?.sponsoredDemoAvailable) {
      void handleRipSponsored();
    } else {
      void handleOpenConnect();
    }
  };

  const handleBuyback = async (pullId: string) => {
    const owner = effectiveWallet;
    if (!owner) {
      const err = new Error("Connect a wallet first.");
      toast.error(err.message);
      throw err;
    }
    const toastId = toast.loading("Executing Instant Buyback on Arc Testnet...");
    try {
      const res = await api.buybackPull(pullId, owner);
      setLandedPulls((prev) => prev.map((p) => (p.pullId === pullId ? res.pull : p)));
      const payout = res.pull.arcBuyback?.amountUsdc ?? res.pull.buybackValueUsdc;
      const explorerUrl = res.pull.arcBuyback?.explorerUrl;
      toast.success(`Instant Buyback settled: +$${payout.toFixed(4)} USDC`, {
        id: toastId,
        description: explorerUrl
          ? "Payout confirmed on Arc Testnet & returned to pool"
          : "Returned to treasury pool",
        action: explorerUrl
          ? {
              label: "ArcScan",
              onClick: () => window.open(explorerUrl, "_blank", "noopener,noreferrer"),
            }
          : undefined,
      });
      await refreshAll();
    } catch (err) {
      const msg = friendlyError(err, "Instant Buyback failed");
      toast.error(msg, { id: toastId });
      throw err;
    }
  };

  const handleBuybackBatch = async (pullIds: string[]) => {
    const owner = effectiveWallet;
    if (!owner) {
      const err = new Error("Connect a wallet first.");
      toast.error(err.message);
      throw err;
    }
    const toastId = toast.loading(`Settling ${pullIds.length}x Combo Buyback on Arc Testnet...`);
    try {
      const res = await api.buybackBatch(pullIds, owner);
      const updatedMap = new Map(res.pulls.map((p) => [p.pullId, p]));
      setLandedPulls((prev) => prev.map((p) => updatedMap.get(p.pullId) || p));
      const explorerUrl = res.arcBuyback?.explorerUrl;
      toast.success(
        `Instant Buyback settled: +$${res.totalPayoutUsdc.toFixed(4)} USDC (${res.pulls.length} cards)`,
        {
          id: toastId,
          description: "Combined payout confirmed in 1 Arc Testnet transaction",
          action: explorerUrl
            ? {
                label: "ArcScan",
                onClick: () => window.open(explorerUrl, "_blank", "noopener,noreferrer"),
              }
            : undefined,
        },
      );
      await refreshAll();
    } catch (err) {
      const msg = friendlyError(err, "Combo Buyback failed");
      toast.error(msg, { id: toastId });
      throw err;
    }
  };

  const handleContributeWallet = async (vaultId: string, amountUsdc: number) => {
    if (!treasury) return;
    if (!isConnected || !walletAddress) {
      toast.info("Connect your wallet via Reown to contribute Arc USDC");
      await openConnectModal();
      return;
    }
    const toastId = toast.loading(`Contributing $${amountUsdc.toFixed(2)} USDC to Grail Vault...`);
    try {
      const txHash = await sendArcUsdc(treasury.treasuryAddress, amountUsdc);
      const res = await api.contributeVault(vaultId, {
        contributorWallet: walletAddress,
        txHash,
        amountUsdc,
      });
      setVault(res.vault);
      if (res.vault.status === "REVEALED") {
        toast.success(`Grail Vault Unsealed! Winner: ${shortAddr(res.vault.winnerWallet)}`, {
          id: toastId,
          description: res.vault.prizeCard
            ? `Unlocked ${res.vault.prizeCard.name} ($${res.vault.prizeCard.fmvUsdc.toFixed(2)} FMV)`
            : "Walrus rev 1 reveal finalized",
        });
      } else {
        toast.success(`Contributed +$${amountUsdc.toFixed(2)} USDC to Grail Vault`, {
          id: toastId,
          description: `${res.vault.progressPct.toFixed(1)}% funded ($${res.vault.fundedUsdc.toFixed(2)} / $${res.vault.targetUsdc.toFixed(2)})`,
        });
      }
      await refreshAll();
    } catch (err) {
      const msg = friendlyError(err, "Vault contribution failed");
      toast.error(msg, { id: toastId });
      throw err;
    }
  };

  const handleContributeSponsored = async (vaultId: string, amountUsdc: number) => {
    const addr = effectiveWallet;
    if (!addr) throw new Error("Treasury unavailable.");
    const toastId = toast.loading(`Sponsoring +$${amountUsdc.toFixed(2)} USDC to Grail Vault...`);
    try {
      const res = await api.contributeVault(vaultId, {
        contributorWallet: addr,
        amountUsdc,
        demoSponsored: true,
      });
      setVault(res.vault);
      if (res.vault.status === "REVEALED") {
        toast.success(`Grail Vault Unsealed! Winner: ${shortAddr(res.vault.winnerWallet)}`, {
          id: toastId,
          description: res.vault.prizeCard
            ? `Unlocked ${res.vault.prizeCard.name} ($${res.vault.prizeCard.fmvUsdc.toFixed(2)} FMV)`
            : "Walrus rev 1 reveal finalized",
        });
      } else {
        toast.success(`Sponsored +$${amountUsdc.toFixed(2)} USDC to Grail Vault`, {
          id: toastId,
          description: `${res.vault.progressPct.toFixed(1)}% funded ($${res.vault.fundedUsdc.toFixed(2)} / $${res.vault.targetUsdc.toFixed(2)})`,
        });
      }
      await refreshAll();
    } catch (err) {
      const msg = friendlyError(err, "Sponsored vault contribution failed");
      toast.error(msg, { id: toastId });
      throw err;
    }
  };

  const handleResetVault = async () => {
    const toastId = toast.loading("Sealing fresh Mystery Grail crate on Walrus...");
    try {
      const res = await api.resetVault();
      setVault(res.vault);
      toast.success("Fresh Mystery Grail Vault pre-sealed on Walrus rev 0", { id: toastId });
      await refreshAll();
    } catch (err) {
      const msg = friendlyError(err, "Failed to reset vault");
      toast.error(msg, { id: toastId });
      throw err;
    }
  };

  return (
    <>
      <AppHeader
        tab={tab}
        onTabChange={setTab}
        collectionCount={collection.totalOwned}
        isWrongNetwork={isWrongNetwork}
        onSwitchArc={handleSwitchArc}
        isConnected={isConnected}
        walletAddress={walletAddress}
        walletBalance={walletBalance}
        onRefreshBalance={() => void refetchBalance()}
        onOpenAccount={handleOpenAccount}
        onOpenConnect={handleOpenConnect}
        onDisconnect={disconnectWallet}
      />
      <div className="app-shell">

      {tab === "packs" && selectedMachine && (
        <div className="flex flex-col gap-5">
          {/* Top Compact Booster Pack Selector Row */}
          <PackStrip
            machines={machines}
            selectedId={selectedMachineId}
            disabled={ripBusy}
            onSelect={(id) => {
              soundEngine.playClick();
              setSelectedMachineId(id);
              setLandedPulls([]);
              setReelPhase("idle");
              setRipError("");
            }}
          />

          {/* Main 2-Column Hero Stage (Left: 3D Pack Carousel & Video Reveal | Right: Control Sidebar) */}
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-6 items-start">
            <GachaReelMachine
              machine={selectedMachine}
              phase={reelPhase}
              landedPulls={landedPulls}
              quantity={packQuantity}
              turboMode={turboMode}
              onLandingComplete={() => setReelPhase("revealed")}
              onBuyback={handleBuyback}
              onBuybackBatch={handleBuybackBatch}
              onOpenProof={(id) => setProofPullId(id)}
              onResetToIdle={() => {
                setLandedPulls([]);
                setReelPhase("idle");
              }}
              onTapPackToOpen={handleTapCenterPack}
            />

            <PackControlSidebar
              machine={selectedMachine}
              treasury={treasury}
              vault={vault}
              walletAddress={walletAddress}
              quantity={packQuantity}
              onChangeQuantity={(q) => {
                soundEngine.playClick();
                setPackQuantity(q);
              }}
              turboMode={turboMode}
              onToggleTurbo={(v) => {
                soundEngine.playClick();
                setTurboMode(v);
              }}
              busy={ripBusy}
              error={ripError}
              onRipWithWallet={handleRipWithWallet}
              onRipSponsored={handleRipSponsored}
              onOpenVaultTab={() => {
                soundEngine.playClick();
                setTab("vault");
              }}
            />
          </div>

          {/* Below-the-Fold What's Inside / Latest Pulls Showcase + Conic Trail Grail Card */}
          <WhatsInsideSection
            machine={selectedMachine}
            machines={machines}
            feed={feed}
            vault={vault}
            onSelectMachine={(id) => {
              soundEngine.playClick();
              setSelectedMachineId(id);
              setLandedPulls([]);
              setReelPhase("idle");
              setRipError("");
            }}
            onOpenProof={(id) => setProofPullId(id)}
            onOpenVaultTab={() => {
              soundEngine.playClick();
              setTab("vault");
            }}
          />
        </div>
      )}

      {tab === "vault" && (
        <GrailVaultView
          vault={vault}
          treasury={treasury}
          walletAddress={walletAddress}
          onContributeWallet={handleContributeWallet}
          onContributeSponsored={handleContributeSponsored}
          onResetVault={handleResetVault}
        />
      )}

      {tab === "collection" && (
        <CollectionView
          walletAddress={effectiveWallet || "Connect wallet to inspect portfolio"}
          items={collection.items}
          totalOwned={collection.totalOwned}
          totalFmv={collection.totalPortfolioFmvUsdc}
          totalBuyback={collection.totalBuybackValueUsdc}
          onBuyback={handleBuyback}
          onOpenProof={(id) => setProofPullId(id)}
          onPortfolioChanged={() => void refreshAll()}
        />
      )}

      {tab === "battles" && (
        <BattlesView
          machines={machines}
          battles={battles}
          walletAddress={effectiveWallet}
          treasury={treasury}
          isConnected={isConnected}
          onCreateBattle={handleCreateBattle}
          onJoinBattle={handleJoinBattle}
          onFillBots={handleFillBattleBots}
          onSelectCard={(id) => setBattleCardId(id)}
        />
      )}

      {tab === "leaderboard" && (
        <LeaderboardView viewerWallet={effectiveWallet} refreshKey={leaderboardTick} />
      )}

      {tab === "feed" && (
        <LiveFeedView items={feed} onOpenProof={(id) => setProofPullId(id)} />
      )}

      {battleCardId && (
        <CardDetailModal
          cardInstanceId={battleCardId}
          viewerWallet={effectiveWallet}
          onClose={() => {
            setBattleCardId(null);
            void refreshAll();
          }}
          onBuyback={handleBuyback}
          onUpdated={() => void refreshAll()}
        />
      )}

      {proofPullId && (
        <ProofModal
          pullId={proofPullId}
          onClose={() => {
            setProofPullId(null);
            void refreshAll();
          }}
        />
      )}

        <footer className="app-footer" data-testid="app-footer">
          <span className="net-pill">
            <span className="net-dot" />
            Arc + Walrus Testnet
          </span>
          <span className="mono text-[11px] text-slate-500">Chain ID 5042002 · USDC settlement · Walrus-sealed pools</span>
        </footer>
      </div>
    </>
  );
}

export default App;
