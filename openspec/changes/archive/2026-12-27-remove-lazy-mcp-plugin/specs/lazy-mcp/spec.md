## REMOVED Requirements

### Requirement: Dormant server configuration

**Reason**: The Lazy MCP plugin and its lazy-mcp capability are removed.

**Migration**: Configure each MCP server with a profile-owned static `@deepseek-ai/dsh-mcp-client` row, or keep using an independently installed standalone Lazy MCP bundle.

### Requirement: Stdio-only transport for this version

**Reason**: The Lazy MCP plugin and its lazy-mcp capability are removed.

**Migration**: Configure each MCP server with a profile-owned static `@deepseek-ai/dsh-mcp-client` row, or keep using an independently installed standalone Lazy MCP bundle.

### Requirement: Fixed proxy tool surface

**Reason**: The Lazy MCP plugin and its lazy-mcp capability are removed.

**Migration**: The setup no longer registers `mcp_tools` or `mcp_call`; configure a static MCP adapter row when a session needs MCP tools.

### Requirement: On-demand process lifecycle

**Reason**: The Lazy MCP plugin and its lazy-mcp capability are removed.

**Migration**: Configure each MCP server with a profile-owned static `@deepseek-ai/dsh-mcp-client` row, or keep using an independently installed standalone Lazy MCP bundle.

### Requirement: Initialization ownership

**Reason**: The Lazy MCP plugin and its lazy-mcp capability are removed.

**Migration**: Configure each MCP server with a profile-owned static `@deepseek-ai/dsh-mcp-client` row, or keep using an independently installed standalone Lazy MCP bundle.

### Requirement: Name-only server selection

**Reason**: The Lazy MCP plugin and its lazy-mcp capability are removed.

**Migration**: Configure each MCP server with a profile-owned static `@deepseek-ai/dsh-mcp-client` row, or keep using an independently installed standalone Lazy MCP bundle.

### Requirement: Faithful call results

**Reason**: The Lazy MCP plugin and its lazy-mcp capability are removed.

**Migration**: Configure each MCP server with a profile-owned static `@deepseek-ai/dsh-mcp-client` row, or keep using an independently installed standalone Lazy MCP bundle.

### Requirement: One home per server

**Reason**: The Lazy MCP plugin and its lazy-mcp capability are removed.

**Migration**: Use one profile-owned static `@deepseek-ai/dsh-mcp-client` row per server; the setup ships no lazy home.

### Requirement: Static adapter conflict guard

**Reason**: The Lazy MCP plugin and its lazy-mcp capability are removed.

**Migration**: The setup no longer registers proxy tools, so no lazy call can conflict with a static adapter; keep one static adapter per server.

### Requirement: Opt-in lazy MCP servers

**Reason**: The setup no longer ships or mounts the Lazy MCP plugin.

**Migration**: Remove any profile override for `dsh-setup-mcp-lazy` or `dsh-studio-mcp-lazy`; use a profile-owned static `@deepseek-ai/dsh-mcp-client` row for each server, or remove an independently selected standalone package and its dependency.

### Requirement: Proxy verification boundary

**Reason**: The Lazy MCP plugin and its lazy-mcp capability are removed.

**Migration**: No lazy proxy verification remains; MCP adapter behavior is covered by the remaining MCP adapter contracts and tests.
