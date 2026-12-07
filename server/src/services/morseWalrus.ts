import { randomBytes } from "node:crypto";
import {
  DefaultSealAdapter,
  DefaultWalrusReadAdapter,
  DefaultWalrusWriteAdapter,
  HttpAggregatorReadAdapter,
  KeypairAdapter,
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
import { CONFIG } from "../config.js";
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

export interface WalrusReadVerification {
  verified: boolean;
  source: string;
  bytesLength: number;
  actualSha256: string | null;
  expectedSha256: string;
  sha256Match: boolean;
  encrypted: boolean;
  payload: unknown;
  cliVerifyCommand?: string;
}

export interface IMorseWalrusService {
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
  verifyEntryLive(collection: string, entryId: number | null, expectedSha256: string): Promise<WalrusReadVerification>;
}

function buildCliCmd(pubId: string, collection: string, entryId: number): string {
  const netFlag = CONFIG.morseNetwork !== "testnet" ? ` --network ${CONFIG.morseNetwork}` : "";
  return `morse${netFlag} entry read ${entryId} -P ${pubId} -C ${collection}`;
}

export class MorseWalrusService implements IMorseWalrusService {
  private writeQueue: Promise<unknown> = Promise.resolve();
  private cachedPubId: string = CONFIG.morsePublicationId;
  private cachedCapId: string = CONFIG.morsePublisherCapId;
  private cachedCollections = new Set<string>();

  private withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(fn, fn);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private resolveCfg() {
    const cfg = morseConfig({ network: CONFIG.morseNetwork });
    const rpcUrl = CONFIG.morseSuiRpcUrl || cfg.rpcUrl;
    const aggregatorUrl = (cfg.walrusEndpoints?.aggregator || "https://aggregator.walrus-testnet.walrus.space").replace(
      /\/$/,
      "",
    );
    const suiExplorerUrl = `https://suiscan.xyz/${CONFIG.morseNetwork === "mainnet" ? "mainnet" : "testnet"}`;
    return { cfg, rpcUrl, aggregatorUrl, suiExplorerUrl };
  }

  private makeClient(rpcUrl: string): SuiGrpcClient {
    return new SuiGrpcClient({ network: CONFIG.morseNetwork, baseUrl: rpcUrl });
  }

  private loadKeypair(): Ed25519Keypair | null {
    if (!CONFIG.morsePrivateKey) return null;
    try {
      return Ed25519Keypair.fromSecretKey(CONFIG.morsePrivateKey);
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
        if (meta.slug === CONFIG.morsePublicationSlug) {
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
      network: CONFIG.morseNetwork,
      rpcUrl,
      rpcConnected,
      chainIdentifier,
      sdkVersion: "0.11.0",
      morsePackageId: cfg.packageId,
      aggregatorUrl,
      suiExplorerUrl,
      publicationSlug: CONFIG.morsePublicationSlug,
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
      if (!CONFIG.morsePrivateKey) {
        throw new Error("MORSE_PRIVATE_KEY is required to bootstrap SealPack Morse publication.");
      }
      const { cfg, rpcUrl } = this.resolveCfg();
      const client = this.makeClient(rpcUrl);
      const keypair = Ed25519Keypair.fromSecretKey(CONFIG.morsePrivateKey);
      const adapter = KeypairAdapter.fromSecretKey(CONFIG.morsePrivateKey, client);
      const suiAddress = keypair.toSuiAddress();
      const txDigests: string[] = [];

      const disc = await this.discoverIds(client, cfg, suiAddress);
      let pubId = disc.publicationId;
      let capId = disc.publisherCapId;
      const existing = new Set(disc.collections);

      if (!pubId) {
        const created = await createPublication(adapter, cfg, {
          name: "SealPack Provably Fair Gacha Vault",
          slug: CONFIG.morsePublicationSlug,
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
        CONFIG.morseCollections.packPools,
        CONFIG.morseCollections.packPulls,
        CONFIG.morseCollections.grailVaults,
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
    if (!CONFIG.morseAllowPublicAnchor || !CONFIG.morsePrivateKey) {
      return null;
    }
    if (!this.cachedPubId || !this.cachedCapId) {
      const boot = await this.bootstrapPublication();
      this.cachedPubId = boot.publicationId;
      this.cachedCapId = boot.publisherCapId;
    }
    const { cfg, rpcUrl, aggregatorUrl, suiExplorerUrl } = this.resolveCfg();
    const client = this.makeClient(rpcUrl);
    const keypair = Ed25519Keypair.fromSecretKey(CONFIG.morsePrivateKey);
    const adapter = KeypairAdapter.fromSecretKey(CONFIG.morsePrivateKey, client);
    const walrusWriter = DefaultWalrusWriteAdapter.fromConfig(
      { network: CONFIG.morseNetwork, suiClient: client },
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

    return this.withWriteLock(async () => {
      try {
        const ctx = await this.ensureWriteReady();
        if (!ctx) throw new Error("Morse write disabled");
        const seal = DefaultSealAdapter.fromMorseConfig(ctx.cfg, {}, ctx.client);
        const nonce = new Uint8Array(randomBytes(16));
        const sealId = buildPublisherSealId(ctx.publicationId, nonce);
        const result = await addEncryptedEntryFromBytes(ctx.adapter, ctx.cfg, {
          walrus: ctx.walrusWriter,
          seal,
          publicationId: ctx.publicationId,
          publisherCapId: ctx.publisherCapId,
          collectionName: collection,
          name: entryName.slice(0, 240),
          plaintext: bytes,
          contentType: "application/json",
          sealId,
          upload: { epochs: CONFIG.morseDefaultEpochs, deletable: true },
        });
        return {
          mode: "live_walrus_morse",
          publicationSlug: CONFIG.morsePublicationSlug,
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
          cliVerifyCommand: buildCliCmd(ctx.publicationId, collection, result.entryId),
          sealedAt: now,
        };
      } catch (err) {
        console.warn("[MorseWalrus] sealEntry fallback to local_staged:", err instanceof Error ? err.message : err);
        return {
          mode: "local_staged",
          publicationSlug: CONFIG.morsePublicationSlug,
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

    return this.withWriteLock(async () => {
      try {
        const ctx = await this.ensureWriteReady();
        if (!ctx) throw new Error("Morse write disabled");
        const upload = await ctx.walrusWriter.uploadBlob(bytes, {
          epochs: CONFIG.morseDefaultEpochs,
          deletable: true,
        });
        const pubRes = await publishDirect(ctx.adapter, ctx.cfg, {
          publicationId: ctx.publicationId,
          publisherCapId: ctx.publisherCapId,
          collectionName: collection,
          entryId,
          blobObjectId: upload.blobObjectId,
          contentType: "application/json",
        });
        return {
          mode: "live_walrus_morse",
          publicationSlug: CONFIG.morsePublicationSlug,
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
          cliVerifyCommand: buildCliCmd(ctx.publicationId, collection, entryId),
          sealedAt: now,
        };
      } catch (err) {
        console.warn("[MorseWalrus] revealEntryDirect fallback:", err instanceof Error ? err.message : err);
        return {
          mode: "local_staged",
          publicationSlug: CONFIG.morsePublicationSlug,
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

    return this.withWriteLock(async () => {
      try {
        const ctx = await this.ensureWriteReady();
        if (!ctx) throw new Error("Morse write disabled");
        const result = await addEntryFromBytes(ctx.adapter, ctx.cfg, {
          walrus: ctx.walrusWriter,
          publicationId: ctx.publicationId,
          publisherCapId: ctx.publisherCapId,
          collectionName: collection,
          name: entryName.slice(0, 240),
          bytes,
          contentType: "application/json",
          upload: { epochs: CONFIG.morseDefaultEpochs, deletable: true },
        });
        return {
          mode: "live_walrus_morse",
          publicationSlug: CONFIG.morsePublicationSlug,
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
          cliVerifyCommand: buildCliCmd(ctx.publicationId, collection, result.entryId),
          sealedAt: now,
        };
      } catch (err) {
        console.warn("[MorseWalrus] publishPublicEntry fallback:", err instanceof Error ? err.message : err);
        return {
          mode: "local_staged",
          publicationSlug: CONFIG.morsePublicationSlug,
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

    const { cfg, rpcUrl } = this.resolveCfg();
    const client = this.makeClient(rpcUrl);
    if (!this.cachedPubId && CONFIG.morsePrivateKey) {
      const kp = this.loadKeypair();
      if (kp) await this.discoverIds(client, cfg, kp.toSuiAddress()).catch(() => {});
    }
    if (!this.cachedPubId) {
      return {
        verified: false,
        source: "publication_unavailable",
        bytesLength: 0,
        actualSha256: null,
        expectedSha256,
        sha256Match: false,
        encrypted: false,
        payload: null,
      };
    }

    const publicationId = toPublicationId(this.cachedPubId);
    const reader = RpcPublicationReader.fromMorseConfig(cfg, client);
    const entry = await reader.getEntry(publicationId, collection, entryId);
    const targetIdx = entry.publicHead ?? entry.draftHead;
    if (targetIdx === null || targetIdx === undefined) {
      throw new Error(`Entry ${entryId} has no revisions.`);
    }
    const rev = entry.revisions[targetIdx];
    if (rev.encrypted) {
      return {
        verified: false,
        source: "sui_metadata_only",
        bytesLength: 0,
        actualSha256: null,
        expectedSha256,
        sha256Match: false,
        encrypted: true,
        payload: null,
        cliVerifyCommand: buildCliCmd(publicationId, collection, entryId),
      };
    }

    let bytes: Uint8Array;
    let source = "direct_storage_nodes";
    try {
      const directReader = DefaultWalrusReadAdapter.fromConfig({ network: CONFIG.morseNetwork, suiClient: client });
      bytes = await directReader.readBlobRef(rev.blobRef);
    } catch {
      const aggReader = HttpAggregatorReadAdapter.fromMorseConfig(cfg, client);
      bytes = await aggReader.readBlobRef(rev.blobRef);
      source = "walrus_aggregator";
    }

    const actualSha256 = sha256Hex(bytes);
    const sha256Match = actualSha256 === expectedSha256;
    let payload: unknown = null;
    try {
      payload = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      payload = null;
    }

    return {
      verified: sha256Match,
      source,
      bytesLength: bytes.byteLength,
      actualSha256,
      expectedSha256,
      sha256Match,
      encrypted: false,
      payload,
      cliVerifyCommand: buildCliCmd(publicationId, collection, entryId),
    };
  }
}
