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
  onAuthSessionCleared,
  setStoredAuthSession,
  type StoredAuthSession,
} from "../services/api";

export function useSealPackWallet() {
  const { activeNetwork, networkConfig } = useNetwork();
  const targetChainId = networkConfig.arc.chainId;
  const targetChainName = networkConfig.arc.chainName;
  const targetUsdcAddress = networkConfig.arc.usdcAddress;
  const targetVaultRouter = networkConfig.arc.vaultRouterAddress || null;

  const { address: wagmiAddress, isConnected: isRealWalletConnected } = useAccount();
  const chainId = useChainId();
  const { switchChainAsync } = useSwitchChain();
  const { disconnect, disconnectAsync } = useDisconnect();
  const { writeContractAsync } = useWriteContract();
  const { signMessageAsync } = useSignMessage();
  const [authSessionWallet, setAuthSessionWallet] = useState<string | null>(
    () => getStoredAuthSession()?.wallet ?? null,
  );
  const [promoSession, setPromoSession] = useState<StoredAuthSession | null>(() => {
    const existing = getStoredAuthSession();
    return existing?.authMode === "promo" ? existing : null;
  });
  const [isAdminWallet, setIsAdminWallet] = useState(false);
  const authPromiseRef = useRef<Promise<string> | null>(null);
  const switchingToPromoRef = useRef(false);
  const adminCheckSeqRef = useRef(0);
  const adminScopeRef = useRef<string | null>(null);

  const isPromoSession = Boolean(
    !isRealWalletConnected &&
      !networkConfig.isMainnet &&
      promoSession?.authMode === "promo" &&
      promoSession.token &&
      promoSession.wallet,
  );
  const address = wagmiAddress ?? (isPromoSession ? promoSession?.wallet ?? "" : "");
  const isConnected = Boolean(isRealWalletConnected || isPromoSession);
  const isWrongNetwork = Boolean(isRealWalletConnected && chainId !== targetChainId);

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

  const prevConnectedRef = useRef<boolean>(isRealWalletConnected);
  useEffect(() => {
    if (!prevConnectedRef.current && isRealWalletConnected && wagmiAddress) {
      toast.success(`Wallet connected on ${targetChainName}`);
    }
    prevConnectedRef.current = isRealWalletConnected;
  }, [isRealWalletConnected, wagmiAddress, targetChainName]);

  const openConnectModal = useCallback(async () => {
    await openAppKitModal(isRealWalletConnected ? "Account" : "Connect");
  }, [isRealWalletConnected]);

  const openAccountModal = useCallback(async () => {
    await openAppKitModal("Account");
  }, []);

  const switchToArc = useCallback(async () => {
    await switchChainAsync({ chainId: targetChainId });
    toast.success(`Switched network to ${targetChainName}`);
  }, [switchChainAsync, targetChainId, targetChainName]);

  const refreshPromoStatus = useCallback(async () => {
    const existing = getStoredAuthSession();
    if (!existing || existing.authMode !== "promo") {
      setPromoSession(null);
      return;
    }
    if (networkConfig.isMainnet) {
      clearStoredAuthSession();
      setPromoSession(null);
      setAuthSessionWallet(null);
      return;
    }
    try {
      const me = await api.getAuthMe();
      if (!me.authenticated || me.authMode !== "promo" || !me.wallet) {
        clearStoredAuthSession();
        setPromoSession(null);
        setAuthSessionWallet(null);
        return;
      }
      const next: StoredAuthSession = {
        ...existing,
        wallet: me.wallet,
        authMode: "promo",
        promoLabel: me.promoLabel ?? existing.promoLabel,
        promoRemaining: me.promoRemaining ?? existing.promoRemaining,
        promoMaxUses: me.promoMaxUses ?? existing.promoMaxUses,
        expiresAt: me.expiresAt ?? existing.expiresAt,
      };
      setStoredAuthSession(next);
      setPromoSession(next);
      setAuthSessionWallet(me.wallet);
    } catch {
      // keep local state if transient network hiccup
    }
  }, [networkConfig.isMainnet]);

  useEffect(() => {
    return onAuthSessionCleared(() => {
      setPromoSession(null);
      setAuthSessionWallet(null);
    });
  }, []);

  useEffect(() => {
    if (switchingToPromoRef.current) return;
    const existing = getStoredAuthSession();
    if (!isRealWalletConnected || !wagmiAddress) {
      if (existing?.authMode === "promo" && !networkConfig.isMainnet) {
        setPromoSession(existing);
        setAuthSessionWallet(existing.wallet);
        void refreshPromoStatus();
        return;
      }
      if (existing) {
        clearStoredAuthSession();
      }
      setPromoSession(null);
      setAuthSessionWallet(null);
      return;
    }
    setPromoSession(null);
    const lower = wagmiAddress.toLowerCase();
    if (existing && existing.wallet !== lower) {
      clearStoredAuthSession();
      setAuthSessionWallet(null);
    } else if (existing && existing.wallet === lower) {
      setAuthSessionWallet(lower);
    } else {
      setAuthSessionWallet(null);
    }
  }, [activeNetwork, isRealWalletConnected, wagmiAddress, networkConfig.isMainnet, refreshPromoStatus]);

  const refreshAdminEligibility = useCallback(async (): Promise<boolean> => {
    const seq = ++adminCheckSeqRef.current;
    if (!isRealWalletConnected || !wagmiAddress || networkConfig.isMainnet) {
      adminScopeRef.current = null;
      setIsAdminWallet(false);
      return false;
    }
    const scopeKey = `${activeNetwork}:${wagmiAddress.toLowerCase()}`;
    if (adminScopeRef.current !== scopeKey) {
      setIsAdminWallet(false);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await api.checkAdminPromoEligibility(wagmiAddress);
        if (seq !== adminCheckSeqRef.current) return false;
        adminScopeRef.current = scopeKey;
        const eligible = Boolean(res.isAdminWallet);
        setIsAdminWallet(eligible);
        return eligible;
      } catch {
        if (seq !== adminCheckSeqRef.current) return false;
        if (attempt === 0) {
          await new Promise<void>((resolve) => {
            window.setTimeout(resolve, 1200);
          });
          if (seq !== adminCheckSeqRef.current) return false;
        }
      }
    }
    if (seq === adminCheckSeqRef.current && adminScopeRef.current !== scopeKey) {
      setIsAdminWallet(false);
    }
    return false;
  }, [activeNetwork, isRealWalletConnected, wagmiAddress, networkConfig.isMainnet]);

  useEffect(() => {
    void refreshAdminEligibility();
    return () => {
      adminCheckSeqRef.current += 1;
    };
  }, [refreshAdminEligibility]);

  const signAdminMessage = useCallback(
    async (message: string): Promise<string> => {
      if (!isRealWalletConnected || !wagmiAddress) {
        await openAppKitModal("Connect");
        throw new Error("Connect your Admin Wallet first to sign authorization.");
      }
      return signMessageAsync({ message });
    },
    [isRealWalletConnected, signMessageAsync, wagmiAddress],
  );

  const activatePromoPass = useCallback(
    async (code: string): Promise<StoredAuthSession> => {
      if (networkConfig.isMainnet) {
        throw new Error("Promo Pass is disabled on Mainnet.");
      }
      const res = await api.redeemPromoPass(code);
      const next: StoredAuthSession = {
        wallet: res.wallet,
        token: res.token,
        expiresAt: res.expiresAt,
        authMode: "promo",
        promoLabel: res.promoLabel,
        promoRemaining: res.promoRemaining,
        promoMaxUses: res.promoMaxUses,
      };
      switchingToPromoRef.current = true;
      try {
        if (isRealWalletConnected) {
          await disconnectAsync().catch(() => {
            disconnect();
          });
        }
        setStoredAuthSession(next);
        setPromoSession(next);
        setAuthSessionWallet(res.wallet);
      } finally {
        switchingToPromoRef.current = false;
      }
      toast.success(`Promo Pass activated (${res.promoRemaining}/${res.promoMaxUses} demo actions left)`);
      return next;
    },
    [disconnect, disconnectAsync, isRealWalletConnected, networkConfig.isMainnet],
  );

  const exitPromoPass = useCallback(() => {
    void api.logoutAuth().catch(() => undefined);
    clearStoredAuthSession();
    setPromoSession(null);
    setAuthSessionWallet(null);
    toast.info("Exited Promo Pass session");
  }, []);

  const disconnectWallet = useCallback(() => {
    if (isPromoSession) {
      exitPromoPass();
      return;
    }
    void api.logoutAuth().catch(() => undefined);
    clearStoredAuthSession();
    setPromoSession(null);
    setAuthSessionWallet(null);
    disconnect();
    toast.info("Wallet disconnected");
  }, [disconnect, exitPromoPass, isPromoSession]);

  const ensureWalletSession = useCallback(
    async (opts?: { verifyServer?: boolean }): Promise<string> => {
      if (isPromoSession && promoSession?.token) {
        return promoSession.token;
      }
      if (!isRealWalletConnected || !wagmiAddress) {
        await openAppKitModal("Connect");
        throw new Error("Connect your wallet via Reown and sign in to authorize this action.");
      }
      const lower = wagmiAddress.toLowerCase();
      const existing = getStoredAuthSession();
      if (existing && existing.wallet === lower && existing.token && existing.authMode !== "promo") {
        if (!opts?.verifyServer) {
          setAuthSessionWallet(lower);
          return existing.token;
        }
        try {
          const me = await api.getAuthMe();
          if (me.authenticated && me.wallet?.toLowerCase() === lower) {
            setAuthSessionWallet(lower);
            return existing.token;
          }
        } catch {
          // Expired or revoked session; fall through to re-sign
        }
        clearStoredAuthSession();
        setAuthSessionWallet(null);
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
          authMode: "wallet",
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
    },
    [isPromoSession, isRealWalletConnected, promoSession, signMessageAsync, targetChainName, wagmiAddress],
  );

  const sendArcUsdc = useCallback(
    async (treasuryAddress: string, amountUsdc: number): Promise<string> => {
      if (!isRealWalletConnected || !wagmiAddress) {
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
      isRealWalletConnected,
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
        if (networkConfig.isMainnet) {
          throw new Error(
            "Mainnet VaultRouter contract is not configured; unescrowed direct transfers are disabled on Mainnet.",
          );
        }
        return sendArcUsdc(params.fallbackTreasury, params.amountUsdc);
      }
      if (!isRealWalletConnected || !wagmiAddress) {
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
      isRealWalletConnected,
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
      machineId: string;
      onchainMachineId?: number;
      packCount: 1 | 3 | 5;
      poolId: string;
      walrusCommitHash?: string | null;
      totalCostUsdc: number;
      fallbackTreasury: string;
    }): Promise<string> =>
      sendNativeRouterTx({
        functionName: "openPack",
        args: [
          machineIdToIndex(params.machineId, params.onchainMachineId),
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
      machineId: string;
      onchainMachineId?: number;
      packCount: 1 | 3 | 5;
      entryCostUsdc: number;
      fallbackTreasury: string;
    }): Promise<string> =>
      sendNativeRouterTx({
        functionName: "createBattle",
        args: [
          toBytes32Anchor(params.battleRef),
          machineIdToIndex(params.machineId, params.onchainMachineId),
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
      machineId: string;
      onchainMachineId?: number;
      packCount: 1 | 3 | 5;
      totalCostUsdc: number;
      fallbackTreasury: string;
    }): Promise<string> =>
      sendNativeRouterTx({
        functionName: "createGiftPack",
        args: [
          toBytes32Anchor(params.giftRef),
          params.recipient as `0x${string}`,
          machineIdToIndex(params.machineId, params.onchainMachineId),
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
    isRealWalletConnected,
    isAdminWallet,
    isPromoSession,
    promoSession,
    isWrongNetwork,
    authSessionWallet,
    usdcBalance,
    refetchBalance,
    openConnectModal,
    openAccountModal,
    switchToArc,
    disconnectWallet,
    activatePromoPass,
    refreshPromoStatus,
    refreshAdminEligibility,
    exitPromoPass,
    ensureWalletSession,
    signAdminMessage,
    sendArcUsdc,
    openPackViaRouter,
    contributeVaultViaRouter,
    createBattleViaRouter,
    joinBattleViaRouter,
    createGiftPackViaRouter,
  };
}
