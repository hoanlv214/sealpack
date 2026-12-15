export type CoreMachineId = "spark" | "nova" | "sovereign";

export type MachineId = string;

export type CardMachineId = MachineId | "daily_capsule";

export type RarityTier = "common" | "uncommon" | "rare" | "epic" | "mythic";

export type CatalogStatus = "DRAFT" | "ACTIVE" | "SOLD_OUT" | "ARCHIVED";

export interface PackVisualConfig {
  artUrl?: string | null;
  shellBg?: string;
  crimpBg?: string;
  accent?: string;
  secondary?: string;
  glow?: string;
  deep?: string;
  titleGradient?: string;
  sparkHue?: number;
  label?: string;
}

export interface CardTemplate {
  id: string;
  machineId: CardMachineId;
  name: string;
  set: string;
  rarity: RarityTier;
  grade: string;
  fmvUsdc: number;
  edition: string;
  tagline: string;
  artworkId: string;
  imageUrl?: string;
  combatFaction?: CoreMachineId;
  metadata?: Record<string, unknown>;
  poolCopies: number;
}

export interface RaritySpec {
  rarity: RarityTier;
  label: string;
  color: string;
  slotsPerPool: number;
  minFmv: number;
  maxFmv: number;
  avgFmv: number;
}

export interface MachineConfig {
  id: MachineId;
  onchainMachineId: number;
  collectionId: string;
  name: string;
  subtitle: string;
  theme: string;
  category: string;
  categoryLabel: string;
  status: CatalogStatus;
  sortOrder: number;
  maxBatches?: number | null;
  packPriceUsdc: number;
  buybackRate: number;
  totalSlots: number;
  accentHex: string;
  foilGradient: string;
  packArtUrl?: string | null;
  packVisual?: PackVisualConfig;
  rarities: RaritySpec[];
  cards: CardTemplate[];
}

export const RARITY_ORDER: RarityTier[] = ["common", "uncommon", "rare", "epic", "mythic"];

export const RARITY_META: Record<RarityTier, { label: string; color: string; glow: string }> = {
  common: { label: "Common", color: "#94a3b8", glow: "rgba(148, 163, 184, 0.22)" },
  uncommon: { label: "Uncommon", color: "#10b981", glow: "rgba(16, 185, 129, 0.30)" },
  rare: { label: "Rare", color: "#3b82f6", glow: "rgba(59, 130, 246, 0.35)" },
  epic: { label: "Epic", color: "#a855f7", glow: "rgba(168, 85, 247, 0.42)" },
  mythic: { label: "Mythic", color: "#f59e0b", glow: "rgba(245, 158, 11, 0.55)" },
};

const SPARK_CARDS: CardTemplate[] = [
  // Common: 52 copies (avg $0.0600)
  {
    id: "spark-c1",
    machineId: "spark",
    name: "Arc Relay Core #01",
    set: "Arc Cyber Relics",
    rarity: "common",
    grade: "PSA 9 MINT",
    fmvUsdc: 0.05,
    edition: "ED-52",
    tagline: "Zero-latency state packet relay forged in Arc Foundry.",
    artworkId: "relic-relay",
    poolCopies: 13,
  },
  {
    id: "spark-c2",
    machineId: "spark",
    name: "Gateway Packet Chip",
    set: "Arc Cyber Relics",
    rarity: "common",
    grade: "CGC 9.5",
    fmvUsdc: 0.06,
    edition: "ED-52",
    tagline: "Micro-settlement router blade tuned for sub-cent USDC calls.",
    artworkId: "relic-chip",
    poolCopies: 13,
  },
  {
    id: "spark-c3",
    machineId: "spark",
    name: "Walrus Shard Capacitor",
    set: "Arc Cyber Relics",
    rarity: "common",
    grade: "PSA 9 MINT",
    fmvUsdc: 0.06,
    edition: "ED-52",
    tagline: "Redundant blob storage cell humming with Sui consensus proof.",
    artworkId: "relic-cell",
    poolCopies: 13,
  },
  {
    id: "spark-c4",
    machineId: "spark",
    name: "Epoch Guard Sigil",
    set: "Arc Cyber Relics",
    rarity: "common",
    grade: "BGS 9.5",
    fmvUsdc: 0.07,
    edition: "ED-52",
    tagline: "Enforces deterministic spend limits at the boundary gate.",
    artworkId: "relic-sigil",
    poolCopies: 13,
  },
  // Uncommon: 26 copies (avg $0.0950)
  {
    id: "spark-u1",
    machineId: "spark",
    name: "Neon Nonce Key",
    set: "Arc Cyber Relics",
    rarity: "uncommon",
    grade: "CGC 10 GEM",
    fmvUsdc: 0.08,
    edition: "ED-26",
    tagline: "Single-use replay shield stamped with EIP-712 authority.",
    artworkId: "relic-key",
    poolCopies: 9,
  },
  {
    id: "spark-u2",
    machineId: "spark",
    name: "Morse Prism Node",
    set: "Arc Cyber Relics",
    rarity: "uncommon",
    grade: "PSA 10 GEM",
    fmvUsdc: 0.095,
    edition: "ED-26",
    tagline: "Refracts encrypted drafts into verifiable public truth.",
    artworkId: "relic-prism",
    poolCopies: 8,
  },
  {
    id: "spark-u3",
    machineId: "spark",
    name: "USDC Flow Turbine",
    set: "Arc Cyber Relics",
    rarity: "uncommon",
    grade: "PSA 10 GEM",
    fmvUsdc: 0.11,
    edition: "ED-26",
    tagline: "Streams bidirectional settlement across testnets in seconds.",
    artworkId: "relic-turbine",
    poolCopies: 9,
  },
  // Rare: 14 copies (avg $0.1500)
  {
    id: "spark-r1",
    machineId: "spark",
    name: "Cobalt Vault Mirror",
    set: "Arc Cyber Relics",
    rarity: "rare",
    grade: "BGS 9.5 GEM",
    fmvUsdc: 0.12,
    edition: "ED-14",
    tagline: "Reflects untouched commitment hashes locked prior to mint.",
    artworkId: "relic-mirror",
    poolCopies: 5,
  },
  {
    id: "spark-r2",
    machineId: "spark",
    name: "Proof-of-Rip Beacon",
    set: "Arc Cyber Relics",
    rarity: "rare",
    grade: "PSA 10 GEM",
    fmvUsdc: 0.15,
    edition: "ED-14",
    tagline: "Emits SHA-256 verification pings across Walrus aggregators.",
    artworkId: "relic-beacon",
    poolCopies: 4,
  },
  {
    id: "spark-r3",
    machineId: "spark",
    name: "Chrono Seal Engine",
    set: "Arc Cyber Relics",
    rarity: "rare",
    grade: "PSA 10 GEM",
    fmvUsdc: 0.18,
    edition: "ED-14",
    tagline: "Proves chronological finality before every pack tear.",
    artworkId: "relic-engine",
    poolCopies: 5,
  },
  // Epic: 6 copies (avg $0.2700)
  {
    id: "spark-e1",
    machineId: "spark",
    name: "Amethyst Arc Capacitor",
    set: "Arc Cyber Relics",
    rarity: "epic",
    grade: "CGC 10 PRISTINE",
    fmvUsdc: 0.22,
    edition: "ED-6",
    tagline: "Stores high-voltage buyback liquidity inside treasury rails.",
    artworkId: "relic-amethyst",
    poolCopies: 2,
  },
  {
    id: "spark-e2",
    machineId: "spark",
    name: "Obsidian Seal Matrix",
    set: "Arc Cyber Relics",
    rarity: "epic",
    grade: "BGS 10 BLACK",
    fmvUsdc: 0.27,
    edition: "ED-6",
    tagline: "100-leaf Merkle lattice resisting any post-hoc tampering.",
    artworkId: "relic-matrix",
    poolCopies: 2,
  },
  {
    id: "spark-e3",
    machineId: "spark",
    name: "Quantum Blob Hypercore",
    set: "Arc Cyber Relics",
    rarity: "epic",
    grade: "PSA 10 GEM",
    fmvUsdc: 0.32,
    edition: "ED-6",
    tagline: "Compresses entire collection manifests into erasure-coded light.",
    artworkId: "relic-hypercore",
    poolCopies: 2,
  },
  // Mythic: 2 copies (avg $0.5500)
  {
    id: "spark-m1",
    machineId: "spark",
    name: "First Spark Genesis",
    set: "Arc Cyber Relics",
    rarity: "mythic",
    grade: "PSA 10 GEM",
    fmvUsdc: 0.45,
    edition: "1/2 CHASE",
    tagline: "Founding spark of the Arc × Walrus sealed machine series.",
    artworkId: "relic-genesis",
    poolCopies: 1,
  },
  {
    id: "spark-m2",
    machineId: "spark",
    name: "Crown of Sealpack Alpha",
    set: "Arc Cyber Relics",
    rarity: "mythic",
    grade: "BGS 10 BLACK",
    fmvUsdc: 0.65,
    edition: "1/2 CHASE",
    tagline: "Pure golden consensus crown — instant 90% USDC liquidity.",
    artworkId: "relic-crown",
    poolCopies: 1,
  },
];

const NOVA_CARDS: CardTemplate[] = [
  // Common: 54 copies (avg $0.1300)
  {
    id: "nova-c1",
    machineId: "nova",
    name: "Scout Frame MK-II",
    set: "Mecha Guardian Slabs",
    rarity: "common",
    grade: "PSA 9 MINT",
    fmvUsdc: 0.11,
    edition: "ED-54",
    tagline: "Agile perimeter sentinel scanning Sui & Arc block finality.",
    artworkId: "mecha-scout",
    poolCopies: 18,
  },
  {
    id: "nova-c2",
    machineId: "nova",
    name: "Circuit Striker V4",
    set: "Mecha Guardian Slabs",
    rarity: "common",
    grade: "CGC 9.5",
    fmvUsdc: 0.13,
    edition: "ED-54",
    tagline: "Armored micro-executor hardened against replay exploits.",
    artworkId: "mecha-striker",
    poolCopies: 18,
  },
  {
    id: "nova-c3",
    machineId: "nova",
    name: "Aegis Drone Unit-7",
    set: "Mecha Guardian Slabs",
    rarity: "common",
    grade: "PSA 9 MINT",
    fmvUsdc: 0.15,
    edition: "ED-54",
    tagline: "Autonomous drone patrolling sealed Walrus vault sectors.",
    artworkId: "mecha-drone",
    poolCopies: 18,
  },
  // Uncommon: 25 copies (avg $0.2200)
  {
    id: "nova-u1",
    machineId: "nova",
    name: "Tusk Interceptor",
    set: "Mecha Guardian Slabs",
    rarity: "uncommon",
    grade: "PSA 10 GEM",
    fmvUsdc: 0.18,
    edition: "ED-25",
    tagline: "Walrus-inspired orbital interceptor with twin hash blades.",
    artworkId: "mecha-tusk",
    poolCopies: 8,
  },
  {
    id: "nova-u2",
    machineId: "nova",
    name: "arc-99 Vanguard",
    set: "Mecha Guardian Slabs",
    rarity: "uncommon",
    grade: "CGC 10 GEM",
    fmvUsdc: 0.22,
    edition: "ED-25",
    tagline: "Liquid-metal guardian carrying live USDC reserve shields.",
    artworkId: "mecha-vanguard",
    poolCopies: 9,
  },
  {
    id: "nova-u3",
    machineId: "nova",
    name: "Prism Lancer EX",
    set: "Mecha Guardian Slabs",
    rarity: "uncommon",
    grade: "PSA 10 GEM",
    fmvUsdc: 0.26,
    edition: "ED-25",
    tagline: "High-speed mech calibrated for Turbo Pack unsealing.",
    artworkId: "mecha-lancer",
    poolCopies: 8,
  },
  // Rare: 13 copies (avg $0.3750)
  {
    id: "nova-r1",
    machineId: "nova",
    name: "Cobalt Titan Zero",
    set: "Mecha Guardian Slabs",
    rarity: "rare",
    grade: "BGS 9.5 GEM",
    fmvUsdc: 0.3,
    edition: "ED-13",
    tagline: "Heavy foundry mech powered by deterministic entropy reactors.",
    artworkId: "mecha-titan",
    poolCopies: 4,
  },
  {
    id: "nova-r2",
    machineId: "nova",
    name: "SentinelPrime RX",
    set: "Mecha Guardian Slabs",
    rarity: "rare",
    grade: "PSA 10 GEM",
    fmvUsdc: 0.375,
    edition: "ED-13",
    tagline: "Enforces zero-trust cryptographic verification across realms.",
    artworkId: "mecha-prime",
    poolCopies: 5,
  },
  {
    id: "nova-r3",
    machineId: "nova",
    name: "Sui-Blade Valkyrie",
    set: "Mecha Guardian Slabs",
    rarity: "rare",
    grade: "CGC 10 PRISTINE",
    fmvUsdc: 0.45,
    edition: "ED-13",
    tagline: "Twin-winged validator frame slashing through latency barriers.",
    artworkId: "mecha-valkyrie",
    poolCopies: 4,
  },
  // Epic: 6 copies (avg $0.7500)
  {
    id: "nova-e1",
    machineId: "nova",
    name: "Nova Paladin Astral",
    set: "Mecha Guardian Slabs",
    rarity: "epic",
    grade: "CGC 10 PRISTINE",
    fmvUsdc: 0.6,
    edition: "ED-6",
    tagline: "Astral knight clad in Violet Seal threshold armor.",
    artworkId: "mecha-paladin",
    poolCopies: 2,
  },
  {
    id: "nova-e2",
    machineId: "nova",
    name: "Cipher Colossus X",
    set: "Mecha Guardian Slabs",
    rarity: "epic",
    grade: "BGS 10 BLACK",
    fmvUsdc: 0.75,
    edition: "ED-6",
    tagline: "Towering siege unit guarding 100-slot Merkle commitments.",
    artworkId: "mecha-colossus",
    poolCopies: 2,
  },
  {
    id: "nova-e3",
    machineId: "nova",
    name: "EclipseSeraph 00",
    set: "Mecha Guardian Slabs",
    rarity: "epic",
    grade: "PSA 10 GEM",
    fmvUsdc: 0.9,
    edition: "ED-6",
    tagline: "Forged in dark titanium for apex collector chases.",
    artworkId: "mecha-seraph",
    poolCopies: 2,
  },
  // Mythic: 2 copies (avg $2.0000)
  {
    id: "nova-m1",
    machineId: "nova",
    name: "Hyperion Nova Rex",
    set: "Mecha Guardian Slabs",
    rarity: "mythic",
    grade: "PSA 10 GEM",
    fmvUsdc: 1.5,
    edition: "1/2 CHASE",
    tagline: "Gold-anodized apex mech commanding 6x pack face value.",
    artworkId: "mecha-hyperion",
    poolCopies: 1,
  },
  {
    id: "nova-m2",
    machineId: "nova",
    name: "Omega Walrus Emperor",
    set: "Mecha Guardian Slabs",
    rarity: "mythic",
    grade: "BGS 10 BLACK",
    fmvUsdc: 2.5,
    edition: "1/2 CHASE",
    tagline: "The $2.50 Black-Label Emperor — 10x chase hit of Nova.",
    artworkId: "mecha-emperor",
    poolCopies: 1,
  },
];

const SOVEREIGN_CARDS: CardTemplate[] = [
  // Common: 56 copies (avg $0.2500)
  {
    id: "sov-c1",
    machineId: "sovereign",
    name: "Foundry Marble Slab",
    set: "Mythic Walrus & Arc Grails",
    rarity: "common",
    grade: "PSA 9 MINT",
    fmvUsdc: 0.2,
    edition: "ED-56",
    tagline: "Polished basalt proof tablet etched at Arc Genesis.",
    artworkId: "grail-tablet",
    poolCopies: 14,
  },
  {
    id: "sov-c2",
    machineId: "sovereign",
    name: "Sealkeeper Astrolabe",
    set: "Mythic Walrus & Arc Grails",
    rarity: "common",
    grade: "CGC 9.5",
    fmvUsdc: 0.25,
    edition: "ED-56",
    tagline: "Aligns Sui epoch beacons with Arc settlement finality.",
    artworkId: "grail-astrolabe",
    poolCopies: 14,
  },
  {
    id: "sov-c3",
    machineId: "sovereign",
    name: "Silver Tusk Medallion",
    set: "Mythic Walrus & Arc Grails",
    rarity: "common",
    grade: "PSA 9 MINT",
    fmvUsdc: 0.25,
    edition: "ED-56",
    tagline: "Struck in proof alloy by the Walrus Storage Guild.",
    artworkId: "grail-medallion",
    poolCopies: 14,
  },
  {
    id: "sov-c4",
    machineId: "sovereign",
    name: "Circle Reserve Signet",
    set: "Mythic Walrus & Arc Grails",
    rarity: "common",
    grade: "BGS 9.5",
    fmvUsdc: 0.3,
    edition: "ED-56",
    tagline: "Ceremonial USDC treasury signet granting 92% buyback rights.",
    artworkId: "grail-signet",
    poolCopies: 14,
  },
  // Uncommon: 25 copies (avg $0.4400)
  {
    id: "sov-u1",
    machineId: "sovereign",
    name: "Emerald Codex Leaf",
    set: "Mythic Walrus & Arc Grails",
    rarity: "uncommon",
    grade: "PSA 10 GEM",
    fmvUsdc: 0.36,
    edition: "ED-25",
    tagline: "Illuminated cryptographic page pinned forever to Walrus.",
    artworkId: "grail-codex",
    poolCopies: 8,
  },
  {
    id: "sov-u2",
    machineId: "sovereign",
    name: "Morse Cryptex Vial",
    set: "Mythic Walrus & Arc Grails",
    rarity: "uncommon",
    grade: "CGC 10 GEM",
    fmvUsdc: 0.44,
    edition: "ED-25",
    tagline: "Holds sealed threshold entropy until USDC triggers reveal.",
    artworkId: "grail-vial",
    poolCopies: 9,
  },
  {
    id: "sov-u3",
    machineId: "sovereign",
    name: "Jade Validator Halo",
    set: "Mythic Walrus & Arc Grails",
    rarity: "uncommon",
    grade: "PSA 10 GEM",
    fmvUsdc: 0.52,
    edition: "ED-25",
    tagline: "Radiates zero-knowledge assurance over sovereign decks.",
    artworkId: "grail-halo",
    poolCopies: 8,
  },
  // Rare: 12 copies (avg $0.8500)
  {
    id: "sov-r1",
    machineId: "sovereign",
    name: "Sapphire Treasury Chalice",
    set: "Mythic Walrus & Arc Grails",
    rarity: "rare",
    grade: "BGS 9.5 GEM",
    fmvUsdc: 0.7,
    edition: "ED-12",
    tagline: "Vessel symbolizing instant on-chain liquidity parity.",
    artworkId: "grail-chalice",
    poolCopies: 4,
  },
  {
    id: "sov-r2",
    machineId: "sovereign",
    name: "Azure Leviathan Compass",
    set: "Mythic Walrus & Arc Grails",
    rarity: "rare",
    grade: "PSA 10 GEM",
    fmvUsdc: 0.85,
    edition: "ED-12",
    tagline: "Points across Sui & EVM domains without bridging friction.",
    artworkId: "grail-compass",
    poolCopies: 4,
  },
  {
    id: "sov-r3",
    machineId: "sovereign",
    name: "Astral Block Monolith",
    set: "Mythic Walrus & Arc Grails",
    rarity: "rare",
    grade: "CGC 10 PRISTINE",
    fmvUsdc: 1.0,
    edition: "ED-12",
    tagline: "Crystallized block header locking irrevocable collector lineage.",
    artworkId: "grail-monolith",
    poolCopies: 4,
  },
  // Epic: 6 copies (avg $1.8000)
  {
    id: "sov-e1",
    machineId: "sovereign",
    name: "Violet Sovereign Diadem",
    set: "Mythic Walrus & Arc Grails",
    rarity: "epic",
    grade: "CGC 10 PRISTINE",
    fmvUsdc: 1.4,
    edition: "ED-6",
    tagline: "Imperial crown forged from amethyst erasure shards.",
    artworkId: "grail-diadem",
    poolCopies: 2,
  },
  {
    id: "sov-e2",
    machineId: "sovereign",
    name: "Chronos Merkle Scepter",
    set: "Mythic Walrus & Arc Grails",
    rarity: "epic",
    grade: "BGS 10 BLACK",
    fmvUsdc: 1.8,
    edition: "ED-6",
    tagline: "Binds 100 pre-sealed fates into one unforgeable root.",
    artworkId: "grail-scepter",
    poolCopies: 2,
  },
  {
    id: "sov-e3",
    machineId: "sovereign",
    name: "Celestial Seal Ark",
    set: "Mythic Walrus & Arc Grails",
    rarity: "epic",
    grade: "PSA 10 GEM",
    fmvUsdc: 2.2,
    edition: "ED-6",
    tagline: "Sacred reliquary carrying threshold decryption sovereignty.",
    artworkId: "grail-ark",
    poolCopies: 2,
  },
  // Mythic: 1 copy (FMV $5.0000)
  {
    id: "sov-m1",
    machineId: "sovereign",
    name: "The Sovereign Arc × Walrus 1/1 Grail",
    set: "Mythic Walrus & Arc Grails",
    rarity: "mythic",
    grade: "BGS 10 BLACK LABEL",
    fmvUsdc: 5.0,
    edition: "1/1 IMMORTAL GRAIL",
    tagline: "The apex 1-of-1 Sovereign Grail — 10x pack value backed by $4.60 USDC instant buyback.",
    artworkId: "grail-immortal",
    poolCopies: 1,
  },
];

export const MACHINES: MachineConfig[] = [
  {
    id: "spark",
    onchainMachineId: 0,
    collectionId: "spark",
    name: "Spark Pack",
    subtitle: "Entry Collector · Low Volatility",
    theme: "Arc Cyber Relics",
    category: "cyber-relics",
    categoryLabel: "Cyber Relics",
    status: "ACTIVE",
    sortOrder: 1,
    maxBatches: null,
    packPriceUsdc: 0.1,
    buybackRate: 0.9,
    totalSlots: 100,
    accentHex: "#10b981",
    foilGradient: "linear-gradient(135deg, #0b2924 0%, #10b981 48%, #064e3b 100%)",
    packArtUrl: "/packs/spark.jpg",
    rarities: [
      { rarity: "common", label: "Common", color: "#94a3b8", slotsPerPool: 52, minFmv: 0.05, maxFmv: 0.07, avgFmv: 0.06 },
      { rarity: "uncommon", label: "Uncommon", color: "#10b981", slotsPerPool: 26, minFmv: 0.08, maxFmv: 0.11, avgFmv: 0.095 },
      { rarity: "rare", label: "Rare", color: "#3b82f6", slotsPerPool: 14, minFmv: 0.12, maxFmv: 0.18, avgFmv: 0.15 },
      { rarity: "epic", label: "Epic", color: "#a855f7", slotsPerPool: 6, minFmv: 0.22, maxFmv: 0.32, avgFmv: 0.27 },
      { rarity: "mythic", label: "Mythic Chase", color: "#f59e0b", slotsPerPool: 2, minFmv: 0.45, maxFmv: 0.65, avgFmv: 0.55 },
    ],
    cards: SPARK_CARDS,
  },
  {
    id: "nova",
    onchainMachineId: 1,
    collectionId: "nova",
    name: "Nova Pack",
    subtitle: "Balanced Chase · Up to 10x",
    theme: "Mecha Guardian Slabs",
    category: "mecha",
    categoryLabel: "Mecha Guardians",
    status: "ACTIVE",
    sortOrder: 2,
    maxBatches: null,
    packPriceUsdc: 0.25,
    buybackRate: 0.9,
    totalSlots: 100,
    accentHex: "#3b82f6",
    foilGradient: "linear-gradient(135deg, #0f172a 0%, #3b82f6 50%, #4338ca 100%)",
    packArtUrl: "/packs/nova.jpg",
    rarities: [
      { rarity: "common", label: "Common", color: "#94a3b8", slotsPerPool: 54, minFmv: 0.11, maxFmv: 0.15, avgFmv: 0.13 },
      { rarity: "uncommon", label: "Uncommon", color: "#10b981", slotsPerPool: 25, minFmv: 0.18, maxFmv: 0.26, avgFmv: 0.22 },
      { rarity: "rare", label: "Rare", color: "#3b82f6", slotsPerPool: 13, minFmv: 0.3, maxFmv: 0.45, avgFmv: 0.375 },
      { rarity: "epic", label: "Epic", color: "#a855f7", slotsPerPool: 6, minFmv: 0.6, maxFmv: 0.9, avgFmv: 0.75 },
      { rarity: "mythic", label: "Mythic Chase", color: "#f59e0b", slotsPerPool: 2, minFmv: 1.5, maxFmv: 2.5, avgFmv: 2.0 },
    ],
    cards: NOVA_CARDS,
  },
  {
    id: "sovereign",
    onchainMachineId: 2,
    collectionId: "sovereign",
    name: "Sovereign Grail",
    subtitle: "High Volatility · 1/1 Black Label",
    theme: "Mythic Walrus & Arc Grails",
    category: "grails",
    categoryLabel: "Mythic Grails",
    status: "ACTIVE",
    sortOrder: 3,
    maxBatches: null,
    packPriceUsdc: 0.5,
    buybackRate: 0.92,
    totalSlots: 100,
    accentHex: "#f59e0b",
    foilGradient: "linear-gradient(135deg, #271705 0%, #f59e0b 48%, #7c2d12 100%)",
    packArtUrl: "/packs/sovereign.jpg",
    rarities: [
      { rarity: "common", label: "Common", color: "#94a3b8", slotsPerPool: 56, minFmv: 0.2, maxFmv: 0.3, avgFmv: 0.25 },
      { rarity: "uncommon", label: "Uncommon", color: "#10b981", slotsPerPool: 25, minFmv: 0.36, maxFmv: 0.52, avgFmv: 0.44 },
      { rarity: "rare", label: "Rare", color: "#3b82f6", slotsPerPool: 12, minFmv: 0.7, maxFmv: 1.0, avgFmv: 0.85 },
      { rarity: "epic", label: "Epic", color: "#a855f7", slotsPerPool: 6, minFmv: 1.4, maxFmv: 2.2, avgFmv: 1.8 },
      { rarity: "mythic", label: "Mythic Grail", color: "#f59e0b", slotsPerPool: 1, minFmv: 4.5, maxFmv: 5.5, avgFmv: 5.0 },
    ],
    cards: SOVEREIGN_CARDS,
  },
];

export const MACHINE_MAP: Record<MachineId, MachineConfig> = {
  spark: MACHINES[0],
  nova: MACHINES[1],
  sovereign: MACHINES[2],
};

export interface CollectionMeta {
  collectionId: string;
  name: string;
  subtitle: string;
  category: string;
  categoryLabel: string;
  description?: string;
  bannerUrl?: string | null;
  status: CatalogStatus;
  combatFaction: CoreMachineId;
  countsTowardSetMilestones: boolean;
  countsTowardCollectionScore: boolean;
  totalCards: number;
  sortOrder: number;
}

export const DAILY_CAPSULE_CARDS: CardTemplate[] = [
  // Common (weight 82%)
  {
    id: "daily-c1",
    machineId: "daily_capsule",
    name: "Dawn Spark Shard",
    set: "Daily Capsule · Check-In",
    rarity: "common",
    grade: "SPG 9 MINT",
    fmvUsdc: 0,
    edition: "DAILY POOL · 0 USDC",
    tagline: "Collectible check-in shard forged each UTC daybreak.",
    artworkId: "daily-spark-shard",
    poolCopies: 22,
  },
  {
    id: "daily-c2",
    machineId: "daily_capsule",
    name: "Walrus Tidal Pebble",
    set: "Daily Capsule · Check-In",
    rarity: "common",
    grade: "SPG 9 MINT",
    fmvUsdc: 0,
    edition: "DAILY POOL · 0 USDC",
    tagline: "Smooth drift-stone etched with a daily availability sigil.",
    artworkId: "daily-walrus-pebble",
    poolCopies: 22,
  },
  {
    id: "daily-c3",
    machineId: "daily_capsule",
    name: "Arc Conduit Token",
    set: "Daily Capsule · Check-In",
    rarity: "common",
    grade: "SPG 9.5",
    fmvUsdc: 0,
    edition: "DAILY POOL · 0 USDC",
    tagline: "Non-redeemable collector token celebrating daily check-ins.",
    artworkId: "daily-arc-token",
    poolCopies: 20,
  },
  {
    id: "daily-c4",
    machineId: "daily_capsule",
    name: "Nightwatch Cipher Tag",
    set: "Daily Capsule · Check-In",
    rarity: "common",
    grade: "SPG 9.5",
    fmvUsdc: 0,
    edition: "DAILY POOL · 0 USDC",
    tagline: "Numbered dog-tag worn by habitual vault visitors.",
    artworkId: "daily-cipher-tag",
    poolCopies: 18,
  },
  // Uncommon (weight 14%)
  {
    id: "daily-u1",
    machineId: "daily_capsule",
    name: "Sunburst Prism Key",
    set: "Daily Capsule · Check-In",
    rarity: "uncommon",
    grade: "SPG 10 GEM",
    fmvUsdc: 0,
    edition: "DAILY POOL · 0 USDC",
    tagline: "Prismatic passkey reserved for dedicated daily streak holders.",
    artworkId: "daily-prism-key",
    poolCopies: 8,
  },
  {
    id: "daily-u2",
    machineId: "daily_capsule",
    name: "Scout Mecha Emblem",
    set: "Daily Capsule · Check-In",
    rarity: "uncommon",
    grade: "SPG 10 GEM",
    fmvUsdc: 0,
    edition: "DAILY POOL · 0 USDC",
    tagline: "Reconnaissance badge worn by frontline collector squads.",
    artworkId: "daily-mecha-emblem",
    poolCopies: 6,
  },
  // Rare (weight 3%)
  {
    id: "daily-r1",
    machineId: "daily_capsule",
    name: "Solstice Aurora Crest",
    set: "Daily Capsule · Check-In",
    rarity: "rare",
    grade: "SPG 10 GEM",
    fmvUsdc: 0,
    edition: "DAILY RARE · 0 USDC",
    tagline: "Iridescent aurora crest pulled exclusively from Daily Capsules.",
    artworkId: "daily-aurora-crest",
    poolCopies: 3,
  },
  // Epic (weight 1%) — strictly zero Mythic and zero USDC buyback value
  {
    id: "daily-e1",
    machineId: "daily_capsule",
    name: "Eternal Streak Chronicle",
    set: "Daily Capsule · Check-In",
    rarity: "epic",
    grade: "SPG 10 PRISTINE",
    fmvUsdc: 0,
    edition: "DAILY CHASE · 0 USDC",
    tagline: "Rare heirloom of unbroken devotion; prized in public showcases.",
    artworkId: "daily-chronicle-seal",
    poolCopies: 1,
  },
];

export const VAULT_GRAIL_CARDS: Array<Omit<CardTemplate, "machineId" | "poolCopies">> = [
  {
    id: "vault-kraken-1",
    name: "Abyssal Walrus Sovereign 1/1",
    set: "Crowd-Funded Grail Crate",
    rarity: "mythic",
    grade: "BGS 10 BLACK LABEL",
    fmvUsdc: 5.0,
    edition: "1/1 VAULT GRAIL",
    tagline: "Locked inside Seal rev 0 until community Arc USDC reaches 100%.",
    artworkId: "grail-immortal",
  },
  {
    id: "vault-arc-crown-2",
    name: "Arc Genesis Treasury Crown",
    set: "Crowd-Funded Grail Crate",
    rarity: "mythic",
    grade: "PSA 10 GEM MINT",
    fmvUsdc: 4.0,
    edition: "1/1 VAULT GRAIL",
    tagline: "Revealed irreversibly on Walrus rev 1 upon hitting 100% community goal.",
    artworkId: "relic-crown",
  },
  {
    id: "vault-emperor-3",
    name: "Obsidian Mecha Emperor 1/1",
    set: "Crowd-Funded Grail Crate",
    rarity: "mythic",
    grade: "CGC 10 PRISTINE",
    fmvUsdc: 3.5,
    edition: "1/1 VAULT GRAIL",
    tagline: "Apex cybernetic guardian sealed for collective Arc pool contributors.",
    artworkId: "mecha-emperor",
  },
  {
    id: "vault-hyperion-4",
    name: "Hyperion Aegis Prime 1/1",
    set: "Crowd-Funded Grail Crate",
    rarity: "mythic",
    grade: "PSA 10 GEM MINT",
    fmvUsdc: 3.0,
    edition: "1/1 VAULT GRAIL",
    tagline: "Solar vanguard slab decrypted only when community vault funding closes.",
    artworkId: "mecha-hyperion",
  },
  {
    id: "vault-ark-5",
    name: "Celestial Threshold Ark 1/1",
    set: "Crowd-Funded Grail Crate",
    rarity: "mythic",
    grade: "BGS 10 BLACK LABEL",
    fmvUsdc: 2.5,
    edition: "1/1 VAULT GRAIL",
    tagline: "Threshold-encrypted reliquary anchored on Walrus & Arc.",
    artworkId: "grail-ark",
  },
  {
    id: "vault-genesis-6",
    name: "Genesis Seal Singularity 1/1",
    set: "Crowd-Funded Grail Crate",
    rarity: "mythic",
    grade: "CGC 10 PRISTINE",
    fmvUsdc: 2.0,
    edition: "1/1 VAULT GRAIL",
    tagline: "Pure cryptographic relic minted 1-of-1 for the Grail Vault draw.",
    artworkId: "relic-genesis",
  },
];

/**
 * Ensures Grail Vault funding target strictly exceeds both FMV and 90% buyback payout
 * so no user or consortium can execute risk-free treasury arbitrage.
 */
export function computeVaultTargetUsdc(fmvUsdc: number): number {
  return Math.ceil(fmvUsdc * 1.12 * 4) / 4;
}

export const P0_COLLECTIONS: CollectionMeta[] = [
  {
    collectionId: "spark",
    name: "Spark · Cyber Relics",
    subtitle: "Entry Collector · 15 Relics",
    category: "cyber-relics",
    categoryLabel: "Cyber Relics",
    status: "ACTIVE",
    combatFaction: "spark",
    countsTowardSetMilestones: true,
    countsTowardCollectionScore: true,
    totalCards: MACHINES[0].cards.length,
    sortOrder: 1,
  },
  {
    collectionId: "nova",
    name: "Nova · Mecha Guardians",
    subtitle: "Balanced Chase · 14 Mechas",
    category: "mecha",
    categoryLabel: "Mecha Guardians",
    status: "ACTIVE",
    combatFaction: "nova",
    countsTowardSetMilestones: true,
    countsTowardCollectionScore: true,
    totalCards: MACHINES[1].cards.length,
    sortOrder: 2,
  },
  {
    collectionId: "sovereign",
    name: "Sovereign · Grails",
    subtitle: "High Volatility · 14 Grails",
    category: "grails",
    categoryLabel: "Mythic Grails",
    status: "ACTIVE",
    combatFaction: "sovereign",
    countsTowardSetMilestones: true,
    countsTowardCollectionScore: true,
    totalCards: MACHINES[2].cards.length,
    sortOrder: 3,
  },
  {
    collectionId: "grail_vault",
    name: "Grail Vault · Crowd Crate",
    subtitle: "1/1 Community Vault Grails",
    category: "vault",
    categoryLabel: "Grail Vault",
    status: "ACTIVE",
    combatFaction: "sovereign",
    countsTowardSetMilestones: false,
    countsTowardCollectionScore: true,
    totalCards: VAULT_GRAIL_CARDS.length,
    sortOrder: 4,
  },
  {
    collectionId: "daily_capsule",
    name: "Daily Capsule · Free Check-In",
    subtitle: "Collectible-Only Daily Relics · 0 USDC Buyback",
    category: "daily",
    categoryLabel: "Daily Check-In",
    status: "ACTIVE",
    combatFaction: "spark",
    countsTowardSetMilestones: false,
    countsTowardCollectionScore: false,
    totalCards: DAILY_CAPSULE_CARDS.length,
    sortOrder: 5,
  },
];

export interface CollectionCardSeedRow {
  cardDefinitionId: string;
  collectionId: string;
  name: string;
  setName: string;
  rarity: RarityTier;
  grade: string;
  fmvUsdc: number;
  edition: string;
  tagline: string;
  artworkId: string;
  imageUrl?: string | null;
  combatFaction?: CoreMachineId | null;
  metadata?: Record<string, unknown>;
  poolCopies: number;
  sortOrder: number;
}

export const ARTWORK_ID_TO_WEBP_PATH: Record<string, string> = {
  // Spark — Arc Cyber Relics
  "relic-relay": "/cards/spark-common-relay.webp",
  "relic-chip": "/cards/spark-common-relay.webp",
  "relic-cell": "/cards/spark-common-cell.webp",
  "relic-sigil": "/cards/spark-common-cell.webp",
  "relic-key": "/cards/spark-uncommon-turbine.webp",
  "relic-prism": "/cards/spark-uncommon-turbine.webp",
  "relic-turbine": "/cards/spark-uncommon-turbine.webp",
  "relic-mirror": "/cards/spark-rare-engine.webp",
  "relic-beacon": "/cards/spark-rare-engine.webp",
  "relic-engine": "/cards/spark-rare-engine.webp",
  "relic-amethyst": "/cards/spark-epic-hypercore.webp",
  "relic-matrix": "/cards/spark-epic-matrix.webp",
  "relic-hypercore": "/cards/spark-epic-hypercore.webp",
  "relic-genesis": "/cards/spark-mythic-genesis.webp",
  "relic-crown": "/cards/spark-mythic-crown.webp",

  // Nova — Mecha Guardian Slabs
  "mecha-scout": "/cards/nova-common-scout.webp",
  "mecha-striker": "/cards/nova-common-scout.webp",
  "mecha-drone": "/cards/nova-common-scout.webp",
  "mecha-tusk": "/cards/nova-uncommon-lancer.webp",
  "mecha-vanguard": "/cards/nova-uncommon-lancer.webp",
  "mecha-lancer": "/cards/nova-uncommon-lancer.webp",
  "mecha-titan": "/cards/nova-rare-valkyrie.webp",
  "mecha-prime": "/cards/nova-rare-valkyrie.webp",
  "mecha-valkyrie": "/cards/nova-rare-valkyrie.webp",
  "mecha-paladin": "/cards/nova-epic-colossus.webp",
  "mecha-colossus": "/cards/nova-epic-colossus.webp",
  "mecha-seraph": "/cards/nova-epic-colossus.webp",
  "mecha-hyperion": "/cards/nova-mythic-hyperion.webp",
  "mecha-emperor": "/cards/nova-mythic-emperor.webp",

  // Sovereign — Mythic Walrus & Arc Grails
  "grail-tablet": "/cards/sov-common-astrolabe.webp",
  "grail-astrolabe": "/cards/sov-common-astrolabe.webp",
  "grail-medallion": "/cards/sov-common-medallion.webp",
  "grail-signet": "/cards/sov-common-medallion.webp",
  "grail-codex": "/cards/sov-uncommon-codex.webp",
  "grail-vial": "/cards/sov-uncommon-codex.webp",
  "grail-halo": "/cards/sov-uncommon-codex.webp",
  "grail-chalice": "/cards/sov-rare-chalice.webp",
  "grail-compass": "/cards/sov-rare-chalice.webp",
  "grail-monolith": "/cards/sov-rare-chalice.webp",
  "grail-diadem": "/cards/sov-epic-scepter.webp",
  "grail-scepter": "/cards/sov-epic-scepter.webp",
  "grail-ark": "/cards/sov-epic-scepter.webp",
  "grail-immortal": "/cards/sov-mythic-immortal.webp",

  // Daily Capsule — Collectible-Only Check-In Relics
  "daily-spark-shard": "/cards/spark-common-cell.webp",
  "daily-walrus-pebble": "/cards/spark-common-relay.webp",
  "daily-arc-token": "/cards/sov-common-medallion.webp",
  "daily-cipher-tag": "/cards/nova-common-scout.webp",
  "daily-prism-key": "/cards/spark-uncommon-turbine.webp",
  "daily-mecha-emblem": "/cards/nova-uncommon-lancer.webp",
  "daily-aurora-crest": "/cards/spark-rare-engine.webp",
  "daily-chronicle-seal": "/cards/sov-epic-scepter.webp",
};

export function resolveDefaultArtworkWebpPath(artworkId: string): string {
  const mapped = ARTWORK_ID_TO_WEBP_PATH[artworkId];
  if (mapped) return mapped;
  if (artworkId.startsWith("mecha-")) return "/cards/nova-rare-valkyrie.webp";
  if (artworkId.startsWith("grail-")) return "/cards/sov-rare-chalice.webp";
  return "/cards/spark-rare-engine.webp";
}

export function getAllCollectionCardSeeds(): CollectionCardSeedRow[] {
  const rows: CollectionCardSeedRow[] = [];
  for (const m of MACHINES) {
    m.cards.forEach((c, idx) => {
      rows.push({
        cardDefinitionId: c.id,
        collectionId: m.id,
        name: c.name,
        setName: c.set,
        rarity: c.rarity,
        grade: c.grade,
        fmvUsdc: c.fmvUsdc,
        edition: c.edition,
        tagline: c.tagline,
        artworkId: c.artworkId,
        imageUrl: c.imageUrl ?? null,
        poolCopies: c.poolCopies,
        sortOrder: idx + 1,
      });
    });
  }
  VAULT_GRAIL_CARDS.forEach((c, idx) => {
    rows.push({
      cardDefinitionId: c.id,
      collectionId: "grail_vault",
      name: c.name,
      setName: c.set,
      rarity: c.rarity,
      grade: c.grade,
      fmvUsdc: c.fmvUsdc,
      edition: c.edition,
      tagline: c.tagline,
      artworkId: c.artworkId,
      imageUrl: c.imageUrl ?? null,
      poolCopies: 1,
      sortOrder: idx + 1,
    });
  });
  DAILY_CAPSULE_CARDS.forEach((c, idx) => {
    rows.push({
      cardDefinitionId: c.id,
      collectionId: "daily_capsule",
      name: c.name,
      setName: c.set,
      rarity: c.rarity,
      grade: c.grade,
      fmvUsdc: c.fmvUsdc,
      edition: c.edition,
      tagline: c.tagline,
      artworkId: c.artworkId,
      imageUrl: c.imageUrl ?? null,
      poolCopies: c.poolCopies,
      sortOrder: idx + 1,
    });
  });
  return rows;
}
