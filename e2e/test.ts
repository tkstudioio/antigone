import {
  test as base,
  expect,
  type BrowserContext,
  type ConsoleMessage,
  type Page,
} from "@playwright/test";
import { createFundedWallet, type TestWallet } from "../scripts/lib/test-wallet";
import { APP_URL, newClientAddress, OPERATOR_URL } from "./ports";

/**
 * For all the tests of a file. The most one needs is 8,000 (`wallet-money.spec.ts`: two deposits of 5,000, and
 * 2,000 come back in between), and the faucet has a daily limit.
 */
const WALLET_FUNDS = 10_000;

/** What a signed-in page logs because no operator answers: its wallet cannot start or follow coins. */
function isOperatorOffline(message: ConsoleMessage) {
  return (
    message.location().url.startsWith(`${OPERATOR_URL}/`) ||
    message.text().startsWith("Wallet init failed (operator unreachable?)") ||
    message.text().startsWith("ContractWatcher connection failed: ProviderUnavailableError")
  );
}

/**
 * Each test is a client of its own: the sign-in limit (10 a minute per address) would otherwise be
 * shared by all of them, and by quick reruns in `--ui`. On the app's API only: another origin would
 * refuse the header.
 */
async function ownClientAddress(context: BrowserContext) {
  const address = newClientAddress();
  await context.route(`${APP_URL}/api/**`, (route) =>
    route.continue({ headers: { ...route.request().headers(), "x-real-ip": address } })
  );
}

/** Answers for the block explorer the wallet reads, a public server: no coins, no history, one block. */
async function emptyExplorer(context: BrowserContext) {
  const block = {
    id: "00".repeat(32),
    height: 1,
    timestamp: 1_700_000_000,
    mediantime: 1_700_000_000,
  };
  await context.route("https://mempool.mutinynet.arkade.sh/**", (route) =>
    route.fulfill({
      json: new URL(route.request().url()).pathname.endsWith("/blocks") ? [block] : [],
      headers: { "access-control-allow-origin": "*" },
    })
  );
  // Open and silent: no message ever comes.
  await context.routeWebSocket("wss://mempool.mutinynet.arkade.sh/**", () => {});
}

/** Only the operator's info, enough for addresses and fees: a test's wallets are not mutinynet's business. */
async function noOperator(context: BrowserContext) {
  await context.route(`${OPERATOR_URL}/**`, (route) =>
    new URL(route.request().url()).pathname === "/v1/info"
      ? route.continue()
      : route.abort("connectionrefused")
  );
}

/** What a test's browsers report, and the console errors it expects. */
type Errors = { problems: string[]; allowed: AllowedError[] };

/** A console error by its text and, for a request that failed, by the address asked for. */
type AllowedError = { text: RegExp; url?: RegExp };

// `search`, unlike `test`, does not depend on where a global pattern stopped last.
const isAllowed = (message: ConsoleMessage, { text, url }: AllowedError) =>
  message.text().search(text) >= 0 && (!url || message.location().url.search(url) >= 0);

/** Prepares a browser for a test and collects in `problems` what goes wrong in its page. */
async function preparePage(
  page: Page,
  { problems, allowed }: Errors,
  options: { operatorOffline: boolean; mutinynet: boolean }
) {
  const context = page.context();
  await ownClientAddress(context);
  await emptyExplorer(context);
  if (!options.mutinynet) await noOperator(context);
  page.on("pageerror", (error) => problems.push(`uncaught: ${error.stack ?? error.message}`));
  page.on("console", (message) => {
    if (options.operatorOffline && isOperatorOffline(message)) return;
    if (allowed.some((error) => isAllowed(message, error))) return;
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });
  await page.exposeFunction("reportCspViolation", (violation: string) => {
    problems.push(`CSP: ${violation}`);
  });
  await page.addInitScript(() => {
    // The badge of `next dev` covers what is in the bottom left corner (the account menu). What it
    // would report fails the test anyway.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("nextjs-portal { display: none }");
    document.adoptedStyleSheets.push(sheet);

    document.addEventListener("securitypolicyviolation", (event) => {
      const { reportCspViolation } = window as unknown as {
        reportCspViolation: (violation: string) => void;
      };
      reportCspViolation(`${event.effectiveDirective} blocked ${event.blockedURI}`);
    });
  });
}

/**
 * The setup runs once per Playwright process. A `--ui` window left open while the setup changed goes on
 * with the old app, but with the new tests: better said at once than as a timeout.
 */
async function assertSetupRunning() {
  const info = await fetch(`${OPERATOR_URL}/v1/info`).catch(() => null);
  if (info?.ok) return;
  throw new Error(
    `The stand-in operator does not answer at ${OPERATOR_URL}: the app was started by an older setup, ` +
      "or none. Close Playwright (the --ui window too) and start it again."
  );
}

/** The operator's indexer, through the stand-in: any answer will do. */
async function assertMutinynet() {
  const answer = await fetch(`${OPERATOR_URL}/v1/indexer/vtxos`).catch(() => null);
  if (answer && answer.status < 500) return;
  throw new Error(
    "Mutinynet's operator does not answer: it is down, or the app was started by an older setup " +
      "(close Playwright, the --ui window too, and start it again)."
  );
}

/**
 * Playwright's `test`, which also fails a test whose page threw, logged a console error or broke the
 * Content-Security-Policy (`src/lib/security-headers.ts`). Import `test` and `expect` from here.
 * A test that signs in says `test.use({ operatorOffline: true })`: the errors of the missing operator,
 * and only those, are then expected. One that moves test sats says `test.use({ mutinynet: true })` and
 * reaches the real operator; `wallet` has test sats to pay with. `openBrowser` opens another browser, which
 * shares nothing with `page`; `customerPage` is one of them. A test that provokes a console error says which
 * with `allowErrors`; uncaught exceptions and CSP violations fail it all the same.
 */
export const test = base.extend<
  {
    operatorOffline: boolean;
    mutinynet: boolean;
    pageProblems: string[];
    allowedErrors: AllowedError[];
    allowErrors: (text: RegExp, url?: RegExp) => void;
    openBrowser: () => Promise<Page>;
    customerPage: Page;
    wallet: TestWallet;
  },
  { setupRunning: void; walletFor: (file: string) => Promise<TestWallet> }
>({
  setupRunning: [
    async ({}, use) => {
      await assertSetupRunning();
      await use();
    },
    { scope: "worker", auto: true },
  ],
  // One for all the tests of a file, which run in turn: the sats take a minute or more to arrive. The next
  // file gets its own, also when the same worker runs it.
  walletFor: [
    async ({}, provide) => {
      let last: { file: string; wallet: TestWallet } | null = null;
      await provide(async (file) => {
        if (last?.file === file) return last.wallet;
        await last?.wallet.close();
        last = null;
        const wallet = await createFundedWallet(WALLET_FUNDS);
        last = { file, wallet };
        return wallet;
      });
      await (last as { wallet: TestWallet } | null)?.wallet.close();
    },
    { scope: "worker" },
  ],
  wallet: [
    async ({ walletFor }, provide, testInfo) => {
      await provide(await walletFor(testInfo.file));
    },
    { timeout: 240_000 },
  ],
  operatorOffline: [false, { option: true }],
  mutinynet: [false, { option: true }],
  allowedErrors: async ({}, provide) => {
    await provide([]);
  },
  allowErrors: async ({ allowedErrors }, provide) => {
    await provide((text, url) => allowedErrors.push({ text, url }));
  },
  pageProblems: [
    async ({ page, allowedErrors, operatorOffline, mutinynet }, use) => {
      if (mutinynet) await assertMutinynet();
      const problems: string[] = [];
      const errors = { problems, allowed: allowedErrors };
      await preparePage(page, errors, { operatorOffline, mutinynet });

      await use(problems);

      expect(problems, "page errors, console errors and CSP violations").toEqual([]);
    },
    { auto: true },
  ],
  openBrowser: async (
    { browser, contextOptions, pageProblems, allowedErrors, operatorOffline, mutinynet },
    provide
  ) => {
    const contexts: BrowserContext[] = [];
    await provide(async () => {
      const context = await browser.newContext(contextOptions);
      contexts.push(context);
      const page = await context.newPage();
      const errors = { problems: pageProblems, allowed: allowedErrors };
      await preparePage(page, errors, { operatorOffline, mutinynet });
      return page;
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
  customerPage: async ({ openBrowser }, provide) => {
    await provide(await openBrowser());
  },
});

export { expect };
