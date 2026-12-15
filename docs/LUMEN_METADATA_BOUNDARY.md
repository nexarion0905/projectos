# ProjectOS–Lumen canonical metadata boundary (NXT-POS-002 / NXT-POS-003)

Version 1.1.0, private synthetic-only qualification candidate under NXT-D001. Based on exact AP-R commit 105b802ad9d5fd4269a2fe1147564c23daa53d54 and the additive NXT-POS-003 prototype. Consolidates the earlier Python private pilot's controls; does not install or publish that prototype or its experimental tool. Preserve the raw ProjectOS MCP and hosted route unchanged. Do not expose them to Lumen.

## Owner-controlled local setup (no external activation)

1. Use a trusted checkout of the exact AP-R commit; apply the canonical patch and verify the unchanged locked dependencies. Use Node 24. Run typecheck, lint, full tests and build. Never use a real registry in this pilot.
2. In a private owner-controlled directory create an explicitly synthetic registry with fake project UUIDs, names and synthetic roots beginning with `/synthetic/`. Use restrictive filesystem ACLs; trust the containing directory and ancestors. Synthetic path/purpose markers are operator assertions, not proof that a malicious owner supplied synthetic data. Real data is forbidden.
3. Generate fresh opaque actor, source instance and approval snapshot UUIDs for this fixture; preserve native project UUIDs exactly. Owner-controlled configuration is not cryptographic authentication. Explicitly approve a list of selected fixture UUIDs; no wildcard. The only permitted display aliases are `Fixture A`, `Synthetic project`, `Synthetic project 2`, or null. Never derive alias from source text.
4. Calculate SHA-256 of the exact registry snapshot bytes and create this strict approval file. Illustrative IDs and placeholders are NOT valid until replaced by a freshly issued synthetic approval. A change to registry bytes or scope requires a new snapshot reference and approval; never reuse an existing snapshot reference with different scope bytes.

```json
{
  "schemaVersion": 1,
  "purpose": "synthetic-only",
  "actorRef": "11111111-1111-4111-8111-111111111111",
  "sourceInstanceRef": "22222222-2222-4222-8222-222222222222",
  "snapshotRef": "33333333-3333-4333-8333-333333333333",
  "registrySha256": "<64 lowercase hex digits>",
  "approvedAt": "<UTC ISO 8601 timestamp>",
  "expiresAt": "<UTC ISO 8601 timestamp, maximum 24 hours after approval>",
  "approvedProjects": [
    {"id": "44444444-4444-4444-8444-444444444444", "approvedAlias": null}
  ]
}
```

5. Explicitly configure the trust boundary using owner-controlled environment variables; paths and UUIDs are not caller arguments:
   - PROJECTOS_LUMEN_MODE=synthetic-only
   - PROJECTOS_LUMEN_SCOPE_FILE (absolute path)
   - PROJECTOS_LUMEN_REGISTRY_FILE (absolute path)
   - PROJECTOS_LUMEN_ACTOR_ID
   - PROJECTOS_LUMEN_SOURCE_ID

   Run `node --import tsx packages/local-agent/src/mcp-lumen.ts` from the verified candidate root. This is local stdio, not a public HTTP listener. A disposable fixture generator is in the separate private connectivity kit. Do not install persistent client entries or connect external systems without specific approval.

## Canonical wire contract

The separate server identity remains projectos-lumen-metadata; version 1.1.0. Existing tool names are preserved: projectos_list_projects and projectos_get_manifest. The guarded get returns only a metadata projection, not a raw manifest. Do not expose raw developer tools with the same names alongside the guarded server. The private Python experimental tool projectos_list_approved_metadata is retired from the canonical design, not removed from any installed client (none existed).

- **List**: optional offset 0–500 (default 0), limit 1–25 (default 25), and expectedSnapshotRef. Nonzero offset requires exact expectedSnapshotRef from first page. Every page must preserve source system, instance and approved snapshot ref; any inconsistency requires restarting at offset 0.
- **Get**: exact native projectId UUID and optional expectedSnapshotRef; use expectedSnapshotRef for lookups based on a preceding list. Unauthorized and nonexistent valid UUID use the same generic denial.
- Envelope: schema version, scope synthetic-only, source system projectos-local, opaque source and approved snapshot UUIDs, observation (UTC) and approval expiry, INTERNAL classification, record(s). Records: native ID, owner-approved alias or null; logical ID, owner, governance, status/source_status, local workspace, approval reference, approved budget, evidence, cost, source_updated_at and source snapshot_version all null because not evidenced. Legacy status is a null compatibility alias. approved_snapshot_ref is an owner-side approval snapshot, not a native source version.
- At most 500 source/approved entries, 25 records/page, 2,000,000-byte registry, 128 KiB approval, 32 KiB tool result, depth 64 for JSON; deny duplicate decoded JSON property names. Maximum capture age 60 seconds and approval lifetime 24 hours. No authorization/result cache or stale fallback. Ref association (max 500) and one in-flight capture per process prevent silent same-session reuse/concurrent reads. The hash stays internal.
- Explicit empty scope returns empty; unavailable/expired/revoked scope fails closed. All entries must structurally validate, synthetic root and exact registry/manifest identity/name must agree. Unknown source strings cannot escape through the projection or errors. No arbitrary path, file contents, raw manifest, shell, write, secret, network or restore capability.
- Input schema errors may describe invalid caller-supplied arguments, not source metadata. Owner-side scope file removal and process stop revoke future observations, not prior disclosure. Scope file may be restored by a privileged owner; this is not a durable revocation ledger. Restart after 500 snapshot refs is owner-controlled; never mix pagination across sessions.

## Validation and residual risk

Run actual test client and complete positive/negative tests, revoke scope and confirm generic denial, verify unchanged fixture digest. ProjectOS base, local metadata boundary, actual Lumen invocation and hosted OAuth are separate gates. Filesystem identity/rechecks mitigate accidental links/concurrent modifications, not hostile local administrators or every TOCTOU race. The prototype is not cryptographically authenticated, hardened OS sandboxed, remotely authorized, or production audited. Direct JSON parsing accepts only valid syntax plus the duplicate-key/depth pass; review this new lexical security control independently before real-world use. A hung filesystem can outlive the observation deadline; trusted local media only. No implicit registry, no real metadata onboarding in this version. Do not treat test results as live connector evidence.
