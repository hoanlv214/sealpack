import { expect, test, type Browser, type Page } from "@playwright/test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const API_BASE = "http://127.0.0.1:4199";
const CHAIN_ID = 5042002;
const CHAIN_HEX = `0x${CHAIN_ID.toString(16)}`;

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
        uuid: "e2e-sealpack-mock-wallet-0001",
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

async function navigateToVaultSlabs(page: Page, isMobile: boolean) {
  const filterBar = page.getByTestId("collection-filter-bar");
  if (await filterBar.isVisible().catch(() => false)) {
    return;
  }
  const vaultBtn = page.getByTestId("sidebar-module-vault");
  if (isMobile || !(await vaultBtn.isVisible().catch(() => false))) {
    await page.getByTestId("header-mobile-menu-btn").click();
  }
  await vaultBtn.click();
  await expect(filterBar).toBeVisible();
}

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(dims.scrollWidth, `${label} horizontal overflow`).toBeLessThanOrEqual(dims.innerWidth + 2);
}

async function authenticateApiSession(page: Page, account: ReturnType<typeof privateKeyToAccount>): Promise<string> {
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

test.describe("SealPack Retention Foundation E2E (Desktop & Mobile)", () => {
  test.beforeEach(async ({ request }) => {
    const r = await request.post(`${API_BASE}/__e2e/reset-clock`);
    expect(r.status()).toBe(200);
  });

  test("E1 & E2: Daily Capsule claim, network-drop Idempotency-Key retry, already-claimed state, and UTC rollover streak", async ({
    page,
  }, testInfo) => {
    const alice = privateKeyToAccount(generatePrivateKey());
    await attachMockWallet(page, alice);
    await page.goto("/");

    await expect(page.getByTestId("daily-capsule-banner")).toBeVisible();
    await assertNoHorizontalOverflow(page, `Home (${testInfo.project.name})`);
    await connectMockWalletViaUi(page);

    // 1. Intercept FIRST POST /api/daily/claim: let backend commit with the client's Idempotency-Key, then abort response + the immediate status refetch to simulate brief outage
    let droppedClaimOnce = false;
    let droppedStatusAfterClaimOnce = false;
    const seenKeys: string[] = [];
    const responseStatuses: Array<{ status: number; replay?: boolean }> = [];

    page.on("response", async (res) => {
      if (res.url().includes("/api/daily/claim") && res.request().method() === "POST") {
        let replay: boolean | undefined;
        try {
          const j = (await res.json()) as { claim?: { idempotentReplay?: boolean } };
          replay = j.claim?.idempotentReplay;
        } catch {
          // ignore if aborted
        }
        responseStatuses.push({ status: res.status(), replay });
      }
    });

    await page.route("**/api/daily/status**", async (route) => {
      if (droppedClaimOnce && !droppedStatusAfterClaimOnce) {
        droppedStatusAfterClaimOnce = true;
        await route.abort("failed");
        return;
      }
      await route.continue();
    });

    await page.route("**/api/daily/claim", async (route) => {
      const req = route.request();
      const idem = req.headers()["idempotency-key"] || "";
      seenKeys.push(idem);
      if (!droppedClaimOnce) {
        droppedClaimOnce = true;
        await page.request.post(req.url(), {
          headers: req.headers(),
          data: req.postData() || undefined,
        });
        await route.abort("failed");
        return;
      }
      await route.continue();
    });

    // Attempt 1 -> fails mid-flight in UI, button remains usable
    await page.getByTestId("daily-claim-btn").click();
    await expect(page.getByTestId("daily-claim-btn")).toBeEnabled({ timeout: 10_000 });

    // Attempt 2 -> retries with exact same Idempotency-Key, returns 200 idempotentReplay: true and opens reveal modal
    await page.getByTestId("daily-claim-btn").click();
    await expect(page.getByTestId("daily-reveal-modal")).toBeVisible({ timeout: 10_000 });
    expect(seenKeys.length).toBeGreaterThanOrEqual(2);
    expect(seenKeys[0]).not.toBe("");
    expect(seenKeys[1]).toBe(seenKeys[0]);
    expect(responseStatuses.some((r) => r.status === 200 && r.replay === true)).toBe(true);

    // Close reveal modal
    await page.getByRole("button", { name: "Add to Collection" }).click();
    await expect(page.getByTestId("daily-reveal-modal")).toBeHidden();

    // Verify streak badge = 1d Streak and already-claimed UTC countdown is displayed
    await expect(page.getByTestId("daily-streak-badge")).toContainText("1d Streak");
    await expect(page.getByTestId("daily-countdown")).toContainText(/Resets \d{2}:\d{2}:\d{2} UTC/);
    await expect(page.getByTestId("daily-claim-btn")).toHaveCount(0);

    // Reload -> already-claimed state & 1d Streak persist cleanly
    await page.unroute("**/api/daily/status**");
    await page.reload();
    await expect(page.getByTestId("daily-streak-badge")).toContainText("1d Streak");
    await expect(page.getByTestId("daily-countdown")).toBeVisible();
    await expect(page.getByTestId("daily-claim-btn")).toHaveCount(0);

    // Advance backend clock by +1 UTC day -> rollover resets claimability and increments streak to 2d
    const advRes = await page.request.post(`${API_BASE}/__e2e/advance-days`, { data: { days: 1 } });
    expect(advRes.status()).toBe(200);
    await page.unroute("**/api/daily/claim");

    await page.reload();
    await expect(page.getByTestId("daily-claim-btn")).toBeVisible();
    await expect(page.getByTestId("daily-streak-badge")).toContainText("1d Streak");

    await page.getByTestId("daily-claim-btn").click();
    await expect(page.getByTestId("daily-reveal-modal")).toBeVisible();
    await page.getByRole("button", { name: "Add to Collection" }).click();

    await expect(page.getByTestId("daily-streak-badge")).toContainText("2d Streak");
    await expect(page.getByTestId("daily-countdown")).toBeVisible();
  });

  test("E3: FREE_DAILY off-chain promo disclosure in VerifyPanel, CardDetailModal, CardItemPage, and ProofModal", async ({
    page,
    isMobile,
  }, testInfo) => {
    const alice = privateKeyToAccount(generatePrivateKey());
    await attachMockWallet(page, alice);
    await page.goto("/");
    await connectMockWalletViaUi(page);

    // Claim 1 daily capsule
    await page.getByTestId("daily-claim-btn").click();
    await expect(page.getByTestId("daily-reveal-modal")).toBeVisible();
    await page.getByRole("button", { name: "Add to Collection" }).click();

    await navigateToVaultSlabs(page, Boolean(isMobile));
    await assertNoHorizontalOverflow(page, `Vault (${testInfo.project.name})`);

    await page.getByTestId("collection-set-daily_capsule").click();
    const cardTile = page.locator('[data-testid^="inventory-card-"]').first();
    await expect(cardTile).toBeVisible();

    // 1. Open CardDetailModal & check embedded VerifyPanel
    await cardTile.getByRole("button", { name: "Card Detail" }).click();
    const detailModal = page.getByTestId("card-detail-modal");
    await expect(detailModal).toBeVisible();
    await expect(detailModal.getByTestId("verify-offchain-promo-note")).toContainText(
      /Off-chain Promo Distribution · Server CSPRNG \(Not Walrus Pre-Sealed\)/i,
    );
    await expect(detailModal).toContainText(/Off-chain Promo \(Server CSPRNG/i);
    await expect(detailModal).toContainText(/Collectible Only · Buyback N\/A/i);
    await expect(detailModal.getByTestId("item-verify-proof-btn")).toHaveCount(0);

    // 2. Navigate to CardItemPage via "View full page" and check VerifyPanel + hidden Mint/Buyback/Withdraw
    await detailModal.getByTestId("detail-view-full-page-btn").click();
    const itemPage = page.getByTestId("card-item-page");
    await expect(itemPage).toBeVisible();
    await assertNoHorizontalOverflow(page, `CardItemPage (${testInfo.project.name})`);
    await expect(itemPage.getByTestId("verify-offchain-promo-note")).toContainText(
      /Off-chain Promo Distribution · Server CSPRNG \(Not Walrus Pre-Sealed\)/i,
    );
    await expect(itemPage.getByTestId("spec-contract")).toContainText(/Off-chain Collectible \(Not ERC-721\)/i);
    await expect(itemPage.getByTestId("spec-vault")).toContainText(/N\/A \(Off-chain Promo\)/i);
    await expect(itemPage.getByTestId("item-buyback-na-badge")).toContainText(/Collectible Only · Buyback N\/A/i);
    await expect(itemPage).toContainText(/Off-chain Promo Collectible/i);
    await expect(itemPage.getByTestId("item-ask-scout-btn")).toHaveCount(0);
    await expect(itemPage.getByTestId("item-verify-proof-btn")).toHaveCount(0);
    await expect(itemPage.getByTestId("item-mint-btn")).toHaveCount(0);
    await expect(itemPage.getByTestId("item-buyback-btn")).toHaveCount(0);
    await expect(itemPage.getByTestId("item-withdraw-btn")).toHaveCount(0);

    // 3. Return to Collection grid and open ProofModal
    await itemPage.getByTestId("item-page-back-btn").click();
    await navigateToVaultSlabs(page, Boolean(isMobile));
    await page.getByTestId("collection-set-daily_capsule").click();
    await page.locator('[data-testid^="inventory-card-"]').first().getByRole("button", { name: "Open Proof" }).click();

    const proofModal = page.getByTestId("proof-modal");
    await expect(proofModal).toBeVisible();
    await expect(proofModal).toContainText(/OFF-CHAIN PROMO DISTRIBUTION \(SERVER CSPRNG\)/i);
    await expect(proofModal).toContainText(/not pre-sealed on Walrus/i);
    await expect(proofModal).toContainText(/not eligible for USDC buyback or ERC-721 withdrawal/i);
  });

  test("E4 & E5: Public/private Collector Showcase, 3-pin & ownership validation, ownership drift, and responsive layout", async ({
    browser,
    page,
    isMobile,
  }, testInfo) => {
    const alice = privateKeyToAccount(generatePrivateKey());
    const bob = privateKeyToAccount(generatePrivateKey());

    // 1. Fresh unauthenticated context sees 404 Private Showcase
    const anonContext = await browser.newContext({
      viewport: isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    });
    const anonPage = await anonContext.newPage();
    try {
      await anonPage.goto(`/#/collector/${alice.address}`);
      await expect(anonPage.getByTestId("showcase-private-state")).toBeVisible();
      await expect(anonPage.getByTestId("showcase-private-state")).toContainText(/This Collector Showcase Is Private/i);
      await assertNoHorizontalOverflow(anonPage, `ShowcasePrivate (${testInfo.project.name})`);

      // 2. Seed 4 real paid slabs for Alice & 1 paid slab for Bob via harness backend
      const aliceSeedRes = await page.request.post(`${API_BASE}/__e2e/seed-paid-slabs`, {
        data: { wallet: alice.address, count: 4 },
      });
      expect(aliceSeedRes.status()).toBe(200);
      const aliceSeeded = (await aliceSeedRes.json()) as { pulls: Array<{ pullId: string }> };
      expect(aliceSeeded.pulls.length).toBe(4);

      const bobSeedRes = await page.request.post(`${API_BASE}/__e2e/seed-paid-slabs`, {
        data: { wallet: bob.address, count: 1 },
      });
      expect(bobSeedRes.status()).toBe(200);
      const bobSeeded = (await bobSeedRes.json()) as { pulls: Array<{ pullId: string }> };

      // Authenticate Alice in UI & check Owner Preview while private
      await attachMockWallet(page, alice);
      await page.goto("/");
      await connectMockWalletViaUi(page);

      await navigateToVaultSlabs(page, Boolean(isMobile));
      await page.getByTestId("toggle-showcase-settings-btn").click();
      const settingsCard = page.getByTestId("showcase-settings-card");
      await expect(settingsCard).toBeVisible();
      await assertNoHorizontalOverflow(page, `ShowcaseSettings (${testInfo.project.name})`);

      // Preview while still Private shows Owner Preview banner
      await settingsCard.getByRole("button", { name: "Preview" }).click();
      await expect(page.getByTestId("collector-showcase-page")).toBeVisible();
      await expect(page.getByTestId("collector-showcase-page")).toContainText(/Owner Preview/i);

      // Go back to Vault -> Showcase Settings and pin 3 slabs, verify 4th slab blocked at 3/3
      await page.getByRole("button", { name: "Back to SealPack" }).click();
      await navigateToVaultSlabs(page, Boolean(isMobile));
      await page.getByTestId("toggle-showcase-settings-btn").click();
      await expect(settingsCard).toBeVisible();

      const pinButtons = settingsCard.locator("button").filter({ hasNotText: /Public|Private|Copy|Preview|Save/ });
      const pinCount = await pinButtons.count();
      expect(pinCount).toBe(4);

      await pinButtons.nth(0).click();
      await pinButtons.nth(1).click();
      await pinButtons.nth(2).click();
      await expect(settingsCard).toContainText("Pinned Slabs (3/3)");

      // Attempt 4th pin -> rejected by UI validation, stays 3/3
      await pinButtons.nth(3).click();
      await expect(settingsCard).toContainText("Pinned Slabs (3/3)");
      await expect(page.getByText(/up to 3 featured slabs/i)).toBeVisible();

      // Backend API also rejects unowned featuredCardIds (Bob's card) with 400 SHOWCASE_INVALID
      const aliceToken = await authenticateApiSession(page, alice);
      const invalidShowcaseRes = await page.request.put(`${API_BASE}/api/showcase/me`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
        data: {
          wallet: alice.address,
          isPublic: true,
          displayName: "Bad Pin Check",
          bio: "",
          featuredCardIds: [bobSeeded.pulls[0].pullId],
        },
      });
      expect(invalidShowcaseRes.status()).toBe(400);
      const invalidJson = (await invalidShowcaseRes.json()) as { code?: string };
      expect(invalidJson.code).toBe("SHOWCASE_INVALID");

      // Fill Display Name + Bio, enable Public, and Save
      await settingsCard.getByPlaceholder("e.g. Arc Relic Hunter").fill("Arc Relic Hunter");
      await settingsCard
        .getByPlaceholder("Collecting Spark Cyber Relics & Daily Capsules")
        .fill("E2E verified vault gallery");
      await settingsCard.getByTestId("showcase-visibility-toggle").click();
      await expect(settingsCard.getByTestId("showcase-visibility-toggle")).toContainText("Public Enabled");
      await settingsCard.getByTestId("showcase-save-btn").click();
      await expect(page.getByText(/Public Collector Showcase published!/i)).toBeVisible();

      // 3. Unauthenticated context now sees Public Showcase with 3 pinned slabs (reload because same hash)
      await anonPage.reload();
      await expect(anonPage.getByTestId("collector-showcase-page")).toBeVisible();
      await expect(anonPage.getByTestId("collector-showcase-page")).toContainText("Arc Relic Hunter");
      await expect(anonPage.getByTestId("collector-showcase-page")).toContainText("E2E verified vault gallery");
      await expect(anonPage.getByTestId("collector-showcase-page")).toContainText("Featured Vault Slabs (3/3)");
      await assertNoHorizontalOverflow(anonPage, `ShowcasePublic (${testInfo.project.name})`);

      // 4. Ownership drift check: buyback one of the 3 pinned paid slabs -> public showcase drops 3 -> 2
      const savedShowcaseRes = await page.request.get(`${API_BASE}/api/showcase/${alice.address}`);
      const savedShowcase = (await savedShowcaseRes.json()) as {
        showcase: { featuredCards: Array<{ cardInstanceId: string }> };
      };
      expect(savedShowcase.showcase.featuredCards.length).toBe(3);
      const soldPinnedId = savedShowcase.showcase.featuredCards[0].cardInstanceId;

      const bbRes = await page.request.post(`${API_BASE}/__e2e/buyback-card`, {
        data: { wallet: alice.address, pullId: soldPinnedId },
      });
      expect(bbRes.status()).toBe(200);

      await anonPage.reload();
      await expect(anonPage.getByTestId("collector-showcase-page")).toContainText("Featured Vault Slabs (2/3)");
    } finally {
      await anonContext.close();
    }
  });
});
