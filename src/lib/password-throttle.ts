// Lockout for the break-glass admin password login. Only one account can use
// that login, so one shared counter is enough. Held in memory: each server
// instance counts on its own and forgets on restart, which slows guessing
// without needing a table. (QSB keeps its counter in qsb_login_attempts.)

const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 5;

let failures: number[] = [];

/** True while too many wrong passwords were tried in the last 15 minutes. */
export function passwordLoginLocked(now = Date.now()): boolean {
  failures = failures.filter((t) => now - t < WINDOW_MS);
  return failures.length >= MAX_FAILURES;
}

export function recordPasswordFailure(now = Date.now()): void {
  failures.push(now);
}
