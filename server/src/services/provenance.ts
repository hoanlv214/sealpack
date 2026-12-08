import type { CardFundingSource } from "../db/types.js";
import type { PullRecord } from "./store.js";

/**
 * Canonical fail-closed provenance resolver for PullRecord objects.
 *
 * Resolution order:
 * 1. Explicit persisted `pull.fundingSource`
 * 2. Explicit sponsored flags (`isDemoSponsored === true || arcPayment?.sponsored === true`) -> SPONSORED_DEMO
 * 3. Battle pull IDs (`bpull_...`) without explicit provenance -> UNKNOWN_LEGACY
 * 4. Verified on-chain Arc settlement (`arcPayment?.sponsored === false`, non-empty `txHash`, `blockNumber > 0`) -> REAL_USDC
 * 5. Otherwise fail-closed -> UNKNOWN_LEGACY
 */
export function resolvePullFundingSource(
  pull: Pick<PullRecord, "pullId" | "fundingSource" | "isDemoSponsored" | "arcPayment">,
): CardFundingSource {
  if (pull.fundingSource) {
    return pull.fundingSource;
  }
  if (pull.isDemoSponsored === true || pull.arcPayment?.sponsored === true) {
    return "SPONSORED_DEMO";
  }
  if (pull.pullId.startsWith("bpull_")) {
    return "UNKNOWN_LEGACY";
  }
  if (
    pull.arcPayment?.sponsored === false &&
    Boolean(pull.arcPayment?.txHash) &&
    Number(pull.arcPayment?.blockNumber || 0) > 0
  ) {
    return "REAL_USDC";
  }
  return "UNKNOWN_LEGACY";
}
