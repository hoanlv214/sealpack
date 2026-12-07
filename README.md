# SealPack — Provably Fair Sealed Gacha Packs on Arc + Walrus

**SealPack** brings Jupiter Gacha-style collector pack ripping, live dynamic odds, and instant USDC buybacks to **Arc Testnet** + **Walrus (Morse dCMS)**:

- **Pre-Sealed Machine Pools (`Walrus · Morse Seal rev 0`)**: Every 100-slot booster machine is shuffled, salted, commitment-hashed, and Seal-encrypted on Walrus *before* a single pack is sold.
- **Arc Testnet Two-Way USDC Rails**: Pay USDC on Arc to deterministically select a remaining slot using on-chain block/tx entropy, or hit **Instant Buyback (90%–92% FMV)** to sell any pulled slab back to the treasury for immediate Arc USDC settlement.
- **Immutable Reveal Proofs (`Walrus rev 1`)**: Every pulled slab is published as a tamper-evident receipt on Walrus with SHA-256 commitment verification.
- **Crowd-Funded Grail Vault**: Pool USDC contributions together on Arc to crack open a community-sealed Mythic Grail crate on Walrus when funding reaches 100%.

## Quick Start

```bash
bun install
bun run bootstrap:morse
bun run dev:server   # http://127.0.0.1:4100
bun run dev:web      # http://localhost:5175
```
