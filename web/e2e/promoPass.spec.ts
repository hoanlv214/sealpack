import { expect, test, type Page } from "@playwright/test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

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
        uuid: "e2e-sealpack-mock-wallet-promo",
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

async function openPromoPassModal(page: Page, isMobile: boolean) {
  await page.getByTestId("app-header").waitFor({ state: "visible", timeout: 15_000 });
  const btn = page.getByTestId("sidebar-promo-pass-btn");
  if (isMobile) {
    await page.getByTestId("header-mobile-menu-btn").click();
  }
  await expect(btn).toBeVisible({ timeout: 10_000 });
  await btn.click();
  await expect(page.getByTestId("promo-pass-modal")).toBeVisible();
}

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(dims.scrollWidth, `${label} horizontal overflow`).toBeLessThanOrEqual(dims.innerWidth + 2);
}

test.describe("Promo Pass Modal Wallet State E2E (Desktop & Mobile)", () => {
  test("Disconnected shows Connect Wallet prompt; Connected real wallet shows connected banner without Connect prompt", async ({
    browser,
    page,
    isMobile,
  }, testInfo) => {
    // 1. Disconnected visitor -> shows "Try SealPack without a Wallet" + Connect Wallet button
    const anonCtx = await browser.newContext({
      viewport: isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    });
    const anonPage = await anonCtx.newPage();
    try {
      await anonPage.goto("/");
      await openPromoPassModal(anonPage, Boolean(isMobile));
      await expect(anonPage.getByTestId("promo-pass-modal")).toContainText("Try SealPack without a Wallet");
      await expect(anonPage.getByTestId("promo-pass-connect-btn")).toBeVisible();
      await expect(anonPage.getByTestId("promo-wallet-connected-banner")).toHaveCount(0);
      await assertNoHorizontalOverflow(anonPage, `PromoPass Disconnected (${testInfo.project.name})`);
    } finally {
      await anonCtx.close();
    }

    // 2. Connected real wallet -> shows connected banner, no Connect Wallet button, Manage/Back actions
    const alice = privateKeyToAccount(generatePrivateKey());
    const shortAlice = `${alice.address.slice(0, 6)}…${alice.address.slice(-4)}`;
    await attachMockWallet(page, alice);
    await page.goto("/");
    await connectMockWalletViaUi(page);

    await openPromoPassModal(page, Boolean(isMobile));
    const modal = page.getByTestId("promo-pass-modal");
    await expect(modal).toContainText("WALLET CONNECTED");
    await expect(modal).not.toContainText("Try SealPack without a Wallet");
    await expect(page.getByTestId("promo-wallet-connected-banner")).toBeVisible();
    await expect(page.getByTestId("promo-wallet-connected-banner")).toContainText(shortAlice);
    await expect(page.getByTestId("promo-pass-connect-btn")).toHaveCount(0);
    await expect(page.getByTestId("promo-manage-wallet-btn")).toBeVisible();
    await expect(page.getByTestId("promo-back-to-app-btn")).toBeVisible();
    await expect(page.getByTestId("promo-pass-submit-btn")).toContainText("Switch to Promo Pass");
    await assertNoHorizontalOverflow(page, `PromoPass Connected (${testInfo.project.name})`);

    await page.getByTestId("promo-back-to-app-btn").click();
    await expect(modal).toHaveCount(0);
  });

  test("Recovers Admin Manage tab on modal open after transient eligibility 503 and preserves Redeem tab selection", async ({
    page,
    isMobile,
  }, testInfo) => {
    const admin = privateKeyToAccount(generatePrivateKey());
    let eligibilityCalls = 0;
    await page.route("**/api/admin/promo-codes/eligibility**", async (route) => {
      eligibilityCalls += 1;
      // Fail first two attempts (initial auto-check + its 1.2s retry) to simulate Render cold-start/redeploy
      if (eligibilityCalls <= 2) {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ ok: false, error: "Service warming up" }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, isAdminWallet: true }),
      });
    });

    await attachMockWallet(page, admin);
    await page.goto("/");
    await connectMockWalletViaUi(page);

    // Opening modal triggers onRefreshAdminEligibility, recovers Admin Manage tab automatically
    await openPromoPassModal(page, Boolean(isMobile));
    await expect(page.getByTestId("promo-tab-admin")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("promo-pass-modal")).toContainText("Signed Wallet Admin");

    // Switching to Redeem Code stays on Redeem (does not snap back to Admin tab)
    await page.getByTestId("promo-tab-redeem").click();
    await expect(page.getByTestId("promo-wallet-connected-banner")).toBeVisible();
    await page.waitForTimeout(300);
    await expect(page.getByTestId("promo-wallet-connected-banner")).toBeVisible();
    await assertNoHorizontalOverflow(page, `PromoPass Admin Recovery (${testInfo.project.name})`);
  });

  test("Admin can generate N (e.g. 10) random Promo Codes in one batch with Copy All & Download actions", async ({
    page,
    isMobile,
  }, testInfo) => {
    const admin = privateKeyToAccount(generatePrivateKey());
    let capturedChallengeBody: Record<string, unknown> | null = null;
    let capturedCreateBody: Record<string, unknown> | null = null;

    await page.route("**/api/admin/promo-codes/eligibility**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, isAdminWallet: true }),
      });
    });

    await page.route("**/api/admin/promo-codes/challenge", async (route) => {
      capturedChallengeBody = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          action: "CREATE_PROMO_CODES_BATCH",
          summary: "BATCH_QTY=10 PREFIX=ARC MAX_USES=25 EXPIRES=72H",
          nonce: "batch-e2e-nonce",
          wallet: admin.address.toLowerCase(),
          message: `SealPack Admin Authorization\nAction: CREATE_PROMO_CODES_BATCH\nTarget: BATCH_QTY=10 PREFIX=ARC MAX_USES=25 EXPIRES=72H\nAdmin Wallet: ${admin.address.toLowerCase()}`,
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        }),
      });
    });

    const mockPlainCodes = Array.from({ length: 10 }, (_, i) => `ARC-E2E${String(i + 1).padStart(2, "0")}XY`);
    const mockDtos = mockPlainCodes.map((plain, i) => ({
      codeHash: String(i + 1).padStart(64, "a"),
      promoLabel: `PASS-B${String(i + 1).padStart(5, "0")}`,
      maxUses: 25,
      usedCount: 0,
      remaining: 25,
      note: "Batch QA",
      createdByWallet: admin.address.toLowerCase(),
      expiresAt: null,
      revokedAt: null,
      revokedByWallet: null,
      createdAt: new Date().toISOString(),
      status: "ACTIVE",
      source: "database",
    }));

    await page.route("**/api/admin/promo-codes", async (route) => {
      if (route.request().method() === "POST") {
        capturedCreateBody = route.request().postDataJSON() as Record<string, unknown>;
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            count: 10,
            promoCode: mockDtos[0],
            promoCodes: mockDtos,
            plainCodes: mockPlainCodes,
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, codes: mockDtos }),
      });
    });

    await attachMockWallet(page, admin);
    await page.goto("/");
    await connectMockWalletViaUi(page);

    await openPromoPassModal(page, Boolean(isMobile));
    await expect(page.getByTestId("promo-tab-admin")).toBeVisible({ timeout: 10_000 });

    await page.getByTestId("admin-promo-qty-preset-10").click();
    await expect(page.getByTestId("admin-promo-qty-input")).toHaveValue("10");
    await page.getByTestId("admin-promo-prefix-input").fill("ARC");
    await expect(page.getByTestId("admin-promo-create-btn")).toContainText("Generate 10 Random Codes");

    await page.getByTestId("admin-promo-create-btn").click();

    await expect(page.getByTestId("admin-promo-created-banner")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("admin-promo-created-banner")).toContainText("10 Promo Codes Active Immediately");
    await expect(page.getByTestId("admin-promo-copy-all-btn")).toBeVisible();
    await expect(page.getByTestId("admin-promo-download-btn")).toBeVisible();
    await expect(page.getByTestId("admin-promo-batch-list")).toContainText("ARC-E2E01XY");
    await expect(page.getByTestId("admin-promo-batch-list")).toContainText("ARC-E2E10XY");

    expect(capturedChallengeBody?.action).toBe("CREATE_PROMO_CODES_BATCH");
    expect(capturedChallengeBody?.quantity).toBe(10);
    expect(capturedChallengeBody?.prefix).toBe("ARC");
    expect(capturedCreateBody?.action).toBe("CREATE_PROMO_CODES_BATCH");
    expect(capturedCreateBody?.quantity).toBe(10);
    expect(capturedCreateBody?.prefix).toBe("ARC");

    await assertNoHorizontalOverflow(page, `PromoPass Batch Create (${testInfo.project.name})`);
  });
});
