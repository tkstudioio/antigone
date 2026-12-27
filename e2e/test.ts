import { test as base, expect } from "@playwright/test";

/**
 * Playwright's `test`, which also fails a test whose page threw, logged a console error or broke the
 * Content-Security-Policy (`src/lib/security-headers.ts`). Import `test` and `expect` from here.
 */
export const test = base.extend<{ pageProblems: string[] }>({
  pageProblems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on("pageerror", (error) => problems.push(`uncaught: ${error.stack ?? error.message}`));
      page.on("console", (message) => {
        if (message.type() === "error") problems.push(`console: ${message.text()}`);
      });
      await page.exposeFunction("reportCspViolation", (violation: string) => {
        problems.push(`CSP: ${violation}`);
      });
      await page.addInitScript(() => {
        document.addEventListener("securitypolicyviolation", (event) => {
          const { reportCspViolation } = window as unknown as {
            reportCspViolation: (violation: string) => void;
          };
          reportCspViolation(`${event.effectiveDirective} blocked ${event.blockedURI}`);
        });
      });

      await use(problems);

      expect(problems, "page errors, console errors and CSP violations").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
