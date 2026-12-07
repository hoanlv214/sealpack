type ErrLike = {
  name?: string;
  code?: number | string;
  message?: string;
  shortMessage?: string;
  cause?: unknown;
};

/** True when the user dismissed / rejected a wallet prompt (viem, wagmi, EIP-1193, ethers). */
export function isUserRejection(err: unknown): boolean {
  let cur = err as ErrLike | undefined;
  for (let depth = 0; cur && depth < 5; depth++) {
    const text = `${cur.name ?? ""} ${cur.shortMessage ?? ""} ${cur.message ?? ""}`;
    if (
      cur.code === 4001 ||
      cur.code === "ACTION_REJECTED" ||
      /UserRejectedRequest/i.test(text) ||
      /user (rejected|denied|cancell?ed)|rejected the request|request rejected|denied transaction|user closed/i.test(text)
    ) {
      return true;
    }
    cur = cur.cause as ErrLike | undefined;
  }
  return false;
}

/** Turns any thrown value into a short, human-friendly one-liner (no viem call dumps). */
export function friendlyError(err: unknown, fallback = "Something went wrong"): string {
  if (isUserRejection(err)) return "Request rejected";

  const e = err as ErrLike | undefined;
  const raw =
    typeof err === "string" ? err : e?.shortMessage || (err instanceof Error ? err.message : e?.message) || "";
  if (!raw) return fallback;

  if (/failed to fetch|networkerror|http request failed|timeout/i.test(raw)) {
    return "Network error, please try again";
  }
  if (/insufficient funds|exceeds balance|transfer amount exceeds/i.test(raw)) {
    return "Insufficient USDC balance";
  }

  let msg = raw.split(/\r?\n|Request Arguments:|Contract Call:|Docs:|Details:|Version:/)[0].trim();
  if (msg.length > 140) msg = `${msg.slice(0, 137)}…`;
  return msg || fallback;
}
