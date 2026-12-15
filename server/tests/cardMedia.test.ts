import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ARTWORK_ID_TO_WEBP_PATH,
  getAllCollectionCardSeeds,
  resolveDefaultArtworkWebpPath,
} from "../src/catalog/cards.js";
import { buildCardTemplateFromRow } from "../src/db/sqlHelpers.js";

const CARDS_DIR = resolve(process.cwd(), "web", "public", "cards");
const CARD_ARTWORK_TSX = resolve(process.cwd(), "web", "src", "components", "CardArtwork.tsx");

describe("Card Media Optimization & Dynamic imageUrl (Phase 1)", () => {
  it("stores only 20 optimized .webp files and zero .png files in web/public/cards", () => {
    const files = readdirSync(CARDS_DIR);
    const pngs = files.filter((f) => f.toLowerCase().endsWith(".png"));
    const webps = files.filter((f) => f.toLowerCase().endsWith(".webp"));
    expect(pngs).toEqual([]);
    expect(webps.length).toBe(20);
  });

  it("maps every seeded collection card artworkId to an existing .webp file", () => {
    const seeds = getAllCollectionCardSeeds();
    expect(seeds.length).toBeGreaterThanOrEqual(57);
    for (const card of seeds) {
      expect(ARTWORK_ID_TO_WEBP_PATH[card.artworkId]).toBeDefined();
      const rel = resolveDefaultArtworkWebpPath(card.artworkId);
      expect(rel.startsWith("/cards/")).toBe(true);
      expect(rel.endsWith(".webp")).toBe(true);
      const absPath = resolve(process.cwd(), "web", "public", rel.replace(/^\/+/, ""));
      expect(existsSync(absPath)).toBe(true);
    }
  });

  it("preserves custom imageUrl in buildCardTemplateFromRow when non-empty and omits when null", () => {
    const withUrl = buildCardTemplateFromRow({
      card_definition_id: "custom-1",
      machine_id: "spark",
      name: "Custom Card",
      set_name: "Custom Set",
      rarity: "rare",
      grade: "PSA 10",
      fmv_usdc: "1.25",
      edition: "1/1",
      tagline: "Test tagline",
      artwork_id: "relic-engine",
      image_url: "https://cdn.example.com/cards/custom-1.webp",
      pool_copies: 2,
    });
    expect(withUrl.imageUrl).toBe("https://cdn.example.com/cards/custom-1.webp");

    const withoutUrl = buildCardTemplateFromRow({
      card_definition_id: "custom-2",
      machine_id: "nova",
      name: "Default Card",
      set_name: "Nova",
      rarity: "common",
      grade: "PSA 9",
      fmv_usdc: "0.12",
      edition: "Base",
      tagline: "Default tagline",
      artwork_id: "mecha-scout",
      image_url: null,
      pool_copies: 5,
    });
    expect("imageUrl" in withoutUrl).toBe(false);
  });

  it("has zero legacy /cards/*.png references in CardArtwork.tsx", () => {
    const src = readFileSync(CARD_ARTWORK_TSX, "utf8");
    expect(/\/cards\/[^"'\s]+\.png/i.test(src)).toBe(false);
    expect(src).toContain("resolveCardArtwork(card.artworkId");
    expect(src).toContain("isSafeCardImageUrl");
  });
});
