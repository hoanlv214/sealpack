import { expect, test, type Page } from "@playwright/test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const API_BASE = "http://127.0.0.1:4199";
const CHAIN_ID = 5042002;
const CHAIN_HEX = `0x${CHAIN_ID.toString(16)}`;

const STAR_COST: Record<string, number> = {
  common: 1,
  uncommon: 2,
  rare: 3,
  epic: 4,
  mythic: 5,
};

async function attachMockWallet(page: Page, account: ReturnType<typeof privateKeyToAccount>) {
  await page.exposeFunction("__e2ePersonalSign", async (rawMessage: string) => {
    if (typeof rawMessage === "string" && rawMessage.startsWith("0x")) {
      return account.signMessage({ message: { raw: rawMessage as `0x${string}` } });
    }
    return account.signMessage({ message: String(rawMessage) });
  });

  await page.addInitScript(
    ({ address, chainHex }) => {
      const icon =
        "data:image/svg+xml;utf8," +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#c7f284"/></svg>',
        );

      const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
      const emit = (event: string, ...args: unknown[]) => {
        for (const fn of listeners.get(event) || []) {
          try {
            fn(...args);
          } catch {
            // ignore listener error
          }
        }
      };

      const provider = {
        isMetaMask: true,
        isE2EMockWallet: true,
        selectedAddress: address,
        chainId: chainHex,
        on(event: string, fn: (...args: unknown[]) => void) {
          if (!listeners.has(event)) listeners.set(event, new Set());
          listeners.get(event)!.add(fn);
        },
        removeListener(event: string, fn: (...args: unknown[]) => void) {
          listeners.get(event)?.delete(fn);
        },
        async request(args: { method: string; params?: unknown[] }) {
          const method = args?.method;
          if (method === "eth_requestAccounts" || method === "eth_accounts") {
            return [address];
          }
          if (method === "eth_chainId") {
            return chainHex;
          }
          if (method === "net_version") {
            return String(parseInt(chainHex, 16));
          }
          if (method === "wallet_requestPermissions") {
            return [{ parentCapability: "eth_accounts" }];
          }
          if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") {
            emit("chainChanged", chainHex);
            return null;
          }
          if (method === "personal_sign") {
            const msg = String(args?.params?.[0] ?? "");
            return (window as unknown as { __e2ePersonalSign: (m: string) => Promise<string> }).__e2ePersonalSign(msg);
          }
          if (method === "eth_call") {
            return "0x" + (25_000_000n).toString(16).padStart(64, "0");
          }
          if (method === "eth_blockNumber") {
            return "0x7a120";
          }
          throw new Error(`Unsupported mock wallet method: ${method}`);
        },
      };

      (window as unknown as { ethereum: unknown }).ethereum = provider;

      const announceInfo = {
        uuid: "e2e-sealpack-mock-wallet-dd",
        name: "E2E Mock Wallet",
        icon,
        rdns: "io.sealpack.e2e",
      };
      const announce = () => {
        window.dispatchEvent(
          new CustomEvent("eip6963:announceProvider", {
            detail: Object.freeze({ info: announceInfo, provider }),
          }),
        );
      };
      window.addEventListener("eip6963:requestProvider", announce);
      announce();
    },
    { address: account.address, chainHex: CHAIN_HEX },
  );
}

async function connectMockWalletViaUi(page: Page) {
  const accountBtn = page.getByTestId("wallet-account-btn");
  const connectBtn = page.getByTestId("connect-wallet-btn");
  await expect(accountBtn.or(connectBtn).first()).toBeVisible({ timeout: 10_000 });
  if (await accountBtn.isVisible().catch(() => false)) {
    return;
  }
  await connectBtn.click();
  const walletOption = page.getByText(/E2E Mock Wallet|Browser Wallet|Injected/i).first();
  await walletOption.waitFor({ state: "visible", timeout: 10_000 });
  await walletOption.click();
  await accountBtn.waitFor({ state: "visible", timeout: 10_000 });
}

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(dims.scrollWidth, `${label} horizontal overflow`).toBeLessThanOrEqual(dims.innerWidth + 2);
}

async function authenticateApiSession(
  page: Page,
  account: ReturnType<typeof privateKeyToAccount>,
): Promise<string> {
  const nRes = await page.request.post(`${API_BASE}/api/auth/nonce`, {
    data: { wallet: account.address },
  });
  expect(nRes.status()).toBe(200);
  const nJson = (await nRes.json()) as { nonce: string; message: string };
  const signature = await account.signMessage({ message: nJson.message });
  const vRes = await page.request.post(`${API_BASE}/api/auth/verify`, {
    data: { wallet: account.address, nonce: nJson.nonce, signature },
  });
  expect(vRes.status()).toBe(200);
  const vJson = (await vRes.json()) as { token: string };
  return vJson.token;
}

async function navigateToExplorer(page: Page, isMobile: boolean) {
  const expBtn = page.getByTestId("sidebar-module-explorer");
  if (isMobile || !(await expBtn.isVisible().catch(() => false))) {
    await page.getByTestId("header-mobile-menu-btn").click();
  }
  await expBtn.click();
}

test.describe("SealPack Phase 3E — 3-Slab Deck Duel E2E (Desktop & Mobile)", () => {
  test.beforeEach(async ({ request }) => {
    const r = await request.post(`${API_BASE}/__e2e/reset-clock`);
    expect(r.status()).toBe(200);
  });

  test("DD-E1: Responsive Deck Duel navigation, zero-card Starter Loaner Practice, and Replay Consistency Verification", async ({
    browser,
    page,
    isMobile,
  }, testInfo) => {
    // Verify disconnected onboarding banner cleanly in an isolated unauthenticated context
    const anonCtx = await browser.newContext({
      viewport: isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    });
    const anonPage = await anonCtx.newPage();
    try {
      await anonPage.goto("/");
      await anonPage.getByTestId("tab-deck-duel").click();
      await expect(anonPage.getByTestId("deck-duel-view")).toBeVisible();
      await expect(anonPage.getByTestId("deck-duel-auth-banner")).toBeVisible();
      await expect(anonPage.getByTestId("duel-arena-disconnected")).toBeVisible();
      await anonPage.getByTestId("duel-subtab-builder").click();
      await expect(anonPage.getByTestId("duel-builder-disconnected")).toBeVisible();
      await assertNoHorizontalOverflow(anonPage, `DeckDuel Disconnected (${testInfo.project.name})`);
    } finally {
      await anonCtx.close();
    }

    // Connected 0-card wallet Carol -> Starter Loaner Practice + Replay Consistency Verification
    const carol = privateKeyToAccount(generatePrivateKey());
    await attachMockWallet(page, carol);
    await page.goto("/");

    await page.getByTestId("tab-deck-duel").click();
    await connectMockWalletViaUi(page);

    await expect(page.getByTestId("deck-duel-arena")).toBeVisible();
    await expect(page.getByTestId("practice-loaner-card")).toBeVisible();
    await assertNoHorizontalOverflow(page, `DeckDuel Arena 0-card (${testInfo.project.name})`);

    // Deck Builder shows onboarding callout for <3 slabs & jumps to Practice
    await page.getByTestId("duel-subtab-builder").click();
    await expect(page.getByTestId("deck-onboarding-callout")).toBeVisible();
    await assertNoHorizontalOverflow(page, `DeckDuel Builder (${testInfo.project.name})`);
    await page.getByTestId("jump-loaner-practice-btn").click();
    await expect(page.getByTestId("deck-duel-arena")).toBeVisible();

    // Play Starter Loaner Practice
    await page.getByTestId("play-loaner-practice-btn").click();
    const modal = page.getByTestId("duel-replay-modal");
    await expect(modal).toBeVisible();

    const skipBtn = page.getByTestId("skip-clash-animation-btn");
    if (await skipBtn.isVisible().catch(() => false)) {
      await skipBtn.click();
    }
    await expect(page.getByTestId("replay-lane-0")).toBeVisible();
    await expect(page.getByTestId("replay-lane-1")).toBeVisible();
    await expect(page.getByTestId("replay-lane-2")).toBeVisible();
    await expect(modal).toContainText("+0 XP");
    await expect(modal).toContainText("Practice Sandbox");

    // Verify Replay Consistency Verification & honest disclaimer
    await page.getByTestId("duel-verify-btn").click();
    const verifyRes = page.getByTestId("duel-verify-result");
    await expect(verifyRes).toBeVisible();
    await expect(verifyRes).toContainText(/CONSISTENT/i);
    await expect(verifyRes).toContainText(/Replay Consistency Verification/i);
    const verifyText = await verifyRes.innerText();
    expect(verifyText.toLowerCase()).not.toContain("provably fair");

    await assertNoHorizontalOverflow(page, `DeckDuel Modal (${testInfo.project.name})`);
    await page.getByTestId("close-replay-modal-btn").click();
    await expect(modal).toBeHidden();
  });

  test("DD-E2 & DD-E3: Deck Builder (Auto-Fill), Defense Opt-In DEFAULT FALSE, Partial Intel, Ranked PvP, Showcase, Leaderboard, Activity & Buyback Invalidation", async ({
    page,
    isMobile,
  }, testInfo) => {
    const bob = privateKeyToAccount(generatePrivateKey());
    const alice = privateKeyToAccount(generatePrivateKey());
    const bobToken = await authenticateApiSession(page, bob);

    // 1. Seed Bob with 1 FREE_DAILY card + 2 distinct paid <=3* cards (keeps Daily claims within 10/min rate limit across all E2E tests)
    const claimRes = await page.request.post(`${API_BASE}/api/daily/claim`, {
      headers: { Authorization: `Bearer ${bobToken}` },
      data: { wallet: bob.address },
    });
    expect(claimRes.status()).toBe(200);
    const dailyJson = (await claimRes.json()) as {
      claim: { pull: { pullId: string; card: { id: string; rarity: string } } };
    };
    const bobCardIds: string[] = [dailyJson.claim.pull.pullId];
    const bobDefIds = new Set<string>([dailyJson.claim.pull.card.id]);
    let bobStars = STAR_COST[dailyJson.claim.pull.card.rarity] || 1;

    for (let round = 0; round < 3 && bobCardIds.length < 3; round++) {
      const mId = round % 2 === 0 ? "spark" : "nova";
      const sRes = await page.request.post(`${API_BASE}/__e2e/seed-paid-slabs`, {
        data: { wallet: bob.address, count: 4, machineId: mId },
      });
      expect(sRes.status()).toBe(200);
      const seeded = (await sRes.json()) as {
        pulls: Array<{ pullId: string; card: { id: string; rarity: string } }>;
      };
      for (const p of seeded.pulls) {
        if (bobCardIds.length >= 3) break;
        if (bobDefIds.has(p.card.id)) continue;
        const st = STAR_COST[p.card.rarity] || 1;
        const slotsLeft = 3 - (bobCardIds.length + 1);
        if (bobStars + st + slotsLeft > 10) continue;
        bobDefIds.add(p.card.id);
        bobStars += st;
        bobCardIds.push(p.pullId);
      }
    }
    expect(bobCardIds.length).toBe(3);

    const privShowcase = await page.request.put(`${API_BASE}/api/showcase/me`, {
      headers: { Authorization: `Bearer ${bobToken}` },
      data: {
        wallet: bob.address,
        isPublic: false,
        displayName: "SecretBobE2E",
        bio: "PRIVATE_SECRET_BIO_XYZ",
        featuredCardIds: [],
      },
    });
    expect(privShowcase.status()).toBe(200);

    const bobSaveDeck = await page.request.put(`${API_BASE}/api/duels/deck`, {
      headers: { Authorization: `Bearer ${bobToken}` },
      data: { wallet: bob.address, deckName: "Bob Hybrid Trio", cardInstanceIds: bobCardIds },
    });
    expect(bobSaveDeck.status()).toBe(200);
    const bobDeckJson = (await bobSaveDeck.json()) as { deck: { isDefenseEligible: boolean } };
    expect(bobDeckJson.deck.isDefenseEligible).toBe(false);

    try {
      // 2. Seed Alice across all 3 machines so Auto-Fill always finds 3 distinct <=10* cards
      for (const machineId of ["spark", "nova", "sovereign"] as const) {
        const sRes = await page.request.post(`${API_BASE}/__e2e/seed-paid-slabs`, {
          data: { wallet: alice.address, count: 2, machineId },
        });
        expect(sRes.status()).toBe(200);
      }

      await attachMockWallet(page, alice);
      await page.goto("/");
      await page.getByTestId("tab-deck-duel").click();
      await connectMockWalletViaUi(page);

      // 3. Build & Save Alice's Deck via Deck Builder UI
      await page.getByTestId("duel-subtab-builder").click();
      await expect(page.getByTestId("defense-consent-status")).toContainText(/OFF/i);
      await page.getByTestId("deck-autofill-btn").click();
      await expect(page.getByTestId("deck-star-meter")).toContainText("/ 10 ★");
      await page.getByTestId("save-deck-btn").click();

      // Auto-navigates to Arena; Bob must NOT appear before opting in
      const bobShort = `${bob.address.slice(0, 6).toLowerCase()}...${bob.address.slice(-4).toLowerCase()}`;
      await expect(page.getByTestId("arena-active-deck-strip")).toBeVisible();
      await expect(page.getByTestId("opponent-card-ranked_bot")).toBeVisible();
      await expect(page.getByTestId("deck-duel-arena")).not.toContainText(bobShort);

      // 4. Enable Bob Defense Opt-In via API -> refresh Arena -> Bob appears with Partial Intel ONLY
      const consentRes = await page.request.put(`${API_BASE}/api/duels/defense-consent`, {
        headers: { Authorization: `Bearer ${bobToken}` },
        data: { wallet: bob.address, enabled: true },
      });
      expect(consentRes.status()).toBe(200);

      await page.getByTestId("refresh-opponents-btn").click();
      const bobOfferCard = page.getByTestId("opponent-card-ranked_pvp").filter({ hasText: bobShort });
      await expect(bobOfferCard).toBeVisible();
      await expect(bobOfferCard).toContainText("L1 VANGUARD");
      await expect(bobOfferCard).toContainText("Hidden");
      const pvpText = await bobOfferCard.innerText();
      expect(pvpText).not.toContain("PRIVATE_SECRET_BIO_XYZ");
      expect(pvpText).not.toContain("SecretBobE2E");
      expect(pvpText.toLowerCase()).not.toContain("fmv");

      // 5. Play Ranked PvP Challenge -> Replay Modal + Consistency Verification
      await bobOfferCard.getByTestId("challenge-offer-ranked_pvp").click();
      const modal = page.getByTestId("duel-replay-modal");
      await expect(modal).toBeVisible();
      const skipBtn = page.getByTestId("skip-clash-animation-btn");
      if (await skipBtn.isVisible().catch(() => false)) {
        await skipBtn.click();
      }
      await expect(modal).toContainText("RANKED_PVP");
      await page.getByTestId("duel-verify-btn").click();
      await expect(page.getByTestId("duel-verify-result")).toContainText(/CONSISTENT/i);
      await page.getByTestId("close-replay-modal-btn").click();

      // 6. Check History & Standings Tab
      await page.getByTestId("duel-subtab-history").click();
      await expect(page.getByTestId("duel-standings-table")).toBeVisible();
      await assertNoHorizontalOverflow(page, `DeckDuel History (${testInfo.project.name})`);

      // 7. DD-E3: Ownership invalidation via live Buyback while user is STILL in Arena (triggers 409 CHALLENGER_DECK_INVALIDATED recovery)
      await page.getByTestId("duel-subtab-arena").click();
      await expect(page.getByTestId("challenge-offer-ranked_bot")).toBeEnabled();

      const aliceToken = await authenticateApiSession(page, alice);
      const deckRes = await page.request.get(`${API_BASE}/api/duels/deck?wallet=${alice.address}`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
      });
      expect(deckRes.status()).toBe(200);
      const deckJson = (await deckRes.json()) as {
        deck: { slots: Array<{ cardInstanceId: string }> };
      };
      const activeSlot0Id = deckJson.deck.slots[0].cardInstanceId;

      const bbRes = await page.request.post(`${API_BASE}/__e2e/buyback-card`, {
        data: { wallet: alice.address, pullId: activeSlot0Id },
      });
      expect(bbRes.status()).toBe(200);

      await page.getByTestId("challenge-offer-ranked_bot").click();
      await expect(page.getByTestId("deck-invalid-alert")).toBeVisible();
      await assertNoHorizontalOverflow(page, `DeckInvalid Recovery (${testInfo.project.name})`);

      // 8. Publish Alice's Showcase -> Verify Showcase duelProfile + Replay button
      const pubAliceShowcase = await page.request.put(`${API_BASE}/api/showcase/me`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
        data: {
          wallet: alice.address,
          isPublic: true,
          displayName: "E2E Duelist",
          bio: "Deck Duel Staging E2E",
          featuredCardIds: [],
        },
      });
      expect(pubAliceShowcase.status()).toBe(200);

      await page.goto(`/#/collector/${alice.address}`);
      const showcaseDuelProfile = page.getByTestId("showcase-duel-profile");
      await expect(showcaseDuelProfile).toBeVisible();
      await showcaseDuelProfile.getByRole("button", { name: "Replay" }).click();
      await expect(page.getByTestId("duel-replay-modal")).toBeVisible();
      await page.getByTestId("close-replay-modal-btn").click();

      // 8b. Spectator Replay Perspective: unauthenticated viewer sees Spectator View without Challenger XP/Rating leak
      const specCtx = await page.context().browser()!.newContext({
        viewport: isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
      });
      const specPage = await specCtx.newPage();
      try {
        await specPage.goto(`/#/collector/${alice.address}`);
        const specDuelProf = specPage.getByTestId("showcase-duel-profile");
        await expect(specDuelProf).toBeVisible();
        await specDuelProf.getByRole("button", { name: "Replay" }).click();
        const specModal = specPage.getByTestId("duel-replay-modal");
        await expect(specModal).toBeVisible();
        await expect(specModal).toContainText("Spectator View");
        await expect(specModal).not.toContainText("Collector XP Earned");
        await specPage.getByTestId("close-replay-modal-btn").click();
      } finally {
        await specCtx.close();
      }

      // 9. Return via Back button (SPA nav, avoids unnecessary cold page reload) -> Explorer Leaderboard & Activity Feed
      await page.getByRole("button", { name: "Back to SealPack" }).click();
      await navigateToExplorer(page, Boolean(isMobile));
      await page.getByTestId("tab-leaderboard").click();
      await page.getByTestId("leaderboard-sort-duels").click();
      await expect(page.getByTestId("leaderboard-row-1")).toBeVisible();
      await assertNoHorizontalOverflow(page, `Leaderboard Duels (${testInfo.project.name})`);

      await page.getByTestId("tab-feed").click();
      await page.getByTestId("activity-filter-duels").click();
      const duelFeedRow = page.getByTestId("activity-row-duels").first();
      await expect(duelFeedRow).toBeVisible();
      await assertNoHorizontalOverflow(page, `Activity Duels (${testInfo.project.name})`);
    } finally {
      // Clean up Bob's Defense Opt-In so subsequent browser tests start with clean opponent pool
      await page.request
        .put(`${API_BASE}/api/duels/defense-consent`, {
          headers: { Authorization: `Bearer ${bobToken}` },
          data: { wallet: bob.address, enabled: false },
        })
        .catch(() => {});
    }
  });
});
