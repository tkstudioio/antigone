import { Ramps, type Wallet } from "@arkade-os/sdk";

import { parseDestination } from "@/lib/ark/payment-uri";

/**
 * Sends sats from `wallet` to an Arkade address (off-chain, instant) or to an on-chain address (a
 * collaborative exit: `Ramps.offboard`, settled in a batch). A BIP21 URI goes off-chain when it
 * carries an Ark address, on-chain otherwise. An amount in the URI wins over `amount`.
 */
export async function sendFromWallet(
  wallet: Wallet,
  { destination, amount }: { destination: string; amount: number }
): Promise<void> {
  const parsed = parseDestination(destination);
  if (!parsed) throw new Error("Address not recognized");
  const sats = parsed.amount ?? amount;
  if (!Number.isSafeInteger(sats) || sats <= 0) throw new Error("Enter an amount in sats");

  if (parsed.arkAddress) {
    await wallet.send({ address: parsed.arkAddress, amount: sats });
    return;
  }
  const info = await wallet.getOperatorInfo();
  await new Ramps(wallet).offboard(parsed.onchainAddress!, info.fees, BigInt(sats));
}
