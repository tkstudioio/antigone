import { beforeAll, describe, expect, it } from "vitest";
import { signMessage } from "@/lib/auth/signature";
import { currentAudience } from "@/lib/auth/audience";
import { loginChallengeMessage } from "@/lib/auth/signed-envelope";
import { testKey } from "@/test/sign-request";

type Db = typeof import("@/db").db;
let db: Db;
let POST: typeof import("@/app/api/auth/challenge/route").POST;
let authorize: (credentials: Record<string, string>) => Promise<unknown>;

beforeAll(async () => {
  process.env.NEXTAUTH_SECRET = "test-secret";
  ({ db } = await import("@/db"));
  ({ POST } = await import("@/app/api/auth/challenge/route"));
  const { authOptions } = await import("@/lib/auth-options");
  const provider = authOptions.providers[0] as unknown as {
    options: { authorize: (c: Record<string, string>) => Promise<unknown> };
  };
  authorize = (credentials) => provider.options.authorize(credentials);
});

let ipCounter = 0;
/** A fresh client IP per call site, so the in-memory rate limiter never leaks between tests. */
const freshIp = () => `198.51.100.${++ipCounter}`;

function challenge(pubkey: string, ip: string) {
  return POST(
    new Request("http://localhost/api/auth/challenge", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ pubkey }),
    })
  );
}

describe("POST /api/auth/challenge", () => {
  it("keys challenges by nonce: a third party cannot replace the merchant's challenge", async () => {
    const merchant = testKey();
    await db.account.create({ data: { pubkey: merchant.pubkey, username: "merchant" } });

    const mine = await challenge(merchant.pubkey, freshIp());
    expect(mine.status).toBe(200);
    const { nonce } = (await mine.json()) as { nonce: string };

    // Someone else asks for challenges for the same pubkey from elsewhere.
    for (let i = 0; i < 3; i++) {
      expect((await challenge(merchant.pubkey, freshIp())).status).toBe(200);
    }
    expect(await db.challenge.count({ where: { pubkey: merchant.pubkey } })).toBe(4);

    // The merchant's own challenge is still there and logs in.
    const signature = signMessage(
      loginChallengeMessage(currentAudience(), nonce, merchant.pubkey),
      merchant.privateKey
    );
    await expect(authorize({ pubkey: merchant.pubkey, nonce, signature })).resolves.toMatchObject({
      pubkey: merchant.pubkey,
    });
  });

  it("rate-limits per client IP, not per pubkey", async () => {
    const victim = testKey();
    const attackerIp = freshIp();
    for (let i = 0; i < 10; i++) {
      expect((await challenge(victim.pubkey, attackerIp)).status).toBe(200);
    }
    expect((await challenge(victim.pubkey, attackerIp)).status).toBe(429);
    // The same pubkey from another client is unaffected.
    expect((await challenge(victim.pubkey, freshIp())).status).toBe(200);
  });
});
