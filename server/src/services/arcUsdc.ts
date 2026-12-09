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
  verifyInboundPayment(txHash: string, minAmountUsdc: number, expectedPayer?: string): Promise<ArcPaymentProof>;
  settleEscrowedOrder?(orderId: `0x${string}`, walrusRevealSha256: string): Promise<{ txHash: string }>;
  executeBuybackPayout(
    toAddress: string,
    amountUsdc: number,
    opts?: { payoutId?: string; walrusRevealSha256?: string },
  ): Promise<ArcPayoutReceipt>;
  executeSponsoredDemoPayment(amountUsdc: number): Promise<ArcPaymentProof>;
  getPendingNonce?(address?: string): Promise<number>;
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
  }): Promise<ArcReconciliationResult>;
}

export class ArcUsdcService implements IArcUsdcService {
  private readonly netCfg: NetworkRuntimeConfig;
  private readonly chain: ReturnType<typeof buildArcChain>;
  private publicClient;

  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(netCfg: NetworkRuntimeConfig = getNetworkConfig()) {
    this.netCfg = netCfg;
    this.chain = buildArcChain(netCfg);
    this.publicClient = createPublicClient({
      chain: this.chain,
      pollingInterval: 300,
      transport: fallback(
        this.netCfg.arc.rpcUrls.map((url) => http(url, { timeout: 20_000, retryCount: 2 })),
      ),
    });
  }

  private async broadcastUsdcTransfer(
    account: ReturnType<typeof privateKeyToAccount>,
    toAddress: `0x${string}`,
    rawValue: bigint,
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
      const receipt = await this.publicClient.waitForTransactionReceipt({
        hash: txHash,
        timeout: 45_000,
        pollingInterval: 300,
      });
      if (receipt.status !== "success") {
        throw new Error(`Arc transaction ${txHash} failed on-chain.`);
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

  async verifyInboundPayment(txHash: string, minAmountUsdc: number, expectedPayer?: string): Promise<ArcPaymentProof> {
    const hash = txHash.trim() as `0x${string}`;
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) {
      throw new Error("Invalid Arc transaction hash format.");
    }
    const routerAddr = this.getVaultRouterAddress();
    const treasury = this.getTreasuryAddress().toLowerCase();
    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash,
      timeout: 30_000,
      pollingInterval: 300,
    });

    if (receipt.status !== "success") {
      throw new Error(`Arc transaction ${hash} reverted on-chain.`);
    }

    if (routerAddr) {
      let matchedAmount = 0;
      let matchedPayer: `0x${string}` = receipt.from;
      let matchedOrderId: `0x${string}` | undefined;
      let matchedKind: number | undefined;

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
            };
            matchedAmount += Number(formatUnits(args.amountUsdc6, 6));
            matchedPayer = args.payer;
            matchedOrderId = args.orderId;
            matchedKind = Number(args.kind);
          }
        } catch {
          // Ignore unrelated router events
        }
      }

      if (matchedAmount === 0 || !matchedOrderId) {
        throw new Error(
          `Arc transaction ${hash} did not emit a valid SealPackVaultRouter OrderEscrowed event at ${routerAddr}.`,
        );
      }
      if (matchedAmount + 0.0001 < minAmountUsdc) {
        throw new Error(
          `Arc VaultRouter order ${matchedOrderId} escrowed ${matchedAmount.toFixed(4)} USDC, required ${minAmountUsdc.toFixed(4)} USDC.`,
        );
      }
      if (expectedPayer && matchedPayer.toLowerCase() !== expectedPayer.trim().toLowerCase()) {
        throw new Error(
          `Arc payment sender (${matchedPayer}) does not match claiming wallet (${expectedPayer}).`,
        );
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
        orderKind: matchedKind,
        paymentRail: "VAULT_ROUTER",
      };
    }

    let matchedAmount = 0;
    let matchedPayer: `0x${string}` = receipt.from;

    // 1. Check ERC-20 USDC Transfer logs to treasury
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== this.netCfg.arc.usdcAddress.toLowerCase()) continue;
      try {
        const decoded = decodeEventLog({
          abi: ERC20_ABI,
          data: log.data,
          topics: log.topics,
        });
        if (decoded.eventName === "Transfer" && decoded.args.to.toLowerCase() === treasury) {
          matchedAmount += Number(formatUnits(decoded.args.value, 6));
          matchedPayer = decoded.args.from;
        }
      } catch {
        // Ignore non-Transfer logs
      }
    }

    // 2. Fallback: native Arc USDC transfer (18 decimals) directly to treasury
    if (matchedAmount === 0) {
      const tx = await this.publicClient.getTransaction({ hash });
      if (tx.to && tx.to.toLowerCase() === treasury && tx.value > 0n) {
        matchedAmount = Number(formatUnits(tx.value, 18));
        matchedPayer = tx.from;
      }
    }

    if (matchedAmount + 0.0001 < minAmountUsdc) {
      throw new Error(
        `Arc payment ${hash} delivered ${matchedAmount.toFixed(4)} USDC to treasury ${treasury}, required ${minAmountUsdc.toFixed(4)} USDC.`,
      );
    }

    if (expectedPayer && matchedPayer.toLowerCase() !== expectedPayer.trim().toLowerCase()) {
      throw new Error(
        `Arc payment sender (${matchedPayer}) does not match claiming wallet (${expectedPayer}).`,
      );
    }

    return {
      payer: matchedPayer,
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

  async settleEscrowedOrder(orderId: `0x${string}`, walrusRevealSha256: string): Promise<{ txHash: string }> {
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
          });
        } catch (err) {
          lastError = err;
          const msg = err instanceof Error ? err.message : String(err);
          if (/method not supported|does not exist|fetch failed|timeout|502|503|429|network/i.test(msg)) {
            continue;
          }
          throw err;
        }
        const receipt = await this.publicClient.waitForTransactionReceipt({
          hash: txHash,
          timeout: 45_000,
          pollingInterval: 300,
        });
        if (receipt.status !== "success") {
          throw new Error(`VaultRouter settleOrder tx ${txHash} reverted.`);
        }
        return { txHash };
      }
      throw lastError instanceof Error ? lastError : new Error("Failed to settle escrowed order on-chain.");
    });
  }

  async executeBuybackPayout(
    toAddress: string,
    amountUsdc: number,
    opts?: { payoutId?: string; walrusRevealSha256?: string },
  ): Promise<ArcPayoutReceipt> {
    if (!/^0x[0-9a-fA-F]{40}$/.test(toAddress)) {
      throw new Error("Invalid recipient wallet address for buyback.");
    }
    const account = this.getTreasuryAccount();
    if (!account) {
      throw new Error(`Treasury private key is not configured for ${this.netCfg.arc.chainName} buyback.`);
    }
    const cleanAmount = Math.round(amountUsdc * 1_000_000) / 1_000_000;
    if (cleanAmount <= 0 || cleanAmount > 25) {
      throw new Error(`Buyback payout amount ${cleanAmount} USDC out of safe range.`);
    }

    const routerAddr = this.getVaultRouterAddress();

    return this.withWriteLock(async () => {
      const rawValue = parseUnits(cleanAmount.toFixed(6), 6);
      if (routerAddr) {
        const pullIdHash = keccak256(
          stringToBytes(opts?.payoutId || `bb_direct_${Date.now().toString(36)}_${toAddress.toLowerCase()}`),
        );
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
            });
          } catch (err) {
            lastError = err;
            const msg = err instanceof Error ? err.message : String(err);
            if (/method not supported|does not exist|fetch failed|timeout|502|503|429|network/i.test(msg)) {
              continue;
            }
            throw err;
          }
          const receipt = await this.publicClient.waitForTransactionReceipt({
            hash: txHash,
            timeout: 45_000,
            pollingInterval: 300,
          });
          if (receipt.status !== "success") {
            throw new Error(`VaultRouter executeBuyback tx ${txHash} reverted.`);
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

  async executeSponsoredDemoPayment(amountUsdc: number): Promise<ArcPaymentProof> {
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
    const cleanAmount = Math.round(params.amountUsdc * 1_000_000) / 1_000_000;
    if (cleanAmount <= 0 || cleanAmount > 25) {
      throw new Error(`Buyback payout amount ${cleanAmount} USDC out of safe range.`);
    }

    const rawValue = parseUnits(cleanAmount.toFixed(6), 6);
    const routerAddr = this.getVaultRouterAddress();
    const targetContract = routerAddr ?? this.netCfg.arc.usdcAddress;
    const data = routerAddr
      ? encodeFunctionData({
          abi: SEALPACK_VAULT_ROUTER_ABI,
          functionName: "executeBuyback",
          args: [
            keccak256(stringToBytes(params.payoutId || `bb_${params.nonce}_${params.toAddress.toLowerCase()}`)),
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
  }): Promise<ArcReconciliationResult> {
    const hash = params.txHash as `0x${string}`;
    try {
      const receipt = await this.publicClient.getTransactionReceipt({ hash });
      if (receipt.status === "reverted") {
        return {
          outcome: "FAILED",
          txHash: hash,
          blockNumber: Number(receipt.blockNumber),
          reason: "Transaction reverted on-chain.",
        };
      }
      if (receipt.status === "success") {
        // Verify expected ERC-20 Transfer log to recipient for exact atomic amount if logs present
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
    } catch (err) {
      // CRITICAL INVARIANT: Missing receipt or nonce advancement NEVER proves failure! Return UNKNOWN.
      return {
        outcome: "UNKNOWN",
        txHash: hash,
        reason: `Receipt unavailable (${err instanceof Error ? err.message : String(err)}); preserving UNKNOWN.`,
      };
    }
  }
}
