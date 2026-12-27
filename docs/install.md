# Install the setup

The setup is one DeepSeek Harness bundle plus the shipped bundles it expects. The primary installation
path is one command: [`install.ps1`](../install.ps1) enables the required bundles through the same
mechanism as the Plugins page, installs the setup bundle at the latest release, provisions the local
Hindsight runtime when its prerequisites are available, and restarts DeepSeek Harness. It never edits
your profile's own `cordis.patch.yml`, so machine-local preferences keep winning. A runtime that is
already configured and healthy is skipped without prompting, so rerunning for plugin updates stays
non-interactive.

Run the installer from an ordinary PowerShell window, not from a terminal hosted inside DeepSeek
Harness (an agent turn or the in-app terminal). Installing into the `desktop` profile closes and
restarts the app, which kills the process tree behind that terminal and aborts the turn; a reset of
the Harness home while the app runs is worse still, because the running session's file can be removed
from under it (`This turn failed ENOENT`). The installer refuses a `desktop` target when the calling
shell lives inside the app. To verify this checkout on the current machine without touching the live
profile, use [`pnpm dogfood`](#dogfood-on-the-current-machine) instead. Never reset the Harness home
to "fix" an install: it destroys every session;
[docs/session-safety.md](session-safety.md) owns the delete, backup, and recovery protocol.

## Prerequisites

- Windows with DeepSeek Harness Desktop installed. Start it once and quit: the first launch creates
  the `desktop` profile the installer writes to.
- PowerShell 5.1 or newer (PowerShell 7 recommended).
- Network access to GitHub and the plugin registry.
- No separate `gh` installation is required for the setup's GitHub CLI tools: the GitHub CLI plugin
  manages a private verified copy and leaves any system `gh` untouched.
- A DSH version inside the supported `enginesDsh` range in [`dsh.json`](../dsh.json); the open floor
  admits newer releases, and the installer refuses anything below it before changing anything. The
  **Dependencies** right-sidebar tab reports the installed version against that range.
- `uv` on `PATH` for the local Hindsight runtime. When it is missing, the installer warns and skips
  only that phase; the setup does not install system tools.
- A DeepSeek API key for Hindsight: `DEEPSEEK_API_KEY`, `%USERPROFILE%\.hindsight\deepseek.key`, an
  existing Hindsight profile, or a secure prompt during the Hindsight phase.

The one authoritative list of dependency pins and documented prerequisites is
[`packages/plugin-dependencies/dependencies.yml`](../packages/plugin-dependencies/dependencies.yml).
The **Dependencies** right-sidebar tab reports each pin against upstream and each Environment
prerequisite against its declared local installation locations; this page keeps the per-tool
prerequisite instructions below and does not restate the pins.

## One command

Run this from an ordinary PowerShell window:

```powershell
irm https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1 | iex
```

The command downloads and executes the installer in one pipeline: it prints its plan, closes
DeepSeek Harness while it writes the profile, provisions the local Hindsight runtime when possible,
and leaves the window open with the run's exit status.
The pipeline needs no execution-policy change, because a downloaded expression is not a script file.
From `cmd.exe`, wrap it the same way as other installers:

```powershell
powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1 | iex"
```

The script resolves the setup version from the published market index and falls back to the newest
`v*` release tag when that index cannot be read.

The pipeline form runs with the default options. For `-DryRun`, `-Profile`, `-SetupVersion`, or
`-SetupSpec`, download the script and run the file:

```powershell
$installer = Join-Path $env:TEMP 'dsh-studio-install.ps1'
Invoke-WebRequest https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1 -OutFile $installer
& $installer -DryRun
```

The script:

1. Reads the running CLI and DSH version and refuses one outside the supported `enginesDsh` range.
2. Closes DeepSeek Harness (profile writes need the app fully quit) and saves copies of the profile
   manifest, patch, and composed root under `$DSH_HOME/.dsh-studio-backups/` before anything changes.
3. Enables the shipped bundles the setup expects by appending their names to `dsh.profile.bundles` —
   exactly the operation behind the **Plugins** toggles. A shipped bundle the installed DSH version no
   longer provides is dropped by the CLI's compose step; the installer warns and continues without it.
   The profile patch is not touched unless `-TelegramMeshBundle` explicitly provisions the advanced
   static Telegram LAN mesh block described in [the Telegram guide](telegram.md#advanced-static-certificate-mesh).
   Automatic Telegram mesh needs no installer option: the setup enables the Telegram plugin, the owner
   configures the bot once on one PC, and other PCs are added from Telegram. The installer also
   installs the pinned third-party bundles described below.
4. Resolves the setup from the pinned release commit with a filtered, sparse Git fetch of just that
   package, then installs the locally packed archive. A slow link therefore never has to download the
   full repository history; the fetched version and archive bytes are verified before anything changes.
5. Creates the administrator desktop shortcut unless `-NoDesktopShortcut` is set; a missing Desktop
   app is a warning rather than a failed install.
6. Verifies the selection, the installed setup version, that the setup bundle is last in
   `dsh.profile.bundles` (so its defaults outrank the shipped layers), and that `cordis.patch.yml`
   is byte-identical to before.
7. Runs the Hindsight phase after the profile verification: when the runtime is not configured, it
   asks for the DeepSeek key and the export location, installs or updates the pinned
   `hindsight-embed`, starts the daemon, registers the logon task, and verifies a retain/recall
   round-trip. A configured, healthy runtime is skipped with no prompt; a missing `uv` or key warns,
   skips the phase, and still exits successfully. A failure once the phase starts exits non-zero and
   states that the profile was installed.
8. Starts DeepSeek Harness again.

Running the command a second time is safe: it keeps existing selections, installs nothing when the
resolved version is already current, fails the verification when the installed version is not the
resolved one, and skips the Hindsight phase when the runtime is already configured and healthy.

### Installer options

Options apply to the downloaded-file form; the pipeline form runs with the defaults.

| Option                       | Meaning                                                                                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `-DryRun`                    | Print the plan and change nothing.                                                                                                                                       |
| `-Profile <name>`            | Profile to install into. Default `desktop`.                                                                                                                              |
| `-DshHome <path>`            | Harness home. Default `$env:DSH_HOME`, else `~/.dsh`.                                                                                                                    |
| `-DshCli <path>`             | CLI to use. Default `dsh` on PATH, else the Desktop CLI.                                                                                                                 |
| `-SetupVersion <x.y.z>`      | Install that exact release instead of the newest index entry or tag.                                                                                                     |
| `-SetupSpec <spec>`          | Install an explicit package spec, for example a checkout's `packages/setup` directory.                                                                                   |
| `-TelegramMeshBundle <path>` | Advanced static mesh: install this node from an offline Telegram TLS bundle; selects it by computer name, copies only its identity and writes the managed profile block. |
| `-TelegramMeshNode <id>`     | Explicit static mesh node id when computer-name selection is ambiguous.                                                                                                  |
| `-NoStopApp`                 | Abort instead of closing a running DeepSeek Harness; quit the app and rerun.                                                                                             |
| `-NoRestart`                 | Leave DeepSeek Harness closed after installing.                                                                                                                          |
| `-NoDesktopShortcut`         | Do not create the administrator desktop shortcut.                                                                                                                        |
| `-IndexUrl <url>`            | Market index used to pin the release. Default: the published Pages index.                                                                                                |
| `-NoHindsight`               | Install or update the profile only; skip the Hindsight phase.                                                                                                            |
| `-HindsightOnly`             | Run only the Hindsight phase; no DSH profile is read, written, or restarted.                                                                                             |
| `-RepairHindsight`           | Run the Hindsight phase even when the runtime is already configured and healthy.                                                                                         |
| `-DeepSeekApiKey <key>`      | Hindsight key for scripted runs; prefer `DEEPSEEK_API_KEY` or the key file.                                                                                              |
| `-ExportDir <path>`          | Hindsight export directory (a local folder or an existing Git repository).                                                                                               |
| `-ExportRemote <url>`        | Private export remote; `-` removes it and keeps the export local.                                                                                                        |
| `-ApiPort <port>`            | Local Hindsight API port. Default `8888`.                                                                                                                                |
| `-Model <name>`              | DeepSeek model for Hindsight extraction. Default `deepseek-chat`.                                                                                                        |
| `-NoLogonTask`               | Do not register the Hindsight logon task.                                                                                                                                |
| `-SkipVerify`                | Skip the Hindsight key, push-access, and retain/recall checks.                                                                                                           |

When the script is inside a full checkout of this repository it installs that checkout's
`packages/setup`; pass `-SetupVersion` or `-SetupSpec` to install a released bundle instead.

## Administrator desktop shortcut and restart

The installer creates `DeepSeek Harness (Administrator)` on the current user's Desktop unless
`-NoDesktopShortcut` or `-DryRun` is set. The shortcut starts the installed Desktop app through the
Windows UAC prompt; it does not elevate the current app. Close DeepSeek Harness before using it, and
keep the normal shortcut for everyday work.

The `@dsh-studio/plugin-admin-indicator` bundle adds a shield and the visible label **Standard User** or
**Administrator** next to the composer permission control; the label collapses to the shield on narrow
windows. Its “Create admin desktop shortcut” menu action calls the fixed authenticated route and shows a
native success or error toast; it never reads or changes the composer draft and works alongside
attachments. The `/admin-shortcut` command remains available for manual use. The restart action is
behind the row feature flag `restart`, disabled by default; when enabled it asks for confirmation and
requests UAC first, then the elevated helper closes the current app and starts the new elevated
instance. The current session ends; declining UAC leaves the current app running. The actions are
unavailable outside the Desktop app and when DSH already runs as administrator.

"Full access" in the composer is a per-session tool permission, not OS administrator rights. Running
the whole app as administrator gives every session, tool, terminal, MCP server, and subagent the
elevated token, so use administrator mode only when the task needs it. The app restart uses a
detached Windows script: it targets only the owning Desktop process tree, asks the window to close,
force-closes the remaining processes after a short grace, and starts the new instance.

## Bundles the setup enables

Agent Teams is part of supported DSH releases (standard subagent tools and Session ids), so there is
no bundle to enable.

These are optional bundles shipped with DSH versions inside the supported `enginesDsh` range. The
installer selects them; the setup bundle does not duplicate their rows or add them itself.

- **Tool worktree** — `@deepseek-ai/dsh-experimental-tool-worktree`
- **Custom plugin markets** — `@deepseek-ai/dsh-experimental-plugin-market-bundle`
- **Session search** — `@deepseek-ai/dsh-experimental-session-search`
- **Terminal** — `@deepseek-ai/dsh-experimental-terminal-bundle`
- **Change requests & worktrees** — `@deepseek-ai/dsh-experimental-forge-bundle`
- **Conversation-following titles** — `@deepseek-ai/dsh-experimental-session-titles-bundle`
- **Voice Input** — `@deepseek-ai/dsh-experimental-voice-input-bundle` (speech recognition used by
  Telegram voice notes, with the DeepSeek cloud provider preferred when credentials exist)

### Native Codex bundle

The installer also installs and enables the official `@deepseek-ai/dsh-subagent-codex` registry
bundle at the running DSH version (declared under `installBundles.registry` in [`dsh.json`](../dsh.json)).
It registers the `subagent-codex` row, the native `codex` subagent provider, and the
`subagent_codex` tool, and supplies its own pinned Codex CLI payload; native Codex login and
settings remain authoritative. The OpenSpec Explore context guidance calls `subagent_codex` for
substantive Explore investigations. The setup bundle does not depend on or
vendor the native plugin, so a standalone setup install enables **Codex subagent** separately from
the Plugins page (or `dsh plugin add @deepseek-ai/dsh-subagent-codex@<dshVersion>`). A registry
bundle already pinned to another DSH version is updated to the running runtime version. Installing it
does not enable the optional full-access profile override documented in
[native-codex-full-access.md](native-codex-full-access.md). If the registry install fails, the
installer warns and finishes the rest of the setup; rerun it to retry the Codex bundle.

The list is the single source in [`dsh.json`](../dsh.json) (`installBundles`); the standalone installer
contains its own copy, and repository validation fails if the two disagree.

### Pinned third-party bundles

The installer also installs three third-party bundles from commit-pinned git specs:
[**huashu-design**](https://github.com/alchaincyf/huashu-design) (MIT, by 花叔) — an HTML-native
design skill for prototypes, slides, infographics, App Store images, and motion. It is a skill, so
it costs no prompt text per request: the catalog lists it, and its body loads only when invoked. The
next is
[**answer-me-with-html**](https://github.com/QingYunA/answer-me-with-html) (MIT, by QingYunA) — the
native skill and self-contained HTML renderer behind Answer pages. Its separate
`@dsh-studio/plugin-answer-page` adapter inside the setup adds the DSH catalog description, proactive
trigger, workspace-only offline policy, and Explore contract. The third is
[**dsh-notify-me**](https://github.com/chromoany/dsh-notify-me) (MIT, by chromoany) — the default
session notifier. It reports finished turns and waiting approvals, plan reviews, and questions through
native system notifications, sounds, and a title marker on the Web GUI and Desktop, and registers its
own settings under **Settings → Notifications**. Notifications for the conversation in view stay
quiet, and Windows Desktop can answer an approval from its native toast. Its optional external push
and host-side fallback stay off unless configured in the profile patch. It replaces the removed
`@dsh-studio/plugin-notifications` bundle.

None of the upstream bundles is part of `@dsh-studio/setup`; they are separate profile dependencies that
the installer adds with `dsh plugin add` and selects before the setup bundle, so the setup stays last.
Keeping them separate leaves each upstream package to own its skill provider, renderer, helpers or assets, and
dependencies. The specs pin commits, so
every machine installs the same tree; the profile records the package name, so a repository name that
differs from it (or a scoped package) still selects correctly. [`dsh.json`](../dsh.json)
(`installBundles.git`) is the source; the standalone installer carries the same specs, and
`validate:repo` fails when they disagree or when the spec is not commit-pinned.

A failed fetch (offline, GitHub unavailable, or still unfinished after 120 seconds) warns and the
installation continues without the bundle; rerunning the installer retries it. To remove it, close
DeepSeek Harness and run
`dsh plugin --profile desktop remove huashu-design`, which drops both the dependency and the
selection. The same command with `dsh-notify-me` or `answer-me-with-html` removes those bundles.

The skill detects its own environment and names the missing capability instead of failing silently.
Screenshots, PPTX export, and MP4 rendering need a Chromium that Playwright can launch — after
`pip install playwright`, `python -m playwright install chromium`; for the bundled Node scripts,
`npx playwright install chromium` — plus `ffmpeg` for video audio. The bundle's Node dependencies
(`playwright`, `pptxgenjs`, `pdf-lib`) arrive with the install.

The catalog entry is English. The upstream skill is Chinese-only: its catalog line and its trigger
words are Chinese, so an English or Russian request would not route to it. The setup mounts
`@dsh-studio/plugin-huashu-design`, which wins the `huashu-design` name with a rank between a user
skill and the bundled root: the skills list shows an English description and English trigger words,
and loading returns the installed upstream manual unchanged plus an English directive to talk in the
user's language and write the deliverable's own copy in English unless asked otherwise. The adapter
ships no upstream bytes — it reads the installed package and lists nothing when that bundle is
absent, and a local user or project skill with the same name still wins. The manual itself stays
Chinese; nothing in it needs your reading.

To move the pin, change the commit in `dsh.json` and in `install.ps1`'s `$GitBundles`, compare the
new upstream SKILL.md frontmatter with the English description in
`packages/plugin-huashu-design/src/host/index.ts`, and re-sync that description, its trigger words,
and the skill name if they changed — the adapter is the catalog entry, so a pin bump that leaves it
behind shows the previous scope — then run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`.

For `answer-me-with-html`, the setup mounts `@dsh-studio/plugin-answer-page` as an adapter over the
installed native skill. It shadows the bundled catalog entry at rank 550 (a local user or project
skill at 500 still wins), supplies the DSH description, appends the deployment policy to the
installed upstream `SKILL.md`, and points the resource base at the installed skill directory so
`scripts/am.mjs` resolves. It ships no upstream bytes and lists nothing when the native bundle is
absent; `alwaysOn: false` keeps the installed skill and adapter and drops only the always-on trigger
section. To move this pin, change the commit in `dsh.json` and `install.ps1`, compare the new upstream
`SKILL.md` and renderer flags with the policy in `packages/plugin-answer-page/src/host/index.ts`, then
run `pnpm build`, `pnpm gen`, and `pnpm validate:repo`. Removing the native bundle with
`dsh plugin --profile desktop remove answer-me-with-html` leaves the adapter with no skill to list.

The development host does not run the installer and mirrors a Desktop profile that may be stale or
lack third-party bundles. `pnpm dev` therefore also installs and selects every commit-pinned spec in
`dsh.json` → `installBundles.git` in the isolated development profile, including `dsh-notify-me`,
`answer-me-with-html`, and `huashu-design`; a failed fetch warns, stale Desktop pins are replaced, and the requested setup
target stays last.

## Manual install

Use this path when you cannot run the installer, for example on a CLI-only machine.

1. Open **Plugins** and enable the same bundles listed above. The **Custom plugin markets** toggle adds
   the **Discover** tab.
2. In **Discover**, select **Add index source** and enter:

   ```text
   https://sergey-akhalkov.github.io/dsh-studio/index.json
   ```

3. Select the **dsh-studio** market, open the **dsh-studio** entry, and select **Install**.
4. Confirm the version and its source. The bundle is added to the running profile, its patch applies,
   and the setup rows and owner defaults appear in the composed config.

![DeepSeek Harness Discover tab showing the dsh-setup market index with the setup bundle and plugin entries](images/discover-market.png)

The full setup also ships two guidance bundles. The full packaged Ponytail prompt is always on by
default and its skill remains available on demand, and the first-party working contract is always on
by default with two skills on demand. See [ponytail.md](ponytail.md) and [principles.md](principles.md)
for the prompt cost, the `alwaysOn: false` opt-outs, and removal.

Individual plugins are listed as their own entries. Installing one mounts only that plugin; use either
the full setup or individual plugins for a given plugin, not both. The Ponytail entry behaves the same
way whether it arrives with the setup or on its own.

The market path does not add the pinned third-party bundles: install them with the same commands the
installer runs (with DeepSeek Harness closed):

```sh
dsh plugin --profile desktop add "github:chromoany/dsh-notify-me#7c76c685f199935f6740e4923e992036bc34a37c"
dsh plugin --profile desktop add "github:alchaincyf/huashu-design#937113133ae446a69ea19d4ceed6cbd2ed3c7735"
```

## Install without the market

The setup is an ordinary git-hosted bundle. Install a specific release commit directly (for example
when the market is unavailable or you want an exact pin):

```sh
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/setup"
```

Quit DeepSeek Harness completely before running that command, then start it again. The commit and
package directory are the same values the market index lists for the release.

## Dogfood on the current machine

From a checkout, `pnpm dogfood` verifies the installer against this machine's own profile **without
changing it**:

1. snapshots the live `desktop` profile's manifest, patch, composed root, and workspace file under
   `.tmp/dogfood-snapshot-*` and hashes the live files it checks;
2. copies `package.json`, `cordis.patch.yml`, `cordis.yml`, `pnpm-workspace.yaml`, and, when present,
   the lockfile and `.npmrc` into a throwaway Harness home as a profile named `owner-copy` (`desktop`
   is never a dogfood target, so the installer cannot take its stop/restart path);
3. runs `install.ps1 -Profile owner-copy -NoStopApp -NoRestart -NoHindsight` against this checkout's
   setup bundle, so dogfood never touches the live Hindsight runtime;
4. composes the copy with the installed CLI and checks that the installer enabled only the documented
   bundles and kept the setup bundle last, the profile patch copy is byte-identical, the installed
   setup version matches the checkout, the setup rows and defaults compose, and every row the owner
   patched keeps its effective config;
5. proves the live profile files are byte-identical afterwards.

When the copied Desktop profile still depends on or selects `@dsh-setup/setup` or a standalone
`@dsh-setup/plugin-*` bundle, the command refuses before composing or installing, names those bundles,
leaves the copied and live profile files unchanged, and points to the copy-only rehearsal in
[Migrate from the dsh-setup identity](#migrate-from-the-dsh-setup-identity). It never removes the
legacy bundle or edits the copied patch.

The owner-row check accepts the retired legacy row ids (`dsh-setup-nuphus-mcp`,
`dsh-setup-nuphus-guidance`, `dsh-studio-nuphus-guidance`, `dsh-setup-delegation-rules`,
`dsh-setup-mcp-lazy`, `dsh-studio-mcp-lazy`, and the pre-rebrand `dsh-setup-goal-continuity`) as
absentable
no-ops only when the installed composition omits those rows; every active owner-patched row must
still keep its effective config. Only for a surviving owner row whose patch sets just `disabled` on
`dsh-studio-observability` may the inherited setup config change while the owner flag is preserved;
every other surviving owner row keeps strict comparison, and an explicitly owner-set `config` is
compared strictly. Accepting `dsh-setup-goal-continuity` as
retired does not migrate its owner config to `dsh-studio-goal-continuity`: the installer never
edits the profile patch, so dogfood warns about the unmigrated config, and
[Retarget profile-patch overrides](#retarget-profile-patch-overrides) remains the manual source.

The running app is never stopped or restarted and the live profile is never written, so the command is
safe from an agent session or the in-app terminal. It exits non-zero on a failed check, keeps the live
snapshot for recovery, and keeps the throwaway home with `DSH_KEEP=1` for inspection. The owner home
and profile default to the running ones; `DSH_HOME`, `DSH_PROFILE`, and `DSH_CLI` override them.

After every release, the mandatory agent rollout in [releasing.md](releasing.md#procedure) step 8
dogfoods the released checkout, backs up the live profile files, then applies the released setup to
the running `desktop` profile in-process with `plugin_manager` `install_bundle` and verifies the
installed version and active bundle; this does not restart or reload the app. For a manual install
or recovery, run the one-command installer from an external PowerShell window: it closes and
restarts DeepSeek Harness itself, after the dogfood run has shown the checkout installs cleanly
against the current profile.

## Update

Rerun the same one command. It resolves the newest released setup version, installs it over the
current one, and fails the verification when the installed version is not the resolved one. When the
resolved version is already current, the run changes nothing and reports that version. The Hindsight
phase is skipped when the runtime is configured and healthy; `-RepairHindsight` forces it.

An agent session applies the same released update with the post-release `plugin_manager` rollout in
[releasing.md](releasing.md#procedure) step 8 instead of running the installer from a hosted shell.

A profile that still depends on or selects `@dsh-setup/setup` or a standalone `@dsh-setup/plugin-*`
bundle is not updated: the installer refuses it as a legacy identity. Use
[Migrate from the dsh-setup identity](#migrate-from-the-dsh-setup-identity) once, then return here.

To pin an exact version or install a checkout, use the downloaded-file form with `-SetupVersion` or
`-SetupSpec`; older listed versions remain installable if you need to pin back.

## Migrate from the dsh-setup identity

Version 1.x shipped `@dsh-setup/setup` and standalone `@dsh-setup/plugin-*` bundles. The 2.0.0 release
moves the repository, package scope, row ids, and prompt sections to `dsh-studio`. A 1.x profile is a
different package identity, not an update target: the installer detects any remaining legacy bundle
before it writes and refuses, in normal and `-DryRun` modes alike. Migration is a one-time manual
procedure; after it, the [Update](#update) path applies again.

The old repository name, installer URL, and market source are retired. GitHub may redirect the old
raw URL (`https://raw.githubusercontent.com/sergey-akhalkov/dsh-setup/main/install.ps1`) to the renamed
repository instead of returning 404, so do not treat a redirect as a working legacy path; use the
commands below and the [new market source](#re-add-the-market-source-and-install). Close DeepSeek
Harness for every profile-writing step and run the installer from an external PowerShell window.

1. **Snapshot the profile.** Copy the `desktop` profile directory, which carries the manifest and the
   patch, somewhere outside the Harness home. This copy is the rollback source; the installer's own
   `.dsh-studio-backups` directory covers only its own run. Adjust the path if `DSH_HOME` is not
   `%USERPROFILE%\.dsh`:

   ```powershell
   $snapshot = Join-Path $env:USERPROFILE 'dsh-setup-profile-backup'
   New-Item -ItemType Directory $snapshot -Force | Out-Null
   Copy-Item "$env:USERPROFILE\.dsh\profiles\desktop" (Join-Path $snapshot 'desktop') -Recurse
   ```

2. **Confirm the refusal.** Download the installer as shown under [One command](#one-command), then run
   it once in each mode with the app closed:

   ```powershell
   $installer = Join-Path $env:TEMP 'dsh-studio-install.ps1'
   Invoke-WebRequest https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1 -OutFile $installer
   & $installer -DryRun
   & $installer
   ```

   Both runs stop before the plan or any profile write, name every legacy bundle, and print the
   matching removal commands with the resolved CLI path
   (`& '<dsh.cmd>' plugin --profile desktop remove …`), so they run even when `dsh` is not on `PATH`.
   A mixed profile that already selects `@dsh-studio/setup` is refused the same way: legacy detection
   takes precedence.

3. **Rehearse on a throwaway copy.** Keep this work in one PowerShell window so the earlier variables
   stay in scope. Copy the same profile into a temporary Harness home as a profile named
   `migration-rehearsal` — not `desktop`, because the CLI cannot dump the Electron-owned Desktop
   profile — point `DSH_HOME` at it, and perform the removals, patch retargeting, and replacement
   install there first. Carry the replacement choice from step 5 into the rehearsal: the installer
   installs the full setup, so a standalone choice installs only the matching `@dsh-studio/plugin-*`
   bundles with `dsh plugin add` instead. `-NoHindsight` and `-NoDesktopShortcut` keep the rehearsal
   away from the machine's Hindsight runtime and Desktop, and `-NoStopApp -NoRestart` keep the live app
   out of it:

   ```powershell
   $rehearsal = Join-Path $env:TEMP 'dsh-studio-migration'
   New-Item -ItemType Directory (Join-Path $rehearsal 'profiles') -Force | Out-Null
   Copy-Item (Join-Path $snapshot 'desktop') (Join-Path $rehearsal 'profiles\migration-rehearsal') -Recurse
   $env:DSH_HOME = $rehearsal
   ```

   The rehearsal copy still carries the legacy bundles, so remove them there with `DSH_HOME` pointing
   at the copy and the rehearsal profile named explicitly, and retarget its patch at
   `profiles/migration-rehearsal/cordis.patch.yml` as described under
   [Retarget profile-patch overrides](#retarget-profile-patch-overrides); the `desktop` names there
   belong to the live procedure:

   ```powershell
   dsh plugin --profile migration-rehearsal remove @dsh-setup/setup
   dsh plugin --profile migration-rehearsal remove @dsh-setup/plugin-<name>
   ```

   Repeat the second command for every legacy plugin the refusal named. The full setup and a
   standalone `@dsh-studio/plugin-*` bundle must not be combined when the package's rows are also
   part of the current setup, so remove only what the chosen replacement would duplicate. For the
   full setup, remove already-selected standalone packages whose rows the current setup includes.
   A retired package whose rows the current setup no longer ships, such as the old Nuphus guidance
   integration, is not a duplicate and its removal is voluntary; see
   [Retired Nuphus integration](#retired-nuphus-integration). For a standalone choice, remove any
   selected `@dsh-studio/setup` first, because the full setup already mounts the same rows:

   ```powershell
   dsh plugin --profile migration-rehearsal remove @dsh-studio/setup
   dsh plugin --profile migration-rehearsal remove @dsh-studio/plugin-<name>
   ```

   For the full setup, run
   `& $installer -DshHome $rehearsal -Profile migration-rehearsal -NoHindsight -NoDesktopShortcut -NoStopApp -NoRestart`.
   For a standalone choice, add only the matching `@dsh-studio/plugin-*` bundles to that profile
   instead, for example
   `dsh plugin --profile migration-rehearsal add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/plugin-<name>"`
   (the market path works the same way); the installer always installs the full setup.

   Use `dsh --profile migration-rehearsal --dump-config` only to confirm the four renamed
   observability `mounted.section` values and each retargeted override's effective value; the dump is
   not a readiness check. To check readiness, boot the rehearsal profile in the web host
   (`dsh --profile migration-rehearsal web` with `DSH_HOME` still pointing at `$rehearsal`), open its
   Observability view, and quit the host when done. Restore `DSH_HOME` to its previous value (or
   `Remove-Item Env:DSH_HOME` if it was unset) when moving to the live profile.
   `pnpm dogfood` is not this rehearsal: against a copied legacy Desktop profile it refuses before
   composing or installing, names the bundles, leaves the copied and live files unchanged, and points
   to this copy-only rehearsal.

4. **Remove every legacy bundle.** With the app closed, run the removal command the refusal printed for
   each `@dsh-setup/setup` or `@dsh-setup/plugin-*` bundle; removal drops both the dependency and the
   selection:

   ```powershell
   dsh plugin --profile desktop remove @dsh-setup/setup
   dsh plugin --profile desktop remove @dsh-setup/plugin-<name>
   ```

   Repeat for every bundle the refusal named — a standalone legacy plugin is refused even when no
   legacy setup is installed. Then remove only what the chosen replacement would duplicate. If you
   plan to install the full new setup and `dsh.profile.bundles` selects standalone
   `@dsh-studio/plugin-*` packages whose rows are part of the current setup, remove those packages
   first; the full setup mounts those same rows. Do not remove a retired package merely because it
   is standalone: `@dsh-studio/plugin-nuphus-mcp` provides guidance that the current setup no
   longer ships, so removing it is voluntary under
   [Retired Nuphus integration](#retired-nuphus-integration). If you choose standalone plugins
   instead, remove any selected `@dsh-studio/setup` first, because the full setup mounts the same
   rows:

   ```powershell
   dsh plugin --profile desktop remove @dsh-studio/setup
   dsh plugin --profile desktop remove @dsh-studio/plugin-<name>
   ```

5. **Choose one replacement.** Install either the full `@dsh-studio/setup` or, for each standalone
   legacy plugin you want to keep on its own, the matching `@dsh-studio/plugin-*` bundle. Never install
   both for the same plugin: the full setup already mounts every plugin row that belongs to the
   current setup, and a second standalone selection of such a package duplicates it. Before
   installing standalone plugins, remove a selected full setup as step 4 describes; before
   installing the full setup, remove selected standalone packages whose rows the current setup
   includes. Leave the independently selected retired Nuphus package in place if you still want its
   guidance, or remove it voluntarily as described under
   [Retired Nuphus integration](#retired-nuphus-integration). A Discover/market installation and a
   direct `dsh plugin add` bypass the installer and its legacy guard, so remove every legacy bundle
   before installing anything; otherwise nothing stops the profile from carrying both identities.

### Retarget profile-patch overrides

The installer never rewrites the profile patch, and an override keyed to an old row id silently stops
applying. In `profiles/desktop/cordis.patch.yml`, change only the ids below; leave any `dsh-setup-…`
id not listed here in its old spelling.

| Old profile-patch id            | Current id                       |
| ------------------------------- | -------------------------------- |
| `dsh-setup-admin-indicator`     | `dsh-studio-admin-indicator`     |
| `dsh-setup-answer-page`         | `dsh-studio-answer-page`         |
| `dsh-setup-dependencies`        | `dsh-studio-dependencies`        |
| `dsh-setup-exploratory-testing` | `dsh-studio-exploratory-testing` |
| `dsh-setup-goal-continuity`     | `dsh-studio-goal-continuity`     |
| `dsh-setup-hindsight`           | `dsh-studio-hindsight`           |
| `dsh-setup-huashu-design`       | `dsh-studio-huashu-design`       |
| `dsh-setup-issue-triage`        | `dsh-studio-issue-triage`        |
| `dsh-setup-loop-guard`          | `dsh-studio-loop-guard`          |
| `dsh-setup-observability`       | `dsh-studio-observability`       |
| `dsh-setup-openspec`            | `dsh-studio-openspec`            |
| `dsh-setup-ponytail`            | `dsh-studio-ponytail`            |
| `dsh-setup-question-timeout`    | `dsh-studio-question-timeout`    |
| `dsh-setup-refactoring`         | `dsh-studio-refactoring`         |
| `dsh-setup-rtk`                 | `dsh-studio-rtk`                 |
| `dsh-setup-rust`                | `dsh-studio-rust`                |
| `dsh-setup-telegram`            | `dsh-studio-telegram`            |
| `dsh-setup-working-principles`  | `dsh-studio-working-principles`  |

If the patch copies the shipped observability map, also replace its three `mounted.section` values:
`dsh-setup:ponytail` → `dsh-studio:ponytail`, `dsh-setup:working-principles` →
`dsh-studio:working-principles`, and `dsh-setup:rtk` → `dsh-studio:rtk`. A copied map that keeps an
old section reports that signal as `not mounted` in the Observability view.

The retired ids below have no current counterpart and keep their old spelling. Leave them where they
are; their overrides load as no-ops only while the installed composition contains no row with that
id. The setup never rewrites the profile patch:

- `dsh-setup-nuphus-mcp` is a retired static adapter row that configures nothing. The setup ships
  no lazy proxy row; configure a server with a profile-owned static `@deepseek-ai/dsh-mcp-client`
  row instead. An old opt-out on this row no longer disables the server, and the profile's own
  adapter row is where the server is removed.
- `dsh-setup-mcp-lazy` and `dsh-studio-mcp-lazy` were removed with the Lazy MCP plugin. Both ids
  are inert without that package. Move each server to a profile-owned static
  `@deepseek-ai/dsh-mcp-client` row, or remove an independently selected standalone package's
  dependency and bundle selection; see
  [Retired Lazy MCP integration](#retired-lazy-mcp-integration).
- `dsh-setup-nuphus-guidance` and `dsh-studio-nuphus-guidance` were retired with the standalone
  desktop automation guidance bundle. They have no replacement first-party row or package. An
  override for either id is inert only when the installed composition contains no such row: if an
  independently selected standalone package still provides its guidance row, that row remains until
  the user removes the standalone selection and dependency as described under
  [Retired Nuphus integration](#retired-nuphus-integration).
- `dsh-setup-delegation-rules` was removed without a replacement plugin. The composed profile
  ignores the old entry.
- `dsh-setup-codex-subagent` and `dsh-studio-codex-subagent` were removed with the custom Codex
  subagent plugin. Both ids are inert without that package. Remove any override for them; the native
  `codex` provider comes from `@deepseek-ai/dsh-subagent-codex`.
- `dsh-setup-settings` and `dsh-studio-settings` were removed with the `DSH setup` settings page
  plugin. Both ids are inert without that package. Plugin settings live in the profile patch: remove
  any leftover override for the removed page and edit the affected plugin row there instead.
- `dsh-setup-worktrees` and `dsh-studio-worktrees` were removed with the Worktrees plugin. Both ids
  are inert without that package. Remove any leftover override for the removed row; the former
  scheduled sweep and sidebar no longer ship. Existing sweep reports remain on disk.
- `dsh-studio-live-jobs` was removed with the live background jobs plugin. The id is inert without
  that package. Remove any leftover override for the removed row.
- `dsh-setup-workflows` and `dsh-studio-workflows` were removed with the Workflows plugin. Both ids
  are inert without that package. Remove any leftover override for the removed row.
- `dsh-setup-verification-gate` and `dsh-studio-verification-gate` are the removed verification-gate
  row. Both load as no-ops. A profile that selected the standalone `@dsh-studio/plugin-verification-gate`
  bundle removes that bundle from `dsh.profile.bundles` and its profile dependency. Remove any
  leftover override for the removed row. Rollback is a version downgrade.

### Re-add the market source and install

For the full setup, rerun the [one command](#one-command) after the removals and the patch edits. For a
matching standalone plugin, install its `@dsh-studio/plugin-*` entry from the market, or use the direct
commit-pinned spec in [Install without the market](#install-without-the-market) with that plugin's
package directory instead of the setup one, for example:

```powershell
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/plugin-rust"
```

Substitute your selected plugin's directory. The market and direct
paths bypass the installer guard, so the legacy bundles must already be gone before either one.

The market source moved. In **Discover**, remove the retired `dsh-setup` source if it remains, select
**Add index source**, and enter:

```text
https://sergey-akhalkov.github.io/dsh-studio/index.json
```

The renamed **dsh-studio** market lists the current setup and plugin entries. The old
`https://sergey-akhalkov.github.io/dsh-setup/index.json` is retired.

### Verify the migration

With the app closed again (the installer may have restarted it), verify the migrated live profile from
the app: start DeepSeek Harness, check that each retargeted override shows its expected effective value
on the affected plugin's page or setting, and open **Observability** to confirm every copied section
that the owner config leaves enabled reports `mounted`; a section the owner deliberately disabled is
expected not to. In `profiles/desktop/package.json`, confirm no `@dsh-setup/` dependency or selection
remains.

The rehearsal dump from step 3 is not a general readiness check: use it only for the four renamed
configured `mounted.section` values and each retargeted override's effective value, and require
exactly one active `dsh-studio-*` row set. Do not require zero `dsh-setup-*` rows: an owner-inserted
row such as a custom `@deepseek-ai/dsh-mcp-client` adapter keeps its own spelling and is legitimate.
Check instead that every legacy bundle and row the migration replaced is gone or replaced by its
current counterpart, retired ids with no matching mounted row remain no-ops, and each MCP server has
exactly one active adapter. Check runtime readiness in the running rehearsal profile's Observability
view: only enabled sections report `mounted`, so a section the owner deliberately disabled is
expected not to. The installer separately verifies the setup selection, order, version, and patch
preservation.

After the new setup is installed, later releases follow the ordinary [Update](#update) path; the
one-time migration above is not repeated.

### Rollback

The snapshot from step 1 is the rollback. Quit the app and restore the snapshot's `package.json` and
`cordis.patch.yml` into `profiles/desktop`; the restored manifest carries the original
`dsh.profile.bundles` selection. Then reinstall only the legacy packages that selection contained,
from the pinned legacy commit, with the app still closed. For a former full-setup installation:

```powershell
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#ea463392807ae91f1326de53f1c085521e322e24&path:/packages/setup"
```

For a standalone profile, restore each selected `@dsh-setup/plugin-*` package from the commit its
saved manifest records, using the renamed repository URL and that package's original directory; never
add the full setup to a standalone rollback, because both would mount the same row:

```powershell
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<saved-commit>&path:/<package-directory>"
```

Read `<saved-commit>` and `<package-directory>` from the `@dsh-setup/plugin-*` spec in the snapshot's
`package.json`; its `pnpm-lock.yaml` records the same commit when the spec is not commit-pinned. A
plugin retired before `v1.1.0` — for example `@dsh-setup/plugin-delegation-rules` — is absent from
that release tree, so its own recorded commit and original directory are the only correct source.
Substitute one pair per legacy plugin the restored selection contains.

The full-setup command's commit is the `v1.1.0` release, the last `@dsh-setup/setup`; its own
`enginesDsh` range still applies. The current installer refuses a legacy source by design, so the
direct `dsh plugin add` is the rollback path. If a commit is not reachable from the renamed
repository, keep your own clone and check out that package's saved commit, then add its original
package directory through the same `dsh plugin add` command: for the full setup the `v1.1.0` commit is
the fallback, while a standalone plugin uses its own saved commit because a retired plugin such as
`@dsh-setup/plugin-delegation-rules` is absent from the `v1.1.0` tree. The old market index is
not a rollback source; the pinned commit is the recovery.

Rehearse the rollback on the `migration-rehearsal` copy from step 3 before touching the live profile:
restore the snapshot's `package.json` and `cordis.patch.yml` into `profiles/migration-rehearsal`, then
repeat the add commands above with `--profile migration-rehearsal`, for example
`dsh plugin --profile migration-rehearsal add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/setup"`.
The `desktop` commands are the live procedure, run only after the rehearsal composes cleanly.

## Apply local changes from a linked checkout

Check the profile's `dependencies."@dsh-studio/setup"` in `profiles/<name>/package.json` under the
Harness home. When it is `link:<absolute checkout>/packages/setup`, the app reads that checkout
directly; no release or reinstall is involved. After changing an asset or manifest, run `pnpm gen`
(and `pnpm build` for Host/Client code), then **fully quit and relaunch** DeepSeek Harness. A page
reload or a new chat is not enough for an always-on rule: the Host registers it at startup, the
current session keeps the prompt it started with, and new sessions get the new text. A linked
profile also sees uncommitted generated changes on the next restart; settle the checkout before
relaunching if that is not wanted.

When the dependency is a `git+...` or version spec, restarting changes nothing. Commit and push (or
release), then install the new spec with the app fully closed from an external PowerShell; verify the
installer against a copy of the profile with `pnpm dogfood` first. Do not run the live install from a
shell hosted by the running app.

## Retired Lazy MCP integration

The setup no longer ships `@dsh-studio/plugin-mcp-lazy`, the `dsh-studio-mcp-lazy` row, its
`mcp_tools`/`mcp_call` proxy tools, or its dependency-inventory entry. A normal setup update removes
only the setup-owned contribution: it never edits the profile patch or removes an independently
selected standalone package and its dependency. Move every server a lazy entry used to carry to a
profile-owned static `@deepseek-ai/dsh-mcp-client` row, or keep using the standalone plugin while
that release remains installable. Retired `dsh-setup-mcp-lazy` and `dsh-studio-mcp-lazy` overrides
become no-ops; rollback to a release that still ships the plugin is a version downgrade.

## Retired Nuphus integration

The setup no longer ships Nuphus MCP guidance, its skill, its prerequisite coverage, or its
Observability row. A normal setup update removes only that setup-owned contribution and never edits
the profile patch, deletes global packages, or erases profile-owned MCP server definitions.

An independently selected standalone package is user-owned. Its dependency and bundle selection are
not removed by the setup, and while it remains selected its guidance row is still composed rather
than being an inert retired override. To remove it, quit the app, edit the profile's manifest
(`profiles/desktop/package.json` for the `desktop` profile) by hand and remove
`@dsh-studio/plugin-nuphus-mcp` or the legacy `@dsh-setup/plugin-nuphus-mcp` from
`dsh.profile.bundles` and its matching dependency field. Restart after closing the app; uninstall a
separately installed `@nuphus/nuphus-mcp` global binary with your own package manager if it is no
longer needed. Other profile dependencies and bundle selections, including an independently
selected Computer use bundle, are unrelated and stay untouched.

Profile-owned server definitions also stay in the profile patch until the user removes them: a
user-authored `@deepseek-ai/dsh-mcp-client` static adapter remains effective if configured there.
The setup does not remove or rewrite them. See
[Retarget profile-patch overrides](#retarget-profile-patch-overrides) for the retired setup row ids,
their inert override rule, and the manual verification procedure.

## OpenSpec

The setup ships `@dsh-studio/plugin-openspec`, which manages the official standalone OpenSpec CLI
privately in a per-user cache. It selects the newest complete stable official release for the host
platform, verifies the archive against upstream `SHA256SUMS`, probes `--version`, keeps immutable
versioned copies and a last-good selection, and checks for updates periodically. No global npm
installation is required, and there is no automatic npm fallback; an existing global npm OpenSpec
1.15.0 installation and its shims are left untouched. See [openspec.md](openspec.md) for the cache
locations and retention/recovery behavior.

Accepted executable selections: Windows x64/arm64, macOS x64/arm64, and Linux x64/arm64 on glibc or
musl. The row accepts `autoInstall` (default `true`), an absolute `cacheDir`, an absolute native
`executable` override (not a shell shim), `updateIntervalHours` (1–168, default 6), and `alwaysOn`
(default `true`; `false` hides the change-delegation prompt section while keeping the delivered
skills).

The plugin materializes the six official OpenSpec workflow skills from the selected managed CLI into
its private `<cacheRoot>/skill-cache/<version>/` staging directory with an isolated home
environment and delivers them as on-demand catalog entries for every session. It refreshes them
when the runtime selection changes and never installs or rewrites skills in a workspace or
user-level skill directory. The plugin appends its plugin-owned delivery guidance to
`openspec-propose`, `openspec-update-change`, and `openspec-apply-change` (including the rule that
the PR task must sync the branch with the current target branch and verify it has no merge
conflicts), keeps Explore collaboration guidance in existing project context, and contributes a
short always-on change-delegation pointer. The `/openspec-apply` picker remains removed. Normal
user/project skill precedence applies; local copies win, and the panel reports overrides without
overwriting them.

Host and panel operations use the selected absolute executable. For a managed selection the plugin
prepends the current managed directory to the Host process `PATH`, so newly launched DSH commands,
agents, and terminals resolve it; opening a new DSH terminal picks up the current selection. Already
running shells keep their inherited environment and can still reach retained versions. There are no
persistent `PATH` or shell-profile edits and no changes to external terminals; shell aliases,
functions, startup configuration, command caches, or explicit environment overrides can still change
resolution. An invalid explicit override reports a configuration error without falling back.

The plugin never creates a missing workspace `openspec/` root or configuration file and never
initializes the user's project; it runs `openspec init` only inside its private skill-cache staging
directory to materialize skills. For a workspace with an existing OpenSpec root and an existing
`openspec/config.yaml` (or `config.yml` only when `config.yaml` is absent), it
maintains a marked Explore-conditional guidance block in the project `context` field, preserving
existing context, comments, field order, unrelated values, untouched bytes, BOM, and line endings.
Ownership metadata and content-addressed backups live under the plugin cache; unsupported YAML,
unsafe link/file targets, duplicate or incomplete markers, and manually edited or unowned managed
blocks are rejected without overwriting. Browsing, Retry, and draft insertion never write context.

The plugin contributes one native right-sidebar panel, read-only except authorized `Archive` for a
completed change with a current whole-spec `PASS` and the existing safeguards. Its `Explore`,
`Propose`, and `Apply change` actions insert literal composer drafts (`/openspec-explore `,
`/openspec-propose `, `/openspec-apply-change <name>`) without submitting; there is no picker and no
new command. The panel reports runtime, Explore context, and official workflow skill diagnostics.
The plugin row's Plugins-page settings view is a read-only rulebook (the exact Explore context
block, synchronization facts, runtime summary, and the four workflow rules); it cannot edit
configuration or install, refresh, or synchronize anything. Runtime options remain profile
configuration.
Disabling or uninstalling the plugin leaves the managed context block, its backups and ownership
metadata, user skills, the runtime cache, and the existing global npm installation in place; no
automatic rollback or cleanup runs. See [openspec.md](openspec.md) for the full runtime, context,
collaboration, panel, and manual-restoration contract.

## Hindsight memory

The setup ships `@dsh-studio/plugin-hindsight`, which mounts the official native
`@vectorize-io/hindsight-coding-agents` DSH entry point and defaults it to a local
`hindsight-embed` daemon at `http://127.0.0.1:8888`. The pinned release of each is recorded once in
the dependency inventory
([`packages/plugin-dependencies/dependencies.yml`](../packages/plugin-dependencies/dependencies.yml));
the installer owns the `hindsight-embed` pin (`$ToolVersion` in `install.ps1`). The one-command
installer provisions that local runtime as a second phase, after the profile is installed and
verified. The runtime is machine-level and lives under `%USERPROFILE%\.hindsight`; the setup bundle
only mounts the row.

Prerequisites: Windows PowerShell 5.1+, `uv` on `PATH`, network access, and a DeepSeek API key. The
key comes from `-DeepSeekApiKey`, `DEEPSEEK_API_KEY`, `%USERPROFILE%\.hindsight\deepseek.key`, the
existing Hindsight profile, or a secure prompt. The phase installs or updates the pinned
`hindsight-embed` and its `hindsight-api` runtime, configures the daemon and TLS trust, registers the
logon start, writes the machine-local coding-agent configuration, and verifies a retain/recall
round-trip.

The phase runs only after the profile phase and its verification, so a plugin update never asks for
the key or the export location before the plugins are installed. It is skipped, with no prompt and
no write, when the runtime is already configured and healthy: the default profile and API version
are current, the pinned tool and API are installed, a key resolves without prompting, the coding-agent
configuration and TLS bundle exist, and `/health` reports a healthy connected database. The logon
task and the export configuration are optional for that decision.

When `uv` or a key source is missing, the installer warns, skips the phase, leaves the plugins
installed, exits successfully, and prints the next action. A failure once the phase starts (a
rejected key, an invalid export location, a foreign listener, a failed daemon or retain/recall
check) exits non-zero and states that the profile was installed; DeepSeek Harness is still
restarted. The phase is idempotent and never discards memory data.

The Hindsight-only path remains available for repairs and for `restore-hindsight.ps1`:
`setup-hindsight.ps1` is a thin forwarder to `install.ps1 -HindsightOnly`, and the documented
Hindsight-only URL still works. Use `-NoHindsight` to skip the phase, `-HindsightOnly` to run only
it, and `-RepairHindsight` to force it past the readiness check. See [Hindsight](hindsight.md) for
the options, data locations, opt-out, costs, and the official-installer alternative that must not
be combined with this row.

## GitHub CLI

The `dsh-studio-github-cli` row is enabled by default and adds `gh_status`, `gh_help`, `gh_run`, and
the on-demand `github-cli` skill. It downloads the latest stable official `cli/cli` release into a
private per-user cache, verifies its checksum, retains the last working version when offline or an
update fails, and safely defers cleanup of locked versions. It does not require administrator
rights and does not change a system or package-manager `gh`.

With `pathMode: process` (default), the active managed directory is prepended only to the DSH
process PATH while the plugin runs, so later DSH children and existing direct-`gh` plugins can use
it. User PATH, shell startup files, and already-open external terminals are not changed; those
terminals keep their own `gh`. Use `pathMode: none` to leave PATH unchanged, `executable` to pin a
probed override, or `autoInstall: false`/`autoUpdate: false` to control acquisition and refresh.

Run `gh_status` first in a session. If login is needed it returns an owner-terminal command
(`auth login --hostname <host> --web --git-protocol https`); complete it in your terminal and ask
the agent to recheck. On Windows the returned command is PowerShell-ready with the call operator
and single-quoted executable path. The plugin reuses `gh`'s credential store and never puts tokens in DSH
configuration or tool results. `gh_run` exposes the installed built-in CLI with argv (no shell);
the setup's default `writePolicy: allow` permits routine writes, while `ask` uses DSH approval and
`deny` allows only verified reads. Credential/auth commands, secret setting, aliases, extension
execution, and browser/editor flows stay excluded or owner-operated; DSH file confinement is
enforced when the composition provides it. See [plugins](plugins.md#github-cli) for the full
contract, limits, and deferred scope.

## OneDev CLI

The `dsh-studio-onedev-cli` row is enabled by default, provides a native Configure page in
Settings → Plugins → OneDev CLI, and adds `tod_status`, `tod_help`, `tod_run`, and the on-demand
`onedev-cli` skill. It downloads the latest stable official `tod` plain binary and its `.sha256`
file from the OneDev tag API and public site into a private per-user cache, verifies the checksum
and `tod version`, retains the last working version when offline or an update fails, and safely
defers cleanup of locked versions. It does not require administrator rights, Go, or an installer
script and does not change a system or package-manager `tod`.

With `pathMode: process` (default), the active managed directory is prepended only to the DSH
process PATH while the plugin runs, so later DSH children can use it. User PATH, shell startup
files, and already-open external terminals are not changed; those terminals keep their own `tod`.
Use `pathMode: none` to leave PATH unchanged, `executable` to pin a probed override, or
`autoInstall: false`/`autoUpdate: false` to control acquisition and refresh. The upstream public
site serves only the current binary: checksums come from the same origin and are not a signature,
and a retained version cannot be re-downloaded after upstream replaces it.

Run `tod_status` first in a session. Open **Settings → Plugins → OneDev CLI** to set the server URL,
personal access token, and optional trust-certs file. The token is write-only: leaving it blank
keeps the saved token, while a new value replaces it. The token is stored in the DSH credentials
record `dsh-studio-onedev-cli/access-token`; the server URL and trust-certs path are volatile plugin
settings. Saved and stored values apply to later plugin calls without restarting the plugin and
override the same field in `~/.config/tod/config`; blank fields fall back to that file. Plugin
calls ignore inherited `ONEDEV_SERVER_URL`, `ONEDEV_ACCESS_TOKEN`, and
`ONEDEV_TRUST_CERTS_FILE`, and pin `XDG_CONFIG_HOME` to your `~/.config`. The DSH local credentials
provider stores records in plaintext `~/.dsh/.credentials.yaml` with owner-only permissions (its
Windows mode check is skipped); this is not encryption at rest, and DSH ships no OS-keychain
provider. A legacy token in profile settings is migrated into the DSH record when absent and then
removed when unchanged. If configuration is needed, status first directs you to native settings
and retains an owner-terminal `tod config set` fallback command that sets the same
`XDG_CONFIG_HOME` (POSIX uses an `env` prefix; Windows uses a PowerShell save/set/restore block).
The terminal fallback updates only the file and cannot supersede a stored or legacy token; replace
an invalid stored token in settings. Upstream's token prompt shows input, and the fallback file
stores its token as plaintext with platform-specific permissions (mode 0600 where supported). The
plugin never copies the stored token into `~/.config/tod/config`, tool arguments, or results.
`tod_run` exposes the installed built-in CLI with argv (no shell); the setup's default
`writePolicy: allow` permits routine writes, while `ask` uses DSH approval and `deny` allows only
verified reads. The `config` family and every `tod download` command stay owner-operated (upstream
attaches the configured token to arbitrary download URLs and redirects), unknown commands or flags
are not reads, and DSH file confinement is enforced when the composition provides it. See
[plugins](plugins.md#onedev-cli) for the full contract, limits, and deferred scope.

## Computer Use recorder

The setup includes the Windows-only Computer Use recorder bundle. It records the visible
DSH Desktop window natively (the DSH interface, preview, and pointer/click overlays) through
Windows Graphics Capture and saves a size-bounded GIF; it adds no consent dialog or new
permission request. The setup default configures the existing `app-cast` row to 30 fps. The
preview for the invoking session must stay visible, unobscured, out of hover/focus and
geometrically stable during recording. Other platforms report unavailable. FFmpeg with
`gfxcapture`, gifski and the window locator must be present in the package runtime
directory; recording reports `runtime_unavailable` rather than downloading them at
recording time. In **Settings → Plugins → Computer Use recorder**, choose native window
size (default) or a fixed GIF width and height (defaults 720×576), set the maximum weight
(default 20 MB, cap 20,000,000 bytes), and frame rate (default 24 fps, 10–30); the optional
maximum duration in seconds defaults to empty, which means no duration limit. Since the
whole DSH window is captured, keep secrets and unrelated private content out of view during
a take. See [plugins](plugins.md#computer-use-recorder).

## What is not included

- Credentials and provider keys: authenticate in the app; nothing secret is in the repository.
- Runtime prerequisites such as `uv` for the local Hindsight runtime,
  or Python/Playwright/`ffmpeg` for the huashu-design export scripts: install them yourself; the
  setup does not run system installers. The OpenSpec standalone CLI is managed privately by its
  plugin; official OpenSpec workflow skills are installed separately through upstream tooling. The
  installer's Hindsight phase starts the local daemon when `uv` and a key are available; a missing
  prerequisite warns and skips that phase.
- Your profile's local overrides: these stay in the profile's own patch file.
- A shipped preset copy: the setup's `dsh-studio-question-timeout` row derives the timed
  `ask_user_question` from the installed preset and its watched settings file tunes the wait; see
  [autonomy.md](autonomy.md).
- Your own agent skills and instructions: they live in `~/.agents` and are consumed independently.
  The setup does ship packaged third-party content: the Ponytail prompt, whose vendored bytes and
  upstream pin are documented in [ponytail.md](ponytail.md). The OpenSpec plugin no longer ships
  workflow skills; it manages its standalone CLI privately and its Explore context guidance is
  documented in [openspec.md](openspec.md). The installer additionally installs the pinned
  third-party bundles described above. Removal steps for every opt-out are in those sections.
