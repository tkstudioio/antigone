// Raw SQL on the run's own database, for what no page can set up or show. Sealed columns read and write
// as they are stored (docs/data.md#encryption-at-rest).
import { Client } from "pg";
import { runValue } from "./ports";

export async function sql<T>(query: string, params?: unknown[]): Promise<T[]> {
  const client = new Client({ connectionString: runValue("E2E_DATABASE_URL") });
  await client.connect();
  try {
    return (await client.query(query, params)).rows as T[];
  } finally {
    await client.end();
  }
}
