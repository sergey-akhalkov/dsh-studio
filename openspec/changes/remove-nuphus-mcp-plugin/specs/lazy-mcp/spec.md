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

#### Scenario: Serena on demand

- **WHEN** the model lists and calls the `serena` server through `mcp_tools`/`mcp_call`
- **THEN** the server starts on the first call, its text result reaches the model, later calls reuse the process, and the symbol tools are available after `activate_project`

#### Scenario: No static home

- **WHEN** a profile mounts an enabled static `@deepseek-ai/dsh-mcp-client` row for `serena` while retaining its lazy entry
- **THEN** the lazy call fails with the one-home error naming the server and the static row or tool, and no second process starts

#### Scenario: Profile override

- **WHEN** a profile patch adds, removes, or replaces a lazy server entry
- **THEN** the profile patch restates the complete `servers` list, and the setup's shipped list is unchanged
