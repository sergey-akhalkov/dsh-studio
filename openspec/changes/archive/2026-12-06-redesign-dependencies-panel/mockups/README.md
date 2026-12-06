# Dependencies redesign mockup — 1:1 reference

mockup: mockups/dependencies-redesign.html
source: .dsh/design/dependencies-redesign/mockups.html

Source: the owner-approved design review page in the session workspace `.dsh/design/dependencies-redesign/mockups.html`. This tracked copy is the reference for the change; the review page stays the visual source until the change lands. The source page is not part of the deliverable and may be removed from the workspace; this tracked copy is the durable reference.

## What is the contract

The owner chose the **right-sidebar placement** and the **B "Table + Environment" variant**. These parts are the contract:

1. **Right-sidebar tab.** The tab strip title `Dependencies`; the page header with the purpose line, the check meta (`Checked… · N updates · M couldn't be checked`), and the `Check now` action.
2. **Versioned table.** The header `Dependency · Used by · Current · Latest · Status`; the group headings `Updates available`, `Up to date`, `Needs attention`, `Could not check` with their counts; the selected update rows; the checkbox only on selectable rows; the used-by chip; the current and latest mono values; the `Pre` marker on a prerelease fallback; the status word with its dot (`Update`, `Current`, `Needs decision`, `Installed`, `Not installed`, `Couldn't check`).
3. **Environment.** The `Environment` heading, the note `reported, not updated · N missing`, the two-column wide and one-column narrow item grid, each item's name, used-by chip, state, and subline (`running X · window Y` for range rows; `presence · command on PATH` / `presence · not on PATH` for presence rows).
4. **Row detail.** The check result, used by, pin owner, package/repository, machine presence when present, refresh command, follow-up steps, release link, and risk; the decision-row assessment action.
5. **Footer.** `N of M selected`, the `Nothing is installed from here.` note or the stated reason, `Preview prompt`, and the filled `Explore N updates` primary action.
6. **Prompt.** The preview text; the `/openspec-explore` first line; one line per selected update with `current -> target`, `(latest X)` when different, and `used by X`; the fixed discuss-first closing sentence; the composer append without submit; the Copy fallback.
7. **Widths and themes.** The narrow two-line row at 430 px; the wide row at 700 px; the Environment's one/two columns; both the dark and light themes.
8. **States.** First-check loading, rechecking with previous rows, partial, degraded, error, empty, no selection, no live session, copied, inserted, and check failure.

The **A** and **C** variants and the placement diagrams for Settings, the conversation view, and the composer button are alternatives, not the contract. The review page's chrome, notes, sample data, and theme toggle are review aids, not the contract.

## Deliberate differences

- The mockup is a static review page; the implementation is the live right-sidebar tab. The panel's tab strip is shell chrome, so the body does not repeat the tab title as a second heading.
- The B frame is drawn in a conversation-view shell; the implementation uses the right-sidebar shell. The table, Environment, footer, prompt, and labels are the contract.
- A row's package/repository is hidden from the narrow row and stays available in the detail and the row title.
- Sample versions, counts, check times, and the `5 of 5` selection are illustrative.
- The generated prompt uses `->` (plain ASCII) where the review page may render `→`.
- The review page's three-variant layout and 1:1 notes are not part of the product.

## Verification

Compare the implementation with `dependencies-redesign.html` at **430, 500, and 700 px** and in **both themes**. Check, in this order:

1. The tab header: purpose, meta, Check now.
2. The table: columns, group labels and counts, row anatomy, selection and mixed header state, statuses, `Pre`.
3. The Environment: heading, note, missing count, item grid, states, sublines.
4. The row detail fields and the assessment action.
5. The footer count, note, Preview prompt, primary.
6. The prompt preview text and the composer append.
7. The narrow layout and the no-session/Copy states.

The implementation task and the change's integration task both name this checklist. A deliberate difference is recorded in `design.md`; a visual mismatch that is not recorded there is a defect.
