import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import cors from "cors";
import express from "express";
import type { MachineId } from "./catalog/cards.js";
import { CONFIG } from "./config.js";
import type {
  ActivityCategory,
  BattleMode,
  BattleWinRule,
  LeaderboardSortBy,
  TradeStatus,
} from "./db/types.js";
import { ArcUsdcService } from "./services/arcUsdc.js";
import { ArcSlabNftService } from "./services/arcSlabNft.js";
import { GeminiScoutService, type ScoutContext } from "./services/geminiScout.js";
import { MorseWalrusService } from "./services/morseWalrus.js";
import { buildScoutSnapshot } from "./services/scoutAnalytics.js";
import { SealPackStore } from "./services/store.js";
import { WalletAuthService } from "./services/walletAuth.js";

function createBoundedRateLimiter(opts: {
  maxHits: number;
  windowMs: number;
  maxKeys?: number;
  errorMsg: string;
}): express.RequestHandler {
  const hits = new Map<string, number[]>();
  const maxKeys = opts.maxKeys ?? 5000;
  return (req, res, next) => {
    const ip = req.ip || "local";
    const now = Date.now();
    if (hits.size > maxKeys) {
      for (const [k, timestamps] of hits.entries()) {
        if (timestamps.length === 0 || now - timestamps[timestamps.length - 1] >= opts.windowMs) {
          hits.delete(k);
        }
        if (hits.size <= maxKeys) break;
      }
      if (hits.size > maxKeys) {
        const oldestKey = hits.keys().next().value;
        if (oldestKey) hits.delete(oldestKey);
      }
    }
    const arr = (hits.get(ip) || []).filter((t) => now - t < opts.windowMs);
    if (arr.length >= opts.maxHits) {
      res.status(429).json({ ok: false, error: opts.errorMsg });
      return;
    }
    arr.push(now);
    hits.set(ip, arr);
    next();
  };
}

export function createApp(customDeps?: {
  arc?: ArcUsdcService;
  morse?: MorseWalrusService;
  slabNft?: ArcSlabNftService;
  store?: SealPackStore;
  walletAuth?: WalletAuthService;
  geminiScout?: GeminiScoutService;
  requireWalletAuth?: boolean;
}) {
  const arc = customDeps?.arc || new ArcUsdcService();
  const morse = customDeps?.morse || new MorseWalrusService();
  const slabNft = customDeps?.slabNft || new ArcSlabNftService();
  const store = customDeps?.store || new SealPackStore({ arc, morse, slabNft });
  const walletAuth = customDeps?.walletAuth || new WalletAuthService(() => store.getRawPool());
  const geminiScout = customDeps?.geminiScout || new GeminiScoutService({ store });
  const enforceAuth = customDeps?.requireWalletAuth ?? CONFIG.requireWalletAuth;

  const app = express();
  app.set("trust proxy", CONFIG.trustProxy === "false" ? false : Number(CONFIG.trustProxy) || 1);
  app.use(cors());
  app.use(express.json({ limit: "1mb" }));

  const rateLimitWrite = createBoundedRateLimiter({
    maxHits: 25,
    windowMs: 60_000,
    errorMsg: "Rate limit exceeded (max 25 mutations/min).",
  });
  const rateLimitAuth = createBoundedRateLimiter({
    maxHits: 20,
    windowMs: 60_000,
    errorMsg: "Too many auth attempts, please try again shortly.",
  });
  const rateLimitScout = createBoundedRateLimiter({
    maxHits: 20,
    windowMs: 60_000,
    errorMsg: "AI Scout rate limit exceeded (max 20 requests/min).",
  });

  const sponsoredIpHits = new Map<string, number[]>();
  const sponsoredWalletHits = new Map<string, number[]>();
  const rateLimitSponsored: express.RequestHandler = (req, res, next) => {
    if (!req.body?.demoSponsored) {
      next();
      return;
    }
    const now = Date.now();
    const ip = req.ip || "local";
    const ipArr = (sponsoredIpHits.get(ip) || []).filter((t) => now - t < 60_000);
    if (ipArr.length >= 6) {
      res.status(429).json({ ok: false, error: "Sponsored testnet rate limit exceeded (max 6/min per IP)." });
      return;
    }

    const walletRaw = String(
      req.body?.contributorWallet || req.body?.playerWallet || req.body?.senderWallet || "",
    )
      .trim()
      .toLowerCase();
    if (/^0x[0-9a-f]{40}$/.test(walletRaw)) {
      const wArr = (sponsoredWalletHits.get(walletRaw) || []).filter((t) => now - t < 3_600_000);
      if (wArr.length >= 12) {
        res.status(429).json({ ok: false, error: "Sponsored testnet hourly wallet cap exceeded (max 12/hr)." });
        return;
      }
      wArr.push(now);
      sponsoredWalletHits.set(walletRaw, wArr);
      if (sponsoredWalletHits.size > 5000) {
        const oldest = sponsoredWalletHits.keys().next().value;
        if (oldest) sponsoredWalletHits.delete(oldest);
      }
    }

    ipArr.push(now);
    sponsoredIpHits.set(ip, ipArr);
    if (sponsoredIpHits.size > 5000) {
      const oldest = sponsoredIpHits.keys().next().value;
      if (oldest) sponsoredIpHits.delete(oldest);
    }
    next();
  };

  type AuthedRequest = express.Request & { authWallet?: string; isAdminAuth?: boolean };

  const requireWalletAuth = (
    getTargetWallet?: (req: express.Request) => string | undefined,
    options?: { allowAdminKey?: boolean },
  ): express.RequestHandler => {
    return async (req: AuthedRequest, res, next) => {
      const adminHeader = String(req.header("x-admin-key") || "").trim();
      if (options?.allowAdminKey && CONFIG.adminApiKey && adminHeader && adminHeader === CONFIG.adminApiKey) {
        req.isAdminAuth = true;
        next();
        return;
      }
      if (!enforceAuth) {
        next();
        return;
      }
      try {
        await store.ensureInitialized();
        const authWallet = await walletAuth.verifyBearerToken(req.header("authorization"));
        if (!authWallet) {
          res.status(401).json({
            ok: false,
            code: "WALLET_AUTH_REQUIRED",
            error: "Wallet signature session required. Sign in with your wallet to continue.",
          });
          return;
        }
        const targetRaw = getTargetWallet?.(req);
        if (targetRaw) {
          const cleanTarget = targetRaw.trim().toLowerCase();
          if (cleanTarget && cleanTarget !== authWallet) {
            res.status(403).json({
              ok: false,
              code: "WALLET_MISMATCH",
              error: `Authenticated wallet (${authWallet}) does not match target wallet (${cleanTarget}).`,
            });
            return;
          }
        }
        req.authWallet = authWallet;
        next();
      } catch (err) {
        res.status(401).json({
          ok: false,
          code: "WALLET_AUTH_FAILED",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };
  };

  const requireSponsoredAuth = (
    getTargetWallet?: (req: express.Request) => string | undefined,
  ): express.RequestHandler => {
    const authGuard = requireWalletAuth(getTargetWallet, { allowAdminKey: true });
    return (req, res, next) => {
      if (!req.body?.demoSponsored || CONFIG.allowPublicSponsoredDemo) {
        next();
        return;
      }
      void authGuard(req, res, next);
    };
  };

  app.post("/api/auth/nonce", rateLimitAuth, async (req, res) => {
    try {
      await store.ensureInitialized();
      const { wallet } = req.body || {};
      const issued = await walletAuth.issueNonce(String(wallet || ""));
      res.json({ ok: true, ...issued });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/auth/verify", rateLimitAuth, async (req, res) => {
    try {
      await store.ensureInitialized();
      const { wallet, nonce, signature } = req.body || {};
      const session = await walletAuth.verifySignature({
        wallet: String(wallet || ""),
        nonce: String(nonce || ""),
        signature: String(signature || ""),
      });
      res.json({ ok: true, ...session });
    } catch (err) {
      res.status(401).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/auth/logout", async (req, res) => {
    try {
      await store.ensureInitialized();
      await walletAuth.revokeToken(req.header("authorization"));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/auth/me", async (req, res) => {
    try {
      await store.ensureInitialized();
      const wallet = await walletAuth.verifyBearerToken(req.header("authorization"));
      res.json({ ok: true, authenticated: Boolean(wallet), wallet });
    } catch {
      res.json({ ok: true, authenticated: false, wallet: null });
    }
  });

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

  app.post(
    "/api/packs/rip",
    rateLimitWrite,
    rateLimitSponsored,
    requireSponsoredAuth((req) => req.body?.playerWallet),
    async (req, res) => {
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

  app.post(
    "/api/pulls/buyback-batch",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.playerWallet),
    async (req, res) => {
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
    },
  );

  app.post(
    "/api/pulls/:pullId/buyback",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.playerWallet),
    async (req, res) => {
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
    },
  );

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
      const wallet = typeof req.query.wallet === "string" ? req.query.wallet : "";
      const viewerVerifyXpClaimed = wallet
        ? await store.hasViewerClaimedVerifyXp(card.cardInstanceId, wallet)
        : false;
      res.json({ ok: true, card, viewerVerifyXpClaimed });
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

  app.post(
    "/api/missions/:missionId/claim",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.playerWallet),
    async (req, res) => {
      try {
        const { playerWallet } = req.body || {};
        const result = await store.claimMission(String(playerWallet || ""), String(req.params.missionId || ""));
        res.json({ ok: true, ...result });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post(
    "/api/cosmetics/equip",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.playerWallet),
    async (req, res) => {
      try {
        const { playerWallet, cosmeticId } = req.body || {};
        const progression = await store.equipCosmetic(String(playerWallet || ""), String(cosmeticId || ""));
        res.json({ ok: true, ...progression });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get("/api/vaults", async (_req, res) => {
    try {
      const data = await store.getVaults();
      res.json({ ok: true, ...data });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post(
    "/api/vaults/:vaultId/contribute",
    rateLimitWrite,
    rateLimitSponsored,
    requireSponsoredAuth((req) => req.body?.contributorWallet),
    async (req, res) => {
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
    },
  );

  app.post(
    "/api/vaults/reset",
    rateLimitWrite,
    requireWalletAuth(undefined, { allowAdminKey: true }),
    async (req: AuthedRequest, res) => {
      try {
        const vault = await store.resetVault({
          wallet: req.authWallet,
          isAdmin: Boolean(req.isAdminAuth),
        });
        res.json({ ok: true, vault });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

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

  app.post(
    "/api/battles",
    rateLimitWrite,
    rateLimitSponsored,
    requireSponsoredAuth((req) => req.body?.playerWallet),
    async (req, res) => {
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
    },
  );

  app.post(
    "/api/battles/:battleId/join",
    rateLimitWrite,
    rateLimitSponsored,
    requireSponsoredAuth((req) => req.body?.playerWallet),
    async (req, res) => {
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
    },
  );

  app.post(
    "/api/battles/:battleId/fill-bots",
    rateLimitWrite,
    requireWalletAuth(undefined, { allowAdminKey: true }),
    async (req: AuthedRequest, res) => {
      try {
        const battle = await store.fillBattleBots(
          String(req.params.battleId || ""),
          req.isAdminAuth ? undefined : req.authWallet,
        );
        res.json({ ok: true, battle });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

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

  // ===== P2: Gift Packs, P2P Trading & Unified Activity Feed =====

  app.get("/api/gifts", async (req, res) => {
    try {
      const wallet = req.query.wallet ? String(req.query.wallet) : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : 40;
      const gifts = await store.listGifts({ wallet, limit });
      res.json({ ok: true, gifts });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post(
    "/api/gifts",
    rateLimitWrite,
    rateLimitSponsored,
    requireSponsoredAuth((req) => req.body?.senderWallet),
    async (req, res) => {
      try {
        const { machineId, quantity, senderWallet, recipientWallet, message, txHash, demoSponsored } =
          req.body || {};
        const gift = await store.createGiftPack({
          machineId: String(machineId || "") as MachineId,
          quantity: quantity !== undefined ? Number(quantity) : 1,
          senderWallet: String(senderWallet || ""),
          recipientWallet: String(recipientWallet || ""),
          message: message ? String(message) : undefined,
          txHash: txHash ? String(txHash) : undefined,
          demoSponsored: Boolean(demoSponsored),
        });
        res.json({ ok: true, gift });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post(
    "/api/gifts/:giftId/claim",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.claimerWallet),
    async (req, res) => {
      try {
        const { claimerWallet } = req.body || {};
        const gift = await store.claimGiftPack({
          giftId: String(req.params.giftId || ""),
          claimerWallet: String(claimerWallet || ""),
        });
        res.json({ ok: true, gift });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post(
    "/api/gifts/:giftId/cancel",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.senderWallet),
    async (req, res) => {
      try {
        const { senderWallet } = req.body || {};
        const gift = await store.cancelGiftPack({
          giftId: String(req.params.giftId || ""),
          senderWallet: String(senderWallet || ""),
        });
        res.json({ ok: true, gift });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get("/api/trades", async (req, res) => {
    try {
      const wallet = req.query.wallet ? String(req.query.wallet) : undefined;
      const status = req.query.status ? (String(req.query.status) as TradeStatus) : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : 40;
      const trades = await store.listTrades({ wallet, status, limit });
      res.json({ ok: true, trades });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post(
    "/api/trades",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.proposerWallet),
    async (req, res) => {
      try {
        const { proposerWallet, counterpartyWallet, offeredCardIds, requestedCardIds, note } =
          req.body || {};
        const trade = await store.createTradeOffer({
          proposerWallet: String(proposerWallet || ""),
          counterpartyWallet: String(counterpartyWallet || ""),
          offeredCardIds: Array.isArray(offeredCardIds) ? offeredCardIds.map(String) : [],
          requestedCardIds: Array.isArray(requestedCardIds) ? requestedCardIds.map(String) : [],
          note: note ? String(note) : undefined,
        });
        res.json({ ok: true, trade });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post(
    "/api/trades/:tradeId/accept",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.counterpartyWallet),
    async (req, res) => {
      try {
        const { counterpartyWallet } = req.body || {};
        const trade = await store.acceptTradeOffer({
          tradeId: String(req.params.tradeId || ""),
          counterpartyWallet: String(counterpartyWallet || ""),
        });
        res.json({ ok: true, trade });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post(
    "/api/trades/:tradeId/cancel",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.actorWallet),
    async (req, res) => {
      try {
        const { actorWallet } = req.body || {};
        const trade = await store.cancelTradeOffer({
          tradeId: String(req.params.tradeId || ""),
          actorWallet: String(actorWallet || ""),
        });
        res.json({ ok: true, trade });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get("/api/activity", async (req, res) => {
    try {
      const category = req.query.category
        ? (String(req.query.category) as ActivityCategory)
        : "all";
      const limit = req.query.limit ? Number(req.query.limit) : 50;
      const events = await store.getActivityFeed({ category, limit });
      res.json({ ok: true, events });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ===== P3: On-Chain Arc ERC-721 Graded Slabs =====

  app.get("/api/nft/contract", (_req, res) => {
    res.json({ ok: true, contract: store.getSlabContractInfo() });
  });

  app.get("/api/nft/metadata/:tokenIdOrCardId", async (req, res) => {
    try {
      const metadata = await store.getNftMetadata(String(req.params.tokenIdOrCardId || ""));
      if (!metadata) {
        res.status(404).json({ error: "Token metadata not found" });
        return;
      }
      res.json(metadata);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post(
    "/api/cards/:cardInstanceId/mint",
    rateLimitWrite,
    requireWalletAuth(undefined, { allowAdminKey: true }),
    async (req: AuthedRequest, res) => {
      try {
        const card = await store.mintCardOnChain(
          String(req.params.cardInstanceId || ""),
          req.isAdminAuth ? undefined : req.authWallet,
        );
        res.json({ ok: true, card });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post(
    "/api/cards/:cardInstanceId/withdraw",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.ownerWallet),
    async (req, res) => {
      try {
        const { ownerWallet, recipientWallet } = req.body || {};
        const card = await store.withdrawCardOnChain({
          cardInstanceId: String(req.params.cardInstanceId || ""),
          ownerWallet: String(ownerWallet || ""),
          recipientWallet: recipientWallet ? String(recipientWallet) : undefined,
        });
        res.json({ ok: true, card });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get("/api/cards/:cardInstanceId/onchain", async (req, res) => {
    try {
      const verification = await store.verifyCardOnChain(String(req.params.cardInstanceId || ""));
      res.json({ ok: true, verification });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Read-only AI Pack Scout & Collector Copilot endpoints
  app.get("/api/ai/scout/status", (_req, res) => {
    res.json({ ok: true, ...geminiScout.getStatus() });
  });

  app.get("/api/ai/scout/snapshot", async (req, res) => {
    try {
      const wallet = typeof req.query.wallet === "string" ? req.query.wallet.trim() : undefined;
      const rawMachine =
        typeof req.query.machineId === "string" ? req.query.machineId.trim().toLowerCase() : undefined;
      const machineId =
        rawMachine === "spark" || rawMachine === "nova" || rawMachine === "sovereign"
          ? (rawMachine as MachineId)
          : undefined;
      const pullId = typeof req.query.pullId === "string" ? req.query.pullId.trim() : undefined;

      const snapshot = await buildScoutSnapshot(store, { wallet, machineId, pullId });
      res.json({ ok: true, snapshot });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/ai/scout/chat", rateLimitScout, async (req, res) => {
    const body = req.body || {};
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) {
      res.status(400).json({ ok: false, error: "message is required." });
      return;
    }
    if (message.length > 2000) {
      res.status(400).json({ ok: false, error: "message exceeds 2000 character limit." });
      return;
    }
    if (!geminiScout.isEnabled()) {
      res.status(503).json({
        ok: false,
        code: "GEMINI_API_KEY_MISSING",
        error: "Set GEMINI_API_KEY in .env to enable live Gemini AI Pack Scout streaming.",
      });
      return;
    }

    const previousInteractionId =
      typeof body.previousInteractionId === "string" && body.previousInteractionId.trim()
        ? body.previousInteractionId.trim()
        : undefined;

    const rawCtx = body.context && typeof body.context === "object" ? body.context : {};
    const rawMachine =
      typeof rawCtx.machineId === "string" ? rawCtx.machineId.trim().toLowerCase() : undefined;
    const context: ScoutContext = {
      tab: typeof rawCtx.tab === "string" ? rawCtx.tab.slice(0, 40) : undefined,
      machineId:
        rawMachine === "spark" || rawMachine === "nova" || rawMachine === "sovereign"
          ? (rawMachine as MachineId)
          : undefined,
      wallet: typeof rawCtx.wallet === "string" ? rawCtx.wallet.trim() : undefined,
      pullId: typeof rawCtx.pullId === "string" ? rawCtx.pullId.trim() : undefined,
    };

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const controller = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });

    const writeSse = (event: { type: string }) => {
      if (res.writableEnded || controller.signal.aborted) return;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };

    try {
      await geminiScout.streamChat(
        { message, previousInteractionId, context },
        writeSse,
        controller.signal,
      );
    } catch (err) {
      if (!res.writableEnded && !controller.signal.aborted) {
        writeSse({
          type: "error",
          code: "SCOUT_STREAM_ERROR",
          message: err instanceof Error ? err.message : String(err),
        } as unknown as { type: string });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  return { app, store, arc, morse, slabNft, geminiScout };
}

const isEntrypoint = Boolean(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url);
if (isEntrypoint) {
  const { app, store } = createApp();
  (async () => {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await store.ensureInitialized();
        const storage = await store.getStorageHealth();
        console.log(`[SealPack] Storage backend: ${storage.backend} (${storage.target})`);
        app.listen(CONFIG.port, "127.0.0.1", () => {
          console.log(`[SealPack] API listening on http://127.0.0.1:${CONFIG.port}`);
        });
        return;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt < 3) {
          console.warn(`[SealPack] Startup attempt ${attempt}/3 failed (${msg}), retrying in 2s...`);
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    }
    throw lastErr;
  })().catch((err) => {
    console.error("[SealPack] Startup failed:", err);
    process.exit(1);
  });
}
