import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Eye, EyeOff, Pin, RefreshCw, Save, Search } from "lucide-react";
import { toast } from "sonner";
import { useNetwork } from "../context/NetworkContext";
import { api, type PullRecord, type ShowcaseSettingsDTO } from "../services/api";
import { isValidEvmAddress } from "../services/wallet";
import { friendlyError } from "../utils/errors";
import { PaginationBar } from "./PaginationBar";

interface ShowcaseSettingsCardProps {
  walletAddress: string;
  ownedItems: PullRecord[];
  isPromoSession?: boolean;
  onEnsureSession?: () => Promise<string | void>;
  onOpenPublicShowcase?: (wallet: string) => void;
}

export function ShowcaseSettingsCard({
  walletAddress,
  ownedItems,
  isPromoSession = false,
  onEnsureSession,
  onOpenPublicShowcase,
}: ShowcaseSettingsCardProps) {
  const { activeNetwork } = useNetwork();
  const [loadState, setLoadState] = useState<"idle" | "loading" | "loaded" | "error">("idle");
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<ShowcaseSettingsDTO | null>(null);
  const [isPublic, setIsPublic] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [featuredIds, setFeaturedIds] = useState<string[]>([]);
  const [slabSearch, setSlabSearch] = useState("");
  const [slabPage, setSlabPage] = useState(1);
  const [copied, setCopied] = useState(false);
  const reqIdRef = useRef(0);
  const SLAB_PAGE_SIZE = 12;

  const hasValidWallet = isValidEvmAddress(walletAddress);
  const ownedSlabs = useMemo(
    () => ownedItems.filter((i) => i.status === "OWNED"),
    [ownedItems],
  );
  const orderedOwnedSlabs = useMemo(() => {
    const pinnedSet = new Set(featuredIds);
    const pinnedOwned = ownedSlabs.filter((s) => pinnedSet.has(s.pullId));
    const otherOwned = ownedSlabs.filter((s) => !pinnedSet.has(s.pullId));
    const combined = [...pinnedOwned, ...otherOwned];
    const q = slabSearch.trim().toLowerCase();
    return q ? combined.filter((s) => s.card.name.toLowerCase().includes(q)) : combined;
  }, [featuredIds, ownedSlabs, slabSearch]);
  const displayedSlabs = useMemo(() => {
    const start = (slabPage - 1) * SLAB_PAGE_SIZE;
    return orderedOwnedSlabs.slice(start, start + SLAB_PAGE_SIZE);
  }, [orderedOwnedSlabs, slabPage]);
  const unavailablePinnedIds = useMemo(() => {
    const ownedSet = new Set(ownedSlabs.map((s) => s.pullId));
    return featuredIds.filter((id) => !ownedSet.has(id));
  }, [featuredIds, ownedSlabs]);

  const loadSettings = useCallback(async () => {
    const reqId = ++reqIdRef.current;
    setSettings(null);
    setIsPublic(false);
    setDisplayName("");
    setBio("");
    setFeaturedIds([]);
    setLoadError("");
    if (!hasValidWallet || isPromoSession) {
      setLoadState("idle");
      return;
    }
    setLoadState("loading");
    try {
      await onEnsureSession?.();
      const res = await api.getMyShowcase(walletAddress);
      if (reqId !== reqIdRef.current) return;
      setSettings(res.settings);
      setIsPublic(res.settings.isPublic);
      setDisplayName(res.settings.displayName);
      setBio(res.settings.bio);
      setFeaturedIds(res.settings.featuredCardIds);
      setLoadState("loaded");
    } catch (err) {
      if (reqId !== reqIdRef.current) return;
      setLoadState("error");
      setLoadError(friendlyError(err, "Sign in with your wallet to load Showcase settings"));
    }
  }, [activeNetwork, hasValidWallet, isPromoSession, onEnsureSession, walletAddress]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const toggleFeatured = (pullId: string) => {
    if (featuredIds.includes(pullId)) {
      setFeaturedIds((prev) => prev.filter((id) => id !== pullId));
      return;
    }
    if (featuredIds.length >= 3) {
      toast.info("You can pin up to 3 featured slabs.");
      return;
    }
    setFeaturedIds((prev) => (prev.includes(pullId) || prev.length >= 3 ? prev : [...prev, pullId]));
  };

  const handleSave = async () => {
    if (!hasValidWallet) return;
    if (isPromoSession) {
      toast.info("Connect a real wallet to publish a Collector Showcase.");
      return;
    }
    setSaving(true);
    try {
      await onEnsureSession?.();
      const res = await api.updateMyShowcase({
        wallet: walletAddress,
        isPublic,
        displayName,
        bio,
        featuredCardIds: featuredIds,
      });
      setSettings(res.settings);
      setIsPublic(res.settings.isPublic);
      setDisplayName(res.settings.displayName);
      setBio(res.settings.bio);
      setFeaturedIds(res.settings.featuredCardIds);
      toast.success(res.settings.isPublic ? "Public Collector Showcase published!" : "Showcase saved (Private).");
    } catch (err) {
      toast.error(friendlyError(err, "Failed to update Showcase settings"));
    } finally {
      setSaving(false);
    }
  };

  const publicUrl = `${window.location.origin}${window.location.pathname}${window.location.search}#/collector/${walletAddress.toLowerCase()}`;

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied(true);
      toast.success("Showcase link copied!");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Could not copy URL.");
    }
  };

  if (isPromoSession) {
    return (
      <div className="panel" style={{ padding: 14, fontSize: 12.5, color: "var(--t2)" }}>
        Public Collector Showcase requires a signed real wallet session. Connect a real wallet to customize your public profile.
      </div>
    );
  }

  return (
    <div className="panel" data-testid="showcase-settings-card" style={{ display: "grid", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800 }}>Public Collector Showcase</h3>
            <span
              className="mono"
              style={{
                fontSize: 10,
                padding: "2px 8px",
                borderRadius: 999,
                background: isPublic ? "rgba(16, 185, 129, 0.14)" : "rgba(148, 163, 184, 0.14)",
                border: `1px solid ${isPublic ? "rgba(16, 185, 129, 0.4)" : "rgba(148, 163, 184, 0.3)"}`,
                color: isPublic ? "#34d399" : "var(--t2)",
              }}
            >
              {isPublic ? "PUBLIC" : "PRIVATE"}
            </span>
          </div>
          <div style={{ fontSize: 12, color: "var(--t2)", marginTop: 2 }}>
            Share an opt-in showcase profile (display name, bio, pinned 3 slabs &amp; share link). Private hides your showcase profile; wallet holdings remain readable on the ledger for P2P trading and proof verification.
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className={`btn btn-sm ${isPublic ? "btn-primary" : ""}`}
            data-testid="showcase-visibility-toggle"
            onClick={() => setIsPublic((v) => !v)}
          >
            {isPublic ? <Eye size={13} /> : <EyeOff size={13} />}
            <span>{isPublic ? "Public Enabled" : "Private (Click to Enable)"}</span>
          </button>

          {settings?.isPublic && (
            <button type="button" className="btn btn-sm" onClick={handleCopyUrl}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
              <span>{copied ? "Copied" : "Copy Link"}</span>
            </button>
          )}

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              if (onOpenPublicShowcase) {
                onOpenPublicShowcase(walletAddress);
              } else {
                window.location.hash = `#/collector/${walletAddress.toLowerCase()}`;
              }
            }}
          >
            <ExternalLink size={13} />
            <span>Preview</span>
          </button>
        </div>
      </div>

      {loadState === "error" && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
            padding: "8px 12px",
            borderRadius: 10,
            border: "1px solid rgba(251, 191, 36, 0.35)",
            background: "rgba(245, 158, 11, 0.1)",
            color: "#fde68a",
            fontSize: 12,
          }}
        >
          <span>{loadError || "Wallet session required to edit Collector Showcase."}</span>
          <button type="button" className="btn btn-sm" onClick={() => void loadSettings()}>
            <RefreshCw size={12} />
            <span>Retry Load</span>
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <label style={{ display: "grid", gap: 5, fontSize: 12 }}>
          <span style={{ color: "var(--t2)", fontWeight: 600 }}>Display Name (max 32 chars)</span>
          <input
            type="text"
            maxLength={32}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="e.g. Arc Relic Hunter"
            style={{
              padding: "8px 10px",
              borderRadius: 10,
              border: "1px solid var(--bdr)",
              background: "rgba(0,0,0,0.28)",
              color: "#fff",
              fontSize: 13,
            }}
          />
        </label>

        <label style={{ display: "grid", gap: 5, fontSize: 12 }}>
          <span style={{ color: "var(--t2)", fontWeight: 600 }}>Collector Bio (max 160 chars)</span>
          <input
            type="text"
            maxLength={160}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            placeholder="Collecting Spark Cyber Relics & Daily Capsules"
            style={{
              padding: "8px 10px",
              borderRadius: 10,
              border: "1px solid var(--bdr)",
              background: "rgba(0,0,0,0.28)",
              color: "#fff",
              fontSize: 13,
            }}
          />
        </label>
      </div>

      <div style={{ display: "grid", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <div style={{ fontSize: 12, color: "var(--t2)", fontWeight: 600 }}>
            Pinned Slabs ({featuredIds.length}/3) — only currently held slabs can be pinned
          </div>
          {ownedSlabs.length > SLAB_PAGE_SIZE && (
            <div className="relative">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
              <input
                type="text"
                value={slabSearch}
                onChange={(e) => {
                  setSlabSearch(e.target.value);
                  setSlabPage(1);
                }}
                placeholder="Filter held slabs..."
                data-testid="showcase-picker-search"
                style={{
                  padding: "4px 10px 4px 26px",
                  borderRadius: 8,
                  border: "1px solid var(--bdr)",
                  background: "rgba(0,0,0,0.28)",
                  color: "#fff",
                  fontSize: 11.5,
                  width: 170,
                }}
              />
            </div>
          )}
        </div>
        {displayedSlabs.length === 0 && unavailablePinnedIds.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--t3)" }}>
            {ownedSlabs.length === 0
              ? "Claim a Daily Capsule or open a pack to hold slabs that can be pinned here."
              : "No held slabs match that search filter."}
          </div>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {unavailablePinnedIds.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => toggleFeatured(id)}
                className="btn btn-sm btn-primary"
                style={{ fontSize: 11, borderColor: "rgba(251, 191, 36, 0.5)" }}
                title="Pinned slab no longer in OWNED custody — click to unpin"
              >
                <Pin size={11} />
                <span>Unavailable ({id.slice(0, 12)}…) · Unpin</span>
              </button>
            ))}
            {displayedSlabs.map((slab) => {
              const selected = featuredIds.includes(slab.pullId);
              return (
                <button
                  key={slab.pullId}
                  type="button"
                  onClick={() => toggleFeatured(slab.pullId)}
                  className={`btn btn-sm ${selected ? "btn-primary" : ""}`}
                  style={{ fontSize: 11 }}
                >
                  <Pin size={11} />
                  <span>{slab.card.name}</span>
                </button>
              );
            })}
          </div>
        )}
        <PaginationBar
          variant="compact"
          page={slabPage}
          pageSize={SLAB_PAGE_SIZE}
          total={orderedOwnedSlabs.length}
          totalPages={Math.ceil(orderedOwnedSlabs.length / SLAB_PAGE_SIZE)}
          itemLabel="slabs"
          testIdPrefix="showcase-picker-pagination"
          onPageChange={setSlabPage}
        />
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          data-testid="showcase-save-btn"
          disabled={saving || loadState !== "loaded"}
          onClick={handleSave}
        >
          <Save size={13} />
          <span>{saving ? "Saving..." : "Save Showcase"}</span>
        </button>
      </div>
    </div>
  );
}
