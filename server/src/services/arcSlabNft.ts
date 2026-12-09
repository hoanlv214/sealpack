import {
  createPublicClient,
  createWalletClient,
  defineChain,
  fallback,
  getAddress,
  http,
  isAddress,
  keccak256,
  parseEventLogs,
  stringToBytes,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import { SEALPACK_SLAB_ABI } from "../contracts/SealPackSlabArtifact.js";

function buildSlabChain(netCfg: NetworkRuntimeConfig) {
  return defineChain({
    id: netCfg.arc.chainId,
    name: netCfg.arc.chainName,
    nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
    rpcUrls: { default: { http: netCfg.arc.rpcUrls } },
    blockExplorers: { default: { name: "ArcScan", url: netCfg.arc.explorerUrl } },
  });
}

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
    contractAddress?: string;
  }): Promise<SlabTxReceipt>;
  burnVaultedSlab(params: { tokenId: string; nonce: number; contractAddress?: string }): Promise<SlabTxReceipt>;
  verifyOnChainOwner(params: { tokenId: string; contractAddress?: string }): Promise<SlabOnChainVerification>;
}

const SUPPORTS_INTERFACE_ABI = [
  {
    type: "function",
    name: "supportsInterface",
    stateMutability: "view",
    inputs: [{ name: "interfaceId", type: "bytes4" }],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

const ERC4906_INTERFACE_ID = "0x49064906" as const;

function normalizeBytes32(raw: string): `0x${string}` {
  const clean = (raw || "").trim().replace(/^0x/i, "");
  if (/^[0-9a-fA-F]{64}$/.test(clean)) {
    return `0x${clean.toLowerCase()}`;
  }
  return keccak256(stringToBytes(raw || "sealpack"));
}

export class ArcSlabNftService implements IArcSlabNftService {
  private readonly netCfg: NetworkRuntimeConfig;
  private readonly chain: ReturnType<typeof buildSlabChain>;
  private publicClient;

  constructor(netCfg: NetworkRuntimeConfig = getNetworkConfig()) {
    this.netCfg = netCfg;
    this.chain = buildSlabChain(netCfg);
    this.publicClient = createPublicClient({
      chain: this.chain,
      pollingInterval: 350,
      transport: fallback(
        this.netCfg.arc.rpcUrls.map((url) => http(url, { timeout: 25_000, retryCount: 2 })),
      ),
    });
  }

  private getVaultAccount() {
    const pk = this.netCfg.arc.treasuryPrivateKey;
    if (!pk) throw new Error("Treasury private key is required for on-chain ERC-721 transactions.");
    return privateKeyToAccount((pk.startsWith("0x") ? pk : `0x${pk}`) as `0x${string}`);
  }

  private getContractAddress(): `0x${string}` {
    const addr = this.netCfg.arc.slabContractAddress;
    if (!addr || !isAddress(addr)) {
      throw new Error(`ERC-721 contract address is not configured for ${this.netCfg.arc.chainName}.`);
    }
    return getAddress(addr);
  }

  private resolveContractAddress(override?: string | null): `0x${string}` {
    const candidate = (override || "").trim();
    if (candidate) {
      if (!isAddress(candidate)) {
        throw new Error(`Invalid ERC-721 contract address override: ${candidate}`);
      }
      return getAddress(candidate);
    }
    return this.getContractAddress();
  }

  private async supportsSafeWithdraw(contractAddress: `0x${string}`): Promise<boolean> {
    try {
      const supported = await this.publicClient.readContract({
        address: contractAddress,
        abi: SUPPORTS_INTERFACE_ABI,
        functionName: "supportsInterface",
        args: [ERC4906_INTERFACE_ID],
      });
      return Boolean(supported);
    } catch {
      return false;
    }
  }

  getContractInfo(): SlabContractInfo {
    const rawAddr = this.netCfg.arc.slabContractAddress;
    const validAddr = rawAddr && /^0x[0-9a-fA-F]{40}$/.test(rawAddr) ? rawAddr.toLowerCase() : null;
    let vaultCustodian: string | null = null;
    if (this.netCfg.arc.treasuryPrivateKey) {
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
      blockchainName: this.netCfg.arc.chainName,
      chainId: this.netCfg.arc.chainId,
      vaultCustodian,
      contractExplorerUrl: validAddr ? `${this.netCfg.arc.explorerUrl}/address/${validAddr}` : null,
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
      chain: this.chain,
      transport: fallback(
        this.netCfg.arc.rpcUrls.map((url) => http(url, { timeout: 25_000, retryCount: 2 })),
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
      explorerUrl: `${this.netCfg.arc.explorerUrl}/tx/${txHash}`,
      tokenExplorerUrl: `${this.netCfg.arc.explorerUrl}/token/${contractLower}/instance/${tokenIdStr}`,
      contractExplorerUrl: `${this.netCfg.arc.explorerUrl}/address/${contractLower}`,
    };
  }

  async withdrawSlabToWallet(params: {
    tokenId: string;
    recipientWallet: string;
    nonce: number;
    contractAddress?: string;
  }): Promise<SlabTxReceipt> {
    const account = this.getVaultAccount();
    const contractAddress = this.resolveContractAddress(params.contractAddress);
    const walletClient = createWalletClient({
      account,
      chain: this.chain,
      transport: fallback(
        this.netCfg.arc.rpcUrls.map((url) => http(url, { timeout: 25_000, retryCount: 2 })),
      ),
    });

    const recipientAddr = params.recipientWallet as `0x${string}`;
    const recipientCode = await this.publicClient.getCode({ address: recipientAddr }).catch(() => "0x");
    const isContractRecipient = Boolean(recipientCode && recipientCode !== "0x");
    const useSafeWithdraw = isContractRecipient ? await this.supportsSafeWithdraw(contractAddress) : false;
    const txHash = await walletClient.writeContract({
      address: contractAddress,
      abi: SEALPACK_SLAB_ABI,
      functionName: useSafeWithdraw ? "safeWithdrawToWallet" : "withdrawToWallet",
      args: [BigInt(params.tokenId), recipientAddr],
      nonce: params.nonce,
    });
    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash: txHash,
      timeout: 45_000,
    });
    if (receipt.status !== "success") {
      throw new Error(`ERC-721 ${useSafeWithdraw ? "safeWithdrawToWallet" : "withdrawToWallet"} tx ${txHash} reverted.`);
    }
    return {
      txHash: txHash.toLowerCase(),
      blockNumber: Number(receipt.blockNumber),
      explorerUrl: `${this.netCfg.arc.explorerUrl}/tx/${txHash}`,
    };
  }

  async burnVaultedSlab(params: { tokenId: string; nonce: number; contractAddress?: string }): Promise<SlabTxReceipt> {
    const account = this.getVaultAccount();
    const contractAddress = this.resolveContractAddress(params.contractAddress);
    const walletClient = createWalletClient({
      account,
      chain: this.chain,
      transport: fallback(
        this.netCfg.arc.rpcUrls.map((url) => http(url, { timeout: 25_000, retryCount: 2 })),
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
      explorerUrl: `${this.netCfg.arc.explorerUrl}/tx/${txHash}`,
    };
  }

  async verifyOnChainOwner(params: { tokenId: string; contractAddress?: string }): Promise<SlabOnChainVerification> {
    const contractAddress = this.resolveContractAddress(params.contractAddress);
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
      contractExplorerUrl: `${this.netCfg.arc.explorerUrl}/address/${contractLower}`,
      tokenExplorerUrl: `${this.netCfg.arc.explorerUrl}/token/${contractLower}/instance/${params.tokenId}`,
    };
  }
}
