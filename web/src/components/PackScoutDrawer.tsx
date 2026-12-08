import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Bot,
  CheckCircle2,
  Coins,
  Cpu,
  Lock,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  X,
} from "lucide-react";
import {
  getScoutSnapshot,
  getScoutStatus,
  ScoutApiError,
  streamScoutChat,
  type ScoutContext,
  type ScoutFactCard,
  type ScoutSnapshot,
  type ScoutStatus,
} from "../services/scoutApi";
import { shortAddr } from "../services/wallet";
import { cn } from "../utils/cn";

export interface ScoutAutoSubmitRequest {
  id: number;
  prompt: string;
  pullId?: string;
}

interface PackScoutDrawerProps {
  open: boolean;
  onClose: () => void;
  context: ScoutContext;
  autoSubmitRequest?: ScoutAutoSubmitRequest | null;
}

interface ChatTurnMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  streaming?: boolean;
  model?: string;
  activeTools?: Array<{ callId: string; toolName: string; label: string }>;
  factCards?: ScoutFactCard[];
  usage?: Record<string, unknown> | null;
  error?: string;
}

function renderInlineMarkdown(text: string): Array<string | JSX.Element> {
  const tokens: Array<string | JSX.Element> = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      tokens.push(text.slice(lastIdx, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      tokens.push(
        <strong key={`b-${keyIdx++}`} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      tokens.push(
        <code
          key={`c-${keyIdx++}`}
          className="mono rounded bg-white/[0.08] px-1.5 py-0.5 text-[11.5px] text-[#C7F284]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    }
    lastIdx = regex.lastIndex;
  }
  if (lastIdx < text.length) {
    tokens.push(text.slice(lastIdx));
  }
  return tokens;
}

function MarkdownLite({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: JSX.Element[] = [];
  let listItems: string[] = [];
  let keyIdx = 0;

  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={`ul-${keyIdx++}`} className="my-1.5 space-y-1 pl-4 list-disc marker:text-[#C7F284]/80">
        {listItems.map((item, idx) => (
          <li key={idx} className="text-[13px] leading-relaxed text-slate-200">
            {renderInlineMarkdown(item)}
          </li>
        ))}
      </ul>,
    );
    listItems = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }
    if (/^[-*•]\s+/.test(line)) {
      listItems.push(line.replace(/^[-*•]\s+/, ""));
      continue;
    }
    if (/^\d+\.\s+/.test(line)) {
      listItems.push(line.replace(/^\d+\.\s+/, ""));
      continue;
    }
    flushList();
    if (/^#{1,3}\s+/.test(line)) {
      const heading = line.replace(/^#{1,3}\s+/, "");
      blocks.push(
        <div key={`h-${keyIdx++}`} className="mt-2 mb-1 text-[12.5px] font-bold uppercase tracking-wider text-[#C7F284]">
          {renderInlineMarkdown(heading)}
        </div>,
      );
    } else {
      blocks.push(
        <p key={`p-${keyIdx++}`} className="my-1 text-[13px] leading-relaxed text-slate-200">
          {renderInlineMarkdown(line)}
        </p>,
      );
    }
  }
  flushList();

  return <div className="space-y-1">{blocks}</div>;
}

function FactCardView({ card }: { card: ScoutFactCard }) {
  const isCrypto = card.sourceType === "ONCHAIN_CRYPTOGRAPHIC";
  return (
    <div
      data-testid={`scout-fact-card-${card.toolName}`}
      className={cn(
        "rounded-xl border p-3 text-left",
        isCrypto
          ? "border-emerald-400/30 bg-emerald-950/20"
          : "border-cyan-400/25 bg-cyan-950/15",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {isCrypto ? (
            <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
          ) : (
            <Cpu size={14} className="text-cyan-300 shrink-0" />
          )}
          <span className="text-[12px] font-bold text-white truncate">{card.title}</span>
        </div>
        <span
          className={cn(
            "mono rounded-full px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider shrink-0",
            isCrypto
              ? "bg-emerald-400/15 text-emerald-300 border border-emerald-400/30"
              : "bg-cyan-400/15 text-cyan-200 border border-cyan-400/30",
          )}
        >
          {isCrypto ? "ONCHAIN / CRYPTOGRAPHIC" : "DETERMINISTIC ENGINE"}
        </span>
      </div>

      <p className="mt-1.5 text-[11.5px] leading-snug text-slate-300">{card.summary}</p>

      {card.metrics.length > 0 && (
        <div className="mt-2.5 grid grid-cols-2 gap-1.5">
          {card.metrics.map((m, idx) => (
            <div
              key={idx}
              className="rounded-lg border border-white/[0.06] bg-[#070B0F]/80 px-2.5 py-1.5"
            >
              <div className="text-[10px] text-slate-400">{m.label}</div>
              <div
                className={cn(
                  "mono text-[11.5px] font-bold mt-0.5 truncate",
                  m.tone === "positive"
                    ? "text-[#C7F284]"
                    : m.tone === "warning"
                      ? "text-amber-300"
                      : m.tone === "muted"
                        ? "text-slate-400"
                        : "text-white",
                )}
                title={m.value}
              >
                {m.value}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="mt-2 flex items-center justify-between text-[10px] text-slate-500 mono">
        <span>Source: {card.sourceLabel}</span>
        <span>{new Date(card.verifiedAt).toLocaleTimeString()}</span>
      </div>
    </div>
  );
}

export function PackScoutDrawer({
  open,
  onClose,
  context,
  autoSubmitRequest,
}: PackScoutDrawerProps) {
  const [status, setStatus] = useState<ScoutStatus | null>(null);
  const [snapshot, setSnapshot] = useState<ScoutSnapshot | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [snapshotError, setSnapshotError] = useState("");
  const [messages, setMessages] = useState<ChatTurnMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [previousInteractionId, setPreviousInteractionId] = useState<string | undefined>(undefined);

  const abortRef = useRef<AbortController | null>(null);
  const lastAutoIdRef = useRef<number | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const loadTelemetry = useCallback(async () => {
    setSnapshotLoading(true);
    setSnapshotError("");
    try {
      const [statusRes, snapRes] = await Promise.all([
        getScoutStatus(),
        getScoutSnapshot({
          wallet: context.wallet,
          machineId: context.machineId,
          pullId: context.pullId,
        }),
      ]);
      setStatus(statusRes);
      setSnapshot(snapRes);
    } catch (err) {
      setSnapshotError(err instanceof Error ? err.message : "Failed to load live scout telemetry");
    } finally {
      setSnapshotLoading(false);
    }
  }, [context.machineId, context.pullId, context.wallet]);

  useEffect(() => {
    if (!open) return;
    void loadTelemetry();
  }, [open, loadTelemetry]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [open, messages]);

  const sendMessage = useCallback(
    async (rawText: string, overridePullId?: string) => {
      const text = rawText.trim();
      if (!text || streaming) return;

      const userId = `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const assistantId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      setInput("");
      setStreaming(true);

      setMessages((prev) => [
        ...prev,
        { id: userId, role: "user", content: text },
        {
          id: assistantId,
          role: "assistant",
          content: "",
          streaming: true,
          model: status?.model || "gemini-4-hydrogen",
          activeTools: [],
          factCards: [],
        },
      ]);

      const controller = new AbortController();
      abortRef.current = controller;

      const effectiveContext: ScoutContext = {
        ...context,
        ...(overridePullId ? { pullId: overridePullId } : {}),
      };

      try {
        await streamScoutChat(
          {
            message: text,
            previousInteractionId,
            context: effectiveContext,
          },
          (ev) => {
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== assistantId) return m;
                if (ev.type === "meta") {
                  return { ...m, model: ev.model };
                }
                if (ev.type === "tool_start") {
                  return {
                    ...m,
                    activeTools: [
                      ...(m.activeTools || []),
                      { callId: ev.callId, toolName: ev.toolName, label: ev.label },
                    ],
                  };
                }
                if (ev.type === "tool_fact") {
                  return {
                    ...m,
                    activeTools: (m.activeTools || []).filter((t) => t.callId !== ev.callId),
                    factCards: [...(m.factCards || []), ev.factCard],
                  };
                }
                if (ev.type === "text_delta") {
                  return {
                    ...m,
                    content: m.content + ev.text,
                  };
                }
                if (ev.type === "done") {
                  if (ev.interactionId) {
                    setPreviousInteractionId(ev.interactionId);
                  }
                  return {
                    ...m,
                    streaming: false,
                    activeTools: [],
                    usage: ev.usage,
                    model: ev.model,
                  };
                }
                if (ev.type === "error") {
                  return {
                    ...m,
                    streaming: false,
                    activeTools: [],
                    error: ev.message,
                  };
                }
                return m;
              }),
            );
          },
          controller.signal,
        );
      } catch (err) {
        if ((err as Error)?.name === "AbortError") {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, streaming: false, activeTools: [] }
                : m,
            ),
          );
        } else {
          const msg =
            err instanceof ScoutApiError && err.code === "GEMINI_API_KEY_MISSING"
              ? "GEMINI_API_KEY is not configured on the server. Add it to .env and restart the server to enable AI insights (live deterministic telemetry above remains active)."
              : err instanceof Error
                ? err.message
                : "AI Scout stream failed";
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, streaming: false, activeTools: [], error: msg }
                : m,
            ),
          );
        }
      } finally {
        abortRef.current = null;
        setStreaming(false);
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId && m.streaming ? { ...m, streaming: false } : m)),
        );
      }
    },
    [context, previousInteractionId, status?.model, streaming],
  );

  useEffect(() => {
    if (!open || !autoSubmitRequest) return;
    if (lastAutoIdRef.current === autoSubmitRequest.id) return;
    lastAutoIdRef.current = autoSubmitRequest.id;
    void sendMessage(autoSubmitRequest.prompt, autoSubmitRequest.pullId);
  }, [autoSubmitRequest, open, sendMessage]);

  const stopStream = () => {
    abortRef.current?.abort();
    setStreaming(false);
  };

  const resetThread = () => {
    stopStream();
    setMessages([]);
    setPreviousInteractionId(undefined);
  };

  const quickPrompts = useMemo(() => {
    const prompts: Array<{ label: string; prompt: string }> = [];
    if (context.pullId) {
      prompts.push({
        label: "Audit Pull Proof & Hold/Sell",
        prompt: `Verify pull proof and evaluate Hold vs Instant Buyback economics for pullId ${context.pullId}.`,
      });
    }
    if (context.machineId) {
      prompts.push({
        label: `Analyze ${context.machineId.toUpperCase()} EV & Odds`,
        prompt: `Compare live pool EV, break-even probability, and remaining chase cards across all machines, focusing on ${context.machineId}.`,
      });
    } else {
      prompts.push({
        label: "Best EV Pack Right Now",
        prompt: "Which pack machine currently has the best live EV-to-price ratio and break-even odds?",
      });
    }
    if (context.wallet) {
      prompts.push({
        label: "Binder Gaps & Safe Duplicates",
        prompt: `Inspect my portfolio and set binder for wallet ${context.wallet}. Which duplicates are safe to sell, and which set milestones am I closest to?`,
      });
    }
    prompts.push({
      label: "Grail Vault & Share Math",
      prompt: "Check the active Grail Vault funding progress, remaining USDC needed, and $0.25 contribution win share.",
    });
    return prompts.slice(0, 4);
  }, [context.machineId, context.pullId, context.wallet]);

  const bestMachine = useMemo(() => {
    if (!snapshot) return null;
    const bestId = snapshot.machinesEv.bestValueMachineId;
    return (
      snapshot.machinesEv.machines.find((m) => m.machineId === bestId) ||
      snapshot.machinesEv.machines[0] ||
      null
    );
  }, [snapshot]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm"
      onClick={onClose}
      data-testid="pack-scout-backdrop"
    >
      <aside
        role="dialog"
        aria-label="AI Pack Scout and Collector Copilot"
        data-testid="pack-scout-drawer"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-[520px] flex-col border-l border-white/10 bg-[#0B1015] text-slate-100 shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0E141B] px-4 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#C7F284]/15 border border-[#C7F284]/35 text-[#C7F284]">
                <Sparkles size={15} />
              </div>
              <h2 className="text-[15px] font-extrabold tracking-tight text-white truncate">
                AI Pack Scout
              </h2>
              <span className="mono rounded-full border border-[#C7F284]/30 bg-[#C7F284]/10 px-2 py-0.5 text-[10px] font-bold text-[#C7F284]">
                {status?.model || "gemini-4-hydrogen"}
              </span>
            </div>
            <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold">
                <Lock size={11} />
                Read-only
              </span>
              <span>·</span>
              <span>Verified Engine Data + Gemini Reasoning</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={resetThread}
              title="Reset conversation thread"
              className="btn btn-sm"
              data-testid="scout-reset-btn"
            >
              <RotateCcw size={13} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close AI Pack Scout"
              className="btn btn-sm"
              data-testid="scout-close-btn"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Live Verified Telemetry Strip (Deterministic Engine) */}
        <div className="border-b border-white/[0.07] bg-[#080C10] px-4 py-3">
          <div className="flex items-center justify-between gap-2 mb-2">
            <span className="mono text-[10px] font-bold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
              <CheckCircle2 size={12} />
              VERIFIED BACKEND TELEMETRY · ZERO AI ESTIMATION
            </span>
            <button
              type="button"
              onClick={() => void loadTelemetry()}
              disabled={snapshotLoading}
              className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white bg-transparent border-0 cursor-pointer"
              title="Refresh deterministic telemetry"
            >
              <RefreshCw size={11} className={cn(snapshotLoading && "animate-spin")} />
              <span>Refresh</span>
            </button>
          </div>

          {snapshotError ? (
            <div className="rounded-lg border border-rose-400/30 bg-rose-950/20 px-3 py-2 text-[11.5px] text-rose-200">
              {snapshotError}
            </div>
          ) : snapshot && bestMachine ? (
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-white/[0.08] bg-[#11171D] p-2.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10.5px] text-slate-400">Best EV Now</span>
                  <span
                    className={cn(
                      "mono rounded-full px-1.5 py-0.5 text-[9.5px] font-bold",
                      bestMachine.poolTemperature === "HOT"
                        ? "bg-[#C7F284]/15 text-[#C7F284]"
                        : bestMachine.poolTemperature === "COOLED"
                          ? "bg-amber-400/15 text-amber-300"
                          : "bg-white/10 text-slate-300",
                    )}
                  >
                    {bestMachine.poolTemperature}
                  </span>
                </div>
                <div className="mt-0.5 text-[12.5px] font-bold text-white truncate">
                  {bestMachine.name}
                </div>
                <div className="mt-1 flex items-baseline justify-between gap-1 mono text-[11px]">
                  <span className="text-[#C7F284] font-bold">
                    EV ${bestMachine.liveEvUsdc.toFixed(2)} / ${bestMachine.packPriceUsdc.toFixed(2)}
                  </span>
                  <span className="text-slate-400">
                    {(bestMachine.evToPriceRatio * 100).toFixed(1)}%
                  </span>
                </div>
                <div className="mt-0.5 text-[10.5px] text-slate-400 mono">
                  Break-even: {bestMachine.breakEvenProbabilityPct.toFixed(1)}% · {bestMachine.remainingCount}/{bestMachine.totalSlots} left
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#11171D] p-2.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10.5px] text-slate-400">Grail Vault</span>
                  <Coins size={12} className="text-amber-300" />
                </div>
                <div className="mt-0.5 text-[12.5px] font-bold text-white truncate">
                  {snapshot.vault.title}
                </div>
                <div className="mt-1 flex items-baseline justify-between gap-1 mono text-[11px]">
                  <span className="text-amber-300 font-bold">
                    {snapshot.vault.fundedPct.toFixed(1)}% funded
                  </span>
                  <span className="text-slate-400">
                    ${snapshot.vault.remainingToFundUsdc.toFixed(2)} left
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#C7F284] to-amber-300"
                    style={{ width: `${Math.min(100, snapshot.vault.fundedPct)}%` }}
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <div className="h-[74px] rounded-xl bg-white/[0.04] animate-pulse" />
              <div className="h-[74px] rounded-xl bg-white/[0.04] animate-pulse" />
            </div>
          )}

          {/* Active UI context pills */}
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-400 mono">
            {context.tab && (
              <span className="rounded-md bg-white/[0.05] px-2 py-0.5">tab:{context.tab}</span>
            )}
            {context.machineId && (
              <span className="rounded-md bg-white/[0.05] px-2 py-0.5">machine:{context.machineId}</span>
            )}
            {context.wallet && (
              <span className="rounded-md bg-white/[0.05] px-2 py-0.5">wallet:{shortAddr(context.wallet)}</span>
            )}
            {context.pullId && (
              <span className="rounded-md bg-[#C7F284]/10 text-[#C7F284] px-2 py-0.5">
                pull:{context.pullId.slice(0, 12)}…
              </span>
            )}
          </div>
        </div>

        {/* Unconfigured Key Banner */}
        {status && !status.enabled && (
          <div className="mx-4 mt-3 rounded-xl border border-amber-400/35 bg-amber-950/25 p-3 text-[12px] text-amber-100">
            <div className="flex items-center gap-1.5 font-bold text-amber-300">
              <Terminal size={14} />
              <span>Gemini API Key Required for Conversational Reasoning</span>
            </div>
            <p className="mt-1 text-slate-300 leading-relaxed">
              Live deterministic EV and Grail Vault telemetry above works without a key. To enable
              streaming Gemini collector analysis and tool calling, add{" "}
              <code className="mono text-[#C7F284]">GEMINI_API_KEY</code> to{" "}
              <code className="mono text-[#C7F284]">.env</code> and restart the server.
            </p>
          </div>
        )}

        {/* Message Timeline */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
          {messages.length === 0 && (
            <div className="rounded-2xl border border-white/[0.07] bg-[#10161D] p-4 space-y-3">
              <div className="flex items-center gap-2 text-[13px] font-bold text-white">
                <Bot size={16} className="text-[#C7F284]" />
                <span>Ask the Collector Intelligence Agent</span>
              </div>
              <p className="text-[12.5px] leading-relaxed text-slate-300">
                Every metric is computed deterministically by SealPack&apos;s backend pool engine,
                Arc RPC, and Walrus SHA-256 verification before Gemini interprets the trade-offs.
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                {quickPrompts.map((qp, idx) => (
                  <button
                    key={idx}
                    type="button"
                    disabled={streaming}
                    onClick={() => void sendMessage(qp.prompt)}
                    className="rounded-xl border border-white/10 bg-[#161F27] px-3 py-1.5 text-left text-[11.5px] font-medium text-slate-200 hover:border-[#C7F284]/45 hover:text-white transition-colors cursor-pointer"
                  >
                    {qp.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg) => {
            if (msg.role === "user") {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-tr-sm border border-[#C7F284]/30 bg-[#C7F284]/12 px-3.5 py-2.5 text-[13px] text-white leading-relaxed">
                    {msg.content}
                  </div>
                </div>
              );
            }

            return (
              <div key={msg.id} className="space-y-2.5" data-testid="scout-assistant-turn">
                {/* 1. Tool Activity Indicators */}
                {msg.activeTools && msg.activeTools.length > 0 && (
                  <div className="space-y-1.5">
                    {msg.activeTools.map((t) => (
                      <div
                        key={t.callId}
                        className="flex items-center gap-2 rounded-xl border border-cyan-400/25 bg-cyan-950/20 px-3 py-2 text-[11.5px] text-cyan-200"
                      >
                        <Activity size={13} className="animate-pulse shrink-0 text-cyan-300" />
                        <span className="truncate">{t.label}…</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* 2. Verified Fact Cards */}
                {msg.factCards && msg.factCards.length > 0 && (
                  <div className="space-y-2">
                    {msg.factCards.map((fc) => (
                      <FactCardView key={fc.id} card={fc} />
                    ))}
                  </div>
                )}

                {/* 3. AI Collector Insight */}
                {(msg.content || msg.streaming || msg.error) && (
                  <div className="rounded-2xl rounded-tl-sm border border-white/10 bg-[#11171D] p-3.5">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="mono inline-flex items-center gap-1.5 rounded-full border border-[#C7F284]/30 bg-[#C7F284]/10 px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider text-[#C7F284]">
                        <Sparkles size={10} />
                        AI INSIGHT · {msg.model || "gemini-4-hydrogen"}
                      </span>
                      {msg.streaming && (
                        <span className="mono text-[10px] text-slate-400">streaming…</span>
                      )}
                    </div>

                    {msg.error ? (
                      <div className="text-[12.5px] text-rose-300 leading-relaxed">{msg.error}</div>
                    ) : (
                      <div className="text-[13px] text-slate-200">
                        {msg.content ? (
                          <MarkdownLite text={msg.content} />
                        ) : (
                          <span className="text-[12px] text-slate-400">Analyzing verified data…</span>
                        )}
                        {msg.streaming && (
                          <span className="ml-1 inline-block h-3.5 w-1.5 animate-pulse bg-[#C7F284] align-middle" />
                        )}
                      </div>
                    )}

                    {!msg.streaming && msg.usage && typeof msg.usage.total_tokens === "number" && (
                      <div className="mt-2.5 border-t border-white/[0.06] pt-1.5 text-right mono text-[10px] text-slate-500">
                        Tokens: {String(msg.usage.total_tokens)}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <div ref={scrollEndRef} />
        </div>

        {/* Quick prompts strip when conversation is active */}
        {messages.length > 0 && (
          <div className="flex gap-1.5 overflow-x-auto border-t border-white/[0.05] bg-[#0B1015] px-4 py-2">
            {quickPrompts.map((qp, idx) => (
              <button
                key={idx}
                type="button"
                disabled={streaming}
                onClick={() => void sendMessage(qp.prompt)}
                className="shrink-0 rounded-full border border-white/10 bg-[#141B22] px-2.5 py-1 text-[11px] text-slate-300 hover:border-[#C7F284]/45 hover:text-white cursor-pointer"
              >
                {qp.label}
              </button>
            ))}
          </div>
        )}

        {/* Input Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage(input);
          }}
          className="border-t border-white/[0.08] bg-[#0E141B] p-3.5 space-y-2"
        >
          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void sendMessage(input);
                }
              }}
              placeholder="Ask about live pack EV, break-even odds, binder duplicates, Grail Vault, or pull proofs..."
              disabled={streaming}
              data-testid="scout-input"
              className="flex-1 resize-none rounded-xl border border-white/10 bg-[#080C10] px-3 py-2 text-[13px] text-white placeholder:text-slate-500 focus:border-[#C7F284]/50 focus:outline-none"
            />
            {streaming ? (
              <button
                type="button"
                onClick={stopStream}
                data-testid="scout-stop-btn"
                className="btn h-[42px] px-3.5 border-rose-400/40 bg-rose-950/30 text-rose-200 hover:bg-rose-950/50"
                title="Stop streaming"
              >
                <Square size={14} />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                data-testid="scout-send-btn"
                className="btn btn-primary h-[42px] px-3.5"
                title="Send to AI Pack Scout"
              >
                <Send size={14} />
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5 text-[10.5px] text-slate-400">
            <Lock size={11} className="text-emerald-400 shrink-0" />
            <span>
              Read-only scout · All pack rips, buybacks &amp; wallet transactions require your explicit signature.
            </span>
          </div>
        </form>
      </aside>
    </div>
  );
}
