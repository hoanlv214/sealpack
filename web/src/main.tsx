import React, { useCallback, useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { Toaster } from "sonner";
import App from "./App";
import { SealLoader } from "./components/SealLoader";
import {
  loadRuntimeConfig,
  resolveInitialNetwork,
  type NetworkId,
  type PublicRuntimeConfig,
} from "./config/networkConfig";
import { getWagmiConfig, initReownAppKit } from "./config/reownAppKit";
import { NetworkProvider } from "./context/NetworkContext";
import "./styles/index.css";

const queryClient = new QueryClient();

// DEV-only animation playground (tree-shaken from production builds): http://localhost:5175/?preview=pack-open
const PackOpenPreview = import.meta.env.DEV
  ? React.lazy(() => import("./dev/PackOpenPreview").then((m) => ({ default: m.PackOpenPreview })))
  : null;
const isPackPreview =
  import.meta.env.DEV && new URLSearchParams(window.location.search).get("preview") === "pack-open";

function RootBootstrap() {
  const [bootState, setBootState] = useState<{
    status: "loading" | "ready" | "error";
    runtimeConfig?: PublicRuntimeConfig;
    initialNetwork?: NetworkId;
    error?: string;
  }>({ status: "loading" });

  const bootstrap = useCallback(async (signal?: AbortSignal) => {
    setBootState({ status: "loading" });
    try {
      const runtimeConfig = await loadRuntimeConfig({ signal });
      if (signal?.aborted) return;
      const initialNetwork = resolveInitialNetwork(runtimeConfig);
      initReownAppKit(runtimeConfig, initialNetwork);
      setBootState({ status: "ready", runtimeConfig, initialNetwork });
    } catch (err) {
      if (signal?.aborted) return;
      setBootState({
        status: "error",
        error:
          err instanceof Error
            ? err.message
            : "Unable to load runtime network configuration from backend.",
      });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void bootstrap(controller.signal);
    return () => controller.abort();
  }, [bootstrap]);

  if (bootState.status === "loading") {
    return (
      <div className="min-h-screen bg-[#0B1015] text-slate-200 flex flex-col items-center justify-center gap-4 px-6">
        <SealLoader size={104} label="Loading SealPack Arc + Walrus configuration" />
        <div className="mono text-[13px] text-slate-300 text-center">
          Loading SealPack Arc + Walrus configuration...
        </div>
      </div>
    );
  }

  if (bootState.status === "error" || !bootState.runtimeConfig || !bootState.initialNetwork) {
    return (
      <div className="min-h-screen bg-[#0B1015] text-slate-200 flex flex-col items-center justify-center gap-4 px-6 text-center">
        <div className="brand-mark">
          <img src="/logo.png" alt="SealPack" className="brand-mark-img" />
        </div>
        <h1 className="text-[18px] font-bold text-white m-0">
          Configuration Unavailable
        </h1>
        <p className="text-[13px] text-slate-400 max-w-md m-0">
          {bootState.error || "Could not reach /api/config."}
        </p>
        <button
          type="button"
          className="btn btn-primary px-5 py-2.5 text-[13px]"
          onClick={() => void bootstrap()}
        >
          Retry Connection
        </button>
      </div>
    );
  }

  return (
    <WagmiProvider config={getWagmiConfig()}>
      <QueryClientProvider client={queryClient}>
        <NetworkProvider
          runtimeConfig={bootState.runtimeConfig}
          initialNetwork={bootState.initialNetwork}
        >
          {isPackPreview && PackOpenPreview ? (
            <React.Suspense
              fallback={
                <div className="min-h-screen bg-[#0B1015] flex items-center justify-center">
                  <SealLoader size={88} label="Loading preview" />
                </div>
              }
            >
              <PackOpenPreview />
            </React.Suspense>
          ) : (
            <App />
          )}
          <Toaster position="bottom-right" richColors theme="dark" closeButton />
        </NetworkProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RootBootstrap />
  </React.StrictMode>,
);
