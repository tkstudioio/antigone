/**
 * Multi-recipient message envelope on top of the ECIES primitives (ported from Antigone, without
 * the re-wrap helper: every message is wrapped for all parties by its sender). Isomorphic.
 *
 * One content ciphertext (under a random CEK) plus one wrapped CEK per recipient. Each wrapped key
 * records `wrapperPubkey`, the ECDH counterpart a recipient needs to unwrap it.
 */
import { decryptContent, encryptContent, randomCek, unwrapCek, wrapCek } from "./ecies";

export type WrappedKey = {
  recipientPubkey: string;
  wrapperPubkey: string;
  wrappedCek: string;
};

export type Envelope = {
  ciphertext: string;
  keys: WrappedKey[];
};

/** Encrypt `plaintext` once and wrap the CEK toward each recipient. */
export async function buildEnvelope(params: {
  senderPrivHex: string;
  senderPubHex: string;
  recipientPubkeys: string[];
  plaintext: string;
}): Promise<Envelope> {
  const { senderPrivHex, senderPubHex, recipientPubkeys, plaintext } = params;
  const cek = randomCek();
  const ciphertext = await encryptContent(cek, plaintext);
  const keys: WrappedKey[] = [];
  for (const recipientPubkey of recipientPubkeys) {
    keys.push({
      recipientPubkey,
      wrapperPubkey: senderPubHex,
      wrappedCek: await wrapCek(senderPrivHex, recipientPubkey, cek),
    });
  }
  return { ciphertext, keys };
}

/** Recover the CEK with the recipient's key and decrypt the content. */
export async function openEnvelope(params: {
  recipientPrivHex: string;
  wrapperPubHex: string;
  ciphertext: string;
  wrappedCek: string;
}): Promise<string> {
  const { recipientPrivHex, wrapperPubHex, ciphertext, wrappedCek } = params;
  return decryptContent(await unwrapCek(recipientPrivHex, wrapperPubHex, wrappedCek), ciphertext);
}
