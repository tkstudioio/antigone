/**
 * Dev seed for the admin disputes pages: one `disputed` payment and one `swept`-flagged payment
 * for a throwaway merchant, in the database DATABASE_URL points at. Run explicitly only:
 *
 *   pnpm db:seed:dispute
 *
 * Every run adds a new merchant and two payments; nothing existing is touched. A database that is not
 * on localhost is refused unless `--allow-remote-db` (or `ALLOW_REMOTE_DB=true`) is given.
 */
import { randomBytes } from "node:crypto";
import { db } from "./index";
import { assertLocalDatabase } from "./local-database";

async function main() {
  assertLocalDatabase(process.env.DATABASE_URL);
  const tag = randomBytes(4).toString("hex");
  const pubkey = "02" + randomBytes(32).toString("hex"); // seed only: not a usable key
  await db.account.create({ data: { pubkey, username: `seed-${tag}` } });
  const action = await db.signedAction.create({
    data: {
      pubkey,
      method: "PUT",
      path: "/api/merchant/settings",
      ts: BigInt(Date.now()),
      nonce: randomBytes(16).toString("hex"),
      bodySha256: "00",
      body: "{}",
      signature: "00",
    },
  });
  await db.merchant.create({
    data: {
      pubkey,
      displayName: `Seed shop ${tag}`,
      payoutAddress: "tark1seed",
      settingsActionId: action.id,
    },
  });

  const base = {
    merchantPubkey: pubkey,
    nonce: randomBytes(32).toString("hex"),
    amount: 100_000,
    fee: 2_500,
    feeBps: 250,
    successUrl: "https://example.com/ok",
    cancelUrl: "https://example.com/cancel",
    artifact: "{}",
    disputedArtifact: "{}",
    expiresAt: new Date(Date.now() + 3_600_000),
    paidAmount: BigInt(100_000),
    coinOutpoint: `${randomBytes(32).toString("hex")}:0`,
  };
  const day = 86_400_000;
  const disputed = await db.payment.create({
    data: {
      ...base,
      id: `pay_${randomBytes(16).toString("hex")}`,
      description: "Seed: disputed payment",
      status: "disputed",
      arbitrateBy: new Date(Date.now() + 3 * day),
    },
  });
  const swept = await db.payment.create({
    data: {
      ...base,
      id: `pay_${randomBytes(16).toString("hex")}`,
      nonce: randomBytes(32).toString("hex"),
      coinOutpoint: `${randomBytes(32).toString("hex")}:0`,
      description: "Seed: swept payment",
      status: "paid",
      flags: "swept",
      arbitrateBy: new Date(Date.now() + 5 * day),
    },
  });
  console.log(`seeded disputed ${disputed.id} and swept ${swept.id}`);
}

main().finally(() => db.$disconnect());
