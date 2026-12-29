// Read literally so Next inlines it at build time: never from a gateway response. It gates creating
// priced payments and choosing a currency, never a payment that already has a price.
export const FIAT_PRICING_ENABLED = process.env.NEXT_PUBLIC_FIAT_PRICING_ENABLED === "true";
