import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  EnvelopeError,
  openEnvelope,
  sealEnvelope,
  type Envelope,
  type EnvelopeContext,
} from "@/lib/crypto/message-envelope";

/**
 * A second implementation of envelope v2, written from docs/crypto/chat.md on node:crypto only (no
 * code shared with the module), so a mistake in one shows up as a disagreement.
 */
const TAG = "antigone-pay:chat-envelope:v2";
const lp = (b: Buffer) => {
  const n = Buffer.alloc(4);
  n.writeUInt32BE(b.length);
  return Buffer.concat([n, b]);
};
const hexBuf = (h: string) => Buffer.from(h, "hex");
const kdf = (ikm: Buffer, salt: Buffer, info: Buffer, length = 32) =>
  Buffer.from(hkdfSync("sha256", ikm, salt, info, length));

/** `base` when `ephemeral` is null, `ctx` otherwise. */
function refContext(c: EnvelopeContext, ephemeral: string | null, recipients: string[]) {
  const parts = [
    Buffer.from(TAG),
    Buffer.from(c.paymentId),
    hexBuf(c.prevHash),
    hexBuf(c.senderPubkey),
    ...(ephemeral === null ? [] : [hexBuf(ephemeral)]),
    ...recipients.map(hexBuf).sort(Buffer.compare),
  ];
  return createHash("sha256")
    .update(Buffer.concat(parts.map(lp)))
    .digest();
}

/** Order of secp256k1 (SEC 2). */
const N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
const ONE = BigInt(1);
function refScalar(cek: Buffer, base: Buffer) {
  const seed = kdf(cek, base, Buffer.from(`${TAG}/ephemeral`), 48);
  return ((BigInt(`0x${seed.toString("hex")}`) % (N - ONE)) + ONE).toString(16).padStart(64, "0");
}

function refSeal(key: Buffer, iv: Buffer, text: Buffer, aad: Buffer) {
  const c = createCipheriv("aes-256-gcm", key, iv).setAAD(aad);
  const out = Buffer.concat([c.update(text), c.final(), c.getAuthTag()]);
  return `v2:${iv.toString("base64")}:${out.toString("base64")}`;
}

function refOpen(key: Buffer, sealed: string, aad: Buffer) {
  const [, iv, data] = sealed.split(":").map((x) => Buffer.from(x, "base64"));
  const d = createDecipheriv("aes-256-gcm", key, iv!).setAAD(aad);
  d.setAuthTag(data!.subarray(-16));
  return Buffer.concat([d.update(data!.subarray(0, -16)), d.final()]);
}

const ecdhOf = (priv: string) => {
  const e = createECDH("secp256k1");
  e.setPrivateKey(hexBuf(priv));
  return e;
};
const pub = (priv: string) => ecdhOf(priv).getPublicKey("hex", "compressed");

/**
 * Seal with the random values given. The optional ones make a dishonest sender: another content key
 * or another iv for one recipient, or an ephemeral key that is not the one the CEK gives.
 */
function refSealEnvelope(p: {
  context: EnvelopeContext;
  recipients: string[];
  plaintext: string;
  cek: Buffer;
  contentIv: Buffer;
  cekFor?: (recipient: string) => Buffer;
  ivFor?: (recipient: string) => Buffer | undefined;
  ephemeral?: string;
}): Envelope {
  const scalar = p.ephemeral ?? refScalar(p.cek, refContext(p.context, null, p.recipients));
  const e = ecdhOf(scalar);
  const ephemeralPubkey = pub(scalar);
  const ctx = refContext(p.context, ephemeralPubkey, p.recipients);
  const commitment = kdf(p.cek, ctx, Buffer.from(`${TAG}/commit`));
  const aad = Buffer.concat([ctx, commitment]);
  return {
    ephemeralPubkey,
    commitment: commitment.toString("hex"),
    ciphertext: refSeal(
      kdf(p.cek, ctx, Buffer.from(`${TAG}/content`)),
      p.contentIv,
      Buffer.from(p.plaintext),
      aad
    ),
    keys: p.recipients.map((recipientPubkey) => {
      const r = hexBuf(recipientPubkey);
      const info = (label: string) => Buffer.concat([Buffer.from(`${TAG}/${label}`), r]);
      return {
        recipientPubkey,
        wrappedCek: refSeal(
          kdf(e.computeSecret(r), ctx, info("wrap")),
          p.ivFor?.(recipientPubkey) ?? kdf(p.cek, ctx, info("wrap-iv"), 12),
          p.cekFor?.(recipientPubkey) ?? p.cek,
          Buffer.concat([aad, r])
        ),
      };
    }),
  };
}

const PRIV = { merchant: "11".repeat(32), buyer: "22".repeat(32), arbiter: "33".repeat(32) };
const privs = Object.values(PRIV);
const recipients = privs.map(pub);
const context: EnvelopeContext = {
  paymentId: "pay_" + "a".repeat(32),
  prevHash: "5a".repeat(32),
  senderPubkey: pub(PRIV.buyer),
};
const TEXT = "It never arrived. Perché? 📦";

const seal = (plaintext = TEXT) =>
  sealEnvelope({ context, recipientPubkeys: recipients, plaintext });
const openAs = (recipientPrivateKey: string, envelope: Envelope, ctx = context) =>
  openEnvelope({ context: ctx, envelope, recipientPrivateKey });
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => "opened",
    (e) => (e instanceof EnvelopeError ? e.code : `other: ${e}`)
  );
/** Flip one bit of the last byte of a sealed value (its GCM tag). */
const flip = (sealed: string) => {
  const [v, iv, data] = sealed.split(":");
  const b = Buffer.from(data!, "base64");
  b[b.length - 1]! ^= 1;
  return `${v}:${iv}:${b.toString("base64")}`;
};

/** Fixed inputs of the known-answer vector. */
const vectorInput = {
  context,
  recipients,
  plaintext: TEXT,
  cek: Buffer.from("55".repeat(32), "hex"),
  contentIv: Buffer.alloc(12, 0x60),
};

describe("known answers", () => {
  it("the reference implementation reproduces the frozen vector, and this module opens it", async () => {
    const envelope = refSealEnvelope(vectorInput);
    expect(envelope).toMatchInlineSnapshot(`
      {
        "ciphertext": "v2:YGBgYGBgYGBgYGBg:6Ukd2a4lnSqSEvzWBaaORQcANC8+28b+nnBDUN+FBaVvtFAN0qMZ0KLe511njl0=",
        "commitment": "26e16b0aee9f4394c162bd746875c20af2a0218dd69086406b1c0e3b8d19d3b2",
        "ephemeralPubkey": "0397ce20361781ecbc7781e504472920ae74c9c84c793ec410199142395c4b0d9b",
        "keys": [
          {
            "recipientPubkey": "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa",
            "wrappedCek": "v2:BhTnm3CY9zJHSGwy:drERXlS6zPQmu+x+VMJqpmYILeRtO0QIoHZNNnTZj2iQSgfq/V6iEMegEa96rdx9",
          },
          {
            "recipientPubkey": "02466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27",
            "wrappedCek": "v2:yWyg/N2PJCQECqU8:y1DEQ3fSVKtFZE64YpKcP4VMi7sHeE6H7aG4ey62tcuDo7k58DZAle1UjkTcwimU",
          },
          {
            "recipientPubkey": "023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1",
            "wrappedCek": "v2:nVjJDSob/B17hojY:eIofc+ojmay/eC4vGD8mJx8jrm1F/Z6qGriiJbqCCAkDK0TGrD4hyqJ5MNMJZBXg",
          },
        ],
      }
    `);
    for (const k of privs) expect(await openAs(k, envelope)).toBe(TEXT);
  });

  it("the reference implementation opens what this module seals", async () => {
    const envelope = await seal();
    const ctx = refContext(context, envelope.ephemeralPubkey, recipients);
    const aad = Buffer.concat([ctx, hexBuf(envelope.commitment)]);
    for (const priv of privs) {
      const own = hexBuf(pub(priv));
      const wrapped = envelope.keys.find((k) => k.recipientPubkey === pub(priv))!.wrappedCek;
      const secret = ecdhOf(priv).computeSecret(hexBuf(envelope.ephemeralPubkey));
      const key = kdf(secret, ctx, Buffer.concat([Buffer.from(`${TAG}/wrap`), own]));
      const cek = refOpen(key, wrapped, Buffer.concat([aad, own]));
      expect(kdf(cek, ctx, Buffer.from(`${TAG}/commit`)).toString("hex")).toBe(envelope.commitment);
      const content = kdf(cek, ctx, Buffer.from(`${TAG}/content`));
      expect(refOpen(content, envelope.ciphertext, aad).toString()).toBe(TEXT);
    }
  });
});

describe("round trip", () => {
  it("every recipient reads the same text, a stranger none", async () => {
    const envelope = await seal();
    for (const k of privs) expect(await openAs(k, envelope)).toBe(TEXT);
    expect(await codeOf(openAs("77".repeat(32), envelope))).toBe("not-addressed");
  });

  it("uses a fresh ephemeral key and content key per message", async () => {
    const [a, b] = [await seal(), await seal()];
    expect(a.ephemeralPubkey).not.toBe(b.ephemeralPubkey);
    expect(a.commitment).not.toBe(b.commitment);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it("the sender's long-term key alone does not give the wrapping keys (no static-static ECDH)", async () => {
    // Only the recipients listed can open: a sender that is not one of them cannot.
    const envelope = await sealEnvelope({
      context,
      recipientPubkeys: [pub(PRIV.merchant), pub(PRIV.arbiter)],
      plaintext: TEXT,
    });
    expect(await codeOf(openAs(PRIV.buyer, envelope))).toBe("not-addressed");
    // Nor does its key open a wrap made for someone else.
    const relabelled = {
      ...envelope,
      keys: [{ ...envelope.keys[0]!, recipientPubkey: pub(PRIV.buyer) }, envelope.keys[1]!],
    };
    expect(await codeOf(openAs(PRIV.buyer, relabelled))).toBe("unwrap-failed");
  });
});

describe("context binding", () => {
  it("does not open in another chat, at another position or for another sender", async () => {
    const envelope = await seal();
    for (const other of [
      { ...context, paymentId: "pay_" + "b".repeat(32) },
      { ...context, prevHash: "5b".repeat(32) },
      { ...context, senderPubkey: pub(PRIV.merchant) },
    ]) {
      expect(await codeOf(openAs(PRIV.arbiter, envelope, other))).toBe("unwrap-failed");
    }
  });

  it("does not open when a recipient is swapped, dropped or added", async () => {
    const envelope = await seal();
    const [m, b, a] = envelope.keys as [
      Envelope["keys"][0],
      Envelope["keys"][0],
      Envelope["keys"][0],
    ];
    const stranger = { ...m, recipientPubkey: pub("77".repeat(32)) };
    for (const keys of [
      [stranger, b, a],
      [b, a],
      [m, b, a, stranger],
    ]) {
      expect(await codeOf(openAs(PRIV.arbiter, { ...envelope, keys }))).toBe("unwrap-failed");
    }
  });

  it("the order in which the keys are listed does not matter", async () => {
    const envelope = await seal();
    const keys = [...envelope.keys].reverse();
    expect(await openAs(PRIV.arbiter, { ...envelope, keys })).toBe(TEXT);
  });
});

describe("tampering", () => {
  it("refuses every altered field", async () => {
    const envelope = await seal();
    const other = await seal("another text");
    const own = (patch: Partial<Envelope>) =>
      codeOf(openAs(PRIV.merchant, { ...envelope, ...patch }));
    expect(await own({ ephemeralPubkey: other.ephemeralPubkey })).toBe("unwrap-failed");
    expect(await own({ ephemeralPubkey: "02" + "ff".repeat(32) })).toBe("unwrap-failed");
    expect(await own({ commitment: other.commitment })).toBe("unwrap-failed");
    expect(await own({ ciphertext: flip(envelope.ciphertext) })).toBe("content-failed");
    expect(await own({ ciphertext: other.ciphertext })).toBe("content-failed");
    expect(await own({ ciphertext: envelope.ciphertext.replace("v2:", "v1:") })).toBe(
      "content-failed"
    );
    const keys = envelope.keys.map((k) => ({ ...k, wrappedCek: flip(k.wrappedCek) }));
    expect(await own({ keys })).toBe("unwrap-failed");
  });

  it("flags a sender that wraps another content key for one recipient (equivocation)", async () => {
    const envelope = refSealEnvelope({
      ...vectorInput,
      cekFor: (r) => (r === pub(PRIV.arbiter) ? randomBytes(32) : vectorInput.cek),
    });
    expect(await codeOf(openAs(PRIV.arbiter, envelope))).toBe("commitment-mismatch");
    // The others hold the committed key, and still see that the arbiter was given another one.
    expect(await codeOf(openAs(PRIV.merchant, envelope))).toBe("wraps-mismatch");
    expect(await codeOf(openAs(PRIV.buyer, envelope))).toBe("wraps-mismatch");
  });

  it("nobody is shown a message that one recipient, whoever it is, cannot open", async () => {
    const envelope = await seal();
    for (let victim = 0; victim < privs.length; victim++) {
      const keys = envelope.keys.map((k, i) =>
        i === victim ? { ...k, wrappedCek: flip(k.wrappedCek) } : k
      );
      for (let reader = 0; reader < privs.length; reader++) {
        expect(await codeOf(openAs(privs[reader]!, { ...envelope, keys }))).toBe(
          reader === victim ? "unwrap-failed" : "wraps-mismatch"
        );
      }
    }
  });

  it("refuses wraps that open but are not the ones the content key gives", async () => {
    // Everyone could open both, but a reader could not tell them from a wrap that does not open.
    const otherIv = refSealEnvelope({
      ...vectorInput,
      ivFor: (r) => (r === pub(PRIV.arbiter) ? Buffer.alloc(12, 1) : undefined),
    });
    const otherEphemeral = refSealEnvelope({ ...vectorInput, ephemeral: "44".repeat(32) });
    for (const envelope of [otherIv, otherEphemeral]) {
      for (const k of privs) expect(await codeOf(openAs(k, envelope))).toBe("wraps-mismatch");
    }
  });
});
