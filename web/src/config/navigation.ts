import {
  Activity,
  Archive,
  ArrowLeftRight,
  BookOpen,
  Gift,
  Grid,
  Layers,
  PackageOpen,
  Shield,
  Swords,
  Trophy,
} from "lucide-react";

export type ModuleId = "gacha" | "vault" | "exchange" | "explorer";

export type SubTabId =
  | "packs"
  | "deck-duel"
  | "battles"
  | "vault"
  | "slabs"
  | "binder"
  | "missions"
  | "trades"
  | "gifts"
  | "feed"
  | "leaderboard";

export interface ModuleSpec {
  id: ModuleId;
  label: string;
  subtitle: string;
  icon: typeof PackageOpen;
  badge?: string;
  showCollectionCount?: boolean;
  defaultSubTab: SubTabId;
}

export interface SubTabSpec {
  id: SubTabId;
  moduleId: ModuleId;
  label: string;
  icon: typeof PackageOpen;
  badge?: string;
  countKey?: "collection" | "trades" | "gifts";
}

export const SIDEBAR_MODULES: ModuleSpec[] = [
  {
    id: "gacha",
    label: "Gacha",
    subtitle: "Packs, Deck Duel & Vault",
    icon: PackageOpen,
    defaultSubTab: "packs",
  },
  {
    id: "vault",
    label: "Vault",
    subtitle: "Slabs, Set Binder & XP",
    icon: Layers,
    showCollectionCount: true,
    defaultSubTab: "slabs",
  },
  {
    id: "exchange",
    label: "Exchange",
    subtitle: "P2P Swaps & Gift Packs",
    icon: ArrowLeftRight,
    badge: "P2",
    defaultSubTab: "trades",
  },
  {
    id: "explorer",
    label: "Explorer",
    subtitle: "Live Feed & Leaderboard",
    icon: Activity,
    defaultSubTab: "feed",
  },
];

export const MODULE_SUBTABS: Record<ModuleId, SubTabSpec[]> = {
  gacha: [
    { id: "packs", moduleId: "gacha", label: "Packs", icon: PackageOpen },
    { id: "deck-duel", moduleId: "gacha", label: "Deck Duel", icon: Shield, badge: "FREE" },
    { id: "battles", moduleId: "gacha", label: "Battles", icon: Swords, badge: "P1" },
    { id: "vault", moduleId: "gacha", label: "Grail Vault", icon: Archive },
  ],
  vault: [
    { id: "slabs", moduleId: "vault", label: "My Slabs", icon: Grid, countKey: "collection" },
    { id: "binder", moduleId: "vault", label: "Set Binder", icon: BookOpen },
    { id: "missions", moduleId: "vault", label: "Missions & XP", icon: Trophy },
  ],
  exchange: [
    { id: "trades", moduleId: "exchange", label: "P2P Trades", icon: ArrowLeftRight, countKey: "trades" },
    { id: "gifts", moduleId: "exchange", label: "Gift Packs", icon: Gift, countKey: "gifts" },
  ],
  explorer: [
    { id: "feed", moduleId: "explorer", label: "Live Feed", icon: Activity },
    { id: "leaderboard", moduleId: "explorer", label: "Leaderboard", icon: Trophy },
  ],
};

export const INITIAL_SUBTABS_BY_MODULE: Record<ModuleId, SubTabId> = {
  gacha: "packs",
  vault: "slabs",
  exchange: "trades",
  explorer: "feed",
};

export function getDefaultSubTab(moduleId: ModuleId): SubTabId {
  return INITIAL_SUBTABS_BY_MODULE[moduleId];
}

export function getModuleForSubTab(subTab: SubTabId): ModuleId {
  for (const mod of SIDEBAR_MODULES) {
    if (MODULE_SUBTABS[mod.id].some((t) => t.id === subTab)) {
      return mod.id;
    }
  }
  return "gacha";
}
