import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const PORT = Number(process.env.E2E_API_PORT || 4199);
const HOST = "127.0.0.1";
const ALLOWED_ORIGINS = [
  `http://127.0.0.1:${process.env.E2E_WEB_PORT || 5179}`,
  `http://localhost:${process.env.E2E_WEB_PORT || 5179}`,
  "http://127.0.0.1:5175",
  "http://localhost:5175",
];

// Set before dynamically importing server config so CORS and offline storage settings apply cleanly.
process.env.CORS_ALLOWED_ORIGINS = ALLOWED_ORIGINS.join(",");
process.env.REQUIRE_WALLET_AUTH = "true";

const [{ getNetworkConfig }, { createApp }, { GeminiScoutService }, { canonicalJson, sha256Hex }, { SealPackStore }, { WalletAuthService }] =
  await Promise.all([
    import("../../server/dist/config.js"),
    import("../../server/dist/index.js"),
    import("../../server/dist/services/geminiScout.js"),
    import("../../server/dist/services/poolEngine.js"),
    import("../../server/dist/services/store.js"),
    import("../../server/dist/services/walletAuth.js"),
  ]);

const TREASURY_ADDR = "0x9999999999999999999999999999999999999999";
const stateFilePath = resolve(tmpdir(), `sealpack-e2e-${process.pid}-${Date.now()}.json`);
const baseCfg = getNetworkConfig("testnet");

const netCfg = {
  ...baseCfg,
  enabled: true,
  statusLabel: "Live",
  arc: {
    ...baseCfg.arc,
    rpcUrl: `http://${HOST}:${PORT}/__e2e/rpc`,
    rpcUrls: [`http://${HOST}:${PORT}/__e2e/rpc`],
    treasuryPrivateKey: "",
    slabContractAddress: "",
    vaultRouterContractAddress: "",
    allowPublicSponsoredDemo: false,
    promoPassCodes: [],
    adminWallets: [],
  },
  morse: {
    ...baseCfg.morse,
    privateKey: "",
  },
  storage: {
    databaseUrl: "",
    databaseUrlUnpooled: "",
    stateFilePath,
  },
};

let seq = 1;
const mockArc = {
  getTreasuryAddress: () => TREASURY_ADDR,
  getTreasuryInfo: async () => ({
    chainId: netCfg.arc.chainId,
    chainName: netCfg.arc.chainName,
    usdcAddress: netCfg.arc.usdcAddress,
    explorerUrl: netCfg.arc.explorerUrl,
    faucetUrl: netCfg.arc.faucetUrl || "",
    treasuryAddress: TREASURY_ADDR,
    treasuryBalanceUsdc: 250,
    sponsoredDemoAvailable: false,
  }),
  verifyInboundPayment: async (txHash, minAmountUsdc, expectedPayer) => ({
    txHash,
    blockNumber: 500000 + seq++,
    blockHash: `0x${randomBytes(32).toString("hex")}`,
    explorerUrl: `${netCfg.arc.explorerUrl}/tx/${txHash}`,
    payer: (expectedPayer || TREASURY_ADDR).toLowerCase(),
    recipient: TREASURY_ADDR,
    amountUsdc: minAmountUsdc,
    timestamp: new Date().toISOString(),
    sponsored: false,
  }),
  executeSponsoredDemoPayment: async (amountUsdc) => {
    const txHash = `0x${(seq++).toString(16).padStart(64, "0")}`;
    return {
      txHash,
      blockNumber: 600000 + seq,
      blockHash: `0x${randomBytes(32).toString("hex")}`,
      explorerUrl: `${netCfg.arc.explorerUrl}/tx/${txHash}`,
      payer: TREASURY_ADDR,
      recipient: TREASURY_ADDR,
      amountUsdc,
      timestamp: new Date().toISOString(),
      sponsored: true,
    };
  },
  getPendingNonce: async () => seq,
  executeBuybackPayout: async (toAddress, amountUsdc) => {
    const txHash = `0x${randomBytes(32).toString("hex")}`;
    return {
      txHash,
      explorerUrl: `${netCfg.arc.explorerUrl}/tx/${txHash}`,
      amountUsdc,
      recipient: toAddress,
      blockNumber: 700000 + seq++,
    };
  },
  getTransactionStatus: async () => "CONFIRMED",
};

let entrySeq = 1;
const mockMorse = {
  getStatus: async () => ({
    network: netCfg.id,
    rpcUrl: "http://127.0.0.1/mock-sui",
    rpcConnected: false,
    chainIdentifier: null,
    sdkVersion: "0.11.0",
    morsePackageId: "0x0",
    aggregatorUrl: netCfg.morse.aggregatorUrl,
    suiExplorerUrl: netCfg.morse.suiExplorerUrl,
    publicationSlug: netCfg.morse.publicationSlug,
    publicationId: null,
    publisherCapId: null,
    suiAddress: null,
    suiBalanceMist: "0",
    walBalance: "0",
    collections: [],
    liveReady: false,
  }),
  bootstrapPublication: async () => ({
    publicationId: "0xpub",
    publisherCapId: "0xcap",
    collections: [],
    txDigests: [],
  }),
  sealEntry: async (collection, entryName, payload) => ({
    mode: "local_staged",
    publicationSlug: netCfg.morse.publicationSlug,
    collection,
    entryName,
    entryId: entrySeq++,
    revisionId: 0,
    contentSha256: sha256Hex(canonicalJson(payload)),
    sealedAt: new Date().toISOString(),
  }),
  publishPublicEntry: async (collection, entryName, payload) => ({
    mode: "local_staged",
    publicationSlug: netCfg.morse.publicationSlug,
    collection,
    entryName,
    entryId: entrySeq++,
    revisionId: 0,
    contentSha256: sha256Hex(canonicalJson(payload)),
    sealedAt: new Date().toISOString(),
  }),
  revealEntryDirect: async (collection, entryId, payload) => ({
    mode: "local_staged",
    publicationSlug: netCfg.morse.publicationSlug,
    collection,
    entryName: `entry-${entryId}-reveal`,
    entryId,
    revisionId: 1,
    contentSha256: sha256Hex(canonicalJson(payload)),
    sealedAt: new Date().toISOString(),
  }),
  verifyBlobOnWalrus: async () => ({
    ok: false,
    blobId: "",
    aggregatorUrl: netCfg.morse.aggregatorUrl,
    httpStatus: 0,
    byteLength: 0,
    actualSha256: "",
  }),
};

const mockSlab = {
  getContractInfo: () => ({
    enabled: false,
    contractAddress: null,
    standard: "ERC-721",
    blockchainName: netCfg.arc.chainName,
    chainId: netCfg.arc.chainId,
    vaultCustodian: null,
    contractExplorerUrl: null,
  }),
};

const store = new SealPackStore({
  arc: mockArc,
  morse: mockMorse,
  slabNft: mockSlab,
  networkConfig: netCfg,
  disableOutboxTimer: true,
});

let clockOffsetMs = 0;
store.setClockForTests(() => new Date(Date.now() + clockOffsetMs));

const walletAuth = new WalletAuthService(() => store.getRawPool(), netCfg.arc.chainId, {
  isMainnet: false,
  promoCodes: [],
  adminWallets: [],
});
const geminiScout = new GeminiScoutService({ store });

const { app } = createApp({
  arc: mockArc,
  morse: mockMorse,
  slabNft: mockSlab,
  store,
  walletAuth,
  geminiScout,
  requireWalletAuth: true,
  rateLimitMultiplier: 10,
  defaultNetwork: "testnet",
});

// Harness-only mock JSON-RPC endpoint so wagmi useReadContract never dials external RPCs
app.post("/__e2e/rpc", (req, res) => {
  const handleOne = (rpc) => {
    const id = rpc?.id ?? 1;
    const method = rpc?.method;
    if (method === "eth_chainId") {
      return { jsonrpc: "2.0", id, result: `0x${netCfg.arc.chainId.toString(16)}` };
    }
    if (method === "net_version") {
      return { jsonrpc: "2.0", id, result: String(netCfg.arc.chainId) };
    }
    if (method === "eth_blockNumber") {
      return { jsonrpc: "2.0", id, result: "0x7a120" };
    }
    if (method === "eth_call") {
      // Return 25.0 USDC (25_000_000n encoded as 32-byte uint256)
      return { jsonrpc: "2.0", id, result: "0x" + (25_000_000n).toString(16).padStart(64, "0") };
    }
    return { jsonrpc: "2.0", id, result: null };
  };
  const body = req.body;
  if (Array.isArray(body)) {
    res.json(body.map(handleOne));
    return;
  }
  res.json(handleOne(body));
});

app.post("/__e2e/advance-days", (req, res) => {
  const days = Number(req.body?.days ?? 1);
  clockOffsetMs += Math.round(days * 86_400_000);
  res.json({ ok: true, clockOffsetMs, nowIso: new Date(Date.now() + clockOffsetMs).toISOString() });
});

app.post("/__e2e/reset-clock", (_req, res) => {
  clockOffsetMs = 0;
  res.json({ ok: true, clockOffsetMs, nowIso: new Date().toISOString() });
});

app.post("/__e2e/seed-paid-slabs", async (req, res) => {
  try {
    const wallet = String(req.body?.wallet || "").trim();
    const count = Math.min(5, Math.max(1, Number(req.body?.count || 4)));
    const machineId = String(req.body?.machineId || "spark");
    const pulls = [];
    for (let i = 0; i < count; i++) {
      const txHash = `0x${randomBytes(32).toString("hex")}`;
      const rip = await store.ripPack({
        machineId,
        playerWallet: wallet,
        txHash,
        quantity: 1,
      });
      pulls.push(...rip.pulls);
    }
    res.json({ ok: true, pulls });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/__e2e/buyback-card", async (req, res) => {
  try {
    const wallet = String(req.body?.wallet || "").trim();
    const pullId = String(req.body?.pullId || "").trim();
    const result = await store.buybackPull({ pullId, playerWallet: wallet });
    res.json({ ok: true, result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

await store.ensureInitialized();
const server = app.listen(PORT, HOST, () => {
  console.log(`[E2E Backend] Listening on http://${HOST}:${PORT}`);
});

const cleanup = () => {
  server.close();
  void store.close().catch(() => {});
  try {
    rmSync(stateFilePath, { force: true });
  } catch {
    // ignore cleanup
  }
  process.exit(0);
};
process.once("SIGINT", cleanup);
process.once("SIGTERM", cleanup);
