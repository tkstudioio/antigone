import { describe, expect, it } from "vitest";

import { MIN_PASSPHRASE_LENGTH, passphraseProblem } from "./passphrase";

describe("passphraseProblem", () => {
  it.each([
    "correct horse battery staple",
    "Tr0ub4dor&3xyz",
    "blue-otter-likes-rain",
    "però il gatto dorme",
    "k7q9z2m4x8w3",
    "ocean velvet tiger music",
  ])("accepts %j", (value) => expect(passphraseProblem(value)).toBeNull());

  it("asks for at least 12 characters, spaces around not counted", () => {
    expect(MIN_PASSPHRASE_LENGTH).toBe(12);
    expect(passphraseProblem("k7!qzR2#vLp")).toMatch(/at least 12/);
    expect(passphraseProblem("  k7!qzR2#v  ")).toMatch(/at least 12/);
  });

  it("refuses numbers only", () =>
    expect(passphraseProblem("8391 0275 6148")).toMatch(/not only numbers/));

  it.each(["aaaaaaaaaaaaaa", "abababababab", "otterrain otterrain ", "Ottersotters"])(
    "refuses the repetitive %j",
    (value) => expect(passphraseProblem(value)).toMatch(/repeats/)
  );

  it.each([
    "password12345",
    "Qwertyuiop123",
    "MyPassphrase1!",
    "antigone-bitcoin",
    "abcdefghijkl",
    "Passw0rd2024!",
    "liverpool2024",
    "dragonmonkey",
    "sunshine sunshine1",
    "summer holiday 24",
    "ocean ocean velvet velvet",
  ])("refuses the common %j", (value) => expect(passphraseProblem(value)).toMatch(/easy to guess/));
});
