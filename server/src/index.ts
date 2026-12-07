import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import cors from "cors";
import express from "express";
import type { MachineId } from "./catalog/cards.js";
import { CONFIG } from "./config.js";
import type { BattleMode, BattleWinRule, LeaderboardSortBy } from "./db/p0Types.js";
import { ArcUsdcService } from "./services/arcUsdc.js";
import { MorseWalrusService } from "./services/morseWalrus.js";
import { SealPackStore } from "./services/store.js";

export function createApp(customDeps?: {
  arc?: ArcUsdcService;
  morse?: MorseWalrusService;
  store?: SealPackStore;
}) {
  const arc = customDeps?.arc || new ArcUsdcService();
  const morse = customDeps?.morse || new MorseWalrusService();
  const store = customDeps?.store || new SealPackStore({ arc, morse });

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "1mb" }));

  // Simple sliding-window rate limiter on write endpoints
  const writeHits = new Map<string, number[]>();
  const rateLimitWrite: express.RequestHandler = (req, res, next) => {
    const ip = req.ip || "local";
    const now = Date.now();
    const arr = (writeHits.get(ip) || []).filter((t) => now - t < 60_000);
    if (arr.length >= 20) {
      res.status(429).json({ error: "Rate limit exceeded (max 20 mutations/min)." });
      return;
    }
    arr.push(now);
    writeHits.set(ip, arr);
    next();
  };

  app.get("/api/health", async (_req, res) => {
    try {
      await store.ensureInitialized();
      const [treasury, morseStatus, storage] = await Promise.all([
        arc.getTreasuryInfo(),
        morse.getStatus(),
        store.getStorageHealth(),
      ]);
      res.json({
        ok: true,
        service: "sealpack",
        storage,
        treasury,
        morse: morseStatus,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/machines", async (_req, res) => {
    try {
      const machines = await store.getMachinesSummary();
      res.json({ ok: true, machines });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/machines/:id/manifest", async (req, res) => {
    try {
      const manifest = await store.getMachineManifest(req.params.id as MachineId);
      res.json({ ok: true, manifest });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes("Unknown") ? 404 : 500).json({ ok: false, error: msg });
    }
  });

  app.post("/api/packs/rip", rateLimitWrite, async (req, res) => {
    try {
      const { machineId, txHash, playerWallet, quantity, turboAutoBuyback, demoSponsored } = req.body || {};
      const result = await store.ripPack({
        machineId,
        txHash,
        playerWallet,
        quantity: quantity !== undefined ? Number(quantity) : 1,
        turboAutoBuyback: Boolean(turboAutoBuyback),
        demoSponsored: Boolean(demoSponsored),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.post("/api/pulls/buyback-batch", rateLimitWrite, async (req, res) => {
    try {
      const { pullIds, playerWallet } = req.body || {};
      const result = await store.buybackBatch({
        pullIds: Array.isArray(pullIds) ? pullIds.map(String) : [],
        playerWallet: String(playerWallet || ""),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.post("/api/pulls/:pullId/buyback", rateLimitWrite, async (req, res) => {
    try {
      const { playerWallet } = req.body || {};
      const pull = await store.buybackPull({
        pullId: String(req.params.pullId || ""),
        playerWallet: String(playerWallet || ""),
      });
      res.json({ ok: true, pull });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.get("/api/collection/:wallet", async (req, res) => {
    try {
      const col = await store.getCollection(req.params.wallet);
      res.json({ ok: true, ...col });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/feed", async (req, res) => {
    try {
      const limit = Number(req.query.limit || 40);
      const items = await store.getFeed(limit);
      res.json({ ok: true, items });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/verify/:pullId", async (req, res) => {
    try {
      const viewerWallet = typeof req.query.wallet === "string" ? req.query.wallet : undefined;
      const result = await store.verifyPull(req.params.pullId, viewerWallet);
      res.json({ ok: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes("not found") ? 404 : 500).json({ ok: false, error: msg });
    }
  });

  app.get("/api/collection/:wallet/binder", async (req, res) => {
    try {
      const binder = await store.getBinder(req.params.wallet);
      res.json({ ok: true, ...binder });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/cards/:cardInstanceId", async (req, res) => {
    try {
      const card = await store.getCardDetail(req.params.cardInstanceId);
      res.json({ ok: true, card });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes("not found") ? 404 : 400).json({ ok: false, error: msg });
    }
  });

  app.get("/api/progression/:wallet", async (req, res) => {
    try {
      const progression = await store.getProgression(req.params.wallet);
      res.json({ ok: true, ...progression });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/missions/:missionId/claim", rateLimitWrite, async (req, res) => {
    try {
      const { playerWallet } = req.body || {};
      const result = await store.claimMission(String(playerWallet || ""), String(req.params.missionId || ""));
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/cosmetics/equip", rateLimitWrite, async (req, res) => {
    try {
      const { playerWallet, cosmeticId } = req.body || {};
      const progression = await store.equipCosmetic(String(playerWallet || ""), String(cosmeticId || ""));
      res.json({ ok: true, ...progression });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/vaults", async (_req, res) => {
    try {
      const data = await store.getVaults();
      res.json({ ok: true, ...data });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/vaults/:vaultId/contribute", rateLimitWrite, async (req, res) => {
    try {
      const { contributorWallet, txHash, amountUsdc, demoSponsored } = req.body || {};
      const vault = await store.contributeVault({
        vaultId: String(req.params.vaultId || ""),
        contributorWallet: String(contributorWallet || ""),
        txHash,
        amountUsdc: amountUsdc !== undefined ? Number(amountUsdc) : undefined,
        demoSponsored: Boolean(demoSponsored),
      });
      res.json({ ok: true, vault });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/vaults/reset", rateLimitWrite, async (_req, res) => {
    try {
      const vault = await store.resetVault();
      res.json({ ok: true, vault });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // P1: Pack Battles & Collector Leaderboard
  app.get("/api/battles", async (req, res) => {
    try {
      const limit = req.query.limit ? Number(req.query.limit) : 30;
      const battles = await store.listBattles(limit);
      res.json({ ok: true, battles });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/battles/:battleId", async (req, res) => {
    try {
      const battle = await store.getBattleDetail(String(req.params.battleId || ""));
      res.json({ ok: true, battle });
    } catch (err) {
      res.status(404).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/battles", rateLimitWrite, async (req, res) => {
    try {
      const { machineId, mode, winRule, packsPerPlayer, playerWallet, txHash, demoSponsored, fillWithBot } =
        req.body || {};
      const battle = await store.createBattle({
        machineId: machineId as MachineId,
        mode: String(mode || "1V1").toUpperCase() as BattleMode,
        winRule: winRule ? (String(winRule).toUpperCase() as BattleWinRule) : undefined,
        packsPerPlayer: packsPerPlayer !== undefined ? Number(packsPerPlayer) : undefined,
        playerWallet: String(playerWallet || ""),
        txHash: txHash ? String(txHash) : undefined,
        demoSponsored: Boolean(demoSponsored),
        fillWithBot: Boolean(fillWithBot),
      });
      res.json({ ok: true, battle });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/battles/:battleId/join", rateLimitWrite, async (req, res) => {
    try {
      const { playerWallet, txHash, demoSponsored } = req.body || {};
      const battle = await store.joinBattle({
        battleId: String(req.params.battleId || ""),
        playerWallet: String(playerWallet || ""),
        txHash: txHash ? String(txHash) : undefined,
        demoSponsored: Boolean(demoSponsored),
      });
      res.json({ ok: true, battle });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/battles/:battleId/fill-bots", rateLimitWrite, async (req, res) => {
    try {
      const battle = await store.fillBattleBots(String(req.params.battleId || ""));
      res.json({ ok: true, battle });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/leaderboard", async (req, res) => {
    try {
      const sortBy = req.query.sortBy ? (String(req.query.sortBy) as LeaderboardSortBy) : "score";
      const limit = req.query.limit ? Number(req.query.limit) : 50;
      const viewerWallet = req.query.wallet ? String(req.query.wallet) : undefined;
      const leaderboard = await store.getLeaderboard({ sortBy, limit, viewerWallet });
      res.json({ ok: true, ...leaderboard });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  return { app, store, arc, morse };
}

const isEntrypoint = Boolean(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url);
if (isEntrypoint) {
  const { app, store } = createApp();
  store
    .ensureInitialized()
    .then(async () => {
      const storage = await store.getStorageHealth();
      console.log(`[SealPack] Storage backend: ${storage.backend} (${storage.target})`);
      app.listen(CONFIG.port, "127.0.0.1", () => {
        console.log(`[SealPack] API listening on http://127.0.0.1:${CONFIG.port}`);
      });
    })
    .catch((err) => {
      console.error("[SealPack] Startup failed:", err);
      process.exit(1);
    });
}
