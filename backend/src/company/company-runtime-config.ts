/**
 * Explicit runtime isolation & synthetic-ID registry for Company services.
 *
 * Production runs always keep `testIsolationEnabled = false` and `syntheticTestIds` empty
 * without branching on `process.env.NODE_ENV` or magic placeholder UUID strings.
 * Unit-test suites opt into in-memory isolation via `backend/test/preload.ts`.
 */

let testIsolationEnabled = false;
const syntheticTestIds = new Set<string>();

export function setCompanyTestIsolation(enabled: boolean): void {
  testIsolationEnabled = enabled;
}

export function isCompanyTestIsolationEnabled(): boolean {
  return testIsolationEnabled;
}

export function registerSyntheticTestId(id: string): string {
  const clean = id.trim();
  if (clean) {
    syntheticTestIds.add(clean);
  }
  return clean;
}

export function isSyntheticTestId(id?: string | null): boolean {
  if (typeof id !== "string") return false;
  const clean = id.trim();
  return clean.length > 0 && syntheticTestIds.has(clean);
}
