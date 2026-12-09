import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  parseTransaction,
  type Hex,
} from "viem";
import { getNetworkConfig } from "../src/config.js";
import { SEALPACK_SLAB_ABI } from "../src/contracts/SealPackSlabArtifact.js";
import { ArcSlabNftService, type IArcSlabNftService } from "../src/services/arcSlabNft.js";
import { ArcUsdcService } from "../src/services/arcUsdc.js";
import { MorseWalrusService } from "../src/services/morseWalrus.js";
import { SealPackStore } from "../src/services/store.js";

const LEGACY_V1_SLAB = "0x54f076c2bb8b634751d5ab6bea09d0e617b81b74" as const;
const AUDITED_V2_SLAB = "0x05b312154c4763e46934fb1e1e2449833dea5d8f" as const;
const CONTRACT_RECIPIENT = "0x3333333333333333333333333333333333333333" as const;
const EOA_OWNER = "0x1111111111111111111111111111111111111111" as const;
const TEST_PK =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const TX_HASH =
  "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef" as const;

interface CapturedRpcTx {
  to: string | null;
  functionName: string;
}

function installMockArcFetch(opts: {
  rpcUrl: string;
  v2Supports4906?: boolean;
  v1Supports4906?: boolean;
}) {
  const sentTxs: CapturedRpcTx[] = [];
  const readTargets: string[] = [];
  const origFetch = globalThis.fetch;

  const handleRpc = (rpc: { id: number; method: string; params?: unknown[] }) => {
    const p = rpc.params || [];
    switch (rpc.method) {
      case "eth_chainId":
        return { jsonrpc: "2.0", id: rpc.id, result: "0x4cef52" }; // 5042002
      case "eth_blockNumber":
        return { jsonrpc: "2.0", id: rpc.id, result: "0x48db5c0" };
      case "eth_getBlockByNumber":
        return {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            number: "0x48db5c0",
            hash: "0x" + "11".repeat(32),
            baseFeePerGas: "0x3b9aca00",
            gasLimit: "0x1c9c380",
            timestamp: "0x69370000",
            transactions: [],
          },
        };
      case "eth_gasPrice":
      case "eth_maxPriorityFeePerGas":
        return { jsonrpc: "2.0", id: rpc.id, result: "0x3b9aca00" };
      case "eth_estimateGas":
        return { jsonrpc: "2.0", id: rpc.id, result: "0x30d40" };
      case "eth_getCode": {
        const addr = String(p[0] || "").toLowerCase();
        return {
          jsonrpc: "2.0",
          id: rpc.id,
          result: addr === CONTRACT_RECIPIENT ? "0x60806040" : "0x",
        };
      }
      case "eth_call": {
        const callObj = (p[0] || {}) as { to?: string; data?: Hex };
        const to = (callObj.to || "").toLowerCase();
        const calldata = (callObj.data || "0x") as Hex;
        readTargets.push(to);

        // supportsInterface(bytes4) selector = 0x01ffc9a7
        if (calldata.startsWith("0x01ffc9a7")) {
          const supported =
            to === AUDITED_V2_SLAB
              ? Boolean(opts.v2Supports4906 ?? true)
              : Boolean(opts.v1Supports4906 ?? false);
          return {
            jsonrpc: "2.0",
            id: rpc.id,
            result: encodeAbiParameters([{ type: "bool" }], [supported]),
          };
        }

        try {
          const decoded = decodeFunctionData({ abi: SEALPACK_SLAB_ABI, data: calldata });
          if (decoded.functionName === "slabProvenance") {
            const encoded = encodeFunctionResult({
              abi: SEALPACK_SLAB_ABI,
              functionName: "slabProvenance",
              result: [
                "0x" + "22".repeat(32),
                "0x" + "33".repeat(32),
                "SPV-LEGACY",
                "10000001",
                false,
              ],
            });
            return { jsonrpc: "2.0", id: rpc.id, result: encoded };
          }
          if (decoded.functionName === "ownerOf") {
            const encoded = encodeFunctionResult({
              abi: SEALPACK_SLAB_ABI,
              functionName: "ownerOf",
              result: EOA_OWNER,
            });
            return { jsonrpc: "2.0", id: rpc.id, result: encoded };
          }
          if (decoded.functionName === "tokenURI") {
            const encoded = encodeFunctionResult({
              abi: SEALPACK_SLAB_ABI,
              functionName: "tokenURI",
              result:
                to === LEGACY_V1_SLAB
                  ? "https://sealpack-api.onrender.com/api/nft/metadata/1?v=1"
                  : "https://sealpack-api.onrender.com/api/nft/metadata/1",
            });
            return { jsonrpc: "2.0", id: rpc.id, result: encoded };
          }
        } catch {
          // fall through
        }
        return { jsonrpc: "2.0", id: rpc.id, result: "0x" };
      }
      case "eth_sendRawTransaction": {
        const rawHex = p[0] as Hex;
        const tx = parseTransaction(rawHex);
        const decoded = decodeFunctionData({
          abi: SEALPACK_SLAB_ABI,
          data: tx.data || "0x",
        });
        sentTxs.push({
          to: tx.to ? tx.to.toLowerCase() : null,
          functionName: decoded.functionName,
        });
        return { jsonrpc: "2.0", id: rpc.id, result: TX_HASH };
      }
      case "eth_getTransactionReceipt":
        return {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            transactionHash: TX_HASH,
            blockNumber: "0x48db5c1",
            blockHash: "0x" + "44".repeat(32),
            status: "0x1",
            logs: [],
          },
        };
      default:
        return { jsonrpc: "2.0", id: rpc.id, result: null };
    }
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith(opts.rpcUrl)) {
      const bodyStr = typeof init?.body === "string" ? init.body : "{}";
      const parsed = JSON.parse(bodyStr);
      const replies = Array.isArray(parsed) ? parsed.map(handleRpc) : handleRpc(parsed);
      return new Response(JSON.stringify(replies), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return origFetch(input, init);
  }) as typeof fetch;

  return {
    sentTxs,
    readTargets,
    restore: () => {
      globalThis.fetch = origFetch;
    },
  };
}

describe("SealPackSlab multi-contract Option A routing (v1 legacy + v2 default)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
  });

  it("defaults testnet slabContractAddress to audited v2 when env is unset and keeps mainnet empty", () => {
    const prevTestnet = process.env.ARC_TESTNET_SLAB_ERC721_CONTRACT;
    const prevAlias = process.env.ARC_SLAB_ERC721_CONTRACT;
    const prevMainnet = process.env.ARC_MAINNET_SLAB_ERC721_CONTRACT;

    delete process.env.ARC_TESTNET_SLAB_ERC721_CONTRACT;
    delete process.env.ARC_SLAB_ERC721_CONTRACT;
    delete process.env.ARC_MAINNET_SLAB_ERC721_CONTRACT;

    try {
      const testnetCfg = getNetworkConfig("testnet");
      const mainnetCfg = getNetworkConfig("mainnet");
      expect(testnetCfg.arc.slabContractAddress.toLowerCase()).toBe(AUDITED_V2_SLAB);
      expect(mainnetCfg.arc.slabContractAddress).toBe("");
    } finally {
      if (prevTestnet !== undefined) process.env.ARC_TESTNET_SLAB_ERC721_CONTRACT = prevTestnet;
      if (prevAlias !== undefined) process.env.ARC_SLAB_ERC721_CONTRACT = prevAlias;
      if (prevMainnet !== undefined) process.env.ARC_MAINNET_SLAB_ERC721_CONTRACT = prevMainnet;
    }
  });

  it("routes verifyOnChainOwner, burnVaultedSlab, and withdrawSlabToWallet to legacy v1 when contractAddress override is passed", async () => {
    const mockRpcUrl = "https://mock-arc-rpc.local";
    const rpc = installMockArcFetch({ rpcUrl: mockRpcUrl, v1Supports4906: false, v2Supports4906: true });
    cleanups.push(() => rpc.restore());

    const baseCfg = getNetworkConfig("testnet");
    const svc = new ArcSlabNftService({
      ...baseCfg,
      arc: {
        ...baseCfg.arc,
        rpcUrl: mockRpcUrl,
        rpcUrls: [mockRpcUrl],
        treasuryPrivateKey: TEST_PK,
        slabContractAddress: AUDITED_V2_SLAB,
      },
    });

    // 1. Default info points to audited v2 for new mints
    expect(svc.getContractInfo().contractAddress).toBe(AUDITED_V2_SLAB);

    // 2. Verify legacy v1 card reads from v1 even though global config is v2
    const verified = await svc.verifyOnChainOwner({
      tokenId: "7",
      contractAddress: LEGACY_V1_SLAB,
    });
    expect(verified.verified).toBe(true);
    expect(verified.contractAddress).toBe(LEGACY_V1_SLAB);
    expect(verified.tokenExplorerUrl).toContain(`/token/${LEGACY_V1_SLAB}/instance/7`);
    expect(rpc.readTargets.includes(LEGACY_V1_SLAB)).toBe(true);

    // 3. Withdraw legacy v1 slab to smart contract wallet uses withdrawToWallet (not safeWithdrawToWallet)
    await svc.withdrawSlabToWallet({
      tokenId: "7",
      recipientWallet: CONTRACT_RECIPIENT,
      nonce: 1,
      contractAddress: LEGACY_V1_SLAB,
    });
    expect(rpc.sentTxs[0]).toEqual({
      to: LEGACY_V1_SLAB,
      functionName: "withdrawToWallet",
    });

    // 4. Withdraw audited v2 slab to smart contract wallet uses safeWithdrawToWallet
    await svc.withdrawSlabToWallet({
      tokenId: "1",
      recipientWallet: CONTRACT_RECIPIENT,
      nonce: 2,
    });
    expect(rpc.sentTxs[1]).toEqual({
      to: AUDITED_V2_SLAB,
      functionName: "safeWithdrawToWallet",
    });

    // 5. Burn legacy v1 slab routes tx to LEGACY_V1_SLAB
    await svc.burnVaultedSlab({
      tokenId: "7",
      nonce: 3,
      contractAddress: LEGACY_V1_SLAB,
    });
    expect(rpc.sentTxs[2]).toEqual({
      to: LEGACY_V1_SLAB,
      functionName: "burnVaulted",
    });
  });

  it("store.verifyCardOnChain forwards the card's stored erc721Contract to slabNft.verifyOnChainOwner", async () => {
    const tmpFile = resolve(tmpdir(), `sealpack-slab-multi-${Date.now()}.json`);
    cleanups.push(() => rmSync(tmpFile, { force: true }));

    const baseCfg = getNetworkConfig("testnet");
    const cfg = {
      ...baseCfg,
      arc: {
        ...baseCfg.arc,
        treasuryPrivateKey: TEST_PK,
        slabContractAddress: AUDITED_V2_SLAB,
      },
      morse: {
        ...baseCfg.morse,
        privateKey: "",
      },
      storage: {
        ...baseCfg.storage,
        databaseUrl: "",
        databaseUrlUnpooled: "",
        stateFilePath: tmpFile,
      },
    };

    const verifyCalls: Array<{ tokenId: string; contractAddress?: string }> = [];
    const mockSlab: IArcSlabNftService = {
      getContractInfo: () => ({
        enabled: true,
        contractAddress: AUDITED_V2_SLAB,
        standard: "ERC-721",
        blockchainName: cfg.arc.chainName,
        chainId: cfg.arc.chainId,
        vaultCustodian: EOA_OWNER,
        contractExplorerUrl: `${cfg.arc.explorerUrl}/address/${AUDITED_V2_SLAB}`,
      }),
      getPendingNonce: async () => 0,
      mintVaultedSlab: async () => {
        throw new Error("not used");
      },
      withdrawSlabToWallet: async () => ({ txHash: TX_HASH, blockNumber: 1, explorerUrl: "" }),
      burnVaultedSlab: async () => ({ txHash: TX_HASH, blockNumber: 1, explorerUrl: "" }),
      verifyOnChainOwner: async (params) => {
        verifyCalls.push(params);
        return {
          verified: true,
          contractAddress: params.contractAddress || AUDITED_V2_SLAB,
          tokenId: params.tokenId,
          onChainOwner: EOA_OWNER,
          burned: false,
          tokenUri: null,
          vaultId: null,
          gradingId: null,
          walrusSealSha256: null,
          contractExplorerUrl: `${cfg.arc.explorerUrl}/address/${params.contractAddress || AUDITED_V2_SLAB}`,
          tokenExplorerUrl: `${cfg.arc.explorerUrl}/token/${params.contractAddress || AUDITED_V2_SLAB}/instance/${params.tokenId}`,
        };
      },
    };

    const store = new SealPackStore({
      arc: new ArcUsdcService(cfg),
      morse: new MorseWalrusService(cfg),
      slabNft: mockSlab,
      networkConfig: cfg,
    });
    await store.ensureInitialized();

    // Stub getCardDetail to simulate a legacy v1 card stored in Neon PostgreSQL
    store.getCardDetail = (async () => ({
      cardInstanceId: "card_legacy_v1",
      mintStatus: "MINTED_ONCHAIN",
      erc721Contract: LEGACY_V1_SLAB,
      erc721TokenId: "42",
    })) as unknown as typeof store.getCardDetail;

    const result = await store.verifyCardOnChain("card_legacy_v1");
    expect(verifyCalls).toEqual([{ tokenId: "42", contractAddress: LEGACY_V1_SLAB }]);
    expect(result.contractAddress).toBe(LEGACY_V1_SLAB);
  });
});
