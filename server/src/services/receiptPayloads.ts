import { getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import type { StagedBuybackAnchorPayload } from "../db/types.js";
import { canonicalJson, sha256Hex, type WalrusSealAnchor } from "./poolEngine.js";
import type { PullRecord } from "./store.js";

/** Build a local staged Walrus anchor envelope prior to async Morse publication. */
export function buildStagedWalrusAnchor(
  collection: string,
  entryName: string,
  payload: unknown,
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
): WalrusSealAnchor {
  return {
    mode: "local_staged",
    publicationSlug: netCfg.morse.publicationSlug,
    collection,
    entryName,
    entryId: null,
    revisionId: 0,
    contentSha256: sha256Hex(canonicalJson(payload)),
    sealedAt: new Date().toISOString(),
  };
}

/** Build the deterministic buyback receipt payload and staged anchor envelope. */
export function buildBuybackAnchorPayload(
  ctx: {
    payoutId: string;
    recipientWallet: string;
    totalAmountUsdc: number;
    txHash: string;
    blockNumber: number;
    boughtBackAt: string;
    pulls: PullRecord[];
  },
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
): StagedBuybackAnchorPayload {
  const entryName =
    ctx.pulls.length === 1
      ? `${ctx.pulls[0].pullId}-buyback`
      : `buyback-batch-${ctx.payoutId}`;
  const receiptPayload: Record<string, unknown> =
    ctx.pulls.length === 1
      ? {
          schema: "sealpack.buyback-receipt.v1",
          pullId: ctx.pulls[0].pullId,
          cardId: ctx.pulls[0].card.id,
          cardName: ctx.pulls[0].card.name,
          fmvUsdc: ctx.pulls[0].card.fmvUsdc,
          buybackRate: ctx.pulls[0].buybackRate,
          buybackValueUsdc: ctx.pulls[0].buybackValueUsdc,
          batchTotalPayoutUsdc: ctx.totalAmountUsdc,
          recipient: ctx.recipientWallet,
          arcBuybackTxHash: ctx.txHash,
          arcBlockNumber: ctx.blockNumber,
          boughtBackAt: ctx.boughtBackAt,
        }
      : {
          schema: "sealpack.buyback-batch-receipt.v1",
          batchBuybackId: entryName,
          payoutId: ctx.payoutId,
          count: ctx.pulls.length,
          batchTotalPayoutUsdc: ctx.totalAmountUsdc,
          recipient: ctx.recipientWallet,
          arcBuybackTxHash: ctx.txHash,
          arcBlockNumber: ctx.blockNumber,
          boughtBackAt: ctx.boughtBackAt,
          items: ctx.pulls.map((p) => ({
            pullId: p.pullId,
            cardId: p.card.id,
            cardName: p.card.name,
            fmvUsdc: p.card.fmvUsdc,
            buybackValueUsdc: p.buybackValueUsdc,
          })),
        };
  const collection = netCfg.morse.collections.packPulls;
  const anchor = buildStagedWalrusAnchor(collection, entryName, receiptPayload, netCfg);
  return {
    anchor,
    collection,
    entryName,
    receiptContentSha256: anchor.contentSha256,
    receiptPayload,
  };
}
