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
import { ERC20_USDC_ABI, openAppKitModal } from "../config/reownAppKit";
import {
  SEALPACK_VAULT_ROUTER_ABI,
  machineIdToIndex,
  toBytes32Anchor,
} from "../config/vaultRouterAbi";
import { useNetwork } from "../context/NetworkContext";
import {
  api,
  clearStoredAuthSession,
  getStoredAuthSession,
  setStoredAuthSession,
} from "../services/api";

export function useSealPackWallet() {
  const { activeNetwork, networkConfig } = useNetwork();
  const targetChainId = networkConfig.arc.chainId;
  const targetChainName = networkConfig.arc.chainName;
  const targetUsdcAddress = networkConfig.arc.usdcAddress;
  const targetVaultRouter = networkConfig.arc.vaultRouterAddress || null;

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
  const isWrongNetwork = Boolean(isConnected && chainId !== targetChainId);

  const { data: rawBalance, refetch: refetchBalance } = useReadContract({
    address: targetUsdcAddress,
    abi: ERC20_USDC_ABI,
    functionName: "balanceOf",
    args: wagmiAddress ? [wagmiAddress] : undefined,
    chainId: targetChainId,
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
      toast.success(`Wallet connected on ${targetChainName}`);
    }
    prevConnectedRef.current = isConnected;
  }, [isConnected, wagmiAddress, targetChainName]);

  const openConnectModal = useCallback(async () => {
    await openAppKitModal("Connect");
  }, []);

  const openAccountModal = useCallback(async () => {
    await openAppKitModal("Account");
  }, []);

  const switchToArc = useCallback(async () => {
    await switchChainAsync({ chainId: targetChainId });
    toast.success(`Switched network to ${targetChainName}`);
  }, [switchChainAsync, targetChainId, targetChainName]);

  useEffect(() => {
    const existing = getStoredAuthSession();
    if (!isConnected || !wagmiAddress) {
      if (existing) {
        clearStoredAuthSession();
      }
      setAuthSessionWallet(null);
      return;
    }
    const lower = wagmiAddress.toLowerCase();
    if (existing && existing.wallet !== lower) {
      clearStoredAuthSession();
      setAuthSessionWallet(null);
    } else if (existing && existing.wallet === lower) {
      setAuthSessionWallet(lower);
    } else {
      setAuthSessionWallet(null);
    }
  }, [activeNetwork, isConnected, wagmiAddress]);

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
      toast.success(`Wallet session verified on ${targetChainName} (24h)`);
      return verified.token;
    })();

    authPromiseRef.current = p;
    try {
      return await p;
    } finally {
      authPromiseRef.current = null;
    }
  }, [isConnected, signMessageAsync, targetChainName, wagmiAddress]);

  const sendArcUsdc = useCallback(
    async (treasuryAddress: string, amountUsdc: number): Promise<string> => {
      if (!isConnected || !wagmiAddress) {
        await openAppKitModal("Connect");
        throw new Error(`Connect your wallet first to pay with ${targetChainName} USDC.`);
      }
      if (chainId !== targetChainId) {
        await switchChainAsync({ chainId: targetChainId });
      }
      const txHash = await writeContractAsync({
        address: targetUsdcAddress,
        abi: ERC20_USDC_ABI,
        functionName: "transfer",
        args: [treasuryAddress as `0x${string}`, parseUnits(amountUsdc.toFixed(6), 6)],
        chainId: targetChainId,
      });
      void refetchBalance();
      return txHash;
    },
    [
      chainId,
      isConnected,
      refetchBalance,
      switchChainAsync,
      targetChainId,
      targetChainName,
      targetUsdcAddress,
      wagmiAddress,
      writeContractAsync,
    ],
  );

  const sendNativeRouterTx = useCallback(
    async (params: {
      functionName: "openPack" | "contributeVault" | "createBattle" | "joinBattle" | "createGiftPack";
      args: readonly unknown[];
      amountUsdc: number;
      fallbackTreasury: string;
    }): Promise<string> => {
      if (!targetVaultRouter || !/^0x[0-9a-fA-F]{40}$/.test(targetVaultRouter)) {
        return sendArcUsdc(params.fallbackTreasury, params.amountUsdc);
      }
      if (!isConnected || !wagmiAddress) {
        await openAppKitModal("Connect");
        throw new Error(`Connect your wallet first to pay with ${targetChainName} USDC.`);
      }
      if (chainId !== targetChainId) {
        await switchChainAsync({ chainId: targetChainId });
      }
      const valueWei = parseUnits(params.amountUsdc.toFixed(6), 18);
      const txHash = await writeContractAsync({
        address: targetVaultRouter as `0x${string}`,
        abi: SEALPACK_VAULT_ROUTER_ABI,
        functionName: params.functionName,
        args: params.args as never,
        value: valueWei,
        chainId: targetChainId,
      });
      void refetchBalance();
      return txHash;
    },
    [
      chainId,
      isConnected,
      refetchBalance,
      sendArcUsdc,
      switchChainAsync,
      targetChainId,
      targetChainName,
      targetVaultRouter,
      wagmiAddress,
      writeContractAsync,
    ],
  );

  const openPackViaRouter = useCallback(
    async (params: {
      machineId: "spark" | "nova" | "sovereign";
      packCount: 1 | 3 | 5;
      poolId: string;
      walrusCommitHash?: string | null;
      totalCostUsdc: number;
      fallbackTreasury: string;
    }): Promise<string> =>
      sendNativeRouterTx({
        functionName: "openPack",
        args: [
          machineIdToIndex(params.machineId),
          params.packCount,
          toBytes32Anchor(params.poolId),
          toBytes32Anchor(params.walrusCommitHash || params.poolId),
        ],
        amountUsdc: params.totalCostUsdc,
        fallbackTreasury: params.fallbackTreasury,
      }),
    [sendNativeRouterTx],
  );

  const contributeVaultViaRouter = useCallback(
    async (params: {
      vaultId: string;
      walrusCommitHash?: string | null;
      amountUsdc: number;
      fallbackTreasury: string;
    }): Promise<string> =>
      sendNativeRouterTx({
        functionName: "contributeVault",
        args: [
          toBytes32Anchor(params.vaultId),
          toBytes32Anchor(params.walrusCommitHash || params.vaultId),
        ],
        amountUsdc: params.amountUsdc,
        fallbackTreasury: params.fallbackTreasury,
      }),
    [sendNativeRouterTx],
  );

  const createBattleViaRouter = useCallback(
    async (params: {
      battleRef: string;
      machineId: "spark" | "nova" | "sovereign";
      packCount: 1 | 3 | 5;
      entryCostUsdc: number;
      fallbackTreasury: string;
    }): Promise<string> =>
      sendNativeRouterTx({
        functionName: "createBattle",
        args: [
          toBytes32Anchor(params.battleRef),
          machineIdToIndex(params.machineId),
          params.packCount,
        ],
        amountUsdc: params.entryCostUsdc,
        fallbackTreasury: params.fallbackTreasury,
      }),
    [sendNativeRouterTx],
  );

  const joinBattleViaRouter = useCallback(
    async (params: {
      battleId: string;
      entryCostUsdc: number;
      fallbackTreasury: string;
    }): Promise<string> =>
      sendNativeRouterTx({
        functionName: "joinBattle",
        args: [toBytes32Anchor(params.battleId)],
        amountUsdc: params.entryCostUsdc,
        fallbackTreasury: params.fallbackTreasury,
      }),
    [sendNativeRouterTx],
  );

  const createGiftPackViaRouter = useCallback(
    async (params: {
      giftRef: string;
      recipient: string;
      machineId: "spark" | "nova" | "sovereign";
      packCount: 1 | 3 | 5;
      totalCostUsdc: number;
      fallbackTreasury: string;
    }): Promise<string> =>
      sendNativeRouterTx({
        functionName: "createGiftPack",
        args: [
          toBytes32Anchor(params.giftRef),
          params.recipient as `0x${string}`,
          machineIdToIndex(params.machineId),
          params.packCount,
        ],
        amountUsdc: params.totalCostUsdc,
        fallbackTreasury: params.fallbackTreasury,
      }),
    [sendNativeRouterTx],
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
    openPackViaRouter,
    contributeVaultViaRouter,
    createBattleViaRouter,
    joinBattleViaRouter,
    createGiftPackViaRouter,
  };
}
