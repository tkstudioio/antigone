import { getPublicConfig } from "@/lib/backend/query-settings";
import { config } from "@/lib/config";

// Unauthenticated and free of secrets: the arbiter key and the signed fee-address action are what
// the buyer's browser needs to verify the fee script of a payment (the server cannot swap it).
export async function GET() {
  return Response.json(await getPublicConfig(config.network));
}
