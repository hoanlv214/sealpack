import { keccak256, parseAbi, stringToBytes } from "viem";

export const SEALPACK_VAULT_ROUTER_ABI = parseAbi([
  "function openPack(uint8 machineId, uint8 packCount, bytes32 poolIdHash, bytes32 walrusCommitHash) payable returns (bytes32 orderId)",
  "function contributeVault(bytes32 vaultIdHash, bytes32 walrusCommitHash) payable returns (bytes32 orderId)",
  "function createBattle(bytes32 battleIdHash, uint8 machineId, uint8 packCount) payable returns (bytes32 orderId)",
  "function joinBattle(bytes32 battleIdHash) payable returns (bytes32 orderId)",
  "function createGiftPack(bytes32 giftIdHash, address recipient, uint8 machineId, uint8 packCount) payable returns (bytes32 orderId)",
  "function claimRefund(bytes32 orderId)",
  "function getOrder(bytes32 orderId) view returns ((uint8 kind, uint8 status, address payer, uint256 amountUsdc6, uint64 createdAt, uint64 refundAfter, uint8 machineId, uint8 packCount, bytes32 refId, bytes32 walrusCommitHash, bool paidNative))",
  "function machinePrices(uint8 machineId) view returns (uint256)",
  "function availableLiquidityUsdc6() view returns (uint256)",
  "function lockedEscrowUsdc6() view returns (uint256)",
  "function isSolvent() view returns (bool)",
  "event OrderEscrowed(bytes32 indexed orderId, uint8 indexed kind, address indexed payer, uint256 amountUsdc6, uint8 machineId, uint8 packCount, bytes32 refId, bytes32 walrusCommitHash, uint64 refundAfter)",
]);

const MACHINE_INDEX_MAP: Record<string, number> = {
  spark: 0,
  nova: 1,
  sovereign: 2,
};

export function machineIdToIndex(machineId: string, onchainMachineId?: number): number {
  if (
    typeof onchainMachineId === "number" &&
    Number.isInteger(onchainMachineId) &&
    onchainMachineId >= 0 &&
    onchainMachineId <= 255
  ) {
    return onchainMachineId;
  }
  return MACHINE_INDEX_MAP[machineId] ?? 0;
}

export function toBytes32Anchor(raw?: string | null): `0x${string}` {
  const clean = String(raw || "").trim().replace(/^0x/i, "");
  if (/^[0-9a-fA-F]{64}$/.test(clean)) {
    return `0x${clean.toLowerCase()}`;
  }
  return keccak256(stringToBytes(raw || "sealpack"));
}
