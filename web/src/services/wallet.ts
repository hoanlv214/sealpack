import { createPublicClient, fallback, formatUnits, http } from "viem";
import { getNetworkConfig, type NetworkId } from "../config/networkConfig";
import { ERC20_USDC_ABI } from "../config/reownAppKit";

const clientCache = new Map<string, ReturnType<typeof createPublicClient>>();

function getReadClient(networkId?: NetworkId) {
  const net = getNetworkConfig(networkId);
  const cacheKey = `${net.id}:${net.arc.chainId}:${net.arc.rpcUrls.join(",")}`;
  const existing = clientCache.get(cacheKey);
  if (existing) return existing;

  const client = createPublicClient({
    transport: fallback(net.arc.rpcUrls.map((url) => http(url))),
  });
  clientCache.set(cacheKey, client);
  return client;
}

export function shortAddr(addr?: string | null): string {
  if (!addr) return "—";
  if (addr.length <= 14) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function arcTxUrl(txHash: string, networkId?: NetworkId): string {
  const net = getNetworkConfig(networkId);
  return `${net.arc.explorerUrl}/tx/${txHash}`;
}

export function isValidEvmAddress(addr?: string | null): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(String(addr || "").trim());
}

export async function fetchWalletUsdcBalance(
  address: string,
  networkId?: NetworkId,
): Promise<number> {
  if (!isValidEvmAddress(address)) return 0;
  try {
    const net = getNetworkConfig(networkId);
    const client = getReadClient(net.id);
    const raw = await client.readContract({
      address: net.arc.usdcAddress,
      abi: ERC20_USDC_ABI,
      functionName: "balanceOf",
      args: [address as `0x${string}`],
    });
    return Math.round(Number(formatUnits(raw, 6)) * 10000) / 10000;
  } catch {
    return 0;
  }
}
