import { useCallback, useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Eye, EyeOff, Pin, Save } from "lucide-react";
import { toast } from "sonner";
import { api, type PullRecord, type ShowcaseSettingsDTO } from "../services/api";
import { friendlyError } from "../utils/errors";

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
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<ShowcaseSettingsDTO | null>(null);
  const [isPublic, setIsPublic] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [featuredIds, setFeaturedIds] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);

  const hasValidWallet = /^0x[0-9a-fA-F]{40}$/.test(walletAddress);
  const ownedSlabs = ownedItems.filter((i) => i.status === "OWNED");

  const loadSettings = useCallback(async () => {
    if (!hasValidWallet || isPromoSession) return;
    setLoading(true);
    try {
      await onEnsureSession?.();
      const res = await api.getMyShowcase(walletAddress);
      setSettings(res.settings);
      setIsPublic(res.settings.isPublic);
      setDisplayName(res.settings.displayName);
      setBio(res.settings.bio);
      setFeaturedIds(res.settings.featuredCardIds);
    } catch {
      // fail gracefully until user explicitly saves/connects session
    } finally {
      setLoading(false);
    }
  }, [hasValidWallet, isPromoSession, onEnsureSession, walletAddress]);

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

  const publicUrl = `${window.location.origin}${window.location.pathname}#/collector/${walletAddress.toLowerCase()}`;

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

      <div>
        <div style={{ fontSize: 12, color: "var(--t2)", fontWeight: 600, marginBottom: 8 }}>
          Pinned Slabs ({featuredIds.length}/3) — only currently held slabs can be pinned
        </div>
        {ownedSlabs.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--t3)" }}>
            Claim a Daily Capsule or open a pack to hold slabs that can be pinned here.
          </div>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {ownedSlabs.slice(0, 24).map((slab) => {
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
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          data-testid="showcase-save-btn"
          disabled={saving || loading}
          onClick={handleSave}
        >
          <Save size={13} />
          <span>{saving ? "Saving..." : "Save Showcase"}</span>
        </button>
      </div>
    </div>
  );
}
