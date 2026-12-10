import { createAppKit, type AppKit } from "@reown/appkit/react";
import { defineChain, type AppKitNetwork } from "@reown/appkit/networks";
import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { parseAbi } from "viem";
import type {
  NetworkId,
  PublicNetworkConfig,
  PublicRuntimeConfig,
} from "./networkConfig";

export const ERC20_USDC_ABI = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function transfer(address to, uint256 value) returns (bool)",
]);

let wagmiAdapterInstance: WagmiAdapter | null = null;
let appKitInstance: AppKit | null = null;
let chainsByNetwork: Record<NetworkId, AppKitNetwork> | null = null;

function buildAppKitChain(net: PublicNetworkConfig): AppKitNetwork {
  return defineChain({
    id: net.arc.chainId,
    name: net.arc.chainName,
    chainNamespace: "eip155",
    caipNetworkId: `eip155:${net.arc.chainId}`,
    nativeCurrency: {
      name: "USDC",
      symbol: "USDC",
      decimals: 18,
    },
    rpcUrls: {
      default: {
        http: net.arc.rpcUrls,
      },
    },
    blockExplorers: {
      default: {
        name: net.isMainnet ? "ArcScan" : "ArcScan Testnet",
        url: net.arc.explorerUrl,
      },
    },
    testnet: !net.isMainnet,
  });
}

export function initReownAppKit(
  runtimeConfig: PublicRuntimeConfig,
  initialNetwork: NetworkId,
): void {
  if (appKitInstance && wagmiAdapterInstance) {
    return;
  }

  const testnetChain = buildAppKitChain(runtimeConfig.networks.testnet);
  const mainnetChain = buildAppKitChain(runtimeConfig.networks.mainnet);
  chainsByNetwork = {
    testnet: testnetChain,
    mainnet: mainnetChain,
  };

  const orderedNetworks: [AppKitNetwork, ...AppKitNetwork[]] =
    initialNetwork === "mainnet"
      ? [mainnetChain, testnetChain]
      : [testnetChain, mainnetChain];

  const projectId =
    runtimeConfig.walletConnectProjectId ||
    (import.meta.env.VITE_WALLETCONNECT_PROJECT_ID as string) ||
    "";

  wagmiAdapterInstance = new WagmiAdapter({
    networks: orderedNetworks,
    projectId,
    ssr: false,
  });

  const appOrigin =
    typeof window !== "undefined"
      ? window.location.origin
      : "https://sealpack.vercel.app";

  appKitInstance = createAppKit({
    adapters: [wagmiAdapterInstance],
    networks: orderedNetworks,
    defaultNetwork: chainsByNetwork[initialNetwork],
    metadata: {
      name: "SealPack",
      description:
        "Provably Fair Sealed Gacha Packs & Crowd-Funded Grail Vault on Arc & Walrus",
      url:
        typeof window !== "undefined"
          ? window.location.origin
          : "http://localhost:5175",
      icons: [
        typeof window !== "undefined"
          ? `${window.location.origin}/apple-touch-icon.png`
          : "https://sealpack.vercel.app/apple-touch-icon.png",
      ],
    },
    projectId,
    termsConditionsUrl: `${appOrigin}/terms`,
    privacyPolicyUrl: `${appOrigin}/privacy`,
    features: {
      analytics: false,
      email: false,
      socials: [],
    },
    themeMode: "dark",
    themeVariables: {
      "--w3m-accent": "#c7f284",
      "--w3m-border-radius-master": "2px",
    },
  });
}

export function getWagmiConfig() {
  if (!wagmiAdapterInstance) {
    throw new Error("Reown WagmiAdapter is not initialized yet.");
  }
  return wagmiAdapterInstance.wagmiConfig;
}

export async function openAppKitModal(
  view?: "Connect" | "Account" | "Networks",
): Promise<void> {
  if (!appKitInstance) {
    throw new Error("Reown AppKit is not initialized yet.");
  }
  await appKitInstance.open(view ? { view } : undefined);
}

export async function closeAppKitModal(): Promise<void> {
  if (!appKitInstance) return;
  await appKitInstance.close();
}

export async function switchAppKitNetwork(networkId: NetworkId): Promise<void> {
  if (!appKitInstance || !chainsByNetwork) return;
  const targetChain = chainsByNetwork[networkId];
  if (!targetChain) return;
  await appKitInstance.switchNetwork(targetChain, { throwOnFailure: false });
}
