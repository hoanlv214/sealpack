import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";
import { verifyMessage } from "viem";
import { CONFIG, type PromoCodeConfig } from "../config.js";
import { sha256Hex } from "./poolEngine.js";

const NONCE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PROMO_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

export interface AuthSessionInfo {
  wallet: string;
  authMode: "wallet" | "promo";
  promoCodeHash: string | null;
  promoLabel: string | null;
  promoRemaining: number | null;
  promoMaxUses: number | null;
  expiresAt: string;
}

export class PromoQuotaError extends Error {
  readonly code = "PROMO_QUOTA_EXHAUSTED" as const;
  constructor(message: string) {
    super(message);
    this.name = "PromoQuotaError";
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
}

export class WalletAuthService {
  private memNonces = new Map<string, MemoryNonce>();
  private memSessions = new Map<string, MemorySession>();
  private memPromoUsage = new Map<string, number>();
  private readonly isMainnet: boolean;
  private readonly promoCodes: PromoCodeConfig[];

  constructor(
    private readonly getPool: () => Pool | null,
    private readonly chainId: number = CONFIG.arcChainId,
    options: WalletAuthOptions = {},
  ) {
    this.isMainnet = Boolean(options.isMainnet);
    this.promoCodes = options.promoCodes ? [...options.promoCodes] : [];
  }

  private normalizeWallet(wallet: string): `0x${string}` {
    const clean = String(wallet || "").trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(clean)) {
      throw new Error("Valid EVM wallet address (0x...) is required.");
    }
    return clean as `0x${string}`;
  }

  private buildSignInMessage(wallet: string, nonce: string, issuedAt: string): string {
    return [
      "SealPack Vault Sign-In",
      `Wallet: ${wallet.toLowerCase()}`,
      `Chain ID: ${this.chainId}`,
      `Nonce: ${nonce}`,
      `Issued At: ${issuedAt}`,
    ].join("\n");
  }

  private findPromoByHash(codeHash: string | null): PromoCodeConfig | null {
    if (!codeHash) return null;
    return this.promoCodes.find((c) => c.codeHash === codeHash) ?? null;
  }

  private async getPromoUsedCount(codeHash: string): Promise<number> {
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

  async issueNonce(walletInput: string): Promise<{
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
    const message = this.buildSignInMessage(walletLower, nonce, issuedAt);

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

    return { nonce, wallet: walletLower, message, expiresAt };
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

    const pool = this.getPool();
    let message: string | null = null;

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
      message = claimRes.rows[0]?.message ?? null;
    } else {
      const entry = this.memNonces.get(nonce);
      if (entry && entry.wallet === walletLower && entry.usedAtMs === null && entry.expiresAtMs > Date.now()) {
        entry.usedAtMs = Date.now();
        message = entry.message;
      }
    }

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
    if (this.promoCodes.length === 0) {
      throw new Error("Promo Pass is not configured on this server.");
    }

    const normalized = String(rawCode || "").trim().toUpperCase();
    if (!normalized) {
      throw new Error("Promo Pass code is required.");
    }

    const inputBuf = Buffer.from(sha256Hex(normalized), "hex");
    let matched: PromoCodeConfig | null = null;
    for (const candidate of this.promoCodes) {
      const candidateBuf = Buffer.from(candidate.codeHash, "hex");
      if (inputBuf.length === candidateBuf.length && timingSafeEqual(inputBuf, candidateBuf)) {
        matched = candidate;
      }
    }

    if (!matched) {
      throw new Error("Invalid Promo Pass code.");
    }

    const usedCount = await this.getPromoUsedCount(matched.codeHash);
    if (usedCount >= matched.maxUses) {
      throw new PromoQuotaError("This Promo Pass code has reached its usage limit.");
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
        [tokenHash, sandboxWallet, matched.codeHash, matched.label, expiresAt],
      );
    } else {
      this.memSessions.set(tokenHash, {
        tokenHash,
        wallet: sandboxWallet,
        authMode: "promo",
        promoCodeHash: matched.codeHash,
        promoLabel: matched.label,
        expiresAtMs,
        revokedAtMs: null,
      });
    }

    return {
      token,
      wallet: sandboxWallet,
      authMode: "promo",
      promoLabel: matched.label,
      promoRemaining: Math.max(0, matched.maxUses - usedCount),
      promoMaxUses: matched.maxUses,
      expiresAt,
    };
  }

  async consumePromoQuota(
    codeHash: string | null | undefined,
    units = 1,
  ): Promise<{ remaining: number; maxUses: number }> {
    const matched = this.findPromoByHash(codeHash ?? null);
    if (!matched) {
      throw new PromoQuotaError("Promo Pass code is no longer active.");
    }
    const cost = Math.max(1, Math.floor(units));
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
        throw new PromoQuotaError("Promo Pass quota exhausted. Connect a real wallet to continue.");
      }
      const used = Number(res.rows[0].used_count);
      return {
        remaining: Math.max(0, matched.maxUses - used),
        maxUses: matched.maxUses,
      };
    }

    const current = this.memPromoUsage.get(matched.codeHash) ?? 0;
    if (current + cost > matched.maxUses) {
      throw new PromoQuotaError("Promo Pass quota exhausted. Connect a real wallet to continue.");
    }
    const updated = current + cost;
    this.memPromoUsage.set(matched.codeHash, updated);
    return {
      remaining: Math.max(0, matched.maxUses - updated),
      maxUses: matched.maxUses,
    };
  }

  private extractBearer(authHeader?: string): string | null {
    if (!authHeader) return null;
    const m = /^Bearer\s+([a-zA-Z0-9._-]+)$/i.exec(authHeader.trim());
    return m ? m[1] : null;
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
        if (this.isMainnet) return null;
        const matched = this.findPromoByHash(row.promo_code_hash);
        if (!matched) return null;
        const used = await this.getPromoUsedCount(matched.codeHash);
        return {
          wallet: row.wallet,
          authMode: "promo",
          promoCodeHash: matched.codeHash,
          promoLabel: row.promo_label || matched.label,
          promoRemaining: Math.max(0, matched.maxUses - used),
          promoMaxUses: matched.maxUses,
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
      if (this.isMainnet) return null;
      const matched = this.findPromoByHash(sess.promoCodeHash);
      if (!matched) return null;
      const used = this.memPromoUsage.get(matched.codeHash) ?? 0;
      return {
        wallet: sess.wallet,
        authMode: "promo",
        promoCodeHash: matched.codeHash,
        promoLabel: sess.promoLabel || matched.label,
        promoRemaining: Math.max(0, matched.maxUses - used),
        promoMaxUses: matched.maxUses,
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
