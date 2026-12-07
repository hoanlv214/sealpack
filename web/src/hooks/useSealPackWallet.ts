import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { formatUnits, parseUnits } from "viem";
import {
  useAccount,
  useChainId,
  useDisconnect,
  useReadContract,
  useSignMessage,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import {
  ARC_CHAIN_ID,
  ARC_USDC_ADDRESS,
  ERC20_USDC_ABI,
  openAppKitModal,
} from "../config/reownAppKit";
import {
  api,
  clearStoredAuthSession,
  getStoredAuthSession,
  setStoredAuthSession,
} from "../services/api";

export function useSealPackWallet() {
  const { address: wagmiAddress, isConnected } = useAccount();
  const chainId = useChainId();
  const { switchChainAsync } = useSwitchChain();
  const { disconnect } = useDisconnect();
  const { writeContractAsync } = useWriteContract();
  const { signMessageAsync } = useSignMessage();
  const [authSessionWallet, setAuthSessionWallet] = useState<string | null>(
    () => getStoredAuthSession()?.wallet ?? null,
  );
  const authPromiseRef = useRef<Promise<string> | null>(null);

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

  useEffect(() => {
    const existing = getStoredAuthSession();
    if (!isConnected || !wagmiAddress) {
      if (existing) {
        clearStoredAuthSession();
        setAuthSessionWallet(null);
      }
      return;
    }
    const lower = wagmiAddress.toLowerCase();
    if (existing && existing.wallet !== lower) {
      clearStoredAuthSession();
      setAuthSessionWallet(null);
    } else if (existing && existing.wallet === lower) {
      setAuthSessionWallet(lower);
    }
  }, [isConnected, wagmiAddress]);

  const disconnectWallet = useCallback(() => {
    void api.logoutAuth().catch(() => undefined);
    clearStoredAuthSession();
    setAuthSessionWallet(null);
    disconnect();
    toast.info("Wallet disconnected");
  }, [disconnect]);

  const ensureWalletSession = useCallback(async (): Promise<string> => {
    if (!isConnected || !wagmiAddress) {
      await openAppKitModal("Connect");
      throw new Error("Connect your wallet via Reown and sign in to authorize this action.");
    }
    const lower = wagmiAddress.toLowerCase();
    const existing = getStoredAuthSession();
    if (existing && existing.wallet === lower && existing.token) {
      setAuthSessionWallet(lower);
      return existing.token;
    }
    if (authPromiseRef.current) {
      return authPromiseRef.current;
    }

    const p = (async () => {
      const nonceRes = await api.requestAuthNonce(wagmiAddress);
      const signature = await signMessageAsync({ message: nonceRes.message });
      const verified = await api.verifyAuthSignature(wagmiAddress, nonceRes.nonce, signature);
      setStoredAuthSession({
        wallet: verified.wallet,
        token: verified.token,
        expiresAt: verified.expiresAt,
      });
      setAuthSessionWallet(verified.wallet);
      toast.success("Wallet session verified (24h)");
      return verified.token;
    })();

    authPromiseRef.current = p;
    try {
      return await p;
    } finally {
      authPromiseRef.current = null;
    }
  }, [isConnected, signMessageAsync, wagmiAddress]);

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
    authSessionWallet,
    usdcBalance,
    refetchBalance,
    openConnectModal,
    openAccountModal,
    switchToArc,
    disconnectWallet,
    ensureWalletSession,
    sendArcUsdc,
  };
}
