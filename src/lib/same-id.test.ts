import { expect, it } from "vitest";
import { sameId } from "./same-id";

it("sameId passes the payment asked for and refuses another one", () => {
  const answer = { id: "pay_a", amount: 1 };
  expect(sameId("pay_a", answer)).toBe(answer);
  expect(() => sameId("pay_b", answer)).toThrow(/another payment/);
});
