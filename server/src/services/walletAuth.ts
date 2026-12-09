import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { verifyMessage } from "viem";
import { CONFIG } from "../config.js";
import { sha256Hex } from "./poolEngine.js";

const NONCE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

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
  expiresAtMs: number;
  revokedAtMs: number | null;
}

export class WalletAuthService {
  private memNonces = new Map<string, MemoryNonce>();
  private memSessions = new Map<string, MemorySession>();

  constructor(
    private readonly getPool: () => Pool | null,
    private readonly chainId: number = CONFIG.arcChainId,
  ) {}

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
        INSERT INTO sealpack_wallet_sessions (token_hash, wallet, expires_at)
        VALUES ($1, $2, $3::timestamptz)
        `,
        [tokenHash, walletLower, expiresAt],
      );
    } else {
      this.memSessions.set(tokenHash, {
        tokenHash,
        wallet: walletLower,
        expiresAtMs,
        revokedAtMs: null,
      });
    }

    return { token, wallet: walletLower, expiresAt };
  }

  private extractBearer(authHeader?: string): string | null {
    if (!authHeader) return null;
    const m = /^Bearer\s+([a-zA-Z0-9._-]+)$/i.exec(authHeader.trim());
    return m ? m[1] : null;
  }

  async verifyBearerToken(authHeader?: string): Promise<string | null> {
    const token = this.extractBearer(authHeader);
    if (!token) return null;
    const tokenHash = sha256Hex(token);
    const pool = this.getPool();
    if (pool) {
      const res = await pool.query<{ wallet: string }>(
        `
        SELECT wallet
        FROM sealpack_wallet_sessions
        WHERE token_hash = $1
          AND revoked_at IS NULL
          AND expires_at > NOW()
        LIMIT 1
        `,
        [tokenHash],
      );
      return res.rows[0]?.wallet ?? null;
    }
    const sess = this.memSessions.get(tokenHash);
    if (!sess || sess.revokedAtMs !== null || sess.expiresAtMs <= Date.now()) {
      return null;
    }
    return sess.wallet;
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
