import { createHash } from "node:crypto";
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  defineChain,
  encodeFunctionData,
  fallback,
  formatUnits,
  http,
  keccak256,
  parseAbi,
  parseUnits,
  stringToBytes,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import { resolveOnchainMachineId } from "../catalog/registry.js";
import { SEALPACK_VAULT_ROUTER_ABI } from "../contracts/SealPackVaultRouterArtifact.js";

function normalizeBytes32(raw?: string): `0x${string}` {
  const clean = String(raw || "").trim().replace(/^0x/i, "");
  if (/^[0-9a-fA-F]{64}$/.test(clean)) {
    return `0x${clean.toLowerCase()}`;
  }
  return keccak256(stringToBytes(raw || "sealpack"));
}

const ERC20_ABI = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function transfer(address to, uint256 value) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

export function buildArcChain(netCfg: NetworkRuntimeConfig) {
  return defineChain({
    id: netCfg.arc.chainId,
    name: netCfg.arc.chainName,
    nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
    rpcUrls: {
      default: { http: netCfg.arc.rpcUrls },
    },
    blockExplorers: {
      default: { name: "ArcScan", url: netCfg.arc.explorerUrl },
    },
  });
}

export const arcTestnetChain = buildArcChain(getNetworkConfig("testnet"));

export const VAULT_ORDER_KIND = {
  PACK_OPEN: 0,
  GRAIL_VAULT: 1,
  BATTLE_CREATE: 2,
  BATTLE_JOIN: 3,
  GIFT_PACK: 4,
} as const;

export const MACHINE_ID_TO_UINT8: Record<string, number> = {
  spark: 0,
  nova: 1,
  sovereign: 2,
};

export function resolveOnchainMachineIndex(machineId: string): number | undefined {
  const fromRegistry = resolveOnchainMachineId(machineId);
  if (fromRegistry !== undefined) return fromRegistry;
  return MACHINE_ID_TO_UINT8[machineId];
}

export interface VerifyInboundPaymentOptions {
  expectedKind?: number;
  expectedMachineId?: number;
  expectedPackCount?: number;
  expectedRecipient?: string;
  expectedRefId?: string;
  minRefundBufferSec?: number;
  /** When true, rejects overpayments in addition to underpayments (M3). */
  exactAmount?: boolean;
}

export interface ArcPaymentProof {
  payer: string;
  recipient: string;
  amountUsdc: number;
  txHash: string;
  blockNumber: number;
  blockHash: string;
  explorerUrl: string;
  sponsored: boolean;
  orderId?: `0x${string}`;
  orderKind?: number;
  orderMachineId?: number;
  orderPackCount?: number;
  orderRecipient?: string;
  refundAfter?: number;
  paymentRail?: "VAULT_ROUTER" | "DIRECT_TREASURY";
}

export interface ArcPayoutReceipt {
  txHash: string;
  explorerUrl: string;
  amountUsdc: number;
  recipient: string;
  blockNumber: number;
}

export interface ArcTreasuryInfo {
  chainId: number;
  chainName: string;
  usdcAddress: string;
  explorerUrl: string;
  faucetUrl: string;
  treasuryAddress: string;
  treasuryBalanceUsdc: number;
  sponsoredDemoAvailable: boolean;
  vaultRouterAddress?: string | null;
  routerAvailableLiquidityUsdc?: number;
  routerLockedEscrowUsdc?: number;
  routerIsSolvent?: boolean;
}

export interface SignedUsdcTransfer {
  chainId: number;
  fromAddress: string;
  toAddress: string;
  amountUsdc: number;
  valueAtomic: string;
  nonce: number;
  txHash: `0x${string}`;
  txFingerprint: string;
  rawSignedTx: `0x${string}`;
  explorerUrl: string;
}

export class BroadcastAmbiguousError extends Error {
  readonly txHash: string;
  constructor(message: string, txHash: string) {
    super(message);
    this.name = "BroadcastAmbiguousError";
    this.txHash = txHash;
  }
}

function isReceiptNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String((err as { name?: unknown }).name || "") : "";
  const msg = err instanceof Error ? err.message : String(err);
  if (name === "TransactionReceiptNotFoundError") return true;
  // Explicitly reject transient network / HTTP / rate-limit errors
  if (/429|502|503|504|timeout|timed out|fetch failed|econn|network|socket/i.test(msg)) return false;
  return /TransactionReceiptNotFoundError|receipt.*could not be found|transaction receipt.*not found/i.test(msg);
}

export interface ArcReconciliationResult {
  outcome: "CONFIRMED" | "FAILED" | "UNKNOWN";
  txHash: string;
  blockNumber?: number;
  reason: string;
}

export interface IArcUsdcService {
  getTreasuryAddress?(): string;
  getVaultRouterAddress?(): string | null;
  getTreasuryInfo(): Promise<ArcTreasuryInfo>;
  verifyInboundPayment(
    txHash: string,
    minAmountUsdc: number,
    expectedPayer?: string,
    options?: VerifyInboundPaymentOptions,
  ): Promise<ArcPaymentProof>;
  getEscrowedOrderStatus?(orderId: `0x${string}`): Promise<{ status: number; refundAfter: number; payer: string }>;
  settleEscrowedOrder?(
    orderId: `0x${string}`,
    walrusRevealSha256: string,
    nonce?: number,
  ): Promise<{ txHash: string }>;
  relayerRefundOrder?(
    orderId: `0x${string}`,
    reason: string,
    nonce?: number,
  ): Promise<{ txHash: string }>;
  executeBuybackPayout(
    toAddress: string,
    amountUsdc: number,
    opts?: { payoutId?: string; walrusRevealSha256?: string; nonce?: number },
  ): Promise<ArcPayoutReceipt>;
  executeSponsoredDemoPayment(amountUsdc: number, nonce?: number): Promise<ArcPaymentProof>;
  getPendingNonce?(address?: string): Promise<number>;
  getConfirmedNonce?(address?: string): Promise<number>;
  prepareSignedBuybackTransfer?(params: {
    toAddress: string;
    amountUsdc: number;
    nonce: number;
    payoutId?: string;
    walrusRevealSha256?: string;
  }): Promise<SignedUsdcTransfer>;
  broadcastRawSignedTransaction?(rawSignedTx: `0x${string}`): Promise<{ txHash: `0x${string}` }>;
  waitForTransactionConfirmation?(txHash: string, timeoutMs?: number): Promise<ArcReconciliationResult>;
  reconcilePayoutTransaction?(params: {
    txHash: string;
    toAddress: string;
    valueAtomic: string;
    nonce?: number | null;
    fromAddress?: string | null;
    payoutId?: string | null;
  }): Promise<ArcReconciliationResult>;
}

export class ArcUsdcService implements IArcUsdcService {
  private readonly netCfg: NetworkRuntimeConfig;
  private readonly chain: ReturnType<typeof buildArcChain>;
  private publicClient;
  private readonly defaultPublicClient;
  private readonly pinnedPublicClient;

  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(netCfg: NetworkRuntimeConfig = getNetworkConfig()) {
    this.netCfg = netCfg;
    this.chain = buildArcChain(netCfg);
    this.publicClient = createPublicClient({
      chain: this.chain,
      pollingInterval: 300,
      transport: fallback(
        this.netCfg.arc.rpcUrls.map((url) => http(url, { timeout: 12_000, retryCount: 1 })),
      ),
    });
    this.defaultPublicClient = this.publicClient;
    this.pinnedPublicClient = createPublicClient({
      chain: this.chain,
      pollingInterval: 300,
      transport: fallback([http(this.netCfg.arc.rpcUrls[0], { timeout: 12_000, retryCount: 1 })]),
    });
  }

  private getPinnedReadClient() {
    // Use the single-node pinned client in production (prevents multi-RPC lag skew),
    // while honoring test stubs that replace this.publicClient.
    return this.publicClient !== this.defaultPublicClient ? this.publicClient : this.pinnedPublicClient;
  }

  private async broadcastUsdcTransfer(
    account: ReturnType<typeof privateKeyToAccount>,
    toAddress: `0x${string}`,
    rawValue: bigint,
    nonce?: number,
  ): Promise<{ txHash: `0x${string}`; blockNumber: number; blockHash: string }> {
    let lastError: unknown;
    for (const rpcUrl of this.netCfg.arc.rpcUrls) {
      const walletClient = createWalletClient({
        account,
        chain: this.chain,
        transport: http(rpcUrl, { timeout: 25_000, retryCount: 1 }),
      });
      let txHash: `0x${string}`;
      try {
        txHash = await walletClient.writeContract({
          address: this.netCfg.arc.usdcAddress,
          abi: ERC20_ABI,
          functionName: "transfer",
          args: [toAddress, rawValue],
          ...(nonce !== undefined ? { nonce } : {}),
        });
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        // Only fail over to next RPC when broadcast itself failed / method unsupported
        if (/method not supported|does not exist|fetch failed|timeout|502|503|429|network/i.test(msg)) {
          console.warn(`[ArcUsdc:${this.netCfg.id}] Write RPC ${rpcUrl} failed (${msg}), trying next RPC...`);
          continue;
        }
        throw err;
      }

      // Tx already broadcast — wait on multi-RPC fallback publicClient so we never double-send!
      let receipt;
      try {
        receipt = await this.publicClient.waitForTransactionReceipt({
          hash: txHash,
          timeout: 45_000,
          pollingInterval: 300,
        });
      } catch (waitErr) {
        throw new BroadcastAmbiguousError(
          `Arc transaction ${txHash} broadcast but confirmation ambiguous: ${waitErr instanceof Error ? waitErr.message : String(waitErr)}`,
          txHash,
        );
      }
      if (receipt.status !== "success") {
        throw new BroadcastAmbiguousError(`Arc transaction ${txHash} failed on-chain.`, txHash);
      }
      return {
        txHash,
        blockNumber: Number(receipt.blockNumber),
        blockHash: receipt.blockHash,
      };
    }
    throw lastError instanceof Error ? lastError : new Error(`All ${this.netCfg.arc.chainName} RPCs failed to send raw transaction.`);
  }

  private withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(fn, fn);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private getTreasuryAccount() {
    const pk = this.netCfg.arc.treasuryPrivateKey;
    if (!pk) return null;
    const norm = (pk.startsWith("0x") ? pk : `0x${pk}`) as `0x${string}`;
    return privateKeyToAccount(norm);
  }

  getTreasuryAddress(): string {
    const acct = this.getTreasuryAccount();
    return acct ? acct.address : "0x0000000000000000000000000000000000000000";
  }

  getVaultRouterAddress(): `0x${string}` | null {
    const addr = String(this.netCfg.arc.vaultRouterContractAddress || "").trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) return null;
    return addr.toLowerCase() as `0x${string}`;
  }

  async getTreasuryInfo(): Promise<ArcTreasuryInfo> {
    const treasuryAddress = this.getTreasuryAddress();
    const vaultRouterAddress = this.getVaultRouterAddress();
    let balance = 0;
    if (treasuryAddress !== "0x0000000000000000000000000000000000000000") {
      try {
        const raw = await this.publicClient.readContract({
          address: this.netCfg.arc.usdcAddress,
          abi: ERC20_ABI,
          functionName: "balanceOf",
          args: [treasuryAddress as `0x${string}`],
        });
        balance = Number(formatUnits(raw, 6));
      } catch {
        balance = 0;
      }
    }

    let routerAvailableLiquidityUsdc: number | undefined;
    let routerLockedEscrowUsdc: number | undefined;
    let routerIsSolvent: boolean | undefined;
    if (vaultRouterAddress) {
      try {
        const [availRaw, lockedRaw, solvent] = await Promise.all([
          this.publicClient.readContract({
            address: vaultRouterAddress,
            abi: SEALPACK_VAULT_ROUTER_ABI,
            functionName: "availableLiquidityUsdc6",
          }),
          this.publicClient.readContract({
            address: vaultRouterAddress,
            abi: SEALPACK_VAULT_ROUTER_ABI,
            functionName: "lockedEscrowUsdc6",
          }),
          this.publicClient.readContract({
            address: vaultRouterAddress,
            abi: SEALPACK_VAULT_ROUTER_ABI,
            functionName: "isSolvent",
          }),
        ]);
        routerAvailableLiquidityUsdc = Math.round(Number(formatUnits(availRaw, 6)) * 10000) / 10000;
        routerLockedEscrowUsdc = Math.round(Number(formatUnits(lockedRaw, 6)) * 10000) / 10000;
        routerIsSolvent = Boolean(solvent);
      } catch {
        // Leave optional router telemetry undefined if RPC call fails
      }
    }

    return {
      chainId: this.netCfg.arc.chainId,
      chainName: this.netCfg.arc.chainName,
      usdcAddress: this.netCfg.arc.usdcAddress,
      explorerUrl: this.netCfg.arc.explorerUrl,
      faucetUrl: this.netCfg.arc.faucetUrl || "",
      treasuryAddress,
      treasuryBalanceUsdc: Math.round(balance * 10000) / 10000,
      sponsoredDemoAvailable: Boolean(!this.netCfg.isMainnet && this.getTreasuryAccount()) && balance >= 0.5,
      vaultRouterAddress,
      routerAvailableLiquidityUsdc,
      routerLockedEscrowUsdc,
      routerIsSolvent,
    };
  }

  async getEscrowedOrderStatus(
    orderId: `0x${string}`,
  ): Promise<{ status: number; refundAfter: number; payer: string }> {
    const routerAddr = this.getVaultRouterAddress();
    if (!routerAddr) {
      throw new Error("VaultRouter contract is not configured.");
    }
    const order = (await this.publicClient.readContract({
      address: routerAddr,
      abi: SEALPACK_VAULT_ROUTER_ABI,
      functionName: "getOrder",
      args: [orderId],
    })) as {
      payer: string;
      status: number | bigint;
      refundAfter: number | bigint;
    };
    return {
      payer: String(order.payer || ""),
      status: Number(order.status),
      refundAfter: Number(order.refundAfter),
    };
  }

  private assertValidBuybackAmount(amountUsdc: number): number {
    if (!Number.isFinite(amountUsdc)) {
      throw new Error("Buyback payout amount must be a finite number.");
    }
    const cleanAmount = Math.round(amountUsdc * 1_000_000) / 1_000_000;
    const cap = this.netCfg.arc.maxSingleBuybackUsdc;
    if (cleanAmount <= 0 || cleanAmount > cap) {
      throw new Error(`Buyback payout amount ${cleanAmount} USDC out of safe range (0 < amount <= ${cap}).`);
    }
    return cleanAmount;
  }

  async verifyInboundPayment(
    txHash: string,
    minAmountUsdc: number,
    expectedPayer?: string,
    options?: VerifyInboundPaymentOptions,
  ): Promise<ArcPaymentProof> {
    if (!Number.isFinite(minAmountUsdc) || minAmountUsdc <= 0) {
      throw new Error("Minimum required inbound payment amount must be a positive finite USDC value.");
    }
    const hash = txHash.trim() as `0x${string}`;
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) {
      throw new Error("Invalid Arc transaction hash format.");
    }
    const routerAddr = this.getVaultRouterAddress();
    if (this.netCfg.isMainnet && !routerAddr) {
      throw new Error(
        "Mainnet payments strictly require ARC_MAINNET_VAULT_ROUTER_CONTRACT escrow; direct unescrowed treasury transfers are disabled on Mainnet.",
      );
    }
    const treasury = this.getTreasuryAddress().toLowerCase();
    const minAtomic6 = parseUnits(Math.max(0, minAmountUsdc).toFixed(6), 6);
    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash,
      timeout: 30_000,
      pollingInterval: 300,
    });

    if (receipt.status !== "success") {
      throw new Error(`Arc transaction ${hash} reverted on-chain.`);
    }

    if (routerAddr) {
      let orderEscrowedCount = 0;
      let matchedAtomic6 = 0n;
      let matchedPayer: `0x${string}` = receipt.from;
      let matchedOrderId: `0x${string}` | undefined;
      let matchedKind: number | undefined;
      let matchedMachineId: number | undefined;
      let matchedPackCount: number | undefined;
      let matchedRefId: `0x${string}` | undefined;
      let matchedRefundAfter: number | undefined;
      const giftRecipientsByOrder = new Map<string, string>();

      for (const log of receipt.logs) {
        if (log.address.toLowerCase() !== routerAddr) continue;
        try {
          const decoded = decodeEventLog({
            abi: SEALPACK_VAULT_ROUTER_ABI,
            data: log.data,
            topics: log.topics,
          });
          if (decoded.eventName === "OrderEscrowed") {
            const args = decoded.args as {
              orderId: `0x${string}`;
              kind: number;
              payer: `0x${string}`;
              amountUsdc6: bigint;
              machineId: number;
              packCount: number;
              refId?: `0x${string}`;
              refundAfter: bigint;
            };
            orderEscrowedCount += 1;
            matchedAtomic6 = BigInt(args.amountUsdc6);
            matchedPayer = args.payer;
            matchedOrderId = args.orderId;
            matchedKind = Number(args.kind);
            matchedMachineId = Number(args.machineId);
            matchedPackCount = Number(args.packCount);
            matchedRefId = args.refId;
            matchedRefundAfter = Number(args.refundAfter);
          } else if (decoded.eventName === "GiftPackEscrowed") {
            const args = decoded.args as {
              orderId: `0x${string}`;
              recipient: `0x${string}`;
            };
            if (args.orderId && args.recipient) {
              giftRecipientsByOrder.set(String(args.orderId).toLowerCase(), String(args.recipient));
            }
          }
        } catch {
          // Ignore unrelated router events
        }
      }

      if (orderEscrowedCount !== 1 || matchedAtomic6 === 0n || !matchedOrderId) {
        throw new Error(
          orderEscrowedCount > 1
            ? `Arc transaction ${hash} emitted ${orderEscrowedCount} OrderEscrowed events; batched multi-order transactions are rejected.`
            : `Arc transaction ${hash} did not emit a valid SealPackVaultRouter OrderEscrowed event at ${routerAddr}.`,
        );
      }

      // Live on-chain order state check: prevents refund-then-redeem and multi-log spoofing (#1, #5)
      const onChainOrder = (await this.publicClient.readContract({
        address: routerAddr,
        abi: SEALPACK_VAULT_ROUTER_ABI,
        functionName: "getOrder",
        args: [matchedOrderId],
      })) as {
        payer: string;
        kind: number | bigint;
        status: number | bigint;
        machineId: number | bigint;
        packCount: number | bigint;
        amountUsdc6: bigint;
        refundAfter: bigint | number;
        refId?: string;
        recipient: string;
      };

      const orderStatus = Number(onChainOrder.status);
      if (orderStatus !== 1) {
        const statusName =
          orderStatus === 2 ? "SETTLED" : orderStatus === 3 ? "REFUNDED" : orderStatus === 0 ? "NONE" : String(orderStatus);
        throw new Error(
          `Arc VaultRouter order ${matchedOrderId} is not PENDING on-chain (status=${statusName}); already settled or refunded orders cannot be redeemed.`,
        );
      }

      const authoritativeAtomic6 = BigInt(onChainOrder.amountUsdc6 ?? matchedAtomic6);
      const authoritativeKind = Number(onChainOrder.kind ?? matchedKind);
      const authoritativeMachineId = Number(onChainOrder.machineId ?? matchedMachineId);
      const authoritativePackCount = Number(onChainOrder.packCount ?? matchedPackCount);
      const matchedAmount = Number(formatUnits(authoritativeAtomic6, 6));

      if (authoritativeAtomic6 < minAtomic6) {
        throw new Error(
          `Arc VaultRouter order ${matchedOrderId} escrowed ${matchedAmount.toFixed(6)} USDC, required ${minAmountUsdc.toFixed(6)} USDC.`,
        );
      }
      if (options?.exactAmount && authoritativeAtomic6 !== minAtomic6) {
        throw new Error(
          `Arc VaultRouter order ${matchedOrderId} escrowed ${matchedAmount.toFixed(6)} USDC, exact required ${minAmountUsdc.toFixed(6)} USDC (overpayment rejected).`,
        );
      }
      if (expectedPayer && matchedPayer.toLowerCase() !== expectedPayer.trim().toLowerCase()) {
        throw new Error(
          `Arc payment sender (${matchedPayer}) does not match claiming wallet (${expectedPayer}).`,
        );
      }
      if (onChainOrder.payer && onChainOrder.payer.toLowerCase() !== matchedPayer.toLowerCase()) {
        throw new Error(
          `Arc VaultRouter order ${matchedOrderId} on-chain payer mismatch (${onChainOrder.payer} vs ${matchedPayer}).`,
        );
      }
      if (options?.expectedKind !== undefined && authoritativeKind !== options.expectedKind) {
        throw new Error(
          `Arc VaultRouter order ${matchedOrderId} has kind=${authoritativeKind}, expected kind=${options.expectedKind}.`,
        );
      }
      if (options?.expectedMachineId !== undefined && authoritativeMachineId !== options.expectedMachineId) {
        throw new Error(
          `Arc VaultRouter order ${matchedOrderId} targets machineId=${authoritativeMachineId}, expected ${options.expectedMachineId}.`,
        );
      }
      if (options?.expectedPackCount !== undefined && authoritativePackCount !== options.expectedPackCount) {
        throw new Error(
          `Arc VaultRouter order ${matchedOrderId} has packCount=${authoritativePackCount}, expected ${options.expectedPackCount}.`,
        );
      }
      if (options?.expectedRefId) {
        const expectedRefHash = normalizeBytes32(options.expectedRefId).toLowerCase();
        const authoritativeRefId = String(onChainOrder.refId ?? matchedRefId ?? "").toLowerCase();
        if (!authoritativeRefId || authoritativeRefId !== expectedRefHash) {
          throw new Error(
            `Arc VaultRouter order ${matchedOrderId} refId (${authoritativeRefId || "none"}) does not match expected target (${expectedRefHash}).`,
          );
        }
      }

      const orderRefundAfter = Number(onChainOrder.refundAfter ?? matchedRefundAfter ?? 0);
      // H1: Default refund buffer is 50% of the contract's 3600s default escrowTimeout (1800s)
      const minBufferSec = options?.minRefundBufferSec ?? 1800;
      const nowSec = Math.floor(Date.now() / 1000);
      if (!Number.isFinite(orderRefundAfter) || orderRefundAfter <= nowSec + minBufferSec) {
        throw new Error(
          `Arc VaultRouter order ${matchedOrderId} is too close to or past its refund deadline (refundAfter=${orderRefundAfter}).`,
        );
      }

      const matchedGiftRecipient = giftRecipientsByOrder.get(matchedOrderId.toLowerCase());
      const effectiveRecipient =
        matchedGiftRecipient ||
        (onChainOrder.recipient && onChainOrder.recipient !== "0x0000000000000000000000000000000000000000"
          ? onChainOrder.recipient
          : undefined);
      if (options?.expectedRecipient) {
        if (!effectiveRecipient || effectiveRecipient.toLowerCase() !== options.expectedRecipient.trim().toLowerCase()) {
          throw new Error(
            `Arc VaultRouter gift order ${matchedOrderId} recipient (${effectiveRecipient || "none"}) does not match requested recipient (${options.expectedRecipient}).`,
          );
        }
      }

      return {
        payer: matchedPayer,
        recipient: routerAddr,
        amountUsdc: Math.round(matchedAmount * 1_000_000) / 1_000_000,
        txHash: hash,
        blockNumber: Number(receipt.blockNumber),
        blockHash: receipt.blockHash,
        explorerUrl: `${this.netCfg.arc.explorerUrl}/tx/${hash}`,
        sponsored: false,
        orderId: matchedOrderId,
        orderKind: authoritativeKind,
        orderMachineId: authoritativeMachineId,
        orderPackCount: authoritativePackCount,
        orderRecipient: effectiveRecipient,
        refundAfter: orderRefundAfter,
        paymentRail: "VAULT_ROUTER",
      };
    }

    let matchedAtomic6 = 0n;
    let matchedNativeAtomic18 = 0n;
    let matchedPayer: `0x${string}` | null = null;
    const expectedPayerLower = expectedPayer?.trim().toLowerCase();

    // 1. Check ERC-20 USDC Transfer logs to treasury (only sum transfers from a single consistent payer)
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== this.netCfg.arc.usdcAddress.toLowerCase()) continue;
      try {
        const decoded = decodeEventLog({
          abi: ERC20_ABI,
          data: log.data,
          topics: log.topics,
        });
        if (decoded.eventName === "Transfer" && decoded.args.to.toLowerCase() === treasury) {
          const fromLower = decoded.args.from.toLowerCase();
          if (expectedPayerLower && fromLower !== expectedPayerLower) continue;
          if (matchedPayer && matchedPayer.toLowerCase() !== fromLower) continue;
          matchedAtomic6 += BigInt(decoded.args.value);
          matchedPayer = decoded.args.from;
        }
      } catch {
        // Ignore non-Transfer logs
      }
    }

    // 2. Fallback: native Arc USDC transfer (18 decimals) directly to treasury
    if (matchedAtomic6 === 0n) {
      const tx = await this.publicClient.getTransaction({ hash });
      if (tx.to && tx.to.toLowerCase() === treasury && tx.value > 0n) {
        matchedNativeAtomic18 = tx.value;
        matchedPayer = tx.from;
      }
    }

    const finalPayer: `0x${string}` = matchedPayer ?? receipt.from;
    const minAtomic18 = parseUnits(Math.max(0, minAmountUsdc).toFixed(6), 18);
    const matchedAmount =
      matchedAtomic6 > 0n
        ? Number(formatUnits(matchedAtomic6, 6))
        : Number(formatUnits(matchedNativeAtomic18, 18));

    if (matchedAtomic6 > 0n ? matchedAtomic6 < minAtomic6 : matchedNativeAtomic18 < minAtomic18) {
      throw new Error(
        `Arc payment ${hash} delivered ${matchedAmount.toFixed(6)} USDC to treasury ${treasury}, required ${minAmountUsdc.toFixed(6)} USDC.`,
      );
    }
    if (
      options?.exactAmount &&
      (matchedAtomic6 > 0n ? matchedAtomic6 !== minAtomic6 : matchedNativeAtomic18 !== minAtomic18)
    ) {
      throw new Error(
        `Arc payment ${hash} delivered ${matchedAmount.toFixed(6)} USDC to treasury ${treasury}, exact required ${minAmountUsdc.toFixed(6)} USDC (overpayment rejected).`,
      );
    }

    if (expectedPayer && finalPayer.toLowerCase() !== expectedPayer.trim().toLowerCase()) {
      throw new Error(
        `Arc payment sender (${finalPayer}) does not match claiming wallet (${expectedPayer}).`,
      );
    }

    return {
      payer: finalPayer,
      recipient: this.getTreasuryAddress(),
      amountUsdc: Math.round(matchedAmount * 1_000_000) / 1_000_000,
      txHash: hash,
      blockNumber: Number(receipt.blockNumber),
      blockHash: receipt.blockHash,
      explorerUrl: `${this.netCfg.arc.explorerUrl}/tx/${hash}`,
      sponsored: false,
      paymentRail: "DIRECT_TREASURY",
    };
  }

  async settleEscrowedOrder(
    orderId: `0x${string}`,
    walrusRevealSha256: string,
    nonce?: number,
  ): Promise<{ txHash: string }> {
    const routerAddr = this.getVaultRouterAddress();
    if (!routerAddr) {
      throw new Error("VaultRouter contract is not configured.");
    }
    const account = this.getTreasuryAccount();
    if (!account) {
      throw new Error(`Relayer private key is not configured for ${this.netCfg.arc.chainName}.`);
    }
    const revealAnchor = normalizeBytes32(walrusRevealSha256);

    return this.withWriteLock(async () => {
      let lastError: unknown;
      for (const rpcUrl of this.netCfg.arc.rpcUrls) {
        const walletClient = createWalletClient({
          account,
          chain: this.chain,
          transport: http(rpcUrl, { timeout: 25_000, retryCount: 1 }),
        });
        let txHash: `0x${string}`;
        try {
          txHash = await walletClient.writeContract({
            address: routerAddr,
            abi: SEALPACK_VAULT_ROUTER_ABI,
            functionName: "settleOrder",
            args: [orderId, revealAnchor],
            ...(nonce !== undefined ? { nonce } : {}),
          });
        } catch (err) {
          lastError = err;
          const msg = err instanceof Error ? err.message : String(err);
          if (/method not supported|does not exist|fetch failed|timeout|502|503|429|network/i.test(msg)) {
            continue;
          }
          throw err;
        }
        let receipt;
        try {
          receipt = await this.publicClient.waitForTransactionReceipt({
            hash: txHash,
            timeout: 45_000,
            pollingInterval: 300,
          });
        } catch (waitErr) {
          throw new BroadcastAmbiguousError(
            `VaultRouter settleOrder tx ${txHash} broadcast but confirmation ambiguous: ${waitErr instanceof Error ? waitErr.message : String(waitErr)}`,
            txHash,
          );
        }
        if (receipt.status !== "success") {
          throw new BroadcastAmbiguousError(`VaultRouter settleOrder tx ${txHash} reverted.`, txHash);
        }
        return { txHash };
      }
      throw lastError instanceof Error ? lastError : new Error("Failed to settle escrowed order on-chain.");
    });
  }

  async relayerRefundOrder(
    orderId: `0x${string}`,
    reason: string,
    nonce?: number,
  ): Promise<{ txHash: string }> {
    const routerAddr = this.getVaultRouterAddress();
    if (!routerAddr) {
      throw new Error("VaultRouter contract is not configured.");
    }
    const account = this.getTreasuryAccount();
    if (!account) {
      throw new Error(`Relayer private key is not configured for ${this.netCfg.arc.chainName}.`);
    }

    return this.withWriteLock(async () => {
      let lastError: unknown;
      for (const rpcUrl of this.netCfg.arc.rpcUrls) {
        const walletClient = createWalletClient({
          account,
          chain: this.chain,
          transport: http(rpcUrl, { timeout: 25_000, retryCount: 1 }),
        });
        let txHash: `0x${string}`;
        try {
          txHash = await walletClient.writeContract({
            address: routerAddr,
            abi: SEALPACK_VAULT_ROUTER_ABI,
            functionName: "relayerRefund",
            args: [orderId, reason.slice(0, 120)],
            ...(nonce !== undefined ? { nonce } : {}),
          });
        } catch (err) {
          lastError = err;
          const msg = err instanceof Error ? err.message : String(err);
          if (/method not supported|does not exist|fetch failed|timeout|502|503|429|network/i.test(msg)) {
            continue;
          }
          throw err;
        }
        let receipt;
        try {
          receipt = await this.publicClient.waitForTransactionReceipt({
            hash: txHash,
            timeout: 45_000,
            pollingInterval: 300,
          });
        } catch (waitErr) {
          throw new BroadcastAmbiguousError(
            `VaultRouter relayerRefund tx ${txHash} broadcast but confirmation ambiguous: ${waitErr instanceof Error ? waitErr.message : String(waitErr)}`,
            txHash,
          );
        }
        if (receipt.status !== "success") {
          throw new BroadcastAmbiguousError(`VaultRouter relayerRefund tx ${txHash} reverted.`, txHash);
        }
        return { txHash };
      }
      throw lastError instanceof Error ? lastError : new Error("Failed to refund escrowed order on-chain.");
    });
  }

  async executeBuybackPayout(
    toAddress: string,
    amountUsdc: number,
    opts?: { payoutId?: string; walrusRevealSha256?: string; nonce?: number },
  ): Promise<ArcPayoutReceipt> {
    if (!/^0x[0-9a-fA-F]{40}$/.test(toAddress)) {
      throw new Error("Invalid recipient wallet address for buyback.");
    }
    const account = this.getTreasuryAccount();
    if (!account) {
      throw new Error(`Treasury private key is not configured for ${this.netCfg.arc.chainName} buyback.`);
    }
    const cleanAmount = this.assertValidBuybackAmount(amountUsdc);

    const routerAddr = this.getVaultRouterAddress();

    return this.withWriteLock(async () => {
      const rawValue = parseUnits(cleanAmount.toFixed(6), 6);
      if (routerAddr) {
        const cleanPayoutId = String(opts?.payoutId || "").trim();
        if (!cleanPayoutId) {
          throw new Error("Deterministic payoutId is required for VaultRouter executeBuyback replay protection.");
        }
        const pullIdHash = keccak256(stringToBytes(cleanPayoutId));
        const walrusAnchor = normalizeBytes32(opts?.walrusRevealSha256 || opts?.payoutId || "sealpack-buyback");
        let lastError: unknown;
        for (const rpcUrl of this.netCfg.arc.rpcUrls) {
          const walletClient = createWalletClient({
            account,
            chain: this.chain,
            transport: http(rpcUrl, { timeout: 25_000, retryCount: 1 }),
          });
          let txHash: `0x${string}`;
          try {
            txHash = await walletClient.writeContract({
              address: routerAddr,
              abi: SEALPACK_VAULT_ROUTER_ABI,
              functionName: "executeBuyback",
              args: [pullIdHash, toAddress as `0x${string}`, rawValue, walrusAnchor],
              ...(opts?.nonce !== undefined ? { nonce: opts.nonce } : {}),
            });
          } catch (err) {
            lastError = err;
            const msg = err instanceof Error ? err.message : String(err);
            if (/method not supported|does not exist|fetch failed|timeout|502|503|429|network/i.test(msg)) {
              continue;
            }
            throw err;
          }
          let receipt;
          try {
            receipt = await this.publicClient.waitForTransactionReceipt({
              hash: txHash,
              timeout: 45_000,
              pollingInterval: 300,
            });
          } catch (waitErr) {
            throw new BroadcastAmbiguousError(
              `VaultRouter executeBuyback tx ${txHash} broadcast but confirmation ambiguous: ${waitErr instanceof Error ? waitErr.message : String(waitErr)}`,
              txHash,
            );
          }
          if (receipt.status !== "success") {
            throw new BroadcastAmbiguousError(`VaultRouter executeBuyback tx ${txHash} reverted.`, txHash);
          }
          return {
            txHash,
            explorerUrl: `${this.netCfg.arc.explorerUrl}/tx/${txHash}`,
            amountUsdc: cleanAmount,
            recipient: toAddress,
            blockNumber: Number(receipt.blockNumber),
          };
        }
        throw lastError instanceof Error ? lastError : new Error("All Arc RPCs failed to send executeBuyback.");
      }

      const { txHash, blockNumber } = await this.broadcastUsdcTransfer(
        account,
        toAddress as `0x${string}`,
        rawValue,
        opts?.nonce,
      );
      return {
        txHash,
        explorerUrl: `${this.netCfg.arc.explorerUrl}/tx/${txHash}`,
        amountUsdc: cleanAmount,
        recipient: toAddress,
        blockNumber,
      };
    });
  }

  async executeSponsoredDemoPayment(amountUsdc: number, nonce?: number): Promise<ArcPaymentProof> {
    if (this.netCfg.isMainnet) {
      throw new Error("Sponsored demo execution is strictly disabled on Arc Mainnet.");
    }
    const account = this.getTreasuryAccount();
    if (!account) {
      throw new Error("Treasury private key not configured for sponsored testnet execution.");
    }
    const cleanAmount = Math.round(amountUsdc * 1_000_000) / 1_000_000;
    if (cleanAmount <= 0 || cleanAmount > 2.5) {
      throw new Error(`Sponsored testnet call capped at $2.50 USDC (requested $${cleanAmount}).`);
    }

    return this.withWriteLock(async () => {
      const rawValue = parseUnits(cleanAmount.toFixed(6), 6);
      const { txHash, blockNumber, blockHash } = await this.broadcastUsdcTransfer(
        account,
        account.address,
        rawValue,
        nonce,
      );
      return {
        payer: account.address,
        recipient: account.address,
        amountUsdc: cleanAmount,
        txHash,
        blockNumber,
        blockHash,
        explorerUrl: `${this.netCfg.arc.explorerUrl}/tx/${txHash}`,
        sponsored: true,
      };
    });
  }

  async getPendingNonce(address?: string): Promise<number> {
    const target = (address || this.getTreasuryAddress()) as `0x${string}`;
    if (!target || target === "0x0000000000000000000000000000000000000000") {
      return 0;
    }
    const count = await this.publicClient.getTransactionCount({
      address: target,
      blockTag: "pending",
    });
    return Number(count);
  }

  async getConfirmedNonce(address?: string): Promise<number> {
    const target = (address || this.getTreasuryAddress()) as `0x${string}`;
    if (!target || target === "0x0000000000000000000000000000000000000000") {
      return 0;
    }
    const count = await this.publicClient.getTransactionCount({
      address: target,
      blockTag: "latest",
    });
    return Number(count);
  }

  async prepareSignedBuybackTransfer(params: {
    toAddress: string;
    amountUsdc: number;
    nonce: number;
    payoutId?: string;
    walrusRevealSha256?: string;
  }): Promise<SignedUsdcTransfer> {
    if (!/^0x[0-9a-fA-F]{40}$/.test(params.toAddress)) {
      throw new Error("Invalid recipient wallet address for buyback.");
    }
    const account = this.getTreasuryAccount();
    if (!account) {
      throw new Error(`Treasury private key is not configured for ${this.netCfg.arc.chainName} buyback.`);
    }
    const cleanAmount = this.assertValidBuybackAmount(params.amountUsdc);

    const rawValue = parseUnits(cleanAmount.toFixed(6), 6);
    const routerAddr = this.getVaultRouterAddress();
    const targetContract = routerAddr ?? this.netCfg.arc.usdcAddress;
    if (routerAddr && !String(params.payoutId || "").trim()) {
      throw new Error("Deterministic payoutId is required for VaultRouter executeBuyback signing.");
    }
    const data = routerAddr
      ? encodeFunctionData({
          abi: SEALPACK_VAULT_ROUTER_ABI,
          functionName: "executeBuyback",
          args: [
            keccak256(stringToBytes(String(params.payoutId).trim())),
            params.toAddress as `0x${string}`,
            rawValue,
            normalizeBytes32(params.walrusRevealSha256 || params.payoutId || "sealpack-buyback"),
          ],
        })
      : encodeFunctionData({
          abi: ERC20_ABI,
          functionName: "transfer",
          args: [params.toAddress as `0x${string}`, rawValue],
        });

    const prepared = await this.publicClient.prepareTransactionRequest({
      account,
      to: targetContract,
      data,
      value: 0n,
      nonce: params.nonce,
      chain: this.chain,
    });

    const rawSignedTx = await account.signTransaction(prepared as Parameters<typeof account.signTransaction>[0]);
    const txHash = keccak256(rawSignedTx);
    const txFingerprint = createHash("sha256")
      .update(
        `${this.netCfg.arc.chainId}:${account.address.toLowerCase()}:${params.toAddress.toLowerCase()}:${rawValue.toString()}:${params.nonce}:${data}`,
      )
      .digest("hex");

    return {
      chainId: this.netCfg.arc.chainId,
      fromAddress: account.address.toLowerCase(),
      toAddress: params.toAddress.toLowerCase(),
      amountUsdc: cleanAmount,
      valueAtomic: rawValue.toString(),
      nonce: params.nonce,
      txHash,
      txFingerprint,
      rawSignedTx,
      explorerUrl: `${this.netCfg.arc.explorerUrl}/tx/${txHash}`,
    };
  }

  async broadcastRawSignedTransaction(rawSignedTx: `0x${string}`): Promise<{ txHash: `0x${string}` }> {
    const expectedHash = keccak256(rawSignedTx);
    let lastError: unknown;
    for (const rpcUrl of this.netCfg.arc.rpcUrls) {
      const client = createPublicClient({
        chain: this.chain,
        transport: http(rpcUrl, { timeout: 25_000, retryCount: 1 }),
      });
      try {
        const sentHash = await client.sendRawTransaction({ serializedTransaction: rawSignedTx });
        return { txHash: sentHash };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/already known|already imported|known transaction/i.test(msg)) {
          return { txHash: expectedHash };
        }
        lastError = err;
        if (/method not supported|does not exist|fetch failed|timeout|502|503|429|network/i.test(msg)) {
          console.warn(`[ArcUsdc] Raw broadcast RPC ${rpcUrl} failed (${msg}), trying next RPC...`);
          continue;
        }
        throw err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("All Arc RPCs failed to broadcast signed tx.");
  }

  async waitForTransactionConfirmation(txHash: string, timeoutMs = 45_000): Promise<ArcReconciliationResult> {
    const hash = txHash as `0x${string}`;
    try {
      const receipt = await this.publicClient.waitForTransactionReceipt({
        hash,
        timeout: timeoutMs,
        pollingInterval: 300,
      });
      if (receipt.status === "success") {
        return {
          outcome: "CONFIRMED",
          txHash: hash,
          blockNumber: Number(receipt.blockNumber),
          reason: "On-chain receipt confirmed success.",
        };
      }
      return {
        outcome: "FAILED",
        txHash: hash,
        blockNumber: Number(receipt.blockNumber),
        reason: `On-chain receipt reverted (status=${receipt.status}).`,
      };
    } catch (err) {
      // CRITICAL INVARIANT: RPC timeout / dropped connection MUST yield UNKNOWN, NEVER FAILED!
      return {
        outcome: "UNKNOWN",
        txHash: hash,
        reason: `Confirmation pending/ambiguous: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async reconcilePayoutTransaction(params: {
    txHash: string;
    toAddress: string;
    valueAtomic: string;
    nonce?: number | null;
    fromAddress?: string | null;
    payoutId?: string | null;
  }): Promise<ArcReconciliationResult> {
    const hash = params.txHash as `0x${string}`;
    const readClient = this.getPinnedReadClient();

    const inspectReceipt = (receipt: Awaited<ReturnType<typeof readClient.getTransactionReceipt>>): ArcReconciliationResult => {
      if (receipt.status === "reverted") {
        return {
          outcome: "FAILED",
          txHash: hash,
          blockNumber: Number(receipt.blockNumber),
          reason: "Transaction reverted on-chain.",
        };
      }
      if (receipt.status === "success") {
        const expectedTo = params.toAddress.toLowerCase();
        const expectedVal = BigInt(params.valueAtomic);
        let logMatched = false;
        for (const log of receipt.logs) {
          if (log.address.toLowerCase() !== this.netCfg.arc.usdcAddress.toLowerCase()) continue;
          try {
            const decoded = decodeEventLog({
              abi: ERC20_ABI,
              data: log.data,
              topics: log.topics,
            });
            if (
              decoded.eventName === "Transfer" &&
              decoded.args.to.toLowerCase() === expectedTo &&
              decoded.args.value === expectedVal
            ) {
              logMatched = true;
              break;
            }
          } catch {
            // ignore non-Transfer log
          }
        }
        return logMatched
          ? {
              outcome: "CONFIRMED",
              txHash: hash,
              blockNumber: Number(receipt.blockNumber),
              reason: "Receipt and ERC-20 Transfer log verified on-chain.",
            }
          : {
              outcome: "UNKNOWN",
              txHash: hash,
              blockNumber: Number(receipt.blockNumber),
              reason: "Receipt succeeded without expected matching ERC-20 Transfer log; holding UNKNOWN for manual/deep check.",
            };
      }
      return {
        outcome: "UNKNOWN",
        txHash: hash,
        reason: `Unexpected receipt status ${receipt.status}`,
      };
    };

    try {
      const receipt = await readClient.getTransactionReceipt({ hash });
      return inspectReceipt(receipt);
    } catch (err) {
      // Only check nonce supersession when the receipt error is genuinely "not found" (NOT transient RPC/429/timeout) (#1)
      const sender = (params.fromAddress || this.getTreasuryAddress()) as `0x${string}`;
      if (
        isReceiptNotFoundError(err) &&
        typeof params.nonce === "number" &&
        Number.isInteger(params.nonce) &&
        params.nonce >= 0 &&
        sender &&
        sender !== "0x0000000000000000000000000000000000000000"
      ) {
        try {
          const confirmedNonce = Number(
            await readClient.getTransactionCount({
              address: sender,
              blockTag: "latest",
            }),
          );
          if (confirmedNonce > params.nonce) {
            // Re-verify receipt on the EXACT same pinned RPC node AFTER observing confirmedNonce > params.nonce
            // so a tx that mined between the two calls can NEVER be misclassified as FAILED!
            try {
              const lateReceipt = await readClient.getTransactionReceipt({ hash });
              return inspectReceipt(lateReceipt);
            } catch (secondErr) {
              if (!isReceiptNotFoundError(secondErr)) {
                return {
                  outcome: "UNKNOWN",
                  txHash: hash,
                  reason: `Second receipt check failed transiently (${secondErr instanceof Error ? secondErr.message : String(secondErr)}); preserving UNKNOWN.`,
                };
              }
            }
            const routerAddr = this.getVaultRouterAddress();
            if (routerAddr && params.payoutId && typeof readClient.readContract === "function") {
              try {
                const pullIdHash = keccak256(stringToBytes(params.payoutId));
                const alreadyUsed = Boolean(
                  await readClient.readContract({
                    address: routerAddr,
                    abi: SEALPACK_VAULT_ROUTER_ABI,
                    functionName: "usedBuybacks",
                    args: [pullIdHash],
                  }),
                );
                if (alreadyUsed) {
                  return {
                    outcome: "UNKNOWN",
                    txHash: hash,
                    reason: `VaultRouter usedBuybacks(${params.payoutId}) is already true on-chain; holding UNKNOWN instead of FAILED.`,
                  };
                }
              } catch {
                // Ignore if readContract is unstubbed in mocks or transiently fails
              }
            }
            return {
              outcome: "FAILED",
              txHash: hash,
              reason: `Confirmed on-chain nonce (${confirmedNonce}) passed tx nonce (${params.nonce}) on pinned RPC with no receipt for ${hash}; transaction was superseded and can never mine.`,
            };
          }
        } catch {
          // If nonce lookup itself fails, fall through safely to UNKNOWN
        }
      }
      return {
        outcome: "UNKNOWN",
        txHash: hash,
        reason: `Receipt unavailable (${err instanceof Error ? err.message : String(err)}); preserving UNKNOWN.`,
      };
    }
  }
}
