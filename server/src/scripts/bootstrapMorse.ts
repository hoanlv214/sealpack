import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT, getNetworkConfig, parseNetworkId } from "../config.js";
import { MorseWalrusService } from "../services/morseWalrus.js";

const netArgIdx = process.argv.indexOf("--network");
const targetNet = parseNetworkId(
  netArgIdx >= 0 ? process.argv[netArgIdx + 1] : process.env.SEALPACK_NETWORK,
);
const netCfg = getNetworkConfig(targetNet);

const service = new MorseWalrusService(netCfg);
console.log(`[SealPack] Checking Sui/Morse (${netCfg.id}) wallet & RPC status...`);
const pre = await service.getStatus();
console.log(
  `Sui Address: ${pre.suiAddress} | SUI Mist: ${pre.suiBalanceMist} | WAL: ${pre.walBalance} | RPC: ${pre.rpcConnected}`,
);

const result = await service.bootstrapPublication();
console.log("Bootstrapped Publication:", JSON.stringify(result, null, 2));

const isMorseMainnet = netCfg.morse.network === "mainnet";
const pubEnvKey = isMorseMainnet ? "MORSE_MAINNET_PUBLICATION_ID" : "MORSE_PUBLICATION_ID";
const capEnvKey = isMorseMainnet ? "MORSE_MAINNET_PUBLISHER_CAP_ID" : "MORSE_PUBLISHER_CAP_ID";
const envPath = resolve(REPO_ROOT, ".env");
if (existsSync(envPath)) {
  const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
  let foundPub = false;
  let foundCap = false;
  const updated = lines.map((line) => {
    if (line.startsWith(`${pubEnvKey}=`)) {
      foundPub = true;
      return `${pubEnvKey}=${result.publicationId}`;
    }
    if (line.startsWith(`${capEnvKey}=`)) {
      foundCap = true;
      return `${capEnvKey}=${result.publisherCapId}`;
    }
    return line;
  });
  if (!foundPub) updated.push(`${pubEnvKey}=${result.publicationId}`);
  if (!foundCap) updated.push(`${capEnvKey}=${result.publisherCapId}`);
  writeFileSync(envPath, updated.join("\n"), "utf8");
  console.log(`Updated .env with ${pubEnvKey} and ${capEnvKey}.`);
}
