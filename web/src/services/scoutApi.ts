import { apiUrl, getActiveNetworkId } from "../config/networkConfig";
import { getStoredAuthSession } from "./api";

export type ScoutMachineId = "spark" | "nova" | "sovereign";

export interface ScoutContext {
  tab?: string;
  machineId?: ScoutMachineId;
  wallet?: string;
  pullId?: string;
}

export interface ScoutStatus {
  ok: boolean;
  enabled: boolean;
  model: string;
  readOnly: boolean;
  walletActionsRequireUserAuth: boolean;
  tools: Array<{ name: string; description: string }>;
}

export interface ScoutFactMetric {
  label: string;
  value: string;
  tone?: "default" | "positive" | "warning" | "muted";
}

export interface ScoutFactCard {
  id: string;
  toolName: string;
  title: string;
  sourceType: "ONCHAIN_CRYPTOGRAPHIC" | "DETERMINISTIC_ENGINE";
  sourceLabel: string;
  summary: string;
  metrics: ScoutFactMetric[];
  verifiedAt: string;
  details?: Record<string, unknown>;
}

export interface MachineEvSnapshotItem {
  machineId: ScoutMachineId;
  name: string;
  theme: string;
  poolId: string;
  batchNumber: number;
  packPriceUsdc: number;
  buybackRatePct: number;
  remainingCount: number;
  totalSlots: number;
  depletionPct: number;
  baseEvUsdc: number;
  liveEvUsdc: number;
  liveBuybackEvUsdc: number;
  evToPriceRatio: number;
  evDeltaVsBasePct: number;
  poolTemperature: "HOT" | "NEUTRAL" | "COOLED";
  breakEvenProbabilityPct: number;
  mythicRemainingSlots: number;
  mythicProbabilityLivePct: number;
}

export interface ScoutSnapshot {
  generatedAt: string;
  machinesEv: {
    generatedAt: string;
    machines: MachineEvSnapshotItem[];
    rankedByEvRatio: ScoutMachineId[];
    bestValueMachineId: ScoutMachineId | null;
  };
  machinesFactCard: ScoutFactCard;
  vault: {
    vaultId: string;
    title: string;
    status: "SEALED" | "REVEALED";
    targetUsdc: number;
    fundedUsdc: number;
    remainingToFundUsdc: number;
    fundedPct: number;
    contributorCount: number;
    exampleSharePctForQuarter: number;
  };
  vaultFactCard: ScoutFactCard;
  portfolio: Record<string, unknown> | null;
  portfolioFactCard: ScoutFactCard | null;
  pullVerification: Record<string, unknown> | null;
  pullVerificationFactCard: ScoutFactCard | null;
}

export type ScoutStreamEvent =
  | {
      type: "meta";
      model: string;
      readOnly: true;
      context: ScoutContext;
    }
  | {
      type: "tool_start";
      callId: string;
      toolName: string;
      label: string;
    }
  | {
      type: "tool_fact";
      callId: string;
      toolName: string;
      factCard: ScoutFactCard;
    }
  | {
      type: "text_delta";
      text: string;
    }
  | {
      type: "done";
      interactionId: string | null;
      model: string;
      usage: Record<string, unknown> | null;
      toolCount: number;
    }
  | {
      type: "error";
      code: string;
      message: string;
    };

export class ScoutApiError extends Error {
  code?: string;
  status?: number;

  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = "ScoutApiError";
    this.code = code;
    this.status = status;
  }
}

export async function getScoutStatus(): Promise<ScoutStatus> {
  const res = await fetch(apiUrl("/api/ai/scout/status"), {
    headers: { "X-SealPack-Network": getActiveNetworkId() },
  });
  const data = (await res.json().catch(() => ({}))) as ScoutStatus & { error?: string };
  if (!res.ok) {
    throw new ScoutApiError(data.error || `Failed to load AI Scout status (${res.status})`, undefined, res.status);
  }
  return data;
}

export async function getScoutSnapshot(params: {
  wallet?: string;
  machineId?: ScoutMachineId;
  pullId?: string;
}): Promise<ScoutSnapshot> {
  const qs = new URLSearchParams();
  if (params.wallet) qs.set("wallet", params.wallet);
  if (params.machineId) qs.set("machineId", params.machineId);
  if (params.pullId) qs.set("pullId", params.pullId);
  const query = qs.toString();
  const res = await fetch(apiUrl(`/api/ai/scout/snapshot${query ? `?${query}` : ""}`), {
    headers: { "X-SealPack-Network": getActiveNetworkId() },
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    snapshot?: ScoutSnapshot;
    error?: string;
  };
  if (!res.ok || !data.snapshot) {
    throw new ScoutApiError(data.error || `Failed to load scout telemetry (${res.status})`, undefined, res.status);
  }
  return data.snapshot;
}

export async function streamScoutChat(
  params: {
    message: string;
    previousInteractionId?: string;
    context?: ScoutContext;
  },
  onEvent: (event: ScoutStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(apiUrl("/api/ai/scout/chat"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "X-SealPack-Network": getActiveNetworkId(),
      ...(getStoredAuthSession()?.token
        ? { Authorization: `Bearer ${getStoredAuthSession()!.token}` }
        : {}),
    },
    body: JSON.stringify(params),
    signal,
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    throw new ScoutApiError(
      errBody.error || `AI Scout request failed (${res.status})`,
      errBody.code,
      res.status,
    );
  }

  if (!res.body) {
    throw new ScoutApiError("Streaming response body not available.");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const processFrame = (frame: string) => {
    const normalized = frame.replace(/\r\n/g, "\n");
    if (!normalized.trim()) return;
    const dataLines: string[] = [];
    for (const line of normalized.split("\n")) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const payloadRaw = dataLines.join("\n");
    try {
      const parsed = JSON.parse(payloadRaw) as ScoutStreamEvent;
      if (parsed && typeof parsed.type === "string") {
        onEvent(parsed);
      }
    } catch {
      // Ignore malformed SSE frame
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, "\n");

    let splitIdx = buffer.indexOf("\n\n");
    while (splitIdx !== -1) {
      const frame = buffer.slice(0, splitIdx);
      buffer = buffer.slice(splitIdx + 2);
      processFrame(frame);
      splitIdx = buffer.indexOf("\n\n");
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    processFrame(buffer);
  }
}
