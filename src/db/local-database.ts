/** Guard for the scripts that write to `DATABASE_URL`: a local database unless said otherwise. */

export const ALLOW_REMOTE_DB_FLAG = "--allow-remote-db";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** What kind of host a connection string points at. Never returns any part of the URL. */
function hostKind(url: string | undefined): "local" | "remote" | "unknown" {
  if (!url) return "unknown";
  try {
    const parsed = new URL(url);
    if (!["postgres:", "postgresql:"].includes(parsed.protocol)) return "unknown";
    // `pg` lets a `host` query parameter stand in for the authority's host, so each must be local.
    const hosts = [parsed.hostname, ...parsed.searchParams.getAll("host")].filter(Boolean);
    // With no host at all `pg` falls back to PGHOST, which may name anything.
    if (hosts.length === 0) return "unknown";
    return hosts.every((host) => LOCAL_HOSTS.has(host.toLowerCase())) ? "local" : "remote";
  } catch {
    return "unknown";
  }
}

/**
 * Throws unless `url` points at localhost, or the run opts in with {@link ALLOW_REMOTE_DB_FLAG} or
 * `ALLOW_REMOTE_DB=true`. A tunnel to a remote database on localhost is not detected.
 */
export function assertLocalDatabase(
  url: string | undefined,
  { argv = process.argv, env = process.env }: { argv?: string[]; env?: NodeJS.ProcessEnv } = {}
): void {
  const kind = hostKind(url);
  if (kind === "local") return;
  if (argv.includes(ALLOW_REMOTE_DB_FLAG) || env.ALLOW_REMOTE_DB === "true") return;
  const found = kind === "remote" ? "a remote host" : "a host that cannot be determined";
  throw new Error(
    `Refusing to write: DATABASE_URL points at ${found}, not localhost. ` +
      `Pass ${ALLOW_REMOTE_DB_FLAG} (or set ALLOW_REMOTE_DB=true) if you really mean it.`
  );
}
