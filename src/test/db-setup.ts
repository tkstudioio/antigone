import { afterAll, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { SEALED_MODELS } from "@/db/sealed-columns";

// After every db test file, whatever flows it ran: no listed column may hold plaintext. A test that
// writes some on purpose removes it. Raw SQL, so nothing decrypts on the way.
afterAll(async () => {
  const { rawDb } = await import("@/db");
  for (const { table, key, columns } of Object.values(SEALED_MODELS)) {
    for (const column of Object.values(columns)) {
      const rows = await rawDb.$queryRaw<{ key: string }[]>`
        SELECT ${Prisma.raw(`"${key}"`)} AS key FROM ${Prisma.raw(`"${table}"`)}
        WHERE ${Prisma.raw(`"${column}"`)} IS NOT NULL
          AND ${Prisma.raw(`"${column}"`)} NOT LIKE 'enc:%'`;
      expect(rows, `plaintext in ${table}.${column}`).toEqual([]);
    }
  }
  const unsealed = await rawDb.payment.count({ where: { termsMac: null } });
  expect(unsealed, "payments without a seal").toBe(0);
});
