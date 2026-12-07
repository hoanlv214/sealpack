import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { Toaster } from "sonner";
import App from "./App";
import { wagmiAdapter } from "./config/reownAppKit";
import "./styles/index.css";

const queryClient = new QueryClient();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <WagmiProvider config={wagmiAdapter.wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <App />
        <Toaster position="bottom-right" richColors theme="dark" closeButton />
      </QueryClientProvider>
    </WagmiProvider>
  </React.StrictMode>,
);
