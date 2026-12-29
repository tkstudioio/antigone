// The sentences of a registration refused for the exchange rate: the server answers them and the pay page
// recognises them (`registerNote`), so both read them from here.

/** 503: there is no usable rate right now. The route adds "Try again in a moment." */
export const RATE_UNAVAILABLE_MESSAGE = "The exchange rate is not available right now.";

/** 409: at today's rate the price is not a sum of sats a payment can hold. */
export const PRICE_NOT_PAYABLE_MESSAGE =
  "At the current exchange rate this amount cannot be paid in bitcoin. Ask the merchant for a new payment link.";
