import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, "..", "..");

function loadEnvFile(envPath: string) {
  if (!existsSync(envPath)) return;
  if (typeof process.loadEnvFile === "function") {
    try {
      process.loadEnvFile(envPath);
      return;
    } catch {
      // Fallback below
    }
  }
  for (const rawLine of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const eqIdx = line.indexOf("=");
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(idxVal(line, eqIdx)).trim().replace(/^['"]|['"]$/g, "");
    if (key && !process.env[key]) {
      process.env[key] = val;
    }
  }
}

function loadDotEnv() {
  // Load .env.local first (if created by `neon deploy`), then .env without overriding set keys
  loadEnvFile(resolve(REPO_ROOT, ".env.local"));
  loadEnvFile(resolve(REPO_ROOT, ".env"));
}

function idxVal(line: string, eqIdx: number): number {
  return eqIdx + 1 <= line.length ? eqIdx + 1 : line.length;
}

loadDotEnv();

const primaryArcRpc = String(process.env.ARC_RPC_URL || "https://arc-testnet.drpc.org").trim();
const defaultArcRpcs = [
  primaryArcRpc,
  "https://arc-testnet.drpc.org",
  "https://arc-testnet-rpc.publicnode.com",
].filter((url, idx, arr) => Boolean(url) && arr.indexOf(url) === idx);

export function resolveGeminiModel(rawModel?: string): string {
  const candidate = String(rawModel || "gemini-4-hydrogen").trim() || "gemini-4-hydrogen";
  if (/^gemini-(1\.5|2\.0|2\.5)-/i.test(candidate)) {
    console.warn(
      `[SealPack] Deprecated Gemini model "${candidate}" configured; substituting "gemini-4-hydrogen".`,
    );
    return "gemini-4-hydrogen";
  }
  return candidate;
}

export const CONFIG = {
  port: Number(process.env.PORT || 4100),
  databaseUrl: String(process.env.DATABASE_URL || process.env.POSTGRES_URL || "").trim(),
  databaseUrlUnpooled: String(process.env.DATABASE_URL_UNPOOLED || "").trim(),
  arcRpcUrl: defaultArcRpcs[0],
  arcRpcUrls: defaultArcRpcs,
  arcChainId: Number(process.env.ARC_CHAIN_ID || 5042002),
  arcUsdcAddress: String(process.env.ARC_USDC_ADDRESS || "0x3600000000000000000000000000000000000000").trim() as `0x${string}`,
  arcExplorerUrl: String(process.env.ARC_EXPLORER_URL || "https://testnet.arcscan.app").trim().replace(/\/$/, ""),
  arcTreasuryPrivateKey: String(process.env.ARC_TREASURY_PRIVATE_KEY || "").trim(),
  arcSlabContractAddress: String(process.env.ARC_SLAB_ERC721_CONTRACT || "").trim(),
  publicApiBaseUrl: String(process.env.PUBLIC_API_BASE_URL || "http://127.0.0.1:4100").trim().replace(/\/$/, ""),
  arcFaucetUrl: "https://faucet.circle.com",
  morseNetwork: ((): "testnet" | "mainnet" => {
    const raw = String(process.env.MORSE_NETWORK || "testnet").trim().toLowerCase();
    return raw === "mainnet" ? "mainnet" : "testnet";
  })(),
  morseSuiRpcUrl: String(process.env.MORSE_SUI_RPC_URL || "").trim(),
  morsePrivateKey: String(process.env.MORSE_PRIVATE_KEY || "").trim(),
  morsePublicationSlug: String(process.env.MORSE_PUBLICATION_SLUG || "sealpack-gacha-vault").trim(),
  morsePublicationId: String(process.env.MORSE_PUBLICATION_ID || "").trim(),
  morsePublisherCapId: String(process.env.MORSE_PUBLISHER_CAP_ID || "").trim(),
  morseDefaultEpochs: Math.max(1, Number(process.env.MORSE_DEFAULT_EPOCHS || 3) || 3),
  morseAllowPublicAnchor: String(process.env.MORSE_ALLOW_PUBLIC_TESTNET_ANCHOR || "true").toLowerCase() !== "false",
  morseCollections: {
    packPools: "pack-pools",
    packPulls: "pack-pulls",
    grailVaults: "grail-vaults",
  },
  allowSponsoredBuyback:
    String(process.env.ALLOW_SPONSORED_BUYBACK ?? (process.env.NODE_ENV === "production" ? "false" : "true"))
      .trim()
      .toLowerCase() === "true",
  adminApiKey: String(process.env.SEALPACK_ADMIN_KEY || "").trim(),
  requireWalletAuth: String(process.env.REQUIRE_WALLET_AUTH ?? "true").trim().toLowerCase() !== "false",
  trustProxy: String(process.env.TRUST_PROXY ?? "1").trim(),
  geminiApiKey: String(process.env.GEMINI_API_KEY || "").trim(),
  geminiModel: resolveGeminiModel(process.env.GEMINI_MODEL),
  dataDir: resolve(REPO_ROOT, "data"),
};
