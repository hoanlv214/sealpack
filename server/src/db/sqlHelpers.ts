import type { PoolClient } from "pg";
import type { CardMachineId, CardTemplate, RarityTier } from "../catalog/cards.js";

/** Synthetic House Bot collector wallet shared across Battles, Duels, Leaderboard, and Analytics. */
export const HOUSE_BOT_WALLET = "0x000000000000000000000000000000000000b075" as const;

/** Normalize Postgres Date or ISO string values to string | null. */
export function iso(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  return d instanceof Date ? d.toISOString() : String(d);
}

/** Build a CardTemplate domain object from a joined card_instances + collection_cards row. */
export function buildCardTemplateFromRow(row: {
  card_definition_id: string;
  machine_id: string;
  name: string;
  set_name: string;
  rarity: RarityTier;
  grade: string;
  fmv_usdc: string;
  edition: string;
  tagline: string;
  artwork_id: string;
  image_url?: string | null;
  pool_copies: number;
}): CardTemplate {
  const machineId: CardMachineId =
    row.machine_id === "nova" || row.machine_id === "sovereign" || row.machine_id === "daily_capsule"
      ? row.machine_id
      : "spark";
  const imageUrl = row.image_url && row.image_url.trim() ? row.image_url.trim() : undefined;
  return {
    id: row.card_definition_id,
    machineId,
    name: row.name,
    set: row.set_name,
    rarity: row.rarity,
    grade: row.grade,
    fmvUsdc: Number(row.fmv_usdc),
    edition: row.edition,
    tagline: row.tagline,
    artworkId: row.artwork_id,
    ...(imageUrl ? { imageUrl } : {}),
    poolCopies: Number(row.pool_copies || 1),
  };
}

/** Consume an Arc USDC txHash atomically inside Postgres to block replay across features. */
export async function consumeArcTxHashTx(
  client: PoolClient,
  txHash: string,
  consumedFor: string,
): Promise<void> {
  const cleanTx = txHash.trim().toLowerCase();
  try {
    await client.query(`INSERT INTO sealpack_used_tx_hashes (tx_hash, consumed_for) VALUES ($1, $2)`, [
      cleanTx,
      consumedFor,
    ]);
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "23505") {
      throw new Error(`Replay rejected: Arc transaction ${cleanTx} already consumed.`);
    }
    throw err;
  }
}
