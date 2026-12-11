import { randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { RarityTier } from "../catalog/cards.js";
import {
  computeCollectionScoreV1,
  computeLevelV1,
  getPeriodBoundsUtc,
  getPeriodKey,
  P0_COSMETICS_SEED,
} from "../services/progression.js";
import type {
  CosmeticItemDTO,
  MissionProgressDTO,
  OwnershipState,
  ProgressionResponseDTO,
} from "./types.js";

export async function recordProgressionEventTx(
  client: PoolClient,
  params: {
    wallet: string;
    eventType:
      | "PACK_OPENED"
      | "COMBO_OPENED"
      | "CARD_VERIFIED"
      | "MISSION_CLAIMED"
      | "COLLECTION_SCORE_MILESTONE"
      | "CARD_BOUGHT_BACK"
      | "BATTLE_PLAYED"
      | "BATTLE_WON"
      | "GIFT_SENT"
      | "GIFT_CLAIMED"
      | "TRADE_COMPLETED"
      | "VAULT_CONTRIBUTED"
      | "VAULT_WON"
      | "DAILY_FREE_CLAIMED"
      | "DUEL_PLAYED"
      | "DUEL_WON";
    entityType: string;
    entityId: string;
    xpDelta: number;
    idempotencyKey: string;
    payload?: Record<string, unknown>;
    createdAt?: string;
  },
): Promise<{ inserted: boolean; totalXp: number; level: number }> {
  const wallet = params.wallet.trim().toLowerCase();
  const eventId = `pevt_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
  const ins = await client.query<{ event_id: string }>(
    `
    INSERT INTO sealpack_progression_events (
      event_id, wallet, event_type, entity_type, entity_id, xp_delta, idempotency_key, payload, created_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, COALESCE($9::timestamptz, NOW()))
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING event_id
    `,
    [
      eventId,
      wallet,
      params.eventType,
      params.entityType,
      params.entityId,
      params.xpDelta,
      params.idempotencyKey,
      JSON.stringify(params.payload || {}),
      params.createdAt || null,
    ],
  );

  const inserted = ins.rows.length > 0;
  const sumRes = await client.query<{ total_xp: number }>(
    `SELECT COALESCE(SUM(xp_delta), 0)::int AS total_xp FROM sealpack_progression_events WHERE wallet = $1`,
    [wallet],
  );
  const totalXp = sumRes.rows[0]?.total_xp ?? 0;
  const level = computeLevelV1(totalXp).level;

  await client.query(
    `
    INSERT INTO sealpack_player_xp (wallet, total_xp, level, updated_at)
    VALUES ($1, $2, $3, NOW())
    ON CONFLICT (wallet) DO UPDATE SET
      total_xp = EXCLUDED.total_xp,
      level = EXCLUDED.level,
      updated_at = NOW()
    `,
    [wallet, totalXp, level],
  );

  return { inserted, totalXp, level };
}

export async function syncAutoUnlockedCosmeticsTx(client: PoolClient, wallet: string): Promise<void> {
  const clean = wallet.trim().toLowerCase();
  const [xpRes, cardRes] = await Promise.all([
    client.query<{ level: number }>(`SELECT level FROM sealpack_player_xp WHERE wallet = $1`, [clean]),
    client.query<{
      collection_id: string;
      card_definition_id: string;
      rarity: RarityTier;
      ownership_state: OwnershipState;
    }>(
      `SELECT collection_id, card_definition_id, rarity, ownership_state FROM sealpack_card_instances WHERE current_owner_wallet = $1`,
      [clean],
    ),
  ]);

  const lvl = xpRes.rows[0]?.level ?? 1;
  const score = computeCollectionScoreV1(
    cardRes.rows.map((r) => ({
      collectionId: r.collection_id,
      cardDefinitionId: r.card_definition_id,
      rarity: r.rarity,
      ownershipState: r.ownership_state,
    })),
  ).totalScore;

  const unlockedIds = P0_COSMETICS_SEED.filter(
    (cos) =>
      cos.unlockRuleType === "DEFAULT" ||
      (cos.unlockRuleType === "LEVEL" && lvl >= cos.unlockThreshold) ||
      (cos.unlockRuleType === "COLLECTION_SCORE" && score >= cos.unlockThreshold),
  ).map((c) => c.cosmeticId);

  if (unlockedIds.length > 0) {
    await client.query(
      `
      INSERT INTO sealpack_player_cosmetics (wallet, cosmetic_id, equipped)
      SELECT $1, unnest($2::text[]), FALSE
      ON CONFLICT (wallet, cosmetic_id) DO NOTHING
      `,
      [clean, unlockedIds],
    );
  }

  // Ensure wallet has a default equipped frame & badge if none equipped yet (1 single UPDATE)
  await client.query(
    `
    UPDATE sealpack_player_cosmetics pc
    SET equipped = TRUE
    WHERE pc.wallet = $1
      AND (
        (pc.cosmetic_id = 'frame_default' AND NOT EXISTS (
          SELECT 1 FROM sealpack_player_cosmetics pc2
          JOIN sealpack_cosmetics c2 ON c2.cosmetic_id = pc2.cosmetic_id
          WHERE pc2.wallet = $1 AND c2.kind = 'FRAME' AND pc2.equipped = TRUE
        ))
        OR
        (pc.cosmetic_id = 'badge_genesis_collector' AND NOT EXISTS (
          SELECT 1 FROM sealpack_player_cosmetics pc2
          JOIN sealpack_cosmetics c2 ON c2.cosmetic_id = pc2.cosmetic_id
          WHERE pc2.wallet = $1 AND c2.kind = 'BADGE' AND pc2.equipped = TRUE
        ))
      )
    `,
    [clean],
  );
}

export async function getProgressionDataSql(
  pool: Pool,
  _withTx: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>,
  wallet: string,
): Promise<ProgressionResponseDTO> {
  const walletLower = wallet.trim().toLowerCase();

  // Pure read-only path: never issue DB writes on GET; auto-unlocked defaults are computed in memory below.
  const [xpRes, ownedRes, missionsRes, claimsRes, eventsRes, cosmeticsRes, streakRes, clockRes] = await Promise.all([
    pool.query<{ total_xp: number }>(`SELECT total_xp FROM sealpack_player_xp WHERE wallet = $1`, [walletLower]),
    pool.query<{
      collection_id: string;
      card_definition_id: string;
      rarity: RarityTier;
      ownership_state: OwnershipState;
    }>(
      `SELECT collection_id, card_definition_id, rarity, ownership_state FROM sealpack_card_instances WHERE current_owner_wallet = $1`,
      [walletLower],
    ),
    pool.query<{
      mission_id: string;
      code: string;
      title: string;
      description: string;
      cadence: "DAILY" | "WEEKLY" | "MILESTONE";
      metric_type: string;
      target_value: number;
      target_collection_id: string | null;
      xp_reward: number;
      cosmetic_reward_id: string | null;
    }>(`SELECT * FROM sealpack_missions WHERE active = TRUE ORDER BY sort_order ASC`),
    pool.query<{ mission_id: string; period_key: string }>(
      `SELECT mission_id, period_key FROM sealpack_player_missions WHERE wallet = $1`,
      [walletLower],
    ),
    pool.query<{
      event_type: string;
      entity_id: string;
      payload: Record<string, unknown>;
      created_at: Date | string;
    }>(
      `SELECT event_type, entity_id, payload, created_at FROM sealpack_progression_events WHERE wallet = $1`,
      [walletLower],
    ),
    pool.query<{
      cosmetic_id: string;
      kind: "FRAME" | "BADGE";
      name: string;
      description: string;
      css_class: string;
      unlock_rule_type: string;
      unlock_threshold: number;
      unlock_ref: string | null;
      unlocked: boolean;
      equipped: boolean;
    }>(
      `
        SELECT
          c.cosmetic_id, c.kind, c.name, c.description, c.css_class,
          c.unlock_rule_type, c.unlock_threshold, c.unlock_ref,
          (pc.cosmetic_id IS NOT NULL) AS unlocked,
          COALESCE(pc.equipped, FALSE) AS equipped
        FROM sealpack_cosmetics c
        LEFT JOIN sealpack_player_cosmetics pc
          ON pc.cosmetic_id = c.cosmetic_id AND pc.wallet = $1
        ORDER BY c.sort_order ASC
        `,
      [walletLower],
    ),
    pool.query<{ current_streak: number; longest_streak: number }>(
      `SELECT current_streak, longest_streak FROM sealpack_daily_streaks WHERE wallet_address = $1`,
      [walletLower],
    ).catch(() => ({ rows: [] as Array<{ current_streak: number; longest_streak: number }> })),
    pool.query<{ now_utc: Date | string; today_utc: string }>(
      `SELECT NOW() AS now_utc, (NOW() AT TIME ZONE 'UTC')::date::text AS today_utc`,
    ),
  ]);

  const maxDailyStreak = Math.max(
    Number(streakRes.rows[0]?.current_streak ?? 0),
    Number(streakRes.rows[0]?.longest_streak ?? 0),
  );
  const clockNowRaw = clockRes.rows[0]?.now_utc;
  const now = clockNowRaw instanceof Date ? clockNowRaw : clockNowRaw ? new Date(String(clockNowRaw)) : new Date();
  const dbTodayUtc = clockRes.rows[0]?.today_utc ?? now.toISOString().slice(0, 10);

  const totalXp = xpRes.rows[0]?.total_xp ?? 0;
  const xp = computeLevelV1(totalXp);
  const ownedInstances = ownedRes.rows.filter((r) => r.ownership_state === "OWNED");
  const score = computeCollectionScoreV1(
    ownedInstances.map((r) => ({
      collectionId: r.collection_id,
      cardDefinitionId: r.card_definition_id,
      rarity: r.rarity,
      ownershipState: r.ownership_state,
    })),
  );

  const claimedSet = new Set(claimsRes.rows.map((c) => `${c.mission_id}:${c.period_key}`));

  const missions: MissionProgressDTO[] = missionsRes.rows.map((m) => {
    const periodKey = getPeriodKey(m.cadence, now);
    const { start, end } = getPeriodBoundsUtc(m.cadence, now);
    const inPeriod = (dt: Date | string) => {
      if (!start || !end) return true;
      const ms = dt instanceof Date ? dt.getTime() : Date.parse(String(dt));
      return ms >= start.getTime() && ms < end.getTime();
    };

    let progressValue = 0;
    if (m.metric_type === "PACKS_OPENED") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "PACK_OPENED" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "COMBOS_OPENED") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "COMBO_OPENED" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "DISTINCT_CARDS_VERIFIED") {
      progressValue = new Set(
        eventsRes.rows
          .filter(
            (e) =>
              e.event_type === "CARD_VERIFIED" &&
              (e.payload?.verified === undefined || Boolean(e.payload.verified)) &&
              inPeriod(e.created_at),
          )
          .map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "UNIQUE_CARDS_IN_SET") {
      progressValue = new Set(
        ownedInstances.filter((r) => r.collection_id === m.target_collection_id).map((r) => r.card_definition_id),
      ).size;
    } else if (m.metric_type === "COLLECTION_SCORE") {
      progressValue = score.totalScore;
    } else if (m.metric_type === "BATTLES_PLAYED") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "BATTLE_PLAYED" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "BATTLES_WON") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "BATTLE_WON" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "GIFTS_SENT") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "GIFT_SENT" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "TRADES_COMPLETED") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "TRADE_COMPLETED" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "DAILY_CLAIMS") {
      progressValue = new Set(
        eventsRes.rows
          .filter(
            (e) =>
              e.event_type === "DAILY_FREE_CLAIMED" &&
              (m.cadence === "DAILY" ? e.entity_id === dbTodayUtc : inPeriod(e.created_at)),
          )
          .map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "DAILY_STREAK") {
      progressValue = maxDailyStreak;
    } else if (m.metric_type === "DUELS_PLAYED") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "DUEL_PLAYED" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "DUELS_WON") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "DUEL_WON" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    }

    const completed = progressValue >= m.target_value;
    const claimed = claimedSet.has(`${m.mission_id}:${periodKey}`);
    return {
      missionId: m.mission_id,
      code: m.code,
      title: m.title,
      description: m.description,
      cadence: m.cadence,
      metricType: m.metric_type,
      periodKey,
      progressValue: Math.min(progressValue, m.target_value),
      targetValue: m.target_value,
      completed,
      claimed,
      claimable: completed && !claimed,
      xpReward: m.xp_reward,
      cosmeticRewardId: m.cosmetic_reward_id,
    };
  });

  const hasEquippedFrame = cosmeticsRes.rows.some((c) => c.kind === "FRAME" && c.equipped);
  const hasEquippedBadge = cosmeticsRes.rows.some((c) => c.kind === "BADGE" && c.equipped);

  const cosmetics: CosmeticItemDTO[] = cosmeticsRes.rows.map((c) => ({
    cosmeticId: c.cosmetic_id,
    kind: c.kind,
    name: c.name,
    description: c.description,
    cssClass: c.css_class,
    unlockRuleType: c.unlock_rule_type,
    unlockThreshold: c.unlock_threshold,
    unlockRef: c.unlock_ref,
    unlocked:
      c.unlocked ||
      c.unlock_rule_type === "DEFAULT" ||
      (c.unlock_rule_type === "LEVEL" && xp.level >= c.unlock_threshold) ||
      (c.unlock_rule_type === "COLLECTION_SCORE" && score.totalScore >= c.unlock_threshold),
    equipped:
      c.equipped ||
      (!hasEquippedFrame && c.cosmetic_id === "frame_default") ||
      (!hasEquippedBadge && c.cosmetic_id === "badge_genesis_collector"),
  }));

  return {
    wallet: walletLower,
    xp,
    score,
    missions,
    cosmetics,
    equippedFrame: cosmetics.find((c) => c.kind === "FRAME" && c.equipped) || null,
    equippedBadge: cosmetics.find((c) => c.kind === "BADGE" && c.equipped) || null,
  };
}

export async function claimMissionAtomicSql(
  pool: Pool,
  withTx: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>,
  params: { wallet: string; missionId: string },
): Promise<{
  missionId: string;
  periodKey: string;
  xpAwarded: number;
  cosmeticUnlocked: string | null;
  progression: ProgressionResponseDTO;
}> {
  const walletLower = params.wallet.trim().toLowerCase();
  const current = await getProgressionDataSql(pool, withTx, walletLower);
  const targetMission = current.missions.find((m) => m.missionId === params.missionId);
  if (!targetMission) {
    throw new Error(`Mission ${params.missionId} not found.`);
  }
  if (!targetMission.completed) {
    throw new Error(
      `Mission ${targetMission.title} not yet completed (${targetMission.progressValue}/${targetMission.targetValue}).`,
    );
  }
  if (targetMission.claimed) {
    throw new Error(`Mission ${targetMission.title} already claimed for ${targetMission.periodKey}.`);
  }

  await withTx(async (client) => {
    const ins = await client.query<{ mission_id: string }>(
      `
      INSERT INTO sealpack_player_missions (wallet, mission_id, period_key, xp_awarded)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (wallet, mission_id, period_key) DO NOTHING
      RETURNING mission_id
      `,
      [walletLower, targetMission.missionId, targetMission.periodKey, targetMission.xpReward],
    );
    if (ins.rows.length === 0) {
      throw new Error(`Mission ${targetMission.title} already claimed for ${targetMission.periodKey}.`);
    }

    await recordProgressionEventTx(client, {
      wallet: walletLower,
      eventType: "MISSION_CLAIMED",
      entityType: "mission",
      entityId: `${targetMission.missionId}:${targetMission.periodKey}`,
      xpDelta: targetMission.xpReward,
      idempotencyKey: `mission_claim:${walletLower}:${targetMission.missionId}:${targetMission.periodKey}`,
      payload: {
        missionId: targetMission.missionId,
        periodKey: targetMission.periodKey,
        cosmeticRewardId: targetMission.cosmeticRewardId,
      },
    });

    if (targetMission.cosmeticRewardId) {
      await client.query(
        `
        INSERT INTO sealpack_player_cosmetics (wallet, cosmetic_id, equipped)
        VALUES ($1, $2, FALSE)
        ON CONFLICT (wallet, cosmetic_id) DO NOTHING
        `,
        [walletLower, targetMission.cosmeticRewardId],
      );
    }

    await syncAutoUnlockedCosmeticsTx(client, walletLower);
  });

  const progression = await getProgressionDataSql(pool, withTx, walletLower);
  return {
    missionId: targetMission.missionId,
    periodKey: targetMission.periodKey,
    xpAwarded: targetMission.xpReward,
    cosmeticUnlocked: targetMission.cosmeticRewardId,
    progression,
  };
}

export async function equipCosmeticSql(
  pool: Pool,
  withTx: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>,
  params: { wallet: string; cosmeticId: string },
): Promise<ProgressionResponseDTO> {
  const walletLower = params.wallet.trim().toLowerCase();
  await withTx(async (client) => {
    await syncAutoUnlockedCosmeticsTx(client, walletLower);
    const meta = await client.query<{
      cosmetic_id: string;
      kind: "FRAME" | "BADGE";
      unlocked: boolean;
    }>(
      `
      SELECT c.cosmetic_id, c.kind, (pc.cosmetic_id IS NOT NULL) AS unlocked
      FROM sealpack_cosmetics c
      LEFT JOIN sealpack_player_cosmetics pc
        ON pc.cosmetic_id = c.cosmetic_id AND pc.wallet = $1
      WHERE c.cosmetic_id = $2
      `,
      [walletLower, params.cosmeticId],
    );
    const row = meta.rows[0];
    if (!row) {
      throw new Error(`Unknown cosmetic ${params.cosmeticId}.`);
    }
    if (!row.unlocked) {
      throw new Error(`Cosmetic ${params.cosmeticId} is locked for this wallet.`);
    }

    await client.query(
      `
      UPDATE sealpack_player_cosmetics pc
      SET equipped = (pc.cosmetic_id = $2)
      FROM sealpack_cosmetics c
      WHERE pc.cosmetic_id = c.cosmetic_id
        AND pc.wallet = $1
        AND c.kind = $3
      `,
      [walletLower, params.cosmeticId, row.kind],
    );
  });

  return getProgressionDataSql(pool, withTx, walletLower);
}

export async function recordVerificationResultSql(
  pool: Pool,
  withTx: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>,
  params: {
    cardInstanceId: string;
    verified: boolean;
    actualWalrusSha256: string | null;
    viewerWallet?: string;
  },
): Promise<{ progressionUpdated: boolean }> {
  let progressionUpdated = false;
  await withTx(async (client) => {
    const instRes = await client.query<{
      card_instance_id: string;
      initial_owner_wallet: string;
      current_owner_wallet: string | null;
      ownership_state: OwnershipState;
      collection_id: string;
    }>(
      `SELECT card_instance_id, initial_owner_wallet, current_owner_wallet, ownership_state, collection_id
       FROM sealpack_card_instances WHERE card_instance_id = $1`,
      [params.cardInstanceId],
    );
    const inst = instRes.rows[0];
    if (!inst) return;

    if (params.verified && params.actualWalrusSha256) {
      await client.query(
        `
        UPDATE sealpack_card_proofs
        SET proof_status = 'VERIFIED',
            walrus_blob_sha256 = $2,
            verified_at = COALESCE(verified_at, NOW()),
            updated_at = NOW()
        WHERE card_instance_id = $1 AND proof_kind = 'REVEAL_RECEIPT'
        `,
        [params.cardInstanceId, params.actualWalrusSha256],
      );
      await client.query(
        `
        UPDATE sealpack_card_instances
        SET walrus_blob_sha256 = $2,
            updated_at = NOW()
        WHERE card_instance_id = $1
        `,
        [params.cardInstanceId, params.actualWalrusSha256],
      );
    }

    if (params.verified && params.viewerWallet) {
      const viewer = params.viewerWallet.trim().toLowerCase();
      const isEligibleOwner =
        inst.current_owner_wallet === viewer || inst.initial_owner_wallet === viewer;
      if (isEligibleOwner) {
        const res = await recordProgressionEventTx(client, {
          wallet: viewer,
          eventType: "CARD_VERIFIED",
          entityType: "card_instance",
          entityId: inst.card_instance_id,
          xpDelta: 15,
          idempotencyKey: `card_verified:${viewer}:${inst.card_instance_id}`,
          payload: {
            verified: true,
            ownershipStateAtVerify: inst.ownership_state,
            collectionId: inst.collection_id,
          },
        });
        await syncAutoUnlockedCosmeticsTx(client, viewer);
        progressionUpdated = res.inserted;
      }
    }
  });
  return { progressionUpdated };
}
