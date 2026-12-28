// A throwaway Arkade wallet on mutinynet, filled by the faucet. docs/testing.md#test-sats
import { randomBytes } from "node:crypto";
import {
  InMemoryContractRepository,
  InMemoryWalletRepository,
  Ramps,
  SingleKey,
  Wallet,
} from "@arkade-os/sdk";
import { FaucetError, requestSats } from "./faucet";

const MUTINYNET_OPERATOR = "https://mutinynet.arkade.sh";
/** Test payments are 1,000 to 2,000 sats. */
export const DEFAULT_FUNDS = 20_000;
/** Measured: 46 s, half for the block that confirms the sats and half for the operator's next batch. */
const ARRIVAL_TIMEOUT_MS = 180_000;
/** The operator and the explorer answer 429 to who asks too often. */
const POLL_MS = 3_000;

const createWallet = (privateKey: string) =>
  Wallet.create({
    identity: SingleKey.fromHex(privateKey),
    service: { operatorUrl: MUTINYNET_OPERATOR },
    storage: {
      walletRepository: new InMemoryWalletRepository(),
      contractRepository: new InMemoryContractRepository(),
    },
  });

async function wrap(wallet: Wallet, privateKey: string) {
  return {
    privateKey,
    address: await wallet.getAddress(),
    balance: async () => Number((await wallet.getBalance()).available),
    /** Where the wallet receives on-chain. */
    boardingAddress: await wallet.getBoardingAddress(),
    /** `balance` and what is still on-chain, at `boardingAddress`. */
    totalBalance: async () => Number((await wallet.getBalance()).total),
    /** Pays an Arkade address; returns the Arkade transaction id. */
    pay: (address: string, sats: number) => wallet.send({ address, amount: sats }),
    /** Stops what the SDK runs in the background, which would keep the process alive. */
    close: () => wallet.dispose(),
  };
}

export type TestWallet = Awaited<ReturnType<typeof wrap>>;

/** The wallet of a key. Two of the same key must not pay at the same time: they may pick the same coin. */
export async function openTestWallet(privateKey: string): Promise<TestWallet> {
  return wrap(await createWallet(privateKey), privateKey);
}

/**
 * A new wallet with `sats` from the faucet, ready to pay. It takes about a minute: the faucet pays on-chain
 * and the sats enter Arkade with the operator's next batch.
 */
export async function createFundedWallet(sats = DEFAULT_FUNDS): Promise<TestWallet> {
  const privateKey = randomBytes(32).toString("hex");
  const wallet = await createWallet(privateKey);
  try {
    let problem: unknown;
    try {
      await requestSats(await wallet.getBoardingAddress(), sats);
    } catch (error) {
      // It may have paid all the same: the coins say.
      if (!(error instanceof FaucetError && error.maybePaid)) throw error;
      problem = error;
    }
    const deadline = Date.now() + ARRIVAL_TIMEOUT_MS;
    for (;;) {
      const balance = await wallet.getBalance().catch((error: unknown) => {
        problem = error; // busy: asked again below
        return null;
      });
      if (balance && balance.available >= sats) return await wrap(wallet, privateKey);
      if (Date.now() > deadline) {
        throw problem ?? new FaucetError(`it reported ${sats} sats sent, but they did not arrive`);
      }
      if (balance && balance.boarding.confirmed >= sats) {
        try {
          await new Ramps(wallet).onboard((await wallet.getArkadeInfo()).fees);
          continue;
        } catch (error) {
          problem = error; // a batch can fail: the next one may not
        }
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  } catch (error) {
    await wallet.dispose().catch(() => {});
    throw error;
  }
}
