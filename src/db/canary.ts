import { rawDb } from "@/db";
import { hasKnownKey, isSealed } from "@/lib/crypto/symmetric";

const SAMPLE = 5;

/**
 * Throws when the database holds encrypted values and `AT_REST_KEY` is not the key of any of them: a server
 * started with the wrong key would read nothing, and write rows the right one cannot read. Looks at a few of
 * the oldest accounts, and only at which key they name, so one damaged row does not stop a start. A database
 * that does not answer is not this check's business.
 */
export async function assertKeyOpensDatabase(): Promise<void> {
  let sealed: string[];
  try {
    const rows = await rawDb.account.findMany({
      orderBy: { createdAt: "asc" },
      take: SAMPLE,
      select: { username: true },
    });
    sealed = rows.map((row) => row.username).filter(isSealed);
  } catch (error) {
    console.error("[at-rest] cannot check the key against the database", error);
    return;
  }
  if (sealed.length > 0 && !sealed.some(hasKnownKey)) {
    throw new Error(
      "AT_REST_KEY is not the key this database was encrypted with (docs/data.md#rotating-at_rest_key)"
    );
  }
}
