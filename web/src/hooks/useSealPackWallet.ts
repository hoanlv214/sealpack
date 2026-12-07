import { useCallback, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { formatUnits, parseUnits } from "viem";
import {
  useAccount,
  useChainId,
  useDisconnect,
  useReadContract,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import {
  ARC_CHAIN_ID,
  ARC_USDC_ADDRESS,
  ERC20_USDC_ABI,
  openAppKitModal,
} from "../config/reownAppKit";

export function useSealPackWallet() {
  const { address: wagmiAddress, isConnected } = useAccount();
  const chainId = useChainId();
  const { switchChainAsync } = useSwitchChain();
  const { disconnect } = useDisconnect();
  const { writeContractAsync } = useWriteContract();

  const address = wagmiAddress ?? "";
  const isWrongNetwork = Boolean(isConnected && chainId !== ARC_CHAIN_ID);

  const { data: rawBalance, refetch: refetchBalance } = useReadContract({
    address: ARC_USDC_ADDRESS,
    abi: ERC20_USDC_ABI,
    functionName: "balanceOf",
    args: wagmiAddress ? [wagmiAddress] : undefined,
    chainId: ARC_CHAIN_ID,
    query: {
      enabled: Boolean(wagmiAddress),
    },
  });

  const usdcBalance = useMemo(() => {
    if (rawBalance === undefined) return 0;
    return Math.round(Number(formatUnits(rawBalance, 6)) * 10000) / 10000;
  }, [rawBalance]);

  const prevConnectedRef = useRef<boolean>(isConnected);
  useEffect(() => {
    if (!prevConnectedRef.current && isConnected && wagmiAddress) {
      toast.success("Wallet connected on Arc Testnet");
    }
    prevConnectedRef.current = isConnected;
  }, [isConnected, wagmiAddress]);

  const openConnectModal = useCallback(async () => {
    await openAppKitModal("Connect");
  }, []);

  const openAccountModal = useCallback(async () => {
    await openAppKitModal("Account");
  }, []);

  const switchToArc = useCallback(async () => {
    await switchChainAsync({ chainId: ARC_CHAIN_ID });
    toast.success("Switched network to Arc Testnet");
  }, [switchChainAsync]);

  const disconnectWallet = useCallback(() => {
    disconnect();
    toast.info("Wallet disconnected");
  }, [disconnect]);

  const sendArcUsdc = useCallback(
    async (treasuryAddress: string, amountUsdc: number): Promise<string> => {
      if (!isConnected || !wagmiAddress) {
        await openAppKitModal("Connect");
        throw new Error("Connect your wallet first to pay with Arc USDC.");
      }
      if (chainId !== ARC_CHAIN_ID) {
        await switchChainAsync({ chainId: ARC_CHAIN_ID });
      }
      const txHash = await writeContractAsync({
        address: ARC_USDC_ADDRESS,
        abi: ERC20_USDC_ABI,
        functionName: "transfer",
        args: [treasuryAddress as `0x${string}`, parseUnits(amountUsdc.toFixed(6), 6)],
        chainId: ARC_CHAIN_ID,
      });
      void refetchBalance();
      return txHash;
    },
    [chainId, isConnected, refetchBalance, switchChainAsync, wagmiAddress, writeContractAsync],
  );

  return {
    address,
    isConnected,
    isWrongNetwork,
    usdcBalance,
    refetchBalance,
    openConnectModal,
    openAccountModal,
    switchToArc,
    disconnectWallet,
    sendArcUsdc,
  };
}
