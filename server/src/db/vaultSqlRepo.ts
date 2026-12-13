import { randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import { canonicalJson, roundUsdc, sha256Hex, type WalrusSealAnchor } from "../services/poolEngine.js";
import type { GrailVaultState, PullRecord, VaultContribution } from "../services/store.js";
import { dualWriteRevealedPullsTx } from "./ledgerSqlRepo.js";
import { recordProgressionEventTx } from "./progressionSqlRepo.js";
import type { CardFundingSource } from "./types.js";

export async function saveVaultContributionSql(
  client: PoolClient,
  params: {
    vaultId: string;
    txHash: string;
    consumedFor: string;
    contribution: VaultContribution;
    insertUsedTxHash: (txHash: string, consumedFor: string) => Promise<void>;
    upsertPull: (pull: PullRecord) => Promise<void>;
  },
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
): Promise<{ vault: GrailVaultState; prizePull?: PullRecord; outboxJobId?: string }> {
  const lockedRes = await client.query<{
    vault_id: string;
    status: "SEALED" | "REVEALED";
    target_usdc: string;
    funded_usdc: string;
    crate_number: number;
    version: number;
    record: GrailVaultState;
  }>(
    `
    SELECT vault_id, status, target_usdc::text, funded_usdc::text, crate_number, version, record
    FROM sealpack_vaults
    WHERE vault_id = $1 AND is_active = TRUE
    FOR UPDATE
    `,
    [params.vaultId],
  );
  const row = lockedRes.rows[0];
  if (!row) {
    throw new Error("Active vault mismatch or crate is no longer active.");
  }
  if (row.status !== "SEALED" || row.record.status !== "SEALED") {
    throw new Error("This Grail Crate is already unsealed! Start the next crate first.");
  }

  const freshVault: GrailVaultState = {
    ...structuredClone(row.record),
    crateNumber: row.record.crateNumber || row.crate_number || 1,
    contributions: Array.isArray(row.record.contributions) ? structuredClone(row.record.contributions) : [],
  };

  if (freshVault.contributions.length >= 200) {
    throw new Error("Maximum contributor cap (200) reached for this Grail Crate.");
  }

  const incomingSponsored = params.contribution.arcPayment?.sponsored === true;
  const hasReal = freshVault.contributions.some((c) => c.arcPayment?.sponsored === false);
  const hasSponsored =
    Boolean(freshVault.hasSponsoredContributions) ||
    freshVault.contributions.some((c) => c.arcPayment?.sponsored === true);
  if (incomingSponsored && hasReal) {
    throw new Error("Sponsored testnet contributions cannot be mixed into a real Arc USDC Grail Vault.");
  }
  if (!incomingSponsored && hasSponsored) {
    throw new Error("This crate is in Sponsored Testnet mode; wait for the next real USDC crate.");
  }

  // L4: Authoritative SQL-locked maxAllowedContribution check prevents concurrent over-funding past target
  const lockedFunded = roundUsdc(
    freshVault.contributions.reduce((acc, c) => acc + Number(c.amountUsdc || 0), 0),
    4,
  );
  const remainingToTarget = Math.max(0.05, roundUsdc(freshVault.targetUsdc - lockedFunded, 4));
  const maxAllowedContribution = roundUsdc(
    Math.min(freshVault.targetUsdc * 1.05, Math.max(remainingToTarget + 0.25, 0.5)),
    4,
  );
  if (Number(params.contribution.amountUsdc || 0) > maxAllowedContribution) {
    throw new Error(
      `Contribution amount ${params.contribution.amountUsdc} exceeds maximum allowed crate threshold (${maxAllowedContribution} USDC remaining).`,
    );
  }

  await params.insertUsedTxHash(params.txHash, params.consumedFor);

  freshVault.contributions.push(params.contribution);
  if (incomingSponsored) {
    freshVault.hasSponsoredContributions = true;
  }
  freshVault.fundedUsdc = roundUsdc(
    freshVault.contributions.reduce((acc, c) => acc + Number(c.amountUsdc || 0), 0),
    4,
  );

  await recordProgressionEventTx(client, {
    wallet: params.contribution.contributorWallet.toLowerCase(),
    eventType: "VAULT_CONTRIBUTED",
    entityType: "grail_vault",
    entityId: freshVault.vaultId,
    xpDelta: 10,
    idempotencyKey: `vault_contrib:${params.contribution.contributionId}`,
    payload: {
      crateNumber: freshVault.crateNumber,
      amountUsdc: params.contribution.amountUsdc,
      sponsored: incomingSponsored,
    },
    createdAt: params.contribution.createdAt,
  });

  let prizePull: PullRecord | undefined;
  let outboxJobId: string | undefined;

  if (freshVault.fundedUsdc >= freshVault.targetUsdc) {
    const totalScaled = freshVault.contributions.reduce(
      (acc, c) => acc + Math.max(1, Math.round(c.amountUsdc * 10000)),
      0,
    );
    const payment = params.contribution.arcPayment;
    // Mix pre-committed secret vault salt so the closing contributor cannot brute-force the winner (#3)
    const entropy = sha256Hex(`${freshVault.salt}:${payment.txHash}:${payment.blockHash}:${freshVault.vaultId}:${totalScaled}`);
    let cursor = Number(BigInt(`0x${entropy}`) % BigInt(totalScaled));
    let winner = freshVault.contributions[freshVault.contributions.length - 1].contributorWallet;
    for (const c of freshVault.contributions) {
      const weight = Math.max(1, Math.round(c.amountUsdc * 10000));
      if (cursor < weight) {
        winner = c.contributorWallet;
        break;
      }
      cursor -= weight;
    }

    const revealedAt = new Date().toISOString();
    freshVault.status = "REVEALED";
    freshVault.winnerWallet = winner;
    freshVault.winningTxHash = payment.txHash;
    freshVault.revealedAt = revealedAt;

    const revealPayload = {
      schema: "sealpack.grail-vault.revealed.v1",
      vaultId: freshVault.vaultId,
      crateNumber: freshVault.crateNumber,
      targetUsdc: freshVault.targetUsdc,
      fundedUsdc: freshVault.fundedUsdc,
      secretCommitment: freshVault.secretCommitment,
      prizeCard: freshVault.prizeCard,
      salt: freshVault.salt,
      winnerWallet: winner,
      winningTxHash: payment.txHash,
      contributionsCount: freshVault.contributions.length,
      revealedAt,
    };
    const collection = netCfg.morse.collections.grailVaults;
    const entryName = `${freshVault.vaultId}-reveal`;
    const receiptSha = sha256Hex(canonicalJson(revealPayload));

    freshVault.walrusReveal = {
      mode: "local_staged",
      publicationSlug: netCfg.morse.publicationSlug,
      collection,
      entryName:
        freshVault.walrusSeal?.mode === "live_walrus_morse" && freshVault.walrusSeal.entryId !== null
          ? `entry-${freshVault.walrusSeal.entryId}-reveal`
          : entryName,
      entryId: freshVault.walrusSeal?.entryId ?? null,
      revisionId: 1,
      contentSha256: receiptSha,
      sealedAt: revealedAt,
    };

    const allContribsVerifiedReal =
      freshVault.contributions.length > 0 &&
      freshVault.contributions.every(
        (c) =>
          c.arcPayment?.sponsored === false &&
          Boolean(c.arcPayment?.txHash) &&
          Number(c.arcPayment?.blockNumber || 0) > 0,
      );
    const vaultIsSponsored =
      Boolean(freshVault.hasSponsoredContributions) ||
      freshVault.contributions.some((c) => c.arcPayment?.sponsored === true);
    const vaultFundingSource: CardFundingSource = vaultIsSponsored
      ? "SPONSORED_DEMO"
      : allContribsVerifiedReal
        ? "REAL_USDC"
        : "UNKNOWN_LEGACY";
    const buybackRate = vaultFundingSource === "REAL_USDC" ? 0.9 : 0;
    const buybackValueUsdc =
      vaultFundingSource === "REAL_USDC" ? roundUsdc(freshVault.prizeCard.fmvUsdc * buybackRate, 4) : 0;
    const pullId = `vaultpull_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;

    prizePull = {
      pullId,
      machineId: "sovereign",
      poolId: freshVault.vaultId,
      batchNumber: freshVault.crateNumber || 1,
      slotIndex: 0,
      card: freshVault.prizeCard,
      salt: freshVault.salt,
      slotCommitment: freshVault.secretCommitment,
      entropyDigest: entropy,
      payerWallet: winner,
      ownerWallet: winner,
      packPriceUsdc: freshVault.fundedUsdc,
      buybackRate,
      buybackValueUsdc,
      buybackExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      status: "OWNED",
      isDemoSponsored: vaultIsSponsored,
      fundingSource: vaultFundingSource,
      arcPayment: payment,
      // H2: Track EVERY contributor's escrow orderId on the Grail prize card so buyback/withdraw verifies all of them
      vaultOrderIds: Array.from(
        new Set(
          freshVault.contributions
            .map((c) => c.arcPayment?.orderId)
            .filter((oid): oid is `0x${string}` => Boolean(oid && /^0x[0-9a-fA-F]{64}$/.test(oid)))
            .map((oid) => oid.toLowerCase() as `0x${string}`),
        ),
      ),
      walrusPoolSeal: freshVault.walrusSeal,
      walrusPullProof: freshVault.walrusReveal,
      createdAt: revealedAt,
    };

    await params.upsertPull(prizePull);
    await dualWriteRevealedPullsTx(
      client,
      {
        originType: "VAULT_GRAIL",
        poolId: freshVault.vaultId,
        walrusPoolSeal: freshVault.walrusSeal,
        pulls: [prizePull],
        isCombo: false,
      },
      netCfg,
    );

    outboxJobId = `job_walvault_${freshVault.vaultId}`;
    await client.query(
      `
      INSERT INTO sealpack_outbox_jobs (
        job_id, job_type, idempotency_key, status, payload
      )
      VALUES ($1, 'ANCHOR_WALRUS_VAULT_REVEAL', $2, 'PENDING', $3::jsonb)
      ON CONFLICT (idempotency_key) DO NOTHING
      `,
      [
        outboxJobId,
        `walrus_vault_rev:${freshVault.vaultId}`,
        JSON.stringify({
          vaultId: freshVault.vaultId,
          prizePullId: prizePull.pullId,
          cardInstanceIds: [prizePull.pullId],
          collection,
          entryId: freshVault.walrusSeal?.mode === "live_walrus_morse" ? freshVault.walrusSeal.entryId : null,
          entryName,
          receiptContentSha256: receiptSha,
          receiptPayload: revealPayload,
        }),
      ],
    );
  }

  await client.query(
    `
    UPDATE sealpack_vaults
    SET status = $2,
        funded_usdc = $3,
        crate_number = $4,
        version = version + 1,
        record = $5::jsonb,
        revealed_at = $6::timestamptz
    WHERE vault_id = $1
    `,
    [
      freshVault.vaultId,
      freshVault.status,
      freshVault.fundedUsdc,
      freshVault.crateNumber || 1,
      JSON.stringify(freshVault),
      freshVault.revealedAt || null,
    ],
  );

  return { vault: freshVault, prizePull, outboxJobId };
}

export async function recordWalrusVaultRevealedSql(
  pool: Pool,
  params: {
    vaultId: string;
    cardInstanceIds: string[];
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  },
): Promise<{ updatedPulls: PullRecord[]; updatedVault: GrailVaultState | null }> {
  let updatedPulls: PullRecord[] = [];
  let updatedVault: GrailVaultState | null = null;
  const client = await pool.connect();
  let clientBroken = false;
  const onErr = (err: Error) => {
    clientBroken = true;
    console.warn("[vaultSqlRepo] Vault reveal client socket error:", err.message);
  };
  client.on("error", onErr);
  try {
    await client.query("BEGIN");
    const vRes = await client.query<{ record: GrailVaultState }>(
      `SELECT record FROM sealpack_vaults WHERE vault_id = $1 FOR UPDATE`,
      [params.vaultId],
    );
    if (vRes.rows[0]) {
      updatedVault = {
        ...vRes.rows[0].record,
        walrusReveal: params.anchor,
      };
      await client.query(
        `UPDATE sealpack_vaults SET record = $2::jsonb, version = version + 1 WHERE vault_id = $1`,
        [params.vaultId, JSON.stringify(updatedVault)],
      );
    }

    if (params.cardInstanceIds.length > 0) {
      const anchored = params.anchor.mode === "live_walrus_morse" && Boolean(params.walrusBlobId);
      const proofStatus = anchored ? "ANCHORED" : "STAGED";
      for (const id of params.cardInstanceIds) {
        await client.query(
          `
          UPDATE sealpack_card_proofs
          SET proof_status = CASE WHEN proof_status = 'VERIFIED' THEN 'VERIFIED' ELSE $2 END,
              walrus_blob_id = COALESCE($3, walrus_blob_id),
              walrus_blob_sha256 = $4,
              walrus_url = COALESCE($5, walrus_url),
              mode = $6,
              entry_name = $7,
              collection_name = $8,
              payload = $9::jsonb,
              updated_at = NOW()
          WHERE card_instance_id = $1 AND proof_kind = 'REVEAL_RECEIPT'
          `,
          [
            id,
            proofStatus,
            params.walrusBlobId,
            params.walrusBlobSha256,
            params.anchor.walrusUrl || null,
            params.anchor.mode,
            params.anchor.entryName,
            params.anchor.collection,
            JSON.stringify(params.anchor),
          ],
        );
        await client.query(
          `
          UPDATE sealpack_card_instances
          SET walrus_blob_id = COALESCE($2, walrus_blob_id),
              updated_at = NOW()
          WHERE card_instance_id = $1
          `,
          [id, params.walrusBlobId],
        );
        const pullRes = await client.query<{ record: PullRecord }>(
          `SELECT record FROM sealpack_pulls WHERE pull_id = $1 FOR UPDATE`,
          [id],
        );
        if (pullRes.rows[0]) {
          const pullRec = pullRes.rows[0].record;
          pullRec.walrusPullProof = params.anchor;
          await client.query(
            `UPDATE sealpack_pulls SET record = $2::jsonb WHERE pull_id = $1`,
            [id, JSON.stringify(pullRec)],
          );
          updatedPulls.push(pullRec);
        }
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  } finally {
    client.removeListener("error", onErr);
    client.release(clientBroken);
  }
  return { updatedPulls, updatedVault };
}

export async function rotateVaultSql(
  client: PoolClient,
  params: {
    nextActiveVault: GrailVaultState;
    actorWallet?: string;
    isAdmin?: boolean;
    cooldownMs?: number;
  },
): Promise<{ rotated: boolean; activeVault: GrailVaultState; archivedVault?: GrailVaultState }> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('sealpack_vaults_active_rotation'))`);
  const activeRes = await client.query<{
    vault_id: string;
    status: "SEALED" | "REVEALED";
    crate_number: number;
    record: GrailVaultState;
    revealed_at: Date | string | null;
  }>(
    `
    SELECT vault_id, status, crate_number, record, revealed_at
    FROM sealpack_vaults
    WHERE is_active = TRUE
    FOR UPDATE
    `,
  );
  const activeRow = activeRes.rows[0];
  if (!activeRow) {
    await client.query(
      `
      INSERT INTO sealpack_vaults (
        vault_id, is_active, status, target_usdc, funded_usdc, crate_number, version, record, created_at, revealed_at
      )
      VALUES ($1, TRUE, $2, $3, $4, $5, 1, $6::jsonb, $7::timestamptz, $8::timestamptz)
      `,
      [
        params.nextActiveVault.vaultId,
        params.nextActiveVault.status,
        params.nextActiveVault.targetUsdc,
        params.nextActiveVault.fundedUsdc,
        params.nextActiveVault.crateNumber || 1,
        JSON.stringify(params.nextActiveVault),
        params.nextActiveVault.createdAt,
        params.nextActiveVault.revealedAt || null,
      ],
    );
    return { rotated: true, activeVault: params.nextActiveVault };
  }

  if (activeRow.status === "SEALED") {
    return { rotated: false, activeVault: activeRow.record };
  }

  const cooldownMs = params.cooldownMs ?? 15_000;
  const winnerLower = (activeRow.record.winnerWallet || "").toLowerCase();
  const actorLower = (params.actorWallet || "").trim().toLowerCase();
  const revealedAtMs = activeRow.revealed_at
    ? activeRow.revealed_at instanceof Date
      ? activeRow.revealed_at.getTime()
      : Date.parse(String(activeRow.revealed_at))
    : Date.parse(activeRow.record.revealedAt || "0");
  const elapsedMs = Date.now() - (Number.isFinite(revealedAtMs) ? revealedAtMs : 0);

  if (!params.isAdmin && actorLower !== winnerLower && elapsedMs < cooldownMs) {
    throw new Error(
      `Only the crate winner can seal the next crate immediately (public rotation unlocks in ${Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1000))}s).`,
    );
  }

  const archived = activeRow.record;
  await client.query(
    `UPDATE sealpack_vaults SET is_active = FALSE, version = version + 1 WHERE vault_id = $1`,
    [activeRow.vault_id],
  );

  const nextCrateNumber = (activeRow.crate_number || archived.crateNumber || 1) + 1;
  const nextVault: GrailVaultState = {
    ...params.nextActiveVault,
    crateNumber: nextCrateNumber,
    title: `Grail Vault Crate #${nextCrateNumber}`,
  };

  await client.query(
    `
    INSERT INTO sealpack_vaults (
      vault_id, is_active, status, target_usdc, funded_usdc, crate_number, version, record, created_at, revealed_at
    )
    VALUES ($1, TRUE, $2, $3, $4, $5, 1, $6::jsonb, $7::timestamptz, NULL)
    `,
    [
      nextVault.vaultId,
      nextVault.status,
      nextVault.targetUsdc,
      nextVault.fundedUsdc,
      nextCrateNumber,
      JSON.stringify(nextVault),
      nextVault.createdAt,
    ],
  );

  return { rotated: true, activeVault: nextVault, archivedVault: archived };
}

export async function listVaultsPagedSql(
  pool: Pool,
  params: { archivedLimit: number; archivedOffset: number },
): Promise<{
  activeVault: GrailVaultState;
  archivedVaults: GrailVaultState[];
  archivedTotal: number;
} | null> {
  const safeLimit = Math.min(24, Math.max(1, Math.floor(params.archivedLimit || 6)));
  const safeOffset = Math.max(0, Math.floor(params.archivedOffset || 0));

  const [activeRes, countRes, archivedRes] = await Promise.all([
    pool.query<{ crate_number: number; record: GrailVaultState }>(
      `
      SELECT COALESCE(crate_number, 1) AS crate_number, record
      FROM sealpack_vaults
      WHERE is_active = TRUE
      ORDER BY created_at DESC
      LIMIT 1
      `,
    ),
    pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM sealpack_vaults WHERE is_active = FALSE`,
    ),
    pool.query<{ crate_number: number; record: GrailVaultState }>(
      `
      SELECT COALESCE(crate_number, 1) AS crate_number, record
      FROM sealpack_vaults
      WHERE is_active = FALSE
      ORDER BY created_at DESC, vault_id DESC
      LIMIT $1 OFFSET $2
      `,
      [safeLimit, safeOffset],
    ),
  ]);

  const activeRow = activeRes.rows[0];
  if (!activeRow) return null;

  const hydrate = (r: { crate_number: number; record: GrailVaultState }): GrailVaultState => ({
    ...r.record,
    crateNumber: r.record.crateNumber || r.crate_number || 1,
  });

  return {
    activeVault: hydrate(activeRow),
    archivedVaults: archivedRes.rows.map(hydrate),
    archivedTotal: Number(countRes.rows[0]?.cnt ?? 0),
  };
}
