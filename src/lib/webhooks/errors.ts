// Why a webhook attempt got no answer, as stored in `webhook_delivery.error` and shown to the
// merchant. A fixed set: node's own messages name addresses and ports, which would turn the
// deliveries table into a network scanner. NO server-only import: the dashboard shows the texts.

export const WEBHOOK_ERRORS = {
  timeout: "No answer within 10 seconds",
  dns_failed: "The host name could not be resolved",
  not_public_address: "The host is not a public address",
  url_not_allowed: "URL not allowed (use https, without credentials)",
  url_not_signed: "URL not signed by your key: save it again",
  redirect: "Redirect not followed",
  tls_failed: "The TLS connection was refused (check the certificate)",
  connection_failed: "The connection failed",
} as const;

export type WebhookErrorCode = keyof typeof WEBHOOK_ERRORS;

/** The text of a stored error; a value from before the codes existed is shown as it is. */
export function webhookErrorText(error: string | null): string | null {
  if (error === null) return null;
  return Object.hasOwn(WEBHOOK_ERRORS, error) ? WEBHOOK_ERRORS[error as WebhookErrorCode] : error;
}

const TLS_CODE = /^(ERR_TLS|ERR_SSL|EPROTO|CERT_|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED)/;

/** The code for whatever an attempt threw. */
export function webhookErrorCode(error: unknown): WebhookErrorCode {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  if (name === "TimeoutError" || name === "AbortError") return "timeout";
  if (typeof code === "string") {
    if (Object.hasOwn(WEBHOOK_ERRORS, code)) return code as WebhookErrorCode;
    if (TLS_CODE.test(code)) return "tls_failed";
  }
  return "connection_failed";
}
