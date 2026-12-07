import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "../config.js";
import { MorseWalrusService } from "../services/morseWalrus.js";

const service = new MorseWalrusService();
console.log("[SealPack] Checking Sui/Morse wallet & RPC status...");
const pre = await service.getStatus();
console.log(
  `Sui Address: ${pre.suiAddress} | SUI Mist: ${pre.suiBalanceMist} | WAL: ${pre.walBalance} | RPC: ${pre.rpcConnected}`,
);

const result = await service.bootstrapPublication();
console.log("Bootstrapped Publication:", JSON.stringify(result, null, 2));

const envPath = resolve(REPO_ROOT, ".env");
if (existsSync(envPath)) {
  const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
  const updated = lines.map((line) => {
    if (line.startsWith("MORSE_PUBLICATION_ID=")) return `MORSE_PUBLICATION_ID=${result.publicationId}`;
    if (line.startsWith("MORSE_PUBLISHER_CAP_ID=")) return `MORSE_PUBLISHER_CAP_ID=${result.publisherCapId}`;
    return line;
  });
  writeFileSync(envPath, updated.join("\n"), "utf8");
  console.log("Updated .env with MORSE_PUBLICATION_ID and MORSE_PUBLISHER_CAP_ID.");
}
