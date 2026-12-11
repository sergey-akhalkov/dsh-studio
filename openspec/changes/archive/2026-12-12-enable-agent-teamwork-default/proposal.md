# Proposal

## Why

DSH starts new root sessions with Agent teamwork off by default, and the setup’s delegation guidance does not tell agents to use the shared task board. Shipping both the default and the guidance with `dsh-studio` lets the owner install the setup on another machine and delegate work without a manual toggle or a repeated reminder.

## What Changes

- Set `defaultEnabled: true` on the shipped `agent-team` row. New root sessions, including ordinary forks, start with teamwork enabled before their first model step. Saved selections take precedence. Resuming a session preserves its mode even when no selection was saved, and descendants follow their live root’s mode.
- Add an instruction to the existing working-principles contract to use the team task board to record ownership and track progress when delegating independent lanes. A single agent remains the default for sequential work or work that needs shared context.
- Shorten other contract wording while preserving its requirements. The registered section must stay within its existing 6,300-byte and 1,575-token budgets in every configuration.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec/specs/portable-setup/spec.md` — The setup’s owner defaults must enable Agent teamwork for new root sessions wherever the setup is installed, subject to profile overrides.
- `openspec/specs/session-guidance/spec.md` — The existing delegation guidance must direct agents to use the team task board for independent delegated work within the current prompt budget.

## Impact

`packages/setup/defaults.yml` supplies the default, and `pnpm gen` carries it into `packages/setup/cordis.patch.yml`. The existing dogfood check verifies the default in the composed profile and accounts for owner overrides.

The guidance change affects `packages/plugin-working-principles/assets/working-principles/contract.md` and its contract and budget assertions. It uses the task board and team tools already shipped by DSH.
