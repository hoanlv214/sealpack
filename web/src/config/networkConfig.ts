export type NetworkId = "testnet" | "mainnet";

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
    vaultRouterConfigured?: boolean;
    sponsoredDemoAvailable: boolean;
    promoPassEnabled?: boolean;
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
    vaultRouterAddress?: string | null;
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

const ACTIVE_NETWORK_STORAGE_KEY = "sealpack.activeNetwork";

const API_BASE_URL = (
  (import.meta.env.VITE_API_BASE_URL as string | undefined) || ""
)
  .trim()
  .replace(/\/$/, "");

export function apiUrl(path: string): string {
  if (!API_BASE_URL || /^https?:\/\//i.test(path)) return path;
  return `${API_BASE_URL}${path.startsWith("/") ? path : `/${path}`}`;
}

let runtimeConfigCache: PublicRuntimeConfig | null = null;
let activeNetworkIdCache: NetworkId | null = null;

function parseNetworkIdOrNull(raw: unknown): NetworkId | null {
  const clean = String(raw || "").trim().toLowerCase();
  if (clean === "testnet" || clean === "mainnet") return clean;
  return null;
}

export function resolveInitialNetwork(runtimeConfig: PublicRuntimeConfig): NetworkId {
  if (typeof window !== "undefined") {
    try {
      const fromUrl = parseNetworkIdOrNull(
        new URLSearchParams(window.location.search).get("network"),
      );
      if (fromUrl && runtimeConfig.networks[fromUrl]?.enabled) {
        setActiveNetworkId(fromUrl);
        return fromUrl;
      }
      const fromStorage = parseNetworkIdOrNull(
        window.localStorage.getItem(ACTIVE_NETWORK_STORAGE_KEY),
      );
      if (fromStorage && runtimeConfig.networks[fromStorage]?.enabled) {
        setActiveNetworkId(fromStorage);
        return fromStorage;
      }
    } catch {
      // Ignore storage / URL read errors
    }
  }
  const preferred = runtimeConfig.defaultNetwork || "testnet";
  const resolved = runtimeConfig.networks[preferred]?.enabled ? preferred : "testnet";
  setActiveNetworkId(resolved);
  return resolved;
}

export async function loadRuntimeConfig(): Promise<PublicRuntimeConfig> {
  const res = await fetch(apiUrl("/api/config"), {
    headers: { Accept: "application/json" },
  });
  const payload = (await res.json().catch(() => ({}))) as Partial<PublicRuntimeConfig> & {
    ok?: boolean;
    error?: string;
  };
  if (
    !res.ok ||
    !payload.networks?.testnet?.arc?.chainId ||
    !payload.networks?.mainnet?.arc?.chainId
  ) {
    throw new Error(
      payload.error || `Failed to load SealPack runtime config (${res.status}).`,
    );
  }
  const normalized: PublicRuntimeConfig = {
    defaultNetwork: parseNetworkIdOrNull(payload.defaultNetwork) || "testnet",
    walletConnectProjectId: String(payload.walletConnectProjectId || ""),
    networks: payload.networks,
  };
  runtimeConfigCache = normalized;
  if (!activeNetworkIdCache) {
    resolveInitialNetwork(normalized);
  }
  return normalized;
}

export function getRuntimeConfig(): PublicRuntimeConfig {
  if (!runtimeConfigCache) {
    throw new Error("SealPack runtime config has not been loaded yet.");
  }
  return runtimeConfigCache;
}

export function getActiveNetworkId(): NetworkId {
  if (activeNetworkIdCache) return activeNetworkIdCache;
  if (runtimeConfigCache) {
    return runtimeConfigCache.defaultNetwork;
  }
  return "testnet";
}

export function setActiveNetworkId(networkId: NetworkId): void {
  activeNetworkIdCache = networkId;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(ACTIVE_NETWORK_STORAGE_KEY, networkId);
    } catch {
      // Ignore storage write errors
    }
  }
}

export function getNetworkConfig(networkId?: NetworkId): PublicNetworkConfig {
  const cfg = getRuntimeConfig();
  return cfg.networks[networkId ?? getActiveNetworkId()];
}
