// Test sats on mutinynet: `pnpm faucet login | limits | send <address> [sats] | check`.
// docs/testing.md#test-sats
import {
  CREDENTIAL_FILE,
  faucetLimits,
  loginWithGithub,
  requestSats,
  saveGithubToken,
} from "./lib/faucet";
import { createFundedWallet, DEFAULT_FUNDS, openTestWallet } from "./lib/test-wallet";

const USAGE = `pnpm faucet login                  log in with GitHub, once (saved in ${CREDENTIAL_FILE})
pnpm faucet limits                 what is left of today's sats
pnpm faucet send <address> [sats]  send sats to a Bitcoin address (default ${DEFAULT_FUNDS})
pnpm faucet check                  prove it works: fund a new wallet and pay 1,000 sats from it`;

async function main([command, ...args]: string[]) {
  switch (command) {
    case "login": {
      const token = await loginWithGithub((url, code) =>
        console.log(`Open ${url} and enter the code ${code}\nWaiting…`)
      );
      saveGithubToken(token);
      console.log(`Logged in. Token saved in ${CREDENTIAL_FILE}`);
      return;
    }
    case "limits": {
      const { remaining, daily } = await faucetLimits();
      console.log(`${remaining} of ${daily} sats left in the last 24 hours`);
      return;
    }
    case "send": {
      const [address = "", amount = String(DEFAULT_FUNDS)] = args;
      const sats = Number(amount);
      if (!address.startsWith("tb1")) throw new Error("Not a mutinynet Bitcoin address (tb1…)");
      if (!Number.isSafeInteger(sats) || sats <= 0) throw new Error("sats: a whole number above 0");
      console.log(`Sent ${sats} sats: ${await requestSats(address, sats)}`);
      return;
    }
    case "check": {
      const wallet = await createFundedWallet(2_000);
      const receiver = await openTestWallet("01".repeat(32));
      try {
        console.log(`Funded: ${await wallet.balance()} sats at ${wallet.address}`);
        console.log(`Paid 1000 sats: ${await wallet.pay(receiver.address, 1_000)}`);
      } finally {
        await Promise.all([wallet.close(), receiver.close()]);
      }
      return;
    }
    default:
      console.log(USAGE);
      process.exitCode = command ? 1 : 0;
  }
}

main(process.argv.slice(2)).then(
  () => process.exit(),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
);
