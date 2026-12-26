/**
 * The payment the page asked for, or an error: a gateway that answers `id` with another payment's data
 * (real, and rightly verified) must not have it shown under this page's address.
 */
export function sameId<T extends { id: string }>(id: string, answer: T): T {
  if (answer.id !== id) throw new Error("The gateway answered with another payment");
  return answer;
}
