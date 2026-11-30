/**
 * What the server logs about a failed request (Phase 11 monitoring). Kept free of operating data:
 * - the path without its query string (queries can carry dates, branches and amounts);
 * - the error's class, its code (PostgreSQL SQLSTATE or our CTxxx codes) and the digest Next.js shows
 *   to the person, so a reported screen can be matched to the log line;
 * - a short message with every number, e-mail address and long token masked, because database and
 *   validation messages can quote amounts, names or customer contacts.
 */
export type ServerErrorReport = {
  event: "server_error";
  at: string;
  path: string;
  method: string;
  routePath: string;
  routeType: string;
  error: string;
  code: string | null;
  digest: string | null;
  message: string;
};

const MAX_MESSAGE = 160;

export function maskMessage(message: string): string {
  return message
    .replace(/[^\s@]+@[^\s@]+/g, "[email]")
    .replace(/[A-Za-z0-9_-]{24,}/g, "[token]")
    .replace(/[0-9٠-٩۰-۹]+([.,٫][0-9٠-٩۰-۹]+)*/g, "#")
    .slice(0, MAX_MESSAGE);
}

export function describeServerError(
  error: unknown,
  request: { path: string; method: string },
  context: { routePath: string; routeType: string },
  now: Date = new Date(),
): ServerErrorReport {
  const e = (typeof error === "object" && error !== null ? error : {}) as Record<string, unknown>;
  const code = typeof e.code === "string" && /^[A-Z0-9]{5}$/.test(e.code) ? e.code : null;
  const digest = typeof e.digest === "string" ? e.digest.slice(0, 64) : null;
  return {
    event: "server_error",
    at: now.toISOString(),
    path: request.path.split("?")[0]?.slice(0, 200) ?? "",
    method: request.method,
    routePath: context.routePath,
    routeType: context.routeType,
    error: error instanceof Error ? error.name : typeof error,
    code,
    digest,
    message: maskMessage(error instanceof Error ? error.message : String(error)),
  };
}
