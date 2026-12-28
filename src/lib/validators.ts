export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

export function validProfileId(id: string | null | undefined): string | null {
  return id && UUID_RE.test(id) ? id : null;
}

/** Longest value accepted for a short text field (name, email, city …). */
export const MAX_FIELD = 300;
/** Longest value accepted for free-text notes. */
export const MAX_NOTES = 5000;

/**
 * A request-body value as trimmed text: null when empty or missing,
 * `undefined` when it isn't text at all or is longer than `max`
 * (callers answer 400). Objects and arrays never reach a text column or a PDF.
 */
export function textField(v: unknown, max = MAX_FIELD): string | null | undefined {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (s.length > max) return undefined;
  return s === "" ? null : s;
}

// Strips PostgREST/ILIKE special characters so user input can't break the `.or()` filter.
export function sanitizeSearchInput(raw: string): string {
  return raw.replace(/[%_\\(),."']/g, "");
}
