# Proposal

## Why

`@dsh-studio/plugin-mcp-lazy` adds a dormant stdio MCP proxy with two fixed tools, a disabled setup
row, a runtime SDK dependency, an inventory row, and dedicated documentation. The owner wants this
plugin removed completely instead of maintained in the setup.

## What Changes

- **BREAKING** Remove `@dsh-studio/plugin-mcp-lazy` completely, including its package source, built
  output, tests, locale, composition fragment, vendored setup copy, TypeScript project reference,
  root SDK devDependency, setup default row, shipped profile selection, and lockfile entries.
- Remove the `dsh-studio-mcp-lazy` proxy tools and row from the setup composition, composition
  validation, documentation, and active requirements; delete the `lazy-mcp` capability.
- Remove the `@modelcontextprotocol/client` dependency-inventory row and its plugin-backlog update
  procedure and verification command.
- Retire the `dsh-setup-mcp-lazy` and `dsh-studio-mcp-lazy` owner-patch row ids in dogfood
  reconciliation and document the migration to profile-owned static
  `@deepseek-ai/dsh-mcp-client` rows.
- Keep independently selected standalone plugin installations, profile-owned MCP configuration, and
  all unrelated plugins and DSH MCP adapter contracts unchanged.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `lazy-mcp`: removed in full with the plugin.
- `portable-setup`: owner defaults no longer include a lazy MCP row; dogfood only grants inherited
  config tolerance to `dsh-studio-observability`, retires the removed lazy row ids, and documents
  profile-owned static MCP adapters.
- `goal-continuity`: the read-only reviewer example no longer names the removed `mcp_call` tool.

## Impact

- Workspace and setup: `packages/plugin-mcp-lazy/**`, `tsconfig.json`, `package.json`,
  `pnpm-lock.yaml`, `packages/setup/**`, `profiles/desktop.plugins.json`.
- Runtime integration: `packages/plugin-dependencies/dependencies.yml`,
  `packages/plugin-backlog/src/host/{dependency,release-tree}.ts`, setup generation, and composition
  and dogfood validation.
- Documentation and specs: `README.md`, `docs/{install,plugins,setup-composition,contributing,openspec-status}.md`,
  the removed `docs/lazy-mcp.md`, `openspec/specs/lazy-mcp/spec.md`, and the affected active specs.

Historical OpenSpec archives, release notes, and recorded review records are not rewritten.
