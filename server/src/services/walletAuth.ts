import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";
import { verifyMessage } from "viem";
import { CONFIG, type PromoCodeConfig } from "../config.js";
import { sha256Hex } from "./poolEngine.js";

const NONCE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PROMO_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const PROMO_AVAILABILITY_CACHE_MS = 5_000; // 5 seconds

const MAX_PROMO_BATCH_QUANTITY = 100;
const PROMO_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 unambiguous chars (bitmask 31)

export type AdminPromoAction =
  | "CREATE_PROMO_CODE"
  | "CREATE_PROMO_CODES_BATCH"
  | "REVOKE_PROMO_CODE";

export interface AuthSessionInfo {
  wallet: string;
  authMode: "wallet" | "promo";
  promoCodeHash: string | null;
  promoLabel: string | null;
  promoRemaining: number | null;
  promoMaxUses: number | null;
  expiresAt: string;
}

export interface DynamicPromoCodeDTO {
  codeHash: string;
  promoLabel: string;
  maxUses: number;
  usedCount: number;
  remaining: number;
  note: string | null;
  createdByWallet: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedByWallet: string | null;
  createdAt: string;
  status: "ACTIVE" | "EXHAUSTED" | "EXPIRED" | "REVOKED";
  source: "database" | "env";
}

interface MemoryDynamicPromoCode {
  codeHash: string;
  promoLabel: string;
  maxUses: number;
  usedCount: number;
  note: string | null;
  createdByWallet: string;
  expiresAtMs: number | null;
  revokedAtMs: number | null;
  revokedByWallet: string | null;
  createdAtMs: number;
}

export class PromoQuotaError extends Error {
  readonly code = "PROMO_QUOTA_EXHAUSTED" as const;
  constructor(message: string) {
    super(message);
    this.name = "PromoQuotaError";
  }
}

export class AdminAuthError extends Error {
  readonly code = "ADMIN_WALLET_REQUIRED" as const;
  constructor(message: string) {
    super(message);
    this.name = "AdminAuthError";
  }
}

export class PromoConflictError extends Error {
  readonly code = "PROMO_CODE_EXISTS" as const;
  constructor(message: string) {
    super(message);
    this.name = "PromoConflictError";
  }
}

interface MemoryNonce {
  nonce: string;
  wallet: string;
  message: string;
  expiresAtMs: number;
  usedAtMs: number | null;
}

interface MemorySession {
  tokenHash: string;
  wallet: string;
  authMode: "wallet" | "promo";
  promoCodeHash: string | null;
  promoLabel: string | null;
  expiresAtMs: number;
  revokedAtMs: number | null;
}

export interface WalletAuthOptions {
  isMainnet?: boolean;
  promoCodes?: PromoCodeConfig[];
  adminWallets?: string[];
}

function computePromoStatus(params: {
  revokedAtMs: number | null;
  expiresAtMs: number | null;
  usedCount: number;
  maxUses: number;
}): DynamicPromoCodeDTO["status"] {
  if (params.revokedAtMs !== null) return "REVOKED";
  if (params.expiresAtMs !== null && params.expiresAtMs <= Date.now()) return "EXPIRED";
  if (params.usedCount >= params.maxUses) return "EXHAUSTED";
  return "ACTIVE";
}

export class WalletAuthService {
  private memNonces = new Map<string, MemoryNonce>();
  private memSessions = new Map<string, MemorySession>();
  private memPromoUsage = new Map<string, number>();
  private memDynamicPromoCodes = new Map<string, MemoryDynamicPromoCode>();
  private promoAvailabilityCache: { value: boolean; expiresAtMs: number } | null = null;
  private readonly isMainnet: boolean;
  private readonly promoCodes: PromoCodeConfig[];
  private readonly adminWallets: Set<string>;

  constructor(
    private readonly getPool: () => Pool | null,
    private readonly chainId: number = CONFIG.arcChainId,
    options: WalletAuthOptions = {},
  ) {
    this.isMainnet = Boolean(options.isMainnet);
    this.promoCodes = options.promoCodes ? [...options.promoCodes] : [];
    this.adminWallets = new Set(
      (options.adminWallets || [])
        .map((w) => String(w || "").trim().toLowerCase())
        .filter((w) => /^0x[0-9a-f]{40}$/.test(w)),
    );
  }

  private invalidatePromoCache() {
    this.promoAvailabilityCache = null;
  }

  private normalizeWallet(wallet: string): `0x${string}` {
    const clean = String(wallet || "").trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(clean)) {
      throw new Error("Valid EVM wallet address (0x...) is required.");
    }
    return clean as `0x${string}`;
  }

  isAdminWallet(wallet?: string | null): boolean {
    if (!wallet) return false;
    return this.adminWallets.has(String(wallet).trim().toLowerCase());
  }

  private buildSignInMessage(
    wallet: string,
    nonce: string,
    issuedAt: string,
    domain?: string,
  ): string {
    const cleanDomain = String(domain || "")
      .trim()
      .replace(/[^a-zA-Z0-9.:-]/g, "")
      .slice(0, 120);
    return [
      "SealPack Vault Sign-In",
      ...(cleanDomain ? [`Domain: ${cleanDomain}`] : []),
      `Wallet: ${wallet.toLowerCase()}`,
      `Chain ID: ${this.chainId}`,
      `Nonce: ${nonce}`,
      `Issued At: ${issuedAt}`,
    ].join("\n");
  }

  buildAdminActionSummary(params: {
    action: AdminPromoAction;
    code?: string;
    quantity?: number;
    prefix?: string;
    maxUses?: number;
    expiresInHours?: number | null;
    targetCodeHash?: string;
  }): string {
    if (params.action === "CREATE_PROMO_CODE") {
      const cleanCode = this.normalizePromoCodeInput(params.code);
      const maxUses = this.normalizePromoMaxUses(params.maxUses);
      const expHours = this.normalizeExpiresInHours(params.expiresInHours);
      return `CODE=${cleanCode} MAX_USES=${maxUses} EXPIRES=${expHours ? `${expHours}H` : "NEVER"}`;
    }
    if (params.action === "CREATE_PROMO_CODES_BATCH") {
      const quantity = this.normalizePromoBatchQuantity(params.quantity);
      const cleanPrefix = this.normalizePromoPrefix(params.prefix);
      const maxUses = this.normalizePromoMaxUses(params.maxUses);
      const expHours = this.normalizeExpiresInHours(params.expiresInHours);
      return `BATCH_QTY=${quantity} PREFIX=${cleanPrefix} MAX_USES=${maxUses} EXPIRES=${expHours ? `${expHours}H` : "NEVER"}`;
    }
    const cleanHash = String(params.targetCodeHash || "").trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(cleanHash)) {
      throw new Error("Valid target promo code hash is required for revocation.");
    }
    return `REVOKE=${cleanHash}`;
  }

  private normalizePromoBatchQuantity(rawQty?: number): number {
    const val = rawQty === undefined ? 1 : Number(rawQty);
    if (!Number.isFinite(val) || !Number.isInteger(val) || val < 1 || val > MAX_PROMO_BATCH_QUANTITY) {
      throw new Error(`Batch quantity must be an integer between 1 and ${MAX_PROMO_BATCH_QUANTITY}.`);
    }
    return val;
  }

  private normalizePromoPrefix(rawPrefix?: string): string {
    const raw = String(rawPrefix ?? "").trim().toUpperCase().replace(/^[-_]+|[-_]+$/g, "");
    const clean = raw || "SEAL";
    if (clean.length < 2 || clean.length > 16 || !/^[A-Z0-9_-]+$/.test(clean)) {
      throw new Error("Promo prefix must be 2-16 characters using A-Z, 0-9, '-' or '_'.");
    }
    return clean;
  }

  private generateRandomPromoCode(prefix: string): string {
    const bytes = randomBytes(8);
    let suffix = "";
    for (let i = 0; i < bytes.length; i++) {
      suffix += PROMO_CODE_ALPHABET[bytes[i] & 31];
    }
    return `${prefix}-${suffix}`;
  }

  private normalizePromoCodeInput(rawCode?: string): string {
    const clean = String(rawCode || "").trim().toUpperCase();
    if (clean.length < 4 || clean.length > 40 || !/^[A-Z0-9_-]+$/.test(clean)) {
      throw new Error("Promo code must be 4-40 characters using A-Z, 0-9, '-' or '_'.");
    }
    return clean;
  }

  private normalizePromoMaxUses(rawMax?: number): number {
    const val = rawMax === undefined ? 15 : Number(rawMax);
    if (!Number.isFinite(val) || val < 1 || val > 1000) {
      throw new Error("Max uses must be an integer between 1 and 1000.");
    }
    return Math.floor(val);
  }

  private normalizeExpiresInHours(rawHours?: number | null): number | null {
    if (rawHours === undefined || rawHours === null || String(rawHours).trim() === "") {
      return null;
    }
    const val = Number(rawHours);
    if (!Number.isFinite(val) || val < 1 || val > 720) {
      throw new Error("Expiry must be between 1 and 720 hours (or Never).");
    }
    return Math.floor(val);
  }

  private buildAdminAuthMessage(params: {
    action: AdminPromoAction;
    summary: string;
    walletLower: string;
    nonce: string;
    issuedAt: string;
  }): string {
    return [
      "SealPack Admin Authorization",
      `Action: ${params.action}`,
      `Target: ${params.summary}`,
      `Admin Wallet: ${params.walletLower}`,
      `Chain ID: ${this.chainId}`,
      `Nonce: ${params.nonce}`,
      `Issued At: ${params.issuedAt}`,
    ].join("\n");
  }

  private async storeNonce(nonce: string, walletLower: string, message: string, expiresAt: string, expiresAtMs: number) {
    const pool = this.getPool();
    if (pool) {
      await pool.query(
        `
        INSERT INTO sealpack_auth_nonces (nonce, wallet, message, expires_at)
        VALUES ($1, $2, $3, $4::timestamptz)
        `,
        [nonce, walletLower, message, expiresAt],
      );
      void pool
        .query(`DELETE FROM sealpack_auth_nonces WHERE expires_at < NOW() - INTERVAL '1 hour'`)
        .catch(() => undefined);
    } else {
      const nowMs = Date.now();
      for (const [k, v] of this.memNonces.entries()) {
        if (v.expiresAtMs < nowMs - 60_000) this.memNonces.delete(k);
      }
      this.memNonces.set(nonce, {
        nonce,
        wallet: walletLower,
        message,
        expiresAtMs,
        usedAtMs: null,
      });
    }
  }

  private async consumeNonceMessage(walletLower: string, nonce: string): Promise<string | null> {
    const pool = this.getPool();
    if (pool) {
      const claimRes = await pool.query<{ message: string }>(
        `
        UPDATE sealpack_auth_nonces
        SET used_at = NOW()
        WHERE nonce = $1
          AND wallet = $2
          AND used_at IS NULL
          AND expires_at > NOW()
        RETURNING message
        `,
        [nonce, walletLower],
      );
      return claimRes.rows[0]?.message ?? null;
    }
    const entry = this.memNonces.get(nonce);
    if (entry && entry.wallet === walletLower && entry.usedAtMs === null && entry.expiresAtMs > Date.now()) {
      entry.usedAtMs = Date.now();
      return entry.message;
    }
    return null;
  }

  private findEnvPromoByHash(codeHash: string | null): PromoCodeConfig | null {
    if (!codeHash) return null;
    return this.promoCodes.find((c) => c.codeHash === codeHash) ?? null;
  }

  private async getEnvPromoUsedCount(codeHash: string): Promise<number> {
    const pool = this.getPool();
    if (pool) {
      const res = await pool.query<{ used_count: number }>(
        `SELECT used_count FROM sealpack_promo_code_usage WHERE code_hash = $1 LIMIT 1`,
        [codeHash],
      );
      return Number(res.rows[0]?.used_count ?? 0);
    }
    return this.memPromoUsage.get(codeHash) ?? 0;
  }

  private async findDynamicPromoByHash(codeHash: string | null): Promise<MemoryDynamicPromoCode | null> {
    if (!codeHash) return null;
    const pool = this.getPool();
    if (pool) {
      const res = await pool.query<{
        code_hash: string;
        promo_label: string;
        max_uses: number;
        used_count: number;
        note: string | null;
        created_by_wallet: string;
        expires_at: Date | null;
        revoked_at: Date | null;
        revoked_by_wallet: string | null;
        created_at: Date;
      }>(
        `
        SELECT code_hash, promo_label, max_uses, used_count, note, created_by_wallet,
               expires_at, revoked_at, revoked_by_wallet, created_at
        FROM sealpack_promo_codes
        WHERE code_hash = $1
        LIMIT 1
        `,
        [codeHash],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        codeHash: row.code_hash,
        promoLabel: row.promo_label,
        maxUses: Number(row.max_uses),
        usedCount: Number(row.used_count),
        note: row.note,
        createdByWallet: row.created_by_wallet,
        expiresAtMs: row.expires_at ? new Date(row.expires_at).getTime() : null,
        revokedAtMs: row.revoked_at ? new Date(row.revoked_at).getTime() : null,
        revokedByWallet: row.revoked_by_wallet,
        createdAtMs: new Date(row.created_at).getTime(),
      };
    }
    return this.memDynamicPromoCodes.get(codeHash) ?? null;
  }

  private toDynamicDTO(rec: MemoryDynamicPromoCode): DynamicPromoCodeDTO {
    const remaining = Math.max(0, rec.maxUses - rec.usedCount);
    return {
      codeHash: rec.codeHash,
      promoLabel: rec.promoLabel,
      maxUses: rec.maxUses,
      usedCount: rec.usedCount,
      remaining,
      note: rec.note,
      createdByWallet: rec.createdByWallet,
      expiresAt: rec.expiresAtMs ? new Date(rec.expiresAtMs).toISOString() : null,
      revokedAt: rec.revokedAtMs ? new Date(rec.revokedAtMs).toISOString() : null,
      revokedByWallet: rec.revokedByWallet,
      createdAt: new Date(rec.createdAtMs).toISOString(),
      status: computePromoStatus(rec),
      source: "database",
    };
  }

  async issueNonce(
    walletInput: string,
    domain?: string,
  ): Promise<{
    nonce: string;
    wallet: string;
    message: string;
    expiresAt: string;
  }> {
    const clean = this.normalizeWallet(walletInput);
    const walletLower = clean.toLowerCase();
    const nonce = randomBytes(16).toString("hex");
    const nowMs = Date.now();
    const issuedAt = new Date(nowMs).toISOString();
    const expiresAtMs = nowMs + NONCE_TTL_MS;
    const expiresAt = new Date(expiresAtMs).toISOString();
    const message = this.buildSignInMessage(walletLower, nonce, issuedAt, domain);
    await this.storeNonce(nonce, walletLower, message, expiresAt, expiresAtMs);
    return { nonce, wallet: walletLower, message, expiresAt };
  }

  async issueAdminActionChallenge(params: {
    wallet: string;
    action: AdminPromoAction;
    summary: string;
  }): Promise<{ nonce: string; wallet: string; message: string; expiresAt: string }> {
    const clean = this.normalizeWallet(params.wallet);
    const walletLower = clean.toLowerCase();
    if (!this.isAdminWallet(walletLower)) {
      throw new AdminAuthError("Wallet is not authorized as a SealPack Admin.");
    }
    const nonce = randomBytes(16).toString("hex");
    const nowMs = Date.now();
    const issuedAt = new Date(nowMs).toISOString();
    const expiresAtMs = nowMs + NONCE_TTL_MS;
    const expiresAt = new Date(expiresAtMs).toISOString();
    const message = this.buildAdminAuthMessage({
      action: params.action,
      summary: params.summary,
      walletLower,
      nonce,
      issuedAt,
    });
    await this.storeNonce(nonce, walletLower, message, expiresAt, expiresAtMs);
    return { nonce, wallet: walletLower, message, expiresAt };
  }

  async verifyAdminActionSignature(params: {
    wallet: string;
    nonce: string;
    signature: string;
    expectedAction: AdminPromoAction;
    expectedSummary: string;
  }): Promise<string> {
    const clean = this.normalizeWallet(params.wallet);
    const walletLower = clean.toLowerCase();
    if (!this.isAdminWallet(walletLower)) {
      throw new AdminAuthError("Wallet is not authorized as a SealPack Admin.");
    }
    const nonce = String(params.nonce || "").trim();
    const signature = String(params.signature || "").trim();
    if (!nonce || !/^0x[0-9a-fA-F]{128,200}$/.test(signature)) {
      throw new Error("Valid nonce and EIP-191 admin signature are required.");
    }

    const message = await this.consumeNonceMessage(walletLower, nonce);
    if (!message) {
      throw new Error("Invalid, expired, or already-used admin authorization nonce.");
    }

    const expectedActionLine = `Action: ${params.expectedAction}`;
    const expectedTargetLine = `Target: ${params.expectedSummary}`;
    if (!message.includes(expectedActionLine) || !message.includes(expectedTargetLine)) {
      throw new Error("Admin signature does not match requested promo code parameters.");
    }

    const valid = await verifyMessage({
      address: clean,
      message,
      signature: signature as `0x${string}`,
    }).catch(() => false);
    if (!valid) {
      throw new Error("Admin wallet signature verification failed.");
    }
    return walletLower;
  }

  async verifySignature(params: {
    wallet: string;
    nonce: string;
    signature: string;
  }): Promise<{ token: string; wallet: string; expiresAt: string }> {
    const clean = this.normalizeWallet(params.wallet);
    const walletLower = clean.toLowerCase();
    const nonce = String(params.nonce || "").trim();
    const signature = String(params.signature || "").trim();
    if (!nonce || !/^0x[0-9a-fA-F]{128,200}$/.test(signature)) {
      throw new Error("Valid nonce and EIP-191 signature are required.");
    }

    const message = await this.consumeNonceMessage(walletLower, nonce);
    if (!message) {
      throw new Error("Invalid, expired, or already-used sign-in nonce.");
    }

    const valid = await verifyMessage({
      address: clean,
      message,
      signature: signature as `0x${string}`,
    }).catch(() => false);

    if (!valid) {
      throw new Error("Wallet signature verification failed.");
    }

    const token = randomBytes(32).toString("hex");
    const tokenHash = sha256Hex(token);
    const expiresAtMs = Date.now() + SESSION_TTL_MS;
    const expiresAt = new Date(expiresAtMs).toISOString();

    const pool = this.getPool();
    if (pool) {
      await pool.query(
        `
        INSERT INTO sealpack_wallet_sessions (token_hash, wallet, auth_mode, promo_code_hash, promo_label, expires_at)
        VALUES ($1, $2, 'wallet', NULL, NULL, $3::timestamptz)
        `,
        [tokenHash, walletLower, expiresAt],
      );
    } else {
      this.memSessions.set(tokenHash, {
        tokenHash,
        wallet: walletLower,
        authMode: "wallet",
        promoCodeHash: null,
        promoLabel: null,
        expiresAtMs,
        revokedAtMs: null,
      });
    }

    return { token, wallet: walletLower, expiresAt };
  }

  async createDynamicPromoCode(params: {
    rawCode: string;
    maxUses?: number;
    expiresInHours?: number | null;
    note?: string | null;
    adminWallet: string;
  }): Promise<DynamicPromoCodeDTO> {
    if (this.isMainnet) {
      throw new Error("Promo Pass is strictly disabled on Mainnet.");
    }
    const adminLower = this.normalizeWallet(params.adminWallet).toLowerCase();
    const cleanCode = this.normalizePromoCodeInput(params.rawCode);
    const maxUses = this.normalizePromoMaxUses(params.maxUses);
    const expHours = this.normalizeExpiresInHours(params.expiresInHours);
    const cleanNote = params.note ? String(params.note).trim().slice(0, 120) : null;

    const codeHash = sha256Hex(cleanCode);
    const promoLabel = `PASS-${codeHash.slice(0, 6).toUpperCase()}`;
    const nowMs = Date.now();
    const expiresAtMs = expHours ? nowMs + expHours * 3_600_000 : null;
    const expiresAt = expiresAtMs ? new Date(expiresAtMs).toISOString() : null;

    const existingEnv = this.findEnvPromoByHash(codeHash);
    if (existingEnv) {
      throw new PromoConflictError("This promo code already exists in static environment configuration.");
    }

    const pool = this.getPool();
    if (pool) {
      const insertRes = await pool.query<{
        code_hash: string;
        promo_label: string;
        max_uses: number;
        used_count: number;
        note: string | null;
        created_by_wallet: string;
        expires_at: Date | null;
        revoked_at: Date | null;
        revoked_by_wallet: string | null;
        created_at: Date;
      }>(
        `
        INSERT INTO sealpack_promo_codes (
          code_hash, promo_label, max_uses, used_count, note, created_by_wallet, expires_at
        )
        VALUES ($1, $2, $3, 0, $4, $5, $6::timestamptz)
        ON CONFLICT (code_hash) DO NOTHING
        RETURNING code_hash, promo_label, max_uses, used_count, note, created_by_wallet,
                  expires_at, revoked_at, revoked_by_wallet, created_at
        `,
        [codeHash, promoLabel, maxUses, cleanNote || null, adminLower, expiresAt],
      );
      if (insertRes.rows.length === 0) {
        throw new PromoConflictError("A promo code with this value already exists. Choose a new code.");
      }
      const r = insertRes.rows[0];
      this.invalidatePromoCache();
      return this.toDynamicDTO({
        codeHash: r.code_hash,
        promoLabel: r.promo_label,
        maxUses: Number(r.max_uses),
        usedCount: Number(r.used_count),
        note: r.note,
        createdByWallet: r.created_by_wallet,
        expiresAtMs: r.expires_at ? new Date(r.expires_at).getTime() : null,
        revokedAtMs: r.revoked_at ? new Date(r.revoked_at).getTime() : null,
        revokedByWallet: r.revoked_by_wallet,
        createdAtMs: new Date(r.created_at).getTime(),
      });
    }

    if (this.memDynamicPromoCodes.has(codeHash)) {
      throw new PromoConflictError("A promo code with this value already exists. Choose a new code.");
    }
    const rec: MemoryDynamicPromoCode = {
      codeHash,
      promoLabel,
      maxUses,
      usedCount: 0,
      note: cleanNote || null,
      createdByWallet: adminLower,
      expiresAtMs,
      revokedAtMs: null,
      revokedByWallet: null,
      createdAtMs: nowMs,
    };
    this.memDynamicPromoCodes.set(codeHash, rec);
    this.invalidatePromoCache();
    return this.toDynamicDTO(rec);
  }

  async createDynamicPromoCodesBatch(params: {
    quantity: number;
    prefix?: string;
    maxUses?: number;
    expiresInHours?: number | null;
    note?: string | null;
    adminWallet: string;
  }): Promise<Array<{ plainCode: string; promoCode: DynamicPromoCodeDTO }>> {
    if (this.isMainnet) {
      throw new Error("Promo Pass is strictly disabled on Mainnet.");
    }
    const adminLower = this.normalizeWallet(params.adminWallet).toLowerCase();
    const quantity = this.normalizePromoBatchQuantity(params.quantity);
    const prefix = this.normalizePromoPrefix(params.prefix);
    const maxUses = this.normalizePromoMaxUses(params.maxUses);
    const expHours = this.normalizeExpiresInHours(params.expiresInHours);
    const cleanNote = params.note ? String(params.note).trim().slice(0, 120) : null;

    const nowMs = Date.now();
    const expiresAtMs = expHours ? nowMs + expHours * 3_600_000 : null;
    const expiresAt = expiresAtMs ? new Date(expiresAtMs).toISOString() : null;
    const usedBatchHashes = new Set<string>();
    const results: Array<{ plainCode: string; promoCode: DynamicPromoCodeDTO }> = [];

    const pool = this.getPool();
    if (pool) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (let idx = 0; idx < quantity; idx++) {
          let inserted: {
            plainCode: string;
            promoCode: DynamicPromoCodeDTO;
          } | null = null;
          for (let attempt = 0; attempt < 20; attempt++) {
            const candidate = this.generateRandomPromoCode(prefix);
            const codeHash = sha256Hex(candidate);
            if (usedBatchHashes.has(codeHash) || this.findEnvPromoByHash(codeHash)) {
              continue;
            }
            const promoLabel = `PASS-${codeHash.slice(0, 6).toUpperCase()}`;
            const insertRes = await client.query<{
              code_hash: string;
              promo_label: string;
              max_uses: number;
              used_count: number;
              note: string | null;
              created_by_wallet: string;
              expires_at: Date | null;
              revoked_at: Date | null;
              revoked_by_wallet: string | null;
              created_at: Date;
            }>(
              `
              INSERT INTO sealpack_promo_codes (
                code_hash, promo_label, max_uses, used_count, note, created_by_wallet, expires_at
              )
              VALUES ($1, $2, $3, 0, $4, $5, $6::timestamptz)
              ON CONFLICT (code_hash) DO NOTHING
              RETURNING code_hash, promo_label, max_uses, used_count, note, created_by_wallet,
                        expires_at, revoked_at, revoked_by_wallet, created_at
              `,
              [codeHash, promoLabel, maxUses, cleanNote || null, adminLower, expiresAt],
            );
            if (insertRes.rows.length > 0) {
              const r = insertRes.rows[0];
              usedBatchHashes.add(codeHash);
              inserted = {
                plainCode: candidate,
                promoCode: this.toDynamicDTO({
                  codeHash: r.code_hash,
                  promoLabel: r.promo_label,
                  maxUses: Number(r.max_uses),
                  usedCount: Number(r.used_count),
                  note: r.note,
                  createdByWallet: r.created_by_wallet,
                  expiresAtMs: r.expires_at ? new Date(r.expires_at).getTime() : null,
                  revokedAtMs: r.revoked_at ? new Date(r.revoked_at).getTime() : null,
                  revokedByWallet: r.revoked_by_wallet,
                  createdAtMs: new Date(r.created_at).getTime(),
                }),
              };
              break;
            }
          }
          if (!inserted) {
            throw new PromoConflictError("Could not allocate unique random promo codes. Please retry.");
          }
          results.push(inserted);
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
      this.invalidatePromoCache();
      return results;
    }

    for (let idx = 0; idx < quantity; idx++) {
      let chosen: { plainCode: string; codeHash: string } | null = null;
      for (let attempt = 0; attempt < 20; attempt++) {
        const candidate = this.generateRandomPromoCode(prefix);
        const codeHash = sha256Hex(candidate);
        if (
          usedBatchHashes.has(codeHash) ||
          this.findEnvPromoByHash(codeHash) ||
          this.memDynamicPromoCodes.has(codeHash)
        ) {
          continue;
        }
        chosen = { plainCode: candidate, codeHash };
        break;
      }
      if (!chosen) {
        throw new PromoConflictError("Could not allocate unique random promo codes. Please retry.");
      }
      usedBatchHashes.add(chosen.codeHash);
      const promoLabel = `PASS-${chosen.codeHash.slice(0, 6).toUpperCase()}`;
      const rec: MemoryDynamicPromoCode = {
        codeHash: chosen.codeHash,
        promoLabel,
        maxUses,
        usedCount: 0,
        note: cleanNote || null,
        createdByWallet: adminLower,
        expiresAtMs,
        revokedAtMs: null,
        revokedByWallet: null,
        createdAtMs: nowMs,
      };
      this.memDynamicPromoCodes.set(chosen.codeHash, rec);
      results.push({ plainCode: chosen.plainCode, promoCode: this.toDynamicDTO(rec) });
    }
    this.invalidatePromoCache();
    return results;
  }

  async revokeDynamicPromoCode(params: {
    codeHash: string;
    adminWallet: string;
  }): Promise<{ codeHash: string; revoked: boolean; revokedSessionsCount: number }> {
    if (this.isMainnet) {
      throw new Error("Promo Pass is strictly disabled on Mainnet.");
    }
    const adminLower = this.normalizeWallet(params.adminWallet).toLowerCase();
    const cleanHash = String(params.codeHash || "").trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(cleanHash)) {
      throw new Error("Valid promo code hash is required.");
    }

    const pool = this.getPool();
    if (pool) {
      const upd = await pool.query<{ code_hash: string }>(
        `
        UPDATE sealpack_promo_codes
        SET revoked_at = COALESCE(revoked_at, NOW()),
            revoked_by_wallet = COALESCE(revoked_by_wallet, $2),
            updated_at = NOW()
        WHERE code_hash = $1
        RETURNING code_hash
        `,
        [cleanHash, adminLower],
      );
      if (upd.rows.length === 0) {
        if (this.findEnvPromoByHash(cleanHash)) {
          throw new Error("Static env promo codes (TESTNET_PROMO_CODES) must be removed via Render environment variables.");
        }
        throw new Error("Promo code not found.");
      }
      const sessUpd = await pool.query<{ token_hash: string }>(
        `
        UPDATE sealpack_wallet_sessions
        SET revoked_at = NOW()
        WHERE promo_code_hash = $1
          AND revoked_at IS NULL
        RETURNING token_hash
        `,
        [cleanHash],
      );
      this.invalidatePromoCache();
      return {
        codeHash: cleanHash,
        revoked: true,
        revokedSessionsCount: sessUpd.rows.length,
      };
    }

    const rec = this.memDynamicPromoCodes.get(cleanHash);
    if (!rec) {
      if (this.findEnvPromoByHash(cleanHash)) {
        throw new Error("Static env promo codes (TESTNET_PROMO_CODES) must be removed via Render environment variables.");
      }
      throw new Error("Promo code not found.");
    }
    if (rec.revokedAtMs === null) {
      rec.revokedAtMs = Date.now();
      rec.revokedByWallet = adminLower;
    }
    let revokedSessionsCount = 0;
    const nowMs = Date.now();
    for (const sess of this.memSessions.values()) {
      if (sess.promoCodeHash === cleanHash && sess.revokedAtMs === null) {
        sess.revokedAtMs = nowMs;
        revokedSessionsCount++;
      }
    }
    this.invalidatePromoCache();
    return {
      codeHash: cleanHash,
      revoked: true,
      revokedSessionsCount,
    };
  }

  async listPromoCodes(): Promise<DynamicPromoCodeDTO[]> {
    if (this.isMainnet) return [];
    const results: DynamicPromoCodeDTO[] = [];
    const seen = new Set<string>();

    const pool = this.getPool();
    if (pool) {
      const res = await pool.query<{
        code_hash: string;
        promo_label: string;
        max_uses: number;
        used_count: number;
        note: string | null;
        created_by_wallet: string;
        expires_at: Date | null;
        revoked_at: Date | null;
        revoked_by_wallet: string | null;
        created_at: Date;
      }>(
        `
        SELECT code_hash, promo_label, max_uses, used_count, note, created_by_wallet,
               expires_at, revoked_at, revoked_by_wallet, created_at
        FROM sealpack_promo_codes
        ORDER BY created_at DESC
        LIMIT 100
        `,
      );
      for (const r of res.rows) {
        seen.add(r.code_hash);
        results.push(
          this.toDynamicDTO({
            codeHash: r.code_hash,
            promoLabel: r.promo_label,
            maxUses: Number(r.max_uses),
            usedCount: Number(r.used_count),
            note: r.note,
            createdByWallet: r.created_by_wallet,
            expiresAtMs: r.expires_at ? new Date(r.expires_at).getTime() : null,
            revokedAtMs: r.revoked_at ? new Date(r.revoked_at).getTime() : null,
            revokedByWallet: r.revoked_by_wallet,
            createdAtMs: new Date(r.created_at).getTime(),
          }),
        );
      }
    } else {
      const sorted = Array.from(this.memDynamicPromoCodes.values()).sort(
        (a, b) => b.createdAtMs - a.createdAtMs,
      );
      for (const r of sorted) {
        seen.add(r.codeHash);
        results.push(this.toDynamicDTO(r));
      }
    }

    for (const envPromo of this.promoCodes) {
      if (seen.has(envPromo.codeHash)) continue;
      const used = await this.getEnvPromoUsedCount(envPromo.codeHash);
      results.push({
        codeHash: envPromo.codeHash,
        promoLabel: envPromo.label,
        maxUses: envPromo.maxUses,
        usedCount: used,
        remaining: Math.max(0, envPromo.maxUses - used),
        note: "Configured via server environment variable",
        createdByWallet: "env",
        expiresAt: null,
        revokedAt: null,
        revokedByWallet: null,
        createdAt: new Date(0).toISOString(),
        status: used >= envPromo.maxUses ? "EXHAUSTED" : "ACTIVE",
        source: "env",
      });
    }

    return results;
  }

  async hasActivePromoCodes(): Promise<boolean> {
    if (this.isMainnet) return false;
    const nowMs = Date.now();
    if (this.promoAvailabilityCache && this.promoAvailabilityCache.expiresAtMs > nowMs) {
      return this.promoAvailabilityCache.value;
    }

    let active = false;
    if (this.promoCodes.length > 0) {
      for (const p of this.promoCodes) {
        const used = await this.getEnvPromoUsedCount(p.codeHash);
        if (used < p.maxUses) {
          active = true;
          break;
        }
      }
    }

    if (!active) {
      const pool = this.getPool();
      if (pool) {
        const res = await pool.query<{ exists: boolean }>(
          `
          SELECT EXISTS (
            SELECT 1
            FROM sealpack_promo_codes
            WHERE revoked_at IS NULL
              AND (expires_at IS NULL OR expires_at > NOW())
              AND used_count < max_uses
          ) AS exists
          `,
        );
        active = Boolean(res.rows[0]?.exists);
      } else {
        for (const rec of this.memDynamicPromoCodes.values()) {
          if (computePromoStatus(rec) === "ACTIVE") {
            active = true;
            break;
          }
        }
      }
    }

    this.promoAvailabilityCache = {
      value: active,
      expiresAtMs: nowMs + PROMO_AVAILABILITY_CACHE_MS,
    };
    return active;
  }

  async issuePromoSession(rawCode: string): Promise<{
    token: string;
    wallet: string;
    authMode: "promo";
    promoLabel: string;
    promoRemaining: number;
    promoMaxUses: number;
    expiresAt: string;
  }> {
    if (this.isMainnet) {
      throw new Error("Promo Pass is strictly disabled on Mainnet.");
    }

    const normalized = String(rawCode || "").trim().toUpperCase();
    if (!normalized) {
      throw new Error("Promo Pass code is required.");
    }

    const inputHash = sha256Hex(normalized);
    let matchedCodeHash: string | null = null;
    let matchedLabel = "";
    let matchedMaxUses = 0;
    let usedCount = 0;

    // 1. Check DB / dynamic promo codes first
    const dynamic = await this.findDynamicPromoByHash(inputHash);
    if (dynamic) {
      if (dynamic.revokedAtMs !== null) {
        throw new Error("This Promo Pass code has been revoked.");
      }
      if (dynamic.expiresAtMs !== null && dynamic.expiresAtMs <= Date.now()) {
        throw new Error("This Promo Pass code has expired.");
      }
      if (dynamic.usedCount >= dynamic.maxUses) {
        throw new PromoQuotaError("This Promo Pass code has reached its usage limit.");
      }
      matchedCodeHash = dynamic.codeHash;
      matchedLabel = dynamic.promoLabel;
      matchedMaxUses = dynamic.maxUses;
      usedCount = dynamic.usedCount;
    } else if (this.promoCodes.length > 0) {
      // 2. Fallback to static env TESTNET_PROMO_CODES using constant-time compare
      const inputBuf = Buffer.from(inputHash, "hex");
      let matchedEnv: PromoCodeConfig | null = null;
      for (const candidate of this.promoCodes) {
        const candidateBuf = Buffer.from(candidate.codeHash, "hex");
        if (inputBuf.length === candidateBuf.length && timingSafeEqual(inputBuf, candidateBuf)) {
          matchedEnv = candidate;
        }
      }
      if (matchedEnv) {
        const envUsed = await this.getEnvPromoUsedCount(matchedEnv.codeHash);
        if (envUsed >= matchedEnv.maxUses) {
          throw new PromoQuotaError("This Promo Pass code has reached its usage limit.");
        }
        matchedCodeHash = matchedEnv.codeHash;
        matchedLabel = matchedEnv.label;
        matchedMaxUses = matchedEnv.maxUses;
        usedCount = envUsed;
      }
    }

    if (!matchedCodeHash) {
      throw new Error("Invalid Promo Pass code.");
    }

    const sandboxWallet = `0x${randomBytes(20).toString("hex")}`;
    const token = randomBytes(32).toString("hex");
    const tokenHash = sha256Hex(token);
    const expiresAtMs = Date.now() + PROMO_SESSION_TTL_MS;
    const expiresAt = new Date(expiresAtMs).toISOString();

    const pool = this.getPool();
    if (pool) {
      await pool.query(
        `
        INSERT INTO sealpack_wallet_sessions (token_hash, wallet, auth_mode, promo_code_hash, promo_label, expires_at)
        VALUES ($1, $2, 'promo', $3, $4, $5::timestamptz)
        `,
        [tokenHash, sandboxWallet, matchedCodeHash, matchedLabel, expiresAt],
      );
    } else {
      this.memSessions.set(tokenHash, {
        tokenHash,
        wallet: sandboxWallet,
        authMode: "promo",
        promoCodeHash: matchedCodeHash,
        promoLabel: matchedLabel,
        expiresAtMs,
        revokedAtMs: null,
      });
    }

    return {
      token,
      wallet: sandboxWallet,
      authMode: "promo",
      promoLabel: matchedLabel,
      promoRemaining: Math.max(0, matchedMaxUses - usedCount),
      promoMaxUses: matchedMaxUses,
      expiresAt,
    };
  }

  async consumePromoQuota(
    codeHash: string | null | undefined,
    units = 1,
  ): Promise<{ remaining: number; maxUses: number }> {
    if (!codeHash) {
      throw new PromoQuotaError("Promo Pass code is no longer active.");
    }
    const cost = Math.max(1, Math.floor(units));

    // 1. Dynamic code path first
    const dynamic = await this.findDynamicPromoByHash(codeHash);
    if (dynamic) {
      if (dynamic.revokedAtMs !== null) {
        throw new PromoQuotaError("This Promo Pass code has been revoked.");
      }
      if (dynamic.expiresAtMs !== null && dynamic.expiresAtMs <= Date.now()) {
        throw new PromoQuotaError("This Promo Pass code has expired.");
      }
      const pool = this.getPool();
      if (pool) {
        const res = await pool.query<{ used_count: number; max_uses: number }>(
          `
          UPDATE sealpack_promo_codes
          SET used_count = used_count + $2,
              updated_at = NOW()
          WHERE code_hash = $1
            AND revoked_at IS NULL
            AND (expires_at IS NULL OR expires_at > NOW())
            AND used_count + $2 <= max_uses
          RETURNING used_count, max_uses
          `,
          [codeHash, cost],
        );
        if (res.rows.length === 0) {
          this.invalidatePromoCache();
          throw new PromoQuotaError("Promo Pass quota exhausted or revoked. Connect a real wallet to continue.");
        }
        const used = Number(res.rows[0].used_count);
        const max = Number(res.rows[0].max_uses);
        if (used >= max) this.invalidatePromoCache();
        return { remaining: Math.max(0, max - used), maxUses: max };
      }

      if (dynamic.usedCount + cost > dynamic.maxUses) {
        this.invalidatePromoCache();
        throw new PromoQuotaError("Promo Pass quota exhausted. Connect a real wallet to continue.");
      }
      dynamic.usedCount += cost;
      if (dynamic.usedCount >= dynamic.maxUses) this.invalidatePromoCache();
      return {
        remaining: Math.max(0, dynamic.maxUses - dynamic.usedCount),
        maxUses: dynamic.maxUses,
      };
    }

    // 2. Fallback to env TESTNET_PROMO_CODES
    const matched = this.findEnvPromoByHash(codeHash);
    if (!matched) {
      throw new PromoQuotaError("Promo Pass code is no longer active.");
    }
    if (cost > matched.maxUses) {
      throw new PromoQuotaError(
        `Requested ${cost} demo action(s) exceeds Promo Pass max quota (${matched.maxUses}).`,
      );
    }

    const pool = this.getPool();
    if (pool) {
      const res = await pool.query<{ used_count: number }>(
        `
        INSERT INTO sealpack_promo_code_usage (code_hash, promo_label, used_count, updated_at)
        VALUES ($1, $2, $3, NOW())
        ON CONFLICT (code_hash) DO UPDATE
          SET used_count = sealpack_promo_code_usage.used_count + $3,
              updated_at = NOW()
          WHERE sealpack_promo_code_usage.used_count + $3 <= $4
        RETURNING used_count
        `,
        [matched.codeHash, matched.label, cost, matched.maxUses],
      );
      if (res.rows.length === 0) {
        this.invalidatePromoCache();
        throw new PromoQuotaError("Promo Pass quota exhausted. Connect a real wallet to continue.");
      }
      const used = Number(res.rows[0].used_count);
      if (used >= matched.maxUses) this.invalidatePromoCache();
      return {
        remaining: Math.max(0, matched.maxUses - used),
        maxUses: matched.maxUses,
      };
    }

    const current = this.memPromoUsage.get(matched.codeHash) ?? 0;
    if (current + cost > matched.maxUses) {
      this.invalidatePromoCache();
      throw new PromoQuotaError("Promo Pass quota exhausted. Connect a real wallet to continue.");
    }
    const updated = current + cost;
    this.memPromoUsage.set(matched.codeHash, updated);
    if (updated >= matched.maxUses) this.invalidatePromoCache();
    return {
      remaining: Math.max(0, matched.maxUses - updated),
      maxUses: matched.maxUses,
    };
  }

  async refundPromoQuota(
    codeHash: string | null | undefined,
    units = 1,
  ): Promise<void> {
    if (!codeHash) return;
    const refundUnits = Math.max(1, Math.floor(units));
    const dynamic = await this.findDynamicPromoByHash(codeHash);
    const pool = this.getPool();
    if (dynamic) {
      if (pool) {
        await pool.query(
          `
          UPDATE sealpack_promo_codes
          SET used_count = GREATEST(0, used_count - $2),
              updated_at = NOW()
          WHERE code_hash = $1
          `,
          [codeHash, refundUnits],
        );
      } else {
        dynamic.usedCount = Math.max(0, dynamic.usedCount - refundUnits);
      }
      this.invalidatePromoCache();
      return;
    }

    const matched = this.findEnvPromoByHash(codeHash);
    if (!matched) return;
    if (pool) {
      await pool.query(
        `
        UPDATE sealpack_promo_code_usage
        SET used_count = GREATEST(0, used_count - $2),
            updated_at = NOW()
        WHERE code_hash = $1
        `,
        [codeHash, refundUnits],
      );
    } else {
      const current = this.memPromoUsage.get(matched.codeHash) ?? 0;
      this.memPromoUsage.set(matched.codeHash, Math.max(0, current - refundUnits));
    }
    this.invalidatePromoCache();
  }

  private extractBearer(authHeader?: string): string | null {
    if (!authHeader) return null;
    const m = /^Bearer\s+([a-zA-Z0-9._-]+)$/i.exec(authHeader.trim());
    return m ? m[1] : null;
  }

  private async resolveActivePromoMetadata(codeHash: string | null): Promise<{
    promoLabel: string;
    promoRemaining: number;
    promoMaxUses: number;
  } | null> {
    if (!codeHash || this.isMainnet) return null;
    const dynamic = await this.findDynamicPromoByHash(codeHash);
    if (dynamic) {
      if (dynamic.revokedAtMs !== null) return null;
      if (dynamic.expiresAtMs !== null && dynamic.expiresAtMs <= Date.now()) return null;
      return {
        promoLabel: dynamic.promoLabel,
        promoRemaining: Math.max(0, dynamic.maxUses - dynamic.usedCount),
        promoMaxUses: dynamic.maxUses,
      };
    }
    const matchedEnv = this.findEnvPromoByHash(codeHash);
    if (!matchedEnv) return null;
    const used = await this.getEnvPromoUsedCount(matchedEnv.codeHash);
    return {
      promoLabel: matchedEnv.label,
      promoRemaining: Math.max(0, matchedEnv.maxUses - used),
      promoMaxUses: matchedEnv.maxUses,
    };
  }

  async verifyBearerSession(authHeader?: string): Promise<AuthSessionInfo | null> {
    const token = this.extractBearer(authHeader);
    if (!token) return null;
    const tokenHash = sha256Hex(token);
    const pool = this.getPool();

    if (pool) {
      const res = await pool.query<{
        wallet: string;
        auth_mode: string | null;
        promo_code_hash: string | null;
        promo_label: string | null;
        expires_at: Date;
      }>(
        `
        SELECT wallet, auth_mode, promo_code_hash, promo_label, expires_at
        FROM sealpack_wallet_sessions
        WHERE token_hash = $1
          AND revoked_at IS NULL
          AND expires_at > NOW()
        LIMIT 1
        `,
        [tokenHash],
      );
      const row = res.rows[0];
      if (!row) return null;
      const authMode = row.auth_mode === "promo" ? "promo" : "wallet";
      if (authMode === "promo") {
        const promoMeta = await this.resolveActivePromoMetadata(row.promo_code_hash);
        if (!promoMeta) return null;
        return {
          wallet: row.wallet,
          authMode: "promo",
          promoCodeHash: row.promo_code_hash,
          promoLabel: row.promo_label || promoMeta.promoLabel,
          promoRemaining: promoMeta.promoRemaining,
          promoMaxUses: promoMeta.promoMaxUses,
          expiresAt: new Date(row.expires_at).toISOString(),
        };
      }
      return {
        wallet: row.wallet,
        authMode: "wallet",
        promoCodeHash: null,
        promoLabel: null,
        promoRemaining: null,
        promoMaxUses: null,
        expiresAt: new Date(row.expires_at).toISOString(),
      };
    }

    const sess = this.memSessions.get(tokenHash);
    if (!sess || sess.revokedAtMs !== null || sess.expiresAtMs <= Date.now()) {
      return null;
    }
    if (sess.authMode === "promo") {
      const promoMeta = await this.resolveActivePromoMetadata(sess.promoCodeHash);
      if (!promoMeta) return null;
      return {
        wallet: sess.wallet,
        authMode: "promo",
        promoCodeHash: sess.promoCodeHash,
        promoLabel: sess.promoLabel || promoMeta.promoLabel,
        promoRemaining: promoMeta.promoRemaining,
        promoMaxUses: promoMeta.promoMaxUses,
        expiresAt: new Date(sess.expiresAtMs).toISOString(),
      };
    }
    return {
      wallet: sess.wallet,
      authMode: "wallet",
      promoCodeHash: null,
      promoLabel: null,
      promoRemaining: null,
      promoMaxUses: null,
      expiresAt: new Date(sess.expiresAtMs).toISOString(),
    };
  }

  async verifyBearerToken(authHeader?: string): Promise<string | null> {
    const session = await this.verifyBearerSession(authHeader);
    return session?.wallet ?? null;
  }

  async revokeToken(authHeader?: string): Promise<void> {
    const token = this.extractBearer(authHeader);
    if (!token) return;
    const tokenHash = sha256Hex(token);
    const pool = this.getPool();
    if (pool) {
      await pool.query(
        `UPDATE sealpack_wallet_sessions SET revoked_at = NOW() WHERE token_hash = $1`,
        [tokenHash],
      );
    } else {
      const sess = this.memSessions.get(tokenHash);
      if (sess) sess.revokedAtMs = Date.now();
    }
  }
}
