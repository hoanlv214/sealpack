import { createPublicClient, fallback, formatUnits, http } from "viem";
import {
  ARC_EXPLORER_URL,
  ARC_RPC_FALLBACK,
  ARC_RPC_PRIMARY,
  ARC_USDC_ADDRESS,
  ERC20_USDC_ABI,
} from "../config/reownAppKit";

export { ARC_EXPLORER_URL };

const arcReadClient = createPublicClient({
  transport: fallback([http(ARC_RPC_PRIMARY), http(ARC_RPC_FALLBACK)]),
});

export function shortAddr(addr?: string | null): string {
  if (!addr) return "—";
  if (addr.length <= 14) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function arcTxUrl(txHash: string): string {
  return `${ARC_EXPLORER_URL}/tx/${txHash}`;
}

export async function fetchWalletUsdcBalance(address: string): Promise<number> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return 0;
  try {
    const raw = await arcReadClient.readContract({
      address: ARC_USDC_ADDRESS,
      abi: ERC20_USDC_ABI,
      functionName: "balanceOf",
      args: [address as `0x${string}`],
    });
    return Math.round(Number(formatUnits(raw, 6)) * 10000) / 10000;
  } catch {
    return 0;
  }
}
