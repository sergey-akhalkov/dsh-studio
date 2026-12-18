# Spec Delta

## REMOVED Requirements

### Requirement: Shipped lazy MCP servers

**Reason**: The requirement described two shipped servers, including the Nuphus server this change removes, so its scope and confirmation scenario no longer match the shipped configuration.

**Migration**: Replaced by the added `Serena lazy server` requirement; a profile that still wants a desktop automation server defines it in its own patch, and the retired Nuphus identifiers remain inert.

## ADDED Requirements

### Requirement: Serena lazy server

The setup bundle SHALL configure only `serena` in `dsh-studio-mcp-lazy`, preserving its stdio transport, command, arguments, working-directory behavior, and `toolCallTimeoutMs: 120000`. It MUST NOT mount a static `@deepseek-ai/dsh-mcp-client` row for Serena. The Serena guidance bundle SHALL ship only its enabled guidance row and describe access through the lazy proxy.

#### Scenario: Fresh setup composition

- **WHEN** the setup is installed with no override
- **THEN** the lazy row lists exactly `serena`, no static adapter row is mounted, the Serena guidance row is enabled, and the model-facing request contains `mcp_tools` and `mcp_call` without `mcp__serena__*` tools

#### Scenario: Unconfigured desktop automation server

- **WHEN** a proxy call names the removed desktop automation server in a fresh setup
- **THEN** the call fails with an unknown-server error listing `serena` as the only configured server, and no process starts

#### Scenario: No static home

- **WHEN** a profile mounts an enabled static `@deepseek-ai/dsh-mcp-client` row for `serena` while retaining its lazy entry
- **THEN** the lazy call fails with the one-home error naming the server and the static row or tool, and no second process starts

#### Scenario: Profile override

- **WHEN** a profile patch adds, removes, or replaces a lazy server entry
- **THEN** the profile patch restates the complete `servers` list, and the setup's shipped list is unchanged

### Requirement: Serena verification boundary

The proxy lifecycle and Serena on-demand contract SHALL be verified through the existing fixture tests. A successful live on-demand Serena smoke test MUST NOT be claimed while the separate `ctx.tools.schemas is not a function` defect remains unfixed in the lazy runtime; the live smoke test depends on a separate fix or issue.

#### Scenario: Serena on demand fixture contract

- **WHEN** the fixture-backed lazy test harness lists and calls the configured `serena` server through `mcp_tools`/`mcp_call`
- **THEN** the proxy starts the server on the first call, delivers its text result, reuses the process for later calls, and exposes symbol tools after `activate_project` as asserted by the proxy fixtures
