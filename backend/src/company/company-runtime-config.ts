/**
 * Explicit runtime isolation & synthetic-ID registry for Company services.
 *
 * Production runs always keep `testIsolationEnabled = false` and `syntheticTestIds` empty
 * without branching on `process.env.NODE_ENV` or magic placeholder UUID strings.
 * Unit-test suites opt into in-memory isolation via `backend/test/preload.ts`.
 */

import * as crypto from "node:crypto";

let testIsolationEnabled = false;
const syntheticTestIds = new Set<string>();
const syntheticScopeMemo = new Map<
  string,
  { projectId: string; workspaceId: string; workflowByAgent: Map<string, string> }
>();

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

export function getOrCreateSyntheticScopeIds(scopeKey: string): {
  projectId: string;
  workspaceId: string;
  getWorkflowId: (agentKey: string) => string;
} {
  let entry = syntheticScopeMemo.get(scopeKey);
  if (!entry) {
    entry = {
      projectId: registerSyntheticTestId(crypto.randomUUID()),
      workspaceId: registerSyntheticTestId(crypto.randomUUID()),
      workflowByAgent: new Map(),
    };
    syntheticScopeMemo.set(scopeKey, entry);
  }
  const memoEntry = entry;
  return {
    projectId: memoEntry.projectId,
    workspaceId: memoEntry.workspaceId,
    getWorkflowId(agentKey: string): string {
      let wfId = memoEntry.workflowByAgent.get(agentKey);
      if (!wfId) {
        wfId = registerSyntheticTestId(crypto.randomUUID());
        memoEntry.workflowByAgent.set(agentKey, wfId);
      }
      return wfId;
    },
  };
}

export function isSyntheticTestId(id?: string | null): boolean {
  if (typeof id !== "string") return false;
  const clean = id.trim();
  return clean.length > 0 && syntheticTestIds.has(clean);
}
