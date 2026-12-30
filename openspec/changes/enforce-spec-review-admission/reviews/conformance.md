# Conformance Matrix

- **Change**: `enforce-spec-review-admission`
- **Branch/HEAD**: `enforce-spec-review-admission` merged with `origin/main` (`801cb00b9d5ebafe211a7a5a43224f43a754d5a6`) plus tab-label fix `61f349bb07eb9369cbdf7362d9655ea6a7171e85`, outputs `3af467c7c6b1a3fa457042009ae95ef0e2349317` (client fixes `914a2f11fae738ab915a7d53d1388ebdef65d6c0`, `5e1b3be5c0dd4c0430fdabbb5529bafb34b99b0a`, `91aa9d7e0cdb49a1d9f1ec755c5037d367c38a0b`; earlier lane 3 source through `5362bfdcf`; integration fixes `117c44023`, `b5c08a6f6`, `41b10e09e`; generated outputs refreshed)
- **Author**: `lead` (implementation); independent reviewers recorded in `reviews/`
- **Scope**: every delta requirement and scenario in `specs/**/spec.md`, proposal goals, design
  decisions D1–D8 and approved reference states in `design/approved/`.
- **Method**: static trace from each normative statement to implementation paths, named automated
  tests, and live rendered/interaction evidence for the approved E states. The named tests are in
  `packages/plugin-openspec/test/` unless prefixed; they passed in the lane runs and the final gate
  recorded below. The independent integration review and PR checks are tracked separately.

## Evidence key

- Host admission core: `src/host/review-admission.ts` (`RA`), tests `review-admission.test.ts` (`ADM`)
- Runtime gate: `src/host/review-gate.ts` (`RG`), tests `review-gate.test.ts` (`GT`)
- Host routes/change detail/list: `src/host/index.ts` (`HI`), `src/host/change-list.ts` (`CL`),
  `src/host/change-detail.ts` (`CD`), `src/host/workspace-reads.ts` (`WR`); tests
  `change-list.test.ts` (`LIST`), `change-detail.test.ts` (`DET`), `archive-route.test.ts` (`ARCH`)
- Client panel/life line: `src/client/index.tsx` (`CI`), `src/client/panel.ts` (`CP`);
  tests `panel.test.ts` (`PT`), `life-line.test.ts` (`LL`)
- Guidance/rulebook: `assets/guidance/delivery-guidance.md`, `assets/guidance/explore-context.md`,
  `src/host/rulebook.ts`; tests `skill-provider.test.ts` (`SK`), `rulebook.test.ts` (`RB`),
  `budget.test.ts` (`BUD`), `explore-guidance.test.ts` (`EXP`)

## Proposal goals

| Goal | Implementation evidence | Automated evidence |
| --- | --- | --- |
| One canonical Host admission per change and exact plan revision | `RA` digest/parser/currentness; `RG` shared admission; `CL`/`CD`/`HI` read models | `ADM` canonical/digest/record tests; `LIST` canonical review facts + sessions; `DET` detail reads; `PT` gate states |
| No plan handoff or implementation before current canonical PASS; fallback reviewer allowed; unavailable honest; draft labelled | `RG` publication/guard/turn-stopping; `RA` overlay table/fallback; `CI` gate/life line; guidance | `GT` publication, fallback, unavailable, draft, guard and lifecycle tests; `LL` retry/draft/overlay tests; `PT` locked/draft states |
| Bind sessions before first model output or implementation; explicit author/delegated/reviewer roles | `RG` pre-step/pre-tool/binding/reviewer detection; `RG` review attempt lifecycle | `GT` binding/role/guard/reviewer-child/reload tests |
| Persistent life line in chat dock from spec-flow entry through completion, using same admission and panel actions | `CI` `conversation.input.dock`; `CP` phase/watch helpers; `HI` `life=1` route | `LL` all phase/status/action/lifecycle tests; `PT` gate states |
| Explore capture hands off to Propose with complete plan; guidance reviewer-neutral and bounded | `assets/guidance/explore-context.md`, `delivery-guidance.md`, `rulebook.ts` | `SK` guidance delivery/materialization tests; `RB` rulebook tests; `BUD` budget tests; `EXP` guidance rules |
| Full-lifecycle multi-session load, staleness, unload/reload, archive | `RG` Host listeners/lifecycle; `HI` archive route; `RA` real Git admission | `GT` “runs the full-lifecycle multi-session scenario…” and “runs the lifecycle through Host-registered callbacks…”; `LL` integration admission; `ARCH` archive route tests |

## Design decisions

| Decision | Status | Evidence |
| --- | --- | --- |
| D1 canonical admission + session overlay separate; PASS first, overlay precedence, shared PASS, session-scoped availability | Conformant | `RA` `evaluateCanonicalAdmission`/`resolveEffectiveReviewState`/`SessionOverlayTable`; `RG` `admission`/`reviewOverlay`; `LL` `lifeState` ordering (PASS → overlay → canonical); `ADM` canonical/overlay isolation; `LIST` “reports canonical review facts plus the requesting session overlay across sessions” and “exposes canonical admission and Host availability to a panel read without a session”; `LL` overlay-under-incomplete test |
| D2 only named plan inputs form digest; delivered evidence excluded; checkbox normalization; working tree counts; review record rules | Conformant | `RA` `isPlanInputPath`/`normalizeTaskBytes`/`hashPlanInputs`/`collectPlanInputs`/`parseSpecReviewRecord`; `ADM` allowlist, skip_specs, parsing, stale/committed cases and the repository record format test; `LL` integration admission tests |
| D3 preference-based reviewer routing; session-scoped availability; fallback only before verdict; no automatic reviewer | Conformant | `reviewers.ts` candidates + `RA` `selectCallableReviewer`; `RG` attempt/fallback/failure lifecycle; `GT` fallback, unavailable, findings-keep-reviewer tests; `RB` reviewer availability tests |
| D4 bind before first model output/tool dispatch; explicit change/role; reviewer child read-only; bindings clear on archive/disappear | Conformant | `RG` pre-step/pre-tool/bind/reviewer-child/archive tests; `GT` “binds Propose before the first generation…”, “binds a read of an existing change…”, “rebuilds from session log and clears bindings on archive”, reviewer/generic child tests, and “archives one workspace change without clearing a same-named change in another workspace” (workspace-scoped binding/overlay/guard cleanup) |
| D5 controlled publication: buffer attempt, release only current PASS, withhold non-PASS text/reasoning, deterministic notices/steers, tool-call forwarding, recheck at finish, abort/unload cleanup | Conformant | `RG` stream buffer/publication; `GT` release/withhold/steer/recheck/abort/unload/unbound tests |
| D6 unavailable is labelled draft-discussion mode, never handoff; draft/cancelled persist until explicit retry | Conformant | `RA` `transitionOverlay`; `RG` notice/steer behavior and durable `review-overlays.json` storage restored into a fresh gate with address-scoped clears and explicit persisted overlays taking priority over replayed historical reviewer attempts; `GT` unavailable/draft/cancel tests plus reload tests “restores draft and cancelled overlays until an explicit retry”, “persists overlays in a durable file and clears them on archive”, “restores unavailable, draft and cancelled overlays after an A to B to A replay and repeated rebuilds”, “keeps another session persisted overlay when one session retries” and “keeps an explicit cancelled overlay over a replayed open reviewer call”; `LL` draft/unavailable/cancel/retry tests; `PT` unavailable/draft gate tests |
| D7 one admission across panel/gate/lifecycle/approved E UI; guard; `changePhase`; locked artifacts; archived read-only | Conformant | `CL` `changePhase`; `CD`/`HI` review facts; `CI` `ChangeView`/`lifeState`/life line/`ChangeBody` retry handoff; `RG` `tools/pre-execute` guard; `PT` gate/Apply/archived tests; `LL` approval-state tests; `GT` guard tests; live captures/GIF and interaction results in `reviews/ui/comparison.md` and `reviews/ui/captures/` |
| D8 Explore capture hands off to Propose full plan; cached upstream untouched; guidance budget/precedence | Conformant | `explore-context.md`, `delivery-guidance.md`, `rulebook.ts`; `EXP`/`SK`/`RB`/`BUD` guidance tests (exact budgets enforced) |

## Delta requirements and scenarios

### openspec-delivery-flow

#### Requirement: Independent model authoring and review

| Scenario | Evidence |
| --- | --- |
| Lead author and Codex reviewer | `delivery-guidance.md` author/reviewer split and reviewer routing; `BUD` “points to delivery guidance and keeps author and reviewer separate”; `SK` routing tests |
| Fallback reviewer is acceptable | `reviewers.ts` candidate order; `RA` `selectCallableReviewer`; `GT` fallback tests; guidance fallback wording via `RB`/`SK` |
| Codex authored the plan | Delivery guidance requires an independent non-author reviewer; `SK`/`RB` guidance delivery tests |
| Secret in the reviewed request | Delivery guidance redacts credentials/secrets before reviewer calls; `SK` guidance materialization tests keep guidance assembled and bounded |

#### Requirement: Spec review precedes the human handoff

| Scenario | Evidence |
| --- | --- |
| Plan reaches the user only after PASS | `RG` release gating; `GT` “releases original chunks only for current PASS”; `CI` gate lock; `PT` lock/PASS tests |
| No partial plan handoff | `RG` full-attempt buffering; `GT` release/withhold/abort tests; `CI` life line never renders plan content; `LL` phase tests |
| Plan edit after PASS | `RA` digest/currentness; `RG` finish recheck; `GT` “rechecks admission at stream finish and stales a pass changed during generation”; `ADM` stale pass |
| Checkbox-only progress does not stale the plan | `RA` checkbox-only task normalization; `ADM` task bytes test; `LL` integration admission ignores checkbox-only changes |
| Spec-less change | `RA` `skip_specs`; `ADM` skip_specs test; `DET` delta handling |
| Review criteria | `delivery-guidance.md` review criteria/return verdict rules; `SK`/`BUD` guidance tests |
| No runtime reproduction required | `delivery-guidance.md` review scope; `SK`/`BUD` guidance tests |
| Review unavailable | `RA` overlay table; `RG` unavailable notice/no steer; `GT` unavailable tests; `LL` unavailable control/action tests; `PT` unavailable gate |

### openspec-explore

#### Requirement: Change capture hands off to Propose

| Scenario | Evidence |
| --- | --- |
| Create accepted from Explore | `explore-context.md` Propose handoff; `rulebook.ts`; `EXP` guidance tests; `SK` explore append test |
| Create-change shortcut is not terminal | `explore-context.md` full-plan rule; `rulebook.ts`; `EXP`/`SK` guidance tests |
| Upstream cache stays untouched | `skills.ts` materializes upstream cache read-only and appends plugin guidance separately; `SK` materialization/cache reuse tests; `RB` rulebook without runtime acquisition |

### openspec-life-line

#### Requirement: Life line appears with spec flow

| Scenario | Evidence |
| --- | --- |
| Explore starts without a change | `CI` life line registration/load; `LL` “stays hidden in ordinary sessions and shows Explore before a change exists” |
| Propose starts directly | `LL` “marks Explore done and Plan active when Propose starts directly” |
| Ordinary session stays clean | `LL` first test asserts null tree for non-spec-flow session |
| Existing dock placement | `CI` registers `conversation.input.dock`; `LL` “registers through the existing conversation.input.dock slot for the session” |
| Explore dialogue stays open | `RG` Explore unbound; `GT` “keeps Explore unbound and answers normally before consent”; `LL` Explore phase status |

#### Requirement: Six phases show progress

| Scenario | Evidence |
| --- | --- |
| Explore and planning | `CI` `lifeMarks`; `LL` Explore/Propose phase tests |
| Review and findings | `CI` `lifeState`/marks; `LL` review-state actions test and overlay-under-incomplete test |
| PASS enables implementation | `LL` “shows readiness after PASS before any task is done and progress once implementation starts” (ready: PASS + 0/N, Implementation active, open plan only) and “shows Implementation progress after PASS and opens plan or tasks” |
| Implementation progress | `LL` readiness/progress test asserts `1 / 12` after the first task; Implementation test asserts `4 / 12` |
| Verification before done | `LL` “keeps Verification active until tasks are complete and integration PASS is current” |
| Done requires both | `LL` same test reaches Done only on current integration PASS; archived state shows Done |
| Checked code edit returns to verification | `LL` “returns to Verification when checked code changes while checkboxes stay checked”; `RA` `readIntegrationAdmission`; `LL` integration admission tests |

#### Requirement: Status and next action are explicit

| Scenario | Evidence |
| --- | --- |
| Review running | `LL` review-state test clicks cancel and asserts POST; status key `life.reviewingStatus` |
| Findings | `LL` review-state test asserts findings status, `life.viewFindings` address, `review.repair` repair draft |
| Reviewed plan | `LL` readiness test opens change address from `ready`; Implementation test opens change/tasks addresses; life line renders status/actions only, never plan body |
| Unavailable draft | `LL` review-state test clicks draft/retry; status `life.unavailableStatus`; Apply remains closed via panel gate (`PT` unavailable test) |
| Completed | `LL` Done state renders status and no implementation action; approved completed state covered in `reviews/ui/comparison.md` |

#### Requirement: Honest pending and unavailable states

| Scenario | Evidence |
| --- | --- |
| Pending plan | `RA` canonical pending; `RG` pending notice/steer; `GT` pending steer test; `CI` `lifeState` pending; `PT` locked gate |
| Stale plan | `RA` stale canonical; `RG` stale steer/recheck tests; `CI` `lifeState` stale; `LL` return-to-Verification test; `PT` stale relock |
| Unreadable verification evidence | `RA` integration admission; `LL` “keeps missing, malformed, findings and unresolved records out of PASS”; `LL` Verification test |
| One session unavailable | `RA` `SessionOverlayTable` isolation tests; `LIST` canonical+overlay across sessions; `LL` “isolates two sessions and releases polling on unmount” |

#### Requirement: Life line isolation and lifecycle

| Scenario | Evidence |
| --- | --- |
| Two sessions show different phases | `LL` “isolates two sessions and releases polling on unmount” plus “drops the previous session snapshot as soon as the session changes” |
| Reload preserves the line | `RG` durable bindings rebuilt from session log and persisted overlays restored into a fresh gate (`GT` rebuild and overlay reload tests); `HI` life route reads gate state each poll; `LL` polling/lifecycle tests |
| Unload releases the dock | `CI` `ctx.effect(() => slots.inject(...))` disposal; `LL` unmount clears polling; `LL` late-POST unmount and A→B→A tests |

### openspec-panel

#### Requirement: Spec-review gate in change detail

| Scenario | Evidence |
| --- | --- |
| Gate is locked before PASS | `CI` `ChangeView`; `PT` “locks artifact content and Apply before current PASS and explains independent review” |
| Findings stay visible and locked | `PT` “shows findings and a repair/re-review action while keeping the plan closed” |
| PASS opens the plan | `PT` “opens readable tabs and Apply on current PASS”; “repaints an open change and unlocks Apply after an admission invalidation” |
| Unavailable offers draft discussion | `PT` “offers draft discussion and retry when the session overlay is unavailable” |
| Stale PASS relocks | `PT` “relocks a stale PASS” |
| Archived change is not gated | `PT` “keeps archived changes readable without requiring any recognized review record” |

#### Requirement: Artifact tabs

| Scenario | Evidence |
| --- | --- |
| Locked before PASS | `PT` lock test; `CI` disabled artifact options while locked |
| Archived change remains readable | `PT` archived-readable test; `DET` archived reads |
| Four artifact kinds | `PT` “offers the four artifact tabs with ids and the delta count” |
| Missing artifact is explained | `PT` “shows a missing artifact body as unavailable with its reason” / “marks the missing Design tab unavailable…” |
| Several delta specs | `PT` “switches between delta capabilities and maps operation tones” |
| Progress stays visible on the tasks artifact | `PT` task progress/gutter tests (“renders a completion-percentage gutter…”, “shows floored completion percentages…”) |
| Keyboard operation | `CI` uses shipped `SegmentedControl`; `PT` tab/segmented-control tests and accessors |
| Delta maps to the accepted capability | `PT` “opens the accepted capability from a delta” |
| Renamed delta keeps its pair | `PT` “decodes a renamed delta and its from/to pair”; `DET` RENAMED parsing tests |

#### Requirement: Change status, summary, and provenance

| Scenario | Evidence |
| --- | --- |
| Planning change | `CL` `changePhase`; `LIST` “derives each phase from the counts and the archive flag”; `PT` planning/card tests |
| Plan awaiting spec review | `CL` planning when tasks exist without PASS; `LIST` canonical review facts; `PT` locked/Apply-disabled card tests |
| Ready to apply | `CL` `ready-to-apply` only current PASS with no checked tasks; `LIST` phase tests; `PT` PASS gate |
| Applying | `CL` `changePhase`; `LIST` phase derivation; `LL` applying status |
| Complete and archived | `PT` complete/archived card tests; `ARCH` archive route tests |
| Provenance lives in the detail header | `PT` “omits derived status tags from an active detail header and keeps the archived tag”; commit provenance tests in `PT`/`DET` |
| Narrow panel keeps the facts | `PT` “keeps the row focusable and wraps facts without horizontal scrolling at narrow widths” |

#### Requirement: Change-card actions

| Scenario | Evidence |
| --- | --- |
| Apply on a non-complete change fills the draft | `PT` “fills the apply draft through the header action and hides it when archived”; handoff tests |
| Apply awaits spec review | `PT` “disables Apply on cards without current PASS and explains the reason”; gate tests; `CI` disabled Apply |
| Archive on a complete change archives it | `PT` “offers Archive instead of Apply for a complete change and opens the archived change”; `ARCH` route tests |
| Archive is not offered on an incomplete change | `PT` “disables Archive on an incomplete change and names its gate”; `ARCH` refusal test |
| Disabled action announces itself | `PT` disabled Archive/Apply tests assert reason text/title |
| Apply is not offered on a complete change | `PT` “disables Apply on a complete change and states that it is complete” |
| A refusal keeps the change active | `PT` “shows an archive refusal inline, keeps the change open, and allows a retry” |
| The click is the authorization | `PT` archive click tests; `ARCH` route permission/body tests |
| An open run or missing approvals does not refuse the click | `ARCH` “archives despite a stale rollback journal and removed review services” / malformed journal test |
| Archived change appears in Archive | `PT` “reloads the list after an archive so the change moves to Archive”; `ARCH` archive success |
| The Host cannot name the archived row | `PT` “does not navigate when the Host cannot name the archived row”; `ARCH` “reports success without an address when the confirmation read fails” |
| Two cards archive one after another | `PT` “archives two different cards one after another” |

### openspec-review-admission

#### Requirement: Canonical admission by revision

| Scenario | Evidence |
| --- | --- |
| Complete plan without review | `RA` `evaluateCanonicalAdmission`; `ADM` evaluation tests; `LIST` pending facts; `DET` detail review facts |
| Findings block admission | `RA` findings canonical; `ADM`/`RG` findings tests; `PT` findings gate |
| Stale pass | `RA` digest compare + stale; `ADM` stale test; `GT` finish recheck; `LL` return-to-Verification |
| Current pass | `RA` current PASS; `ADM`; `PT` unlock; `LIST` shared PASS |
| Incomplete plan | `RA` incomplete; `ADM` incomplete/skip_specs tests; `RG` incomplete steer test |
| One canonical state across consumers | `RG` `admission` shared; `LIST`/`DET`/`LL` route snapshots all read same canonical; `LIST` session-less workspace read returns canonical without overlay; `CI` uses canonical for gate/life line |

#### Requirement: Session review overlay

| Scenario | Evidence |
| --- | --- |
| Reviewer running | `RG` review-attempt parsing; `GT` “starts reviewing on a reviewer call…”; `LL` reviewing status/cancel |
| One session loses its reviewer | `RA` availability isolation; `ADM` availability/overlay test; `LIST` overlay isolation across sessions and session-less canonical read with `sessionAvailable: false`, `callableReviewer: null`, separate `hostAvailable` |
| Pass is shared | `LIST` canonical PASS visible to both sessions; `ADM` session-independent canonical |
| Availability is not pass | `ADM` canonical evaluation ignores availability; `LIST` session-less route reports canonical and separate Host availability; `RB` reviewer availability view; `PT` gate never treats availability as PASS |
| Draft starts from unavailable | `RA` `transitionOverlay`; `GT` draft tests; `LL` unavailable→draft/retry UI; `LIST` overlay action route |
| Draft persists until retry | `GT` “restores draft and cancelled overlays until an explicit retry” and file-backed reload test; `RA` transition table; `RG` persisted overlay storage |
| Cancelled persists until retry | `GT` cancel/persistence and reload tests; `LL` cancelled/restart; `RA` transition table; `RG` persisted overlay storage |

#### Requirement: Plan input allowlist and currentness

| Scenario | Evidence |
| --- | --- |
| Checkbox-only progress | `RA` `normalizeTaskBytes`; `ADM` normalization test; `LL` integration admission ignores checkbox-only changes |
| Review record or delivery evidence added | `RA` `isPlanInputPath` excludes `reviews/**` and non-allowlisted paths; `ADM` allowlist test |
| Uncommitted plan edit stales pass | `RA` `collectPlanInputs` reads working tree for allowlisted inputs; `ADM`; `GT` external edit/lifecycle tests |
| Task text edit stales pass | `RA` non-checkbox bytes preserved; `ADM` byte-preservation test |
| Approved reference edit stales pass | `RA` tracked `design/approved/**` collection; `ADM` untracked-approved exclusion + tracked approved coverage |

#### Requirement: Portable review record parsing

| Scenario | Evidence |
| --- | --- |
| Missing record | `RA` parser/record absence → pending; `ADM` parsing test; `LL` integration “keeps missing… out of PASS” |
| Malformed record | `RA` parser rejection; `ADM` malformed cases; `LL` integration missing/malformed cases |
| Unknown reviewed commit | `RA` `digestAtCommit` unresolved; `ADM` unresolved case; `LL` integration unresolved case |
| Uncommitted record | `RA` requires committed review record; `ADM` committed/working-tree case |
| Current pass record | `RA` parser fields + digest match, single bare `Reviewed Commit` SHA and `Session`; `ADM` current PASS case and real repository record test; `PT`/`LL` PASS states; delivery guidance field-format clause |

#### Requirement: Reviewer-neutral fallback and unavailable state

| Scenario | Evidence |
| --- | --- |
| Preferred reviewer unavailable | `reviewers.ts` candidates; `RA` selection; `GT` fallback test; `RB` preference/fallback view |
| All reviewers unavailable for the session | `RA` unavailable resolution; `RG` overlay; `GT` “persists unavailable when no reviewer is callable until explicit retry or draft”; `LL` unavailable |
| Reviewer fails before verdict | `RG` failed-attempt handling; `GT` “uses the next callable fallback after failure…” and “clears a pending reviewer when the call fails before a child starts…” |
| Findings keep the reviewer | `RA` selection keeps reviewer on findings; `ADM`/`GT` findings/fallback coverage; guidance review criteria |

#### Requirement: Controlled publication before visible output

| Scenario | Evidence |
| --- | --- |
| Incomplete plan steers to complete it | `RG` steer; `GT` “steers incomplete, pending, stale and findings states correctly” |
| Ready plan steers to review | `RG` pending/stale steer; `GT` same steer test |
| Review in progress does not steer again | `RG` reviewing withhold; `GT` reviewing/attempt-pending tests |
| Unavailable waits without a steer | `RG` unavailable branch; `GT` unavailable/no-steer assertions in fallback test |
| Draft releases labelled discussion only | `RG` draft branch; `GT` “labels draft replies, ignores claims of readiness and persists until explicit retry or cancel” |
| Cancelled waits for explicit retry | `RA` cancelled overlay + `RG`; `GT` cancelled/retry tests; `LL` cancelled/restart |
| Findings steer repair | `RG` findings steer; `GT` steer test |
| Tool-call step before PASS | `RG` block filtering; `GT` “withholds tool preamble text and reasoning and runs only tool-call blocks” |
| Current pass releases output | `RG` release; `GT` “releases original chunks only for current PASS” |
| Plan changes during generation | `RG` finish recheck; `GT` recheck test |
| Unrelated session and auxiliary call | `RG` passes unbound/auxiliary; `GT` “releases an archived buffer and passes unbound, auxiliary streams” |
| Cancellation and unload | `RG` abort/dispose guards; `GT` “preserves aborted/error finish semantics, discards signal aborts and dispose races”; “stops yielding released chunks when unloaded or aborted mid-iteration” |

#### Requirement: Draft discussion is not handoff

| Scenario | Evidence |
| --- | --- |
| Discussion question is answered in draft | `RG` draft publication; `GT` labelled draft reply test |
| Discussion is not plan handoff | `RG` draft guard/no handoff; `GT` draft test; `CI` gate locked in draft; `PT` draft gate |
| Handoff or implementation attempt refused | `RG` managed mutation guard + draft checks; `GT` draft and guard tests |
| Apply stays closed in draft | `CI` `ChangeView` and `LL` draft status; `PT` unavailable/draft gate tests |
| Explicit retry starts review | `RA` overlay transition; `RG` retry; `LL` retry workflow tests; `PT` panel retry test; `GT` explicit retry assertions |

#### Requirement: Explore dialogue is not plan admission

| Scenario | Evidence |
| --- | --- |
| Explore question is answered normally | `RG` Explore unbound; `GT` “keeps Explore unbound and answers normally before consent”; `RA` Explore has no binding |
| Explore transition after consent | `RG` Propose binding; `GT` “binds Propose before the first generation and withholds its plan text”; guidance `EXP`/`SK` |

#### Requirement: Implementation guard before PASS

| Scenario | Evidence |
| --- | --- |
| Direct implementation write denied | `RG` `tools/pre-execute` guard; `GT` “denies managed mutations outside planning paths, checks every patch path, and releases on PASS” |
| Planning write allowed | `RG` guard planning allowlist; `GT` same guard test; `RA` `isPlanInputPath` |
| Delegated implementer inherits the guard | `RG` child role binding; `GT` generic delegated child/guard tests |
| Reviewer child cannot write | `RG` reviewer child read-only; `GT` “keeps a reviewer child read-only and its pre-step messages from changing the role” |
| PASS permits implementation | `RG` guard release on PASS; `GT` guard release assertions |

#### Requirement: Early session binding and roles

| Scenario | Evidence |
| --- | --- |
| First plan generation is already bound | `RG` pre-step binding; `GT` “binds Propose before the first generation and withholds its plan text” |
| Existing change is bound before implementation | `RG` read/write evidence binding; `GT` “binds a read of an existing change before a later source edit” |
| Two authors stay isolated | `RG` per-session binding; `GT` explicit-change/single-match isolation test |
| Reviewer child is not text-gated | `RG` reviewer-role detection; `GT` reviewer-child read-only/pre-step role test and reviewer-role prompt test |
| Generic child is not a reviewer | `RG` generic child classification; `GT` “treats a generic delegated child as an implementer and allows it on an incomplete plan” |
| Reload rebuilds binding | `RG` durable log rebuild; `GT` “rebuilds from the session log and clears bindings on archive”; reviewer-child reload tests |
| Archive clears binding | `RG` archive cleanup; `GT` rebuild/archive test; `ARCH` archive invalidation tests |

#### Requirement: Multi-session lifecycle and load

| Scenario | Evidence |
| --- | --- |
| Reviewer child runs while parent is held | `RG` held parent/reviewer child; `GT` reviewer start/settle tests; full-lifecycle scenario |
| External edit stales another session | `RA` working-tree digest; `RG` recheck; `GT` full-lifecycle scenario |
| Full-lifecycle multi-session load | `GT` “runs the full-lifecycle multi-session scenario with real admission and archive” and “runs the lifecycle through Host-registered callbacks and listeners with real archive” |
| Unload mid-stream | `RG` dispose/abort cleanup; `GT` unload/abort tests; `lifecycle.test.ts` runtime disposal |

## Approved reference states (design/approved)

Comparison and live audit results are recorded in `reviews/ui/comparison.md`; sanitized captures are
in `reviews/ui/captures/` and the final-tree GIF is `reviews/ui/final-life-line.gif`.

| Approved state | Implementation/automated evidence | Final rendered/interaction evidence |
| --- | --- | --- |
| `explore` | `LL` Explore-before-change test; `CI` dock registration | `captures/explore.png` — Explore active, status, no change; live Edge session |
| `planning` | `LL` Propose-direct/planning test; `PT` missing-artifact label/tooltip test | `captures/planning.png` / `planning-1080.png` — Explore done, Plan active, locked panel, short readable tabs with visible `Design, Specs (0), Tasks: Not written yet.` note |
| `reviewing` | `LL` review-state test; `PT` locked gate | `captures/reviewing.png` — Retry review -> Review running, Cancel action |
| `findings` | `LL` findings actions; `PT` findings gate | `captures/findings.png` — FINDINGS badge/error mark, visible gate border and vertical steps, View findings opened locked panel, Repair action |
| `ready` | `PT` PASS gate; `LL` readiness test | `captures/ready.png` / `ready-1080.png` — PASS, tabs unlocked, Apply enabled; Apply click inserted draft (`captures/ready-apply-draft-1080.png`) |
| `applying` | `LL` Implementation progress test | `captures/applying.png` — 1/3 progress, open plan/tasks, Apply enabled |
| `verification` | `LL` Verification/Done test | `captures/verification.png` — 3/3 tasks, Verification active, integration missing |
| `complete` | `LL` Done/current integration test; `PT` complete PASS copy test | `captures/complete.png` — Done active, 3/3 tasks, integration PASS, Archive offered, complete-copy says Archive is available |
| `unavailable` | `LL` unavailable actions; `PT` unavailable gate | `captures/unavailable.png` — restored unavailable overlay, warning color/border, draft/retry actions, Apply disabled |
| `draft` | `RG` labelled draft replies; `PT` draft gate | `captures/draft.png` — Discuss draft -> draft status, explicit Retry, Apply disabled |
| cancel/return controls | `LL` Cancel/Restart; `RA` overlay transitions | `captures/cancelled.png`, `captures/reviewing-from-draft.png` — Cancel -> Restart -> Review running; Draft -> Retry -> Review running |
| narrow layout (`ready-1080`, `complete-1080`, `planning-1080`) | `PT` narrow facts; `CI` wrapping layout | `captures/ready-1080.png`, `captures/complete-1080.png`, `captures/planning-1080.png` — 1080px-wide window, life line matches composer width, phases wrap without clipping, tabs/note fit |

Live audit interaction coverage: Explore before change; direct planning; pending -> Retry review ->
reviewing -> Cancel review -> cancelled -> Restart review -> reviewing; unavailable -> Discuss draft
-> draft -> Retry review -> reviewing; findings -> View findings; ready -> Apply change (draft only);
applying via Open tasks; verification; complete via current integration PASS. The final-tree GIF
`final-life-line.gif` is assembled from 13 live captured frames of the final tree (1200x907, 19.8s,
1.64 MB). All 17 PNG captures are committed under `reviews/ui/captures/`; the
`reviewing-from-draft.png` frame was regenerated from the final tree after round 5.
Captures were cropped to the app viewport; browser chrome, tokens and credentials are absent. The
throwaway dev host lacks a model credential, so chat turns show the environment's
`MISSING_CREDENTIAL` card; session binding and all OpenSpec states/actions still run against the
real Host routes.

## Verification notes and remaining gates

- Full gate on final tree `c379ba882` (source fixes `5e1b3be5c`, `91aa9d7e0`): `DSH_SKIP_UPDATE=1 pnpm check` passed typecheck/lint/build/tests
  (`Test Files 290 passed | 1 skipped (291)`, `Tests 3830 passed | 5 skipped (3835)`),
  `pnpm gen:check` (902 generated files match), `pnpm validate:repo`, `pnpm validate:composition`
  and `pnpm dogfood` all passed. Exact commands/results are in `reviews/gate.md`.
- After merging `origin/main` (including guidance/rulebook/test changes), the merged tree
  `801cb00b9` also passed the full gate: `Test Files 300 passed | 1 skipped (301)`,
  `Tests 3879 passed | 5 skipped (3884)`, `gen:check` 932 files (27 plugins), `validate:repo`
  2243 files, `validate:composition` and `dogfood`; all 587 `plugin-openspec` tests passed. The
  guidance conflict was resolved at 11233 ≤ 11264 bytes preserving both main's latest rules and
  this change's clauses.
- After the Planning tab-label fix (`61f349bb0` / outputs `3af467c7c`), the full gate was rerun on
  the merged tree and passed again with the same totals (`Test Files 300 passed | 1 skipped (301)`,
  `Tests 3879 passed | 5 skipped (3884)`, `gen:check` 932 files, `validate:repo` 2243 files,
  composition and dogfood).
- Post-PASS lane-3 delta reviews returned PASS: on `cc451d829` (`lane3-reviewer-post-visual`) for
  dock list-slot registration/style mounting, and on `c379ba882`
  (`lane3-reviewer-final-visual`) for supported DSH tokens/borders and warning/error/success
  distinction, vertical gate steps, complete-PASS Archive copy, Chat/composer-column width and
  matching generated client bundles; and on `3af467c7c` (`lane3-reviewer-tab-label`) for readable
  missing-artifact tab labels, preserved tooltip/explanation/pre-PASS lock and matching generated
  client bundles; prior lane-3 behavior is not regressed. Recorded in `reviews/lane-3.md`.
- Seam pass (task 4.2): bounded review of the merged diff found no safe further removal after the
  shared mechanisms already used (`readStable` in `workspace-reads.ts`, `reviewPrompt` and
  `handoff.startReview` shared by panel and life line, `notifyAdmissionChanged`, `review-gate` reuse
  of `review-admission`, and the shared admission read model); behavior, contracts and tests are
  unchanged.
- `DSH_SKIP_UPDATE=1` was used because this machine runs Node v26.15.1 while the repo expects
  `>=24.22.3 <25`; the default `prebuild`/`pretest` hook runs `scripts/update-dsh.ts`, which attempts
  a DSH pin bump to rc.2 and fails spawning `pnpm.exe` through Node. No DSH pin was changed; builds
  and generation ran against the checkout's pinned rc.1.
- Out of scope by design/non-goals: arbitrary shell bypasses and forged review records; direct
  lane/integration/conformance admission blocking is not performed by the life line, which reports
  verification from existing records and tasks.
- Integration-review fixes: explicit `draft`/`cancelled`/`unavailable` overlays persist and restore
  through a plugin-private JSON overlay store shared across gate instances (`review-overlays.json`
  under the runtime cache directory), cleared on canonical PASS, retry, archive or binding reset
  (`RG` + reload tests in `GT`), with explicit persisted overlays taking priority over a replayed
  historical reviewer attempt and archive cleanup restricted to the canonical workspace + change
  (`GT` “keeps an explicit cancelled overlay over a replayed open reviewer call” and “archives one
  workspace change without clearing a same-named change in another workspace”); the panel read path accepts a `workspace` query without session
  only when its canonical path matches a workspace open in a live Host session (unknown workspaces
  are refused with 403) and returns canonical admission with `callableReviewer: null`,
  `sessionAvailable: false` and Host availability (`HI` + `LIST` route test); integration
  currentness excludes change-directory delivery evidence outside plan inputs
  (`RA` `isDeliveryEvidencePath` + committed/untracked tests in `LL`); the repository's own
  `reviews/spec-review.md` uses the portable single-SHA `Reviewed Commit` + `Session` fields and
  is parsed by the real `ADM` repository-record test; delivery guidance states the field format
  within its 11233-byte budget (after merge resolution; 11259 before the merge).
- Live/GIF audit task 4.6 is complete: the defects found during live/integration review (dock
  list-slot `id` registration, life-line styles missing without the panel, unsupported CSS tokens,
  overlapping gate step markers, incorrect Apply copy on a complete PASS change, and full-dock
  width instead of Chat-column width) were fixed in `914a2f11f`, `5e1b3be5c` and `91aa9d7e0` and
  re-captured on `c379ba882`; every approved E state, cancel/return, unavailable/draft, pending,
  Apply handoff and 1080px narrow layout was exercised in Edge. Evidence is recorded in
  `reviews/ui/comparison.md`, `reviews/ui/captures/` and `reviews/ui/final-life-line.gif`.
- Integration review round 6 returned **PASS** on `f2c90697e` (code `c379ba882`): all 135
  conformance scenarios represented, corrected frame/GIF match, generated/vendored equality and
  no code/evidence blockers (`reviews/integration-review.md`). Merging `origin/main` then changed
  the base and delivery guidance; round 7 on merged `fb52e77e5` returned FINDINGS for Planning
  tab-label overflow, fixed in `61f349bb0` with `planning.png`/`planning-1080.png` and GIF frame
  refreshed. Final integration review round 8 on `ca10d1ffe` (code `3af467c7c`) returned **PASS**
  with all 23 requirements/135 scenarios represented, Planning readable at both widths, 17
  captures/13 GIF frames verified, guidance 11233 bytes and generated/vendored equality; task 4.5
  is now satisfied and no PR is opened before this PASS.
