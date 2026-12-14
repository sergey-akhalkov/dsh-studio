# Proposal

## Why

Windows desktop control is already available through the experimental DSH Computer use bundle. Shipping Nuphus alongside it adds a separate runtime prerequisite, guidance skill, and maintenance burden that the setup no longer needs.

## What Changes

- **BREAKING** Remove `@dsh-studio/plugin-nuphus-mcp` completely, including its Host module, guidance row, `nuphus-discipline` skill, composition fragment, metadata, built output, and tests.
- **BREAKING** Remove `nuphus-mcp` from the shipped lazy MCP configuration, Observability signal map, dependency inventory, installation prerequisites, and generated setup distribution.
- **BREAKING** Withdraw the standalone plugin and all its previously listed versions from the next generated market index.
- Keep `serena` as the sole shipped lazy MCP server, with its existing command, arguments, guidance, `toolCallTimeoutMs: 120000`, and `mcp_tools`/`mcp_call` interface.
- Reconcile retired standalone package identities in development profiles and recognize retired guidance rows during non-destructive installation verification, including profiles that set only `disabled` on a surviving row while inheriting changed setup config.
- Replace the Workflows-view acceptance instructions with the built-in DSH Computer use accessibility-tree check against a Chromium window displaying a throwaway Web host.
- Remove obsolete installation instructions, examples, product descriptions, and active specification references. Preserve historical archives and the narrow compatibility checks needed for existing profiles.

## Capabilities

### New Capabilities

### Modified Capabilities

- `lazy-mcp` — [Serena lazy server](../../specs/lazy-mcp/spec.md) defines Serena as the sole shipped server and preserves the existing proxy and one-home contracts.
- `portable-setup` — [Portable setup](../../specs/portable-setup/spec.md) updates owner defaults, retired-row handling, migration guidance, and the ownership boundary for Windows desktop control.
- `dev-loop` — [Development loop](../../specs/dev-loop/spec.md) extends retired-package management and updates the retired-row example.
- `plugin-market` — [Plugin market](../../specs/plugin-market/spec.md) limits version accumulation to packages still published by the current release.

## Impact

The change affects the workspace package set, TypeScript project references, pnpm lockfile, generated setup manifest and patch, vendored packages, dependency inventory, composition validation, development-profile reconciliation, dogfood verification, market expectations, contributor guidance, and user documentation.

Existing setup installations receive the removal through a normal setup update, which removes only the setup-owned contribution. Independently installed standalone bundles, their provided rows, profile-owned MCP definitions, and global packages remain under user control and are unchanged until the user removes or updates them. The change performs no global npm uninstall and makes no edit to the owner's profile patch.

Windows desktop control remains available through the independently selected experimental `@deepseek-ai/dsh-cua-bundle` and its `ui-cua` row. The installer and setup gain no new bundle selection or row.

The DSH engine range, generic MCP adapter confirmation requirements, and lazy MCP runtime implementation remain unchanged. The existing `ctx.tools.schemas is not a function` failure requires separate work: this change verifies the Serena proxy contract with its fixture tests and does not claim a successful live on-demand smoke test.
