import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { parseManifest } from './manifest.js';

const uuid = z.string().uuid();
// Pilot aliases are fixed, not arbitrary strings or raw project names.
const alias = z.enum(['Fixture A', 'Synthetic project', 'Synthetic project 2']);
const scopeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  purpose: z.literal('synthetic-only'),
  actorRef: uuid,
  sourceInstanceRef: uuid,
  snapshotRef: uuid,
  registrySha256: z.string().regex(/^[a-f0-9]{64}$/),
  approvedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  approvedProjects: z.array(z.strictObject({ id: uuid, approvedAlias: alias.nullable().optional() })).max(500),
});
const registrySchema = z.array(z.object({ id: uuid, name: z.string().min(1).max(160),
  root: z.string().startsWith('/synthetic/').max(4096), manifest: z.unknown() })).max(500);
const maxApprovalMs = 24 * 60 * 60 * 1000;
const scopeMax = 128 * 1024;
const registryMax = 2_000_000;
const observationMaxMs = 60_000;
export const unavailable = 'Approved ProjectOS metadata unavailable.';
const deny = (): never => { throw new Error(unavailable); };

export type BoundaryConfig = {
  scopeFile?: string; registryFile?: string; actorRef?: string; sourceInstanceRef?: string; mode?: string;
};
export function boundaryConfig(env: NodeJS.ProcessEnv): BoundaryConfig {
  return {
    scopeFile: env.PROJECTOS_LUMEN_SCOPE_FILE,
    registryFile: env.PROJECTOS_LUMEN_REGISTRY_FILE,
    actorRef: env.PROJECTOS_LUMEN_ACTOR_ID,
    sourceInstanceRef: env.PROJECTOS_LUMEN_SOURCE_ID,
    mode: env.PROJECTOS_LUMEN_MODE,
  };
}

// No path can be supplied by the MCP client. Trusted owner-only local configuration is required.
async function boundedRead(file: string, max: number): Promise<Buffer> {
  if (!path.isAbsolute(file)) deny();
  const prior = await lstat(file);
  if (!prior.isFile() || prior.isSymbolicLink() || prior.size > max) deny();
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const start = await handle.stat();
    if (!start.isFile() || start.size > max || start.dev !== prior.dev || start.ino !== prior.ino || start.size !== prior.size || start.mtimeMs !== prior.mtimeMs || start.ctimeMs !== prior.ctimeMs) deny();
    const bytes = Buffer.alloc(max + 1);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    const end = await handle.stat();
    if (total > max || total !== start.size || end.size !== start.size || end.mtimeMs !== start.mtimeMs || end.ctimeMs !== start.ctimeMs) deny();
    const finalPath = await lstat(file);
    if (!finalPath.isFile() || finalPath.isSymbolicLink() || finalPath.dev !== end.dev || finalPath.ino !== end.ino ||
        finalPath.size !== end.size || finalPath.mtimeMs !== end.mtimeMs || finalPath.ctimeMs !== end.ctimeMs) deny();
    return bytes.subarray(0, total);
  } finally { await handle.close(); }
}
// JSON.parse checks syntax; a bounded second lexical pass rejects duplicate decoded
// property names, including escaped-equivalent keys, before any scope is interpreted.
export function strictJson(bytes: Buffer): unknown {
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const parsed: unknown = JSON.parse(raw);
  let i = 0;
  const skip = () => { while (i < raw.length && /\s/.test(raw[i])) i++; };
  const str = () => {
    const start = i++;
    while (i < raw.length) {
      const c = raw[i++];
      if (c === '\\') i++;
      else if (c === '"') return raw.slice(start, i);
    }
    return deny();
  };
  const value = (depth: number): void => {
    if (depth > 64) deny();
    skip();
    if (raw[i] === '{') {
      i++; skip();
      const keys = new Set<string>();
      if (raw[i] === '}') { i++; return; }
      for (;;) {
        skip();
        const key: string = JSON.parse(str());
        if (keys.has(key)) deny();
        keys.add(key);
        skip(); i++; // colon; syntax already validated
        value(depth + 1); skip();
        if (raw[i++] === '}') return;
      }
    }
    if (raw[i] === '[') {
      i++; skip();
      if (raw[i] === ']') { i++; return; }
      for (;;) {
        value(depth + 1); skip();
        if (raw[i++] === ']') return;
      }
    }
    if (raw[i] === '"') { str(); return; }
    while (i < raw.length && !/[\s,}\]]/.test(raw[i])) i++;
  };
  value(0); skip();
  if (i !== raw.length) deny();
  return parsed;
}
function unique(ids: string[]) {
  if (new Set(ids.map(id => id.toLowerCase())).size !== ids.length) deny();
}

export type ProjectMetadata = {
  native_project_id: string;
  display_name: string | null;
  logical_project_id: null;
  owner_ref: null;
  governance_gate: null;
  status: null;
  source_status: null;
  snapshot_version: null;
  workspace_id: null;
  approval_ref: null;
  approved_budget_ngn: null;
  evidence_ref: null;
  incremental_cost_ngn: null;
  source_updated_at: null;
};
export type ApprovedSnapshot = {
  schema_version: 1;
  scope: 'synthetic-only';
  source_system: 'projectos-local';
  source_instance_ref: string;
  approved_snapshot_ref: string;
  observed_at: string;
  approval_expires_at: string;
  classification: 'INTERNAL';
  records: ProjectMetadata[];
};
export async function readApprovedSnapshot(config: BoundaryConfig, clock: () => number = Date.now, bindSnapshot?: (id: string, digest: string) => boolean): Promise<ApprovedSnapshot> {
  try {
    const { scopeFile, registryFile, actorRef, sourceInstanceRef } = config;
    if (!scopeFile || !registryFile || !actorRef || !sourceInstanceRef || config.mode !== 'synthetic-only') return deny();
    const scopeBytes = await boundedRead(scopeFile, scopeMax);
    const scope = scopeSchema.parse(strictJson(scopeBytes));
    if (scope.actorRef !== actorRef || scope.sourceInstanceRef !== sourceInstanceRef) deny();
    unique(scope.approvedProjects.map(entry => entry.id));
    const approved = Date.parse(scope.approvedAt);
    const expires = Date.parse(scope.expiresAt);
    const validAt = (time: number) => Number.isFinite(time) && approved <= time && time < expires && expires - approved <= maxApprovalMs;
    const started = clock();
    if (!validAt(started)) deny();
    const registryBytes = await boundedRead(registryFile, registryMax);
    if (createHash('sha256').update(registryBytes).digest('hex') !== scope.registrySha256) deny();
    const registry = registrySchema.parse(strictJson(registryBytes));
    unique(registry.map(entry => entry.id));
    const byId = new Map(registry.map(entry => {
      const parsed = parseManifest(entry.manifest);
      if (parsed.id !== entry.id || parsed.name !== entry.name) deny();
      return [entry.id, entry] as const;
    }));
    const records = scope.approvedProjects.map(({ id, approvedAlias }): ProjectMetadata => {
      const entry = byId.get(id);
      if (!entry) return deny();
      return { native_project_id: id, display_name: approvedAlias ?? null, logical_project_id: null,
        owner_ref: null, governance_gate: null, status: null, source_status: null, snapshot_version: null, workspace_id: null, approval_ref: null,
        approved_budget_ngn: null, evidence_ref: null, incremental_cost_ngn: null, source_updated_at: null };
    });
    // Recheck the current approval before disclosure; no durable authorization cache.
    if (!(await boundedRead(scopeFile, scopeMax)).equals(scopeBytes) ||
        !(await boundedRead(registryFile, registryMax)).equals(registryBytes)) deny();
    const observed = clock();
    if (!validAt(observed) || observed < started || observed - started > observationMaxMs) deny();
    if (bindSnapshot && !bindSnapshot(scope.snapshotRef, createHash('sha256').update(scopeBytes).digest('hex'))) deny();
    return { schema_version: 1, scope: 'synthetic-only', source_system: 'projectos-local', source_instance_ref: scope.sourceInstanceRef,
      approved_snapshot_ref: scope.snapshotRef, observed_at: new Date(observed).toISOString(),
      approval_expires_at: scope.expiresAt, classification: 'INTERNAL', records };
  } catch { return deny(); }
}
