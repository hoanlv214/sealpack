import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  fallback,
  getAddress,
  http,
  isAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getNetworkConfig, parseNetworkId } from "../config.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

const here = dirname(fileURLToPath(import.meta.url));
const serverRoot = resolve(here, "..", "..");
const auditedRoot = resolve(serverRoot, "contracts", "audited");
const manifestPath = resolve(auditedRoot, ".arc-studio", "pull-manifest.json");
const slabOutPath = resolve(auditedRoot, "contracts", "out", "SealPackSlab.sol", "SealPackSlab.json");
const routerOutPath = resolve(
  auditedRoot,
  "contracts",
  "out",
  "SealPackVaultRouter.sol",
  "SealPackVaultRouter.json",
);
const slabArtifactPath = resolve(serverRoot, "src", "contracts", "SealPackSlabArtifact.ts");
const routerArtifactPath = resolve(serverRoot, "src", "contracts", "SealPackVaultRouterArtifact.ts");

interface ContractArtifact {
  abi: readonly unknown[];
  bytecode: `0x${string}`;
}

interface LoadedArtifacts {
  slab: ContractArtifact;
  router: ContractArtifact;
  source: "foundry_out" | "committed_ts";
}

function getCliFlag(flag: string): string {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return String(process.argv[idx + 1] || "").trim();
  }
  return "";
}

function validateNonZeroAddress(raw: string, label: string): `0x${string}` {
  const trimmed = raw.trim();
  if (!isAddress(trimmed)) {
    throw new Error(`Invalid EVM address for ${label}: "${trimmed}"`);
  }
  const normalized = getAddress(trimmed);
  if (normalized.toLowerCase() === ZERO_ADDRESS) {
    throw new Error(`${label} cannot be the zero address (${ZERO_ADDRESS}).`);
  }
  return normalized;
}

function normalizeBytecode(raw: string, label: string): `0x${string}` {
  const trimmed = String(raw || "").trim();
  const prefixed = trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]+$/.test(prefixed) || prefixed.length <= 2) {
    throw new Error(`Missing or invalid bytecode for ${label}.`);
  }
  return prefixed as `0x${string}`;
}

function formatArtifactTs(params: {
  abiExportName: string;
  bytecodeExportName: string;
  abi: readonly unknown[];
  bytecode: `0x${string}`;
}): string {
  return `// Auto-generated from audited Foundry build artifact — do not hand-edit.
export const ${params.abiExportName} = ${JSON.stringify(params.abi, null, 2)} as const;

export const ${params.bytecodeExportName} = "${params.bytecode}" as const;
`;
}

async function syncOrLoadArtifacts(): Promise<LoadedArtifacts> {
  const hasFoundryOut = existsSync(slabOutPath) && existsSync(routerOutPath);
  if (hasFoundryOut) {
    const slabRaw = readFileSync(slabOutPath);
    const routerRaw = readFileSync(routerOutPath);

    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        entries?: Record<string, { hash?: string }>;
      };
      const checks: Array<{ key: string; buf: Buffer }> = [
        { key: "contracts/out/SealPackSlab.sol/SealPackSlab.json", buf: slabRaw },
        { key: "contracts/out/SealPackVaultRouter.sol/SealPackVaultRouter.json", buf: routerRaw },
      ];
      for (const { key, buf } of checks) {
        const expected = manifest.entries?.[key]?.hash;
        if (!expected) {
          throw new Error(`Missing manifest entry for ${key} in ${manifestPath}`);
        }
        const actual = createHash("sha256").update(buf).digest("hex");
        if (actual !== expected) {
          throw new Error(
            `SHA-256 mismatch for ${key}: expected ${expected}, got ${actual}. Refusing to overwrite committed artifacts.`,
          );
        }
      }
    }

    const slabJson = JSON.parse(slabRaw.toString("utf8")) as {
      abi?: unknown[];
      bytecode?: { object?: string };
    };
    const routerJson = JSON.parse(routerRaw.toString("utf8")) as {
      abi?: unknown[];
      bytecode?: { object?: string };
    };

    if (!Array.isArray(slabJson.abi) || slabJson.abi.length === 0) {
      throw new Error(`Invalid ABI in ${slabOutPath}`);
    }
    if (!Array.isArray(routerJson.abi) || routerJson.abi.length === 0) {
      throw new Error(`Invalid ABI in ${routerOutPath}`);
    }

    const slabBytecode = normalizeBytecode(slabJson.bytecode?.object || "", "SealPackSlab");
    const routerBytecode = normalizeBytecode(routerJson.bytecode?.object || "", "SealPackVaultRouter");

    mkdirSync(dirname(slabArtifactPath), { recursive: true });
    writeFileSync(
      slabArtifactPath,
      formatArtifactTs({
        abiExportName: "SEALPACK_SLAB_ABI",
        bytecodeExportName: "SEALPACK_SLAB_BYTECODE",
        abi: slabJson.abi,
        bytecode: slabBytecode,
      }),
      "utf8",
    );
    writeFileSync(
      routerArtifactPath,
      formatArtifactTs({
        abiExportName: "SEALPACK_VAULT_ROUTER_ABI",
        bytecodeExportName: "SEALPACK_VAULT_ROUTER_BYTECODE",
        abi: routerJson.abi,
        bytecode: routerBytecode,
      }),
      "utf8",
    );

    console.log(
      `[SealPack] Verified Foundry SHA-256 & synced artifacts (Slab=${slabBytecode.length / 2 - 1}B, Router=${routerBytecode.length / 2 - 1}B).`,
    );
    return {
      slab: { abi: slabJson.abi, bytecode: slabBytecode },
      router: { abi: routerJson.abi, bytecode: routerBytecode },
      source: "foundry_out",
    };
  }

  const slabMod = (await import("../contracts/SealPackSlabArtifact.js")) as {
    SEALPACK_SLAB_ABI?: readonly unknown[];
    SEALPACK_SLAB_BYTECODE?: string;
  };
  const routerMod = (await import("../contracts/SealPackVaultRouterArtifact.js")) as {
    SEALPACK_VAULT_ROUTER_ABI?: readonly unknown[];
    SEALPACK_VAULT_ROUTER_BYTECODE?: string;
  };

  if (!Array.isArray(slabMod.SEALPACK_SLAB_ABI) || slabMod.SEALPACK_SLAB_ABI.length === 0) {
    throw new Error("Committed SealPackSlabArtifact is missing SEALPACK_SLAB_ABI.");
  }
  if (!Array.isArray(routerMod.SEALPACK_VAULT_ROUTER_ABI) || routerMod.SEALPACK_VAULT_ROUTER_ABI.length === 0) {
    throw new Error("Committed SealPackVaultRouterArtifact is missing SEALPACK_VAULT_ROUTER_ABI.");
  }

  const slabBytecode = normalizeBytecode(slabMod.SEALPACK_SLAB_BYTECODE || "", "SEALPACK_SLAB_BYTECODE");
  const routerBytecode = normalizeBytecode(
    routerMod.SEALPACK_VAULT_ROUTER_BYTECODE || "",
    "SEALPACK_VAULT_ROUTER_BYTECODE",
  );
  console.log(
    `[SealPack] Loaded committed contract artifacts (Slab=${slabBytecode.length / 2 - 1}B, Router=${routerBytecode.length / 2 - 1}B).`,
  );

  return {
    slab: { abi: slabMod.SEALPACK_SLAB_ABI, bytecode: slabBytecode },
    router: { abi: routerMod.SEALPACK_VAULT_ROUTER_ABI, bytecode: routerBytecode },
    source: "committed_ts",
  };
}

async function main() {
  const artifacts = await syncOrLoadArtifacts();
  if (!process.argv.includes("--deploy")) {
    return;
  }

  const rawNet = getCliFlag("--network") || process.env.SEALPACK_NETWORK || "testnet";
  const targetNetId = parseNetworkId(rawNet);
  const netCfg = getNetworkConfig(targetNetId);

  const contractTarget = (getCliFlag("--contract") || "slab").toLowerCase();
  if (contractTarget !== "slab" && contractTarget !== "router" && contractTarget !== "all") {
    throw new Error(`Invalid --contract "${contractTarget}". Expected "slab", "router", or "all".`);
  }

  const rawKey = netCfg.arc.treasuryPrivateKey;
  if (!rawKey) {
    throw new Error(`Treasury/deployer private key is required in .env to deploy on ${netCfg.arc.chainName}.`);
  }
  const normalizedKey = (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`;
  const account = privateKeyToAccount(normalizedKey);

  const chain = defineChain({
    id: netCfg.arc.chainId,
    name: netCfg.arc.chainName,
    nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
    rpcUrls: { default: { http: netCfg.arc.rpcUrls } },
    blockExplorers: { default: { name: "ArcScan", url: netCfg.arc.explorerUrl } },
  });

  const transport = fallback(
    netCfg.arc.rpcUrls.map((url) => http(url, { timeout: 25_000, retryCount: 2 })),
  );
  const publicClient = createPublicClient({ chain, transport });
  const walletClient = createWalletClient({ account, chain, transport });

  const deployed: Record<string, unknown> = {
    ok: true,
    artifactSource: artifacts.source,
    network: netCfg.id,
    chainId: netCfg.arc.chainId,
    deployer: account.address,
  };

  if (contractTarget === "slab" || contractTarget === "all") {
    const baseApiUrl = (process.env.PUBLIC_API_BASE_URL || "http://127.0.0.1:4100")
      .trim()
      .replace(/\/$/, "");
    const initialBaseUri = getCliFlag("--base-uri") || `${baseApiUrl}/api/nft/metadata/`;
    const custodianEnvKey = netCfg.isMainnet ? "ARC_MAINNET_SLAB_CUSTODIAN" : "ARC_TESTNET_SLAB_CUSTODIAN";
    const initialCustodian = validateNonZeroAddress(
      getCliFlag("--custodian") || process.env[custodianEnvKey] || account.address,
      "initialCustodian",
    );

    console.log(
      `[SealPackSlab] Deploying from ${account.address} on ${netCfg.arc.chainName} (chainId=${netCfg.arc.chainId}, custodian=${initialCustodian})...`,
    );
    const txHash = await walletClient.deployContract({
      abi: artifacts.slab.abi,
      bytecode: artifacts.slab.bytecode,
      args: [initialBaseUri, initialCustodian],
    });
    console.log(`[SealPackSlab] Broadcast deploy tx=${txHash}, waiting for receipt...`);
    const receipt = await publicClient.waitForTransactionReceipt({
      hash: txHash,
      timeout: 60_000,
    });
    if (receipt.status !== "success" || !receipt.contractAddress) {
      throw new Error(`SealPackSlab deploy tx ${txHash} failed or missing contractAddress.`);
    }
    const code = await publicClient.getCode({ address: receipt.contractAddress });
    if (!code || code === "0x") {
      throw new Error(`SealPackSlab contract code at ${receipt.contractAddress} is empty.`);
    }

    const rawPauser = getCliFlag("--pauser");
    let pauserTxHash: string | null = null;
    if (rawPauser) {
      const pauserAddr = validateNonZeroAddress(rawPauser, "pauser");
      if (initialCustodian !== getAddress(account.address)) {
        throw new Error(
          `Cannot call setPauser(${pauserAddr}) from deployer ${account.address} because initialCustodian is ${initialCustodian}.`,
        );
      }
      pauserTxHash = await walletClient.writeContract({
        address: receipt.contractAddress,
        abi: artifacts.slab.abi,
        functionName: "setPauser",
        args: [pauserAddr],
      });
      await publicClient.waitForTransactionReceipt({ hash: pauserTxHash as `0x${string}`, timeout: 60_000 });
    }

    deployed.slab = {
      contractAddress: receipt.contractAddress,
      deployTxHash: txHash,
      blockNumber: Number(receipt.blockNumber),
      initialBaseUri,
      vaultCustodian: initialCustodian,
      pauserTxHash,
      explorerUrl: `${netCfg.arc.explorerUrl}/address/${receipt.contractAddress}`,
      txExplorerUrl: `${netCfg.arc.explorerUrl}/tx/${txHash}`,
    };
  }

  if (contractTarget === "router" || contractTarget === "all") {
    const netPrefix = netCfg.isMainnet ? "ARC_MAINNET" : "ARC_TESTNET";
    const admin = validateNonZeroAddress(
      getCliFlag("--admin") || process.env[`${netPrefix}_ROUTER_ADMIN`] || account.address,
      "routerAdmin",
    );
    const relayer = validateNonZeroAddress(
      getCliFlag("--relayer") || process.env[`${netPrefix}_ROUTER_RELAYER`] || account.address,
      "routerRelayer",
    );
    const pauser = validateNonZeroAddress(
      getCliFlag("--pauser") || process.env[`${netPrefix}_ROUTER_PAUSER`] || account.address,
      "routerPauser",
    );

    console.log(
      `[SealPackVaultRouter] Deploying from ${account.address} on ${netCfg.arc.chainName} (admin=${admin}, relayer=${relayer}, pauser=${pauser})...`,
    );
    const txHash = await walletClient.deployContract({
      abi: artifacts.router.abi,
      bytecode: artifacts.router.bytecode,
      args: [admin, relayer, pauser],
    });
    console.log(`[SealPackVaultRouter] Broadcast deploy tx=${txHash}, waiting for receipt...`);
    const receipt = await publicClient.waitForTransactionReceipt({
      hash: txHash,
      timeout: 60_000,
    });
    if (receipt.status !== "success" || !receipt.contractAddress) {
      throw new Error(`SealPackVaultRouter deploy tx ${txHash} failed or missing contractAddress.`);
    }
    const code = await publicClient.getCode({ address: receipt.contractAddress });
    if (!code || code === "0x") {
      throw new Error(`SealPackVaultRouter contract code at ${receipt.contractAddress} is empty.`);
    }

    deployed.router = {
      contractAddress: receipt.contractAddress,
      deployTxHash: txHash,
      blockNumber: Number(receipt.blockNumber),
      admin,
      relayer,
      pauser,
      explorerUrl: `${netCfg.arc.explorerUrl}/address/${receipt.contractAddress}`,
      txExplorerUrl: `${netCfg.arc.explorerUrl}/tx/${txHash}`,
    };
  }

  console.log(JSON.stringify(deployed, null, 2));
}

main().catch((err) => {
  console.error("[SealPack] Deploy script error:", err);
  process.exit(1);
});
