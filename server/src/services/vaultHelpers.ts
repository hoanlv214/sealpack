import { randomBytes, randomInt } from "node:crypto";
import { computeVaultTargetUsdc, VAULT_GRAIL_CARDS, type CardTemplate } from "../catalog/cards.js";
import { computeSlotCommitment, roundUsdc } from "./poolEngine.js";
import type { GrailVaultState } from "./store.js";

/** Create a freshly sealed Mystery Grail Vault crate with randomized Mythic prize card. */
export function createGrailVaultState(crateNumber: number, excludeCardId?: string): GrailVaultState {
  const num = Math.max(1, Math.floor(crateNumber));
  const pool = excludeCardId && VAULT_GRAIL_CARDS.length > 1
    ? VAULT_GRAIL_CARDS.filter((c) => c.id !== excludeCardId)
    : VAULT_GRAIL_CARDS;
  const tpl = pool[randomInt(pool.length)];
  const vaultId = `vault_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
  const salt = randomBytes(16).toString("hex");
  const prizeCard: CardTemplate = { ...tpl, machineId: "sovereign", poolCopies: 1 };
  const secretCommitment = computeSlotCommitment(vaultId, 0, prizeCard, salt);
  return {
    vaultId,
    crateNumber: num,
    title: `Grail Vault Crate #${num}`,
    subtitle: "Pool USDC on Arc to shatter the Seal rev 0 threshold key on Walrus.",
    targetUsdc: computeVaultTargetUsdc(prizeCard.fmvUsdc),
    fundedUsdc: 0,
    status: "SEALED",
    secretCommitment,
    salt,
    prizeCard,
    contributions: [],
    createdAt: new Date().toISOString(),
  };
}

/** Strip unrevealed Grail card identity & salt while the crate remains SEALED. */
export function redactGrailVault(vault: GrailVaultState) {
  const contributions = Array.isArray(vault.contributions) ? vault.contributions : [];
  const hasSponsoredContributions =
    Boolean(vault.hasSponsoredContributions) || contributions.some((c) => Boolean(c.arcPayment?.sponsored));
  const hasRealContributions = contributions.some((c) => !c.arcPayment?.sponsored);
  return {
    vaultId: vault.vaultId,
    crateNumber: vault.crateNumber || 1,
    title: vault.title,
    subtitle: vault.subtitle,
    targetUsdc: vault.targetUsdc,
    fundedUsdc: vault.fundedUsdc,
    remainingUsdc: Math.max(0, roundUsdc(vault.targetUsdc - vault.fundedUsdc, 4)),
    progressPct: Math.min(100, roundUsdc((vault.fundedUsdc / vault.targetUsdc) * 100, 1)),
    status: vault.status,
    hasSponsoredContributions,
    hasRealContributions,
    secretCommitment: vault.secretCommitment,
    walrusSeal: vault.walrusSeal,
    walrusReveal: vault.walrusReveal,
    contributions,
    winnerWallet: vault.winnerWallet,
    winningTxHash: vault.winningTxHash,
    createdAt: vault.createdAt,
    revealedAt: vault.revealedAt,
    prizeCard: vault.status === "REVEALED" ? vault.prizeCard : null,
    maskedPrize:
      vault.status === "SEALED"
        ? {
            rarity: "mythic",
            grade: "SEALED · GRADE 10 MYTHIC",
            estimatedFmvUsdc: vault.prizeCard.fmvUsdc,
          }
        : null,
  };
}
