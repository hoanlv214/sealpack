import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import {
  loadRuntimeConfig,
  setActiveNetworkId,
  type NetworkId,
  type PublicNetworkConfig,
  type PublicRuntimeConfig,
} from "../config/networkConfig";
import { switchAppKitNetwork } from "../config/reownAppKit";

interface NetworkContextValue {
  runtimeConfig: PublicRuntimeConfig;
  activeNetwork: NetworkId;
  networkConfig: PublicNetworkConfig;
  allNetworks: PublicNetworkConfig[];
  isMainnet: boolean;
  switchingNetwork: boolean;
  selectNetwork: (next: NetworkId) => Promise<void>;
  refreshRuntimeConfig: () => Promise<void>;
}

const NetworkContext = createContext<NetworkContextValue | null>(null);

export function NetworkProvider({
  runtimeConfig: initialRuntimeConfig,
  initialNetwork,
  children,
}: {
  runtimeConfig: PublicRuntimeConfig;
  initialNetwork: NetworkId;
  children: ReactNode;
}) {
  const [runtimeConfig, setRuntimeConfig] = useState<PublicRuntimeConfig>(initialRuntimeConfig);
  const [activeNetwork, setActiveNetwork] = useState<NetworkId>(initialNetwork);
  const [switchingNetwork, setSwitchingNetwork] = useState(false);

  const refreshRuntimeConfig = useCallback(async () => {
    try {
      const fresh = await loadRuntimeConfig();
      setRuntimeConfig(fresh);
    } catch {
      // Ignore transient config refresh failures
    }
  }, []);

  const selectNetwork = useCallback(
    async (next: NetworkId) => {
      if (next === activeNetwork) return;
      const targetMeta = runtimeConfig.networks[next];
      if (!targetMeta.enabled) {
        toast.info(`${targetMeta.displayName} — Coming Soon`, {
          description:
            "Mainnet is temporarily disabled pending SealPackSlab smart contract security audit.",
        });
        return;
      }
      setSwitchingNetwork(true);
      setActiveNetworkId(next);
      setActiveNetwork(next);

      if (typeof window !== "undefined") {
        try {
          const url = new URL(window.location.href);
          if (url.searchParams.has("network")) {
            url.searchParams.set("network", next);
            window.history.replaceState({}, "", url.toString());
          }
        } catch {
          // Ignore URL history update errors
        }
      }

      try {
        await switchAppKitNetwork(next);
      } catch {
        // Non-blocking: read-only browsing works even if wallet rejects chain switch
      } finally {
        setSwitchingNetwork(false);
      }

      toast.success(`Switched to ${targetMeta.displayName}`, {
        description: `Chain ID ${targetMeta.arc.chainId} · Walrus ${targetMeta.walrus.network}`,
      });
    },
    [activeNetwork, runtimeConfig],
  );

  const value = useMemo<NetworkContextValue>(() => {
    const networkConfig = runtimeConfig.networks[activeNetwork];
    return {
      runtimeConfig,
      activeNetwork,
      networkConfig,
      allNetworks: [
        runtimeConfig.networks.testnet,
        runtimeConfig.networks.mainnet,
      ],
      isMainnet: networkConfig.isMainnet,
      switchingNetwork,
      selectNetwork,
      refreshRuntimeConfig,
    };
  }, [activeNetwork, refreshRuntimeConfig, runtimeConfig, selectNetwork, switchingNetwork]);

  return (
    <NetworkContext.Provider value={value}>{children}</NetworkContext.Provider>
  );
}

export function useNetwork(): NetworkContextValue {
  const ctx = useContext(NetworkContext);
  if (!ctx) {
    throw new Error("useNetwork must be used inside NetworkProvider");
  }
  return ctx;
}
