# Design

## Context

The setup generator discovers every repository plugin package, composes its fragment, declares its
runtime dependencies in the setup manifest, and vendors its publishable files. The Lazy MCP plugin
contributes the `dsh-studio-mcp-lazy` row, carries `@modelcontextprotocol/client` as its only runtime
dependency, and is mounted disabled with an empty server list through `packages/setup/defaults.yml`.
Its removing also retires the `lazy-mcp` capability and the plugin-backlog dependency procedure.

## Goals / Non-Goals

**Goals**

- Remove every live package, generated artifact, configuration reference, inventory row, and
  documentation page owned by the Lazy MCP plugin.
- Preserve unrelated plugins, static MCP adapter support, owner-profile safety, and generated
  reproducibility.
- Keep existing profiles upgrade-safe: orphaned lazy row overrides become inert, and dogfood accepts
  the two removed row ids as retired.

**Non-Goals**

- Removing a user's independently installed standalone copy of the plugin or editing a profile's
  `cordis.patch.yml`.
- Changing the generic `@deepseek-ai/dsh-mcp-client` adapter capability or its safety rules.
- Rewriting historical archives, release notes, or review records.

## Decisions

- Delete the workspace package and let `pnpm gen` prune its vendored setup copy, setup dependency,
  setup patch row, and generated inventory module instead of hand-editing generated files.
- Drop the root `@modelcontextprotocol/client` devDependency and the generator/release-tree
  registry-only dependency special case because no remaining plugin uses that scope.
- Remove the `mcp-client` inventory row, the plugin-backlog procedure and verification command, and
  rewrite the backlog dependency test fixtures to the remaining `yaml` row.
- Replace the lazy composition assertion with absence checks for the removed row, proxy tools,
  static adapter, and removed packages; add both lazy row ids to the dogfood retired set and remove
  the lazy row from the inherited-config exception set.
- Retire `lazy-mcp` through an OpenSpec delta with `retire_capabilities: true`, and modify only
  active requirements that mention the removed row or tools.

## Risks / Trade-offs

- A profile that enabled the removed lazy row loses lazy access to its configured servers. The
  migration is a profile-owned static `@deepseek-ai/dsh-mcp-client` row per server or a rollback to
  a release that still ships the standalone plugin; the setup never rewrites the profile patch.
- Profiles that still carry the retired row ids load them as inert entries; dogfood reports the
  intended retirement instead of failing.
