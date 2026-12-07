import {
  createPublicClient,
  createWalletClient,
  defineChain,
  fallback,
  http,
  keccak256,
  parseEventLogs,
  stringToBytes,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CONFIG } from "../config.js";
import { SEALPACK_SLAB_ABI } from "../contracts/SealPackSlabArtifact.js";

const slabChain = defineChain({
  id: CONFIG.arcChainId,
  name: "Arc Testnet",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: [CONFIG.arcRpcUrl] } },
  blockExplorers: { default: { name: "ArcScan", url: CONFIG.arcExplorerUrl } },
});

export interface SlabContractInfo {
  enabled: boolean;
  contractAddress: string | null;
  standard: "ERC-721";
  blockchainName: string;
  chainId: number;
  vaultCustodian: string | null;
  contractExplorerUrl: string | null;
}

export interface SlabMintReceipt {
  contractAddress: string;
  tokenId: string;
  txHash: string;
  blockNumber: number;
  explorerUrl: string;
  tokenExplorerUrl: string;
  contractExplorerUrl: string;
}

export interface SlabTxReceipt {
  txHash: string;
  blockNumber: number;
  explorerUrl: string;
}

export interface SlabOnChainVerification {
  verified: boolean;
  contractAddress: string;
  tokenId: string;
  onChainOwner: string | null;
  burned: boolean;
  tokenUri: string | null;
  vaultId: string | null;
  gradingId: string | null;
  walrusSealSha256: string | null;
  contractExplorerUrl: string;
  tokenExplorerUrl: string;
}

export interface IArcSlabNftService {
  getContractInfo(): SlabContractInfo;
  getPendingNonce(address?: string): Promise<number>;
  mintVaultedSlab(params: {
    cardInstanceId: string;
    vaultId: string;
    gradingId: string;
    walrusSha256: string;
    tokenUri: string;
    nonce: number;
  }): Promise<SlabMintReceipt>;
  withdrawSlabToWallet(params: {
    tokenId: string;
    recipientWallet: string;
    nonce: number;
  }): Promise<SlabTxReceipt>;
  burnVaultedSlab(params: { tokenId: string; nonce: number }): Promise<SlabTxReceipt>;
  verifyOnChainOwner(params: { tokenId: string }): Promise<SlabOnChainVerification>;
}

function normalizeBytes32(raw: string): `0x${string}` {
  const clean = (raw || "").trim().replace(/^0x/i, "");
  if (/^[0-9a-fA-F]{64}$/.test(clean)) {
    return `0x${clean.toLowerCase()}`;
  }
  return keccak256(stringToBytes(raw || "sealpack"));
}

export class ArcSlabNftService implements IArcSlabNftService {
  private publicClient = createPublicClient({
    chain: slabChain,
    pollingInterval: 350,
    transport: fallback(
      CONFIG.arcRpcUrls.map((url) => http(url, { timeout: 25_000, retryCount: 2 })),
    ),
  });

  private getVaultAccount() {
    const pk = CONFIG.arcTreasuryPrivateKey;
    if (!pk) throw new Error("ARC_TREASURY_PRIVATE_KEY is required for on-chain ERC-721 transactions.");
    return privateKeyToAccount((pk.startsWith("0x") ? pk : `0x${pk}`) as `0x${string}`);
  }

  private getContractAddress(): `0x${string}` {
    const addr = CONFIG.arcSlabContractAddress;
    if (!addr || !/^0x[0-9a-fA-F]{40}$/.test(addr)) {
      throw new Error("ARC_SLAB_ERC721_CONTRACT is not configured.");
    }
    return addr as `0x${string}`;
  }

  getContractInfo(): SlabContractInfo {
    const rawAddr = CONFIG.arcSlabContractAddress;
    const validAddr = rawAddr && /^0x[0-9a-fA-F]{40}$/.test(rawAddr) ? rawAddr.toLowerCase() : null;
    let vaultCustodian: string | null = null;
    if (CONFIG.arcTreasuryPrivateKey) {
      try {
        vaultCustodian = this.getVaultAccount().address.toLowerCase();
      } catch {
        vaultCustodian = null;
      }
    }
    return {
      enabled: Boolean(validAddr && vaultCustodian),
      contractAddress: validAddr,
      standard: "ERC-721",
      blockchainName: "Arc Testnet",
      chainId: CONFIG.arcChainId,
      vaultCustodian,
      contractExplorerUrl: validAddr ? `${CONFIG.arcExplorerUrl}/address/${validAddr}` : null,
    };
  }

  async getPendingNonce(address?: string): Promise<number> {
    const target = (address && /^0x[0-9a-fA-F]{40}$/.test(address)
      ? address
      : this.getVaultAccount().address) as `0x${string}`;
    return this.publicClient.getTransactionCount({ address: target, blockTag: "pending" });
  }

  async mintVaultedSlab(params: {
    cardInstanceId: string;
    vaultId: string;
    gradingId: string;
    walrusSha256: string;
    tokenUri: string;
    nonce: number;
  }): Promise<SlabMintReceipt> {
    const account = this.getVaultAccount();
    const contractAddress = this.getContractAddress();
    const walletClient = createWalletClient({
      account,
      chain: slabChain,
      transport: fallback(
        CONFIG.arcRpcUrls.map((url) => http(url, { timeout: 25_000, retryCount: 2 })),
      ),
    });

    const walrusBytes32 = normalizeBytes32(params.walrusSha256);
    const txHash = await walletClient.writeContract({
      address: contractAddress,
      abi: SEALPACK_SLAB_ABI,
      functionName: "mintVaulted",
      args: [
        account.address,
        params.cardInstanceId,
        params.vaultId,
        params.gradingId,
        walrusBytes32,
        params.tokenUri,
      ],
      nonce: params.nonce,
    });

    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash: txHash,
      timeout: 45_000,
    });
    if (receipt.status !== "success") {
      throw new Error(`ERC-721 mintVaulted tx ${txHash} reverted.`);
    }

    let tokenIdStr: string | null = null;
    try {
      const parsedLogs = parseEventLogs({
        abi: SEALPACK_SLAB_ABI,
        logs: receipt.logs,
      });
      for (const log of parsedLogs) {
        if (log.eventName === "SlabMinted" && "tokenId" in log.args) {
          tokenIdStr = String(log.args.tokenId);
          break;
        }
        if (log.eventName === "Transfer" && "tokenId" in log.args) {
          tokenIdStr = String(log.args.tokenId);
        }
      }
    } catch {
      // fallback to tokenByCardHash view below
    }

    if (!tokenIdStr) {
      const cardHash = keccak256(stringToBytes(params.cardInstanceId));
      const tid = await this.publicClient.readContract({
        address: contractAddress,
        abi: SEALPACK_SLAB_ABI,
        functionName: "tokenByCardHash",
        args: [cardHash],
      });
      if (!tid || tid === 0n) {
        throw new Error(`Mint tx ${txHash} succeeded but tokenId could not be resolved.`);
      }
      tokenIdStr = tid.toString();
    }

    const contractLower = contractAddress.toLowerCase();
    return {
      contractAddress: contractLower,
      tokenId: tokenIdStr,
      txHash: txHash.toLowerCase(),
      blockNumber: Number(receipt.blockNumber),
      explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${txHash}`,
      tokenExplorerUrl: `${CONFIG.arcExplorerUrl}/token/${contractLower}/instance/${tokenIdStr}`,
      contractExplorerUrl: `${CONFIG.arcExplorerUrl}/address/${contractLower}`,
    };
  }

  async withdrawSlabToWallet(params: {
    tokenId: string;
    recipientWallet: string;
    nonce: number;
  }): Promise<SlabTxReceipt> {
    const account = this.getVaultAccount();
    const contractAddress = this.getContractAddress();
    const walletClient = createWalletClient({
      account,
      chain: slabChain,
      transport: fallback(
        CONFIG.arcRpcUrls.map((url) => http(url, { timeout: 25_000, retryCount: 2 })),
      ),
    });

    const txHash = await walletClient.writeContract({
      address: contractAddress,
      abi: SEALPACK_SLAB_ABI,
      functionName: "withdrawToWallet",
      args: [BigInt(params.tokenId), params.recipientWallet as `0x${string}`],
      nonce: params.nonce,
    });
    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash: txHash,
      timeout: 45_000,
    });
    if (receipt.status !== "success") {
      throw new Error(`ERC-721 withdrawToWallet tx ${txHash} reverted.`);
    }
    return {
      txHash: txHash.toLowerCase(),
      blockNumber: Number(receipt.blockNumber),
      explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${txHash}`,
    };
  }

  async burnVaultedSlab(params: { tokenId: string; nonce: number }): Promise<SlabTxReceipt> {
    const account = this.getVaultAccount();
    const contractAddress = this.getContractAddress();
    const walletClient = createWalletClient({
      account,
      chain: slabChain,
      transport: fallback(
        CONFIG.arcRpcUrls.map((url) => http(url, { timeout: 25_000, retryCount: 2 })),
      ),
    });

    const txHash = await walletClient.writeContract({
      address: contractAddress,
      abi: SEALPACK_SLAB_ABI,
      functionName: "burnVaulted",
      args: [BigInt(params.tokenId)],
      nonce: params.nonce,
    });
    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash: txHash,
      timeout: 45_000,
    });
    if (receipt.status !== "success") {
      throw new Error(`ERC-721 burnVaulted tx ${txHash} reverted.`);
    }
    return {
      txHash: txHash.toLowerCase(),
      blockNumber: Number(receipt.blockNumber),
      explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${txHash}`,
    };
  }

  async verifyOnChainOwner(params: { tokenId: string }): Promise<SlabOnChainVerification> {
    const contractAddress = this.getContractAddress();
    const contractLower = contractAddress.toLowerCase();
    const tid = BigInt(params.tokenId);

    const prov = await this.publicClient.readContract({
      address: contractAddress,
      abi: SEALPACK_SLAB_ABI,
      functionName: "slabProvenance",
      args: [tid],
    });
    const burned = Boolean(prov[4]);
    let onChainOwner: string | null = null;
    let tokenUri: string | null = null;

    if (!burned) {
      try {
        const owner = await this.publicClient.readContract({
          address: contractAddress,
          abi: SEALPACK_SLAB_ABI,
          functionName: "ownerOf",
          args: [tid],
        });
        onChainOwner = owner ? owner.toLowerCase() : null;
      } catch {
        onChainOwner = null;
      }
      try {
        tokenUri = await this.publicClient.readContract({
          address: contractAddress,
          abi: SEALPACK_SLAB_ABI,
          functionName: "tokenURI",
          args: [tid],
        });
      } catch {
        tokenUri = null;
      }
    }

    return {
      verified: Boolean(burned || onChainOwner),
      contractAddress: contractLower,
      tokenId: params.tokenId,
      onChainOwner,
      burned,
      tokenUri,
      vaultId: prov[2] || null,
      gradingId: prov[3] || null,
      walrusSealSha256: prov[1] || null,
      contractExplorerUrl: `${CONFIG.arcExplorerUrl}/address/${contractLower}`,
      tokenExplorerUrl: `${CONFIG.arcExplorerUrl}/token/${contractLower}/instance/${params.tokenId}`,
    };
  }
}
