import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, formatUnits, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const rootDir = resolve(import.meta.dirname, "..", "..", "..");
const qmaEnvPath = resolve(rootDir, "..", "qma", ".env");
const targetEnvPath = resolve(rootDir, ".env");

if (!existsSync(qmaEnvPath)) {
  console.error("Source .env not found at", qmaEnvPath);
  process.exit(1);
}

const raw = readFileSync(qmaEnvPath, "utf8");
const env: Record<string, string> = {};
for (const line of raw.split(/\r?\n/)) {
  const t = line.trim();
  if (!t || t.startsWith("#") || !t.includes("=")) continue;
  const idx = t.indexOf("=");
  const key = t.slice(0, idx).trim();
  const val = t.slice(idx + 1).trim().replace(/^['"]|['"]$/g, "");
  env[key] = val;
}

const rpc = "https://arc-testnet-rpc.publicnode.com";
const usdcAddr = "0x3600000000000000000000000000000000000000" as const;
const client = createPublicClient({ transport: http(rpc) });
const abi = [
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

async function inspectKey(label: string, key?: string) {
  if (!key) return { label, balance: -1, nativeBal: -1, address: "", key: "" };
  const norm = (key.startsWith("0x") ? key : `0x${key}`) as `0x${string}`;
  const acct = privateKeyToAccount(norm);
  let usdc = 0;
  try {
    const rawBal = await client.readContract({
      address: usdcAddr,
      abi,
      functionName: "balanceOf",
      args: [acct.address],
    });
    usdc = Number(formatUnits(rawBal, 6));
  } catch {
    usdc = 0;
  }
  const nativeBal = Number(formatUnits(await client.getBalance({ address: acct.address }).catch(() => 0n), 18));
  console.log(`${label}: address=${acct.address} erc20_usdc=${usdc} native_usdc=${nativeBal}`);
  return { label, balance: usdc, nativeBal, address: acct.address, key: norm };
}

const c1 = await inspectKey("RELAYER", env.QMA_WITHDRAW_RELAYER_PRIVATE_KEY);
const c2 = await inspectKey("AGENT", env.AGENT_PRIVATE_KEY);
const chosen = c1.balance >= c2.balance ? c1 : c2;
console.log(`Selected ARC_TREASURY: ${chosen.label} (${chosen.address}) | MORSE_KEY_PRESENT=${Boolean(env.MORSE_PRIVATE_KEY)}`);

const outEnv = [
  "PORT=4100",
  "ARC_RPC_URL=https://arc-testnet-rpc.publicnode.com",
  "ARC_CHAIN_ID=5042002",
  "ARC_USDC_ADDRESS=0x3600000000000000000000000000000000000000",
  "ARC_EXPLORER_URL=https://testnet.arcscan.app",
  `ARC_TREASURY_PRIVATE_KEY=${chosen.key}`,
  "MORSE_NETWORK=testnet",
  `MORSE_PRIVATE_KEY=${env.MORSE_PRIVATE_KEY || ""}`,
  "MORSE_PUBLICATION_SLUG=sealpack-gacha-vault",
  "MORSE_PUBLICATION_ID=",
  "MORSE_PUBLISHER_CAP_ID=",
  "MORSE_DEFAULT_EPOCHS=3",
  "MORSE_ALLOW_PUBLIC_TESTNET_ANCHOR=true",
  "",
].join("\n");

writeFileSync(targetEnvPath, outEnv, "utf8");
console.log("Wrote", targetEnvPath);
