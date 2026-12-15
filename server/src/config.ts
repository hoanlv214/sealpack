import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, "..", "..");

function loadEnvFile(envPath: string) {
  if (!existsSync(envPath)) return;
  if (typeof process.loadEnvFile === "function") {
    try {
      process.loadEnvFile(envPath);
      return;
    } catch {
      // Fallback below
    }
  }
  for (const rawLine of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const eqIdx = line.indexOf("=");
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(idxVal(line, eqIdx)).trim().replace(/^['"]|['"]$/g, "");
    if (key && !process.env[key]) {
      process.env[key] = val;
    }
  }
}

function loadDotEnv() {
  // Load .env.local first (if created by `neon deploy`), then .env without overriding set keys
  loadEnvFile(resolve(REPO_ROOT, ".env.local"));
  loadEnvFile(resolve(REPO_ROOT, ".env"));
}

function idxVal(line: string, eqIdx: number): number {
  return eqIdx + 1 <= line.length ? eqIdx + 1 : line.length;
}

loadDotEnv();

export type NetworkId = "testnet" | "mainnet";

export function tryParseNetworkId(raw: unknown): NetworkId | null {
  const clean = String(raw || "").trim().toLowerCase();
  if (!clean) return null;
  if (clean === "testnet" || clean === "mainnet") return clean;
  return null;
}

export function parseNetworkId(raw: unknown, fallback: NetworkId = "testnet"): NetworkId {
  return tryParseNetworkId(raw) ?? fallback;
}

export function resolveGeminiModel(rawModel?: string): string {
  const candidate = String(rawModel || "gemini-4-hydrogen").trim() || "gemini-4-hydrogen";
  if (/^gemini-(1\.5|2\.0|2\.5)-/i.test(candidate)) {
    console.warn(
      `[SealPack] Deprecated Gemini model "${candidate}" configured; substituting "gemini-4-hydrogen".`,
    );
    return "gemini-4-hydrogen";
  }
  return candidate;
}

export function parseAdminWallets(raw: string): string[] {
  const seen = new Set<string>();
  for (const part of String(raw || "").split(/[,;\s]+/)) {
    const clean = part.trim().replace(/^['"]+|['"]+$/g, "").toLowerCase();
    if (/^0x[0-9a-f]{40}$/.test(clean) && !seen.has(clean)) {
      seen.add(clean);
    }
  }
  return Array.from(seen);
}

export interface PromoCodeConfig {
  codeHash: string;
  label: string;
  maxUses: number;
}

export function parsePromoPassCodes(raw: string): PromoCodeConfig[] {
  const seen = new Set<string>();
  const out: PromoCodeConfig[] = [];
  for (const part of String(raw || "").split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.lastIndexOf(":");
    let codeRaw = trimmed;
    let maxUses = 15;
    if (colonIdx > 0) {
      const maybeCount = Number(trimmed.slice(colonIdx + 1).trim());
      if (Number.isFinite(maybeCount) && maybeCount >= 1) {
        codeRaw = trimmed.slice(0, colonIdx);
        maxUses = Math.min(500, Math.max(1, Math.floor(maybeCount)));
      }
    }
    const normalized = codeRaw.trim().toUpperCase();
    if (!normalized) continue;
    const codeHash = createHash("sha256").update(normalized, "utf8").digest("hex");
    if (seen.has(codeHash)) continue;
    seen.add(codeHash);
    out.push({
      codeHash,
      label: `PASS-${codeHash.slice(0, 6).toUpperCase()}`,
      maxUses,
    });
  }
  return out;
}

export interface NetworkRuntimeConfig {
  id: NetworkId;
  label: string;
  displayName: string;
  isMainnet: boolean;
  enabled: boolean;
  statusLabel: string;
  arc: {
    chainId: number;
    chainName: string;
    rpcUrl: string;
    rpcUrls: string[];
    usdcAddress: `0x${string}`;
    explorerUrl: string;
    faucetUrl: string | null;
    treasuryPrivateKey: string;
    slabContractAddress: string;
    vaultRouterContractAddress: string;
    maxSingleBuybackUsdc: number;
    allowPublicSponsoredDemo: boolean;
    promoPassCodes: PromoCodeConfig[];
    adminWallets: string[];
  };
  morse: {
    network: NetworkId;
    suiRpcUrl: string;
    privateKey: string;
    publicationSlug: string;
    publicationId: string;
    publisherCapId: string;
    defaultEpochs: number;
    allowPublicAnchor: boolean;
    anchorFreeTrades: boolean;
    uploadRelayUrl: string;
    uploadRelayMaxTipMist: number;
    writeTimeoutMs: number;
    sealApiKey: string;
    sealApiKeyName: string;
    aggregatorUrl: string;
    suiExplorerUrl: string;
    collections: {
      packPools: string;
      packPulls: string;
      grailVaults: string;
    };
  };
  storage: {
    databaseUrl: string;
    databaseUrlUnpooled: string;
    stateFilePath: string;
  };
}

export interface PublicNetworkConfig {
  id: NetworkId;
  label: string;
  displayName: string;
  isMainnet: boolean;
  enabled: boolean;
  statusLabel: string;
  ready: {
    arcTreasuryConfigured: boolean;
    morseConfigured: boolean;
    slabNftConfigured: boolean;
    vaultRouterConfigured: boolean;
    sponsoredDemoAvailable: boolean;
    promoPassEnabled: boolean;
    storageBackend: "postgres" | "json_file";
  };
  arc: {
    chainId: number;
    chainName: string;
    rpcUrls: string[];
    usdcAddress: `0x${string}`;
    explorerUrl: string;
    faucetUrl: string | null;
    treasuryAddress: string;
    slabContractAddress: string | null;
    vaultRouterAddress: string | null;
  };
  walrus: {
    network: NetworkId;
    aggregatorUrl: string;
    suiExplorerUrl: string;
    publicationSlug: string;
    publicationId: string | null;
  };
}

export interface PublicRuntimeConfig {
  defaultNetwork: NetworkId;
  walletConnectProjectId: string;
  networks: Record<NetworkId, PublicNetworkConfig>;
}

const NETWORK_PRESETS: Record<
  NetworkId,
  {
    label: string;
    displayName: string;
    chainId: number;
    chainName: string;
    rpcUrls: string[];
    usdcAddress: `0x${string}`;
    explorerUrl: string;
    faucetUrl: string | null;
    slabContractAddress: string;
    vaultRouterContractAddress: string;
    aggregatorUrl: string;
    suiExplorerUrl: string;
    defaultEpochs: number;
    morsePublicationSlug: string;
    morsePublicationId: string;
    morsePublisherCapId: string;
  }
> = {
  testnet: {
    label: "Testnet",
    displayName: "Arc + Walrus Testnet",
    chainId: 5042002,
    chainName: "Arc Testnet",
    rpcUrls: ["https://arc-testnet.drpc.org", "https://arc-testnet-rpc.publicnode.com"],
    usdcAddress: "0x3600000000000000000000000000000000000000",
    explorerUrl: "https://testnet.arcscan.app",
    faucetUrl: "https://faucet.circle.com",
    slabContractAddress: "0x05b312154c4763e46934fb1e1e2449833dea5d8f",
    vaultRouterContractAddress: "0xe0c656c83c4e194121ac7379ddb6ab5beff981e1",
    aggregatorUrl: "https://aggregator.walrus-testnet.walrus.space",
    suiExplorerUrl: "https://suiscan.xyz/testnet",
    defaultEpochs: 3,
    morsePublicationSlug: "sealpack-gacha-vault",
    morsePublicationId: "0x8079f1410895dbda1362ae01ddd97527617d8e43144cd013e90c9b029d813286",
    morsePublisherCapId: "0x00455f174726759caf37dd6d62d098f36f93da42424c21b85a2882318a32a16d",
  },
  mainnet: {
    label: "Mainnet",
    displayName: "Arc + Walrus Mainnet",
    chainId: 5042,
    chainName: "Arc Mainnet",
    rpcUrls: ["https://rpc.mainnet.arc.io"],
    usdcAddress: "0x3600000000000000000000000000000000000000",
    explorerUrl: "https://explorer.arc.io",
    faucetUrl: null,
    slabContractAddress: "",
    vaultRouterContractAddress: "",
    aggregatorUrl: "https://aggregator.walrus-mainnet.walrus.space",
    suiExplorerUrl: "https://suiscan.xyz/mainnet",
    defaultEpochs: 5,
    morsePublicationSlug: "sealpack-gacha-vault-mainnet",
    morsePublicationId: "0x4f2e35dbf5cfad86f4be9b8135237a067a8be1b8eb8b1b0c743561f5acbcafdc",
    morsePublisherCapId: "0x05f2725a570608ad692d930256d9e16ecd4bc62bef7de102e411a29e97069afb",
  },
};

function envFirst(...names: string[]): string {
  for (const name of names) {
    const val = process.env[name];
    if (val !== undefined && String(val).trim() !== "") {
      return String(val).trim();
    }
  }
  return "";
}

const DEFAULT_MAINNET_UPLOAD_RELAY_URL = "https://upload-relay.mainnet.walrus.space";

function resolveMainnetUploadRelayUrl(raw: string): string {
  const clean = raw.trim();
  if (!clean) return DEFAULT_MAINNET_UPLOAD_RELAY_URL;
  if (/^(none|false|disabled)$/i.test(clean)) return "";
  return clean.replace(/\/$/, "");
}

function buildRpcList(rawPrimary: string, rawExtras: string, presetRpcs: string[]): string[] {
  const combined = [
    rawPrimary,
    ...rawExtras.split(",").map((s) => s.trim()),
    ...presetRpcs,
  ]
    .map((u) => u.trim())
    .filter(Boolean);
  return Array.from(new Set(combined));
}

function buildNetworkConfig(id: NetworkId): NetworkRuntimeConfig {
  const preset = NETWORK_PRESETS[id];
  const isMainnet = id === "mainnet";
  const collections = {
    packPools: "pack-pools",
    packPulls: "pack-pulls",
    grailVaults: "grail-vaults",
  };

  if (!isMainnet) {
    const arcRpcPrimary = envFirst("ARC_TESTNET_RPC_URL", "ARC_RPC_URL") || preset.rpcUrls[0];
    const arcRpcUrls = buildRpcList(
      arcRpcPrimary,
      envFirst("ARC_TESTNET_RPC_URLS"),
      preset.rpcUrls,
    );
    const allowPublicSponsoredDemo =
      (envFirst("ALLOW_PUBLIC_SPONSORED_DEMO") || "false").toLowerCase() === "true";
    const testnetMorseNetwork = parseNetworkId(
      envFirst("SEALPACK_WALRUS_NETWORK", "MORSE_TESTNET_NETWORK", "MORSE_NETWORK"),
      "testnet",
    );
    const useMainnetWalrus = testnetMorseNetwork === "mainnet";
    const morsePreset = NETWORK_PRESETS[testnetMorseNetwork];

    const morseConfigForTestnet: NetworkRuntimeConfig["morse"] = useMainnetWalrus
      ? {
          network: "mainnet",
          suiRpcUrl: envFirst("MORSE_MAINNET_SUI_RPC_URL", "MORSE_SUI_RPC_URL"),
          privateKey: envFirst("MORSE_MAINNET_PRIVATE_KEY", "MORSE_TESTNET_PRIVATE_KEY", "MORSE_PRIVATE_KEY"),
          publicationSlug:
            envFirst("MORSE_MAINNET_PUBLICATION_SLUG") || morsePreset.morsePublicationSlug,
          publicationId:
            envFirst("MORSE_MAINNET_PUBLICATION_ID") || morsePreset.morsePublicationId,
          publisherCapId:
            envFirst("MORSE_MAINNET_PUBLISHER_CAP_ID") || morsePreset.morsePublisherCapId,
          defaultEpochs: Math.max(
            1,
            Number(envFirst("MORSE_MAINNET_DEFAULT_EPOCHS") || 1) || 1,
          ),
          allowPublicAnchor:
            (envFirst("MORSE_MAINNET_ALLOW_PUBLIC_ANCHOR") || "true").toLowerCase() !== "false",
          anchorFreeTrades:
            (envFirst("MORSE_MAINNET_ANCHOR_TRADES") || "false").toLowerCase() === "true",
          uploadRelayUrl: resolveMainnetUploadRelayUrl(
            envFirst("MORSE_MAINNET_UPLOAD_RELAY_URL", "MORSE_UPLOAD_RELAY_URL"),
          ),
          uploadRelayMaxTipMist: Math.max(
            0,
            Number(
              envFirst("MORSE_MAINNET_UPLOAD_RELAY_MAX_TIP_MIST", "MORSE_UPLOAD_RELAY_MAX_TIP_MIST") ||
                10_000_000,
            ) || 10_000_000,
          ),
          writeTimeoutMs: Math.max(
            5_000,
            Number(envFirst("MORSE_MAINNET_WRITE_TIMEOUT_MS", "MORSE_WRITE_TIMEOUT_MS") || 60_000) ||
              60_000,
          ),
          sealApiKey: envFirst("MORSE_MAINNET_SEAL_API_KEY", "MORSE_SEAL_API_KEY"),
          sealApiKeyName:
            envFirst("MORSE_MAINNET_SEAL_API_KEY_NAME", "MORSE_SEAL_API_KEY_NAME") || "X-API-Key",
          aggregatorUrl: (envFirst("WALRUS_MAINNET_AGGREGATOR_URL") || morsePreset.aggregatorUrl).replace(
            /\/$/,
            "",
          ),
          suiExplorerUrl: (envFirst("SUI_MAINNET_EXPLORER_URL") || morsePreset.suiExplorerUrl).replace(
            /\/$/,
            "",
          ),
          collections,
        }
      : {
          network: "testnet",
          suiRpcUrl: envFirst("MORSE_TESTNET_SUI_RPC_URL", "MORSE_SUI_RPC_URL"),
          privateKey: envFirst("MORSE_TESTNET_PRIVATE_KEY", "MORSE_PRIVATE_KEY"),
          publicationSlug:
            envFirst("MORSE_TESTNET_PUBLICATION_SLUG", "MORSE_PUBLICATION_SLUG") ||
            preset.morsePublicationSlug,
          publicationId:
            envFirst("MORSE_TESTNET_PUBLICATION_ID", "MORSE_PUBLICATION_ID") ||
            preset.morsePublicationId,
          publisherCapId:
            envFirst("MORSE_TESTNET_PUBLISHER_CAP_ID", "MORSE_PUBLISHER_CAP_ID") ||
            preset.morsePublisherCapId,
          defaultEpochs: Math.max(
            1,
            Number(envFirst("MORSE_TESTNET_DEFAULT_EPOCHS", "MORSE_DEFAULT_EPOCHS") || preset.defaultEpochs) ||
              preset.defaultEpochs,
          ),
          allowPublicAnchor:
            (envFirst("MORSE_TESTNET_ALLOW_PUBLIC_ANCHOR", "MORSE_ALLOW_PUBLIC_TESTNET_ANCHOR") || "true").toLowerCase() !==
            "false",
          anchorFreeTrades:
            (envFirst("MORSE_TESTNET_ANCHOR_TRADES") || "true").toLowerCase() !== "false",
          uploadRelayUrl: envFirst("MORSE_TESTNET_UPLOAD_RELAY_URL", "MORSE_UPLOAD_RELAY_URL"),
          uploadRelayMaxTipMist: Math.max(
            0,
            Number(
              envFirst("MORSE_TESTNET_UPLOAD_RELAY_MAX_TIP_MIST", "MORSE_UPLOAD_RELAY_MAX_TIP_MIST") ||
                10_000_000,
            ) || 10_000_000,
          ),
          writeTimeoutMs: Math.max(
            5_000,
            Number(envFirst("MORSE_TESTNET_WRITE_TIMEOUT_MS", "MORSE_WRITE_TIMEOUT_MS") || 25_000) ||
              25_000,
          ),
          sealApiKey: envFirst("MORSE_TESTNET_SEAL_API_KEY", "MORSE_SEAL_API_KEY"),
          sealApiKeyName:
            envFirst("MORSE_TESTNET_SEAL_API_KEY_NAME", "MORSE_SEAL_API_KEY_NAME") || "X-API-Key",
          aggregatorUrl: (envFirst("WALRUS_TESTNET_AGGREGATOR_URL") || preset.aggregatorUrl).replace(
            /\/$/,
            "",
          ),
          suiExplorerUrl: (envFirst("SUI_TESTNET_EXPLORER_URL") || preset.suiExplorerUrl).replace(
            /\/$/,
            "",
          ),
          collections,
        };

    return {
      id: "testnet",
      label: preset.label,
      displayName: useMainnetWalrus ? "Arc Testnet + Walrus Mainnet" : preset.displayName,
      isMainnet: false,
      enabled: true,
      statusLabel: "Live",
      arc: {
        chainId: Number(envFirst("ARC_TESTNET_CHAIN_ID", "ARC_CHAIN_ID") || preset.chainId) || preset.chainId,
        chainName: envFirst("ARC_TESTNET_CHAIN_NAME") || preset.chainName,
        rpcUrl: arcRpcUrls[0],
        rpcUrls: arcRpcUrls,
        usdcAddress: (envFirst("ARC_TESTNET_USDC_ADDRESS", "ARC_USDC_ADDRESS") ||
          preset.usdcAddress) as `0x${string}`,
        explorerUrl: (envFirst("ARC_TESTNET_EXPLORER_URL", "ARC_EXPLORER_URL") || preset.explorerUrl).replace(
          /\/$/,
          "",
        ),
        faucetUrl: preset.faucetUrl,
        treasuryPrivateKey: envFirst("ARC_TESTNET_TREASURY_PRIVATE_KEY", "ARC_TREASURY_PRIVATE_KEY"),
        slabContractAddress:
          envFirst("ARC_TESTNET_SLAB_ERC721_CONTRACT", "ARC_SLAB_ERC721_CONTRACT") ||
          preset.slabContractAddress,
        vaultRouterContractAddress:
          envFirst("ARC_TESTNET_VAULT_ROUTER_CONTRACT", "ARC_VAULT_ROUTER_CONTRACT") ||
          preset.vaultRouterContractAddress,
        maxSingleBuybackUsdc: Math.max(
          1,
          Number(envFirst("ARC_TESTNET_MAX_SINGLE_BUYBACK_USDC") || 25) || 25,
        ),
        allowPublicSponsoredDemo,
        promoPassCodes: parsePromoPassCodes(
          envFirst("TESTNET_PROMO_CODES", "SEALPACK_TESTNET_PROMO_CODES"),
        ),
        adminWallets: parseAdminWallets(
          envFirst("SEALPACK_ADMIN_WALLETS", "ADMIN_WALLETS"),
        ),
      },
      morse: morseConfigForTestnet,
      storage: {
        databaseUrl: envFirst("TESTNET_DATABASE_URL", "DATABASE_URL", "POSTGRES_URL"),
        databaseUrlUnpooled: envFirst("TESTNET_DATABASE_URL_UNPOOLED", "DATABASE_URL_UNPOOLED"),
        stateFilePath: resolve(REPO_ROOT, "data", "state.json"),
      },
    };
  }

  // Mainnet configuration is strictly isolated from testnet defaults/DBs/keys.
  const mainnetRpcPrimary = envFirst("ARC_MAINNET_RPC_URL") || preset.rpcUrls[0];
  const mainnetRpcUrls = buildRpcList(
    mainnetRpcPrimary,
    envFirst("ARC_MAINNET_RPC_URLS"),
    preset.rpcUrls,
  );
  const mainnetDefaultEpochs = Math.max(
    1,
    Number(envFirst("MORSE_MAINNET_DEFAULT_EPOCHS") || preset.defaultEpochs) || preset.defaultEpochs,
  );
  const mainnetAllowAnchor =
    (envFirst("MORSE_MAINNET_ALLOW_PUBLIC_ANCHOR") || "true").toLowerCase() !== "false";

  const mainnetEnabled = envFirst("SEALPACK_MAINNET_ENABLED").toLowerCase() === "true";

  return {
    id: "mainnet",
    label: preset.label,
    displayName: preset.displayName,
    isMainnet: true,
    enabled: mainnetEnabled,
    statusLabel: mainnetEnabled ? "Live" : "Coming Soon · Security Audit",
    arc: {
      chainId: Number(envFirst("ARC_MAINNET_CHAIN_ID") || preset.chainId) || preset.chainId,
      chainName: envFirst("ARC_MAINNET_CHAIN_NAME") || preset.chainName,
      rpcUrl: mainnetRpcUrls[0],
      rpcUrls: mainnetRpcUrls,
      usdcAddress: (envFirst("ARC_MAINNET_USDC_ADDRESS") || preset.usdcAddress) as `0x${string}`,
      explorerUrl: (envFirst("ARC_MAINNET_EXPLORER_URL") || preset.explorerUrl).replace(/\/$/, ""),
      faucetUrl: null,
      treasuryPrivateKey: envFirst("ARC_MAINNET_TREASURY_PRIVATE_KEY"),
      slabContractAddress: envFirst("ARC_MAINNET_SLAB_ERC721_CONTRACT") || preset.slabContractAddress,
      vaultRouterContractAddress: envFirst("ARC_MAINNET_VAULT_ROUTER_CONTRACT") || preset.vaultRouterContractAddress,
      maxSingleBuybackUsdc: Math.max(
        1,
        Number(envFirst("ARC_MAINNET_MAX_SINGLE_BUYBACK_USDC") || 25) || 25,
      ),
      allowPublicSponsoredDemo: false,
      promoPassCodes: [],
      adminWallets: parseAdminWallets(envFirst("SEALPACK_MAINNET_ADMIN_WALLETS")),
    },
    morse: {
      network: "mainnet",
      suiRpcUrl: envFirst("MORSE_MAINNET_SUI_RPC_URL"),
      privateKey: envFirst("MORSE_MAINNET_PRIVATE_KEY"),
      publicationSlug: envFirst("MORSE_MAINNET_PUBLICATION_SLUG") || preset.morsePublicationSlug,
      publicationId: envFirst("MORSE_MAINNET_PUBLICATION_ID") || preset.morsePublicationId,
      publisherCapId: envFirst("MORSE_MAINNET_PUBLISHER_CAP_ID") || preset.morsePublisherCapId,
      defaultEpochs: mainnetDefaultEpochs,
      allowPublicAnchor: mainnetAllowAnchor,
      anchorFreeTrades:
        (envFirst("MORSE_MAINNET_ANCHOR_TRADES") || "false").toLowerCase() === "true",
      uploadRelayUrl: resolveMainnetUploadRelayUrl(envFirst("MORSE_MAINNET_UPLOAD_RELAY_URL")),
      uploadRelayMaxTipMist:
        Math.max(0, Number(envFirst("MORSE_MAINNET_UPLOAD_RELAY_MAX_TIP_MIST") || 10_000_000) || 10_000_000),
      writeTimeoutMs: Math.max(
        5_000,
        Number(envFirst("MORSE_MAINNET_WRITE_TIMEOUT_MS", "MORSE_WRITE_TIMEOUT_MS") || 60_000) || 60_000,
      ),
      sealApiKey: envFirst("MORSE_MAINNET_SEAL_API_KEY"),
      sealApiKeyName: envFirst("MORSE_MAINNET_SEAL_API_KEY_NAME") || "X-API-Key",
      aggregatorUrl: (envFirst("WALRUS_MAINNET_AGGREGATOR_URL") || preset.aggregatorUrl).replace(/\/$/, ""),
      suiExplorerUrl: (envFirst("SUI_MAINNET_EXPLORER_URL") || preset.suiExplorerUrl).replace(/\/$/, ""),
      collections,
    },
    storage: {
      databaseUrl: envFirst("MAINNET_DATABASE_URL"),
      databaseUrlUnpooled: envFirst("MAINNET_DATABASE_URL_UNPOOLED"),
      stateFilePath: resolve(REPO_ROOT, "data", "state.mainnet.json"),
    },
  };
}

const networks: Record<NetworkId, NetworkRuntimeConfig> = {
  testnet: buildNetworkConfig("testnet"),
  mainnet: buildNetworkConfig("mainnet"),
};

const rawDefaultNetwork = parseNetworkId(
  envFirst("SEALPACK_DEFAULT_NETWORK", "DEFAULT_NETWORK", "MORSE_NETWORK"),
  "testnet",
);
const defaultNetwork: NetworkId =
  rawDefaultNetwork === "mainnet" && !networks.mainnet.enabled ? "testnet" : rawDefaultNetwork;

const activeNet = networks[defaultNetwork];

export function getNetworkConfig(networkId?: NetworkId): NetworkRuntimeConfig {
  return networks[networkId ?? defaultNetwork];
}

export function toPublicNetworkConfig(
  net: NetworkRuntimeConfig,
  overrides?: {
    treasuryAddress?: string;
    morseConfigured?: boolean;
    publicationId?: string | null;
    sponsoredDemoAvailable?: boolean;
    promoPassEnabled?: boolean;
    slabContractAddress?: string | null;
    vaultRouterContractAddress?: string | null;
  },
): PublicNetworkConfig {
  const slabAddr = overrides?.slabContractAddress ?? (net.arc.slabContractAddress || null);
  const routerAddr = overrides?.vaultRouterContractAddress ?? (net.arc.vaultRouterContractAddress || null);
  return {
    id: net.id,
    label: net.label,
    displayName: net.displayName,
    isMainnet: net.isMainnet,
    enabled: net.enabled,
    statusLabel: net.statusLabel,
    ready: {
      arcTreasuryConfigured: Boolean(net.arc.treasuryPrivateKey || overrides?.treasuryAddress),
      morseConfigured: overrides?.morseConfigured ?? Boolean(net.morse.privateKey),
      slabNftConfigured: Boolean(slabAddr),
      vaultRouterConfigured: Boolean(routerAddr),
      sponsoredDemoAvailable:
        overrides?.sponsoredDemoAvailable ??
        Boolean(!net.isMainnet && net.arc.treasuryPrivateKey && net.arc.allowPublicSponsoredDemo),
      promoPassEnabled:
        overrides?.promoPassEnabled ??
        Boolean(
          !net.isMainnet &&
            (net.arc.treasuryPrivateKey || overrides?.treasuryAddress) &&
            net.arc.promoPassCodes.length > 0,
        ),
      storageBackend: net.storage.databaseUrl ? "postgres" : "json_file",
    },
    arc: {
      chainId: net.arc.chainId,
      chainName: net.arc.chainName,
      rpcUrls: net.arc.rpcUrls,
      usdcAddress: net.arc.usdcAddress,
      explorerUrl: net.arc.explorerUrl,
      faucetUrl: net.arc.faucetUrl,
      treasuryAddress: overrides?.treasuryAddress || "",
      slabContractAddress: slabAddr,
      vaultRouterAddress: routerAddr,
    },
    walrus: {
      network: net.morse.network,
      aggregatorUrl: net.morse.aggregatorUrl,
      suiExplorerUrl: net.morse.suiExplorerUrl,
      publicationSlug: net.morse.publicationSlug,
      publicationId: overrides?.publicationId ?? (net.morse.publicationId || null),
    },
  };
}

export function buildPublicRuntimeConfig(
  resolver?: (id: NetworkId, net: NetworkRuntimeConfig) => Parameters<typeof toPublicNetworkConfig>[1],
): PublicRuntimeConfig {
  return {
    defaultNetwork: CONFIG.defaultNetwork,
    walletConnectProjectId: CONFIG.walletConnectProjectId,
    networks: {
      testnet: toPublicNetworkConfig(networks.testnet, resolver?.("testnet", networks.testnet)),
      mainnet: toPublicNetworkConfig(networks.mainnet, resolver?.("mainnet", networks.mainnet)),
    },
  };
}

const corsAllowedOrigins = envFirst("CORS_ALLOWED_ORIGINS")
  .split(",")
  .map((o) => o.trim().replace(/\/$/, ""))
  .filter(Boolean);

const defaultBindHost =
  envFirst("HOST") ||
  (process.env.RENDER || process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");

export const CONFIG = {
  port: Number(process.env.PORT || 4100),
  host: defaultBindHost,
  corsAllowedOrigins,
  defaultNetwork,
  networks,
  walletConnectProjectId:
    envFirst("WALLETCONNECT_PROJECT_ID", "VITE_WALLETCONNECT_PROJECT_ID") ||
    "b56e18d47c72ab683b10814fe9495694",
  // Legacy flat aliases pointing to defaultNetwork for CLI scripts & backwards compatibility
  databaseUrl: activeNet.storage.databaseUrl,
  databaseUrlUnpooled: activeNet.storage.databaseUrlUnpooled,
  arcRpcUrl: activeNet.arc.rpcUrl,
  arcRpcUrls: activeNet.arc.rpcUrls,
  arcChainId: activeNet.arc.chainId,
  arcUsdcAddress: activeNet.arc.usdcAddress,
  arcExplorerUrl: activeNet.arc.explorerUrl,
  arcTreasuryPrivateKey: activeNet.arc.treasuryPrivateKey,
  arcSlabContractAddress: activeNet.arc.slabContractAddress,
  arcVaultRouterContractAddress: activeNet.arc.vaultRouterContractAddress,
  publicApiBaseUrl: String(process.env.PUBLIC_API_BASE_URL || process.env.RENDER_EXTERNAL_URL || "http://127.0.0.1:4100").trim().replace(/\/$/, ""),
  publicWebBaseUrl: String(
    process.env.PUBLIC_WEB_BASE_URL ||
      corsAllowedOrigins.find((o) => /^https?:\/\//i.test(o)) ||
      process.env.PUBLIC_API_BASE_URL ||
      process.env.RENDER_EXTERNAL_URL ||
      "http://127.0.0.1:4100",
  )
    .trim()
    .replace(/\/$/, ""),
  arcFaucetUrl: activeNet.arc.faucetUrl || "https://faucet.circle.com",
  morseNetwork: activeNet.morse.network,
  morseSuiRpcUrl: activeNet.morse.suiRpcUrl,
  morsePrivateKey: activeNet.morse.privateKey,
  morsePublicationSlug: activeNet.morse.publicationSlug,
  morsePublicationId: activeNet.morse.publicationId,
  morsePublisherCapId: activeNet.morse.publisherCapId,
  morseDefaultEpochs: activeNet.morse.defaultEpochs,
  morseAllowPublicAnchor: activeNet.morse.allowPublicAnchor,
  morseCollections: activeNet.morse.collections,
  adminApiKey: String(process.env.SEALPACK_ADMIN_KEY || "").trim(),
  requireWalletAuth: String(process.env.REQUIRE_WALLET_AUTH ?? "true").trim().toLowerCase() !== "false",
  allowPublicSponsoredDemo: activeNet.arc.allowPublicSponsoredDemo,
  trustProxy: String(process.env.TRUST_PROXY ?? "1").trim(),
  geminiApiKey: String(process.env.GEMINI_API_KEY || "").trim(),
  geminiModel: resolveGeminiModel(process.env.GEMINI_MODEL),
  dataDir: resolve(REPO_ROOT, "data"),
};
