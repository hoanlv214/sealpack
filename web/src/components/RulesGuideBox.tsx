import { useState } from "react";
import { BookOpen, ChevronDown, ChevronUp, Info } from "lucide-react";

export interface RulesGuideItem {
  label: string;
  detail: string;
}

interface RulesGuideBoxProps {
  title: string;
  summary: string;
  rules: RulesGuideItem[];
  tip?: string;
  defaultOpen?: boolean;
  testId?: string;
}

export function RulesGuideBox({
  title,
  summary,
  rules,
  tip,
  defaultOpen = false,
  testId,
}: RulesGuideBoxProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div
      className="panel"
      data-testid={testId}
      style={{
        padding: "11px 14px",
        background:
          "linear-gradient(135deg, rgba(199, 242, 132, 0.05) 0%, rgba(15, 23, 42, 0.86) 65%, rgba(56, 189, 248, 0.05) 100%)",
        borderColor: open ? "rgba(199, 242, 132, 0.35)" : "var(--bdr)",
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        style={{
          width: "100%",
          background: "transparent",
          border: 0,
          padding: 0,
          color: "inherit",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          textAlign: "left",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
          <div
            style={{
              width: 30,
              height: 30,
              borderRadius: 9,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              background: "rgba(199, 242, 132, 0.12)",
              border: "1px solid rgba(199, 242, 132, 0.3)",
              color: "var(--primary)",
            }}
          >
            <BookOpen size={14} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: 13, fontWeight: 800, color: "#fff" }}>{title}</span>
              <span
                className="mono"
                style={{
                  fontSize: 9.5,
                  padding: "1px 6px",
                  borderRadius: 999,
                  background: "rgba(255,255,255,0.06)",
                  border: "1px solid var(--bdr)",
                  color: "var(--t2)",
                }}
              >
                RULES
              </span>
            </div>
            <div
              style={{
                fontSize: 12,
                color: "var(--t2)",
                marginTop: 2,
                lineHeight: 1.45,
              }}
            >
              {summary}
            </div>
          </div>
        </div>

        <span
          className="btn btn-sm shrink-0"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            fontSize: 11,
            pointerEvents: "none",
          }}
        >
          <span>{open ? "Hide Rules" : "Show Rules"}</span>
          {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </span>
      </button>

      {open && (
        <div
          style={{
            marginTop: 12,
            paddingTop: 12,
            borderTop: "1px solid rgba(255,255,255,0.08)",
            display: "grid",
            gap: 8,
          }}
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {rules.map((r, idx) => (
              <div
                key={r.label}
                style={{
                  padding: "9px 11px",
                  borderRadius: 10,
                  background: "rgba(0,0,0,0.28)",
                  border: "1px solid rgba(255,255,255,0.07)",
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 9,
                }}
              >
                <span
                  className="mono"
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 999,
                    background: "rgba(199, 242, 132, 0.15)",
                    border: "1px solid rgba(199, 242, 132, 0.35)",
                    color: "var(--primary)",
                    fontSize: 10.5,
                    fontWeight: 800,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                    marginTop: 1,
                  }}
                >
                  {idx + 1}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12.2, fontWeight: 700, color: "#fff" }}>{r.label}</div>
                  <div style={{ fontSize: 11.7, color: "var(--t2)", marginTop: 2, lineHeight: 1.45 }}>
                    {r.detail}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {tip && (
            <div
              className="mono"
              style={{
                fontSize: 11,
                color: "#7dd3fc",
                padding: "8px 10px",
                borderRadius: 9,
                background: "rgba(56, 189, 248, 0.08)",
                border: "1px solid rgba(56, 189, 248, 0.25)",
                display: "flex",
                alignItems: "center",
                gap: 7,
              }}
            >
              <Info size={13} style={{ flexShrink: 0 }} />
              <span>{tip}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
