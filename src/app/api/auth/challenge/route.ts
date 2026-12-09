import { randomBytes } from "node:crypto";
import { db } from "@/db";
import { challengeSchema } from "@/validators";
import { clientIp, rateLimit } from "@/lib/auth/rate-limit";

// Login challenges are keyed by their nonce: asking for a challenge never replaces another one, so
// a third party who knows a merchant's pubkey cannot invalidate the merchant's pending login. The
// rate limit is per client IP for the same reason (a per-pubkey bucket would let anyone exhaust a
// merchant's quota). Without a proxy IP header (local development) it falls back to the pubkey.
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { pubkey } = challengeSchema.parse(body);
    const ip = clientIp(request);
    if (!rateLimit(ip ? `challenge:ip:${ip}` : `challenge:pk:${pubkey}`, 10, 60_000)) {
      return Response.json({ error: "Rate limit exceeded" }, { status: 429 });
    }

    const nonce = randomBytes(32).toString("hex");
    const expiry = new Date(Date.now() + 30_000);

    // Delete stale challenges
    await db.challenge.deleteMany({
      where: { expiry: { lt: new Date() } },
    });

    const saved = await db.challenge.create({ data: { pubkey, nonce, expiry } });

    return Response.json(saved);
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }
}
