# Design

## Native ownership, adapter behavior

The native answer-me-with-html package owns `skills/answer-me-with-html/SKILL.md`, the renderer,
references, licenses, and dependencies. It is installed as a separate profile dependency from
`dsh.json` → `installBundles.git`, mirroring `huashu-design`, and is pinned at answer-me-with-html
0.6.6 commit `0cb929d89232ab64a70c96620410f026a43b087a`. DSH does not apply transitive bundles, so
the installer selects the native bundle before `@dsh-studio/setup`.

`@dsh-studio/plugin-answer-page` provides the catalog entry and policy over the installed skill.
It resolves the installed package from the plugin module, `DSH_PROFILE_DIR`, or
`DSH_HOME`/`DSH_PROFILE`, derives `skills/answer-me-with-html`, and publishes a candidate with rank
550. That rank shadows the upstream bundled root (600) while leaving a project or user skill (500)
in precedence. The provider lists no candidate when the package is absent. On `get` it reads the
installed `SKILL.md` and appends the separated DeepSeek Harness policy note; the resource base is the
installed skill directory so the upstream `scripts/am.mjs` and references resolve.

This follows the shipped huashu-design catalog adapter rather than registering a second helper skill
under a new name. It preserves the existing skill name, one-call invocation, the upstream body as the
authority, and the Explore compatibility check that looks for the policy in the resolved
answer-me-with-html skill. No upstream byte or lock file is copied into this repository.

## Policy and trigger

The always-on section at order 140 stays literal, default-on, budgeted at 150 estimated tokens, and
configurable through `alwaysOn: false`; disabling the row removes both the adapter entry and the
section. The adapter policy remains authoritative only where the installed upstream body conflicts
with the DSH deployment flow: workspace-only paths and state, offline flags, file-based rendering,
verification and fallback, privacy, bounded Explore prototypes, and the upstream always-on boundary.

## Updates and dependency automation

The old release-shaped `answer-page-assets` inventory row becomes a commit-shaped
`answer-me-with-html` row owned by `dsh.json` and mirrored in `install.ps1`. The dependency job's
procedure edits both commit pins and the inventory value. Because upstream owns the skill and CLI,
a routine pin bump must compare the new `SKILL.md` and renderer flags with the adapter policy in
`packages/plugin-answer-page/src/host/index.ts`; the Host refuses readiness without an
adapter-policy finding. A behavior change uses the normal OpenSpec process instead of a routine bump.

The setup's Discover/`plugin_manager` path installs only the setup bundle, so it cannot pull a
separately pinned bundle transitively; the documentation tells that path to install the native
bundle too. The one-command installer already installs every `installBundles.git` entry.

## Risks

- An upstream change to the skill layout, relative paths, or CLI flags can invalidate the adapter.
  The installed `SKILL.md` is read at runtime without a copied version, so CI cannot prove adapter
  compatibility with an upstream version by itself. The dependency assessment and the
  installed-layout resolution tests are the guardrails.
- The adapter shadows the upstream catalog line while the package remains installed. A user or
  project override still wins; if that override lacks the DSH policy, Explore applies its documented
  text fallback.
- Removing upstream bytes simplifies the repository and tests, but the test suite now exercises the
  adapter against fixtures rather than a real renderer. Releasing the native pin remains the point
  where the renderer is exercised.
