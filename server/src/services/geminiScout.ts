import { GoogleGenAI } from "@google/genai";
import type { MachineId } from "../catalog/cards.js";
import { getRegisteredMachine } from "../catalog/registry.js";
import { CONFIG, resolveGeminiModel } from "../config.js";
import {
  computeMachineEvReport,
  evaluateSlabHoldVsBuyback,
  getCollectorPortfolioReport,
  getGrailVaultReport,
  getRecentMarketPulse,
  verifyPullProofReport,
  type ScoutFactCard,
  type ScoutToolOutput,
} from "./scoutAnalytics.js";
import type { SealPackStore } from "./store.js";

export interface ScoutContext {
  tab?: string;
  machineId?: MachineId;
  wallet?: string;
  pullId?: string;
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

export interface InteractionClientLike {
  create(params: Record<string, unknown>): Promise<AsyncIterable<Record<string, any>>>;
}

export interface GeminiScoutDeps {
  store: SealPackStore;
  apiKey?: string;
  model?: string;
  interactionClient?: InteractionClientLike;
}

const TOOL_LABELS: Record<string, string> = {
  get_live_pack_odds_and_ev: "Computing live pool EV, break-even odds & rarity distribution",
  get_collector_portfolio_and_binder: "Inspecting wallet portfolio, binder milestones & buyback timers",
  get_grail_vault_status: "Checking Arc + Walrus Grail Vault funding & share math",
  verify_pull_proof: "Verifying SHA-256 commitment, Arc settlement & Walrus proof",
  evaluate_slab_decision: "Calculating FMV vs instant buyback & set binder impact",
  get_live_market_pulse: "Scanning recent pulls, open battles & P2P trades",
};

export const SCOUT_TOOLS = [
  {
    type: "function" as const,
    name: "get_live_pack_odds_and_ev",
    description:
      "Compute live deterministic pool Expected Value (EV), EV-to-pack-price ratio, pool temperature (HOT/NEUTRAL/COOLED), break-even hit probability, remaining rarity odds, chase cards, and Walrus seal metadata for one or all active pack machines.",
    parameters: {
      type: "object",
      properties: {
        machineId: {
          type: "string",
          description: "Optional machine ID slug to inspect (e.g. spark, nova, sovereign, or any active collection machine). Omit to compare all active machines.",
        },
      },
      required: [] as string[],
    },
  },
  {
    type: "function" as const,
    name: "get_collector_portfolio_and_binder",
    description:
      "Retrieve a wallet's owned slabs, total FMV, instant buyback liquidity, expiring buyback windows, set binder completion progress, safe-to-sell duplicate copies, and XP/level progression.",
    parameters: {
      type: "object",
      properties: {
        wallet: {
          type: "string",
          description: "The collector's 0x EVM wallet address.",
        },
      },
      required: ["wallet"],
    },
  },
  {
    type: "function" as const,
    name: "get_grail_vault_status",
    description:
      "Get the active crowd-funded Grail Vault status, funding progress percentage, remaining USDC needed to unlock, contributor count, example win share percentages, and Walrus commitment metadata.",
    parameters: {
      type: "object",
      properties: {},
      required: [] as string[],
    },
  },
  {
    type: "function" as const,
    name: "verify_pull_proof",
    description:
      "Run cryptographic verification on a specific pull ID: verifies SHA-256 slot commitment, pre-payment seal timestamp, Arc settlement block/tx, Walrus storage node SHA-256 match, and ERC-721 on-chain status if minted.",
    parameters: {
      type: "object",
      properties: {
        pullId: {
          type: "string",
          description: "The pullId / cardInstanceId to verify.",
        },
        viewerWallet: {
          type: "string",
          description: "Optional viewer 0x wallet address.",
        },
      },
      required: ["pullId"],
    },
  },
  {
    type: "function" as const,
    name: "evaluate_slab_decision",
    description:
      "Evaluate Hold vs Instant Buyback economics for a specific slab (pullId): compares FMV vs instant buyback payout, net vs pack cost, buyback eligibility/expiry window, and whether selling drops unique set binder completion or is an extra duplicate.",
    parameters: {
      type: "object",
      properties: {
        pullId: {
          type: "string",
          description: "The pullId / cardInstanceId of the slab to evaluate.",
        },
      },
      required: ["pullId"],
    },
  },
  {
    type: "function" as const,
    name: "get_live_market_pulse",
    description:
      "Get recent pack pulls from the live feed, notable high-FMV hits, open Battle lobbies, and open P2P Trade offers.",
    parameters: {
      type: "object",
      properties: {
        limit: {
          type: "number",
          description: "Number of recent pulls to inspect (1 to 20, default 10).",
        },
      },
      required: [] as string[],
    },
  },
];

const ALLOWED_TOOL_NAMES = new Set(SCOUT_TOOLS.map((t) => t.name));

export const SCOUT_SYSTEM_INSTRUCTION = [
  "You are SealPack AI Pack Scout & Collector Copilot — a data-backed collector intelligence agent for SealPack (Arc USDC gacha packs, Walrus pre-sealed pools, Grail Vault, Battles, Set Binder, and graded slabs).",
  "",
  "STRICT OPERATING RULES:",
  "1. NEVER fabricate, estimate, or guess odds, EV, FMV, USDC prices, vault progress, collection stats, or cryptographic verification results. ALWAYS call the appropriate read-only function tool(s) first before stating any metric.",
  "2. Use the EXACT numbers returned by the deterministic backend tools. Do not invent numbers, do not round differently in a contradictory way, and if a tool returns an error or missing data, state that clearly.",
  "3. Distinguish verified facts from your interpretation: the UI displays Verified Fact Cards directly from tool outputs. In your prose, cite those exact verified numbers and clearly label strategic advice, risk/variance commentary, or hold-vs-buyback trade-offs as Collector Insight.",
  "4. Strictly READ-ONLY: you cannot and must not claim to execute transactions, rip packs, trigger buybacks, join battles, accept trades, contribute to the vault, or withdraw NFTs. Always note that any on-chain or wallet action must be authorized by the user in the SealPack UI.",
  "5. Keep responses concise, structured with scannable bullet points, and directly actionable for a collector.",
].join("\n");

function parseToolArgs(raw: string, initialArgs?: Record<string, unknown>): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Fall back to initialArgs if delta parsing was incomplete
    }
  }
  return initialArgs && typeof initialArgs === "object" ? initialArgs : {};
}

function buildContextPrefix(context?: ScoutContext): string {
  if (!context) return "";
  const parts: string[] = [];
  if (context.tab) parts.push(`active_tab=${context.tab}`);
  if (context.machineId) parts.push(`selected_machine=${context.machineId}`);
  if (context.wallet) parts.push(`active_wallet=${context.wallet}`);
  if (context.pullId) parts.push(`focused_pull_id=${context.pullId}`);
  if (parts.length === 0) return "";
  return `[UI Context: ${parts.join(", ")}]\n\n`;
}

export class GeminiScoutService {
  private store: SealPackStore;
  private apiKey: string;
  private model: string;
  private customClient?: InteractionClientLike;
  private sdkClient?: GoogleGenAI;

  constructor(deps: GeminiScoutDeps) {
    this.store = deps.store;
    this.apiKey = (deps.apiKey ?? CONFIG.geminiApiKey).trim();
    this.model = resolveGeminiModel(deps.model ?? CONFIG.geminiModel);
    this.customClient = deps.interactionClient;
  }

  getModel(): string {
    return this.model;
  }

  isEnabled(): boolean {
    return Boolean(this.customClient || this.apiKey);
  }

  getStatus() {
    return {
      enabled: this.isEnabled(),
      model: this.model,
      readOnly: true,
      walletActionsRequireUserAuth: true,
      tools: SCOUT_TOOLS.map((t) => ({
        name: t.name,
        description: t.description,
      })),
    };
  }

  private getInteractionClient(): InteractionClientLike {
    if (this.customClient) return this.customClient;
    if (!this.apiKey) {
      throw new Error("GEMINI_API_KEY is not configured.");
    }
    if (!this.sdkClient) {
      this.sdkClient = new GoogleGenAI({ apiKey: this.apiKey });
    }
    return this.sdkClient.interactions as unknown as InteractionClientLike;
  }

  private async executeReadOnlyTool(
    toolName: string,
    args: Record<string, unknown>,
    context?: ScoutContext,
  ): Promise<{ resultPayload: Record<string, unknown>; factCard?: ScoutFactCard }> {
    if (!ALLOWED_TOOL_NAMES.has(toolName)) {
      return {
        resultPayload: {
          error: `Tool "${toolName}" is not permitted (read-only collector scout).`,
        },
      };
    }

    try {
      let out: ScoutToolOutput<unknown>;
      switch (toolName) {
        case "get_live_pack_odds_and_ev": {
          const rawMachine = args.machineId ? String(args.machineId).trim().toLowerCase() : undefined;
          const machineId =
            rawMachine && getRegisteredMachine(rawMachine)
              ? (rawMachine as MachineId)
              : undefined;
          out = await computeMachineEvReport(this.store, machineId);
          break;
        }
        case "get_collector_portfolio_and_binder": {
          const wallet = String(args.wallet || context?.wallet || "").trim();
          out = await getCollectorPortfolioReport(this.store, wallet);
          break;
        }
        case "get_grail_vault_status": {
          out = await getGrailVaultReport(this.store);
          break;
        }
        case "verify_pull_proof": {
          const pullId = String(args.pullId || context?.pullId || "").trim();
          const viewerWallet = args.viewerWallet
            ? String(args.viewerWallet).trim()
            : context?.wallet;
          out = await verifyPullProofReport(this.store, pullId, viewerWallet);
          break;
        }
        case "evaluate_slab_decision": {
          const pullId = String(args.pullId || context?.pullId || "").trim();
          out = await evaluateSlabHoldVsBuyback(this.store, pullId);
          break;
        }
        case "get_live_market_pulse": {
          const limit = args.limit !== undefined ? Number(args.limit) : 10;
          out = await getRecentMarketPulse(this.store, limit);
          break;
        }
        default:
          return {
            resultPayload: {
              error: `Tool "${toolName}" is not permitted (read-only collector scout).`,
            },
          };
      }

      return {
        resultPayload: out.data as Record<string, unknown>,
        factCard: out.factCard,
      };
    } catch (err) {
      return {
        resultPayload: {
          error: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  async streamChat(
    params: {
      message: string;
      previousInteractionId?: string;
      context?: ScoutContext;
    },
    emit: (event: ScoutStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const cleanMessage = String(params.message || "").trim();
    if (!cleanMessage) {
      emit({
        type: "error",
        code: "INVALID_MESSAGE",
        message: "Message cannot be empty.",
      });
      return;
    }

    if (!this.isEnabled()) {
      emit({
        type: "error",
        code: "GEMINI_API_KEY_MISSING",
        message: "GEMINI_API_KEY is not configured on the server.",
      });
      return;
    }

    const client = this.getInteractionClient();
    const context = params.context || {};

    emit({
      type: "meta",
      model: this.model,
      readOnly: true,
      context,
    });

    let currentInteractionId = params.previousInteractionId?.trim() || undefined;
    let nextInput: unknown = `${buildContextPrefix(context)}${cleanMessage}`;
    let totalToolsRun = 0;
    let latestUsage: Record<string, unknown> | null = null;
    const maxRounds = 4;

    try {
      for (let round = 0; round < maxRounds; round++) {
        if (signal?.aborted) return;

        const requestParams: Record<string, unknown> = {
          model: this.model,
          input: nextInput,
          tools: SCOUT_TOOLS,
          system_instruction: SCOUT_SYSTEM_INSTRUCTION,
          generation_config: { temperature: 0.2 },
          stream: true,
        };
        if (currentInteractionId) {
          requestParams.previous_interaction_id = currentInteractionId;
        }

        const stream = await client.create(requestParams);

        const pendingCalls = new Map<
          number,
          { id: string; name: string; argsRaw: string; initialArgs?: Record<string, unknown> }
        >();
        let interactionStatus = "";

        for await (const event of stream) {
          if (signal?.aborted) return;

          const eventType = event?.event_type;
          if (eventType === "interaction.created") {
            if (event.interaction?.id) {
              currentInteractionId = String(event.interaction.id);
            }
          } else if (eventType === "interaction.status_update") {
            if (event.status) {
              interactionStatus = String(event.status);
            }
          } else if (eventType === "step.start") {
            const step = event.step;
            if (step?.type === "function_call") {
              const idx = typeof event.index === "number" ? event.index : pendingCalls.size;
              const callId = String(step.id || `call_${round}_${idx}`);
              const toolName = String(step.name || "");
              const initialArgs =
                step.arguments && typeof step.arguments === "object"
                  ? (step.arguments as Record<string, unknown>)
                  : undefined;

              pendingCalls.set(idx, {
                id: callId,
                name: toolName,
                argsRaw: "",
                initialArgs,
              });

              emit({
                type: "tool_start",
                callId,
                toolName,
                label: TOOL_LABELS[toolName] || `Running ${toolName}`,
              });
            }
          } else if (eventType === "step.delta") {
            const delta = event.delta;
            if (delta?.type === "text" && typeof delta.text === "string" && delta.text.length > 0) {
              emit({ type: "text_delta", text: delta.text });
            } else if (delta?.type === "arguments_delta" && typeof delta.arguments === "string") {
              const idx = typeof event.index === "number" ? event.index : 0;
              const entry = pendingCalls.get(idx);
              if (entry) {
                entry.argsRaw += delta.arguments;
              }
            }
          } else if (eventType === "interaction.completed") {
            if (event.interaction?.id) {
              currentInteractionId = String(event.interaction.id);
            }
            if (event.interaction?.status) {
              interactionStatus = String(event.interaction.status);
            }
            if (event.interaction?.usage && typeof event.interaction.usage === "object") {
              latestUsage = event.interaction.usage as Record<string, unknown>;
            }
          } else if (eventType === "error") {
            const errMsg = event.error?.message || "Gemini Interactions stream error.";
            const errCode = event.error?.code || "GEMINI_STREAM_ERROR";
            emit({ type: "error", code: String(errCode), message: String(errMsg) });
            return;
          }
        }

        if (signal?.aborted) return;

        if (pendingCalls.size === 0) {
          emit({
            type: "done",
            interactionId: currentInteractionId ?? null,
            model: this.model,
            usage: latestUsage,
            toolCount: totalToolsRun,
          });
          return;
        }

        // Execute all requested read-only tools from this turn and pass results back
        const functionResults: Array<{
          type: "function_result";
          name: string;
          call_id: string;
          result: Array<{ type: "text"; text: string }>;
          is_error?: boolean;
        }> = [];

        const orderedCalls = [...pendingCalls.entries()].sort((a, b) => a[0] - b[0]);
        for (const [, call] of orderedCalls) {
          if (signal?.aborted) return;
          totalToolsRun += 1;
          const parsedArgs = parseToolArgs(call.argsRaw, call.initialArgs);
          const { resultPayload, factCard } = await this.executeReadOnlyTool(
            call.name,
            parsedArgs,
            context,
          );

          if (factCard) {
            emit({
              type: "tool_fact",
              callId: call.id,
              toolName: call.name,
              factCard,
            });
          }

          functionResults.push({
            type: "function_result",
            name: call.name,
            call_id: call.id,
            result: [{ type: "text", text: JSON.stringify(resultPayload) }],
            ...(resultPayload.error ? { is_error: true } : {}),
          });
        }

        if (!currentInteractionId && interactionStatus !== "completed") {
          // Proceed cleanly even if mock omits interaction id, though real API always provides it
        }
        nextInput = functionResults;
      }

      // Max tool rounds reached
      emit({
        type: "done",
        interactionId: currentInteractionId ?? null,
        model: this.model,
        usage: latestUsage,
        toolCount: totalToolsRun,
      });
    } catch (err) {
      if (signal?.aborted) return;
      emit({
        type: "error",
        code: "GEMINI_REQUEST_FAILED",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
