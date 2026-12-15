import { randomBytes } from "node:crypto";
import {
  DefaultSealAdapter,
  DefaultWalrusReadAdapter,
  DefaultWalrusWriteAdapter,
  HttpAggregatorReadAdapter,
  KeypairAdapter,
  MAINNET_SEAL_COMMITTEE,
  RpcPublicationReader,
  addEncryptedEntryFromBytes,
  addEntryFromBytes,
  buildPublisherSealId,
  createCollection,
  createPublication,
  morseConfig,
  publishDirect,
  toPublicationId,
  toPublisherCapId,
  toSuiAddress,
} from "@arcadiasystems/morse-sdk";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { getNetworkConfig, type NetworkId, type NetworkRuntimeConfig } from "../config.js";
import { canonicalJson, sha256Hex, type WalrusSealAnchor } from "./poolEngine.js";

export interface MorseStatus {
  network: string;
  rpcUrl: string;
  rpcConnected: boolean;
  chainIdentifier: string | null;
  sdkVersion: string;
  morsePackageId: string;
  aggregatorUrl: string;
  suiExplorerUrl: string;
  publicationSlug: string;
  publicationId: string | null;
  publisherCapId: string | null;
  suiAddress: string | null;
  suiBalanceMist: string;
  walBalance: string;
  collections: string[];
  liveReady: boolean;
}

export const WALRUS_MAINNET_PUBLICATION_ID =
  "0x4f2e35dbf5cfad86f4be9b8135237a067a8be1b8eb8b1b0c743561f5acbcafdc";
export const WALRUS_TESTNET_PUBLICATION_ID =
  "0x8079f1410895dbda1362ae01ddd97527617d8e43144cd013e90c9b029d813286";

export interface WalrusProofVerifyContext {
  publicationId?: string | null;
  publicationSlug?: string | null;
  walrusUrl?: string | null;
  suiTxUrl?: string | null;
  blobId?: string | null;
  suiTxDigest?: string | null;
  network?: NetworkId | null;
}

/**
 * Returns true if an anchor comes from synthetic dev/test fixtures rather than a real Sui publication.
 */
export function isMockWalrusAnchor(ctx?: WalrusProofVerifyContext | null): boolean {
  if (!ctx) return false;
  const pub = (ctx.publicationId || "").trim();
  if (pub) {
    if (pub.toLowerCase() === "0xmockpub" || !/^0x[0-9a-fA-F]{64}$/.test(pub)) {
      return true;
    }
  }
  const blobId = (ctx.blobId || "").trim().toLowerCase();
  if (blobId.startsWith("blob-gate-") || blobId.startsWith("blob-mock-")) {
    return true;
  }
  const suiTxDigest = (ctx.suiTxDigest || "").trim().toLowerCase();
  if (suiTxDigest.startsWith("suitx-") || suiTxDigest.startsWith("sui-mock-")) {
    return true;
  }
  return false;
}

/**
 * Infers whether a Walrus/Morse anchor was written to Sui/Walrus Mainnet or Testnet.
 */
export function inferWalrusAnchorNetwork(
  ctx?: WalrusProofVerifyContext | null,
  fallback: NetworkId = "testnet",
): NetworkId {
  if (ctx?.network === "mainnet" || ctx?.network === "testnet") {
    return ctx.network;
  }
  const pubLower = (ctx?.publicationId || "").trim().toLowerCase();
  if (pubLower === WALRUS_MAINNET_PUBLICATION_ID) return "mainnet";
  if (pubLower === WALRUS_TESTNET_PUBLICATION_ID) return "testnet";

  const walrusUrl = (ctx?.walrusUrl || "").toLowerCase();
  if (walrusUrl.includes("walrus-mainnet")) return "mainnet";
  if (walrusUrl.includes("walrus-testnet")) return "testnet";

  const suiTxUrl = (ctx?.suiTxUrl || "").toLowerCase();
  if (suiTxUrl.includes("/mainnet/")) return "mainnet";
  if (suiTxUrl.includes("/testnet/")) return "testnet";

  const slug = (ctx?.publicationSlug || "").trim().toLowerCase();
  if (slug.includes("mainnet")) return "mainnet";
  if (slug === "sealpack-gacha-vault") return "testnet";

  return fallback;
}

export interface WalrusReadVerification {
  verified: boolean;
  source: string;
  walrusNetwork?: NetworkId;
  publicationId?: string | null;
  bytesLength: number;
  actualSha256: string | null;
  expectedSha256: string;
  sha256Match: boolean;
  encrypted: boolean;
  payload: unknown;
  cliVerifyCommand?: string;
}

export interface IMorseWalrusService {
  isConfigured?(): boolean;
  getStatus(): Promise<MorseStatus>;
  bootstrapPublication(): Promise<{
    publicationId: string;
    publisherCapId: string;
    collections: string[];
    txDigests: string[];
  }>;
  sealEntry(collection: string, entryName: string, payload: unknown): Promise<WalrusSealAnchor>;
  revealEntryDirect(collection: string, entryId: number, payload: unknown): Promise<WalrusSealAnchor>;
  publishPublicEntry(collection: string, entryName: string, payload: unknown): Promise<WalrusSealAnchor>;
  verifyEntryLive(
    collection: string,
    entryId: number | null,
    expectedSha256: string,
    context?: WalrusProofVerifyContext,
  ): Promise<WalrusReadVerification>;
}

function buildCliCmd(network: NetworkId, pubId: string, collection: string, entryId: number): string {
  const netFlag = network !== "testnet" ? ` --network ${network}` : "";
  return `morse${netFlag} entry read ${entryId} -P ${pubId} -C ${collection}`;
}

async function withWriteTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  const safeMs = Math.max(1_000, timeoutMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${safeMs}ms`)), safeMs);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export class MorseWalrusService implements IMorseWalrusService {
  private readonly netCfg: NetworkRuntimeConfig;
  private writeQueue: Promise<unknown> = Promise.resolve();
  private cachedPubId: string;
  private cachedCapId: string;
  private cachedCollections = new Set<string>();
  private verifyCache = new Map<string, { value: WalrusReadVerification; expiresAt: number }>();

  constructor(netCfg: NetworkRuntimeConfig = getNetworkConfig()) {
    this.netCfg = netCfg;
    this.cachedPubId = netCfg.morse.publicationId;
    this.cachedCapId = netCfg.morse.publisherCapId;
  }

  isConfigured(): boolean {
    return Boolean(this.netCfg.morse.privateKey && this.netCfg.morse.allowPublicAnchor);
  }

  private withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(fn, fn);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private resolveCfg() {
    const m = this.netCfg.morse;
    const sealKeyServers =
      m.network === "mainnet" && m.sealApiKey
        ? MAINNET_SEAL_COMMITTEE.map((s) => ({
            ...s,
            apiKeyName: m.sealApiKeyName || "X-API-Key",
            apiKey: m.sealApiKey,
          }))
        : undefined;
    const cfg = morseConfig({
      network: m.network,
      ...(sealKeyServers ? { sealKeyServers } : {}),
    });
    const rpcUrl = m.suiRpcUrl || cfg.rpcUrl;
    const aggregatorUrl = (m.aggregatorUrl || cfg.walrusEndpoints?.aggregator || "").replace(/\/$/, "");
    const suiExplorerUrl = m.suiExplorerUrl.replace(/\/$/, "");
    return { cfg, rpcUrl, aggregatorUrl, suiExplorerUrl };
  }

  private makeClient(rpcUrl: string): SuiGrpcClient {
    return new SuiGrpcClient({ network: this.netCfg.morse.network, baseUrl: rpcUrl });
  }

  private resolveCfgForNetwork(targetNetwork: NetworkId) {
    if (targetNetwork === this.netCfg.morse.network) {
      const { cfg, rpcUrl } = this.resolveCfg();
      return { cfg, rpcUrl };
    }
    const cfg = morseConfig({ network: targetNetwork });
    const envRpc =
      targetNetwork === "mainnet"
        ? process.env.MORSE_MAINNET_SUI_RPC_URL
        : process.env.MORSE_TESTNET_SUI_RPC_URL;
    const rpcUrl = (envRpc || "").trim() || cfg.rpcUrl;
    return { cfg, rpcUrl };
  }

  private makeClientForNetwork(network: NetworkId, rpcUrl: string): SuiGrpcClient {
    return new SuiGrpcClient({ network, baseUrl: rpcUrl });
  }

  private loadKeypair(): Ed25519Keypair | null {
    if (!this.netCfg.morse.privateKey) return null;
    try {
      return Ed25519Keypair.fromSecretKey(this.netCfg.morse.privateKey);
    } catch {
      return null;
    }
  }

  private async discoverIds(
    client: SuiGrpcClient,
    cfg: ReturnType<typeof morseConfig>,
    suiAddress: string,
  ): Promise<{ publicationId: string | null; publisherCapId: string | null; collections: string[] }> {
    const reader = RpcPublicationReader.fromMorseConfig(cfg, client);
    let pubId = this.cachedPubId || null;
    let capId = this.cachedCapId || null;
    let collections: string[] = [];

    if (!pubId) {
      const pubs = await reader.listPublicationsOwnedBy(toSuiAddress(suiAddress), { limit: 25 });
      for (const p of pubs.results) {
        const meta = await reader.getPublication(p.publicationId);
        if (meta.slug === this.netCfg.morse.publicationSlug) {
          pubId = p.publicationId;
          collections = (meta.collections || []).map((c) => c.name);
          break;
        }
      }
    }

    if (pubId) {
      if (collections.length === 0) {
        const meta = await reader.getPublication(toPublicationId(pubId)).catch(() => null);
        if (meta) collections = (meta.collections || []).map((c) => c.name);
      }
      if (!capId) {
        const caps = await reader.listPublisherCapsOwnedBy(toSuiAddress(suiAddress), { limit: 25 });
        const matched = caps.results.find((c) => c.publicationId === pubId);
        if (matched) capId = matched.id;
      }
    }

    if (pubId) this.cachedPubId = pubId;
    if (capId) this.cachedCapId = capId;
    for (const c of collections) this.cachedCollections.add(c);

    return { publicationId: pubId, publisherCapId: capId, collections };
  }

  async getStatus(): Promise<MorseStatus> {
    const { cfg, rpcUrl, aggregatorUrl, suiExplorerUrl } = this.resolveCfg();
    const client = this.makeClient(rpcUrl);
    let rpcConnected = false;
    let chainIdentifier: string | null = null;
    try {
      const res = await client.getChainIdentifier();
      chainIdentifier = res?.chainIdentifier || null;
      rpcConnected = true;
    } catch {
      rpcConnected = false;
    }

    const keypair = this.loadKeypair();
    const suiAddress = keypair ? keypair.toSuiAddress() : null;
    let suiBalanceMist = "0";
    let walBalance = "0";
    let publicationId = this.cachedPubId || null;
    let publisherCapId = this.cachedCapId || null;
    let collections = Array.from(this.cachedCollections);

    if (keypair && suiAddress && rpcConnected) {
      try {
        const sRes = await client.getBalance({ owner: suiAddress });
        suiBalanceMist = String(sRes?.balance?.balance ?? "0");
      } catch {
        suiBalanceMist = "0";
      }
      try {
        const listRes = await client.listBalances({ owner: suiAddress });
        const walEntry = (listRes?.balances || []).find((b) =>
          String(b.coinType || "").toLowerCase().endsWith("::wal::wal"),
        );
        if (walEntry) walBalance = String(walEntry.balance ?? "0");
      } catch {
        walBalance = "0";
      }
      try {
        const disc = await this.discoverIds(client, cfg, suiAddress);
        publicationId = disc.publicationId;
        publisherCapId = disc.publisherCapId;
        collections = disc.collections;
      } catch {
        // Ignore discovery hiccup
      }
    }

    const hasSui = BigInt(suiBalanceMist || "0") > 0n;
    const hasWal = BigInt(walBalance || "0") > 0n;
    const liveReady = Boolean(rpcConnected && keypair && publicationId && publisherCapId && hasSui && hasWal);

    return {
      network: this.netCfg.morse.network,
      rpcUrl,
      rpcConnected,
      chainIdentifier,
      sdkVersion: "0.11.0",
      morsePackageId: cfg.packageId,
      aggregatorUrl,
      suiExplorerUrl,
      publicationSlug: this.netCfg.morse.publicationSlug,
      publicationId,
      publisherCapId,
      suiAddress,
      suiBalanceMist,
      walBalance,
      collections,
      liveReady,
    };
  }

  async bootstrapPublication(): Promise<{
    publicationId: string;
    publisherCapId: string;
    collections: string[];
    txDigests: string[];
  }> {
    return this.withWriteLock(async () => {
      if (!this.netCfg.morse.privateKey) {
        throw new Error(`MORSE private key is required to bootstrap SealPack (${this.netCfg.id}) Morse publication.`);
      }
      const { cfg, rpcUrl } = this.resolveCfg();
      const client = this.makeClient(rpcUrl);
      const keypair = Ed25519Keypair.fromSecretKey(this.netCfg.morse.privateKey);
      const adapter = KeypairAdapter.fromSecretKey(this.netCfg.morse.privateKey, client);
      const suiAddress = keypair.toSuiAddress();
      const txDigests: string[] = [];

      const disc = await this.discoverIds(client, cfg, suiAddress);
      let pubId = disc.publicationId;
      let capId = disc.publisherCapId;
      const existing = new Set(disc.collections);

      if (!pubId) {
        const created = await createPublication(adapter, cfg, {
          name: "SealPack Provably Fair Gacha Vault",
          slug: this.netCfg.morse.publicationSlug,
        });
        pubId = created.publicationId;
        capId = created.publisherCapId;
        txDigests.push(created.digest);
      }

      if (!capId) {
        const reader = RpcPublicationReader.fromMorseConfig(cfg, client);
        const caps = await reader.listPublisherCapsOwnedBy(toSuiAddress(suiAddress), { limit: 25 });
        const match = caps.results.find((c) => c.publicationId === pubId);
        if (!match) {
          throw new Error(`No PublisherCap found on ${suiAddress} for publication ${pubId}`);
        }
        capId = match.id;
      }

      const required = [
        this.netCfg.morse.collections.packPools,
        this.netCfg.morse.collections.packPulls,
        this.netCfg.morse.collections.grailVaults,
      ];
      for (const colName of required) {
        if (!existing.has(colName)) {
          const res = await createCollection(adapter, cfg, {
            publicationId: toPublicationId(pubId),
            publisherCapId: toPublisherCapId(capId),
            name: colName,
            storageMode: "blob",
          });
          txDigests.push(res.digest);
          existing.add(colName);
        }
      }

      this.cachedPubId = pubId;
      this.cachedCapId = capId;
      required.forEach((c) => this.cachedCollections.add(c));

      return {
        publicationId: pubId,
        publisherCapId: capId,
        collections: Array.from(existing),
        txDigests,
      };
    });
  }

  private async ensureWriteReady() {
    const m = this.netCfg.morse;
    if (!m.allowPublicAnchor || !m.privateKey) {
      return null;
    }
    if (!this.cachedPubId || !this.cachedCapId) {
      const boot = await this.bootstrapPublication();
      this.cachedPubId = boot.publicationId;
      this.cachedCapId = boot.publisherCapId;
    }
    const { cfg, rpcUrl, aggregatorUrl, suiExplorerUrl } = this.resolveCfg();
    const client = this.makeClient(rpcUrl);
    const keypair = Ed25519Keypair.fromSecretKey(m.privateKey);
    const adapter = KeypairAdapter.fromSecretKey(m.privateKey, client);
    const walrusWriter = DefaultWalrusWriteAdapter.fromConfig(
      {
        network: m.network,
        suiClient: client,
        ...(m.uploadRelayUrl
          ? {
              uploadRelay: {
                host: m.uploadRelayUrl,
                sendTip: { max: m.uploadRelayMaxTipMist },
              },
            }
          : {}),
      },
      keypair,
    );
    return {
      cfg,
      client,
      keypair,
      adapter,
      walrusWriter,
      aggregatorUrl,
      suiExplorerUrl,
      publicationId: toPublicationId(this.cachedPubId),
      publisherCapId: toPublisherCapId(this.cachedCapId),
    };
  }

  async sealEntry(collection: string, entryName: string, payload: unknown): Promise<WalrusSealAnchor> {
    const serialized = canonicalJson(payload);
    const bytes = new TextEncoder().encode(serialized);
    const contentSha256 = sha256Hex(bytes);
    const now = new Date().toISOString();
    const m = this.netCfg.morse;

    return this.withWriteLock(async () => {
      try {
        const ctx = await this.ensureWriteReady();
        if (!ctx) throw new Error("Morse write disabled");

        const writeTimeoutMs = m.writeTimeoutMs || 25_000;
        const useEncryptedSeal = m.network === "testnet" || Boolean(m.sealApiKey);
        if (useEncryptedSeal) {
          const seal = DefaultSealAdapter.fromMorseConfig(ctx.cfg, {}, ctx.client);
          const nonce = new Uint8Array(randomBytes(16));
          const sealId = buildPublisherSealId(ctx.publicationId, nonce);
          const result = await withWriteTimeout(
            addEncryptedEntryFromBytes(ctx.adapter, ctx.cfg, {
              walrus: ctx.walrusWriter,
              seal,
              publicationId: ctx.publicationId,
              publisherCapId: ctx.publisherCapId,
              collectionName: collection,
              name: entryName.slice(0, 240),
              plaintext: bytes,
              contentType: "application/json",
              sealId,
              upload: { epochs: m.defaultEpochs, deletable: true },
            }),
            writeTimeoutMs,
            `Morse sealEntry(${entryName})`,
          );
          return {
            mode: "live_walrus_morse",
            publicationSlug: m.publicationSlug,
            publicationId: ctx.publicationId,
            collection,
            entryName,
            entryId: result.entryId,
            revisionId: result.revisionId,
            blobId: result.blobId,
            suiTxDigest: result.digest,
            suiTxUrl: `${ctx.suiExplorerUrl}/tx/${result.digest}`,
            walrusUrl: `${ctx.aggregatorUrl}/v1/blobs/${result.blobId}`,
            contentSha256,
            cliVerifyCommand: buildCliCmd(m.network, ctx.publicationId, collection, result.entryId),
            sealedAt: now,
          };
        }

        // Walrus Mainnet without commercial Seal API key: anchor public cryptographic SHA-256 commitment
        const commitmentBytes = new TextEncoder().encode(
          canonicalJson({
            commitVersion: 1,
            mode: "public_sha256_commitment",
            collection,
            entryName,
            contentSha256,
            sealedAt: now,
          }),
        );
        const result = await withWriteTimeout(
          addEntryFromBytes(ctx.adapter, ctx.cfg, {
            walrus: ctx.walrusWriter,
            publicationId: ctx.publicationId,
            publisherCapId: ctx.publisherCapId,
            collectionName: collection,
            name: entryName.slice(0, 240),
            bytes: commitmentBytes,
            contentType: "application/json",
            upload: { epochs: m.defaultEpochs, deletable: true },
          }),
          writeTimeoutMs,
          `Morse sealCommitment(${entryName})`,
        );
        return {
          mode: "live_walrus_morse",
          publicationSlug: m.publicationSlug,
          publicationId: ctx.publicationId,
          collection,
          entryName,
          entryId: result.entryId,
          revisionId: result.revisionId,
          blobId: result.blobId,
          suiTxDigest: result.digest,
          suiTxUrl: `${ctx.suiExplorerUrl}/tx/${result.digest}`,
          walrusUrl: `${ctx.aggregatorUrl}/v1/blobs/${result.blobId}`,
          contentSha256,
          cliVerifyCommand: buildCliCmd(m.network, ctx.publicationId, collection, result.entryId),
          sealedAt: now,
        };
      } catch (err) {
        console.warn(`[MorseWalrus:${m.network}] sealEntry fallback to local_staged:`, err instanceof Error ? err.message : err);
        return {
          mode: "local_staged",
          publicationSlug: m.publicationSlug,
          collection,
          entryName,
          entryId: null,
          revisionId: 0,
          contentSha256,
          sealedAt: now,
        };
      }
    });
  }

  async revealEntryDirect(collection: string, entryId: number, payload: unknown): Promise<WalrusSealAnchor> {
    const serialized = canonicalJson(payload);
    const bytes = new TextEncoder().encode(serialized);
    const contentSha256 = sha256Hex(bytes);
    const now = new Date().toISOString();
    const m = this.netCfg.morse;

    return this.withWriteLock(async () => {
      try {
        const ctx = await this.ensureWriteReady();
        if (!ctx) throw new Error("Morse write disabled");
        const writeTimeoutMs = m.writeTimeoutMs || 25_000;
        const upload = await withWriteTimeout(
          ctx.walrusWriter.uploadBlob(bytes, {
            epochs: m.defaultEpochs,
            deletable: true,
          }),
          writeTimeoutMs,
          `Morse uploadBlob(entry-${entryId})`,
        );
        const pubRes = await withWriteTimeout(
          publishDirect(ctx.adapter, ctx.cfg, {
            publicationId: ctx.publicationId,
            publisherCapId: ctx.publisherCapId,
            collectionName: collection,
            entryId,
            blobObjectId: upload.blobObjectId,
            contentType: "application/json",
          }),
          writeTimeoutMs,
          `Morse publishDirect(entry-${entryId})`,
        );
        return {
          mode: "live_walrus_morse",
          publicationSlug: m.publicationSlug,
          publicationId: ctx.publicationId,
          collection,
          entryName: `entry-${entryId}-reveal`,
          entryId,
          revisionId: pubRes.revisionId,
          blobId: upload.blobId,
          suiTxDigest: pubRes.digest,
          suiTxUrl: `${ctx.suiExplorerUrl}/tx/${pubRes.digest}`,
          walrusUrl: `${ctx.aggregatorUrl}/v1/blobs/${upload.blobId}`,
          contentSha256,
          cliVerifyCommand: buildCliCmd(m.network, ctx.publicationId, collection, entryId),
          sealedAt: now,
        };
      } catch (err) {
        console.warn(`[MorseWalrus:${m.network}] revealEntryDirect fallback:`, err instanceof Error ? err.message : err);
        return {
          mode: "local_staged",
          publicationSlug: m.publicationSlug,
          collection,
          entryName: `entry-${entryId}-reveal`,
          entryId,
          revisionId: 1,
          contentSha256,
          sealedAt: now,
        };
      }
    });
  }

  async publishPublicEntry(collection: string, entryName: string, payload: unknown): Promise<WalrusSealAnchor> {
    const serialized = canonicalJson(payload);
    const bytes = new TextEncoder().encode(serialized);
    const contentSha256 = sha256Hex(bytes);
    const now = new Date().toISOString();
    const m = this.netCfg.morse;

    return this.withWriteLock(async () => {
      try {
        const ctx = await this.ensureWriteReady();
        if (!ctx) throw new Error("Morse write disabled");
        const result = await withWriteTimeout(
          addEntryFromBytes(ctx.adapter, ctx.cfg, {
            walrus: ctx.walrusWriter,
            publicationId: ctx.publicationId,
            publisherCapId: ctx.publisherCapId,
            collectionName: collection,
            name: entryName.slice(0, 240),
            bytes,
            contentType: "application/json",
            upload: { epochs: m.defaultEpochs, deletable: true },
          }),
          m.writeTimeoutMs || 25_000,
          `Morse publishPublicEntry(${entryName})`,
        );
        return {
          mode: "live_walrus_morse",
          publicationSlug: m.publicationSlug,
          publicationId: ctx.publicationId,
          collection,
          entryName,
          entryId: result.entryId,
          revisionId: result.revisionId,
          blobId: result.blobId,
          suiTxDigest: result.digest,
          suiTxUrl: `${ctx.suiExplorerUrl}/tx/${result.digest}`,
          walrusUrl: `${ctx.aggregatorUrl}/v1/blobs/${result.blobId}`,
          contentSha256,
          cliVerifyCommand: buildCliCmd(m.network, ctx.publicationId, collection, result.entryId),
          sealedAt: now,
        };
      } catch (err) {
        console.warn(`[MorseWalrus:${m.network}] publishPublicEntry fallback:`, err instanceof Error ? err.message : err);
        return {
          mode: "local_staged",
          publicationSlug: m.publicationSlug,
          collection,
          entryName,
          entryId: null,
          revisionId: 0,
          contentSha256,
          sealedAt: now,
        };
      }
    });
  }

  async verifyEntryLive(
    collection: string,
    entryId: number | null,
    expectedSha256: string,
    context?: WalrusProofVerifyContext,
  ): Promise<WalrusReadVerification> {
    if (entryId === null || entryId < 0) {
      return {
        verified: false,
        source: "local_staged",
        bytesLength: 0,
        actualSha256: null,
        expectedSha256,
        sha256Match: false,
        encrypted: false,
        payload: null,
      };
    }

    if (isMockWalrusAnchor(context)) {
      return {
        verified: false,
        source: "mock_test_anchor",
        publicationId: context?.publicationId || null,
        bytesLength: 0,
        actualSha256: null,
        expectedSha256,
        sha256Match: false,
        encrypted: false,
        payload: null,
      };
    }

    const targetNetwork = inferWalrusAnchorNetwork(context, this.netCfg.morse.network);
    const { cfg, rpcUrl } = this.resolveCfgForNetwork(targetNetwork);
    const client = this.makeClientForNetwork(targetNetwork, rpcUrl);

    const rawExplicitPub = (context?.publicationId || "").trim();
    const explicitPubId = /^0x[0-9a-fA-F]{64}$/.test(rawExplicitPub) ? rawExplicitPub : "";
    let targetPubId = explicitPubId;

    if (!targetPubId) {
      if (targetNetwork === this.netCfg.morse.network) {
        if (!this.cachedPubId && this.netCfg.morse.privateKey) {
          const kp = this.loadKeypair();
          if (kp) await this.discoverIds(client, cfg, kp.toSuiAddress()).catch(() => {});
        }
        targetPubId = this.cachedPubId;
      } else {
        targetPubId =
          targetNetwork === "mainnet" ? WALRUS_MAINNET_PUBLICATION_ID : WALRUS_TESTNET_PUBLICATION_ID;
      }
    }

    if (!targetPubId) {
      return {
        verified: false,
        source: "publication_unavailable",
        walrusNetwork: targetNetwork,
        publicationId: null,
        bytesLength: 0,
        actualSha256: null,
        expectedSha256,
        sha256Match: false,
        encrypted: false,
        payload: null,
      };
    }

    const cacheKey = `${targetNetwork}:${targetPubId}:${collection}:${entryId}:${expectedSha256}`;
    const cached = this.verifyCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const publicationId = toPublicationId(targetPubId);
    const cliVerifyCommand = buildCliCmd(targetNetwork, publicationId, collection, entryId);
    const reader = RpcPublicationReader.fromMorseConfig(cfg, client);
    let entry: Awaited<ReturnType<typeof reader.getEntry>>;
    try {
      entry = await reader.getEntry(publicationId, collection, entryId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/entry not found|not found|does not exist/i.test(msg)) {
        return {
          verified: false,
          source: "entry_not_found",
          walrusNetwork: targetNetwork,
          publicationId,
          bytesLength: 0,
          actualSha256: null,
          expectedSha256,
          sha256Match: false,
          encrypted: false,
          payload: null,
          cliVerifyCommand,
        };
      }
      throw err;
    }

    const targetIdx = entry.publicHead ?? entry.draftHead;
    if (targetIdx === null || targetIdx === undefined) {
      throw new Error(`Entry ${entryId} has no revisions.`);
    }
    const rev = entry.revisions[targetIdx];
    if (rev.encrypted) {
      return {
        verified: false,
        source: "sui_metadata_only",
        walrusNetwork: targetNetwork,
        publicationId,
        bytesLength: 0,
        actualSha256: null,
        expectedSha256,
        sha256Match: false,
        encrypted: true,
        payload: null,
        cliVerifyCommand,
      };
    }

    // Prefer HTTP aggregator (single fast request, ~0.3-1s) with fallback to direct Walrus storage nodes (#14)
    let bytes: Uint8Array;
    let source = "walrus_aggregator";
    let aggTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const aggReader = HttpAggregatorReadAdapter.fromMorseConfig(cfg, client);
      bytes = await Promise.race([
        aggReader.readBlobRef(rev.blobRef),
        new Promise<never>((_, reject) => {
          aggTimer = setTimeout(() => reject(new Error("Walrus aggregator read timeout")), 5_000);
        }),
      ]);
    } catch {
      try {
        const directReader = DefaultWalrusReadAdapter.fromConfig({ network: targetNetwork, suiClient: client });
        bytes = await directReader.readBlobRef(rev.blobRef);
        source = "direct_storage_nodes";
      } catch {
        return {
          verified: false,
          source: "walrus_blob_unavailable",
          walrusNetwork: targetNetwork,
          publicationId,
          bytesLength: 0,
          actualSha256: null,
          expectedSha256,
          sha256Match: false,
          encrypted: false,
          payload: null,
          cliVerifyCommand,
        };
      }
    } finally {
      if (aggTimer !== undefined) clearTimeout(aggTimer);
    }

    const actualSha256 = sha256Hex(bytes);
    const sha256Match = actualSha256 === expectedSha256;
    let payload: unknown = null;
    try {
      payload = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      payload = null;
    }

    const result: WalrusReadVerification = {
      verified: sha256Match,
      source,
      walrusNetwork: targetNetwork,
      publicationId,
      bytesLength: bytes.byteLength,
      actualSha256,
      expectedSha256,
      sha256Match,
      encrypted: false,
      payload,
      cliVerifyCommand,
    };

    if (sha256Match) {
      if (this.verifyCache.size >= 300) {
        const oldestKey = this.verifyCache.keys().next().value;
        if (oldestKey) this.verifyCache.delete(oldestKey);
      }
      this.verifyCache.set(cacheKey, { value: result, expiresAt: Date.now() + 10 * 60_000 });
    }

    return result;
  }
}
