import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import type http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { resolveGeminiModel } from "../src/config.js";
import { createApp } from "../src/index.js";
import type { ArcPaymentProof, ArcPayoutReceipt, ArcTreasuryInfo, IArcUsdcService } from "../src/services/arcUsdc.js";
import {
  GeminiScoutService,
  type InteractionClientLike,
  type ScoutStreamEvent,
} from "../src/services/geminiScout.js";
import type { IMorseWalrusService, MorseStatus, WalrusReadVerification } from "../src/services/morseWalrus.js";
import { canonicalJson, sha256Hex, type WalrusSealAnchor } from "../src/services/poolEngine.js";
import {
  computeMachineEvReport,
  evaluateSlabHoldVsBuyback,
  getCollectorPortfolioReport,
  getGrailVaultReport,
  verifyPullProofReport,
} from "../src/services/scoutAnalytics.js";
import { SealPackStore } from "../src/services/store.js";

function makeTempStatePath() {
  return resolve(tmpdir(), `sealpack-scout-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
}

function makeMockServices() {
  let entryCounter = 0;
  const publishedPayloads = new Map<number, string>();

  const mockMorse: IMorseWalrusService = {
    async getStatus(): Promise<MorseStatus> {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "test-chain",
        sdkVersion: "0.11.0",
        morsePackageId: "0xmockpackage",
        aggregatorUrl: "https://aggregator.walrus-testnet.walrus.space",
        suiExplorerUrl: "https://suiscan.xyz/testnet",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        publisherCapId: "0xmockcap",
        suiAddress: "0xmocksui",
        suiBalanceMist: "1000000000",
        walBalance: "1000000000",
        collections: ["pack-pools", "pack-pulls", "grail-vaults"],
        liveReady: true,
      };
    },
    async bootstrapPublication() {
      return {
        publicationId: "0xmockpub",
        publisherCapId: "0xmockcap",
        collections: ["pack-pools", "pack-pulls", "grail-vaults"],
        txDigests: ["mock-digest"],
      };
    },
    async sealEntry(collection, entryName, payload): Promise<WalrusSealAnchor> {
      const eid = entryCounter++;
      publishedPayloads.set(eid, JSON.stringify(payload));
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `blob-sealed-${eid}`,
        suiTxDigest: `suitx-sealed-${eid}`,
        suiTxUrl: `https://suiscan.xyz/testnet/tx/suitx-sealed-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-sealed-${eid}`,
        contentSha256: sha256Hex(canonicalJson(payload)),
        cliVerifyCommand: `morse entry read ${eid} -P 0xmockpub -C ${collection}`,
        sealedAt: new Date(Date.now() - 5000).toISOString(),
      };
    },
    async revealEntryDirect(collection, entryId, payload): Promise<WalrusSealAnchor> {
      const canonical = canonicalJson(payload);
      publishedPayloads.set(entryId, canonical);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        collection,
        entryName: `entry-${entryId}-reveal`,
        entryId,
        revisionId: 1,
        blobId: `blob-reveal-${entryId}`,
        suiTxDigest: `suitx-reveal-${entryId}`,
        contentSha256: sha256Hex(canonical),
        sealedAt: new Date().toISOString(),
      };
    },
    async publishPublicEntry(collection, entryName, payload): Promise<WalrusSealAnchor> {
      const eid = entryCounter++;
      const canonical = canonicalJson(payload);
      publishedPayloads.set(eid, canonical);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `blob-pub-${eid}`,
        suiTxDigest: `suitx-pub-${eid}`,
        contentSha256: sha256Hex(canonical),
        sealedAt: new Date().toISOString(),
      };
    },
    async verifyEntryLive(_collection, entryId, expectedSha256): Promise<WalrusReadVerification> {
      const raw = entryId !== null ? publishedPayloads.get(entryId) : undefined;
      if (!raw) {
        return {
          verified: false,
          source: "not_found",
          bytesLength: 0,
          actualSha256: null,
          expectedSha256,
          sha256Match: false,
          encrypted: false,
          payload: null,
        };
      }
      const actual = sha256Hex(raw);
      return {
        verified: actual === expectedSha256,
        source: "direct_storage_nodes",
        bytesLength: raw.length,
        actualSha256: actual,
        expectedSha256,
        sha256Match: actual === expectedSha256,
        encrypted: false,
        payload: JSON.parse(raw),
      };
    },
  };

  let txSeq = 0;
  const treasuryAddr = "0x1111111111111111111111111111111111111111";

  const mockArc: IArcUsdcService = {
    async getTreasuryInfo(): Promise<ArcTreasuryInfo> {
      return {
        chainId: 5042002,
        chainName: "Arc Testnet",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        explorerUrl: "https://testnet.arcscan.app",
        faucetUrl: "https://faucet.circle.com",
        treasuryAddress: treasuryAddr,
        treasuryBalanceUsdc: 25.0,
        sponsoredDemoAvailable: true,
      };
    },
    async verifyInboundPayment(txHash, minAmountUsdc, expectedPayer): Promise<ArcPaymentProof> {
      return {
        payer: expectedPayer || "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        recipient: treasuryAddr,
        amountUsdc: minAmountUsdc,
        txHash,
        blockNumber: 123456,
        blockHash: `0x${"b".repeat(64)}`,
        explorerUrl: `https://testnet.arcscan.app/tx/${txHash}`,
        sponsored: false,
      };
    },
    async executeBuybackPayout(toAddress, amountUsdc): Promise<ArcPayoutReceipt> {
      txSeq++;
      const hash = `0x${txSeq.toString(16).padStart(64, "c")}`;
      return {
        txHash: hash,
        explorerUrl: `https://testnet.arcscan.app/tx/${hash}`,
        amountUsdc,
        recipient: toAddress,
        blockNumber: 123500 + txSeq,
      };
    },
    async executeSponsoredDemoPayment(amountUsdc): Promise<ArcPaymentProof> {
      txSeq++;
      const hash = `0x${txSeq.toString(16).padStart(64, "d")}`;
      return {
        payer: treasuryAddr,
        recipient: treasuryAddr,
        amountUsdc,
        txHash: hash,
        blockNumber: 123600 + txSeq,
        blockHash: `0x${txSeq.toString(16).padStart(64, "e")}`,
        explorerUrl: `https://testnet.arcscan.app/tx/${hash}`,
        sponsored: true,
      };
    },
  };

  return { mockArc, mockMorse, treasuryAddr };
}

function toAsyncStream(events: Array<Record<string, any>>): AsyncIterable<Record<string, any>> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const ev of events) {
        yield ev;
      }
    },
  };
}

function loopbackRequest(opts: {
  port: number;
  path: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: Record<string, string>; text: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const method = opts.method || "GET";
    const hdrs: Record<string, string> = {
      Host: `127.0.0.1:${opts.port}`,
      Connection: "close",
      ...(opts.headers || {}),
    };
    const headerLines = Object.entries(hdrs).map(([k, v]) => `${k}: ${v}`);
    const rawReq = `${method} ${opts.path} HTTP/1.1\r\n${headerLines.join("\r\n")}\r\n\r\n${opts.body || ""}`;

    const socket = net.createConnection({ host: "127.0.0.1", port: opts.port }, () => {
      socket.write(rawReq);
    });
    const chunks: Buffer[] = [];
    socket.on("data", (c) => chunks.push(c));
    socket.on("error", rejectReq);
    socket.on("end", () => {
      const full = Buffer.concat(chunks).toString("utf8");
      const sep = full.indexOf("\r\n\r\n");
      const head = sep >= 0 ? full.slice(0, sep) : full;
      let body = sep >= 0 ? full.slice(sep + 4) : "";
      const [statusLine, ...restLines] = head.split("\r\n");
      const status = Number(statusLine?.split(" ")[1] || 0);
      const headers: Record<string, string> = {};
      for (const line of restLines) {
        const colon = line.indexOf(":");
        if (colon > 0) {
          headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
        }
      }
      if ((headers["transfer-encoding"] || "").toLowerCase().includes("chunked")) {
        // Decode HTTP/1.1 chunked body cleanly
        let decoded = "";
        let pos = 0;
        while (pos < body.length) {
          const lineEnd = body.indexOf("\r\n", pos);
          if (lineEnd === -1) break;
          const size = parseInt(body.slice(pos, lineEnd).split(";")[0], 16);
          if (!Number.isFinite(size) || size <= 0) break;
          decoded += body.slice(lineEnd + 2, lineEnd + 2 + size);
          pos = lineEnd + 2 + size + 2;
        }
        body = decoded;
      }
      resolveReq({ status, headers, text: body });
    });
  });
}

describe("AI Pack Scout & Gemini Interactions Suite", () => {
  const tempFiles: string[] = [];

  afterEach(() => {
    for (const f of tempFiles) {
      try {
        rmSync(f, { force: true });
      } catch {
        // ignore
      }
    }
    tempFiles.length = 0;
  });

  it("1. Enforces deprecated Gemini model guard and defaults to gemini-4-hydrogen", () => {
    expect(resolveGeminiModel(undefined)).toBe("gemini-4-hydrogen");
    expect(resolveGeminiModel("gemini-2.5-flash")).toBe("gemini-4-hydrogen");
    expect(resolveGeminiModel("gemini-2.0-flash-exp")).toBe("gemini-4-hydrogen");
    expect(resolveGeminiModel("gemini-1.5-pro")).toBe("gemini-4-hydrogen");
    expect(resolveGeminiModel("gemini-4-neon")).toBe("gemini-4-neon");
  });

  it("2. Computes deterministic EV, break-even probability, pool temperature, and never leaks unopened slotIndex/salt", async () => {
    const file = makeTempStatePath();
    tempFiles.push(file);
    const { mockArc, mockMorse } = makeMockServices();
    const store = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      stateFilePath: file,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    const initial = await computeMachineEvReport(store, "spark");
    expect(initial.data.machines.length).toBe(1);
    const sparkBefore = initial.data.machines[0];
    expect(sparkBefore.remainingCount).toBe(100);
    expect(sparkBefore.packPriceUsdc).toBe(0.1);
    expect(sparkBefore.evToPriceRatio).toBeCloseTo(sparkBefore.liveEvUsdc / 0.1, 3);
    expect(sparkBefore.breakEvenProbabilityPct).toBe(31); // 9 Uncommon ($0.11) + 14 Rare + 6 Epic + 2 Mythic = 31 slots >= $0.10
    expect(sparkBefore.poolTemperature).toBe("NEUTRAL");

    // Verify no unopened slotIndex or salt is present anywhere in output
    const serialized = JSON.stringify(initial);
    expect(serialized.includes("slotIndex")).toBe(false);
    expect(serialized.includes('"salt"')).toBe(false);

    // Rip 5 packs and confirm deterministic EV updates cleanly
    await store.ripPack({
      machineId: "spark",
      playerWallet: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      txHash: `0x${"1".repeat(64)}`,
      quantity: 5,
    });

    const after = await computeMachineEvReport(store, "spark");
    expect(after.data.machines[0].remainingCount).toBe(95);
    expect(after.data.machines[0].depletionPct).toBe(5);
  });

  it("3. Redacts sealed Grail Vault grade, verifies pull proof cryptographically, and evaluates slab hold vs buyback", async () => {
    const file = makeTempStatePath();
    tempFiles.push(file);
    const { mockArc, mockMorse } = makeMockServices();
    const store = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      stateFilePath: file,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    const vaultReport = await getGrailVaultReport(store);
    expect(vaultReport.data.status).toBe("SEALED");
    expect(vaultReport.data.prizeCard).toBeNull();
    expect((vaultReport.data.maskedPrize as { grade?: string })?.grade).toContain("SEALED");
    expect(vaultReport.factCard.sourceType).toBe("ONCHAIN_CRYPTOGRAPHIC");

    const player = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const rip = await store.ripPack({
      machineId: "nova",
      playerWallet: player,
      txHash: `0x${"2".repeat(64)}`,
      quantity: 1,
    });

    const proofReport = await verifyPullProofReport(store, rip.pull.pullId, player);
    expect(proofReport.data.verified).toBe(true);
    expect(proofReport.data.commitmentMatch).toBe(true);
    expect(proofReport.data.sealedBeforePayment).toBe(true);
    expect(proofReport.factCard.sourceType).toBe("ONCHAIN_CRYPTOGRAPHIC");

    const slabEval = await evaluateSlabHoldVsBuyback(store, rip.pull.pullId);
    expect(slabEval.data.pullId).toBe(rip.pull.pullId);
    expect(slabEval.data.buybackEligible).toBe(true);
    expect(slabEval.data.buybackValueUsdc).toBe(rip.pull.buybackValueUsdc);

    // Claim FREE_DAILY slab and confirm Scout isolates it from sell/milestones & marks offchainPromo cleanly
    const dailyClaim = await store.claimDailyFreePack(player, new Date("2026-12-10T12:00:00.000Z"));
    const portfolio = await getCollectorPortfolioReport(store, player);
    const summaryArr = portfolio.data.setBinderSummary as Array<{
      collectionId: string;
      nextMilestonePct: number | null;
      duplicateOwnedCount: number;
      safeToSellDuplicates: unknown[];
    }>;
    const dailySet = summaryArr.find((s) => s.collectionId === "daily_capsule");
    expect(dailySet).toBeTruthy();
    expect(dailySet!.nextMilestonePct).toBeNull();
    expect(dailySet!.duplicateOwnedCount).toBe(0);
    expect(dailySet!.safeToSellDuplicates).toEqual([]);

    const dailyProof = await verifyPullProofReport(store, dailyClaim.pull.pullId, player);
    expect(dailyProof.data.offchainPromo).toBe(true);
    expect(dailyProof.factCard.metrics.some((m) => m.value === "OFF-CHAIN PROMO")).toBe(true);

    const dailyEval = await evaluateSlabHoldVsBuyback(store, dailyClaim.pull.pullId);
    expect(dailyEval.data.fundingSource).toBe("FREE_DAILY");
    expect(dailyEval.data.buybackEligible).toBe(false);
    expect(dailyEval.data.wouldDropSetCompletion).toBe(false);
  });

  it("4. Streams multi-round Gemini Interactions API with parallel function calls, re-specified tools, and read-only enforcement", async () => {
    const file = makeTempStatePath();
    tempFiles.push(file);
    const { mockArc, mockMorse } = makeMockServices();
    const store = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      stateFilePath: file,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    const capturedCalls: Array<Record<string, unknown>> = [];
    let turn = 0;

    const mockInteractionClient: InteractionClientLike = {
      async create(params: Record<string, unknown>) {
        capturedCalls.push(params);
        turn += 1;

        if (turn === 1) {
          // Turn 1: Parallel function calls (one valid, one disallowed mutating tool) with chunked arguments_delta
          return toAsyncStream([
            { event_type: "interaction.created", interaction: { id: "int_turn_1", status: "in_progress" } },
            {
              event_type: "step.start",
              index: 0,
              step: { type: "function_call", id: "fc_ev", name: "get_live_pack_odds_and_ev", arguments: {} },
            },
            { event_type: "step.delta", index: 0, delta: { type: "arguments_delta", arguments: '{"machineId":' } },
            { event_type: "step.delta", index: 0, delta: { type: "arguments_delta", arguments: '"spark"}' } },
            { event_type: "step.stop", index: 0 },
            {
              event_type: "step.start",
              index: 1,
              step: { type: "function_call", id: "fc_vault", name: "get_grail_vault_status", arguments: {} },
            },
            { event_type: "step.stop", index: 1 },
            {
              event_type: "step.start",
              index: 2,
              step: { type: "function_call", id: "fc_bad", name: "execute_buyback_mutation", arguments: {} },
            },
            { event_type: "step.stop", index: 2 },
            {
              event_type: "interaction.completed",
              interaction: { id: "int_turn_1", status: "requires_action" },
            },
          ]);
        }

        // Turn 2: Model streams final text explanation
        return toAsyncStream([
          { event_type: "interaction.created", interaction: { id: "int_turn_2", status: "in_progress" } },
          { event_type: "step.start", index: 0, step: { type: "model_output" } },
          { event_type: "step.delta", index: 0, delta: { type: "text", text: "Spark Pack EV is " } },
          { event_type: "step.delta", index: 0, delta: { type: "text", text: "verified above." } },
          { event_type: "step.stop", index: 0 },
          {
            event_type: "interaction.completed",
            interaction: {
              id: "int_turn_2",
              status: "completed",
              usage: { total_tokens: 420 },
            },
          },
        ]);
      },
    };

    const scout = new GeminiScoutService({
      store,
      model: "gemini-2.5-flash", // should normalize to gemini-4-hydrogen
      interactionClient: mockInteractionClient,
    });
    expect(scout.getModel()).toBe("gemini-4-hydrogen");

    const emitted: ScoutStreamEvent[] = [];
    await scout.streamChat(
      {
        message: "Analyze Spark pack EV and Grail Vault",
        context: { tab: "packs", machineId: "spark" },
      },
      (ev) => emitted.push(ev),
    );

    expect(capturedCalls.length).toBe(2);
    // Verify interaction-scoped fields are re-passed on Turn 2 along with previous_interaction_id
    expect(capturedCalls[1].previous_interaction_id).toBe("int_turn_1");
    expect(capturedCalls[1].model).toBe("gemini-4-hydrogen");
    expect(Array.isArray(capturedCalls[1].tools)).toBe(true);
    expect(typeof capturedCalls[1].system_instruction).toBe("string");

    const fnResults = capturedCalls[1].input as Array<Record<string, any>>;
    expect(fnResults.length).toBe(3);
    expect(fnResults[0].type).toBe("function_result");
    expect(fnResults[0].call_id).toBe("fc_ev");
    expect(fnResults[2].call_id).toBe("fc_bad");
    expect(fnResults[2].is_error).toBe(true);
    expect(JSON.stringify(fnResults[2].result)).toContain("not permitted");

    const factEvents = emitted.filter((e) => e.type === "tool_fact");
    expect(factEvents.length).toBe(2); // fc_ev and fc_vault only
    const textEvents = emitted.filter((e) => e.type === "text_delta") as Array<{ type: "text_delta"; text: string }>;
    expect(textEvents.map((t) => t.text).join("")).toBe("Spark Pack EV is verified above.");

    const doneEvent = emitted.find((e) => e.type === "done") as Extract<ScoutStreamEvent, { type: "done" }> | undefined;
    expect(doneEvent?.interactionId).toBe("int_turn_2");
    expect(doneEvent?.toolCount).toBe(3);
  });

  it("5. Exposes Express HTTP status, snapshot, SSE chat stream, and 503 when unconfigured", async () => {
    const file = makeTempStatePath();
    tempFiles.push(file);
    const { mockArc, mockMorse } = makeMockServices();
    const store = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      stateFilePath: file,
      disableOutboxTimer: true,
    });

    const mockClient: InteractionClientLike = {
      async create() {
        return toAsyncStream([
          { event_type: "interaction.created", interaction: { id: "int_http_1", status: "in_progress" } },
          { event_type: "step.start", index: 0, step: { type: "model_output" } },
          { event_type: "step.delta", index: 0, delta: { type: "text", text: "Hello from Scout SSE!" } },
          { event_type: "step.stop", index: 0 },
          { event_type: "interaction.completed", interaction: { id: "int_http_1", status: "completed", usage: { total_tokens: 42 } } },
        ]);
      },
    };

    const geminiScout = new GeminiScoutService({
      store,
      model: "gemini-4-hydrogen",
      interactionClient: mockClient,
    });

    const { app } = createApp({ arc: mockArc, morse: mockMorse, store, geminiScout, requireWalletAuth: false });
    const server = await new Promise<http.Server>((resolveSrv) => {
      const s = app.listen(0, "127.0.0.1", () => resolveSrv(s));
    });
    try {
      const addr = server.address() as AddressInfo;

      const statusRes = await loopbackRequest({ port: addr.port, path: "/api/ai/scout/status" });
      expect(statusRes.status).toBe(200);
      const statusJson = JSON.parse(statusRes.text) as Record<string, any>;
      expect(statusJson.ok).toBe(true);
      expect(statusJson.enabled).toBe(true);
      expect(statusJson.readOnly).toBe(true);

      const snapRes = await loopbackRequest({
        port: addr.port,
        path: "/api/ai/scout/snapshot?machineId=spark",
      });
      expect(snapRes.status).toBe(200);
      const snapJson = JSON.parse(snapRes.text) as Record<string, any>;
      expect(snapJson.ok).toBe(true);
      expect(snapJson.snapshot.machinesEv.machines.length).toBe(1);

      const chatBody = JSON.stringify({ message: "Hi", context: { machineId: "spark" } });
      const chatRes = await loopbackRequest({
        port: addr.port,
        path: "/api/ai/scout/chat",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(chatBody)),
        },
        body: chatBody,
      });
      expect(chatRes.status).toBe(200);
      expect(String(chatRes.headers["content-type"] || "")).toContain("text/event-stream");
      expect(chatRes.text).toContain("event: meta");
      expect(chatRes.text).toContain("Hello from Scout SSE!");
      expect(chatRes.text).toContain("event: done");
    } finally {
      server.close();
    }

    // Unconfigured key returns 503 GEMINI_API_KEY_MISSING cleanly
    const disabledScout = new GeminiScoutService({ store, apiKey: "", model: "gemini-4-hydrogen" });
    const { app: app2 } = createApp({ arc: mockArc, morse: mockMorse, store, geminiScout: disabledScout, requireWalletAuth: false });
    const server2 = await new Promise<http.Server>((resolveSrv) => {
      const s = app2.listen(0, "127.0.0.1", () => resolveSrv(s));
    });
    try {
      const addr2 = server2.address() as AddressInfo;
      const body503Req = JSON.stringify({ message: "Check EV" });
      const res503 = await loopbackRequest({
        port: addr2.port,
        path: "/api/ai/scout/chat",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(body503Req)),
        },
        body: body503Req,
      });
      expect(res503.status).toBe(503);
      const body503 = JSON.parse(res503.text) as Record<string, any>;
      expect(body503.code).toBe("GEMINI_API_KEY_MISSING");
    } finally {
      server2.close();
    }
  });
});
