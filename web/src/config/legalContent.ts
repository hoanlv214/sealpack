export type LegalDocId = "terms" | "privacy";

/**
 * Customize these entity and contact fields before Mainnet launch.
 * All legal documents and footer/contact blocks read directly from LEGAL_META.
 */
export const LEGAL_META = {
  brandName: "SealPack",
  // Placeholder operator entity name — update to your registered legal entity before Mainnet
  operatorName: "SealPack Labs",
  websiteUrl: "https://sealpack.vercel.app",
  // Placeholder contact emails — update to monitored inboxes before Mainnet
  legalEmail: "legal@sealpack.app",
  privacyEmail: "privacy@sealpack.app",
  // Placeholder governing jurisdiction — update to match your operating entity
  governingJurisdiction: "the State of Delaware, United States",
  arbitrationVenue: "binding individual arbitration (JAMS Streamlined Arbitration Rules or equivalent)",
  effectiveDate: "December 11, 2026",
  version: "v1.1",
} as const;

export interface LegalCallout {
  tone: "warning" | "info" | "lime";
  title: string;
  body: string;
}

export interface LegalTable {
  headers: string[];
  rows: string[][];
}

export interface LegalSection {
  id: string;
  number: string;
  title: string;
  paragraphs: string[];
  bullets?: string[];
  table?: LegalTable;
  callout?: LegalCallout;
}

export interface LegalDocumentSpec {
  id: LegalDocId;
  title: string;
  shortTitle: string;
  subtitle: string;
  effectiveDate: string;
  version: string;
  introNotice: string;
  sections: LegalSection[];
}

export const TERMS_OF_USE_DOC: LegalDocumentSpec = {
  id: "terms",
  title: "Terms of Use",
  shortTitle: "Terms of Use",
  subtitle:
    "Governing access to the SealPack interface, pre-sealed gacha packs, instant USDC buybacks, Pack Battles, 3-Slab Deck Duel, Grail Vault, P2P Exchange, and digital ERC-721 slabs.",
  effectiveDate: LEGAL_META.effectiveDate,
  version: LEGAL_META.version,
  introNotice:
    "Please read these Terms of Use carefully. They contain a binding individual arbitration clause and a class action waiver (Section 14) that affect your legal rights. By connecting a wallet, redeeming a Promo Pass, or interacting with SealPack, you agree to be bound by these Terms.",
  sections: [
    {
      id: "acceptance-testnet",
      number: "1",
      title: "Acceptance of Terms & Testnet Status",
      paragraphs: [
        `These Terms of Use ("Terms") form a binding agreement between you ("Collector", "you") and ${LEGAL_META.operatorName} ("SealPack", "we", "us") governing your access to ${LEGAL_META.websiteUrl}, its web interface, APIs, smart contract integrations, and related tools (collectively, the "Platform").`,
        "SealPack currently operates primarily on Arc Testnet (Chain ID 5042002) with Walrus decentralized commitment storage via Morse. Testnet USDC, testnet ERC-721 slabs, Daily Free Capsules, Promo Pass pulls, and Sponsored Demo credits are provided strictly for testing, demonstration, and entertainment purposes and carry no guaranteed real-world monetary value.",
        "Arc Mainnet (Chain ID 5042) and Walrus Mainnet integrations remain gated behind security audits and explicit activation controls (SEALPACK_MAINNET_ENABLED). When Mainnet is enabled, any live USDC settlement or on-chain slab activity on Mainnet is subject to these Terms in full.",
      ],
      callout: {
        tone: "warning",
        title: "Testnet & Pre-Mainnet Notice",
        body: "Testnet assets, test USDC, and demo balances cannot be redeemed for fiat currency or Mainnet assets. SealPack may reset, upgrade, or deprecate Testnet deployments at any time without liability.",
      },
    },
    {
      id: "eligibility-jurisdictions",
      number: "2",
      title: "Eligibility & Restricted Jurisdictions",
      paragraphs: [
        "You may use SealPack only if you are at least 18 years old (or the age of legal majority in your jurisdiction, if higher) and have full legal capacity to enter into these Terms.",
        "Access to the Platform, paid pack openings, Pack Battles, Grail Vault contributions, or instant buybacks is prohibited where restricted by applicable law, including:",
      ],
      bullets: [
        "Individuals or entities located in, organized in, or ordinarily resident in jurisdictions subject to comprehensive trade sanctions (including OFAC, UN, EU, or UK sanctions lists) or listed on any restricted party list.",
        "Jurisdictions where randomized digital collectible packs, gacha mechanics, peer-to-peer skill/chance contests, or non-custodial crypto asset transfers are unlawful or require local licensing we do not hold.",
        "Any attempt to circumvent geographic, network, or compliance controls using VPNs, proxies, or false declarations is a material breach of these Terms.",
      ],
    },
    {
      id: "non-custodial-interface",
      number: "3",
      title: "Non-Custodial Interface, Wallets & Irreversible Transactions",
      paragraphs: [
        "SealPack is a software interface and settlement coordinator that interacts with public smart contracts (including SealPackVaultRouter and SealPackSlab) and decentralized Walrus/Sui storage via Morse. We are not a bank, broker-dealer, investment advisor, money transmitter, or custodian of your external wallet.",
        "To connect a wallet via Reown AppKit / Wagmi, you must control your own non-custodial cryptographic wallet. You are solely responsible for safeguarding your private keys, seed phrases, hardware devices, and approvals. SealPack cannot recover lost keys or reverse signed blockchain transactions.",
        "Certain off-chain features (such as P2P swaps, Gift claims, Daily Free Capsules, 3-Slab Deck Duel deck saving, Ghost defense consent, match play, buyback requests, and Public Showcase settings) require signing an EIP-191 off-chain authentication message to establish a time-limited session (up to 24 hours for wallet sessions, or 2 hours for Testnet-only Promo Pass sessions). These signatures do not move funds on their own, but authorize actions under your connected address. Promo Pass sessions are demo-only and cannot access real-wallet-gated modules such as Daily Free Capsules, Collector Showcase settings, or 3-Slab Deck Duel.",
      ],
    },
    {
      id: "provably-fair-packs",
      number: "4",
      title: "Provably Fair Pre-Sealed Gacha Packs & Live Odds",
      paragraphs: [
        "SealPack machines — including Spark ($0.10 USDC), Nova ($0.25 USDC), and Sovereign ($0.50 USDC) — operate as 100-slot pre-sealed pools. Before any slot in a batch is sold, the slot ordering is shuffled, salted, commitment-hashed (SHA-256), and Seal-encrypted on Walrus (rev 0).",
        "Upon verified payment on Arc via SealPackVaultRouter, a deterministic slot selection derived from on-chain settlement data reveals your card and publishes the reveal proof (rev 1). Live pack odds and expected value (EV) dynamically reflect remaining unpulled slots in the active pool.",
        "You may open single (1x) or multi-pack (3x, 5x) combos and optionally enable Turbo Auto-Buyback. Fair Market Value (FMV) figures displayed in the UI or by AI Pack Scout are reference estimates used for in-platform buyback and sorting only — they do not represent external market appraisals or guaranteed resale prices.",
      ],
      callout: {
        tone: "info",
        title: "No Guarantee of Profit or Specific Pulls",
        body: "Randomized pack openings involve inherent variance. You may receive cards with an FMV or buyback value significantly lower than the pack price paid. Never spend funds you cannot afford to lose.",
      },
    },
    {
      id: "economic-isolation",
      number: "5",
      title: "Economic Isolation: Real USDC vs. Collectible-Only & Soulbound Slabs",
      paragraphs: [
        "SealPack enforces fail-closed provenance tracking on every card instance (REAL_USDC, FREE_DAILY, SPONSORED_DEMO, HOUSE_BOT, and UNKNOWN_LEGACY). Only cards pulled through verified real USDC settlement (funding source REAL_USDC) are eligible for instant USDC buybacks.",
      ],
      table: {
        headers: ["Provenance / Mode", "How Acquired", "Buyback Eligible?", "Trade, ERC-721 & Modes"],
        rows: [
          [
            "REAL_USDC",
            "Paid Arc USDC settlement via SealPackVaultRouter (Packs, Grail Vault, Real Battles, Real Gift Packs)",
            "Yes (90%–92% FMV within 7 days, subject to liquidity & caps)",
            "Yes — P2P tradeable, ERC-721 withdrawable, Set Binder, Showcase & Deck Duel",
          ],
          [
            "Daily Free Capsule (FREE_DAILY)",
            "Free 00:00 UTC daily claim via off-chain server CSPRNG (real wallet auth required; not Walrus pre-sealed)",
            "No — strictly Soulbound",
            "No P2P trade, no ERC-721 mint/withdraw, excluded from Score v1 & Live Feed; eligible for Set Binder, Showcase & up to 3/3 in Deck Duel",
          ],
          [
            "Promo Pass",
            "Redeemable Testnet demo code (2h session; disabled on Mainnet)",
            "No — strictly Collectible-Only",
            "Demo session only; restricted from Daily Capsules, Showcase & Deck Duel",
          ],
          [
            "Sponsored Demo / House Bot / Legacy (UNKNOWN_LEGACY)",
            "Sponsored Testnet demo, House Bot battle fills, or unverified legacy pulls",
            "No — strictly Collectible-Only",
            "Excluded from real USDC liquidity and ranked Deck Duel decks",
          ],
        ],
      },
    },
    {
      id: "buyback-refunds",
      number: "6",
      title: "Instant Buyback Window, Liquidity Caps & Escrow Refunds",
      paragraphs: [
        "Eligible REAL_USDC cards carry a 7-day Instant Buyback option from the time of reveal at the machine's published rate (90% FMV for Spark and Nova; 92% FMV for Sovereign).",
        "Instant Buybacks require any backing SealPackVaultRouter escrow order to be settled on-chain first, draw strictly from uncommitted available Treasury liquidity (availableLiquidityUsdc6, never locked escrow), and enforce configurable single-transaction ($100 USDC default) and rolling 24-hour ($1,000 USDC default) payout safety caps. Executing an Instant Buyback automatically queues an on-chain burn of the underlying SealPackSlab ERC-721 token (BURN_ARC_ERC721) and settles USDC to your wallet.",
        "If an escrow order paid into SealPackVaultRouter cannot be fulfilled or times out before settlement, you may invoke the permissionless claimRefund function directly on the smart contract (available even if platform operations are paused) to recover your escrowed USDC.",
      ],
    },
    {
      id: "custodial-slabs",
      number: "7",
      title: "Digital ERC-721 Slabs, Vault Custody & Permanent Withdrawal",
      paragraphs: [
        "All SealPack slabs are purely digital collectibles represented on-chain by the SealPackSlab ERC-721 contract on Arc. SealPack does not hold, grade, insure, or ship physical trading cards or real-world goods.",
        "By default, newly revealed slabs are minted and held under SealPack's vault custody (WITHDRAWN = false) so you can execute Instant Buybacks, enter P2P Trades, earn Set Binder bonuses, and inspect proofs without extra gas overhead.",
        "You may permanently withdraw an eligible owned slab to your external Arc wallet at any time via safeWithdrawToWallet (transitioning status to WITHDRAW_PENDING -> WITHDRAWN). Once withdrawn to self-custody, the slab permanently leaves SealPack vault custody and can no longer be sold back via Instant Buyback or traded inside SealPack's escrow swap system.",
      ],
    },
    {
      id: "vault-battles-exchange",
      number: "8",
      title: "Grail Vault, Pack Battles, 3-Slab Deck Duel, Exchange & Progression",
      paragraphs: [
        "Platform game modes and social features operate under the following rules:",
      ],
      bullets: [
        "Crowd-Funded Grail Vault: Multiple collectors pool USDC contributions (starting from $0.05 USDC) toward a pre-sealed 1/1 Mythic crate. Real USDC vaults and Sponsored vaults are strictly isolated. When funding reaches 100%, Walrus unseals rev 1 and selects one winner weighted proportionally by verified contribution share.",
        "Pack Battles: Creators configure 1V1, 3P, or 4P duels under HIGHEST_FMV or LOWEST_FMV (Crazy Mode) rules. Winner-takes-all prizes award all battle pulls to the winning seat. Exact ties break sequentially by: (1) total FMV, (2) highest single-card FMV, and (3) deterministic SHA-256(battleSeed:tie) modulo tied seats. Lobby creators may optionally fill empty seats with House Bots (which produce collectible-only cards if a bot seat wins).",
        "3-Slab Deck Duel (deck_duel_v2): A zero-USDC asynchronous 3-lane collection-strategy duel using 3 distinct owned slabs within a 10★ star budget (FREE_DAILY permitted up to 3/3; SPONSORED_DEMO and HOUSE_BOT excluded). Duels use non-locking custody snapshots — slabs are never wagered, locked, or transferred. Modes include PRACTICE (Starter Loaner decks allowed; 0 XP, 0 Rating, 0 Mission progress), RANKED_BOT (deterministic House Bot capped at 1100 rating), and RANKED_PVP (async Ghost PvP against opted-in defenders, capped at 1 ranked match per challenger/defender pair per UTC day). Seasonal Challenger Rating (600–3000; 5 ranked rating-eligible duels/day cap) and Match XP (3 settled ranked duels/day cap) are tracked separately from Collection Score v1. Replay Consistency Verification (GET /api/duels/:duelId/verify) validates off-chain SHA-256 consistency between stored inputSnapshot, combatLog, outcome, tieBreakerUsed, and resultSha256 under deck_duel_v2 — it does not represent on-chain or Walrus immutable proof.",
        "P2P Trades & Gift Packs: P2P Trades support atomic swaps of 1 to 6 owned slabs at $0 platform fee; offered slabs lock in TRADE_PENDING escrow until accepted, cancelled, or expired. Sealed Gift Packs may be sent to recipient wallet addresses and include a 7-day sender refund window if unclaimed.",
        "Daily Free Capsules, Binder & Showcase: Daily Free Capsules reset at 00:00 UTC, require a real wallet session, and distribute FREE_DAILY slabs via off-chain server CSPRNG (not Walrus pre-sealed proofs) with zero USDC cost to award XP and streak cosmetics. FREE_DAILY slabs are strictly soulbound (zero USDC buyback, P2P trade, ERC-721 mint/withdraw, Score v1, or Live Feed leakage). Set Binder completion bonuses and Missions reward Score v1 and XP. Public Collector Showcase profiles (#/collector/:wallet) are private by default and opt-in.",
      ],
    },
    {
      id: "ai-pack-scout",
      number: "9",
      title: "AI Pack Scout Disclaimer",
      paragraphs: [
        "The AI Pack Scout feature uses Google Gemini with read-only analytical tools to summarize live pool odds, EV math, Hold-vs-Buyback comparisons, Grail Vault share calculations, and cryptographic pull proofs.",
        "AI Pack Scout outputs are informational only, may contain inaccuracies or outdated snapshots, and never constitute financial, investment, tax, or legal advice. You remain solely responsible for verifying on-chain data and making your own decisions.",
      ],
    },
    {
      id: "fees-taxes",
      number: "10",
      title: "Fees, Network Gas & Taxes",
      paragraphs: [
        "Pack prices, Grail Vault contribution minimums, and Instant Buyback spreads (8%–10% spread from FMV, i.e., 90%–92% payout) are displayed prior to confirmation. P2P slab swaps currently carry a $0 platform fee, which SealPack may modify prospectively with notice in the interface.",
        "You are responsible for any Arc network transaction (gas) fees required to submit on-chain transactions from your wallet. You are also solely responsible for determining and paying any sales, income, capital gains, VAT, or other taxes arising from your transactions.",
      ],
    },
    {
      id: "prohibited-conduct",
      number: "11",
      title: "Prohibited Conduct & Enforcement",
      paragraphs: [
        "You agree not to misuse the Platform or interfere with its fairness, security, or availability. Prohibited activities include:",
      ],
      bullets: [
        "Exploiting smart contract bugs, attempting transaction hash replay, tampering with provenance or liquidity guards, or bypassing rate limits.",
        "Automated sybil farming, multi-wallet abuse of Daily Free Capsules or Promo Pass codes, wash trading or win-trading/rating manipulation in Pack Battles or 3-Slab Deck Duel, or deploying unauthorized bots/scrapers.",
        "Using Public Collector Showcase display names, bios, custom 3-Slab Deck Duel deck names (1–32 chars), or Gift Pack messages to publish unlawful, defamatory, infringing, hateful, phishing, or malicious content.",
        "SealPack reserves the right to restrict interface access, revoke Promo Pass codes, hide non-compliant Showcase profiles, or pause smart contracts via Pausable security controls when reasonably necessary to protect users or treasury integrity (without blocking permissionless claimRefund escrow recoveries where supported).",
      ],
    },
    {
      id: "intellectual-property",
      number: "12",
      title: "Intellectual Property & User Content License",
      paragraphs: [
        "All software, UI design, trademarks, logos, sound effects, pack visuals, and card artwork created by or licensed to SealPack remain the exclusive property of SealPack Labs and its licensors.",
        "Subject to your compliance with these Terms, when you own a SealPackSlab ERC-721 token, you receive a limited, non-exclusive, non-sublicensable license to display and share the associated digital card artwork for personal, non-commercial collector use and on compatible Web3 marketplaces.",
        "By publishing an opt-in Public Collector Showcase (display name, bio, pinned slabs), saving a custom 3-Slab Deck Duel deck name, or sending a Gift Pack message, you grant SealPack a worldwide, royalty-free license to host, display, and render that content as part of the Platform until you edit, disable defense eligibility, or set your Showcase back to Private.",
      ],
    },
    {
      id: "risks-disclaimers",
      number: "13",
      title: "Assumption of Risk, Disclaimers & Limitation of Liability",
      paragraphs: [
        'THE PLATFORM, SMART CONTRACTS, WALRUS PROOFS, AND ALL DIGITAL SLABS ARE PROVIDED ON AN "AS IS" AND "AS AVAILABLE" BASIS WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, OR NON-INFRINGEMENT.',
        "By using SealPack, you acknowledge the inherent risks of cryptographic networks, including smart contract vulnerabilities, RPC/relayer delays, Walrus/Sui or Arc network congestion, stablecoin de-pegs, wallet software bugs, and evolving digital-asset regulations.",
        "TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, IN NO EVENT SHALL SEALPACK LABS OR ITS CONTRIBUTORS BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE DAMAGES, OR LOSS OF PROFITS, DATA, OR DIGITAL ASSETS, AND OUR AGGREGATE LIABILITY SHALL NOT EXCEED THE GREATER OF (A) THE PLATFORM FEES YOU PAID TO SEALPACK IN THE THREE (3) MONTHS PRECEDING THE CLAIM OR (B) $100 USD.",
      ],
    },
    {
      id: "indemnification-arbitration",
      number: "14",
      title: "Indemnification, Binding Arbitration & Class Action Waiver",
      paragraphs: [
        "You agree to indemnify and hold harmless SealPack Labs, its affiliates, and contributors from any claims, losses, or expenses (including reasonable attorneys' fees) arising out of your breach of these Terms, misuse of the Platform, or violation of law or third-party rights.",
        `Except for disputes eligible for small-claims court or claims seeking injunctive relief for intellectual property or security abuse, any dispute arising out of or relating to these Terms or the Platform shall be resolved exclusively through ${LEGAL_META.arbitrationVenue}. These Terms are governed by the laws of ${LEGAL_META.governingJurisdiction}, without regard to conflict-of-law principles.`,
        "YOU AND SEALPACK AGREE THAT EACH MAY BRING CLAIMS AGAINST THE OTHER ONLY IN AN INDIVIDUAL CAPACITY AND NOT AS A PLAINTIFF OR CLASS MEMBER IN ANY PURPORTED CLASS, COLLECTIVE, OR REPRESENTATIVE PROCEEDING.",
      ],
      callout: {
        tone: "lime",
        title: "30-Day Arbitration Opt-Out Right",
        body: `You may opt out of binding individual arbitration within 30 days of first accepting these Terms by emailing ${LEGAL_META.legalEmail} with the subject line "Arbitration Opt-Out" and the wallet address(es) you use on SealPack.`,
      },
    },
    {
      id: "changes-contact",
      number: "15",
      title: "Changes to Terms & Contact Information",
      paragraphs: [
        "We may update these Terms from time to time (for example, when Mainnet launches or new modules are introduced). The updated Effective Date and version number at the top of this page indicate the latest revision. Continued use of the Platform after updates take effect constitutes acceptance of the revised Terms.",
        `For legal notices, Terms inquiries, or arbitration opt-outs, contact ${LEGAL_META.legalEmail}.`,
      ],
    },
  ],
};

export const PRIVACY_POLICY_DOC: LegalDocumentSpec = {
  id: "privacy",
  title: "Privacy Policy",
  shortTitle: "Privacy Policy",
  subtitle:
    "How SealPack handles wallet addresses, cryptographic session signatures, on-chain Arc & Walrus records, optional Public Showcase profiles, 3-Slab Deck Duel defense consent & match replays, and AI Pack Scout queries.",
  effectiveDate: LEGAL_META.effectiveDate,
  version: LEGAL_META.version,
  introNotice:
    "SealPack is built on a minimal-data principle: you never register with an email address, password, phone number, or government ID to open packs or trade slabs. This Privacy Policy explains what technical, blockchain, and optional profile data is processed when you use the Platform.",
  sections: [
    {
      id: "overview",
      number: "1",
      title: "Overview, Minimal-Data Commitment & Data Controller",
      paragraphs: [
        `This Privacy Policy describes how ${LEGAL_META.operatorName} ("SealPack", "we", "us") collects, uses, stores, and shares information when you access ${LEGAL_META.websiteUrl} or interact with our APIs and smart contract integrations.`,
        "Because SealPack operates around non-custodial Web3 wallets and verifiable on-chain proofs, we intentionally minimize off-chain personal data collection. We do not collect names, email addresses, passwords, payment card numbers, or KYC identity documents through the Platform interface.",
        `For off-chain data controlled by SealPack (such as session records and optional Collector Showcase fields), ${LEGAL_META.operatorName} acts as the data controller. Privacy inquiries can be directed to ${LEGAL_META.privacyEmail}.`,
      ],
    },
    {
      id: "data-collected",
      number: "2",
      title: "Information We Collect",
      paragraphs: [
        "Depending on how you interact with SealPack, we process the following categories of information:",
      ],
      table: {
        headers: ["Category", "Specific Data Elements", "Source / Trigger"],
        rows: [
          [
            "Public Blockchain & Walrus Data",
            "Wallet address (0x...), Arc USDC & ERC-721 transaction hashes, token IDs, slot indices, SHA-256 commitments, Walrus/Sui blob IDs",
            "Automatically recorded when you submit on-chain transactions or when proofs are anchored",
          ],
          [
            "Authentication & Promo Sessions",
            "5-minute EIP-191 nonce & signature, 24h wallet bearer session token (or 2h Promo Pass session), SHA-256 hash of single/batch Promo codes (never plaintext in DB), promo label, optional admin note, creator/revoker wallet metadata & usage counts",
            "When you sign in with a wallet, redeem a Promo Pass, or (for admins) issue/revoke Promo codes",
          ],
          [
            "Optional Collector & Duel Content",
            "Opt-in Public Showcase display name, bio, up to 3 pinned slab IDs, isPublic flag; 3-Slab Deck Duel saved deckName (1–32 chars), 3 slab pointers, Ghost PvP defense consent (is_defense_eligible, default FALSE), Seasonal Challenger Rating & duel replay snapshots/combat logs; P2P trade offers; Gift Pack messages",
            "Provided voluntarily by you in Vault Settings, 3-Slab Deck Duel, or Exchange",
          ],
          [
            "AI Pack Scout Prompts",
            "Chat prompt text and active UI context (selected machine, active tab, optional wallet/pull ID)",
            "Only when you actively open and message AI Pack Scout",
          ],
          [
            "Technical & Security Telemetry",
            "Ephemeral IP address in bounded per-process sliding-window rate limiters (auth, write, pack, daily claim, duel play, read, Scout), short-lived in-memory read caches (30s–60s), standard HTTP request logs (Vercel / Render), and functional localStorage keys",
            "Automatically processed for security, anti-abuse, and UI preferences",
          ],
        ],
      },
      callout: {
        tone: "info",
        title: "What We Do NOT Collect",
        body: "SealPack disables Reown AppKit wallet analytics (analytics: false) and disables social/email wallet logins. We do not run third-party advertising trackers, behavioral ad pixels, or cross-site marketing cookies.",
      },
    },
    {
      id: "how-we-use",
      number: "3",
      title: "How We Use Information",
      paragraphs: [
        "We process the information above strictly for legitimate operational, security, and product purposes:",
      ],
      bullets: [
        "Core Settlement & Ledger Integrity: Verifying Arc USDC deposits, preventing transaction hash replay, enforcing REAL_USDC vs. Collectible-Only provenance isolation, and reconciling asynchronous ERC-721 mint/burn/withdraw and Walrus reveal jobs via our outbox worker.",
        "Game Modes & Social Exchange: Running Grail Vault weighted draws, Pack Battles, atomic P2P slab swaps, Gift Packs, Daily Free Capsules (00:00 UTC), Set Binder progress, Missions, XP, and Leaderboards.",
        "3-Slab Deck Duel Matching & Replay Consistency: Generating single-use HMAC-SHA256 signed match offers (with Partial Intel masking), executing deterministic 3-lane combat resolution, updating Seasonal Challenger Rating standings, and serving Replay Consistency Verification.",
        "Internal Aggregate Retention Telemetry: Computing admin-only, 60-second cached aggregate cohort metrics (such as UTC D1/D7 active wallet counts, Hold Ratio, and sender-attributed Gift spend) strictly from internal ledger data without third-party tracking SDKs.",
        "Authentication & Abuse Prevention: Validating EIP-191 signatures, enforcing rate limits against spam/bot traffic, and detecting exploit attempts.",
        "AI Pack Scout Responses: Forwarding your prompt and read-only analytics snapshot/tool results to Google Gemini to answer odds, EV, and proof questions.",
        "Opt-In Showcase & Live Activity: Rendering your Public Collector Showcase when enabled and displaying verifiable pull/battle/vault activity in the Live Feed.",
      ],
    },
    {
      id: "public-vs-private",
      number: "4",
      title: "Public Blockchain Ledger vs. Opt-In Showcase & Ghost PvP Defense",
      paragraphs: [
        "It is important to distinguish between opt-in profile/duel features and public ledger data:",
      ],
      bullets: [
        "Collector Showcase (Private by Default): Your display name, bio, and curated 3-slab showcase page (#/collector/:wallet) remain private and return a private state until you explicitly toggle Public and save in My Slabs.",
        "3-Slab Deck Duel Ghost PvP Defense (Opt-In, Default FALSE): Ghost defense eligibility is strictly decoupled from your Public Collector Showcase. Saving a 3-slab deck does not expose your deck to challengers unless you explicitly enable Ghost PvP Defense. When opted in, match offers expose only Partial Intel (Lane 1 card only; zero FMV, salt, or private metadata) prior to play, while settled duel records (inputSnapshot, combatLog, resultSha256) and Seasonal Challenger Rating standings are publicly readable and verifiable.",
        "Public Ledger & Activity Data: Consistent with public blockchains and provable fairness, wallet addresses, paid pack pulls, Walrus proof artifacts, Leaderboard rankings, active P2P trade offers, and Arc ERC-721 transfers remain publicly readable on-chain and via ledger endpoints (note that soulbound FREE_DAILY Daily Capsule pulls are excluded from the global public Live Feed).",
      ],
    },
    {
      id: "third-party-services",
      number: "5",
      title: "Infrastructure & Third-Party Service Providers",
      paragraphs: [
        "We do not sell your personal data. We transmit only the data necessary to operate the Platform through the following infrastructure and protocol providers:",
      ],
      table: {
        headers: ["Provider / Network", "Role", "Data Shared"],
        rows: [
          [
            "Arc Network & ArcScan",
            "On-chain USDC settlement, SealPackVaultRouter escrow, SealPackSlab ERC-721",
            "Public wallet address, signed tx payloads, token IDs, and event logs",
          ],
          [
            "Walrus & Sui (via Morse)",
            "Pre-sealed pack commitments (rev 0) and reveal proofs (rev 1)",
            "Pool commitments, pull receipts, and cryptographic proofs (no personal emails/IPs)",
          ],
          [
            "Reown AppKit & Wagmi",
            "Non-custodial wallet connection modal & RPC orchestration",
            "Wallet connection handshake (Reown cloud analytics disabled in SealPack config)",
          ],
          [
            "Google Gemini API",
            "Read-only AI Pack Scout assistant",
            "Your Scout prompt and read-only pool/card/proof context during the request",
          ],
          [
            "Neon PostgreSQL, Render & Vercel",
            "Database ledger/outbox, backend API hosting, and frontend SPA hosting",
            "API requests, IP addresses (in transient server logs / rate limiters), and ledger records",
          ],
        ],
      },
    },
    {
      id: "storage-cookies",
      number: "6",
      title: "Cookies & Browser Local Storage",
      paragraphs: [
        "SealPack relies on essential browser localStorage rather than advertising cookies to keep your workspace functional:",
      ],
      bullets: [
        "sealpack.activeNetwork: Remembers your selected network (Testnet / Mainnet).",
        "sealpack.sidebar.collapsed: Remembers whether the navigation sidebar is expanded or collapsed.",
        "Wallet / Promo Auth Session Key: Stores your short-lived bearer token so you do not have to re-sign EIP-191 messages on every refresh.",
        "Sound Preference & Wallet Provider State: Stores UI audio mute preference and Wagmi/AppKit wallet connection state.",
      ],
    },
    {
      id: "retention-immutability",
      number: "7",
      title: "Data Retention & Blockchain Immutability",
      paragraphs: [
        "Off-chain operational data is retained only as long as needed for security, session management, and ledger consistency: rate-limiter IP windows are transient and held only in memory, EIP-191 nonces expire after 5 minutes, wallet auth tokens expire after 24 hours, and Promo Pass tokens expire after 2 hours.",
        "You can edit or clear your Public Showcase display name and bio, toggle your Showcase back to Private, or update your saved 3-Slab Deck name and disable Ghost PvP Defense consent at any time. Transactional ledger records (pulls, buybacks, battles, trades, and gift claims), settled 3-Slab Deck Duel records, and Seasonal Challenger Rating standings are retained to preserve provable-fairness auditability, replay consistency, seasonal ranking integrity, and economic provenance isolation.",
        "Because Arc and Walrus/Sui are decentralized public networks, on-chain transactions, ERC-721 events, and published Walrus commitments are immutable and cannot be altered or erased by SealPack.",
      ],
    },
    {
      id: "privacy-rights",
      number: "8",
      title: "Your Privacy Rights & Choices",
      paragraphs: [
        "Depending on your jurisdiction (such as the EEA/UK under GDPR, California under CCPA/CPRA, or other regional privacy laws), you may have rights to request access to, correction of, or deletion of off-chain personal information associated with your wallet, or to object to certain processing.",
        "You can immediately exercise self-service controls by disconnecting your wallet, clearing browser localStorage, revoking token approvals in your wallet, disabling Ghost PvP Defense in 3-Slab Deck Duel, or setting your Collector Showcase to Private.",
        `To submit an off-chain privacy request, email ${LEGAL_META.privacyEmail} and be prepared to sign an ownership verification message from the relevant wallet address. Note that immutable public blockchain records cannot be deleted.`,
      ],
    },
    {
      id: "security-minors-transfers",
      number: "9",
      title: "Data Security, Minors & International Transfers",
      paragraphs: [
        "We protect off-chain systems with TLS encryption in transit, EIP-191 signature verification, SHA-256 hashing for Promo Pass codes, bounded rate limiting, strict SQL transactional locking, and contract-level security controls. No online service is 100% immune from risk, and you remain responsible for your own wallet and endpoint security.",
        "SealPack is strictly intended for users aged 18 or older (or the age of majority in their jurisdiction). We do not knowingly collect information from minors.",
        "Because our hosting providers (Vercel, Render, Neon) and decentralized blockchain nodes operate globally, data you submit may be processed in jurisdictions outside your country of residence.",
      ],
    },
    {
      id: "policy-updates-contact",
      number: "10",
      title: "Changes to This Policy & Contact Us",
      paragraphs: [
        "We may revise this Privacy Policy to reflect new features, infrastructure updates, or regulatory changes. Any updates will appear on this page with an updated Effective Date and version identifier.",
        `Questions or requests regarding this Privacy Policy should be sent to ${LEGAL_META.privacyEmail}.`,
      ],
    },
  ],
};

export const LEGAL_DOCUMENTS: Record<LegalDocId, LegalDocumentSpec> = {
  terms: TERMS_OF_USE_DOC,
  privacy: PRIVACY_POLICY_DOC,
};
