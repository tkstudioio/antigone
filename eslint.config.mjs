import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  prettier,

  // The client without the column encryption (src/db/sealed-columns.ts): one import would store plaintext.
  {
    files: ["src/**", "scripts/**"],
    ignores: ["**/*.test.ts", "scripts/reencrypt-secrets.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@/db",
              importNames: ["rawDb"],
              message: "Use `db`: it encrypts and decrypts.",
            },
          ],
        },
      ],
    },
  },

  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    // `pnpm e2e:happy`'s own build directory.
    ".next-e2e/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Throwaway Arkade spike (gitignored).
    "spike/**",
  ]),
]);

export default eslintConfig;
