import type { ArcPaymentProof } from "./arcUsdc.js";

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** Check whether a raw wallet string is a valid 0x-prefixed 40-hex-character EVM address. */
export function isValidEvmAddress(wallet: string): boolean {
  return EVM_ADDRESS_RE.test(wallet.trim());
}

/** Trim and validate an EVM wallet address, throwing an explicit error on invalid format. */
export function normalizeEvmAddress(
  wallet: string,
  errorMessage = "Valid EVM wallet address is required.",
): string {
  const clean = wallet.trim();
  if (!EVM_ADDRESS_RE.test(clean)) {
    throw new Error(errorMessage);
  }
  return clean;
}

/** Enforce fail-closed separation between real Arc USDC txHashes and demoSponsored requests. */
export function assertNoMixedFundingFlags(
  txHash?: string,
  demoSponsored?: boolean,
  message = "Cannot combine txHash with demoSponsored.",
): void {
  if (txHash && demoSponsored) {
    throw new Error(message);
  }
}

/** Enforce that an on-chain verified Arc USDC payer matches the claiming wallet. */
export function assertPaymentPayerMatches(payment: ArcPaymentProof, expectedWallet: string): void {
  if (payment.sponsored) return;
  if (payment.payer.toLowerCase() !== expectedWallet.trim().toLowerCase()) {
    throw new Error(
      `Arc payment sender (${payment.payer}) does not match claiming wallet (${expectedWallet}).`,
    );
  }
}
