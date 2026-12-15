import { createHash, randomBytes, randomInt } from "node:crypto";
import {
  RARITY_META,
  RARITY_ORDER,
  type CardTemplate,
  type MachineConfig,
  type MachineId,
  type RarityTier,
} from "../catalog/cards.js";
import { getRegisteredMachine } from "../catalog/registry.js";

export interface PoolSlot {
  slotIndex: number;
  card: CardTemplate;
  salt: string;
  commitment: string;
  opened: boolean;
  openedAt?: string;
  pullId?: string;
}

export interface WalrusSealAnchor {
  mode: "live_walrus_morse" | "local_staged";
  publicationSlug: string;
  publicationId?: string;
  collection: string;
  entryName: string;
  entryId: number | null;
  revisionId: number;
  blobId?: string;
  suiTxDigest?: string;
  suiTxUrl?: string;
  walrusUrl?: string;
  contentSha256: string;
  cliVerifyCommand?: string;
  sealedAt: string;
}

export interface MachinePool {
  poolId: string;
  machineId: MachineId;
  batchNumber: number;
  createdAt: string;
  merkleRoot: string;
  slots: PoolSlot[];
  walrusSeal?: WalrusSealAnchor;
}

export interface RarityOddsRow {
  rarity: RarityTier;
  label: string;
  color: string;
  baseSlots: number;
  remainingSlots: number;
  baseProbabilityPct: number;
  liveProbabilityPct: number;
  minFmvUsdc: number;
  maxFmvUsdc: number;
  avgFmvUsdc: number;
}

export interface LiveMachineStats {
  machineId: MachineId;
  poolId: string;
  batchNumber: number;
  remainingCount: number;
  totalSlots: number;
  baseEvUsdc: number;
  liveEvUsdc: number;
  liveBuybackEvUsdc: number;
  odds: RarityOddsRow[];
  chaseCards: Array<{
    card: CardTemplate;
    remainingCopies: number;
  }>;
  blindStats?: boolean;
}

export function stableSortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortKeys);
  }
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = stableSortKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(stableSortKeys(value));
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

export function computeSlotCommitment(
  poolId: string,
  slotIndex: number,
  card: CardTemplate,
  salt: string,
): string {
  return sha256Hex(
    canonicalJson({
      schema: "sealpack.slot.v1",
      poolId,
      slotIndex,
      cardId: card.id,
      rarity: card.rarity,
      fmvUsdc: card.fmvUsdc,
      salt,
    }),
  );
}

export function verifySlotCommitment(
  poolId: string,
  slotIndex: number,
  card: CardTemplate,
  salt: string,
  expectedCommitment: string,
): boolean {
  const actual = computeSlotCommitment(poolId, slotIndex, card, salt);
  return actual === expectedCommitment;
}

export function computeMerkleRoot(hashes: string[]): string {
  if (hashes.length === 0) return sha256Hex("empty");
  let layer = [...hashes];
  while (layer.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < layer.length; i += 2) {
      const left = layer[i];
      const right = layer[i + 1] ?? left;
      next.push(sha256Hex(`${left}:${right}`));
    }
    layer = next;
  }
  return layer[0];
}

export function generateMachinePool(
  machineId: MachineId,
  batchNumber: number,
  machineOverride?: MachineConfig,
): MachinePool {
  const machine = machineOverride ?? getRegisteredMachine(machineId);
  if (!machine) {
    throw new Error(`Unknown machine: ${machineId}`);
  }
  const deck: CardTemplate[] = [];
  for (const tpl of machine.cards) {
    for (let i = 0; i < tpl.poolCopies; i++) {
      deck.push({ ...tpl });
    }
  }
  if (deck.length !== machine.totalSlots) {
    throw new Error(`Machine ${machineId} pool copy sum (${deck.length}) != totalSlots (${machine.totalSlots})`);
  }

  // CSPRNG Fisher-Yates shuffle
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }

  const createdAt = new Date().toISOString();
  const poolId = `pool_${machineId}_b${batchNumber}_${randomBytes(4).toString("hex")}`;

  const slots: PoolSlot[] = deck.map((card, slotIndex) => {
    const salt = randomBytes(16).toString("hex");
    const commitment = computeSlotCommitment(poolId, slotIndex, card, salt);
    return {
      slotIndex,
      card,
      salt,
      commitment,
      opened: false,
    };
  });

  const merkleRoot = computeMerkleRoot(slots.map((s) => s.commitment));

  return {
    poolId,
    machineId,
    batchNumber,
    createdAt,
    merkleRoot,
    slots,
  };
}

export function selectVerifiableSlot(
  arcTxHash: string,
  arcBlockHash: string,
  poolId: string,
  remainingSlotIndices: number[],
): { slotIndex: number; entropyDigest: string; pickPosition: number } {
  if (remainingSlotIndices.length === 0) {
    throw new Error("Pool has no remaining unopened slots.");
  }
  const entropyInput = `${arcTxHash.toLowerCase()}:${arcBlockHash.toLowerCase()}:${poolId}:${remainingSlotIndices.length}`;
  const entropyDigest = sha256Hex(entropyInput);
  const pickPosition = Number(BigInt(`0x${entropyDigest}`) % BigInt(remainingSlotIndices.length));
  return {
    slotIndex: remainingSlotIndices[pickPosition],
    entropyDigest,
    pickPosition,
  };
}

export function roundUsdc(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function computeLiveMachineStats(machine: MachineConfig, pool: MachinePool): LiveMachineStats {
  const totalSlots = pool.slots.length;
  const remainingSlots = pool.slots.filter((s) => !s.opened);
  const remainingCount = remainingSlots.length;

  const baseSum = pool.slots.reduce((acc, s) => acc + s.card.fmvUsdc, 0);
  const liveSum = remainingSlots.reduce((acc, s) => acc + s.card.fmvUsdc, 0);
  const baseEvUsdc = totalSlots > 0 ? roundUsdc(baseSum / totalSlots, 4) : 0;
  const liveEvUsdc = remainingCount > 0 ? roundUsdc(liveSum / remainingCount, 4) : 0;
  const liveBuybackEvUsdc = roundUsdc(liveEvUsdc * machine.buybackRate, 4);

  const odds: RarityOddsRow[] = RARITY_ORDER.map((rarity) => {
    const spec = machine.rarities.find((r) => r.rarity === rarity);
    const baseSlots = pool.slots.filter((s) => s.card.rarity === rarity).length;
    const remRaritySlots = remainingSlots.filter((s) => s.card.rarity === rarity).length;
    return {
      rarity,
      label: spec?.label || RARITY_META[rarity].label,
      color: spec?.color || RARITY_META[rarity].color,
      baseSlots,
      remainingSlots: remRaritySlots,
      baseProbabilityPct: totalSlots > 0 ? roundUsdc((baseSlots / totalSlots) * 100, 2) : 0,
      liveProbabilityPct: remainingCount > 0 ? roundUsdc((remRaritySlots / remainingCount) * 100, 2) : 0,
      minFmvUsdc: spec?.minFmv ?? 0,
      maxFmvUsdc: spec?.maxFmv ?? 0,
      avgFmvUsdc: spec?.avgFmv ?? 0,
    };
  });

  const chaseCards = machine.cards
    .filter((c) => c.rarity === "mythic" || c.rarity === "epic")
    .sort((a, b) => b.fmvUsdc - a.fmvUsdc)
    .map((card) => ({
      card,
      remainingCopies: remainingSlots.filter((s) => s.card.id === card.id).length,
    }));

  return {
    machineId: machine.id,
    poolId: pool.poolId,
    batchNumber: pool.batchNumber,
    remainingCount,
    totalSlots,
    baseEvUsdc,
    liveEvUsdc,
    liveBuybackEvUsdc,
    odds,
    chaseCards,
  };
}
