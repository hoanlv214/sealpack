import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { resolveDefaultArtworkWebpPath, type RarityTier } from "../catalog/cards.js";
import { CONFIG, getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import type { PullRecord } from "../services/store.js";
import type { CardFundingSource, MintStatus, OwnershipState } from "./types.js";

export type NoncePurpose =
  | "PAYOUT"
  | "ERC721_MINT"
  | "ERC721_WITHDRAW"
  | "ERC721_BURN"
  | "VAULT_SETTLE"
  | "VAULT_REFUND"
  | "SPONSORED_DEMO";

export function deriveVaultId(cardInstanceId: string): string {
  const digest = createHash("md5").update(cardInstanceId).digest("hex").slice(0, 8).toUpperCase();
  return `SPV-${digest}`;
}

export function deriveGradingId(cardInstanceId: string): string {
  const hex = createHash("sha256").update(cardInstanceId).digest("hex").slice(0, 8);
  const num = (Number.parseInt(hex, 16) % 89_999_999) + 10_000_000;
  return String(num).padStart(8, "0");
}

export function deriveGenericGrade(gradeLabel: string): number {
  const g = (gradeLabel || "").toUpperCase();
  if (g.includes("9.5") || g.includes(" 9")) return 9;
  if (g.includes("8")) return 8;
  return 10;
}

export function deriveParallelLabel(rarity: RarityTier): string {
  switch (rarity) {
    case "uncommon":
      return "Refractor";
    case "rare":
      return "Holo Foil";
    case "epic":
      return "Reverse Foil";
    case "mythic":
      return "Grail Gold Foil";
    default:
      return "Base";
  }
}

export function deriveCustodyMode(params: {
  ownershipState: OwnershipState;
  burnTxHash: string | null;
}): "VAULT_CUSTODY" | "EXTERNAL_WALLET" | "BURNED_RECLAIMED" {
  if (params.ownershipState === "WITHDRAWN") return "EXTERNAL_WALLET";
  if (params.ownershipState === "BOUGHT_BACK" || params.burnTxHash) return "BURNED_RECLAIMED";
  return "VAULT_CUSTODY";
}

/**
 * Shared transactional Treasury nonce allocator across all Arc outbound txs
 * (USDC buyback payouts + ERC-721 mint / withdraw / burn).
 * Uses pg_advisory_xact_lock on (chainId:fromAddress) so concurrent payouts & NFT ops
 * NEVER reserve the same nonce.
 */
export async function allocateTreasuryNonceTx(
  client: PoolClient,
  params: {
    chainId: number;
    fromAddress: string;
    txPurpose: NoncePurpose;
    entityId: string;
    payoutId?: string | null;
    toAddress: string;
    valueAtomic?: string;
    onChainPendingNonce: number;
    beforeInsertNonce?: (allocatedNonce: number) => Promise<void>;
  },
): Promise<number> {
  const fromLower = params.fromAddress.trim().toLowerCase();
  const toLower = params.toAddress.trim().toLowerCase();

  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`arc_nonce:${params.chainId}:${fromLower}`]);

  const nonceRes = await client.query<{ next_nonce: string }>(
    `
    SELECT COALESCE(MAX(nonce) + 1, 0)::text AS next_nonce
    FROM sealpack_arc_nonces
    WHERE chain_id = $1 AND from_address = $2 AND (status <> 'FAILED' OR tx_hash IS NOT NULL)
    `,
    [params.chainId, fromLower],
  );
  const dbNextNonce = Number(nonceRes.rows[0]?.next_nonce || "0");
  const allocatedNonce = Math.max(Math.max(0, Math.floor(params.onChainPendingNonce)), dbNextNonce);

  if (params.beforeInsertNonce) {
    await params.beforeInsertNonce(allocatedNonce);
  }

  await client.query(
    `
    INSERT INTO sealpack_arc_nonces (
      chain_id, from_address, nonce, payout_id, tx_purpose, entity_id, to_address, value_atomic, status
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'RESERVED')
    ON CONFLICT (chain_id, from_address, nonce) DO UPDATE SET
      payout_id = EXCLUDED.payout_id,
      tx_purpose = EXCLUDED.tx_purpose,
      entity_id = EXCLUDED.entity_id,
      to_address = EXCLUDED.to_address,
      value_atomic = EXCLUDED.value_atomic,
      tx_hash = NULL,
      tx_fingerprint = NULL,
      raw_signed_tx = NULL,
      status = 'RESERVED',
      reserved_at = NOW(),
      updated_at = NOW()
    WHERE sealpack_arc_nonces.status = 'FAILED' AND sealpack_arc_nonces.tx_hash IS NULL
    `,
    [
      params.chainId,
      fromLower,
      allocatedNonce,
      params.payoutId ?? null,
      params.txPurpose,
      params.entityId,
      toLower,
      params.valueAtomic ?? "0",
    ],
  );

  return allocatedNonce;
}

export async function enqueueSlabMintJobTx(
  client: PoolClient,
  cardInstanceId: string,
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
): Promise<string | null> {
  const cleanContract = netCfg.arc.slabContractAddress.trim();
  if (!cleanContract || !/^0x[0-9a-fA-F]{40}$/.test(cleanContract)) {
    return null;
  }

  const jobId = `job_nftmint_${cardInstanceId}`.slice(0, 120);
  await client.query(
    `
    INSERT INTO sealpack_outbox_jobs (
      job_id, job_type, idempotency_key, status, payload
    )
    VALUES ($1, 'MINT_ARC_ERC721', $2, 'PENDING', $3::jsonb)
    ON CONFLICT (idempotency_key) DO NOTHING
    `,
    [jobId, `mint_arc_erc721:${cardInstanceId}`, JSON.stringify({ cardInstanceId })],
  );

  await client.query(
    `
    INSERT INTO sealpack_ownership_events (
      event_id, card_instance_id, event_type, from_state, to_state,
      metadata
    )
    VALUES ($1, $2, 'NFT_MINT_QUEUED', 'OWNED', 'OWNED', $3::jsonb)
    ON CONFLICT (event_id) DO NOTHING
    `,
    [
      `evt_mintq_${cardInstanceId}`.slice(0, 120),
      cardInstanceId,
      JSON.stringify({ contractAddress: cleanContract.toLowerCase(), jobId }),
    ],
  );

  return jobId;
}

export async function reserveSlabMintSql(
  client: PoolClient,
  params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    contractAddress: string;
    onChainPendingNonce: number;
    isMainnet?: boolean;
  },
): Promise<
  | {
      alreadyMinted: true;
      contractAddress: string;
      tokenId: string;
      txHash: string;
    }
  | {
      alreadyMinted: false;
      cardInstanceId: string;
      vaultId: string;
      gradingId: string;
      walrusSha256: string;
      tokenUri: string;
      nonce: number;
    }
> {
  const cardRes = await client.query<{
    card_instance_id: string;
    ownership_state: OwnershipState;
    funding_source: string;
    mint_status: MintStatus;
    erc721_contract: string | null;
    erc721_token_id: string | null;
    mint_tx_hash: string | null;
    vault_id: string | null;
    grading_id: string | null;
    receipt_content_sha256: string;
  }>(
    `
    SELECT card_instance_id, ownership_state, funding_source, mint_status,
           erc721_contract, erc721_token_id, mint_tx_hash,
           vault_id, grading_id, receipt_content_sha256
    FROM sealpack_card_instances
    WHERE card_instance_id = $1
    FOR UPDATE
    `,
    [params.cardInstanceId.trim()],
  );
  const row = cardRes.rows[0];
  if (!row) {
    throw new Error(`Card instance ${params.cardInstanceId} not found.`);
  }
  if (row.funding_source === "FREE_DAILY") {
    throw new Error("Daily Free Collectible cards are off-chain collectibles and cannot be minted as ERC-721 slabs.");
  }
  if (params.isMainnet && row.funding_source !== "REAL_USDC") {
    throw new Error("Only verified REAL_USDC cards can be minted as ERC-721 slabs on Mainnet.");
  }

  if (row.mint_status === "MINTED_ONCHAIN" && row.erc721_contract && row.erc721_token_id && row.mint_tx_hash) {
    return {
      alreadyMinted: true,
      contractAddress: row.erc721_contract,
      tokenId: row.erc721_token_id,
      txHash: row.mint_tx_hash,
    };
  }

  if (row.mint_status === "MINT_PENDING") {
    throw new Error(`Card ${row.card_instance_id} already has an ERC-721 mint in flight.`);
  }

  if (row.ownership_state !== "OWNED") {
    throw new Error(`Cannot mint ERC-721 slab when ownership_state=${row.ownership_state}.`);
  }

  const vaultId = row.vault_id || deriveVaultId(row.card_instance_id);
  const gradingId = row.grading_id || deriveGradingId(row.card_instance_id);
  const tokenUri = `${CONFIG.publicApiBaseUrl}/api/nft/metadata/${encodeURIComponent(row.card_instance_id)}`;

  const nonce = await allocateTreasuryNonceTx(client, {
    chainId: params.chainId,
    fromAddress: params.fromAddress,
    txPurpose: "ERC721_MINT",
    entityId: row.card_instance_id,
    toAddress: params.contractAddress,
    onChainPendingNonce: params.onChainPendingNonce,
  });

  await client.query(
    `
    UPDATE sealpack_card_instances
    SET mint_status = 'MINT_PENDING',
        vault_id = COALESCE(vault_id, $2),
        grading_id = COALESCE(grading_id, $3),
        token_uri = $4,
        updated_at = NOW()
    WHERE card_instance_id = $1
    `,
    [row.card_instance_id, vaultId, gradingId, tokenUri],
  );

  return {
    alreadyMinted: false,
    cardInstanceId: row.card_instance_id,
    vaultId,
    gradingId,
    walrusSha256: row.receipt_content_sha256,
    tokenUri,
    nonce,
  };
}

export async function finalizeSlabMintConfirmedSql(
  client: PoolClient,
  params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    contractAddress: string;
    tokenId: string;
    txHash: string;
    tokenUri: string;
  },
): Promise<void> {
  const fromLower = params.fromAddress.trim().toLowerCase();
  const contractLower = params.contractAddress.trim().toLowerCase();
  const cleanHash = params.txHash.trim().toLowerCase();

  await client.query(
    `
    UPDATE sealpack_arc_nonces
    SET status = 'CONFIRMED',
        tx_hash = $4,
        updated_at = NOW()
    WHERE chain_id = $1 AND from_address = $2 AND nonce = $3
    `,
    [params.chainId, fromLower, params.nonce, cleanHash],
  );

  await client.query(
    `
    UPDATE sealpack_card_instances
    SET mint_status = 'MINTED_ONCHAIN',
        erc721_contract = $2,
        erc721_token_id = $3,
        mint_tx_hash = $4,
        token_uri = $5,
        updated_at = NOW()
    WHERE card_instance_id = $1
    `,
    [params.cardInstanceId, contractLower, params.tokenId, cleanHash, params.tokenUri],
  );

  await client.query(
    `
    INSERT INTO sealpack_ownership_events (
      event_id, card_instance_id, event_type, from_state, to_state,
      arc_tx_hash, metadata
    )
    VALUES ($1, $2, 'NFT_MINTED', 'OWNED', 'OWNED', $3, $4::jsonb)
    ON CONFLICT (event_id) DO NOTHING
    `,
    [
      `evt_nftmint_${params.cardInstanceId}`.slice(0, 120),
      params.cardInstanceId,
      cleanHash,
      JSON.stringify({ contractAddress: contractLower, tokenId: params.tokenId, nonce: params.nonce }),
    ],
  );
}

export async function finalizeSlabMintFailedSql(
  client: PoolClient,
  params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    reason: string;
    txBroadcasted: boolean;
    definitiveRevert?: boolean;
    txHash?: string | null;
  },
): Promise<void> {
  const fromLower = params.fromAddress.trim().toLowerCase();
  const cleanHash = params.txHash ? params.txHash.trim().toLowerCase() : null;
  const keepLocked = params.txBroadcasted && !params.definitiveRevert;

  await client.query(
    `
    UPDATE sealpack_arc_nonces
    SET status = $4,
        tx_hash = COALESCE($5, tx_hash),
        updated_at = NOW()
    WHERE chain_id = $1 AND from_address = $2 AND nonce = $3
    `,
    [params.chainId, fromLower, params.nonce, keepLocked ? "UNKNOWN" : "FAILED", cleanHash],
  );

  if (!keepLocked) {
    await client.query(
      `
      UPDATE sealpack_card_instances
      SET mint_status = 'NONE',
          updated_at = NOW()
      WHERE card_instance_id = $1 AND mint_status = 'MINT_PENDING'
      `,
      [params.cardInstanceId],
    );

    await client.query(
      `
      INSERT INTO sealpack_ownership_events (
        event_id, card_instance_id, event_type, from_state, to_state, metadata
      )
      VALUES ($1, $2, 'NFT_MINT_FAILED', 'OWNED', 'OWNED', $3::jsonb)
      `,
      [
        `evt_nftfail_${params.cardInstanceId}_${randomBytes(3).toString("hex")}`.slice(0, 120),
        params.cardInstanceId,
        JSON.stringify({ reason: params.reason, nonce: params.nonce }),
      ],
    );
  }
}

export async function requestSlabWithdrawSql(
  client: PoolClient,
  params: {
    cardInstanceId: string;
    ownerWallet: string;
    recipientWallet: string;
    chainId: number;
    fromAddress: string;
    contractAddress: string;
    onChainPendingNonce: number;
  },
): Promise<{
  cardInstanceId: string;
  tokenId: string;
  contractAddress: string;
  recipientWallet: string;
  nonce: number;
}> {
  const ownerLower = params.ownerWallet.trim().toLowerCase();
  const recipientLower = params.recipientWallet.trim().toLowerCase();

  const cardRes = await client.query<{
    card_instance_id: string;
    current_owner_wallet: string | null;
    ownership_state: OwnershipState;
    funding_source: string;
    mint_status: MintStatus;
    erc721_contract: string | null;
    erc721_token_id: string | null;
  }>(
    `
    SELECT card_instance_id, current_owner_wallet, ownership_state, funding_source, mint_status, erc721_contract, erc721_token_id
    FROM sealpack_card_instances
    WHERE card_instance_id = $1
    FOR UPDATE
    `,
    [params.cardInstanceId.trim()],
  );
  const row = cardRes.rows[0];
  if (!row) throw new Error(`Card instance ${params.cardInstanceId} not found.`);
  if (row.funding_source === "FREE_DAILY") {
    throw new Error("Daily Free Collectible cards are off-chain collectibles and cannot be withdrawn on-chain.");
  }
  if (row.ownership_state !== "OWNED") {
    throw new Error(`Card ${row.card_instance_id} cannot be withdrawn while ownership_state=${row.ownership_state}.`);
  }
  if (!row.current_owner_wallet || row.current_owner_wallet !== ownerLower) {
    throw new Error("Only the current owner wallet can withdraw this graded slab on-chain.");
  }
  if (row.mint_status !== "MINTED_ONCHAIN" || !row.erc721_contract || !row.erc721_token_id) {
    throw new Error(`Card ${row.card_instance_id} is not yet minted on-chain (${row.mint_status}); mint first before withdrawing.`);
  }

  const nonce = await allocateTreasuryNonceTx(client, {
    chainId: params.chainId,
    fromAddress: params.fromAddress,
    txPurpose: "ERC721_WITHDRAW",
    entityId: `${row.card_instance_id}:${recipientLower}`,
    toAddress: row.erc721_contract,
    onChainPendingNonce: params.onChainPendingNonce,
  });

  await client.query(
    `
    UPDATE sealpack_card_instances
    SET ownership_state = 'WITHDRAW_PENDING',
        updated_at = NOW()
    WHERE card_instance_id = $1
    `,
    [row.card_instance_id],
  );

  await client.query(
    `
    INSERT INTO sealpack_ownership_events (
      event_id, card_instance_id, event_type, from_state, to_state,
      from_wallet, to_wallet, metadata
    )
    VALUES ($1, $2, 'WITHDRAW_REQUESTED', 'OWNED', 'WITHDRAW_PENDING', $3, $4, $5::jsonb)
    `,
    [
      `evt_wreq_${row.card_instance_id}_${randomBytes(3).toString("hex")}`.slice(0, 120),
      row.card_instance_id,
      ownerLower,
      recipientLower,
      JSON.stringify({ tokenId: row.erc721_token_id, contractAddress: row.erc721_contract, nonce }),
    ],
  );

  return {
    cardInstanceId: row.card_instance_id,
    tokenId: row.erc721_token_id,
    contractAddress: row.erc721_contract,
    recipientWallet: recipientLower,
    nonce,
  };
}

export async function finalizeSlabWithdrawConfirmedSql(
  client: PoolClient,
  params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    recipientWallet: string;
    txHash: string;
    explorerUrl: string;
  },
): Promise<PullRecord | null> {
  const fromLower = params.fromAddress.trim().toLowerCase();
  const recipientLower = params.recipientWallet.trim().toLowerCase();
  const cleanHash = params.txHash.trim().toLowerCase();

  await client.query(
    `
    UPDATE sealpack_arc_nonces
    SET status = 'CONFIRMED',
        tx_hash = $4,
        updated_at = NOW()
    WHERE chain_id = $1 AND from_address = $2 AND nonce = $3
    `,
    [params.chainId, fromLower, params.nonce, cleanHash],
  );

  await client.query(
    `
    UPDATE sealpack_card_instances
    SET ownership_state = 'WITHDRAWN',
        current_owner_wallet = $2,
        withdraw_tx_hash = $3,
        withdrawn_at = NOW(),
        updated_at = NOW()
    WHERE card_instance_id = $1
    `,
    [params.cardInstanceId, recipientLower, cleanHash],
  );

  await client.query(
    `
    INSERT INTO sealpack_ownership_events (
      event_id, card_instance_id, event_type, from_state, to_state,
      to_wallet, arc_tx_hash, metadata
    )
    VALUES ($1, $2, 'WITHDRAW_CONFIRMED', 'WITHDRAW_PENDING', 'WITHDRAWN', $3, $4, $5::jsonb)
    ON CONFLICT (event_id) DO NOTHING
    `,
    [
      `evt_wconf_${params.cardInstanceId}`.slice(0, 120),
      params.cardInstanceId,
      recipientLower,
      cleanHash,
      JSON.stringify({ explorerUrl: params.explorerUrl, nonce: params.nonce }),
    ],
  );

  // Sync ownerWallet in legacy sealpack_pulls while keeping valid legacy status check
  const legRes = await client.query<{ record: PullRecord }>(
    `SELECT record FROM sealpack_pulls WHERE pull_id = $1 FOR UPDATE`,
    [params.cardInstanceId],
  );
  const rec = legRes.rows[0]?.record;
  if (rec) {
    rec.ownerWallet = recipientLower;
    await client.query(
      `UPDATE sealpack_pulls SET owner_wallet = $2, record = $3::jsonb WHERE pull_id = $1`,
      [params.cardInstanceId, recipientLower, JSON.stringify(rec)],
    );
    return rec;
  }
  return null;
}

export async function finalizeSlabWithdrawFailedSql(
  client: PoolClient,
  params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    reason: string;
    txBroadcasted: boolean;
    definitiveRevert?: boolean;
    txHash?: string | null;
    recipientWallet?: string | null;
    tokenId?: string | null;
    contractAddress?: string | null;
  },
): Promise<void> {
  const fromLower = params.fromAddress.trim().toLowerCase();
  const cleanHash = params.txHash ? params.txHash.trim().toLowerCase() : null;
  const keepLocked = params.txBroadcasted && !params.definitiveRevert;

  await client.query(
    `
    UPDATE sealpack_arc_nonces
    SET status = $4,
        tx_hash = COALESCE($5, tx_hash),
        updated_at = NOW()
    WHERE chain_id = $1 AND from_address = $2 AND nonce = $3
    `,
    [params.chainId, fromLower, params.nonce, keepLocked ? "UNKNOWN" : "FAILED", cleanHash],
  );

  if (keepLocked) {
    await client.query(
      `
      INSERT INTO sealpack_outbox_jobs (
        job_id, job_type, idempotency_key, status, payload, next_attempt_at
      )
      VALUES ($1, 'RECONCILE_ARC_WITHDRAW', $2, 'PENDING', $3::jsonb, NOW() + INTERVAL '15 seconds')
      ON CONFLICT (idempotency_key) DO UPDATE SET
        status = 'PENDING',
        attempts = 0,
        locked_by = NULL,
        locked_at = NULL,
        payload = EXCLUDED.payload,
        next_attempt_at = NOW() + INTERVAL '15 seconds',
        updated_at = NOW()
      WHERE sealpack_outbox_jobs.status <> 'COMPLETED'
      `,
      [
        `job_wrec_${params.cardInstanceId}_${params.nonce}`.slice(0, 120),
        `reconcile_withdraw:${params.cardInstanceId}:${params.nonce}`,
        JSON.stringify({
          cardInstanceId: params.cardInstanceId,
          chainId: params.chainId,
          fromAddress: fromLower,
          nonce: params.nonce,
          txHash: cleanHash,
          recipientWallet: params.recipientWallet ? params.recipientWallet.trim().toLowerCase() : null,
          tokenId: params.tokenId ?? null,
          contractAddress: params.contractAddress ? params.contractAddress.trim().toLowerCase() : null,
        }),
      ],
    );
    return;
  }

  await client.query(
    `
    UPDATE sealpack_card_instances
    SET ownership_state = 'OWNED',
        updated_at = NOW()
    WHERE card_instance_id = $1 AND ownership_state = 'WITHDRAW_PENDING'
    `,
    [params.cardInstanceId],
  );

  await client.query(
    `
    INSERT INTO sealpack_ownership_events (
      event_id, card_instance_id, event_type, from_state, to_state, metadata
    )
    VALUES ($1, $2, 'WITHDRAW_FAILED', 'WITHDRAW_PENDING', 'OWNED', $3::jsonb)
    `,
    [
      `evt_wfail_${params.cardInstanceId}_${randomBytes(3).toString("hex")}`.slice(0, 120),
      params.cardInstanceId,
      JSON.stringify({
        reason: params.reason,
        nonce: params.nonce,
        definitiveRevert: Boolean(params.definitiveRevert),
        txHash: cleanHash,
      }),
    ],
  );
}

export async function reserveSlabBurnSql(
  client: PoolClient,
  params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    contractAddress: string;
    onChainPendingNonce: number;
  },
): Promise<
  | { skipBurn: true }
  | { skipBurn: false; cardInstanceId: string; tokenId: string; contractAddress: string; nonce: number }
> {
  const res = await client.query<{
    card_instance_id: string;
    ownership_state: OwnershipState;
    mint_status: MintStatus;
    erc721_contract: string | null;
    erc721_token_id: string | null;
    burn_tx_hash: string | null;
  }>(
    `
    SELECT card_instance_id, ownership_state, mint_status, erc721_contract, erc721_token_id, burn_tx_hash
    FROM sealpack_card_instances
    WHERE card_instance_id = $1
    FOR UPDATE
    `,
    [params.cardInstanceId.trim()],
  );
  const row = res.rows[0];
  if (!row || row.mint_status !== "MINTED_ONCHAIN" || !row.erc721_token_id || row.burn_tx_hash) {
    return { skipBurn: true };
  }
  if (row.ownership_state !== "BOUGHT_BACK") {
    return { skipBurn: true };
  }

  const targetContract = (row.erc721_contract || params.contractAddress).toLowerCase();
  const nonce = await allocateTreasuryNonceTx(client, {
    chainId: params.chainId,
    fromAddress: params.fromAddress,
    txPurpose: "ERC721_BURN",
    entityId: row.card_instance_id,
    toAddress: targetContract,
    onChainPendingNonce: params.onChainPendingNonce,
  });

  return {
    skipBurn: false,
    cardInstanceId: row.card_instance_id,
    tokenId: row.erc721_token_id,
    contractAddress: targetContract,
    nonce,
  };
}

export async function finalizeSlabBurnConfirmedSql(
  client: PoolClient,
  params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    txHash: string;
  },
): Promise<void> {
  const fromLower = params.fromAddress.trim().toLowerCase();
  const cleanHash = params.txHash.trim().toLowerCase();

  await client.query(
    `
    UPDATE sealpack_arc_nonces
    SET status = 'CONFIRMED',
        tx_hash = $4,
        updated_at = NOW()
    WHERE chain_id = $1 AND from_address = $2 AND nonce = $3
    `,
    [params.chainId, fromLower, params.nonce, cleanHash],
  );

  await client.query(
    `
    UPDATE sealpack_card_instances
    SET burn_tx_hash = $2,
        updated_at = NOW()
    WHERE card_instance_id = $1
    `,
    [params.cardInstanceId, cleanHash],
  );

  await client.query(
    `
    INSERT INTO sealpack_ownership_events (
      event_id, card_instance_id, event_type, from_state, to_state, arc_tx_hash, metadata
    )
    VALUES ($1, $2, 'NFT_BURNED', 'BOUGHT_BACK', 'BOUGHT_BACK', $3, $4::jsonb)
    ON CONFLICT (event_id) DO NOTHING
    `,
    [
      `evt_burn_${params.cardInstanceId}`.slice(0, 120),
      params.cardInstanceId,
      cleanHash,
      JSON.stringify({ nonce: params.nonce }),
    ],
  );
}

export async function finalizeSlabBurnFailedSql(
  client: PoolClient,
  params: {
    chainId: number;
    fromAddress: string;
    nonce: number;
    txBroadcasted: boolean;
    txHash?: string | null;
  },
): Promise<void> {
  const fromLower = params.fromAddress.trim().toLowerCase();
  const cleanHash = params.txHash ? params.txHash.trim().toLowerCase() : null;

  await client.query(
    `
    UPDATE sealpack_arc_nonces
    SET status = $4,
        tx_hash = COALESCE($5, tx_hash),
        updated_at = NOW()
    WHERE chain_id = $1 AND from_address = $2 AND nonce = $3
    `,
    [params.chainId, fromLower, params.nonce, params.txBroadcasted ? "UNKNOWN" : "FAILED", cleanHash],
  );
}

export async function getTokenMetadataJsonSql(
  pool: Pool,
  tokenIdOrCardId: string,
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
  contractOverride?: string | null,
): Promise<Record<string, unknown> | null> {
  const cleanId = tokenIdOrCardId.trim().replace(/\.json$/i, "");
  const requestedContract = contractOverride && contractOverride.trim() ? contractOverride.trim().toLowerCase() : null;
  const activeContract = netCfg.arc.slabContractAddress ? netCfg.arc.slabContractAddress.trim().toLowerCase() : null;

  const res = await pool.query<{
    card_instance_id: string;
    collection_id: string;
    funding_source: CardFundingSource;
    serial_number: number;
    rarity: RarityTier;
    fmv_usdc: string;
    ownership_state: OwnershipState;
    mint_status: MintStatus;
    erc721_contract: string | null;
    erc721_token_id: string | null;
    vault_id: string | null;
    grading_company: string;
    grading_id: string | null;
    generic_grade: number;
    parallel_label: string;
    release_year: number;
    nft_standard: string;
    current_owner_wallet: string | null;
    receipt_content_sha256: string;
    walrus_blob_id: string | null;
    burn_tx_hash: string | null;
    name: string;
    set_name: string;
    grade: string;
    edition: string;
    tagline: string;
    artwork_id: string;
    image_url: string | null;
  }>(
    `
    SELECT
      ci.card_instance_id, ci.collection_id, ci.funding_source, ci.serial_number, ci.rarity, ci.fmv_usdc::text,
      ci.ownership_state, ci.mint_status, ci.erc721_contract, ci.erc721_token_id,
      ci.vault_id, ci.grading_company, ci.grading_id, ci.generic_grade,
      ci.parallel_label, ci.release_year, ci.nft_standard, ci.current_owner_wallet,
      ci.receipt_content_sha256, ci.walrus_blob_id, ci.burn_tx_hash,
      cc.name, cc.set_name, cc.grade, cc.edition, cc.tagline, cc.artwork_id, cc.image_url
    FROM sealpack_card_instances ci
    JOIN sealpack_collection_cards cc ON cc.card_definition_id = ci.card_definition_id
    WHERE ci.card_instance_id = $1
       OR (
         ci.erc721_token_id = $1
         AND ($2::text IS NULL OR ci.erc721_contract = $2)
       )
    ORDER BY
      CASE
        WHEN ci.card_instance_id = $1 THEN 0
        WHEN $2::text IS NOT NULL AND ci.erc721_contract = $2 THEN 1
        WHEN $3::text IS NOT NULL AND ci.erc721_contract = $3 THEN 2
        ELSE 3
      END,
      ci.revealed_at DESC
    LIMIT 1
    `,
    [cleanId, requestedContract, activeContract],
  );
  const row = res.rows[0];
  if (!row) return null;
  if (row.funding_source === "FREE_DAILY" || row.collection_id === "daily_capsule") {
    return null;
  }

  const vaultId = row.vault_id || deriveVaultId(row.card_instance_id);
  const gradingId = row.grading_id || deriveGradingId(row.card_instance_id);
  const custodyMode = deriveCustodyMode({ ownershipState: row.ownership_state, burnTxHash: row.burn_tx_hash });

  return {
    name: `${row.release_year} #${row.serial_number} ${row.name}`,
    description: `${row.set_name} — ${row.tagline} | Vaulted & Walrus-verified graded collectible on ${netCfg.arc.chainName}.`,
    image: row.image_url?.trim() || `${CONFIG.publicWebBaseUrl}${resolveDefaultArtworkWebpPath(row.artwork_id)}`,
    external_url: `${CONFIG.publicWebBaseUrl}/#/items/${encodeURIComponent(row.card_instance_id)}`,
    attributes: [
      { trait_type: "Set", value: row.set_name },
      { trait_type: "Card Name", value: row.name },
      { trait_type: "Rarity", value: row.rarity.toUpperCase() },
      { trait_type: "Parallel", value: row.parallel_label || deriveParallelLabel(row.rarity) },
      { trait_type: "Grading Company", value: row.grading_company || "SealPack Grading (SPG)" },
      { trait_type: "Grading ID", value: gradingId },
      { trait_type: "Grade", value: row.grade },
      { trait_type: "Generic Grade", value: row.generic_grade || deriveGenericGrade(row.grade) },
      { trait_type: "Year", value: row.release_year || 2026 },
      { trait_type: "Vault ID", value: vaultId },
      { trait_type: "Serial Number", value: row.serial_number },
      { trait_type: "Est. Value (USDC)", value: Number(row.fmv_usdc) },
      { trait_type: "Custody Status", value: custodyMode },
      { trait_type: "Walrus Reveal SHA-256", value: row.receipt_content_sha256 },
    ],
    properties: {
      cardInstanceId: row.card_instance_id,
      vaultId,
      gradingId,
      standard: row.nft_standard || "ERC-721",
      blockchain: netCfg.arc.chainName,
      chainId: netCfg.arc.chainId,
      contractAddress: row.erc721_contract,
      tokenId: row.erc721_token_id,
      walrusBlobId: row.walrus_blob_id,
      receiptContentSha256: row.receipt_content_sha256,
      currentOwnerWallet: row.current_owner_wallet,
      ownershipState: row.ownership_state,
      custodyMode,
    },
  };
}
