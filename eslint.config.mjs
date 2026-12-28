import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  prettier,

  // The client without the column encryption (src/db/sealed-columns.ts) would store plaintext. By name, so that
  // relative and dynamic imports are caught too.
  {
    files: ["src/**", "scripts/**"],
    ignores: [
      "**/*.test.ts",
      "src/test/**",
      "src/db/index.ts",
      "src/db/canary.ts",
      "scripts/reencrypt-secrets.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Identifier[name='rawDb'], Literal[value='rawDb']",
          message: "Use `db` (or `lenientDb` to show things): it encrypts and decrypts.",
        },
      ],
    },
  },

  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    // Git worktrees: whole copies of the repo, build output included. Each is linted from its own root.
    ".claude/worktrees/**",
    // The build directories of `pnpm e2e:happy` and `pnpm e2e:dispute`.
    ".next-e2e*/**",
    // `pnpm test:e2e`: its build directories (one per profile) and what it reports.
    ".next-playwright*/**",
    "playwright-report*/**",
    "test-results*/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Throwaway Arkade spike (gitignored).
    "spike/**",
  ]),
]);

export default eslintConfig;
