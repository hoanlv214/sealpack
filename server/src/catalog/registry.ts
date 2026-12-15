import {
  DAILY_CAPSULE_CARDS,
  MACHINE_MAP,
  MACHINES,
  P0_COLLECTIONS,
  RARITY_META,
  RARITY_ORDER,
  VAULT_GRAIL_CARDS,
  type CardTemplate,
  type CatalogStatus,
  type CollectionMeta,
  type CoreMachineId,
  type MachineConfig,
  type PackVisualConfig,
  type RaritySpec,
  type RarityTier,
} from "./cards.js";

export type { CatalogStatus };

export interface DynamicCatalogSnapshot {
  collections: CollectionMeta[];
  machines: MachineConfig[];
  cardsByCollection: Record<string, CardTemplate[]>;
}

export interface CategorySummaryDTO {
  slug: string;
  label: string;
  machineCount: number;
  collectionCount: number;
}

export interface UpsertCollectionCardInput {
  id: string;
  name: string;
  set?: string;
  rarity: RarityTier;
  grade: string;
  fmvUsdc: number;
  edition: string;
  tagline: string;
  artworkId?: string;
  imageUrl?: string | null;
  combatFaction?: CoreMachineId | null;
  metadata?: Record<string, unknown>;
  poolCopies: number;
  sortOrder?: number;
}

export interface UpsertMachineInput {
  id: string;
  onchainMachineId?: number;
  name: string;
  subtitle: string;
  theme: string;
  category?: string;
  categoryLabel?: string;
  packPriceUsdc: number;
  buybackRate: number;
  totalSlots: number;
  maxBatches?: number | null;
  accentHex?: string;
  foilGradient?: string;
  packArtUrl?: string | null;
  packVisual?: PackVisualConfig;
  status?: CatalogStatus;
  sortOrder?: number;
}

export interface UpsertCollectionCatalogInput {
  collectionId: string;
  name: string;
  subtitle: string;
  category: string;
  categoryLabel?: string;
  description?: string;
  bannerUrl?: string | null;
  status?: CatalogStatus;
  combatFaction?: CoreMachineId;
  countsTowardSetMilestones?: boolean;
  countsTowardCollectionScore?: boolean;
  sortOrder?: number;
  machine?: UpsertMachineInput | null;
  cards: UpsertCollectionCardInput[];
}

export function computeRaritySpecsFromCards(cards: CardTemplate[]): RaritySpec[] {
  const specs: RaritySpec[] = [];
  for (const rarity of RARITY_ORDER) {
    const group = cards.filter((c) => c.rarity === rarity);
    if (group.length === 0) continue;
    const slotsPerPool = group.reduce((acc, c) => acc + Math.max(1, Math.floor(c.poolCopies || 1)), 0);
    const fmvs = group.map((c) => Number(c.fmvUsdc || 0));
    const minFmv = Math.min(...fmvs);
    const maxFmv = Math.max(...fmvs);
    const totalWeighted = group.reduce(
      (acc, c) => acc + Number(c.fmvUsdc || 0) * Math.max(1, Math.floor(c.poolCopies || 1)),
      0,
    );
    const avgFmv = slotsPerPool > 0 ? Math.round((totalWeighted / slotsPerPool) * 10000) / 10000 : 0;
    const meta = RARITY_META[rarity];
    specs.push({
      rarity,
      label: rarity === "mythic" ? "Mythic Chase" : meta.label,
      color: meta.color,
      slotsPerPool,
      minFmv,
      maxFmv,
      avgFmv,
    });
  }
  return specs;
}

function buildDefaultSnapshot(): DynamicCatalogSnapshot {
  const cardsByCollection: Record<string, CardTemplate[]> = {};
  for (const m of MACHINES) {
    cardsByCollection[m.id] = m.cards.map((c) => ({ ...c }));
  }
  cardsByCollection.grail_vault = VAULT_GRAIL_CARDS.map((c) => ({
    ...c,
    machineId: "grail_vault",
    poolCopies: 1,
  }));
  cardsByCollection.daily_capsule = DAILY_CAPSULE_CARDS.map((c) => ({ ...c }));

  return {
    collections: P0_COLLECTIONS.map((c) => ({ ...c })),
    machines: MACHINES.map((m) => ({
      ...m,
      rarities: m.rarities.map((r) => ({ ...r })),
      cards: m.cards.map((c) => ({ ...c })),
      packVisual: m.packVisual ? { ...m.packVisual } : undefined,
    })),
    cardsByCollection,
  };
}

let liveSnapshot: DynamicCatalogSnapshot = buildDefaultSnapshot();
let machineById = new Map<string, MachineConfig>();
let collectionById = new Map<string, CollectionMeta>();
let cardByDefId = new Map<string, CardTemplate>();

function rebuildIndexes(): void {
  machineById = new Map(liveSnapshot.machines.map((m) => [m.id, m]));
  collectionById = new Map(liveSnapshot.collections.map((c) => [c.collectionId, c]));
  cardByDefId = new Map<string, CardTemplate>();
  for (const list of Object.values(liveSnapshot.cardsByCollection)) {
    for (const card of list) {
      cardByDefId.set(card.id, card);
    }
  }
  for (const key of Object.keys(MACHINE_MAP)) {
    if (!machineById.has(key)) {
      delete MACHINE_MAP[key];
    }
  }
  for (const m of liveSnapshot.machines) {
    MACHINE_MAP[m.id] = m;
  }
}

rebuildIndexes();

export function getDefaultCatalogSnapshot(): DynamicCatalogSnapshot {
  return buildDefaultSnapshot();
}

export function getLiveCatalogSnapshot(): DynamicCatalogSnapshot {
  return liveSnapshot;
}

export function syncCatalogRegistry(snapshot: DynamicCatalogSnapshot): void {
  liveSnapshot = {
    collections: [...snapshot.collections].sort((a, b) => a.sortOrder - b.sortOrder),
    machines: [...snapshot.machines].sort((a, b) => a.sortOrder - b.sortOrder),
    cardsByCollection: { ...snapshot.cardsByCollection },
  };
  rebuildIndexes();
}

export function resetCatalogRegistryToDefaults(): void {
  syncCatalogRegistry(buildDefaultSnapshot());
}

export function getRegisteredMachines(opts?: {
  includeDraft?: boolean;
  includeArchived?: boolean;
  category?: string;
}): MachineConfig[] {
  const catFilter = opts?.category?.trim().toLowerCase();
  return liveSnapshot.machines.filter((m) => {
    if (!opts?.includeDraft && m.status === "DRAFT") return false;
    if (!opts?.includeArchived && (m.status === "ARCHIVED" || m.status === "SOLD_OUT")) return false;
    if (catFilter && catFilter !== "all" && m.category.toLowerCase() !== catFilter) return false;
    return true;
  });
}

export function getRegisteredMachine(machineId: string): MachineConfig | undefined {
  return machineById.get(String(machineId || "").trim().toLowerCase()) || machineById.get(machineId);
}

export function getRegisteredCollections(opts?: {
  includeDraft?: boolean;
  includeArchived?: boolean;
  category?: string;
}): CollectionMeta[] {
  const catFilter = opts?.category?.trim().toLowerCase();
  return liveSnapshot.collections.filter((c) => {
    if (!opts?.includeDraft && c.status === "DRAFT") return false;
    if (!opts?.includeArchived && (c.status === "ARCHIVED" || c.status === "SOLD_OUT")) return false;
    if (catFilter && catFilter !== "all" && c.category.toLowerCase() !== catFilter) return false;
    return true;
  });
}

export function getRegisteredCollection(collectionId: string): CollectionMeta | undefined {
  return collectionById.get(String(collectionId || "").trim().toLowerCase()) || collectionById.get(collectionId);
}

export function getRegisteredCardByDefId(cardDefinitionId: string): CardTemplate | undefined {
  return cardByDefId.get(cardDefinitionId);
}

export function resolveOnchainMachineId(machineId: string): number | undefined {
  return getRegisteredMachine(machineId)?.onchainMachineId;
}

export function getRegisteredCategories(opts?: { includeDraft?: boolean }): CategorySummaryDTO[] {
  const map = new Map<string, CategorySummaryDTO>();
  const activeCols = getRegisteredCollections({ includeDraft: opts?.includeDraft });
  const activeMachines = getRegisteredMachines({ includeDraft: opts?.includeDraft });

  for (const m of activeMachines) {
    const slug = m.category || "core";
    const existing = map.get(slug);
    if (existing) {
      existing.machineCount += 1;
    } else {
      map.set(slug, {
        slug,
        label: m.categoryLabel || slug,
        machineCount: 1,
        collectionCount: 0,
      });
    }
  }
  for (const c of activeCols) {
    const slug = c.category || "core";
    const existing = map.get(slug);
    if (existing) {
      existing.collectionCount += 1;
    } else if (opts?.includeDraft) {
      map.set(slug, {
        slug,
        label: c.categoryLabel || slug,
        machineCount: 0,
        collectionCount: 1,
      });
    }
  }
  return Array.from(map.values()).filter((c) => c.machineCount > 0 || opts?.includeDraft);
}
