import type { PoolClient } from "pg";
import { P0_COLLECTIONS, getAllCollectionCardSeeds } from "../../catalog/cards.js";
import { P0_COSMETICS_SEED, P0_MISSIONS_SEED } from "../../services/progression.js";

export async function applyP0Seed(client: PoolClient): Promise<void> {
  await client.query(
    `
    INSERT INTO sealpack_collections (
      collection_id, name, subtitle, counts_toward_set_milestones, total_cards, sort_order
    )
    SELECT * FROM unnest(
      $1::text[],
      $2::text[],
      $3::text[],
      $4::boolean[],
      $5::integer[],
      $6::integer[]
    )
    ON CONFLICT (collection_id) DO UPDATE SET
      name = EXCLUDED.name,
      subtitle = EXCLUDED.subtitle,
      counts_toward_set_milestones = EXCLUDED.counts_toward_set_milestones,
      total_cards = EXCLUDED.total_cards,
      sort_order = EXCLUDED.sort_order
    `,
    [
      P0_COLLECTIONS.map((c) => c.collectionId),
      P0_COLLECTIONS.map((c) => c.name),
      P0_COLLECTIONS.map((c) => c.subtitle),
      P0_COLLECTIONS.map((c) => c.countsTowardSetMilestones),
      P0_COLLECTIONS.map((c) => c.totalCards),
      P0_COLLECTIONS.map((c) => c.sortOrder),
    ],
  );

  const cards = getAllCollectionCardSeeds();
  await client.query(
    `
    INSERT INTO sealpack_collection_cards (
      card_definition_id, collection_id, name, set_name, rarity, grade,
      fmv_usdc, edition, tagline, artwork_id, pool_copies, sort_order, image_url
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
      $11::integer[],
      $12::integer[],
      $13::text[]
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
      pool_copies = EXCLUDED.pool_copies,
      sort_order = EXCLUDED.sort_order,
      image_url = COALESCE(EXCLUDED.image_url, sealpack_collection_cards.image_url)
    `,
    [
      cards.map((c) => c.cardDefinitionId),
      cards.map((c) => c.collectionId),
      cards.map((c) => c.name),
      cards.map((c) => c.setName),
      cards.map((c) => c.rarity),
      cards.map((c) => c.grade),
      cards.map((c) => c.fmvUsdc),
      cards.map((c) => c.edition),
      cards.map((c) => c.tagline),
      cards.map((c) => c.artworkId),
      cards.map((c) => c.poolCopies),
      cards.map((c) => c.sortOrder),
      cards.map((c) => c.imageUrl ?? null),
    ],
  );

  await client.query(
    `
    INSERT INTO sealpack_missions (
      mission_id, code, title, description, cadence, metric_type,
      target_value, target_collection_id, xp_reward, cosmetic_reward_id, sort_order, active
    )
    SELECT t.*, TRUE FROM unnest(
      $1::text[],
      $2::text[],
      $3::text[],
      $4::text[],
      $5::text[],
      $6::text[],
      $7::integer[],
      $8::text[],
      $9::integer[],
      $10::text[],
      $11::integer[]
    ) AS t
    ON CONFLICT (mission_id) DO UPDATE SET
      code = EXCLUDED.code,
      title = EXCLUDED.title,
      description = EXCLUDED.description,
      cadence = EXCLUDED.cadence,
      metric_type = EXCLUDED.metric_type,
      target_value = EXCLUDED.target_value,
      target_collection_id = EXCLUDED.target_collection_id,
      xp_reward = EXCLUDED.xp_reward,
      cosmetic_reward_id = EXCLUDED.cosmetic_reward_id,
      sort_order = EXCLUDED.sort_order,
      active = EXCLUDED.active
    `,
    [
      P0_MISSIONS_SEED.map((m) => m.missionId),
      P0_MISSIONS_SEED.map((m) => m.code),
      P0_MISSIONS_SEED.map((m) => m.title),
      P0_MISSIONS_SEED.map((m) => m.description),
      P0_MISSIONS_SEED.map((m) => m.cadence),
      P0_MISSIONS_SEED.map((m) => m.metricType),
      P0_MISSIONS_SEED.map((m) => m.targetValue),
      P0_MISSIONS_SEED.map((m) => m.targetCollectionId),
      P0_MISSIONS_SEED.map((m) => m.xpReward),
      P0_MISSIONS_SEED.map((m) => m.cosmeticRewardId),
      P0_MISSIONS_SEED.map((m) => m.sortOrder),
    ],
  );

  await client.query(
    `
    INSERT INTO sealpack_cosmetics (
      cosmetic_id, kind, name, description, css_class,
      unlock_rule_type, unlock_threshold, unlock_ref, sort_order
    )
    SELECT * FROM unnest(
      $1::text[],
      $2::text[],
      $3::text[],
      $4::text[],
      $5::text[],
      $6::text[],
      $7::integer[],
      $8::text[],
      $9::integer[]
    )
    ON CONFLICT (cosmetic_id) DO UPDATE SET
      kind = EXCLUDED.kind,
      name = EXCLUDED.name,
      description = EXCLUDED.description,
      css_class = EXCLUDED.css_class,
      unlock_rule_type = EXCLUDED.unlock_rule_type,
      unlock_threshold = EXCLUDED.unlock_threshold,
      unlock_ref = EXCLUDED.unlock_ref,
      sort_order = EXCLUDED.sort_order
    `,
    [
      P0_COSMETICS_SEED.map((c) => c.cosmeticId),
      P0_COSMETICS_SEED.map((c) => c.kind),
      P0_COSMETICS_SEED.map((c) => c.name),
      P0_COSMETICS_SEED.map((c) => c.description),
      P0_COSMETICS_SEED.map((c) => c.cssClass),
      P0_COSMETICS_SEED.map((c) => c.unlockRuleType),
      P0_COSMETICS_SEED.map((c) => c.unlockThreshold),
      P0_COSMETICS_SEED.map((c) => c.unlockRef),
      P0_COSMETICS_SEED.map((c) => c.sortOrder),
    ],
  );

  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('002_seed', 'p0_catalog_missions_cosmetics_seed')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
