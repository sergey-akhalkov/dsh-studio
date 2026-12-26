## REMOVED Requirements

### Requirement: Finished-turn signal

**Reason**: The in-repo notifications plugin is removed; `dsh-notify-me` owns session completion alerts.

**Migration**: Use the installed `dsh-notify-me` bundle and its Settings → Notifications section.

### Requirement: Pending-interaction signal

**Reason**: The in-repo notifications plugin is removed; `dsh-notify-me` owns approval, question, and plan-review alerts.

**Migration**: Use the installed `dsh-notify-me` bundle and its approval and question settings.

### Requirement: Suppression while the owner is looking

**Reason**: The in-repo notifications plugin is removed; viewing rules belong to the upstream plugin.

**Migration**: Use the `dsh-notify-me` foreground and current-conversation options.

### Requirement: One delivery path per event

**Reason**: The in-repo notifications plugin is removed; delivery channels belong to the upstream plugin.

**Migration**: Configure the upstream notification channels in Settings → Notifications.

### Requirement: Multiple clients of one origin

**Reason**: The in-repo notifications plugin is removed; multi-window behavior belongs to the upstream plugin.

**Migration**: Use the upstream multi-window claim and approval actions where available.

### Requirement: Notification channels

**Reason**: The in-repo notifications plugin is removed; channel selection belongs to the upstream plugin.

**Migration**: Use the upstream system notification, sound, and title marker channels.

### Requirement: Finished-signal precedence

**Reason**: The in-repo notifications plugin is removed; finish alert policy belongs to the upstream plugin.

**Migration**: Use the upstream completion settings and sound selection.

### Requirement: A signal is never invisible

**Reason**: The in-repo notifications plugin is removed; title and fallback behavior belongs to the upstream plugin.

**Migration**: Use the upstream title marker and notification fallbacks.

### Requirement: Trace lifetimes

**Reason**: The in-repo notifications plugin is removed; viewed and cleared state belongs to the upstream plugin.

**Migration**: Use the upstream read and mute behavior.

### Requirement: Operating-system notification content

**Reason**: The in-repo notifications plugin is removed; notification content is controlled by the upstream plugin.

**Migration**: Use the upstream privacy and summary settings.

### Requirement: Burst coalescing

**Reason**: The in-repo notifications plugin is removed; batching and throttling belong to the upstream plugin.

**Migration**: Use the upstream event rules and cooldowns.

### Requirement: Delivery-time recheck

**Reason**: The in-repo notifications plugin is removed; delivery-time suppression belongs to the upstream plugin.

**Migration**: Use the upstream foreground and current-conversation rules.

### Requirement: Opening the signalled session

**Reason**: The in-repo notifications plugin is removed; notification activation belongs to the upstream plugin.

**Migration**: Use the upstream click-to-open and window-raise helpers.

### Requirement: Preferences and defaults

**Reason**: The in-repo notifications plugin is removed; preferences now live in the upstream Settings → Notifications section.

**Migration**: Configure `dsh-notify-me` in Settings → Notifications or its profile patch.

### Requirement: Storage unavailability

**Reason**: The in-repo notifications plugin is removed; its localStorage contract no longer applies.

**Migration**: Use the upstream plugin's browser-local settings behavior.

### Requirement: Permission and degradation

**Reason**: The in-repo notifications plugin is removed; permission handling belongs to the upstream plugin.

**Migration**: Grant notification permission from the browser or the upstream settings section.

### Requirement: Root sessions only

**Reason**: The in-repo notifications plugin is removed; subagent filtering belongs to the upstream plugin.

**Migration**: Use the upstream subagent-session setting.

### Requirement: Surface parity

**Reason**: The in-repo notifications plugin is removed; Web and Desktop behavior belongs to the upstream plugin.

**Migration**: Use the upstream bundle on the Web GUI and Desktop; see its documented platform differences.
