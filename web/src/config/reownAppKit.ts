import { createAppKit } from "@reown/appkit/react";
import { defineChain, type AppKitNetwork } from "@reown/appkit/networks";
import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { parseAbi } from "viem";

export const ARC_CHAIN_ID = 5042002;
export const ARC_RPC_PRIMARY = "https://arc-testnet.drpc.org";
export const ARC_RPC_FALLBACK = "https://arc-testnet-rpc.publicnode.com";
export const ARC_EXPLORER_URL = "https://testnet.arcscan.app";
export const ARC_USDC_ADDRESS = "0x3600000000000000000000000000000000000000" as const;

export const ERC20_USDC_ABI = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function transfer(address to, uint256 value) returns (bool)",
]);

export const arcTestnetChain: AppKitNetwork = defineChain({
  id: ARC_CHAIN_ID,
  name: "Arc Testnet",
  chainNamespace: "eip155",
  caipNetworkId: `eip155:${ARC_CHAIN_ID}`,
  nativeCurrency: {
    name: "USDC",
    symbol: "USDC",
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: [ARC_RPC_PRIMARY, ARC_RPC_FALLBACK],
    },
  },
  blockExplorers: {
    default: {
      name: "ArcScan Testnet",
      url: ARC_EXPLORER_URL,
    },
  },
});

export const projectId =
  (import.meta.env.VITE_WALLETCONNECT_PROJECT_ID as string) ||
  "b56e18d47c72ab683b10814fe9495694";

export const wagmiAdapter = new WagmiAdapter({
  networks: [arcTestnetChain],
  projectId,
  ssr: false,
});

export const appKit = createAppKit({
  adapters: [wagmiAdapter],
  networks: [arcTestnetChain],
  defaultNetwork: arcTestnetChain,
  metadata: {
    name: "SealPack",
    description: "Provably Fair Sealed Gacha Packs & Crowd-Funded Grail Vault on Arc Testnet & Walrus",
    url: typeof window !== "undefined" ? window.location.origin : "http://localhost:5175",
    icons: [],
  },
  projectId,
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

export async function openAppKitModal(view?: "Connect" | "Account" | "Networks"): Promise<void> {
  await appKit.open(view ? { view } : undefined);
}

export async function closeAppKitModal(): Promise<void> {
  await appKit.close();
}
