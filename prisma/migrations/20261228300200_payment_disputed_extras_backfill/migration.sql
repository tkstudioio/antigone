-- Settled payments that may still have a second disputed coin, which nothing looked after until now: the
-- buyer was seen paying twice, or reported a problem. An empty list puts them on the watch list for one
-- read of their coins: the next syncs record what is left there, or clear it.
-- However old: no age proves a coin expired, since anybody can have renewed it by hand. So that a long
-- list of old payments does not go ahead of money already waiting, they join the tick's queue now
-- (`watched_at`). Left out: payments with neither sign of a second coin.
UPDATE "payment" SET "disputed_extras" = '[]', "watched_at" = now() AT TIME ZONE 'UTC'
WHERE "status" IN ('released', 'refunded', 'resolved')
  AND "disputed_extras" IS NULL
  AND "contract_address" IS NOT NULL
  AND "contract_params" IS NOT NULL
  AND "dispute_script" IS NOT NULL
  AND "contract_leaves" IS NOT NULL
  AND ("flag" LIKE '%extra_coin%' OR "dispute_action_id" IS NOT NULL);
