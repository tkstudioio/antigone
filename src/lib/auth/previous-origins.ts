// No imports: `next.config.ts` loads this file too, so a bad value fails the build.

/**
 * Origins this gateway had before its current one (`NEXT_PUBLIC_PREVIOUS_ORIGINS`, comma-separated).
 * Evidence signed for them (settings, chat messages) still verifies; incoming requests and logins
 * signed for them never do. Inlined at build time into the server and the browser bundle, so the
 * browser never takes the list from a server response. Throws on an entry that is not an http(s)
 * origin.
 */
export function previousOrigins(): string[] {
  // Literal access: Next inlines `process.env.NEXT_PUBLIC_*` only in this form.
  return parseOrigins(process.env.NEXT_PUBLIC_PREVIOUS_ORIGINS);
}

export function parseOrigins(list: string | undefined): string[] {
  const origins = (list ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      let origin: string | null = null;
      try {
        const url = new URL(entry);
        const isOrigin = url.href === `${url.origin}/` && !/[?#]/.test(entry);
        if (/^https?:$/.test(url.protocol) && isOrigin) origin = url.origin;
      } catch {
        // Reported below.
      }
      if (!origin) {
        throw new Error(`NEXT_PUBLIC_PREVIOUS_ORIGINS: "${entry}" is not an origin (https://host)`);
      }
      return origin;
    });
  return [...new Set(origins)];
}
