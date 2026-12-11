import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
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
          if (method === "eth_chainId") return chainHex;
          if (method === "net_version") return String(parseInt(chainHex, 16));
          if (method === "wallet_requestPermissions") return [{ parentCapability: "eth_accounts" }];
          if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") {
            emit("chainChanged", chainHex);
            return null;
          }
          if (method === "personal_sign") {
            const msg = String(args?.params?.[0] ?? "");
            return (window as unknown as { __e2ePersonalSign: (m: string) => Promise<string> }).__e2ePersonalSign(msg);
          }
          if (method === "eth_call") return "0x" + (25_000_000n).toString(16).padStart(64, "0");
          if (method === "eth_blockNumber") return "0x7a120";
          throw new Error(`Unsupported mock wallet method: ${method}`);
        },
      };

      (window as unknown as { ethereum: unknown }).ethereum = provider;
      const announceInfo = {
        uuid: "e2e-sealpack-mock-wallet-page",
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

async function clickSidebarModule(page: Page, testId: string, isMobile: boolean) {
  const btn = page.getByTestId(testId);
  if (isMobile || !(await btn.isVisible().catch(() => false))) {
    await page.getByTestId("header-mobile-menu-btn").click();
  }
  await btn.click();
}

test.describe("SealPack Full-Stack Pagination E2E (Desktop & Mobile)", () => {
  test.beforeEach(async ({ request }) => {
    const r = await request.post(`${API_BASE}/__e2e/reset-clock`);
    expect(r.status()).toBe(200);
  });

  test("Collection pagination (12/24/48, filter reset), DeckBuilder search+picker pagination, Activity & Leaderboard mobile responsiveness", async ({
    page,
    isMobile,
  }, testInfo) => {
    const alice = privateKeyToAccount(generatePrivateKey());
    const aliceToken = await authenticateApiSession(page, alice);

    // Seed 15 slabs across 3 combos (10 Spark + 5 Nova) so Collection > 12 and DeckBuilder > 12
    for (let i = 0; i < 3; i++) {
      const rip = await page.request.post(`${API_BASE}/api/packs/rip`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
        data: {
          machineId: i < 2 ? "spark" : "nova",
          playerWallet: alice.address,
          txHash: `0x${randomBytes(32).toString("hex")}`,
          quantity: 5,
        },
      });
      expect(rip.status()).toBe(200);
    }

    await attachMockWallet(page, alice);
    await page.goto("/");
    await connectMockWalletViaUi(page);

    // 1. Navigate to My Slabs & verify page 1 has 12 cards and summary "Showing 1–12 of 15 slabs"
    await clickSidebarModule(page, "sidebar-module-vault", Boolean(isMobile));
    await expect(page.getByTestId("collection-filter-bar")).toBeVisible();
    await expect(page.getByTestId("collection-pagination")).toBeVisible();
    await expect(page.getByTestId("collection-pagination-summary")).toContainText(/1–12.*15/);
    await expect(page.locator('[data-testid^="inventory-card-"]')).toHaveCount(12);
    await assertNoHorizontalOverflow(page, `Collection Page 1 (${testInfo.project.name})`);

    // Page 2 shows remaining 3 cards ("13–15 of 15")
    await page.getByTestId("collection-pagination-next").click();
    await expect(page.getByTestId("collection-pagination-summary")).toContainText(/13–15.*15/);
    await expect(page.locator('[data-testid^="inventory-card-"]')).toHaveCount(3);

    // Change page size to 24 -> resets to page 1 and displays all 15 slabs
    await page.getByTestId("collection-pagination-size").selectOption("24");
    await expect(page.locator('[data-testid^="inventory-card-"]')).toHaveCount(15);

    // Switch back to 12 -> paginate to page 2 -> filter by Nova resets back to page 1 with 5 cards
    await page.getByTestId("collection-pagination-size").selectOption("12");
    await page.getByTestId("collection-pagination-next").click();
    await expect(page.locator('[data-testid^="inventory-card-"]')).toHaveCount(3);
    await page.getByTestId("collection-set-nova").click();
    await expect(page.locator('[data-testid^="inventory-card-"]')).toHaveCount(5);

    // 2. Navigate to Gacha -> Deck Duel -> Deck Builder picker pagination (>12 slabs) + search
    await clickSidebarModule(page, "sidebar-module-gacha", Boolean(isMobile));
    await page.getByTestId("tab-deck-duel").click();
    await expect(page.getByTestId("deck-duel-view")).toBeVisible();
    await page.getByTestId("duel-subtab-builder").click();
    await expect(page.getByTestId("deck-picker-pagination")).toBeVisible();
    await expect(page.getByTestId("deck-picker-pagination-summary")).toContainText(/1–12.*15/);
    await page.getByTestId("deck-picker-pagination-next").click();
    await expect(page.getByTestId("deck-picker-pagination-summary")).toContainText(/13–15.*15/);
    await assertNoHorizontalOverflow(page, `Deck Builder Picker (${testInfo.project.name})`);

    // Search resets picker cleanly
    await page.getByTestId("deck-picker-search").fill("common");
    await expect(page.getByTestId("deck-slab-picker")).toBeVisible();

    // 3. Navigate to Explorer (defaults to Unified Activity Feed) -> Leaderboard
    await clickSidebarModule(page, "sidebar-module-explorer", Boolean(isMobile));
    await expect(page.getByTestId("activity-feed-view")).toBeVisible();
    await assertNoHorizontalOverflow(page, `Activity Feed (${testInfo.project.name})`);

    await page.getByTestId("tab-leaderboard").click();
    await expect(page.getByTestId("leaderboard-view")).toBeVisible();
    await assertNoHorizontalOverflow(page, `Leaderboard (${testInfo.project.name})`);
  });
});
