import type { Pool, PoolClient } from "pg";
import {
  MACHINES,
  type CardTemplate,
  type CatalogStatus,
  type CollectionMeta,
  type CoreMachineId,
  type MachineConfig,
  type PackVisualConfig,
  type RaritySpec,
  type RarityTier,
} from "../catalog/cards.js";
import {
  computeRaritySpecsFromCards,
  type DynamicCatalogSnapshot,
  type UpsertCollectionCatalogInput,
} from "../catalog/registry.js";

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;

function isSafeHttpOrRelativeUrl(url: string): boolean {
  const clean = url.trim();
  if (!clean || clean.startsWith("//")) return false;
  return /^https?:\/\//i.test(clean) || clean.startsWith("/");
}

function normalizeCombatFaction(raw?: string | null): CoreMachineId {
  if (raw === "nova" || raw === "sovereign") return raw;
  return "spark";
}

function normalizeStatus(raw?: string | null): CatalogStatus {
  if (raw === "DRAFT" || raw === "SOLD_OUT" || raw === "ARCHIVED") return raw;
  return "ACTIVE";
}

const DEFAULT_MACHINE_BY_ID = new Map(MACHINES.map((m) => [m.id, m]));

export async function loadCatalogSnapshotSql(pool: Pool): Promise<DynamicCatalogSnapshot> {
  const [colsRes, cardsRes, machinesRes] = await Promise.all([
    pool.query<{
      collection_id: string;
      name: string;
      subtitle: string;
      category: string | null;
      category_label: string | null;
      description: string | null;
      banner_url: string | null;
      status: string | null;
      combat_faction: string | null;
      counts_toward_set_milestones: boolean;
      counts_toward_collection_score: boolean | null;
      total_cards: number;
      sort_order: number;
    }>(`SELECT * FROM sealpack_collections ORDER BY sort_order ASC, collection_id ASC`),
    pool.query<{
      card_definition_id: string;
      collection_id: string;
      name: string;
      set_name: string;
      rarity: RarityTier;
      grade: string;
      fmv_usdc: string;
      edition: string;
      tagline: string;
      artwork_id: string;
      image_url: string | null;
      combat_faction: string | null;
      metadata_json: Record<string, unknown> | null;
      pool_copies: number;
      sort_order: number;
    }>(`SELECT * FROM sealpack_collection_cards ORDER BY collection_id ASC, sort_order ASC, card_definition_id ASC`),
    pool.query<{
      machine_id: string;
      onchain_machine_id: number;
      collection_id: string;
      name: string;
      subtitle: string;
      theme: string;
      category: string | null;
      category_label: string | null;
      pack_price_usdc: string;
      buyback_rate: string;
      total_slots: number;
      max_batches: number | null;
      accent_hex: string;
      foil_gradient: string;
      pack_art_url: string | null;
      theme_json: PackVisualConfig | null;
      rarities_json: RaritySpec[] | null;
      status: string | null;
      sort_order: number;
    }>(`SELECT * FROM sealpack_machines ORDER BY sort_order ASC, onchain_machine_id ASC`),
  ]);

  const cardsByCollection: Record<string, CardTemplate[]> = {};
  for (const row of cardsRes.rows) {
    if (!cardsByCollection[row.collection_id]) {
      cardsByCollection[row.collection_id] = [];
    }
    const imageUrl = row.image_url && row.image_url.trim() ? row.image_url.trim() : undefined;
    const combatFaction =
      row.combat_faction === "spark" || row.combat_faction === "nova" || row.combat_faction === "sovereign"
        ? row.combat_faction
        : undefined;
    cardsByCollection[row.collection_id].push({
      id: row.card_definition_id,
      machineId: row.collection_id,
      name: row.name,
      set: row.set_name,
      rarity: row.rarity,
      grade: row.grade,
      fmvUsdc: Number(row.fmv_usdc),
      edition: row.edition,
      tagline: row.tagline,
      artworkId: row.artwork_id,
      ...(imageUrl ? { imageUrl } : {}),
      ...(combatFaction ? { combatFaction } : {}),
      ...(row.metadata_json && Object.keys(row.metadata_json).length > 0 ? { metadata: row.metadata_json } : {}),
      poolCopies: Number(row.pool_copies || 1),
    });
  }

  const collections: CollectionMeta[] = colsRes.rows.map((row) => ({
    collectionId: row.collection_id,
    name: row.name,
    subtitle: row.subtitle,
    category: row.category || "core",
    categoryLabel: row.category_label || row.category || "Core Series",
    description: row.description || "",
    bannerUrl: row.banner_url ?? null,
    status: normalizeStatus(row.status),
    combatFaction: normalizeCombatFaction(row.combat_faction),
    countsTowardSetMilestones: Boolean(row.counts_toward_set_milestones),
    countsTowardCollectionScore:
      row.counts_toward_collection_score !== null && row.counts_toward_collection_score !== undefined
        ? Boolean(row.counts_toward_collection_score)
        : row.collection_id !== "daily_capsule",
    totalCards: Number(row.total_cards || cardsByCollection[row.collection_id]?.length || 1),
    sortOrder: Number(row.sort_order || 0),
  }));

  const machines: MachineConfig[] = machinesRes.rows.map((row) => {
    const cards = (cardsByCollection[row.collection_id] || []).map((c) => ({ ...c, machineId: row.machine_id }));
    const fallbackDef = DEFAULT_MACHINE_BY_ID.get(row.machine_id);
    const rarities =
      Array.isArray(row.rarities_json) && row.rarities_json.length > 0
        ? row.rarities_json
        : computeRaritySpecsFromCards(cards);
    return {
      id: row.machine_id,
      onchainMachineId: Number(row.onchain_machine_id),
      collectionId: row.collection_id,
      name: row.name,
      subtitle: row.subtitle,
      theme: row.theme,
      category: row.category || "core",
      categoryLabel: row.category_label || row.category || "Core Series",
      status: normalizeStatus(row.status),
      sortOrder: Number(row.sort_order || 0),
      maxBatches: row.max_batches !== null && row.max_batches !== undefined ? Number(row.max_batches) : null,
      packPriceUsdc: Number(row.pack_price_usdc),
      buybackRate: Number(row.buyback_rate),
      totalSlots: Number(row.total_slots),
      accentHex: row.accent_hex || fallbackDef?.accentHex || "#10b981",
      foilGradient: row.foil_gradient || fallbackDef?.foilGradient || "linear-gradient(135deg, #0b2924 0%, #10b981 100%)",
      packArtUrl: row.pack_art_url ?? fallbackDef?.packArtUrl ?? null,
      packVisual:
        row.theme_json && Object.keys(row.theme_json).length > 0
          ? row.theme_json
          : fallbackDef?.packVisual,
      rarities,
      cards,
    };
  });

  return { collections, machines, cardsByCollection };
}

export function validateCatalogUpsertInput(input: UpsertCollectionCatalogInput): {
  collection: CollectionMeta;
  cards: CardTemplate[];
  machineInput: UpsertCollectionCatalogInput["machine"];
} {
  const collectionId = String(input.collectionId || "").trim().toLowerCase();
  if (!SLUG_RE.test(collectionId)) {
    throw new Error("collectionId must be 2–48 lowercase alphanumeric characters, '-' or '_'.");
  }
  const name = String(input.name || "").trim();
  const subtitle = String(input.subtitle || "").trim();
  if (!name || !subtitle) {
    throw new Error("Collection name and subtitle are required.");
  }
  const category = String(input.category || "core").trim().toLowerCase();
  if (!SLUG_RE.test(category)) {
    throw new Error("category must be a valid lowercase slug (2–48 chars).");
  }
  const categoryLabel = String(input.categoryLabel || category).trim();
  if (input.bannerUrl && !isSafeHttpOrRelativeUrl(input.bannerUrl)) {
    throw new Error("bannerUrl must be an http(s) URL or root-relative '/' path.");
  }

  if (!Array.isArray(input.cards) || input.cards.length === 0) {
    throw new Error("cards array must contain at least 1 card definition.");
  }

  const seenCardIds = new Set<string>();
  const cards: CardTemplate[] = input.cards.map((c, idx) => {
    const cid = String(c.id || "").trim();
    if (!cid || cid.length > 80) {
      throw new Error(`Card #${idx + 1} id must be 1–80 characters.`);
    }
    if (seenCardIds.has(cid)) {
      throw new Error(`Duplicate card id "${cid}" in collection "${collectionId}".`);
    }
    seenCardIds.add(cid);
    if (!["common", "uncommon", "rare", "epic", "mythic"].includes(c.rarity)) {
      throw new Error(`Invalid rarity "${c.rarity}" on card "${cid}".`);
    }
    const fmvUsdc = Number(c.fmvUsdc);
    if (!Number.isFinite(fmvUsdc) || fmvUsdc < 0) {
      throw new Error(`Card "${cid}" fmvUsdc must be a finite number >= 0.`);
    }
    const poolCopies = Math.floor(Number(c.poolCopies));
    if (!Number.isFinite(poolCopies) || poolCopies <= 0) {
      throw new Error(`Card "${cid}" poolCopies must be an integer > 0.`);
    }
    const cleanImageUrl = c.imageUrl ? String(c.imageUrl).trim() : undefined;
    if (cleanImageUrl && !isSafeHttpOrRelativeUrl(cleanImageUrl)) {
      throw new Error(`Card "${cid}" imageUrl must be an http(s) URL or root-relative '/' path.`);
    }
    const artworkId = String(c.artworkId || cid).trim() || "relic-engine";
    return {
      id: cid,
      machineId: input.machine?.id ? String(input.machine.id).trim().toLowerCase() : collectionId,
      name: String(c.name || "").trim(),
      set: String(c.set || name).trim(),
      rarity: c.rarity,
      grade: String(c.grade || "PSA 10 GEM").trim(),
      fmvUsdc,
      edition: String(c.edition || "LIMITED EDITION").trim(),
      tagline: String(c.tagline || name).trim(),
      artworkId,
      ...(cleanImageUrl ? { imageUrl: cleanImageUrl } : {}),
      ...(c.combatFaction ? { combatFaction: normalizeCombatFaction(c.combatFaction) } : {}),
      ...(c.metadata ? { metadata: c.metadata } : {}),
      poolCopies,
    };
  });

  if (input.machine) {
    const mid = String(input.machine.id || "").trim().toLowerCase();
    if (!SLUG_RE.test(mid)) {
      throw new Error("machine.id must be 2–48 lowercase alphanumeric characters, '-' or '_'.");
    }
    if (!(input.machine.packPriceUsdc > 0)) {
      throw new Error("machine.packPriceUsdc must be > 0.");
    }
    if (!Number.isFinite(input.machine.buybackRate) || input.machine.buybackRate < 0 || input.machine.buybackRate > 1) {
      throw new Error("machine.buybackRate must be between 0 and 1.");
    }
    const totalSlots = Math.floor(Number(input.machine.totalSlots));
    const sumCopies = cards.reduce((acc, c) => acc + c.poolCopies, 0);
    if (totalSlots <= 0 || sumCopies !== totalSlots) {
      throw new Error(
        `Sum of card poolCopies (${sumCopies}) must match machine.totalSlots (${totalSlots}) for machine "${mid}".`,
      );
    }
    if (input.machine.packArtUrl && !isSafeHttpOrRelativeUrl(input.machine.packArtUrl)) {
      throw new Error("machine.packArtUrl must be an http(s) URL or root-relative '/' path.");
    }
    if (
      input.machine.onchainMachineId !== undefined &&
      (!Number.isInteger(input.machine.onchainMachineId) ||
        input.machine.onchainMachineId < 0 ||
        input.machine.onchainMachineId > 255)
    ) {
      throw new Error("machine.onchainMachineId must be an integer between 0 and 255.");
    }
  }

  const collection: CollectionMeta = {
    collectionId,
    name,
    subtitle,
    category,
    categoryLabel,
    description: String(input.description || "").trim(),
    bannerUrl: input.bannerUrl ?? null,
    status: normalizeStatus(input.status),
    combatFaction: normalizeCombatFaction(input.combatFaction),
    countsTowardSetMilestones: input.countsTowardSetMilestones !== false,
    countsTowardCollectionScore: input.countsTowardCollectionScore !== false,
    totalCards: cards.length,
    sortOrder: Number.isFinite(input.sortOrder) ? Math.floor(Number(input.sortOrder)) : 10,
  };

  return { collection, cards, machineInput: input.machine ?? null };
}

export async function upsertCollectionCatalogTx(
  client: PoolClient,
  input: UpsertCollectionCatalogInput,
): Promise<{ collection: CollectionMeta; machine: MachineConfig | null; cards: CardTemplate[] }> {
  const { collection, cards, machineInput } = validateCatalogUpsertInput(input);

  await client.query(
    `
    INSERT INTO sealpack_collections (
      collection_id, name, subtitle, category, category_label, description, banner_url,
      status, combat_faction, counts_toward_set_milestones, counts_toward_collection_score,
      total_cards, sort_order, updated_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
    ON CONFLICT (collection_id) DO UPDATE SET
      name = EXCLUDED.name,
      subtitle = EXCLUDED.subtitle,
      category = EXCLUDED.category,
      category_label = EXCLUDED.category_label,
      description = EXCLUDED.description,
      banner_url = EXCLUDED.banner_url,
      status = EXCLUDED.status,
      combat_faction = EXCLUDED.combat_faction,
      counts_toward_set_milestones = EXCLUDED.counts_toward_set_milestones,
      counts_toward_collection_score = EXCLUDED.counts_toward_collection_score,
      total_cards = EXCLUDED.total_cards,
      sort_order = EXCLUDED.sort_order,
      updated_at = NOW()
    `,
    [
      collection.collectionId,
      collection.name,
      collection.subtitle,
      collection.category,
      collection.categoryLabel,
      collection.description || "",
      collection.bannerUrl ?? null,
      collection.status,
      collection.combatFaction,
      collection.countsTowardSetMilestones,
      collection.countsTowardCollectionScore,
      collection.totalCards,
      collection.sortOrder,
    ],
  );

  await client.query(
    `
    INSERT INTO sealpack_collection_cards (
      card_definition_id, collection_id, name, set_name, rarity, grade,
      fmv_usdc, edition, tagline, artwork_id, image_url, combat_faction, metadata_json,
      pool_copies, sort_order
    )
    SELECT * FROM unnest(
      $1::text[],
      $2::text[],
      $3::text[],
      $4::text[],
      $5::text[],
      $6::text[],
      $7::numeric[],
      $8::text[],
      $9::text[],
      $10::text[],
      $11::text[],
      $12::text[],
      $13::jsonb[],
      $14::integer[],
      $15::integer[]
    )
    ON CONFLICT (card_definition_id) DO UPDATE SET
      collection_id = EXCLUDED.collection_id,
      name = EXCLUDED.name,
      set_name = EXCLUDED.set_name,
      rarity = EXCLUDED.rarity,
      grade = EXCLUDED.grade,
      fmv_usdc = EXCLUDED.fmv_usdc,
      edition = EXCLUDED.edition,
      tagline = EXCLUDED.tagline,
      artwork_id = EXCLUDED.artwork_id,
      image_url = COALESCE(EXCLUDED.image_url, sealpack_collection_cards.image_url),
      combat_faction = EXCLUDED.combat_faction,
      metadata_json = EXCLUDED.metadata_json,
      pool_copies = EXCLUDED.pool_copies,
      sort_order = EXCLUDED.sort_order
    `,
    [
      cards.map((c) => c.id),
      cards.map(() => collection.collectionId),
      cards.map((c) => c.name),
      cards.map((c) => c.set),
      cards.map((c) => c.rarity),
      cards.map((c) => c.grade),
      cards.map((c) => c.fmvUsdc),
      cards.map((c) => c.edition),
      cards.map((c) => c.tagline),
      cards.map((c) => c.artworkId),
      cards.map((c) => c.imageUrl ?? null),
      cards.map((c) => c.combatFaction ?? null),
      cards.map((c) => JSON.stringify(c.metadata ?? {})),
      cards.map((c) => c.poolCopies),
      cards.map((_, idx) => idx + 1),
    ],
  );

  let machine: MachineConfig | null = null;
  if (machineInput) {
    const mid = String(machineInput.id).trim().toLowerCase();
    const existingRes = await client.query<{ onchain_machine_id: number }>(
      `SELECT onchain_machine_id FROM sealpack_machines WHERE machine_id = $1`,
      [mid],
    );
    let assignedOnchainId = machineInput.onchainMachineId;
    if (assignedOnchainId === undefined) {
      if (existingRes.rows[0]) {
        assignedOnchainId = Number(existingRes.rows[0].onchain_machine_id);
      } else {
        const maxRes = await client.query<{ next_id: number }>(
          `SELECT COALESCE(MAX(onchain_machine_id), -1)::int + 1 AS next_id FROM sealpack_machines`,
        );
        assignedOnchainId = Number(maxRes.rows[0]?.next_id ?? 3);
      }
    }
    if (assignedOnchainId < 0 || assignedOnchainId > 255) {
      throw new Error(`Assigned onchainMachineId (${assignedOnchainId}) exceeds uint8 max (255).`);
    }

    const rarities = computeRaritySpecsFromCards(cards);
    const machineStatus = normalizeStatus(machineInput.status ?? collection.status);
    const machineCat = String(machineInput.category || collection.category).trim().toLowerCase();
    const machineCatLabel = String(machineInput.categoryLabel || collection.categoryLabel).trim();
    const accentHex = String(machineInput.accentHex || "#10b981").trim();
    const foilGradient = String(
      machineInput.foilGradient || `linear-gradient(135deg, #0b2924 0%, ${accentHex} 48%, #064e3b 100%)`,
    ).trim();
    const sortOrder = Number.isFinite(machineInput.sortOrder)
      ? Math.floor(Number(machineInput.sortOrder))
      : collection.sortOrder;

    await client.query(
      `
      INSERT INTO sealpack_machines (
        machine_id, onchain_machine_id, collection_id, name, subtitle, theme,
        category, category_label, pack_price_usdc, buyback_rate, total_slots, max_batches,
        accent_hex, foil_gradient, pack_art_url, theme_json, rarities_json, status, sort_order, updated_at
      )
      VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11, $12,
        $13, $14, $15, $16::jsonb, $17::jsonb, $18, $19, NOW()
      )
      ON CONFLICT (machine_id) DO UPDATE SET
        onchain_machine_id = EXCLUDED.onchain_machine_id,
        collection_id = EXCLUDED.collection_id,
        name = EXCLUDED.name,
        subtitle = EXCLUDED.subtitle,
        theme = EXCLUDED.theme,
        category = EXCLUDED.category,
        category_label = EXCLUDED.category_label,
        pack_price_usdc = EXCLUDED.pack_price_usdc,
        buyback_rate = EXCLUDED.buyback_rate,
        total_slots = EXCLUDED.total_slots,
        max_batches = EXCLUDED.max_batches,
        accent_hex = EXCLUDED.accent_hex,
        foil_gradient = EXCLUDED.foil_gradient,
        pack_art_url = EXCLUDED.pack_art_url,
        theme_json = EXCLUDED.theme_json,
        rarities_json = EXCLUDED.rarities_json,
        status = EXCLUDED.status,
        sort_order = EXCLUDED.sort_order,
        updated_at = NOW()
      `,
      [
        mid,
        assignedOnchainId,
        collection.collectionId,
        String(machineInput.name).trim(),
        String(machineInput.subtitle).trim(),
        String(machineInput.theme).trim(),
        machineCat,
        machineCatLabel,
        Number(machineInput.packPriceUsdc),
        Number(machineInput.buybackRate),
        Math.floor(Number(machineInput.totalSlots)),
        machineInput.maxBatches !== undefined && machineInput.maxBatches !== null
          ? Math.floor(Number(machineInput.maxBatches))
          : null,
        accentHex,
        foilGradient,
        machineInput.packArtUrl ?? null,
        JSON.stringify(machineInput.packVisual ?? {}),
        JSON.stringify(rarities),
        machineStatus,
        sortOrder,
      ],
    );

    machine = {
      id: mid,
      onchainMachineId: assignedOnchainId,
      collectionId: collection.collectionId,
      name: String(machineInput.name).trim(),
      subtitle: String(machineInput.subtitle).trim(),
      theme: String(machineInput.theme).trim(),
      category: machineCat,
      categoryLabel: machineCatLabel,
      status: machineStatus,
      sortOrder,
      maxBatches: machineInput.maxBatches ?? null,
      packPriceUsdc: Number(machineInput.packPriceUsdc),
      buybackRate: Number(machineInput.buybackRate),
      totalSlots: Math.floor(Number(machineInput.totalSlots)),
      accentHex,
      foilGradient,
      packArtUrl: machineInput.packArtUrl ?? null,
      packVisual: machineInput.packVisual,
      rarities,
      cards,
    };
  }

  return { collection, machine, cards };
}

export async function updateMachineStatusTx(
  client: PoolClient,
  machineId: string,
  status: CatalogStatus,
): Promise<boolean> {
  const cleanId = machineId.trim().toLowerCase();
  const res = await client.query<{ machine_id: string }>(
    `
    UPDATE sealpack_machines
    SET status = $2, updated_at = NOW()
    WHERE machine_id = $1
    RETURNING machine_id
    `,
    [cleanId, status],
  );
  return (res.rowCount ?? 0) > 0;
}
