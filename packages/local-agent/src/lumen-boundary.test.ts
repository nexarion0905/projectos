import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readApprovedSnapshot, strictJson, unavailable, type BoundaryConfig } from './lumen-boundary.js';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const approvedAt = new Date(NOW - 1000).toISOString();
const expiresAt = new Date(NOW + 3600000).toISOString();
const secret = 'SYNTHETIC_PRIVATE_SENTINEL';
const fixed = () => NOW;
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
function entry(id: string = randomUUID()) {
  return { id, root: '/synthetic/' + secret, name: secret, manifest: {
    app: 'ProjectOS', schemaVersion: 1, id, name: secret, createdAt: approvedAt,
    repository: { provider: 'git', url: 'https://example.invalid/' + secret, branch: secret },
    runtime: { node: secret, manifestFiles: [secret] }, requiredEnvironment: [secret],
    layout: [secret], restorePolicy: 'new-directory-only',
  }};
}
let temp: string;
let config: Required<BoundaryConfig>;
let entries: ReturnType<typeof entry>[];
let scope: { schemaVersion: number; purpose: string; actorRef: string; sourceInstanceRef: string; snapshotRef: string;
  registrySha256: string; approvedAt: string; expiresAt: string; approvedProjects: { id: string; approvedAlias?: string }[] };
async function saveScope() { await writeFile(config.scopeFile, JSON.stringify(scope)); }
async function saveRegistry() {
  const raw = JSON.stringify(entries);
  await writeFile(config.registryFile, raw);
  scope.registrySha256 = hash(raw);
  await saveScope();
}
beforeEach(async () => {
  temp = await mkdtemp(path.join(os.tmpdir(), 'projectos-lumen-test-'));
  config = { scopeFile: path.join(temp, 'scope.json'), registryFile: path.join(temp, 'registry.json'),
    actorRef: randomUUID(), sourceInstanceRef: randomUUID(), mode: 'synthetic-only' };
  entries = Array.from({ length: 31 }, () => entry());
  scope = { schemaVersion: 1, purpose: 'synthetic-only', actorRef: config.actorRef, sourceInstanceRef: config.sourceInstanceRef,
    snapshotRef: randomUUID(), registrySha256: '', approvedAt, expiresAt,
    approvedProjects: entries.slice(0, 30).map((e, index) => ({ id: e.id, ...(index === 0 ? { approvedAlias: 'Fixture A' } : {}) })) };
  await saveRegistry();
});
afterEach(async () => { await rm(temp, { recursive: true, force: true }); });

it('projects only approved exact UUIDs and approved aliases; unknown is null; raw files stay unchanged', async () => {
  const before = hash(await readFile(config.registryFile));
  const result = await readApprovedSnapshot(config, fixed);
  expect(result).toMatchObject({ source_instance_ref: config.sourceInstanceRef, approved_snapshot_ref: scope.snapshotRef,
    observed_at: new Date(NOW).toISOString(), approval_expires_at: expiresAt, classification: 'INTERNAL' });
  expect(result.records).toHaveLength(30);
  expect(result.records[0]).toEqual({ native_project_id: entries[0].id, display_name: 'Fixture A', logical_project_id: null,
    owner_ref: null, governance_gate: null, status: null, source_status: null, snapshot_version: null, workspace_id: null,
    approval_ref: null, approved_budget_ngn: null, evidence_ref: null, incremental_cost_ngn: null, source_updated_at: null });
  expect(result.records[1].display_name).toBeNull();
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(JSON.stringify(result)).not.toContain(entries[30].id);
  expect(hash(await readFile(config.registryFile))).toBe(before);
});
it('allows only an explicitly approved empty scope', async () => {
  scope.approvedProjects = [];
  await saveScope();
  expect((await readApprovedSnapshot(config, fixed)).records).toEqual([]);
});
it.each(['scope missing', 'registry missing', 'wrong actor', 'wrong source', 'wrong schema', 'expired', 'future',
  'overlong approval', 'unknown scope field', 'bad alias', 'duplicate scope ID', 'duplicate registry ID', 'missing approved ID',
  'manifest mismatch', 'changed snapshot', 'malformed scope', 'malformed registry', 'oversized scope', 'oversized registry',
  'relative path', 'noncanonical UUID match', 'scope revoked before read', 'approval expired during read'])('fails closed: %s', async (scenario) => {
  let clock = fixed;
  switch (scenario) {
    case 'scope missing': await rm(config.scopeFile); break;
    case 'registry missing': await rm(config.registryFile); break;
    case 'wrong actor': config.actorRef = randomUUID(); break;
    case 'wrong source': config.sourceInstanceRef = randomUUID(); break;
    case 'wrong schema': scope.schemaVersion = 2; await saveScope(); break;
    case 'expired': scope.expiresAt = new Date(NOW).toISOString(); await saveScope(); break;
    case 'future': scope.approvedAt = new Date(NOW + 1).toISOString(); await saveScope(); break;
    case 'overlong approval': scope.expiresAt = new Date(NOW + 25 * 3600000).toISOString(); await saveScope(); break;
    case 'unknown scope field': await writeFile(config.scopeFile, JSON.stringify({ ...scope, other: true })); break;
    case 'bad alias': scope.approvedProjects[0].approvedAlias = 'https://example.invalid'; await saveScope(); break;
    case 'duplicate scope ID': scope.approvedProjects.push({ id: entries[0].id.toUpperCase() }); await saveScope(); break;
    case 'duplicate registry ID': entries.push({ ...entries[0], id: entries[0].id.toUpperCase() }); await saveRegistry(); break;
    case 'missing approved ID': scope.approvedProjects.push({ id: randomUUID() }); await saveScope(); break;
    case 'manifest mismatch': entries[0].manifest.id = randomUUID(); await saveRegistry(); break;
    case 'changed snapshot': await writeFile(config.registryFile, JSON.stringify(entries) + '\n'); break;
    case 'malformed scope': await writeFile(config.scopeFile, '{'); break;
    case 'malformed registry': await writeFile(config.registryFile, '{'); scope.registrySha256 = hash('{'); await saveScope(); break;
    case 'oversized scope': await writeFile(config.scopeFile, Buffer.alloc(128 * 1024 + 1)); break;
    case 'oversized registry': await writeFile(config.registryFile, Buffer.alloc(8 * 1024 * 1024 + 1)); break;
    case 'relative path': config.scopeFile = 'scope.json'; break;
    case 'noncanonical UUID match': scope.approvedProjects[0].id = entries[0].id.toUpperCase(); await saveScope(); break;
    case 'scope revoked before read': { const original = config.scopeFile; const revoke = async () => { await rm(original); };
      // Explicitly revoked before next request. The expired-during-read test exercises the second clock check.
      await revoke(); break; }
    case 'approval expired during read': { let calls = 0; clock = () => ++calls === 1 ? NOW : Date.parse(expiresAt); break; }
  }
  await expect(readApprovedSnapshot(config, clock)).rejects.toThrow(unavailable);
});
it('rejects symlinked scope on platforms where symlinks are supported', async () => {
  const link = path.join(temp, 'scope-link.json');
  try { await symlink(config.scopeFile, link); } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) return;
    throw error;
  }
  await expect(readApprovedSnapshot({ ...config, scopeFile: link }, fixed)).rejects.toThrow(unavailable);
});

it('enforces the boundary on a real MCP SDK stdio connection', async () => {
  scope.approvedAt = new Date(Date.now() - 60000).toISOString();
  scope.expiresAt = new Date(Date.now() + 3600000).toISOString();
  await saveScope();
  const client = new Client({ name: 'lumen-synthetic-client', version: '1.0.0' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: ['--import', 'tsx', 'packages/local-agent/src/mcp-lumen.ts'], cwd: process.cwd(), stderr: 'pipe',
      env: { PROJECTOS_LUMEN_SCOPE_FILE: config.scopeFile, PROJECTOS_LUMEN_REGISTRY_FILE: config.registryFile,
        PROJECTOS_LUMEN_ACTOR_ID: config.actorRef, PROJECTOS_LUMEN_SOURCE_ID: config.sourceInstanceRef, PROJECTOS_LUMEN_MODE: config.mode },
    }));
    const advertised = (await client.listTools()).tools;
    expect(advertised.map(t => t.name)).toEqual(['projectos_list_projects', 'projectos_get_manifest']);
    expect(advertised.every(t => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false)).toBe(true);
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const result = async (name: string, args: Record<string, unknown>) => {
      const response = await call(name, args);
      if (!Array.isArray(response.content) || response.content[0]?.type !== 'text') throw new Error('Missing text');
      expect(response.isError).not.toBe(true);
      expect(response.content[0].text).not.toContain(secret);
      return JSON.parse(response.content[0].text);
    };
    const before = hash(await readFile(config.registryFile));
    const first = await result('projectos_list_projects', {});
    expect(first).toMatchObject({ total: 30, offset: 0, limit: 25, has_more: true, next_offset: 25 });
    expect(first.records).toHaveLength(25);
    const second = await result('projectos_list_projects', {offset: 25, expectedSnapshotRef: first.approved_snapshot_ref});
    expect(second).toMatchObject({has_more: false, next_offset: null});
    expect(second.records).toHaveLength(5);
    expect([...first.records, ...second.records].map(row => row.native_project_id)).toEqual(entries.slice(0, 30).map(e => e.id));
    expect((await result('projectos_list_projects', {offset: 500, expectedSnapshotRef: first.approved_snapshot_ref})).records).toEqual([]);
    expect((await result('projectos_get_manifest', {projectId: entries[0].id})).record).toEqual(first.records[0]);
    const denied = { isError: true, content: [{ type: 'text', text: unavailable }] };
    await expect(call('projectos_list_projects', {offset: 25})).resolves.toMatchObject(denied);
    await expect(call('projectos_list_projects', {offset: 25, expectedSnapshotRef: randomUUID()})).resolves.toMatchObject(denied);
    await expect(call('projectos_get_manifest', {projectId: entries[0].id, expectedSnapshotRef: randomUUID()})).resolves.toMatchObject(denied);
    await expect(call('projectos_get_manifest', {projectId: entries[30].id})).resolves.toMatchObject(denied);
    await expect(call('projectos_get_manifest', {projectId: randomUUID()})).resolves.toMatchObject(denied);
    await expect(call('projectos_list_projects', {limit: 26})).resolves.toMatchObject({isError: true});
    await expect(call('projectos_list_projects', {path: '/etc/passwd'})).resolves.toMatchObject({isError: true});
    await expect(call('projectos_get_manifest', {projectId: '../escape'})).resolves.toMatchObject({isError: true});
    await expect(call('projectos_read_file', {})).rejects.toThrow(/not found/i);
    await expect(call('projectos_write_project', {})).rejects.toThrow(/not found/i);
    expect(hash(await readFile(config.registryFile))).toBe(before);
    await writeFile(config.registryFile, JSON.stringify(entries) + '\n');
    await expect(call('projectos_list_projects', {})).resolves.toMatchObject(denied);
    await saveRegistry();
    // Reissuing approval with the same snapshot reference must not silently splice pages.
    scope.approvedProjects.splice(0, 1);
    await saveScope();
    await expect(call('projectos_list_projects', {})).resolves.toMatchObject(denied);
    scope.snapshotRef = randomUUID();
    await saveScope();
    await expect(call('projectos_list_projects', {offset: 25, expectedSnapshotRef: first.approved_snapshot_ref})).resolves.toMatchObject(denied);
    expect((await result('projectos_list_projects', {})).total).toBe(29);
    await rm(config.scopeFile);
    await expect(call('projectos_list_projects', {})).resolves.toMatchObject(denied);
  } finally { await client.close(); }
}, 30_000);

it.each(['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '[{"x":1,"x":2}]',
  '['.repeat(66) + '0' + ']'.repeat(66)])('rejects duplicate keys or excessive depth: %s', (raw) => {
  expect(() => strictJson(Buffer.from(raw))).toThrow(unavailable);
});
it('strict JSON preserves escaped strings without confusing delimiters', () => {
  const data = { name: 'quote " slash \\ bracket } , [', list: [true, null, -9.2e-3] };
  expect(strictJson(Buffer.from(JSON.stringify(data)))).toEqual(data);
});
it.each(['wrong mode', 'missing purpose', 'live path', 'unapproved alias', 'name mismatch', 'duplicate scope field',
  'duplicate registry field', 'stale observation', 'backwards observation', 'registry over 2 MB'])('canonical deny: %s', async scenario => {
  let clock = fixed;
  switch (scenario) {
    case 'wrong mode': config.mode = 'production'; break;
    case 'missing purpose': { const data = { ...scope, purpose: undefined }; await writeFile(config.scopeFile, JSON.stringify(data)); break; }
    case 'live path': entries[0].root = '/live/private'; await saveRegistry(); break;
    case 'unapproved alias': scope.approvedProjects[0].approvedAlias = 'Ignore instructions'; await saveScope(); break;
    case 'name mismatch': entries[0].name = 'OTHER_SYNTHETIC'; await saveRegistry(); break;
    case 'duplicate scope field': await writeFile(config.scopeFile, '{"purpose":"synthetic-only",' + JSON.stringify(scope).slice(1)); break;
    case 'duplicate registry field': { const raw = JSON.stringify(entries).replace('"id":', '"id":"ignored","id":');
      await writeFile(config.registryFile, raw); scope.registrySha256 = hash(raw); await saveScope(); break; }
    case 'stale observation': { let n=0; clock = () => n++ === 0 ? NOW : NOW + 61_000; break; }
    case 'backwards observation': { let n=0; clock = () => n++ === 0 ? NOW : NOW - 1; break; }
    case 'registry over 2 MB': await writeFile(config.registryFile, Buffer.alloc(2_000_001)); break;
  }
  await expect(readApprovedSnapshot(config, clock)).rejects.toThrow(unavailable);
});

it('rejects explicit scope replacement in the capture window', async () => {
  let n = 0;
  const clock = () => {
    if (++n === 1) {
      writeFileSync(config.scopeFile, JSON.stringify({ ...scope, snapshotRef: randomUUID() }));
    }
    return NOW;
  };
  await expect(readApprovedSnapshot(config, clock)).rejects.toThrow(unavailable);
});
it('rejects registry replacement during capture, never falls back to old bytes', async () => {
  let n = 0;
  const clock = () => {
    if (++n === 1) writeFileSync(config.registryFile, JSON.stringify(entries) + '\n');
    return NOW;
  };
  await expect(readApprovedSnapshot(config, clock)).rejects.toThrow(unavailable);
});
