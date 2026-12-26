The implementation is complete and Codex-reviewed. Boxes stay unchecked until each task receives
its committed portable `task-review` PASS under `docs/review-approval.md`; this session has no
`workflows` review surface, and a checked box without that record is not approval.

## 1. Native bundle and inventory

- [ ] 1.1 Add the commit-pinned native `answer-me-with-html` git bundle to `dsh.json` and `install.ps1`.
- [ ] 1.2 Remove the vendored upstream assets, provenance lock, updater script, `answer-page:update` command, and the vendored machine-path exception.
- [ ] 1.3 Replace the release inventory row with a commit-pinned `answer-me-with-html` row owned by the installer and add its dependency-automation procedure and adapter-policy assessment requirement.

## 2. Adapter plugin

- [ ] 2.1 Make `plugin-answer-page` resolve the installed native skill, shadow it at rank 550, append the DSH policy, keep the installed skill directory as the resource base, and list nothing when the bundle is absent.
- [ ] 2.2 Rewrite the adapter, budget, provenance, precedence, dependency, and scanner tests for installed-native ownership and the removed refresh path.

## 3. Documentation and contract

- [ ] 3.1 Rewrite Answer pages, install, plugin, README, contributor, locale, and Explore guidance for the native bundle plus thin adapter.
- [ ] 3.2 Add the OpenSpec delta for native bundle ownership and the installed-skill adapter.

## 4. Verification

- [ ] 4.1 Run generation, build, narrow plugin tests, dependency tests, and repository validation.
- [ ] 4.2 Run the affected static checks and tests, obtain a full-access Codex review of the final diff, and resolve its blocking findings.
- [ ] 4.3 Mark tasks complete through the required `workflows` task-review approvals and hand back the branch/worktree for owner review with the Codex verdict.
