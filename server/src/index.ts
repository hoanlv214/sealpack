import { createHash, timingSafeEqual } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import cors from "cors";
import express from "express";
import type { CatalogStatus, MachineId } from "./catalog/cards.js";
import { getRegisteredMachine } from "./catalog/registry.js";
import { isAssetStorageConfigured, uploadCardAssetBlob } from "./services/assetStorage.js";
import {
  CONFIG,
  buildPublicRuntimeConfig,
  getNetworkConfig,
  toPublicNetworkConfig,
  tryParseNetworkId,
  type NetworkId,
  type NetworkRuntimeConfig,
} from "./config.js";
import type {
  ActivityCategory,
  BattleMode,
  BattleWinRule,
  CardInstanceDetailDTO,
  DuelStandingDTO,
  GiftPackDTO,
  LeaderboardSortBy,
  OutboxJobType,
  PaginationMetaDTO,
  RetentionMetricsDTO,
  TradeOfferDTO,
  TradeStatus,
} from "./db/types.js";
import { parsePaginationParams } from "./db/pagination.js";
import { ArcUsdcService, type IArcUsdcService } from "./services/arcUsdc.js";
import { ArcSlabNftService, type IArcSlabNftService } from "./services/arcSlabNft.js";
import {
  type DuelCombatLog,
  type DuelInputSnapshot,
  verifyReplayConsistency,
} from "./services/deckDuelEngine.js";
import { GeminiScoutService, type ScoutContext } from "./services/geminiScout.js";
import { MorseWalrusService, type IMorseWalrusService } from "./services/morseWalrus.js";
import type { BackfillScope } from "./services/backfillReconciler.js";
import type { OutboxLane } from "./services/outboxWorker.js";
import { isValidEvmAddress } from "./services/paymentGuards.js";
import { buildScoutSnapshot } from "./services/scoutAnalytics.js";
import { SealPackStore } from "./services/store.js";
import {
  AdminAuthError,
  type AdminPromoAction,
  PromoConflictError,
  PromoQuotaError,
  WalletAuthService,
} from "./services/walletAuth.js";
import { DailyAlreadyClaimedError, ShowcaseValidationError } from "./db/retentionSqlRepo.js";
import { assertActiveDuelSeason, DeckDuelError } from "./db/deckDuelSqlRepo.js";

export interface NetworkRuntimeContext {
  networkId: NetworkId;
  config: NetworkRuntimeConfig;
  arc: IArcUsdcService;
  morse: IMorseWalrusService;
  slabNft: IArcSlabNftService;
  store: SealPackStore;
  walletAuth: WalletAuthService;
  geminiScout: GeminiScoutService;
}

function resolveAdminWallets(netCfg: NetworkRuntimeConfig, arc: IArcUsdcService): string[] {
  if (netCfg.isMainnet) return [...netCfg.arc.adminWallets];
  const rawTreasury = arc.getTreasuryAddress?.() || "";
  const list = [...netCfg.arc.adminWallets];
  if (rawTreasury && rawTreasury !== "0x0000000000000000000000000000000000000000") {
    list.push(rawTreasury);
  }
  return list;
}

function buildNetworkContext(netCfg: NetworkRuntimeConfig): NetworkRuntimeContext {
  const arc = new ArcUsdcService(netCfg);
  const morse = new MorseWalrusService(netCfg);
  const slabNft = new ArcSlabNftService(netCfg);
  const store = new SealPackStore({ arc, morse, slabNft, networkConfig: netCfg });
  const walletAuth = new WalletAuthService(() => store.getRawPool(), netCfg.arc.chainId, {
    isMainnet: netCfg.isMainnet,
    promoCodes: netCfg.arc.promoPassCodes,
    adminWallets: resolveAdminWallets(netCfg, arc),
  });
  const geminiScout = new GeminiScoutService({ store });
  return {
    networkId: netCfg.id,
    config: netCfg,
    arc,
    morse,
    slabNft,
    store,
    walletAuth,
    geminiScout,
  };
}

function safeSecretEquals(supplied: string, expected: string): boolean {
  if (!supplied || !expected) return false;
  const hashA = createHash("sha256").update(supplied, "utf8").digest();
  const hashB = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(hashA, hashB);
}

function resolveAuthDomain(req: express.Request): string | undefined {
  // Security Audit M4: Never echo an arbitrary attacker Origin header into the wallet
  // sign-in challenge message. Only trust Origin if it is explicitly allowlisted via
  // CORS_ALLOWED_ORIGINS or matches PUBLIC_API_BASE_URL; otherwise fall back to our
  // configured public API host (or WalletAuthService's default domain).
  const originHeader = String(req.header("origin") || "").trim().replace(/\/$/, "");
  const allowedOriginSet = new Set<string>(
    [...CONFIG.corsAllowedOrigins, CONFIG.publicApiBaseUrl]
      .map((u) => u.trim().replace(/\/$/, "").toLowerCase())
      .filter(Boolean),
  );
  if (originHeader && allowedOriginSet.has(originHeader.toLowerCase())) {
    try {
      const host = new URL(originHeader).host;
      if (host) return host;
    } catch {
      // fall through to configured public API host
    }
  }
  if (CONFIG.publicApiBaseUrl) {
    try {
      const host = new URL(CONFIG.publicApiBaseUrl).host;
      if (host) return host;
    } catch {
      // ignore invalid URL
    }
  }
  return undefined;
}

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
  arc?: IArcUsdcService;
  morse?: IMorseWalrusService;
  slabNft?: IArcSlabNftService;
  store?: SealPackStore;
  walletAuth?: WalletAuthService;
  geminiScout?: GeminiScoutService;
  requireWalletAuth?: boolean;
  rateLimitMultiplier?: number;
  defaultNetwork?: NetworkId;
  networkContexts?: Partial<Record<NetworkId, NetworkRuntimeContext>>;
}) {
  const defaultNetwork = customDeps?.defaultNetwork ?? CONFIG.defaultNetwork;
  const hasSingleInjectedDeps = Boolean(
    customDeps &&
      !customDeps.networkContexts &&
      (customDeps.arc ||
        customDeps.morse ||
        customDeps.slabNft ||
        customDeps.store ||
        customDeps.walletAuth ||
        customDeps.geminiScout),
  );

  let contexts: Record<NetworkId, NetworkRuntimeContext>;
  if (customDeps?.networkContexts) {
    contexts = {
      testnet: customDeps.networkContexts.testnet || buildNetworkContext(getNetworkConfig("testnet")),
      mainnet: customDeps.networkContexts.mainnet || buildNetworkContext(getNetworkConfig("mainnet")),
    };
  } else if (hasSingleInjectedDeps) {
    const netCfg = getNetworkConfig(defaultNetwork);
    const arc = customDeps?.arc || new ArcUsdcService(netCfg);
    const morse = customDeps?.morse || new MorseWalrusService(netCfg);
    const slabNft = customDeps?.slabNft || new ArcSlabNftService(netCfg);
    const store = customDeps?.store || new SealPackStore({ arc, morse, slabNft, networkConfig: netCfg });
    const walletAuth =
      customDeps?.walletAuth ||
      new WalletAuthService(() => store.getRawPool(), netCfg.arc.chainId, {
        isMainnet: netCfg.isMainnet,
        promoCodes: netCfg.arc.promoPassCodes,
        adminWallets: resolveAdminWallets(netCfg, arc),
      });
    const geminiScout = customDeps?.geminiScout || new GeminiScoutService({ store });
    const injectedCtx: NetworkRuntimeContext = {
      networkId: defaultNetwork,
      config: netCfg,
      arc,
      morse,
      slabNft,
      store,
      walletAuth,
      geminiScout,
    };
    contexts = { testnet: injectedCtx, mainnet: injectedCtx };
  } else {
    contexts = {
      testnet: buildNetworkContext(getNetworkConfig("testnet")),
      mainnet: buildNetworkContext(getNetworkConfig("mainnet")),
    };
    // Fail-closed Mainnet pre-flight isolation check on real runtime contexts
    if (contexts.mainnet.config.enabled) {
      const mainRouter = contexts.mainnet.config.arc.vaultRouterContractAddress.trim();
      const mainDb = contexts.mainnet.config.storage.databaseUrl.trim();
      const testDb = contexts.testnet.config.storage.databaseUrl.trim();
      const hasValidRouter = /^0x[0-9a-fA-F]{40}$/.test(mainRouter);
      const hasIsolatedDb = Boolean(mainDb) && mainDb !== testDb;
      if (!hasValidRouter || !hasIsolatedDb) {
        console.error(
          "[SealPack:CRITICAL] Mainnet disabled fail-closed: ARC_MAINNET_VAULT_ROUTER_CONTRACT and an isolated MAINNET_DATABASE_URL (distinct from Testnet) are required.",
        );
        contexts.mainnet.config.enabled = false;
        contexts.mainnet.config.statusLabel = "Coming Soon · Mainnet Misconfigured";
      }
    }
  }

  const defaultCtx = contexts[defaultNetwork];
  const { store, arc, morse, slabNft, geminiScout } = defaultCtx;
  const enforceAuth = customDeps?.requireWalletAuth ?? CONFIG.requireWalletAuth;

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", CONFIG.trustProxy === "false" ? false : Number(CONFIG.trustProxy) || 1);
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (req.secure || req.header("x-forwarded-proto") === "https") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });
  app.use(
    cors(
      CONFIG.corsAllowedOrigins.length > 0
        ? {
            origin: (origin, callback) => {
              if (!origin) {
                callback(null, true);
                return;
              }
              const normalized = origin.trim().replace(/\/$/, "");
              if (CONFIG.corsAllowedOrigins.includes(normalized)) {
                callback(null, true);
                return;
              }
              callback(new Error(`Origin ${origin} not allowed by CORS`));
            },
          }
        : undefined,
    ),
  );
  const json1mb = express.json({ limit: "1mb" });
  app.use((req, res, next) => {
    if (req.path === "/api/admin/catalog/assets/upload") {
      return next();
    }
    return json1mb(req, res, next);
  });

  // Public runtime network & contract discovery endpoint (strictly zero secrets)
  app.get("/api/config", async (_req, res) => {
    try {
      await contexts.testnet.store?.ensureInitialized?.().catch(() => undefined);
      const testnetHasPromo =
        (await contexts.testnet.walletAuth?.hasActivePromoCodes?.().catch(() => false)) ?? false;
      const publicConfig = buildPublicRuntimeConfig((id) => {
        const ctx = contexts[id];
        const slabInfo = ctx.slabNft.getContractInfo();
        const rawTreasury = ctx.arc.getTreasuryAddress?.() || "";
        const treasuryAddress =
          rawTreasury && rawTreasury !== "0x0000000000000000000000000000000000000000" ? rawTreasury : "";
        return {
          treasuryAddress,
          morseConfigured: Boolean(ctx.config.morse.privateKey),
          publicationId: ctx.config.morse.publicationId || null,
          slabContractAddress: slabInfo.contractAddress,
          promoPassEnabled:
            !ctx.config.isMainnet &&
            Boolean(treasuryAddress || ctx.config.arc.treasuryPrivateKey) &&
            testnetHasPromo,
        };
      });
      res.json({ ok: true, ...publicConfig });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  const rlScale = Math.max(1, Math.floor(customDeps?.rateLimitMultiplier ?? 1));
  const rateLimitWrite = createBoundedRateLimiter({
    maxHits: 25 * rlScale,
    windowMs: 60_000,
    errorMsg: "Rate limit exceeded (max 25 mutations/min).",
  });
  const rateLimitAuth = createBoundedRateLimiter({
    maxHits: 20 * rlScale,
    windowMs: 60_000,
    errorMsg: "Too many auth attempts, please try again shortly.",
  });
  const rateLimitScout = createBoundedRateLimiter({
    maxHits: 20 * rlScale,
    windowMs: 60_000,
    errorMsg: "AI Scout rate limit exceeded (max 20 requests/min).",
  });
  const rateLimitScoutHourlyIp = createBoundedRateLimiter({
    maxHits: 60 * rlScale,
    windowMs: 3_600_000,
    errorMsg: "AI Scout hourly rate limit exceeded (max 60 requests/hour).",
  });
  const scoutGlobalHits: number[] = [];
  const scoutGlobalHourlyCap = Math.max(
    1,
    (Number(process.env.SCOUT_GLOBAL_HOURLY_CAP || 300) || 300) * rlScale,
  );
  const rateLimitScoutGlobal: express.RequestHandler = (_req, res, next) => {
    const now = Date.now();
    while (scoutGlobalHits.length > 0 && now - scoutGlobalHits[0] >= 3_600_000) {
      scoutGlobalHits.shift();
    }
    if (scoutGlobalHits.length >= scoutGlobalHourlyCap) {
      res.status(429).json({ ok: false, error: "AI Scout global hourly capacity reached. Please retry later." });
      return;
    }
    scoutGlobalHits.push(now);
    next();
  };
  const rateLimitDailyClaim = createBoundedRateLimiter({
    maxHits: 10 * rlScale,
    windowMs: 60_000,
    errorMsg: "Too many Daily Capsule claim attempts, please wait a moment.",
  });
  const rateLimitRead = createBoundedRateLimiter({
    maxHits: 90 * rlScale,
    windowMs: 60_000,
    errorMsg: "Rate limit exceeded (max 90 read requests/min).",
  });
  const rateLimitDuelPlay = createBoundedRateLimiter({
    maxHits: 15 * rlScale,
    windowMs: 60_000,
    errorMsg: "Too many deck duel attempts. Please slow down.",
  });

  const resolveOptionalViewerWallet = async (
    req: express.Request,
    ctx: NetworkRuntimeContext,
    walletModeOnly = false,
  ): Promise<string | null> => {
    const authHeader = req.header("authorization");
    if (!authHeader) return null;
    await ctx.store.ensureInitialized();
    const session = await ctx.walletAuth.verifyBearerSession(authHeader).catch(() => null);
    if (!session?.wallet) return null;
    if (walletModeOnly && session.authMode !== "wallet") return null;
    return session.wallet;
  };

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

  type NetRequest = express.Request & { netCtx?: NetworkRuntimeContext };
  type AuthedRequest = NetRequest & {
    authWallet?: string;
    authMode?: "wallet" | "promo";
    promoCodeHash?: string | null;
    isAdminAuth?: boolean;
  };
  const ctxOf = (req: express.Request): NetworkRuntimeContext =>
    (req as NetRequest).netCtx || defaultCtx;

  app.use("/api", (req, res, next) => {
    const rawHeader = req.header("x-sealpack-network");
    const rawQuery = typeof req.query.network === "string" ? req.query.network : undefined;
    const raw = rawHeader !== undefined && rawHeader.trim() !== "" ? rawHeader : rawQuery;
    let selectedCtx: NetworkRuntimeContext = defaultCtx;
    if (raw !== undefined && String(raw).trim() !== "") {
      const parsed = tryParseNetworkId(raw);
      if (!parsed) {
        res.status(400).json({
          ok: false,
          code: "INVALID_NETWORK",
          error: `Unsupported network "${String(raw)}". Expected "testnet" or "mainnet".`,
        });
        return;
      }
      selectedCtx = contexts[parsed];
    }
    if (selectedCtx.config.isMainnet && !selectedCtx.config.enabled) {
      res.status(503).json({
        ok: false,
        code: "MAINNET_COMING_SOON",
        error: "Arc + Walrus Mainnet is temporarily disabled pending SealPackSlab smart contract security audit.",
      });
      return;
    }
    (req as NetRequest).netCtx = selectedCtx;
    next();
  });

  const isAuthEnforcedFor = (ctx: NetworkRuntimeContext): boolean =>
    enforceAuth || (ctx.config.isMainnet && customDeps?.requireWalletAuth !== false);

  const requireWalletAuth = (
    getTargetWallet?: (req: express.Request) => string | undefined,
    options?: { allowAdminKey?: boolean; allowPromoSession?: boolean },
  ): express.RequestHandler => {
    return async (req: express.Request, res, next) => {
      const nReq = req as AuthedRequest;
      const ctx = ctxOf(req);
      const adminHeader = String(req.header("x-admin-key") || "").trim();
      if (options?.allowAdminKey && safeSecretEquals(adminHeader, CONFIG.adminApiKey)) {
        nReq.isAdminAuth = true;
        next();
        return;
      }
      const effectiveEnforceAuth = isAuthEnforcedFor(ctx);
      if (!effectiveEnforceAuth) {
        next();
        return;
      }
      try {
        await ctx.store.ensureInitialized();
        const session = await ctx.walletAuth.verifyBearerSession(req.header("authorization"));
        if (!session) {
          res.status(401).json({
            ok: false,
            code: "WALLET_AUTH_REQUIRED",
            error: "Wallet signature session required. Sign in with your wallet to continue.",
          });
          return;
        }
        if (session.authMode === "promo" && !options?.allowPromoSession) {
          res.status(403).json({
            ok: false,
            code: "PROMO_SESSION_RESTRICTED",
            error:
              "Promo Pass only supports sponsored Testnet demo actions. Connect a real wallet for USDC buybacks, trades, or on-chain withdrawals.",
          });
          return;
        }
        const targetRaw = getTargetWallet?.(req);
        if (targetRaw) {
          const cleanTarget = targetRaw.trim().toLowerCase();
          if (cleanTarget && cleanTarget !== session.wallet) {
            res.status(403).json({
              ok: false,
              code: "WALLET_MISMATCH",
              error: `Authenticated wallet (${session.wallet}) does not match target wallet (${cleanTarget}).`,
            });
            return;
          }
        }
        nReq.authWallet = session.wallet;
        nReq.authMode = session.authMode;
        nReq.promoCodeHash = session.promoCodeHash;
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
    getQuotaUnits?: (req: express.Request) => number | Promise<number>,
  ): express.RequestHandler => {
    const authGuard = requireWalletAuth(getTargetWallet, { allowAdminKey: true, allowPromoSession: true });
    const paidGuard = requireWalletAuth(getTargetWallet, { allowAdminKey: true, allowPromoSession: false });
    return async (req, res, next) => {
      const ctx = ctxOf(req);
      if (req.body?.demoSponsored && ctx.config.isMainnet) {
        res.status(403).json({
          ok: false,
          code: "MAINNET_SPONSORED_DISABLED",
          error: "Sponsored demo execution is strictly disabled on Arc + Walrus Mainnet.",
        });
        return;
      }
      if (!req.body?.demoSponsored) {
        if (isAuthEnforcedFor(ctx)) {
          // Preserve explicit PROMO_SPONSORED_ONLY error when a Promo Pass attempts a paid USDC route
          if (req.header("authorization")) {
            try {
              await ctx.store.ensureInitialized();
              const session = await ctx.walletAuth.verifyBearerSession(req.header("authorization"));
              if (session?.authMode === "promo") {
                res.status(403).json({
                  ok: false,
                  code: "PROMO_SPONSORED_ONLY",
                  error:
                    "Promo Pass only supports sponsored Testnet demo actions. Connect a real wallet to pay with USDC.",
                });
                return;
              }
            } catch {
              // Fall through to paidGuard which returns 401
            }
          }
          // Paid write routes MUST require an authenticated wallet session matching the payer (#2)
          await paidGuard(req, res, next);
          return;
        }
        next();
        return;
      }
      if (ctx.config.arc.allowPublicSponsoredDemo && !req.header("authorization") && !req.header("x-admin-key")) {
        next();
        return;
      }
      await authGuard(req, res, async () => {
        const nReq = req as AuthedRequest;
        if (nReq.authMode === "promo") {
          let unitsConsumed = 0;
          try {
            const units = getQuotaUnits ? await getQuotaUnits(req) : 1;
            unitsConsumed = Math.max(1, Math.floor(units));
            await ctx.walletAuth.consumePromoQuota(nReq.promoCodeHash, unitsConsumed);
          } catch (err) {
            res.status(429).json({
              ok: false,
              code: err instanceof PromoQuotaError ? err.code : "PROMO_QUOTA_EXHAUSTED",
              error: err instanceof Error ? err.message : "Promo Pass quota exhausted.",
            });
            return;
          }
          const promoCodeHash = nReq.promoCodeHash;
          res.once("finish", () => {
            if (res.statusCode >= 400 && unitsConsumed > 0) {
              void ctx.walletAuth.refundPromoQuota(promoCodeHash, unitsConsumed).catch(() => {});
            }
          });
        }
        next();
      });
    };
  };

  app.post("/api/auth/nonce", rateLimitAuth, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      await ctx.store.ensureInitialized();
      const { wallet } = req.body || {};
      const issued = await ctx.walletAuth.issueNonce(String(wallet || ""), resolveAuthDomain(req));
      res.json({ ok: true, ...issued });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/auth/verify", rateLimitAuth, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      await ctx.store.ensureInitialized();
      const { wallet, nonce, signature } = req.body || {};
      const session = await ctx.walletAuth.verifySignature({
        wallet: String(wallet || ""),
        nonce: String(nonce || ""),
        signature: String(signature || ""),
      });
      res.json({ ok: true, ...session });
    } catch (err) {
      res.status(401).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/auth/promo", rateLimitAuth, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      if (ctx.config.isMainnet) {
        res.status(403).json({
          ok: false,
          code: "MAINNET_PROMO_DISABLED",
          error: "Promo Pass is strictly disabled on Arc + Walrus Mainnet.",
        });
        return;
      }
      await ctx.store.ensureInitialized();
      const session = await ctx.walletAuth.issuePromoSession(String(req.body?.code || ""));
      res.json({ ok: true, ...session });
    } catch (err) {
      if (err instanceof PromoQuotaError) {
        res.status(429).json({ ok: false, code: err.code, error: err.message });
        return;
      }
      res.status(401).json({
        ok: false,
        code: "PROMO_AUTH_FAILED",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post("/api/auth/logout", async (req, res) => {
    try {
      const ctx = ctxOf(req);
      await ctx.store.ensureInitialized();
      await ctx.walletAuth.revokeToken(req.header("authorization"));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/auth/me", async (req, res) => {
    try {
      const ctx = ctxOf(req);
      await ctx.store.ensureInitialized();
      const session = await ctx.walletAuth.verifyBearerSession(req.header("authorization"));
      if (!session) {
        res.json({
          ok: true,
          authenticated: false,
          wallet: null,
          authMode: null,
          isAdminWallet: false,
          promoLabel: null,
          promoRemaining: null,
          promoMaxUses: null,
          expiresAt: null,
        });
        return;
      }
      res.json({
        ok: true,
        authenticated: true,
        wallet: session.wallet,
        authMode: session.authMode,
        isAdminWallet: session.authMode === "wallet" && ctx.walletAuth.isAdminWallet(session.wallet),
        promoLabel: session.promoLabel,
        promoRemaining: session.promoRemaining,
        promoMaxUses: session.promoMaxUses,
        expiresAt: session.expiresAt,
      });
    } catch {
      res.json({
        ok: true,
        authenticated: false,
        wallet: null,
        authMode: null,
        isAdminWallet: false,
        promoLabel: null,
        promoRemaining: null,
        promoMaxUses: null,
        expiresAt: null,
      });
    }
  });

  app.get("/api/admin/promo-codes/eligibility", (req, res) => {
    const ctx = ctxOf(req);
    if (ctx.config.isMainnet) {
      res.json({ ok: true, isAdminWallet: false });
      return;
    }
    const wallet = typeof req.query.wallet === "string" ? req.query.wallet : "";
    res.json({
      ok: true,
      isAdminWallet: ctx.walletAuth.isAdminWallet(wallet),
    });
  });

  app.post("/api/admin/promo-codes/challenge", rateLimitAuth, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      if (ctx.config.isMainnet) {
        res.status(403).json({
          ok: false,
          code: "MAINNET_PROMO_DISABLED",
          error: "Promo Pass administration is disabled on Arc + Walrus Mainnet.",
        });
        return;
      }
      await ctx.store.ensureInitialized();
      const actionRaw = String(req.body?.action || "").trim().toUpperCase();
      if (
        actionRaw !== "CREATE_PROMO_CODE" &&
        actionRaw !== "CREATE_PROMO_CODES_BATCH" &&
        actionRaw !== "REVOKE_PROMO_CODE"
      ) {
        res.status(400).json({ ok: false, error: "Invalid admin action." });
        return;
      }
      const action = actionRaw as AdminPromoAction;
      const summary = ctx.walletAuth.buildAdminActionSummary({
        action,
        code: req.body?.code !== undefined ? String(req.body.code) : undefined,
        quantity: req.body?.quantity !== undefined ? Number(req.body.quantity) : undefined,
        prefix: req.body?.prefix !== undefined ? String(req.body.prefix) : undefined,
        maxUses: req.body?.maxUses !== undefined ? Number(req.body.maxUses) : undefined,
        expiresInHours:
          req.body?.expiresInHours !== undefined && req.body?.expiresInHours !== null
            ? Number(req.body.expiresInHours)
            : null,
        targetCodeHash: req.body?.targetCodeHash !== undefined ? String(req.body.targetCodeHash) : undefined,
      });
      const issued = await ctx.walletAuth.issueAdminActionChallenge({
        wallet: String(req.body?.wallet || ""),
        action,
        summary,
      });
      res.json({ ok: true, action, summary, ...issued });
    } catch (err) {
      if (err instanceof AdminAuthError) {
        res.status(403).json({ ok: false, code: err.code, error: err.message });
        return;
      }
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get(
    "/api/admin/promo-codes",
    rateLimitWrite,
    requireWalletAuth(undefined, { allowAdminKey: true }),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        if (ctx.config.isMainnet) {
          res.status(403).json({
            ok: false,
            code: "MAINNET_PROMO_DISABLED",
            error: "Promo Pass administration is disabled on Arc + Walrus Mainnet.",
          });
          return;
        }
        const aReq = req as AuthedRequest;
        if (!aReq.isAdminAuth && !ctx.walletAuth.isAdminWallet(aReq.authWallet)) {
          res.status(403).json({
            ok: false,
            code: "ADMIN_WALLET_REQUIRED",
            error: "Connected wallet is not authorized as a SealPack Admin.",
          });
          return;
        }
        await ctx.store.ensureInitialized();
        const codes = await ctx.walletAuth.listPromoCodes();
        res.json({ ok: true, codes });
      } catch (err) {
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post("/api/admin/promo-codes", rateLimitWrite, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      if (ctx.config.isMainnet) {
        res.status(403).json({
          ok: false,
          code: "MAINNET_PROMO_DISABLED",
          error: "Promo Pass administration is disabled on Arc + Walrus Mainnet.",
        });
        return;
      }
      await ctx.store.ensureInitialized();
      const maxUses = req.body?.maxUses !== undefined ? Number(req.body.maxUses) : 15;
      const expiresInHours =
        req.body?.expiresInHours !== undefined && req.body?.expiresInHours !== null
          ? Number(req.body.expiresInHours)
          : null;
      const note = req.body?.note !== undefined ? String(req.body.note) : null;
      const actionHint = String(req.body?.action || "").trim().toUpperCase();
      const rawQty =
        req.body?.quantity !== undefined && req.body?.quantity !== null ? Number(req.body.quantity) : undefined;
      const isBatch = actionHint === "CREATE_PROMO_CODES_BATCH" || (rawQty !== undefined && rawQty > 1);

      const adminHeader = String(req.header("x-admin-key") || "").trim();
      const hasAdminKey = safeSecretEquals(adminHeader, CONFIG.adminApiKey);

      if (isBatch) {
        const quantity = rawQty ?? 1;
        const prefix = req.body?.prefix !== undefined ? String(req.body.prefix) : undefined;
        const summary = ctx.walletAuth.buildAdminActionSummary({
          action: "CREATE_PROMO_CODES_BATCH",
          quantity,
          prefix,
          maxUses,
          expiresInHours,
        });
        const adminWallet = hasAdminKey
          ? String(req.body?.wallet || ctx.arc.getTreasuryAddress?.() || "0x0000000000000000000000000000000000000000")
              .trim()
              .toLowerCase()
          : await ctx.walletAuth.verifyAdminActionSignature({
              wallet: String(req.body?.wallet || ""),
              nonce: String(req.body?.nonce || ""),
              signature: String(req.body?.signature || ""),
              expectedAction: "CREATE_PROMO_CODES_BATCH",
              expectedSummary: summary,
            });

        const created = await ctx.walletAuth.createDynamicPromoCodesBatch({
          quantity,
          prefix,
          maxUses,
          expiresInHours,
          note,
          adminWallet,
        });
        res.status(201).json({
          ok: true,
          count: created.length,
          promoCode: created[0].promoCode,
          promoCodes: created.map((c) => c.promoCode),
          plainCodes: created.map((c) => c.plainCode),
        });
        return;
      }

      const rawCode = String(req.body?.code || "");
      const summary = ctx.walletAuth.buildAdminActionSummary({
        action: "CREATE_PROMO_CODE",
        code: rawCode,
        maxUses,
        expiresInHours,
      });

      const adminWallet = hasAdminKey
        ? String(req.body?.wallet || ctx.arc.getTreasuryAddress?.() || "0x0000000000000000000000000000000000000000").trim().toLowerCase()
        : await ctx.walletAuth.verifyAdminActionSignature({
            wallet: String(req.body?.wallet || ""),
            nonce: String(req.body?.nonce || ""),
            signature: String(req.body?.signature || ""),
            expectedAction: "CREATE_PROMO_CODE",
            expectedSummary: summary,
          });

      const promoCode = await ctx.walletAuth.createDynamicPromoCode({
        rawCode,
        maxUses,
        expiresInHours,
        note,
        adminWallet,
      });
      res.status(201).json({ ok: true, promoCode });
    } catch (err) {
      if (err instanceof AdminAuthError) {
        res.status(403).json({ ok: false, code: err.code, error: err.message });
        return;
      }
      if (err instanceof PromoConflictError) {
        res.status(409).json({ ok: false, code: err.code, error: err.message });
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const isAuthErr = /signature|nonce|does not match/i.test(msg);
      res.status(isAuthErr ? 401 : 400).json({ ok: false, error: msg });
    }
  });

  app.post("/api/admin/promo-codes/:codeHash/revoke", rateLimitWrite, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      if (ctx.config.isMainnet) {
        res.status(403).json({
          ok: false,
          code: "MAINNET_PROMO_DISABLED",
          error: "Promo Pass administration is disabled on Arc + Walrus Mainnet.",
        });
        return;
      }
      await ctx.store.ensureInitialized();
      const targetCodeHash = String(req.params.codeHash || "").trim().toLowerCase();
      const summary = ctx.walletAuth.buildAdminActionSummary({
        action: "REVOKE_PROMO_CODE",
        targetCodeHash,
      });

      const adminHeader = String(req.header("x-admin-key") || "").trim();
      const hasAdminKey = safeSecretEquals(adminHeader, CONFIG.adminApiKey);
      const adminWallet = hasAdminKey
        ? String(req.body?.wallet || ctx.arc.getTreasuryAddress?.() || "0x0000000000000000000000000000000000000000").trim().toLowerCase()
        : await ctx.walletAuth.verifyAdminActionSignature({
            wallet: String(req.body?.wallet || ""),
            nonce: String(req.body?.nonce || ""),
            signature: String(req.body?.signature || ""),
            expectedAction: "REVOKE_PROMO_CODE",
            expectedSummary: summary,
          });

      const result = await ctx.walletAuth.revokeDynamicPromoCode({
        codeHash: targetCodeHash,
        adminWallet,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof AdminAuthError) {
        res.status(403).json({ ok: false, code: err.code, error: err.message });
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const status = /not found/i.test(msg) ? 404 : /signature|nonce|does not match/i.test(msg) ? 401 : 400;
      res.status(status).json({ ok: false, error: msg });
    }
  });

  app.get(
    "/api/admin/outbox/status",
    rateLimitWrite,
    requireWalletAuth(undefined, { allowAdminKey: true }),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const aReq = req as AuthedRequest;
        if (!aReq.isAdminAuth && !ctx.walletAuth.isAdminWallet(aReq.authWallet)) {
          res.status(403).json({
            ok: false,
            code: "ADMIN_WALLET_REQUIRED",
            error: "Connected wallet is not authorized as a SealPack Admin.",
          });
          return;
        }
        const status = await ctx.store.getOutboxStatus();
        res.json({ ok: true, network: ctx.networkId, ...status });
      } catch (err) {
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post(
    "/api/admin/backfill/run",
    rateLimitWrite,
    requireWalletAuth(undefined, { allowAdminKey: true }),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const aReq = req as AuthedRequest;
        if (!aReq.isAdminAuth && !ctx.walletAuth.isAdminWallet(aReq.authWallet)) {
          res.status(403).json({
            ok: false,
            code: "ADMIN_WALLET_REQUIRED",
            error: "Connected wallet is not authorized as a SealPack Admin.",
          });
          return;
        }
        const body = req.body || {};
        const scopes = Array.isArray(body.scopes)
          ? (body.scopes.map((s: unknown) => String(s).trim().toLowerCase()) as BackfillScope[])
          : undefined;
        const report = await ctx.store.runBackfill({
          dryRun: Boolean(body.dryRun),
          scopes,
          limit: body.limit !== undefined ? Number(body.limit) : undefined,
          staleNonceSeconds:
            body.staleNonceSeconds !== undefined ? Number(body.staleNonceSeconds) : undefined,
          staleMintSeconds:
            body.staleMintSeconds !== undefined ? Number(body.staleMintSeconds) : undefined,
          stalePayoutSeconds:
            body.stalePayoutSeconds !== undefined ? Number(body.stalePayoutSeconds) : undefined,
          resetWalrusCircuit: Boolean(body.resetWalrusCircuit),
        });
        res.json({ ok: true, network: ctx.networkId, report });
      } catch (err) {
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post(
    "/api/admin/outbox/requeue-dead-letter",
    rateLimitWrite,
    requireWalletAuth(undefined, { allowAdminKey: true }),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const aReq = req as AuthedRequest;
        if (!aReq.isAdminAuth && !ctx.walletAuth.isAdminWallet(aReq.authWallet)) {
          res.status(403).json({
            ok: false,
            code: "ADMIN_WALLET_REQUIRED",
            error: "Connected wallet is not authorized as a SealPack Admin.",
          });
          return;
        }
        const body = req.body || {};
        const laneRaw = typeof body.lane === "string" ? body.lane.trim().toLowerCase() : undefined;
        const lane: OutboxLane | undefined =
          laneRaw === "arc" || laneRaw === "walrus" ? laneRaw : undefined;
        const jobTypes = Array.isArray(body.jobTypes)
          ? (body.jobTypes.map((t: unknown) => String(t).trim().toUpperCase()) as OutboxJobType[])
          : undefined;
        const result = await ctx.store.requeueDeadLetterJobs({
          lane,
          jobTypes,
          limit: body.limit !== undefined ? Number(body.limit) : undefined,
          includeFailClosed: Boolean(body.includeFailClosed),
          resetWalrusCircuit:
            body.resetWalrusCircuit !== undefined ? Boolean(body.resetWalrusCircuit) : true,
        });
        res.json({ ok: true, network: ctx.networkId, ...result });
      } catch (err) {
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get("/api/health", async (req, res) => {
    try {
      const ctx = ctxOf(req);
      await ctx.store.ensureInitialized();
      const [treasury, morseStatus, storage, hasActivePromo] = await Promise.all([
        ctx.arc.getTreasuryInfo(),
        ctx.morse.getStatus(),
        ctx.store.getStorageHealth(),
        ctx.walletAuth?.hasActivePromoCodes?.().catch(() => false) ?? Promise.resolve(false),
      ]);
      const slabInfo = ctx.slabNft.getContractInfo();
      const rawTreasury = treasury.treasuryAddress || "";
      const cleanTreasury =
        rawTreasury && rawTreasury !== "0x0000000000000000000000000000000000000000" ? rawTreasury : "";
      res.json({
        ok: true,
        service: "sealpack",
        network: ctx.networkId,
        networkConfig: toPublicNetworkConfig(ctx.config, {
          treasuryAddress: cleanTreasury,
          morseConfigured: Boolean(ctx.config.morse.privateKey),
          publicationId: morseStatus.publicationId || ctx.config.morse.publicationId || null,
          sponsoredDemoAvailable: treasury.sponsoredDemoAvailable,
          promoPassEnabled: !ctx.config.isMainnet && Boolean(cleanTreasury) && hasActivePromo,
          slabContractAddress: slabInfo.contractAddress,
        }),
        storage,
        treasury,
        morse: morseStatus,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/machines", async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const rawCategory =
        typeof req.query.category === "string" && req.query.category.trim()
          ? req.query.category.trim().toLowerCase()
          : undefined;
      const machines = await ctx.store.getMachinesSummary(
        rawCategory && rawCategory !== "all" ? { category: rawCategory } : undefined,
      );
      const categories = ctx.store.getCategoriesSummary();
      res.json({ ok: true, machines, categories });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/collections", async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const rawCategory =
        typeof req.query.category === "string" && req.query.category.trim()
          ? req.query.category.trim().toLowerCase()
          : undefined;
      const collections = await ctx.store.getCollectionsSummary(
        rawCategory && rawCategory !== "all" ? { category: rawCategory } : undefined,
      );
      const categories = ctx.store.getCategoriesSummary();
      res.json({ ok: true, collections, categories });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  const requireCatalogAdminAuth: express.RequestHandler = (req, res, next) => {
    const ctx = ctxOf(req);
    const aReq = req as AuthedRequest;
    if (!aReq.isAdminAuth && !ctx.walletAuth.isAdminWallet(aReq.authWallet)) {
      res.status(403).json({
        ok: false,
        code: "ADMIN_WALLET_REQUIRED",
        error: "Connected wallet is not authorized as a SealPack Admin.",
      });
      return;
    }
    next();
  };

  app.get(
    "/api/admin/catalog",
    rateLimitRead,
    requireWalletAuth(undefined, { allowAdminKey: true }),
    requireCatalogAdminAuth,
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const snapshot = await ctx.store.getCatalogAdminSnapshot();
        res.json({
          ok: true,
          ...snapshot,
          assetStorageConfigured: isAssetStorageConfigured(),
        });
      } catch (err) {
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post(
    "/api/admin/catalog/collections",
    rateLimitWrite,
    requireWalletAuth(undefined, { allowAdminKey: true }),
    requireCatalogAdminAuth,
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const body = req.body || {};
        const result = await ctx.store.upsertCollectionCatalog({
          collectionId: body.collectionId,
          name: body.name,
          subtitle: body.subtitle,
          category: body.category || "core",
          categoryLabel: body.categoryLabel,
          description: body.description,
          bannerUrl: body.bannerUrl ?? null,
          status: body.status,
          combatFaction: body.combatFaction,
          countsTowardSetMilestones: body.countsTowardSetMilestones,
          countsTowardCollectionScore: body.countsTowardCollectionScore,
          sortOrder: body.sortOrder,
          machine: body.machine ?? null,
          cards: Array.isArray(body.cards) ? body.cards : [],
        });
        res.json({ ok: true, ...result });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.patch(
    "/api/admin/catalog/machines/:machineId/status",
    rateLimitWrite,
    requireWalletAuth(undefined, { allowAdminKey: true }),
    requireCatalogAdminAuth,
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const rawStatus = String(req.body?.status || "").trim().toUpperCase();
        if (
          rawStatus !== "DRAFT" &&
          rawStatus !== "ACTIVE" &&
          rawStatus !== "SOLD_OUT" &&
          rawStatus !== "ARCHIVED"
        ) {
          res.status(400).json({ ok: false, error: "status must be DRAFT, ACTIVE, SOLD_OUT, or ARCHIVED." });
          return;
        }
        const result = await ctx.store.setMachineStatus(String(req.params.machineId || ""), rawStatus as CatalogStatus);
        res.json({ ok: true, ...result });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.status(msg.includes("Unknown") ? 404 : 400).json({ ok: false, error: msg });
      }
    },
  );

  app.post(
    "/api/admin/catalog/assets/upload",
    express.json({ limit: "8mb" }),
    rateLimitWrite,
    requireWalletAuth(undefined, { allowAdminKey: true }),
    requireCatalogAdminAuth,
    async (req, res) => {
      try {
        if (!isAssetStorageConfigured()) {
          res.status(503).json({
            ok: false,
            code: "BLOB_STORAGE_NOT_CONFIGURED",
            error:
              "BLOB_READ_WRITE_TOKEN is not configured. Connect Vercel Blob (vercel blob create-store) or run uploadCardAssets CLI.",
          });
          return;
        }
        const body = req.body || {};
        const collectionId = String(body.collectionId || "").trim();
        const filename = String(body.filename || "card.webp").trim();
        const contentType = String(body.contentType || "image/webp").trim();
        const base64Raw = String(body.base64Data || "").trim();
        const folder =
          body.folder === "packs" || body.folder === "banners" ? body.folder : "cards";
        if (!collectionId || !base64Raw) {
          res.status(400).json({ ok: false, error: "collectionId and base64Data are required." });
          return;
        }
        const cleanB64 = base64Raw.replace(/^data:[^;]+;base64,/i, "");
        const data = Buffer.from(cleanB64, "base64");
        const uploaded = await uploadCardAssetBlob({
          collectionId,
          filename,
          contentType,
          data,
          folder,
        });
        res.json({ ok: true, ...uploaded });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get("/api/machines/:id/manifest", async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const manifest = await ctx.store.getMachineManifest(req.params.id as MachineId);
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
    requireSponsoredAuth(
      (req) => req.body?.playerWallet,
      (req) => Math.max(1, Math.min(5, Number(req.body?.quantity) || 1)),
    ),
    async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const { machineId, txHash, playerWallet, quantity, turboAutoBuyback, demoSponsored, allowIdempotentRecovery } =
        req.body || {};
      const result = await ctx.store.ripPack({
        machineId,
        txHash,
        playerWallet,
        quantity: quantity !== undefined ? Number(quantity) : 1,
        turboAutoBuyback: Boolean(turboAutoBuyback),
        demoSponsored: Boolean(demoSponsored),
        allowIdempotentRecovery: Boolean(allowIdempotentRecovery),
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
        const ctx = ctxOf(req);
        const { pullIds, playerWallet } = req.body || {};
        const result = await ctx.store.buybackBatch({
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
        const ctx = ctxOf(req);
        const { playerWallet } = req.body || {};
        const pull = await ctx.store.buybackPull({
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

  app.get("/api/collection/:wallet", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const targetWallet = String(req.params.wallet || "").trim().toLowerCase();
      const viewerWallet = await resolveOptionalViewerWallet(req, ctx);
      const col = await ctx.store.getCollection(String(req.params.wallet || ""), {
        includeHistorical: !isAuthEnforcedFor(ctx) || viewerWallet === targetWallet,
        page: req.query.page,
        pageSize: req.query.pageSize,
        limit: req.query.limit,
        offset: req.query.offset,
        status: req.query.status,
        set: req.query.set,
        rarity: req.query.rarity,
        sortBy: req.query.sortBy,
      });
      res.json({ ok: true, ...col });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/feed", async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const { items, pagination } = await ctx.store.getFeedPage({
        page: req.query.page,
        pageSize: req.query.pageSize,
        limit: req.query.limit,
        offset: req.query.offset,
        machineId: req.query.machineId,
        walrusNetwork: req.query.walrusNetwork,
      });
      res.json({ ok: true, items, pagination });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/verify/:pullId", async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const viewerWallet = typeof req.query.wallet === "string" ? req.query.wallet : undefined;
      const result = await ctx.store.verifyPull(req.params.pullId, viewerWallet);
      res.json({ ok: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes("not found") ? 404 : 500).json({ ok: false, error: msg });
    }
  });

  const redactCardDetailForNonOwner = (card: CardInstanceDetailDTO): CardInstanceDetailDTO => ({
    ...card,
    initialOwnerWallet:
      card.ownershipState === "BOUGHT_BACK" ? "" : card.initialOwnerWallet,
    salt: "",
    buybackValueUsdc: 0,
    buybackExpiresAt: "",
    ownershipTimeline: card.ownershipTimeline.map((evt) => ({
      ...evt,
      payoutId: null,
      arcTxHash: evt.eventType === "BOUGHT_BACK" ? null : evt.arcTxHash,
      metadata: {},
    })),
    legacyPull: card.legacyPull
      ? {
          ...card.legacyPull,
          salt: "",
          payerWallet: card.legacyPull.ownerWallet,
          buybackValueUsdc: 0,
          boughtBackAt: undefined,
          arcBuyback: undefined,
          walrusBuybackProof: undefined,
          arcPayment: {
            payer: "",
            recipient: "",
            amountUsdc: 0,
            txHash: "",
            blockNumber: 0,
            blockHash: "",
            explorerUrl: "",
            sponsored: card.legacyPull.arcPayment.sponsored,
          },
        }
      : null,
  });

  app.get("/api/collection/:wallet/binder", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const targetWallet = String(req.params.wallet || "").trim().toLowerCase();
      const viewerWallet = await resolveOptionalViewerWallet(req, ctx, true);
      const binder = await ctx.store.getBinder(String(req.params.wallet || ""), {
        includeHistorical: !isAuthEnforcedFor(ctx) || viewerWallet === targetWallet,
      });
      res.json({ ok: true, ...binder });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/cards/:cardInstanceId", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const rawCard = await ctx.store.getCardDetail(String(req.params.cardInstanceId || ""));
      const viewerWallet = await resolveOptionalViewerWallet(req, ctx, true);
      const ownerLower = rawCard.currentOwnerWallet?.toLowerCase() ?? null;
      const isOwner =
        !isAuthEnforcedFor(ctx) ||
        Boolean(
          viewerWallet &&
            (viewerWallet === ownerLower ||
              (rawCard.ownershipState === "BOUGHT_BACK" &&
                viewerWallet === rawCard.initialOwnerWallet?.toLowerCase())),
        );
      const card = isOwner ? rawCard : redactCardDetailForNonOwner(rawCard);
      const wallet = typeof req.query.wallet === "string" ? req.query.wallet : "";
      const viewerVerifyXpClaimed = wallet
        ? await ctx.store.hasViewerClaimedVerifyXp(card.cardInstanceId, wallet)
        : false;
      res.json({ ok: true, card, viewerVerifyXpClaimed });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes("not found") ? 404 : 400).json({ ok: false, error: msg });
    }
  });

  app.get("/api/progression/:wallet", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const progression = await ctx.store.getProgression(String(req.params.wallet || ""));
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
        const ctx = ctxOf(req);
        const { playerWallet } = req.body || {};
        const result = await ctx.store.claimMission(String(playerWallet || ""), String(req.params.missionId || ""));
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
        const ctx = ctxOf(req);
        const { playerWallet, cosmeticId } = req.body || {};
        const progression = await ctx.store.equipCosmetic(String(playerWallet || ""), String(cosmeticId || ""));
        res.json({ ok: true, ...progression });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get("/api/vaults", async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const data = await ctx.store.getVaultsPage({
        archivedPage: req.query.archivedPage,
        archivedPageSize: req.query.archivedPageSize,
      });
      res.json({ ok: true, ...data });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post(
    "/api/vaults/:vaultId/contribute",
    rateLimitWrite,
    rateLimitSponsored,
    requireSponsoredAuth(
      (req) => req.body?.contributorWallet,
      (req) => Math.max(1, Math.min(2, Math.ceil(Math.max(0.05, Number(req.body?.amountUsdc) || 0.25) / 0.25))),
    ),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const { contributorWallet, txHash, amountUsdc, demoSponsored } = req.body || {};
        const vault = await ctx.store.contributeVault({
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
    async (req, res) => {
      try {
        const aReq = req as AuthedRequest;
        const vault = await ctxOf(req).store.resetVault({
          wallet: aReq.authWallet,
          isAdmin: Boolean(aReq.isAdminAuth),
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
      const ctx = ctxOf(req);
      const { battles, counts, pagination } = await ctx.store.listBattlesPage({
        status: req.query.status,
        page: req.query.page,
        pageSize: req.query.pageSize,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      res.json({ ok: true, battles, counts, pagination });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/battles/:battleId", async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const battle = await ctx.store.getBattleDetail(String(req.params.battleId || ""));
      res.json({ ok: true, battle });
    } catch (err) {
      res.status(404).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post(
    "/api/battles",
    rateLimitWrite,
    rateLimitSponsored,
    requireSponsoredAuth(
      (req) => req.body?.playerWallet,
      (req) => Math.max(1, Math.min(3, Number(req.body?.packsPerPlayer) || 1)),
    ),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const { machineId, mode, winRule, packsPerPlayer, playerWallet, txHash, demoSponsored, fillWithBot } =
          req.body || {};
        const battle = await ctx.store.createBattle({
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
    requireSponsoredAuth(
      (req) => req.body?.playerWallet,
      async (req) => {
        try {
          const detail = await ctxOf(req).store.getBattleDetail(String(req.params.battleId || ""));
          return Math.max(1, Math.min(3, detail.packsPerPlayer || 1));
        } catch {
          return 1;
        }
      },
    ),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const { playerWallet, txHash, demoSponsored } = req.body || {};
        const battle = await ctx.store.joinBattle({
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
    requireWalletAuth(undefined, { allowAdminKey: true, allowPromoSession: true }),
    async (req, res) => {
      try {
        const aReq = req as AuthedRequest;
        const battle = await ctxOf(req).store.fillBattleBots(
          String(req.params.battleId || ""),
          aReq.isAdminAuth ? undefined : aReq.authWallet,
        );
        res.json({ ok: true, battle });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  // Security Audit M3: Allow creator/admin (or participant on stale OPEN battle) to cancel and refund seats
  app.post(
    "/api/battles/:battleId/cancel",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.actorWallet || req.body?.playerWallet, {
      allowAdminKey: true,
      allowPromoSession: true,
    }),
    async (req, res) => {
      try {
        const aReq = req as AuthedRequest;
        const bodyActor = String(req.body?.actorWallet || req.body?.playerWallet || "").trim() || undefined;
        const battle = await ctxOf(req).store.cancelBattle({
          battleId: String(req.params.battleId || ""),
          actorWallet: aReq.isAdminAuth ? bodyActor : aReq.authWallet || bodyActor,
          isAdmin: Boolean(aReq.isAdminAuth),
        });
        res.json({ ok: true, battle });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get("/api/leaderboard", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const sortBy = req.query.sortBy ? (String(req.query.sortBy) as LeaderboardSortBy) : "score";
      const page = req.query.page !== undefined ? Number(req.query.page) : undefined;
      const pageSize = req.query.pageSize !== undefined ? Number(req.query.pageSize) : undefined;
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
      const offset = req.query.offset !== undefined ? Number(req.query.offset) : undefined;
      const viewerWallet = req.query.wallet ? String(req.query.wallet) : undefined;
      const leaderboard = await ctx.store.getLeaderboard({
        sortBy,
        page,
        pageSize,
        limit,
        offset,
        viewerWallet,
      });
      res.json({ ok: true, ...leaderboard });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ===== P2: Gift Packs, P2P Trading & Unified Activity Feed =====

  app.get("/api/gifts", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const wallet = req.query.wallet ? String(req.query.wallet) : undefined;
      const { gifts: rawGifts, pagination } = await ctx.store.listGiftsPage({
        wallet,
        status: req.query.status,
        page: req.query.page,
        pageSize: req.query.pageSize,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      const viewerWallet = await resolveOptionalViewerWallet(req, ctx, true);
      const gifts: GiftPackDTO[] = isAuthEnforcedFor(ctx)
        ? rawGifts.map((g) => {
            const isParticipant =
              viewerWallet &&
              (viewerWallet === g.senderWallet.toLowerCase() ||
                viewerWallet === g.recipientWallet.toLowerCase() ||
                viewerWallet === g.claimedByWallet?.toLowerCase());
            return isParticipant
              ? g
              : {
                  ...g,
                  message: null,
                  arcTxHash: "",
                  arcBlockNumber: 0,
                  arcExplorerUrl: "",
                  orderId: null,
                };
          })
        : rawGifts;
      res.json({ ok: true, gifts, pagination });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes("Valid EVM wallet address") ? 400 : 500).json({ ok: false, error: msg });
    }
  });

  app.post(
    "/api/gifts",
    rateLimitWrite,
    rateLimitSponsored,
    requireSponsoredAuth(
      (req) => req.body?.senderWallet,
      (req) => Math.max(1, Math.min(5, Number(req.body?.quantity) || 1)),
    ),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const { machineId, quantity, senderWallet, recipientWallet, message, txHash, demoSponsored } =
          req.body || {};
        const gift = await ctx.store.createGiftPack({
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
    requireWalletAuth((req) => req.body?.claimerWallet, { allowPromoSession: true }),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const { claimerWallet } = req.body || {};
        const gift = await ctx.store.claimGiftPack({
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
        const ctx = ctxOf(req);
        const { senderWallet } = req.body || {};
        const gift = await ctx.store.cancelGiftPack({
          giftId: String(req.params.giftId || ""),
          senderWallet: String(senderWallet || ""),
        });
        res.json({ ok: true, gift });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get("/api/trades", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const wallet = req.query.wallet ? String(req.query.wallet) : undefined;
      const { trades: rawTrades, pagination } = await ctx.store.listTradesPage({
        wallet,
        status: req.query.status,
        page: req.query.page,
        pageSize: req.query.pageSize,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      const viewerWallet = await resolveOptionalViewerWallet(req, ctx, true);
      const trades: TradeOfferDTO[] = isAuthEnforcedFor(ctx)
        ? rawTrades.map((t) => {
            const isParticipant =
              viewerWallet &&
              (viewerWallet === t.proposerWallet.toLowerCase() ||
                viewerWallet === t.counterpartyWallet.toLowerCase());
            return isParticipant ? t : { ...t, note: null };
          })
        : rawTrades;
      res.json({ ok: true, trades, pagination });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes("Valid EVM wallet address") ? 400 : 500).json({ ok: false, error: msg });
    }
  });

  app.post(
    "/api/trades",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.proposerWallet),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const { proposerWallet, counterpartyWallet, offeredCardIds, requestedCardIds, note } =
          req.body || {};
        const trade = await ctx.store.createTradeOffer({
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
        const ctx = ctxOf(req);
        const { counterpartyWallet } = req.body || {};
        const trade = await ctx.store.acceptTradeOffer({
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
        const ctx = ctxOf(req);
        const { actorWallet } = req.body || {};
        const trade = await ctx.store.cancelTradeOffer({
          tradeId: String(req.params.tradeId || ""),
          actorWallet: String(actorWallet || ""),
        });
        res.json({ ok: true, trade });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get("/api/activity", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const category = req.query.category
        ? (String(req.query.category) as ActivityCategory)
        : "all";
      const { events, pagination } = await ctx.store.getActivityFeedPage({
        category,
        page: req.query.page,
        pageSize: req.query.pageSize,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      res.json({ ok: true, events, pagination });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ===== P3: On-Chain Arc ERC-721 Graded Slabs =====

  app.get("/api/nft/contract", (req, res) => {
    const ctx = ctxOf(req);
    res.json({ ok: true, contract: ctx.store.getSlabContractInfo() });
  });

  app.get("/api/nft/metadata/:tokenIdOrCardId", async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const contractAddress = typeof req.query.contract === "string" ? req.query.contract : undefined;
      const metadata = await ctx.store.getNftMetadata(
        String(req.params.tokenIdOrCardId || ""),
        contractAddress,
      );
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
    async (req, res) => {
      try {
        const aReq = req as AuthedRequest;
        const card = await ctxOf(req).store.mintCardOnChain(
          String(req.params.cardInstanceId || ""),
          aReq.isAdminAuth ? undefined : aReq.authWallet,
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
        const ctx = ctxOf(req);
        const { ownerWallet, recipientWallet } = req.body || {};
        const card = await ctx.store.withdrawCardOnChain({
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
      const ctx = ctxOf(req);
      const verification = await ctx.store.verifyCardOnChain(String(req.params.cardInstanceId || ""));
      res.json({ ok: true, verification });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Retention Foundation: Daily Free Pull (isolated FREE_DAILY pool), Opt-in Showcase & Aggregate Telemetry
  app.get("/api/daily/status", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const qWallet = typeof req.query.wallet === "string" ? req.query.wallet.trim() : "";
      if (qWallet && !isValidEvmAddress(qWallet)) {
        res.status(400).json({ ok: false, error: "Valid EVM wallet address (0x...) is required." });
        return;
      }
      let targetWallet = qWallet;
      if (!targetWallet) {
        const viewer = await resolveOptionalViewerWallet(req, ctx, true);
        if (viewer) targetWallet = viewer;
      }
      if (!targetWallet) {
        res.status(400).json({ ok: false, error: "wallet query parameter is required." });
        return;
      }
      const daily = await ctx.store.getDailyStatus(targetWallet);
      res.json({ ok: true, daily });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post(
    "/api/daily/claim",
    rateLimitDailyClaim,
    requireWalletAuth((req) => req.body?.wallet, { allowPromoSession: false }),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const aReq = req as AuthedRequest;
        const wallet = String(aReq.authWallet || req.body?.wallet || "").trim();
        if (!wallet) {
          res.status(400).json({ ok: false, error: "Authenticated wallet is required." });
          return;
        }
        // Authoritative UTC date computed strictly on server/DB — ignores any client timezone/date fields
        const idempotencyKey = req.header("idempotency-key") || undefined;
        const claim = await ctx.store.claimDailyFreePack(wallet, undefined, idempotencyKey);
        res.json({ ok: true, claim });
      } catch (err) {
        if (err instanceof DailyAlreadyClaimedError) {
          res.status(409).json({
            ok: false,
            code: err.code,
            error: err.message,
            nextResetUtcIso: err.nextResetUtcIso,
            status: err.status ?? null,
          });
          return;
        }
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get(
    "/api/showcase/me",
    requireWalletAuth(
      (req) => (typeof req.query.wallet === "string" ? req.query.wallet : undefined),
      { allowPromoSession: false },
    ),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const aReq = req as AuthedRequest;
        const wallet = String(aReq.authWallet || req.query.wallet || "").trim();
        if (!wallet) {
          res.status(400).json({ ok: false, error: "Authenticated wallet is required." });
          return;
        }
        const settings = await ctx.store.getMyShowcaseSettings(wallet);
        res.json({ ok: true, settings });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.put(
    "/api/showcase/me",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.wallet, { allowPromoSession: false }),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const aReq = req as AuthedRequest;
        const body = req.body || {};
        const wallet = String(aReq.authWallet || body.wallet || "").trim();
        if (!wallet) {
          res.status(400).json({ ok: false, error: "Authenticated wallet is required." });
          return;
        }
        if (typeof body.isPublic !== "boolean") {
          res.status(400).json({
            ok: false,
            code: "SHOWCASE_INVALID",
            error: "isPublic must be a boolean.",
          });
          return;
        }
        if (
          (body.displayName !== undefined && body.displayName !== null && typeof body.displayName !== "string") ||
          (body.bio !== undefined && body.bio !== null && typeof body.bio !== "string")
        ) {
          res.status(400).json({
            ok: false,
            code: "SHOWCASE_INVALID",
            error: "displayName and bio must be strings.",
          });
          return;
        }
        const settings = await ctx.store.updateMyShowcaseSettings({
          wallet,
          isPublic: body.isPublic,
          displayName: typeof body.displayName === "string" ? body.displayName : "",
          bio: typeof body.bio === "string" ? body.bio : "",
          featuredCardIds: body.featuredCardIds,
        });
        res.json({ ok: true, settings });
      } catch (err) {
        if (err instanceof ShowcaseValidationError) {
          res.status(400).json({ ok: false, code: err.code, error: err.message });
          return;
        }
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get("/api/showcase/:wallet", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const targetWallet = String(req.params.wallet || "").trim();
      const viewerWallet = await resolveOptionalViewerWallet(req, ctx, true);
      const showcase = await ctx.store.getPublicShowcase(targetWallet, viewerWallet);
      if (!showcase) {
        res.status(404).json({
          ok: false,
          code: "SHOWCASE_PRIVATE",
          error: "This collector showcase is private or has not been published yet.",
        });
        return;
      }
      res.json({ ok: true, showcase });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ============================================================================
  // Phase 3C: 3-Slab Deck Duel HTTP Routes
  // ============================================================================

  const duelStandingsCache = new Map<
    string,
    { data: { standings: DuelStandingDTO[]; pagination: PaginationMetaDTO }; expiresAt: number }
  >();
  const duelStandingsInflight = new Map<
    string,
    Promise<{ standings: DuelStandingDTO[]; pagination: PaginationMetaDTO }>
  >();
  const duelStandingsEpoch = new Map<NetworkId, number>();
  const invalidateDuelStandingsCache = (networkId: NetworkId) => {
    duelStandingsEpoch.set(networkId, (duelStandingsEpoch.get(networkId) ?? 0) + 1);
    const prefix = `${networkId}:`;
    for (const key of duelStandingsCache.keys()) {
      if (key.startsWith(prefix)) {
        duelStandingsCache.delete(key);
      }
    }
    for (const key of duelStandingsInflight.keys()) {
      if (key.startsWith(prefix)) {
        duelStandingsInflight.delete(key);
      }
    }
  };

  const sendDeckDuelError = (res: express.Response, err: unknown) => {
    if (err instanceof DeckDuelError) {
      res.status(err.httpStatus).json({ ok: false, code: err.code, error: err.message });
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    const isWalletInputErr = msg.includes("EVM wallet address");
    res.status(isWalletInputErr ? 400 : 500).json({ ok: false, error: msg });
  };

  app.get(
    "/api/duels/deck",
    rateLimitRead,
    requireWalletAuth(
      (req) => (typeof req.query.wallet === "string" ? req.query.wallet : undefined),
      { allowPromoSession: false },
    ),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const aReq = req as AuthedRequest;
        const wallet = String(aReq.authWallet || req.query.wallet || "").trim();
        if (!wallet) {
          res.status(400).json({ ok: false, error: "Authenticated wallet is required." });
          return;
        }
        const deck = await ctx.store.getMyDuelDeck(wallet);
        res.json({ ok: true, deck });
      } catch (err) {
        sendDeckDuelError(res, err);
      }
    },
  );

  app.put(
    "/api/duels/deck",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.wallet, { allowPromoSession: false }),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const aReq = req as AuthedRequest;
        const body = req.body || {};
        const wallet = String(aReq.authWallet || body.wallet || "").trim();
        if (!wallet) {
          res.status(400).json({ ok: false, error: "Authenticated wallet is required." });
          return;
        }
        if (!Array.isArray(body.cardInstanceIds)) {
          res.status(400).json({
            ok: false,
            code: "INVALID_DECK",
            error: "cardInstanceIds must be an array of exactly 3 cardInstanceIds.",
          });
          return;
        }
        const deck = await ctx.store.saveDuelDeck({
          wallet,
          deckName: typeof body.deckName === "string" ? body.deckName : undefined,
          cardInstanceIds: body.cardInstanceIds.map(String),
        });
        res.json({ ok: true, deck });
      } catch (err) {
        sendDeckDuelError(res, err);
      }
    },
  );

  app.put(
    "/api/duels/defense-consent",
    rateLimitWrite,
    requireWalletAuth((req) => req.body?.wallet, { allowPromoSession: false }),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const aReq = req as AuthedRequest;
        const body = req.body || {};
        const wallet = String(aReq.authWallet || body.wallet || "").trim();
        if (!wallet) {
          res.status(400).json({ ok: false, error: "Authenticated wallet is required." });
          return;
        }
        if (typeof body.enabled !== "boolean") {
          res.status(400).json({
            ok: false,
            code: "INVALID_DECK",
            error: "enabled must be a boolean.",
          });
          return;
        }
        const deck = await ctx.store.setDefenseConsent({
          wallet,
          enabled: body.enabled,
        });
        res.json({ ok: true, deck });
      } catch (err) {
        sendDeckDuelError(res, err);
      }
    },
  );

  app.get(
    "/api/duels/opponents",
    rateLimitRead,
    requireWalletAuth(
      (req) => (typeof req.query.wallet === "string" ? req.query.wallet : undefined),
      { allowPromoSession: false },
    ),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const aReq = req as AuthedRequest;
        const wallet = String(aReq.authWallet || req.query.wallet || "").trim();
        if (!wallet) {
          res.status(400).json({ ok: false, error: "Authenticated wallet is required." });
          return;
        }
        const seasonId = assertActiveDuelSeason(
          typeof req.query.seasonId === "string" ? req.query.seasonId : undefined,
        );
        const opponents = await ctx.store.listDuelOpponents({
          challengerWallet: wallet,
          seasonId,
        });
        res.json({ ok: true, opponents });
      } catch (err) {
        sendDeckDuelError(res, err);
      }
    },
  );

  app.post(
    "/api/duels/play",
    rateLimitDuelPlay,
    requireWalletAuth((req) => req.body?.wallet, { allowPromoSession: false }),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const aReq = req as AuthedRequest;
        const body = req.body || {};
        const wallet = String(aReq.authWallet || body.wallet || "").trim();
        if (!wallet) {
          res.status(400).json({ ok: false, error: "Authenticated wallet is required." });
          return;
        }
        const rawMode = String(body.mode || "").trim().toUpperCase();
        let engineMode: "RANKED" | "PRACTICE";
        if (rawMode === "PRACTICE") {
          engineMode = "PRACTICE";
        } else if (rawMode === "RANKED" || rawMode === "RANKED_PVP" || rawMode === "RANKED_BOT") {
          engineMode = "RANKED";
        } else {
          res.status(400).json({
            ok: false,
            code: "INVALID_DECK",
            error: "mode must be RANKED or PRACTICE.",
          });
          return;
        }
        const seasonId = assertActiveDuelSeason(typeof body.seasonId === "string" ? body.seasonId : undefined);
        const idempotencyKey =
          req.header("idempotency-key") ||
          (typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined);
        const result = await ctx.store.playDeckDuel({
          challengerWallet: wallet,
          mode: engineMode,
          matchOfferToken: typeof body.matchOfferToken === "string" ? body.matchOfferToken : undefined,
          defenderWallet: typeof body.defenderWallet === "string" ? body.defenderWallet : undefined,
          usesLoaner: Boolean(body.usesLoaner),
          seasonId,
          idempotencyKey,
        });
        if (!result.idempotentReplay && (result.duel.mode === "RANKED_PVP" || result.duel.mode === "RANKED_BOT")) {
          invalidateDuelStandingsCache(ctx.networkId);
        }
        res.json({ ok: true, ...result });
      } catch (err) {
        sendDeckDuelError(res, err);
      }
    },
  );

  app.get("/api/duels/standings", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const rawSeason =
        typeof req.query.seasonId === "string" && req.query.seasonId.trim()
          ? req.query.seasonId.trim()
          : "S1";
      if (!/^[A-Za-z0-9_-]{1,16}$/.test(rawSeason)) {
        res.status(400).json({ ok: false, error: "Invalid seasonId format." });
        return;
      }
      const seasonId = rawSeason;
      const parsed = parsePaginationParams(
        {
          page: req.query.page,
          pageSize: req.query.pageSize,
          limit: req.query.limit,
          offset: req.query.offset,
        },
        { defaultPageSize: 10, legacyDefaultPageSize: 50, maxPageSize: 100 },
      );
      const rawViewer =
        typeof req.query.wallet === "string" ? req.query.wallet.trim() : "";
      const viewerWallet = rawViewer && isValidEvmAddress(rawViewer) ? rawViewer.toLowerCase() : null;

      const cacheKey = `${ctx.networkId}:${seasonId}:p${parsed.page}:s${parsed.pageSize}:o${parsed.offset}`;
      const nowMs = Date.now();
      const cached = duelStandingsCache.get(cacheKey);
      let payload: { standings: DuelStandingDTO[]; pagination: PaginationMetaDTO };
      let fromCache = false;
      if (cached && nowMs < cached.expiresAt) {
        payload = cached.data;
        fromCache = true;
      } else {
        let inflight = duelStandingsInflight.get(cacheKey);
        if (!inflight) {
          const reqEpoch = duelStandingsEpoch.get(ctx.networkId) ?? 0;
          inflight = ctx.store
            .getDuelStandingsPage({
              seasonId,
              page: parsed.page,
              pageSize: parsed.pageSize,
              offset: parsed.offset,
            })
            .then((result) => {
              const entry = { standings: result.standings, pagination: result.pagination };
              if ((duelStandingsEpoch.get(ctx.networkId) ?? 0) === reqEpoch) {
                if (duelStandingsCache.size >= 64) {
                  const oldest = duelStandingsCache.keys().next().value;
                  if (oldest) duelStandingsCache.delete(oldest);
                }
                duelStandingsCache.set(cacheKey, { data: entry, expiresAt: Date.now() + 30_000 });
              }
              return entry;
            })
            .finally(() => {
              duelStandingsInflight.delete(cacheKey);
            });
          duelStandingsInflight.set(cacheKey, inflight);
        }
        payload = await inflight;
      }

      let viewerStanding: DuelStandingDTO | null = null;
      if (viewerWallet) {
        const inPage = payload.standings.find((s) => s.wallet.toLowerCase() === viewerWallet);
        viewerStanding =
          inPage ??
          (await ctx.store.getDuelStandingForWallet({
            seasonId,
            wallet: viewerWallet,
          }));
      }

      res.json({
        ok: true,
        seasonId,
        standings: payload.standings,
        pagination: payload.pagination,
        ...(viewerWallet ? { viewerStanding } : {}),
        ...(fromCache ? { cached: true } : {}),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/duels", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const qWallet = typeof req.query.wallet === "string" ? req.query.wallet.trim() : "";
      const viewerWallet = await resolveOptionalViewerWallet(req, ctx, true);

      if (qWallet) {
        const isOwner = Boolean(viewerWallet && viewerWallet.toLowerCase() === qWallet.toLowerCase());
        if (!isOwner) {
          const showcase = await ctx.store.getPublicShowcase(qWallet, null);
          if (!showcase) {
            res.status(403).json({
              ok: false,
              code: "DUEL_HISTORY_PRIVATE",
              error: "This collector's duel history is private because their Collector Showcase is not public.",
            });
            return;
          }
        }
        const { duels, pagination, dailySummary } = await ctx.store.listDuelsPage({
          wallet: qWallet,
          mode: req.query.mode,
          page: req.query.page,
          pageSize: req.query.pageSize,
          limit: req.query.limit,
          offset: req.query.offset,
          includePractice: isOwner,
        });
        res.json({
          ok: true,
          duels,
          pagination,
          ...(isOwner && dailySummary ? { dailySummary } : {}),
        });
        return;
      }

      const { duels, pagination } = await ctx.store.listDuelsPage({
        mode: req.query.mode,
        page: req.query.page,
        pageSize: req.query.pageSize,
        limit: req.query.limit,
        offset: req.query.offset,
        includePractice: false,
      });
      res.json({ ok: true, duels, pagination });
    } catch (err) {
      sendDeckDuelError(res, err);
    }
  });

  const resolveVisibleDuel = async (
    req: express.Request,
    res: express.Response,
    ctx: NetworkRuntimeContext,
    duelId: string,
  ) => {
    const duel = await ctx.store.getDuelDetail(duelId);
    if (!duel) {
      res.status(404).json({ ok: false, code: "DUEL_NOT_FOUND", error: `Duel ${duelId} not found.` });
      return null;
    }
    if (duel.mode === "PRACTICE") {
      const viewerWallet = await resolveOptionalViewerWallet(req, ctx, true);
      const viewerLower = viewerWallet ? viewerWallet.toLowerCase() : null;
      if (
        !viewerLower ||
        (viewerLower !== duel.challengerWallet.toLowerCase() &&
          viewerLower !== duel.defenderWallet.toLowerCase())
      ) {
        res.status(403).json({
          ok: false,
          code: "DUEL_PRIVATE",
          error: "Practice duels are private to the participant.",
        });
        return null;
      }
    }
    return duel;
  };

  app.get("/api/duels/:duelId/verify", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const duelId = String(req.params.duelId || "").trim();
      const duel = await resolveVisibleDuel(req, res, ctx, duelId);
      if (!duel) return;
      const verification = verifyReplayConsistency({
        rulesVersion: duel.rulesVersion,
        inputSnapshot: duel.inputSnapshot as unknown as DuelInputSnapshot,
        combatLog: duel.combatLog as unknown as DuelCombatLog,
        outcome: duel.outcome,
        tieBreakerUsed: duel.tieBreakerUsed,
        resultSha256: duel.resultSha256,
      });
      res.json({ ok: true, duelId, verification });
    } catch (err) {
      sendDeckDuelError(res, err);
    }
  });

  app.get("/api/duels/:duelId", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      const duelId = String(req.params.duelId || "").trim();
      const duel = await resolveVisibleDuel(req, res, ctx, duelId);
      if (!duel) return;
      res.json({ ok: true, duel });
    } catch (err) {
      sendDeckDuelError(res, err);
    }
  });

  const retentionCache = new Map<NetworkId, { data: RetentionMetricsDTO; expiresAt: number }>();
  const retentionInflight = new Map<NetworkId, Promise<RetentionMetricsDTO>>();

  app.get(
    "/api/analytics/retention",
    rateLimitRead,
    requireWalletAuth(undefined, { allowAdminKey: true }),
    async (req, res) => {
      try {
        const ctx = ctxOf(req);
        const aReq = req as AuthedRequest;
        if (!aReq.isAdminAuth && !ctx.walletAuth.isAdminWallet(aReq.authWallet)) {
          res.status(403).json({
            ok: false,
            code: "ADMIN_WALLET_REQUIRED",
            error: "Connected wallet is not authorized as a SealPack Admin.",
          });
          return;
        }
        const nowMs = Date.now();
        const cached = retentionCache.get(ctx.networkId);
        if (cached && nowMs < cached.expiresAt) {
          res.json({ ok: true, metrics: cached.data, cached: true });
          return;
        }
        let inflight = retentionInflight.get(ctx.networkId);
        if (!inflight) {
          inflight = ctx.store
            .getRetentionMetrics()
            .then((data) => {
              retentionCache.set(ctx.networkId, { data, expiresAt: Date.now() + 60_000 });
              return data;
            })
            .finally(() => {
              retentionInflight.delete(ctx.networkId);
            });
          retentionInflight.set(ctx.networkId, inflight);
        }
        const metrics = await inflight;
        res.json({ ok: true, metrics });
      } catch (err) {
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  // Read-only AI Pack Scout & Collector Copilot endpoints
  app.get("/api/ai/scout/status", (req, res) => {
    const ctx = ctxOf(req);
    res.json({ ok: true, ...ctx.geminiScout.getStatus() });
  });

  app.get("/api/ai/scout/snapshot", rateLimitRead, async (req, res) => {
    try {
      const ctx = ctxOf(req);
      await ctx.store.ensureInitialized();
      const wallet = typeof req.query.wallet === "string" ? req.query.wallet.trim() : undefined;
      const rawMachine =
        typeof req.query.machineId === "string" ? req.query.machineId.trim().toLowerCase() : undefined;
      const machineId =
        rawMachine && getRegisteredMachine(rawMachine)
          ? (rawMachine as MachineId)
          : undefined;
      const pullId = typeof req.query.pullId === "string" ? req.query.pullId.trim() : undefined;

      const snapshot = await buildScoutSnapshot(ctx.store, { wallet, machineId, pullId });
      res.json({ ok: true, snapshot });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  const requireMainnetScoutAuth: express.RequestHandler = (req, res, next) => {
    const ctx = ctxOf(req);
    if (ctx.config.isMainnet && (enforceAuth || customDeps?.requireWalletAuth !== false)) {
      return requireWalletAuth(undefined, { allowPromoSession: false })(req, res, next);
    }
    next();
  };

  app.post(
    "/api/ai/scout/chat",
    rateLimitScout,
    rateLimitScoutHourlyIp,
    rateLimitScoutGlobal,
    requireMainnetScoutAuth,
    async (req, res) => {
    const ctx = ctxOf(req);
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
    if (!ctx.geminiScout.isEnabled()) {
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

    await ctx.store.ensureInitialized();
    const rawCtx = body.context && typeof body.context === "object" ? body.context : {};
    const rawMachine =
      typeof rawCtx.machineId === "string" ? rawCtx.machineId.trim().toLowerCase() : undefined;
    const context: ScoutContext = {
      tab: typeof rawCtx.tab === "string" ? rawCtx.tab.slice(0, 40) : undefined,
      machineId:
        rawMachine && getRegisteredMachine(rawMachine)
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
      await ctx.geminiScout.streamChat(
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

  return { app, store, arc, morse, slabNft, geminiScout, contexts };
}

const isEntrypoint = Boolean(
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href.toLowerCase() === import.meta.url.toLowerCase(),
);
if (isEntrypoint) {
  const { app, store, contexts } = createApp();
  (async () => {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await store.ensureInitialized();
        const enabledContexts = Object.values(contexts).filter((c) => c.config.enabled);
        for (const netCtx of enabledContexts) {
          await netCtx.store.ensureInitialized();
          void netCtx.store.runStartupRecovery();
        }
        const storage = await store.getStorageHealth();
        console.log(`[SealPack] Storage backend: ${storage.backend} (${storage.target})`);
        const httpServer = app.listen(CONFIG.port, CONFIG.host, () => {
          console.log(`[SealPack] API listening on http://${CONFIG.host}:${CONFIG.port}`);
        });

        let shuttingDown = false;
        const shutdown = async (signal: string) => {
          if (shuttingDown) return;
          shuttingDown = true;
          console.log(`[SealPack] Received ${signal}, shutting down cleanly...`);
          await new Promise<void>((res) => httpServer.close(() => res()));
          const uniqueStores = Array.from(new Set([store, ...enabledContexts.map((c) => c.store)]));
          await Promise.allSettled(uniqueStores.map((s) => s.close()));
          process.exit(0);
        };
        process.once("SIGINT", () => void shutdown("SIGINT"));
        process.once("SIGTERM", () => void shutdown("SIGTERM"));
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
