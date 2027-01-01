window.__ModuleLoader__.load({
  id: "@dsh-studio/plugin-remote-agents",
  meta: () => ({ stylesheets: { "src/client/native-workspaces/adapted/PcRow.module.css": { text: () => "/* PC group header uses stock row height/indent tokens; colors only from house palette variables. */\n.raaoXj_pcRow {\n  user-select: none;\n  color: var(--dsw-alias-label-primary);\n}\n\n.raaoXj_pcRow:focus-visible {\n  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));\n  outline-offset: -2px;\n}\n\n.raaoXj_pcIcon {\n  color: var(--dsw-alias-label-secondary);\n}\n\n.raaoXj_status {\n  margin-left: auto;\n  flex: none;\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  padding-inline-end: 2px;\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 10px;\n  line-height: 16px;\n  white-space: nowrap;\n}\n\n.raaoXj_online {\n  color: var(--dsw-alias-state-success-primary);\n}\n\n.raaoXj_role {\n  flex: none;\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 10px;\n  line-height: 16px;\n  padding-inline-start: 4px;\n}\n\n.raaoXj_empty {\n  color: var(--dsw-alias-label-tertiary);\n  padding: 4px 8px 4px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset) + 16px + var(--dsh-sidebar-label-gap));\n  font-size: 12px;\n  line-height: 18px;\n}\n" }, "src/client/native-workspaces/stock/rows/Rows.module.css": { text: () => ".raFhFV_projectRow,\n.raFhFV_sessionRow {\n  display: flex;\n  align-items: center;\n  gap: var(--dsh-sidebar-label-gap);\n  border-radius: var(--dsw-radius-md);\n  border-inline: var(--dsh-sidebar-paint-inset) solid transparent;\n  background-clip: padding-box;\n  box-sizing: border-box;\n  padding: 0 8px;\n  padding-inline-start: calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset) + var(--dsh-workspace-indent, 0px));\n  cursor: pointer;\n  -webkit-user-select: none;\n  user-select: none;\n  color: var(--dsw-alias-label-primary);\n}\n\n@media (hover: hover) {\n  .raFhFV_projectRow:hover {\n    background-color: var(--dsw-alias-interactive-bg-hover);\n  }\n}\n\n.raFhFV_sessionRow.raFhFV_selected {\n  background-color: var(--dsw-alias-interactive-bg-hover);\n}\n\n.raFhFV_dragPreview {\n  background: var(--dsw-specific-sidebar-fill);\n}\n\n.raFhFV_searchResultRow {\n  display: flex;\n  flex-direction: column;\n  align-items: stretch;\n  gap: 2px;\n  width: 100%;\n  min-height: 48px;\n  box-sizing: border-box;\n  border: none;\n  border-radius: var(--dsw-radius-lg);\n  padding: 6px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));\n  border-inline: var(--dsh-sidebar-paint-inset) solid transparent;\n  background: transparent;\n  background-clip: padding-box;\n  cursor: pointer;\n  text-align: left;\n  color: var(--dsw-alias-label-primary);\n}\n\n@media (hover: hover) {\n  .raFhFV_searchResultRow:hover {\n    background-color: var(--dsw-alias-interactive-bg-hover);\n  }\n}\n\n.raFhFV_searchResultRow.raFhFV_selected {\n  background-color: var(--dsw-alias-interactive-bg-hover);\n}\n\n.raFhFV_searchResultHeading {\n  display: flex;\n  align-items: center;\n  min-width: 0;\n}\n\n.raFhFV_searchResultTitle {\n  flex: 0 1 auto;\n  min-width: 0;\n  margin: 0 var(--dsh-sidebar-label-gap);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  font-size: 14px;\n  font-weight: 400;\n  line-height: 20px;\n}\n\n/* A content excerpt wraps to at most two lines, which keeps the list quick to scan. */\n.raFhFV_searchResultMeta {\n  display: -webkit-box;\n  -webkit-box-orient: vertical;\n  -webkit-line-clamp: 2;\n  line-clamp: 2;\n  min-width: 0;\n  margin-left: calc(16px + var(--dsh-sidebar-label-gap));\n  overflow: hidden;\n  overflow-wrap: anywhere;\n  font-size: 12px;\n  line-height: 17px;\n}\n\n.raFhFV_searchResultWorkspace {\n  display: block;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n/* Excerpts are fragments of code and prose: break between any two characters, so a long token or the leading\n * ellipsis never leaves a line partly empty inside the two-line clamp. */\n.raFhFV_searchResultSnippet {\n  color: var(--dsw-alias-label-secondary);\n  word-break: break-all;\n}\n\n/* A background fills the unclipped inline box behind the browser’s ellipsis.\n * A thick underline paints only under the visible match, including on a clamped last line. */\n.raFhFV_searchHighlight {\n  background: transparent;\n  color: color-mix(in srgb, var(--dsw-alias-label-primary) 80%, var(--dsw-alias-state-warn-secondary));\n  font: inherit;\n  font-weight: 500;\n  text-decoration: underline color-mix(in srgb, var(--dsw-alias-state-warn-primary) 24%, var(--dsw-alias-state-warn-tertiary)) 1.1em;\n  text-decoration-skip-ink: none;\n  text-underline-offset: -0.92em;\n}\n\n/* Compact one-line Workspace row after removing the session-count subtitle. */\n.raFhFV_projectRow {\n  height: 32px;\n  align-items: center;\n  box-sizing: border-box;\n}\n\n.raFhFV_projectRow .raFhFV_rowActions {\n  height: 20px;\n}\n\n/* Session titles share the workspace icon slot and compact label gap. */\n.raFhFV_sessionRow {\n  height: 32px;\n  gap: 0;\n}\n\n.raFhFV_sessionRow .raFhFV_title {\n  margin: 0 12px 0 var(--dsh-sidebar-label-gap);\n}\n\n.raFhFV_slot {\n  flex: none;\n  width: 16px;\n  height: 20px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.raFhFV_visuallyHidden {\n  position: absolute;\n  width: 1px;\n  height: 1px;\n  overflow: hidden;\n  clip: rect(0 0 0 0);\n  white-space: nowrap;\n}\n\n.raFhFV_folderActive {\n  color: var(--dsw-alias-state-business-primary);\n}\n\n\n/* Project leading slot: folder by default, expand arrow on row hover. */\n.raFhFV_projectRow .raFhFV_chevron { display: none; }\n@media (hover: hover) {\n  .raFhFV_projectRow:hover .raFhFV_chevron { display: inline-flex; }\n\n  .raFhFV_projectRow:hover .raFhFV_folder { display: none; }\n}\n\n/* Expand arrow (filled triangle): points right closed, rotates to point down open. */\n.raFhFV_arrow {\n  transition: transform 150ms var(--ds-ease-in-out);\n}\n\n.raFhFV_arrowOpen {\n  transform: rotate(90deg);\n}\n\n.raFhFV_projectText {\n  flex: 1;\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n\n.raFhFV_title {\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  font-size: 14px;\n  line-height: 20px;\n}\n\n.raFhFV_renameInput {\n  min-width: 0;\n  font-size: 14px;\n  line-height: 20px;\n  padding: 0 2px;\n  border: 0.5px solid var(--dsw-alias-border-l4);\n  border-radius: var(--dsw-radius-sm);\n  background: var(--dsw-alias-button-elevated-fill);\n  color: inherit;\n  outline: none;\n}\n\n/* Hovering a session row marquees a title wider than its cell: the shared\n   hover marquee carries it at a constant speed to its far edge while the\n   pointer rests on the row, holds it there, fades the edges that still hide\n   text, and returns it to the start in one step when the pointer leaves. */\n.raFhFV_sessionRow .raFhFV_title {\n  flex: 1;\n}\n\n.raFhFV_meta {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  font-size: 12px;\n  line-height: 20px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.raFhFV_time {\n  flex: none;\n  font-size: 10px;\n  line-height: 16px;\n  color: var(--dsw-alias-label-tertiary);\n  margin-inline-end: -1px;\n}\n\n.raFhFV_pinIndicator {\n  display: inline-flex;\n  flex: none;\n  width: 16px;\n  height: 20px;\n  align-items: center;\n  justify-content: center;\n  margin-left: 6px;\n  color: var(--dsw-alias-label-caption);\n}\n\n/* Archived rows stay in place but read as inactive: titles drop to\n   the caption label step (one step above dimmed, which reads as too faint\n   over the sidebar fill). Archived search rows drop their meta line to the\n   same step so both lines read as one unit. */\n.raFhFV_sessionRow.raFhFV_archived .raFhFV_title,\n.raFhFV_searchResultRow.raFhFV_archived .raFhFV_searchResultTitle,\n.raFhFV_searchResultRow.raFhFV_archived .raFhFV_searchResultWorkspace,\n.raFhFV_searchResultRow.raFhFV_archived .raFhFV_searchResultSnippet {\n  color: var(--dsw-alias-label-caption);\n}\n\n.raFhFV_dot {\n  flex: none;\n}\n\n/* The trailing strip keeps a shared gap between its fixed-size control boxes. */\n.raFhFV_rowActions {\n  flex: none;\n  display: none;\n  align-items: center;\n  gap: 12px;\n}\n\n/* Keep 14px between the Session title and the first glyph, including its slot inset. */\n.raFhFV_sessionRow .raFhFV_rowActions {\n  margin-left: 1px;\n}\n\n@media (hover: hover) {\n  .raFhFV_projectRow:hover .raFhFV_rowActions,\n  .raFhFV_searchResultRow:hover .raFhFV_rowActions {\n    display: inline-flex;\n  }\n}\n\n.raFhFV_projectRow.raFhFV_menuOpen .raFhFV_rowActions {\n  display: inline-flex;\n}\n\n.raFhFV_rowQuickActions {\n  display: contents;\n}\n\n/* The search heading has no trailing time cell, so the unarchive action\n   right-aligns itself. */\n.raFhFV_searchResultHeading .raFhFV_rowActions {\n  margin-left: auto;\n}\n\n.raFhFV_rowResting {\n  flex: none;\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.raFhFV_rowResting .raFhFV_pinIndicator {\n  margin-left: 0;\n}\n\n/* The unclipped hover state drops the ellipsis, which would otherwise cover\n   the characters the marquee reached. Guarded because a touch tap\n   latches `:hover` on the row after the title has already returned: an\n   unguarded rule would strand that row without its ellipsis. */\n@media (hover: hover) {\n  .raFhFV_sessionRow:hover {\n    background-color: var(--dsw-alias-interactive-bg-hover);\n  }\n\n  .raFhFV_sessionRow:hover .raFhFV_rowActions,\n  .raFhFV_sessionRow.raFhFV_menuOpen .raFhFV_rowActions,\n  html[data-input-modality='keyboard'] .raFhFV_sessionRow:focus-within .raFhFV_rowActions {\n    display: inline-flex;\n  }\n\n  .raFhFV_sessionRow:hover .raFhFV_rowResting,\n  .raFhFV_sessionRow.raFhFV_menuOpen .raFhFV_rowResting,\n  html[data-input-modality='keyboard'] .raFhFV_sessionRow:focus-within .raFhFV_rowResting {\n    display: none;\n  }\n\n  .raFhFV_sessionRow:hover .raFhFV_title,\n  .raFhFV_sessionRow.raFhFV_menuOpen .raFhFV_title {\n    text-overflow: clip;\n  }\n}\n\n@media (hover: none) {\n  .raFhFV_projectRow .raFhFV_rowActions,\n  .raFhFV_searchResultRow .raFhFV_rowActions,\n  .raFhFV_sessionRow .raFhFV_rowActions {\n    display: inline-flex;\n  }\n\n  /* Only update timestamps disappear; pending-interaction labels remain visible. */\n  .raFhFV_sessionRow .raFhFV_timestamp,\n  .raFhFV_sessionRow:has(.raFhFV_pinnedAction) .raFhFV_pinIndicator,\n  .raFhFV_projectRow[aria-expanded='false'] .raFhFV_rowActions {\n    display: none;\n  }\n\n  /* Entries and direct fallbacks have no box beside More, except for Unpin.\n     The renderer's item anchors retain their inline display: contents. */\n  .raFhFV_sessionRow .raFhFV_rowQuickActions > [data-slot] > *,\n  .raFhFV_sessionRow .raFhFV_rowQuickActions > [data-slot] > [data-slot-item] > * {\n    display: var(--workspace-touch-action-display, none);\n  }\n\n  .raFhFV_sessionRow .raFhFV_pinnedAction {\n    --workspace-touch-action-display: inline-flex;\n    /* Keep More aligned across rows. Tab order remains More, then Unpin. */\n    order: -1;\n  }\n}\n\n/* An open row menu pins the hover affordances (figma: the row keeps its\n   hover fill while its dropdown is up). */\n.raFhFV_projectRow.raFhFV_menuOpen,\n.raFhFV_sessionRow.raFhFV_menuOpen {\n  background-color: var(--dsw-alias-interactive-bg-hover);\n}\n\n/* Session drag insert marker: a leading chevron and 2px rule between rows,\n   absolutely positioned so it neither resembles a row border nor changes layout. */\n.raFhFV_sessionRow.raFhFV_dropBefore,\n.raFhFV_sessionRow.raFhFV_dropAfter {\n  position: relative;\n}\n\n.raFhFV_sessionRow.raFhFV_dropBefore::before,\n.raFhFV_sessionRow.raFhFV_dropAfter::after {\n  content: '';\n  position: absolute;\n  z-index: 1;\n  left: calc(-1 * var(--dsh-sidebar-paint-inset));\n  right: calc(4px - var(--dsh-sidebar-paint-inset));\n  height: 12px;\n  background:\n    linear-gradient(\n      55deg,\n      transparent calc(50% - 1px),\n      var(--dsw-alias-state-business-primary) calc(50% - 1px) calc(50% + 1px),\n      transparent calc(50% + 1px)\n    ) 0 0 / 5px 7px no-repeat,\n    linear-gradient(\n      125deg,\n      transparent calc(50% - 1px),\n      var(--dsw-alias-state-business-primary) calc(50% - 1px) calc(50% + 1px),\n      transparent calc(50% + 1px)\n    ) 0 5px / 5px 7px no-repeat,\n    linear-gradient(\n      var(--dsw-alias-state-business-primary) 0 0\n    ) 4px 5px / calc(100% - 4px) 2px no-repeat;\n  pointer-events: none;\n}\n\n.raFhFV_sessionRow.raFhFV_dropBefore::before {\n  top: -7px;\n}\n\n.raFhFV_sessionRow.raFhFV_dropAfter::after {\n  bottom: -7px;\n}\n\n/* Hover-card body (figma 169:16903): dark surface in both themes. */\n.raFhFV_hoverContent {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.raFhFV_hoverTitle {\n  font-size: 14px;\n  line-height: 20px;\n  color: var(--dsw-alias-hovercard-label-primary);\n  overflow-wrap: break-word;\n}\n\n.raFhFV_hoverPath {\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-hovercard-label-secondary);\n  word-break: break-all;\n}\n\n.raFhFV_hoverTime {\n  font-size: 12px;\n  line-height: 16px;\n  color: var(--dsw-alias-hovercard-label-secondary);\n}\n\n.raFhFV_hoverStatus {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  font-size: 12px;\n  line-height: 20px;\n  color: var(--dsw-alias-hovercard-label-tertiary);\n}\n\n/* Archive glyph rides the status row's text color; slight inset aligns it with the 6px status dots. */\n.raFhFV_hoverArchived svg {\n  flex-shrink: 0;\n  margin: 0 -4px;\n}\n\n/* Compensated margins keep the 24px target on the compact icon's center. */\n.raFhFV_iconButton {\n  flex: none;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 24px;\n  height: 24px;\n  margin: -4px;\n  border: none;\n  border-radius: var(--dsw-radius-xs);\n  padding: 0;\n  background: transparent;\n  cursor: pointer;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.raFhFV_iconButton > svg {\n  width: 14px;\n  height: 14px;\n}\n\n/* Keep the focus ring on its original compact outline. */\n.raFhFV_iconButton:focus-visible {\n  outline-offset: -2px;\n}\n\n@media (hover: hover) {\n  .raFhFV_iconButton:hover {\n    color: var(--dsw-alias-label-primary);\n  }\n}\n\n/* Chevrons ride the caption grey (#ADB2B8); the folder glyph stays one step\n   darker (tertiary, #81858C) per the cell spec. */\n.raFhFV_chevron {\n  color: var(--dsw-alias-label-caption);\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .raFhFV_arrow {\n    animation: none;\n    transition: none;\n  }\n}\n" }, "src/client/native-workspaces/stock/rows/WorkspaceBrowser.module.css": { text: () => ".raOJah_root {\n  --workspace-toolbar-height: 36px;\n  --workspace-toolbar-gap: 0px;\n  position: relative;\n  flex: 1;\n  min-height: 0;\n  display: flex;\n  flex-direction: column;\n  box-sizing: border-box;\n}\n\n/* The expanded section is at most one shell viewport tall: once the shell has\n   scrolled the navigation away, the toolbar sits at the top and the list below\n   it scrolls on its own. A section that fits leaves the shell nothing to scroll.\n   `flex: none` keeps the size; the parent column has no definite height, so a\n   percentage flex basis would size it to content. */\n.raOJah_root:not(.raOJah_rail) {\n  flex: none;\n  max-height: 100cqh;\n}\n\n/* Search keeps the full viewport height, so few or no results do not shorten the\n   section and pull the navigation back under a toolbar already at the top. */\n.raOJah_root:not(.raOJah_rail):has(.raOJah_searchExpanded) {\n  height: 100cqh;\n}\n\n/* An entry of the header's action list renders a plain button, which takes the form of the header's own. */\n.raOJah_iconButton,\n.raOJah_headerActionList button {\n  flex: none;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 28px;\n  height: 28px;\n  border: none;\n  border-radius: var(--dsw-radius-sm);\n  padding: 0;\n  background: transparent;\n  cursor: pointer;\n  color: var(--dsw-alias-label-secondary);\n}\n\n/* The action cluster animates its width and the search pill rounds its corners,\n * so both clip an outer ring; these controls keep theirs inside instead. */\n.raOJah_iconButton:focus-visible,\n.raOJah_headerActionList button:focus-visible,\n.raOJah_searchButton:focus-visible,\n.raOJah_clearButton:focus-visible {\n  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));\n  outline-offset: -2px;\n}\n\n@media (hover: hover) {\n  .raOJah_iconButton:hover,\n  .raOJah_headerActionList button:hover:not(:disabled) {\n    background: var(--dsw-alias-interactive-bg-hover);\n  }\n}\n\n/* View-options dropdown card: labels are short, so a content-sized card reads\n   cramped and its width shifts with the locale — hold a stable floor. */\n.raOJah_viewOptionsMenu {\n  min-width: 200px;\n}\n\n/* Section header: title, an inline search control, and the two trailing\n   actions. Expanding search collapses the action cluster and takes its room. */\n.raOJah_sectionHeader {\n  flex: none;\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  gap: 4px;\n  height: var(--workspace-toolbar-height);\n  padding-left: var(--dsh-sidebar-row-padding);\n  margin-bottom: var(--workspace-toolbar-gap);\n  box-sizing: border-box;\n  border-radius: var(--dsw-radius-md);\n  overflow: hidden;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.raOJah_root:not(.raOJah_rail) .raOJah_sectionHeader.raOJah_searchSpacingMotion {\n  transition:\n    margin-right 180ms var(--ds-ease-in-out),\n    padding-inline 180ms var(--ds-ease-in-out),\n    gap 180ms var(--ds-ease-in-out);\n}\n\n.raOJah_root:not(.raOJah_rail) .raOJah_sectionHeader:not(:has(.raOJah_searchExpanded)) {\n  margin-right: -4px;\n  padding-right: 1px;\n}\n\n.raOJah_sectionLabel {\n  position: relative;\n  left: -1px;\n  flex: none;\n  max-width: 45%;\n  min-width: 0;\n  overflow: hidden;\n  white-space: nowrap;\n  line-height: 20px;\n  opacity: 1;\n  visibility: visible;\n  transition:\n    max-width 180ms var(--ds-ease-in-out),\n    margin-right 180ms var(--ds-ease-in-out),\n    opacity 120ms var(--ds-ease-in-out),\n    transform 180ms var(--ds-ease-in-out),\n    visibility 0s linear;\n}\n\n.raOJah_sectionLabelHidden {\n  max-width: 0;\n  margin-right: -4px;\n  opacity: 0;\n  transform: translateX(-4px);\n  visibility: hidden;\n  transition-delay: 0s, 0s, 0s, 0s, 180ms;\n}\n\n.raOJah_searchSlot {\n  flex: 1;\n  max-width: 28px;\n  min-width: 0;\n  display: flex;\n  align-items: center;\n  margin-left: auto;\n  padding-left: 0;\n  box-sizing: border-box;\n  transition:\n    max-width 180ms var(--ds-ease-in-out),\n    padding-left 180ms var(--ds-ease-in-out);\n}\n\n.raOJah_searchSlotExpanded {\n  max-width: 100%;\n  padding-left: 0;\n}\n\n.raOJah_headerActions {\n  flex: none;\n  display: flex;\n  align-items: center;\n  gap: 4px;\n  max-width: 60px;\n  opacity: 1;\n  overflow: hidden;\n  visibility: visible;\n  transition:\n    max-width 180ms var(--ds-ease-in-out),\n    opacity 120ms var(--ds-ease-in-out),\n    transform 180ms var(--ds-ease-in-out),\n    visibility 0s linear;\n}\n\n/* The registered header actions: 28px buttons, 4px apart. While no entry renders content the list has no box, so\n   it takes no gap of the header and the header's own controls stay where they are. */\n.raOJah_headerActionList {\n  display: none;\n  max-width: calc(var(--workspace-header-action-count) * 32px - 4px);\n}\n\n.raOJah_headerActionList:has([data-slot-item]:not(:empty)) {\n  display: flex;\n}\n\n/* While an action shows, a header short of room takes it from the section's label, which shortens to an ellipsis,\n   and the search control keeps its width. Without an action the label keeps its width and the search seat gives\n   way, as it does without the list. */\n.raOJah_sectionLabel:has(~ .raOJah_headerActionList [data-slot-item]:not(:empty)) {\n  flex-shrink: 1;\n  text-overflow: ellipsis;\n}\n\n.raOJah_searchSlot:has(~ .raOJah_headerActionList [data-slot-item]:not(:empty)) {\n  min-width: 28px;\n}\n\n.raOJah_headerActionsHidden {\n  max-width: 0;\n  opacity: 0;\n  transform: translateX(4px);\n  visibility: hidden;\n  pointer-events: none;\n  transition-delay: 0s, 0s, 0s, 180ms;\n}\n\n/* Inline search always fills the room between the title and trailing actions;\n   it grows farther right when the action cluster collapses. */\n.raOJah_search {\n  flex: none;\n  display: flex;\n  align-items: center;\n  gap: 0;\n  width: 100%;\n  height: 28px;\n  margin: 0;\n  padding: 0;\n  box-sizing: border-box;\n  border: none;\n  border-radius: var(--dsw-radius-sm);\n  background: transparent;\n  cursor: text;\n  color: var(--dsw-alias-label-secondary);\n  overflow: hidden;\n  transition:\n    width 180ms var(--ds-ease-in-out),\n    padding 180ms var(--ds-ease-in-out),\n    border-color 180ms var(--ds-ease-in-out),\n    background-color 180ms var(--ds-ease-in-out);\n}\n\n.raOJah_root:not(.raOJah_rail) .raOJah_sectionHeader:has(.raOJah_searchExpanded) {\n  margin-right: 0;\n  padding-inline: calc(var(--dsh-sidebar-paint-inset) + 1px);\n  gap: 0;\n}\n\n.raOJah_sectionHeader .raOJah_wide.raOJah_sectionLabelHidden {\n  margin-right: 0;\n}\n\n.raOJah_searchExpanded {\n  width: 100%;\n  height: 32px;\n  margin-inline: 0;\n  padding: 0 4px 0 0;\n  border: 0.5px solid var(--dsw-alias-border-l4);\n  border-radius: var(--dsw-radius-md);\n  background: transparent;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.raOJah_searchButton {\n  flex: none;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 28px;\n  height: 28px;\n  border: none;\n  border-radius: var(--dsw-radius-sm);\n  padding: 0;\n  background: transparent;\n  cursor: pointer;\n  color: inherit;\n}\n\n.raOJah_searchExpanded .raOJah_searchButton {\n  width: 28px;\n  height: 32px;\n}\n\n@media (hover: hover) {\n  .raOJah_searchButton:hover {\n    background: var(--dsw-alias-interactive-bg-hover);\n  }\n\n  .raOJah_searchExpanded .raOJah_searchButton:hover {\n    background: transparent;\n  }\n}\n\n.raOJah_searchInput {\n  flex: 1;\n  width: 0;\n  min-width: 0;\n  border: none;\n  outline: none;\n  background: transparent;\n  opacity: 0;\n  pointer-events: none;\n  font-size: 13px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-primary);\n  transition: opacity 120ms var(--ds-ease-in-out);\n}\n\n.raOJah_searchExpanded .raOJah_searchInput {\n  margin-left: -2px;\n  opacity: 1;\n  pointer-events: auto;\n}\n\n.raOJah_searchInput::placeholder {\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.raOJah_clearButton {\n  flex: none;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 24px;\n  height: 24px;\n  border: none;\n  border-radius: var(--dsw-radius-sm);\n  padding: 0;\n  background: transparent;\n  cursor: pointer;\n  color: var(--dsw-alias-label-secondary);\n}\n\n@media (hover: hover) {\n  .raOJah_clearButton:hover {\n    background: var(--dsw-alias-interactive-bg-hover);\n  }\n}\n\n/* Rail variant (own .raOJah_rail class from the wide owner prop — the region never\n   reads the shell's class names): the two icon controls stack as 36x36\n   circles matching the shell's rail rhythm. Both use the rail's shared base\n   left anchor so the outer shell can translate the whole region uniformly. */\n.raOJah_rail .raOJah_sectionHeader {\n  gap: 0;\n  padding-left: 0;\n  margin-bottom: 12px;\n  justify-content: flex-start;\n}\n\n.raOJah_rail .raOJah_headerActions {\n  max-width: none;\n}\n\n.raOJah_rail .raOJah_iconButton {\n  width: 36px;\n  height: 36px;\n  /* Rail hovers share the shell rail's 12px rounding. */\n  border-radius: var(--dsw-radius-md);\n  color: var(--dsw-alias-label-primary);\n}\n\n.raOJah_rail .raOJah_search {\n  width: 36px;\n  height: 36px;\n  padding: 0;\n  margin: 0 0 12px;\n  gap: 0;\n  /* The collapsed search frame clips its button's hover, so it must carry the\n     rail's 12px rounding itself. */\n  border-radius: var(--dsw-radius-md);\n  border-color: transparent;\n  background: transparent;\n}\n\n.raOJah_rail .raOJah_searchButton {\n  width: 36px;\n  height: 36px;\n  border-radius: var(--dsw-radius-md);\n  color: var(--dsw-alias-label-primary);\n}\n\n@media (hover: hover) {\n  .raOJah_rail .raOJah_searchButton:hover {\n    background: var(--dsw-alias-interactive-bg-hover);\n  }\n}\n\n/* List seat: always mounted so the shell foot never moves. */\n.raOJah_listArea {\n  flex: 1;\n  min-height: 0;\n  display: flex;\n  flex-direction: column;\n  overflow: visible;\n}\n\n/* The shell tracks pointer position. Only the scroller changes colour, and a\n   returning pointer reveals its thumb immediately without changing the gutter. */\n.raOJah_listArea[data-sidebar-scrollbar-quiet] {\n  --dsh-scrollbar-thumb: transparent;\n  --dsh-scrollbar-thumb-hover: transparent;\n  transition:\n    --dsh-scrollbar-thumb 200ms linear 500ms,\n    --dsh-scrollbar-thumb-hover 200ms linear 500ms;\n}\n\n.raOJah_listArea.raOJah_collapsing[data-sidebar-scrollbar-quiet] {\n  transition: none;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .raOJah_listArea[data-sidebar-scrollbar-quiet] {\n    transition-duration: 0s;\n  }\n}\n\n/* Expanded, the seat is the section's own vertical scroller below the toolbar;\n   its rows keep their natural height. The left margin and padding keep 4px of\n   unclipped room for insertion markers. On the right, the seat reaches 2px from\n   the sidebar edge, where its scrollbar sits, and its padding returns rows to the\n   sidebar's inline padding. */\n.raOJah_root:not(.raOJah_rail) .raOJah_listArea {\n  display: block;\n  margin-left: -4px;\n  margin-right: calc(2px - var(--dsh-sidebar-inline-padding));\n  padding-left: 4px;\n  padding-right: calc(var(--dsh-sidebar-inline-padding) - var(--dsh-scrollbar-width) - 2px);\n  overflow-x: hidden;\n  overflow-y: auto;\n  scrollbar-gutter: stable;\n}\n\n/* While the sidebar viewport can still scroll down, the seat does not take user\n   scrolling, so touch and native scrolling move the navigation away first. */\n@container scroll-state(scrollable: bottom) {\n  .raOJah_root:not(.raOJah_rail) .raOJah_listArea {\n    overflow-y: hidden;\n  }\n}\n\n/* Positions the top insertion marker and the exit overlay of animated rows. */\n.raOJah_treeBody {\n  /* Keep the scroller's thumb fade out of the rows, including search results. */\n  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);\n  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);\n  flex: 1;\n  min-height: 0;\n  display: flex;\n  flex-direction: column;\n  position: relative;\n}\n\n/* Wide-only content fades back in on expand remount (mirrors the shell). */\n.raOJah_wide {\n  animation: raOJah-wide-in 200ms var(--ds-ease-in-out);\n}\n\n@keyframes raOJah-wide-in {\n  from { opacity: 0; }\n}\n\n/* Rows keep their natural height inside the list seat's scroller. */\n.raOJah_list {\n  flex: 1;\n  min-height: 0;\n  overflow: visible;\n  /* Clears the shell's bottom fade at the end of the list. */\n  padding-bottom: 16px;\n}\n\n.raOJah_flatList > *,\n.raOJah_searchTree > [role='treeitem'] + [role='treeitem'],\n.raOJah_groupSection > * {\n  margin-top: 2px;\n}\n\n/* `:where()` leaves the first child its own margin, such as `.raOJah_emptyState`'s. */\n.raOJah_flatList > :where(:first-child),\n.raOJah_groupSection > :where(:first-child) {\n  margin-top: 0;\n}\n\n/* The trailing skeleton never anchors scrolling. Otherwise a page inserted above it keeps the list at its bottom,\n   and that scroll requests the next page in turn. */\n.raOJah_searchTail,\n.raOJah_searchMore {\n  overflow-anchor: none;\n}\n\n.raOJah_searchMore {\n  display: block;\n  width: 100%;\n  padding: 0;\n  border: 0;\n  border-radius: var(--dsw-radius-lg);\n  background: transparent;\n  cursor: pointer;\n}\n\n@media (hover: hover) {\n  .raOJah_searchMore:hover {\n    background: var(--dsw-alias-interactive-bg-hover);\n  }\n}\n\n/* Pending content search: skeleton rows on searchResultRow metrics — a round\n   leading glyph beside a title bar and a wider snippet bar. */\n.raOJah_skeletonRow {\n  display: flex;\n  /* Top alignment lines the 16px dot up with the equally tall title bar;\n     the paddings center the 35px content in the 48px row. */\n  align-items: flex-start;\n  gap: var(--dsh-sidebar-label-gap);\n  box-sizing: border-box;\n  min-height: 48px;\n  padding: 6px var(--dsh-sidebar-row-padding) 7px;\n}\n\n.raOJah_skeletonDot {\n  flex: none;\n  width: 16px;\n  height: 16px;\n  border-radius: 50%;\n  corner-shape: round;\n}\n\n.raOJah_skeletonBars {\n  flex: 1;\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.raOJah_skeletonDot,\n.raOJah_skeletonBar {\n  background: var(--dsw-alias-bg-skeleton);\n}\n\n/* Skeleton rows breathe through their shared container's opacity (same pulse as the input-trigger menu skeleton),\n   so a row added later pulses in step with the rows already shown. */\n.raOJah_skeletonPulse {\n  display: block;\n  animation: raOJah-search-skeleton 2s cubic-bezier(0.36, 0, 0.64, 1) infinite;\n}\n\n.raOJah_skeletonBar {\n  width: 65%;\n  height: 16px;\n  border-radius: var(--dsw-radius-xs);\n}\n\n.raOJah_skeletonBarWide {\n  width: 90%;\n  height: 13px;\n}\n\n@keyframes raOJah-search-skeleton {\n  0% { opacity: 1; }\n  40% { opacity: 0.6; }\n  80%, 100% { opacity: 1; }\n}\n\n/* One workspace section: header row + a compact expanded session run. */\n.raOJah_groupSection {\n  position: relative;\n}\n\n.raOJah_groupSection + .raOJah_groupSection {\n  margin-top: 4px;\n}\n\n.raOJah_listTopDropIndicator,\n.raOJah_workspaceDropBefore::before,\n.raOJah_workspaceDropAfter::after {\n  content: '';\n  position: absolute;\n  z-index: 1;\n  left: 0;\n  right: 0;\n  height: 12px;\n  background:\n    linear-gradient(\n      55deg,\n      transparent calc(50% - 1px),\n      var(--dsw-alias-state-business-primary) calc(50% - 1px) calc(50% + 1px),\n      transparent calc(50% + 1px)\n    ) 0 0 / 5px 7px no-repeat,\n    linear-gradient(\n      125deg,\n      transparent calc(50% - 1px),\n      var(--dsw-alias-state-business-primary) calc(50% - 1px) calc(50% + 1px),\n      transparent calc(50% + 1px)\n    ) 0 5px / 5px 7px no-repeat,\n    linear-gradient(\n      var(--dsw-alias-state-business-primary) 0 0\n    ) 4px 5px / calc(100% - 4px) 2px no-repeat;\n  pointer-events: none;\n}\n\n/* The first insertion boundary keeps the same -8px coordinate as every\n   Workspace boundary, but lives outside the scrolling clip. */\n.raOJah_listTopDropIndicator {\n  top: -8px;\n}\n\n.raOJah_listTopDropActive > .raOJah_workspaceDropBefore:first-child::before {\n  display: none;\n}\n\n.raOJah_workspaceDropBefore::before {\n  top: -8px;\n}\n\n.raOJah_workspaceDropAfter::after {\n  bottom: -8px;\n}\n\n.raOJah_sessionOverflowButton {\n  width: 100%;\n  height: 28px;\n  border: none;\n  border-radius: var(--dsw-radius-sm);\n  padding: 0 var(--dsh-sidebar-row-padding) 0 calc(var(--dsh-sidebar-row-padding) + 16px + var(--dsh-sidebar-label-gap) + var(--dsh-workspace-indent, 0px));\n  background: transparent;\n  cursor: pointer;\n  text-align: left;\n  font-size: 12px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.raOJah_groupSection > .raOJah_sessionOverflowButton {\n  margin-top: 0;\n}\n\n@media (hover: hover) {\n  .raOJah_sessionOverflowButton:hover {\n    background: transparent;\n    color: var(--dsw-alias-label-secondary);\n  }\n}\n\n.raOJah_empty {\n  padding: 16px 12px;\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 13px;\n}\n\n.raOJah_emptyState {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  gap: 8px;\n  margin-top: 80px;\n  padding: 0 12px;\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 13px;\n  line-height: 20px;\n}\n\n.raOJah_emptyState > svg {\n  margin-bottom: 4px;\n  color: var(--dsw-alias-label-caption);\n}\n\n.raOJah_emptyAction {\n  padding: 0;\n  border: none;\n  background: none;\n  cursor: pointer;\n  font-size: 13px;\n  line-height: 20px;\n  color: var(--dsw-alias-link);\n}\n\n/* Rename dialog form (same figma dialog family as the create modals). */\n.raOJah_renameInput {\n  box-sizing: border-box;\n  width: 100%;\n  height: 44px;\n  padding: 7px 14px;\n  border: 0.5px solid var(--dsw-alias-border-l4);\n  border-radius: var(--dsw-radius-lg);\n  outline: none;\n  background: transparent;\n  font-size: 14px;\n  font-weight: 400;\n  line-height: 22px;\n  color: var(--dsw-alias-label-primary);\n}\n\n.raOJah_renameInput:disabled {\n  color: var(--dsw-alias-label-dimmed);\n}\n\n.raOJah_renameError {\n  margin-top: 8px;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.raOJah_deleteAction:not(:disabled) {\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.raOJah_deleteStatus {\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-secondary);\n}\n\n/* The stop-and-archive dialog's list of work that will be stopped. */\n.raOJah_archiveActivity {\n  margin: 0 0 8px;\n  padding-left: 18px;\n  font-size: 13px;\n  line-height: 20px;\n  color: var(--dsw-alias-label-primary);\n}\n\n.raOJah_archiveActivity li {\n  overflow-wrap: anywhere;\n}\n\n@media (pointer: coarse) {\n  .raOJah_searchInput,\n  .raOJah_renameInput {\n    font-size: 16px;\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .raOJah_wide {\n    animation: none;\n  }\n\n  .raOJah_skeletonPulse {\n    animation: none;\n  }\n\n  .raOJah_root:not(.raOJah_rail) .raOJah_sectionHeader.raOJah_searchSpacingMotion,\n  .raOJah_search,\n  .raOJah_sectionLabel,\n  .raOJah_searchSlot,\n  .raOJah_searchInput,\n  .raOJah_headerActions {\n    transition: none;\n  }\n}\n" }, "src/client/native-workspaces/stock/WorkspacePicker.module.css": { text: () => "/* The adoption error dialog's footer and message styles; the dialog itself is\n * the shared Modal (same figma dialog family as the browser's own dialogs). */\n.raVYpR_modalAction {\n  min-width: 72px;\n}\n\n.raVYpR_modalError,\n.raVYpR_menuStatus {\n  margin-top: 8px;\n  font-size: 12px;\n  line-height: 18px;\n}\n\n.raVYpR_modalError {\n  color: var(--dsw-alias-state-error-primary);\n}\n\n.raVYpR_menuStatus,\n.raVYpR_pathSuffix {\n  color: var(--dsw-alias-label-secondary);\n}\n\n/* A same-titled Workspace row: the title shrinks first and the path suffix\n * keeps at least the leading segments that tell the rows apart. */\n.raVYpR_disambiguated {\n  display: flex;\n  gap: 4px;\n  min-width: 0;\n}\n\n.raVYpR_title,\n.raVYpR_pathSuffix {\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.raVYpR_pathSuffix {\n  flex: none;\n  max-width: 75%;\n}\n" } } }),
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    "use strict";
    var __defProp = Object.defineProperty;
    var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
    var __getOwnPropNames = Object.getOwnPropertyNames;
    var __hasOwnProp = Object.prototype.hasOwnProperty;
    var __export = (target, all) => {
      for (var name2 in all)
        __defProp(target, name2, { get: all[name2], enumerable: true });
    };
    var __copyProps = (to, from, except, desc) => {
      if (from && typeof from === "object" || typeof from === "function") {
        for (let key of __getOwnPropNames(from))
          if (!__hasOwnProp.call(to, key) && key !== except)
            __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
      }
      return to;
    };
    var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

    // packages/plugin-remote-agents/src/client/index.tsx
    var index_exports = {};
    __export(index_exports, {
      apply: () => apply,
      name: () => name
    });
    module.exports = __toCommonJS(index_exports);

    // packages/plugin-remote-agents/src/client/locale.ts
    var NS = "dsh-studio-remote-agents";
    var RU = {
      "Remote subordinary agents": "\u0423\u0434\u0430\u043B\u0451\u043D\u043D\u044B\u0435 \u043F\u043E\u0434\u0447\u0438\u043D\u0451\u043D\u043D\u044B\u0435 \u0430\u0433\u0435\u043D\u0442\u044B",
      "Lead agent": "\u0412\u0435\u0434\u0443\u0449\u0438\u0439 \u0430\u0433\u0435\u043D\u0442",
      "PC: {node}": "\u041F\u041A: {node}",
      "Task: {task}": "\u0417\u0430\u0434\u0430\u0447\u0430: {task}",
      "Waiting for owner approval or answer": "\u041E\u0436\u0438\u0434\u0430\u0435\u0442 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0438\u043B\u0438 \u043E\u0442\u0432\u0435\u0442\u0430 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430",
      "no contact yet": "\u043A\u043E\u043D\u0442\u0430\u043A\u0442\u0430 \u0435\u0449\u0451 \u043D\u0435 \u0431\u044B\u043B\u043E",
      Online: "\u041D\u0430 \u0441\u0432\u044F\u0437\u0438",
      online: "\u043D\u0430 \u0441\u0432\u044F\u0437\u0438",
      Checking: "\u041F\u0440\u043E\u0432\u0435\u0440\u043A\u0430",
      "Checking\u2026": "\u041F\u0440\u043E\u0432\u0435\u0440\u043A\u0430\u2026",
      checking: "\u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0430",
      Offline: "\u041D\u0435 \u0432 \u0441\u0435\u0442\u0438",
      offline: "\u043D\u0435 \u0432 \u0441\u0435\u0442\u0438",
      "Needs you": "\u041D\u0443\u0436\u043D\u043E \u0432\u0430\u0448\u0435 \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0435",
      Running: "\u0412\u044B\u043F\u043E\u043B\u043D\u044F\u0435\u0442\u0441\u044F",
      Archived: "\u0412 \u0430\u0440\u0445\u0438\u0432\u0435",
      Done: "\u0413\u043E\u0442\u043E\u0432\u043E",
      leader: "\u043B\u0438\u0434\u0435\u0440",
      lead: "\u0432\u0435\u0434\u0443\u0449\u0438\u0439",
      helper: "\u043F\u043E\u043C\u043E\u0449\u043D\u0438\u043A",
      configured: "\u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u043E",
      "enabled-unconfigured": "\u0432\u043A\u043B\u044E\u0447\u0435\u043D\u043E, \u043D\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u043E",
      disabled: "\u043E\u0442\u043A\u043B\u044E\u0447\u0435\u043D\u043E",
      voter: "\u0443\u0447\u0430\u0441\u0442\u043D\u0438\u043A",
      worker: "\u0438\u0441\u043F\u043E\u043B\u043D\u0438\u0442\u0435\u043B\u044C",
      both: "\u0443\u0447\u0430\u0441\u0442\u043D\u0438\u043A \u0438 \u0438\u0441\u043F\u043E\u043B\u043D\u0438\u0442\u0435\u043B\u044C",
      running: "\u0432\u044B\u043F\u043E\u043B\u043D\u044F\u0435\u0442\u0441\u044F",
      stopped: "\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E",
      unavailable: "\u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E",
      "{status} \xB7 last contact {time}": "{status} \xB7 \u043F\u043E\u0441\u043B\u0435\u0434\u043D\u0438\u0439 \u043A\u043E\u043D\u0442\u0430\u043A\u0442 {time}",
      "{label}: {status}": "{label}: {status}",
      "{label}: {status} \xB7 last contact {time}": "{label}: {status} \xB7 \u043F\u043E\u0441\u043B\u0435\u0434\u043D\u0438\u0439 \u043A\u043E\u043D\u0442\u0430\u043A\u0442 {time}",
      "Shows paired PCs above local workspaces with status lamps, their workspaces and remote sessions. The native Local Workspaces tree stays unchanged.": "\u041F\u043E\u043A\u0430\u0437\u044B\u0432\u0430\u0435\u0442 \u0441\u043E\u043F\u0440\u044F\u0436\u0451\u043D\u043D\u044B\u0435 \u041F\u041A \u043D\u0430\u0434 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u043C\u0438 \u0440\u0430\u0431\u043E\u0447\u0438\u043C\u0438 \u043E\u0431\u043B\u0430\u0441\u0442\u044F\u043C\u0438 \u0441 \u043B\u0430\u043C\u043F\u043E\u0447\u043A\u0430\u043C\u0438 \u0441\u043E\u0441\u0442\u043E\u044F\u043D\u0438\u044F, \u0438\u0445 \u0440\u0430\u0431\u043E\u0447\u0438\u0435 \u043E\u0431\u043B\u0430\u0441\u0442\u0438 \u0438 \u0443\u0434\u0430\u043B\u0451\u043D\u043D\u044B\u0435 \u0441\u0435\u0441\u0441\u0438\u0438. \u041D\u0430\u0442\u0438\u0432\u043D\u043E\u0435 \u0434\u0435\u0440\u0435\u0432\u043E \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0445 Workspaces \u043E\u0441\u0442\u0430\u0451\u0442\u0441\u044F \u0431\u0435\u0437 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0439.",
      "{label} workspaces": "\u0420\u0430\u0431\u043E\u0447\u0438\u0435 \u043E\u0431\u043B\u0430\u0441\u0442\u0438 {label}",
      "No workspaces reported": "\u0420\u0430\u0431\u043E\u0447\u0438\u0435 \u043E\u0431\u043B\u0430\u0441\u0442\u0438 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u044B",
      "PC offline \xB7 last contact {time}": "\u041F\u041A \u043E\u0444\u043B\u0430\u0439\u043D \xB7 \u043F\u043E\u0441\u043B\u0435\u0434\u043D\u0438\u0439 \u043A\u043E\u043D\u0442\u0430\u043A\u0442 {time}",
      "Offline \xB7 last known tree \xB7 {time}": "\u041E\u0444\u043B\u0430\u0439\u043D \xB7 \u043F\u043E\u0441\u043B\u0435\u0434\u043D\u0435\u0435 \u0438\u0437\u0432\u0435\u0441\u0442\u043D\u043E\u0435 \u0434\u0435\u0440\u0435\u0432\u043E \xB7 {time}",
      "No sessions": "\u041D\u0435\u0442 \u0441\u0435\u0441\u0441\u0438\u0439",
      Workspaces: "\u0420\u0430\u0431\u043E\u0447\u0438\u0435 \u043E\u0431\u043B\u0430\u0441\u0442\u0438",
      "New Session": "\u041D\u043E\u0432\u0430\u044F \u0441\u0435\u0441\u0441\u0438\u044F",
      "Add workspace": "\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u0440\u0430\u0431\u043E\u0447\u0443\u044E \u043E\u0431\u043B\u0430\u0441\u0442\u044C",
      "Search workspaces and sessions": "\u041F\u043E\u0438\u0441\u043A \u043F\u043E \u0440\u0430\u0431\u043E\u0447\u0438\u043C \u043E\u0431\u043B\u0430\u0441\u0442\u044F\u043C \u0438 \u0441\u0435\u0441\u0441\u0438\u044F\u043C",
      "local Workspaces action failed": "\u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0432\u044B\u043F\u043E\u043B\u043D\u0438\u0442\u044C \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0435 \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0435 Workspaces",
      "Remote Agents: {error} \xB7 local Workspaces unavailable in the override": "\u0423\u0434\u0430\u043B\u0451\u043D\u043D\u044B\u0435 \u0430\u0433\u0435\u043D\u0442\u044B: {error} \xB7 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0435 Workspaces \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u044B \u0432 \u043F\u0435\u0440\u0435\u043E\u043F\u0440\u0435\u0434\u0435\u043B\u0435\u043D\u0438\u0438",
      "Catalog refresh failed: {error}": "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043E\u0431\u043D\u043E\u0432\u0438\u0442\u044C \u043A\u0430\u0442\u0430\u043B\u043E\u0433: {error}",
      "{node}: {message}": "{node}: {message}",
      "No paired PCs yet": "\u0421\u043F\u0430\u0440\u0435\u043D\u043D\u044B\u0445 \u041F\u041A \u043F\u043E\u043A\u0430 \u043D\u0435\u0442",
      "Loading PCs\u2026": "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430 \u041F\u041A\u2026",
      "Remote Agents is not configured": "\u0423\u0434\u0430\u043B\u0451\u043D\u043D\u044B\u0435 \u0430\u0433\u0435\u043D\u0442\u044B \u043D\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u044B",
      Local: "\u041B\u043E\u043A\u0430\u043B\u044C\u043D\u043E",
      native: "\u0441\u0442\u0430\u043D\u0434\u0430\u0440\u0442\u043D\u044B\u0439",
      "Toggle workspace {title}": "\u0421\u0432\u0435\u0440\u043D\u0443\u0442\u044C \u0438\u043B\u0438 \u0440\u0430\u0437\u0432\u0435\u0440\u043D\u0443\u0442\u044C \u0440\u0430\u0431\u043E\u0447\u0443\u044E \u043E\u0431\u043B\u0430\u0441\u0442\u044C {title}",
      "New Session in this workspace": "\u041D\u043E\u0432\u0430\u044F \u0441\u0435\u0441\u0441\u0438\u044F \u0432 \u044D\u0442\u043E\u0439 \u0440\u0430\u0431\u043E\u0447\u0435\u0439 \u043E\u0431\u043B\u0430\u0441\u0442\u0438",
      "New Session in {title}": "\u041D\u043E\u0432\u0430\u044F \u0441\u0435\u0441\u0441\u0438\u044F \u0432 {title}",
      "Edit workspace": "\u0418\u0437\u043C\u0435\u043D\u0438\u0442\u044C \u0440\u0430\u0431\u043E\u0447\u0443\u044E \u043E\u0431\u043B\u0430\u0441\u0442\u044C",
      "Edit workspace {title}": "\u0418\u0437\u043C\u0435\u043D\u0438\u0442\u044C \u0440\u0430\u0431\u043E\u0447\u0443\u044E \u043E\u0431\u043B\u0430\u0441\u0442\u044C {title}",
      "Delete workspace": "\u0423\u0434\u0430\u043B\u0438\u0442\u044C \u0440\u0430\u0431\u043E\u0447\u0443\u044E \u043E\u0431\u043B\u0430\u0441\u0442\u044C",
      'Delete workspace "{title}"?': "\u0423\u0434\u0430\u043B\u0438\u0442\u044C \u0440\u0430\u0431\u043E\u0447\u0443\u044E \u043E\u0431\u043B\u0430\u0441\u0442\u044C \xAB{title}\xBB?",
      "Unarchive session": "\u0412\u0435\u0440\u043D\u0443\u0442\u044C \u0441\u0435\u0441\u0441\u0438\u044E \u0438\u0437 \u0430\u0440\u0445\u0438\u0432\u0430",
      "Unarchive {title}": "\u0412\u0435\u0440\u043D\u0443\u0442\u044C \u0438\u0437 \u0430\u0440\u0445\u0438\u0432\u0430 {title}",
      "Unpin session": "\u041E\u0442\u043A\u0440\u0435\u043F\u0438\u0442\u044C \u0441\u0435\u0441\u0441\u0438\u044E",
      "Pin session": "\u0417\u0430\u043A\u0440\u0435\u043F\u0438\u0442\u044C \u0441\u0435\u0441\u0441\u0438\u044E",
      "Unpin {title}": "\u041E\u0442\u043A\u0440\u0435\u043F\u0438\u0442\u044C {title}",
      "Pin {title}": "\u0417\u0430\u043A\u0440\u0435\u043F\u0438\u0442\u044C {title}",
      "Archive session": "\u0410\u0440\u0445\u0438\u0432\u0438\u0440\u043E\u0432\u0430\u0442\u044C \u0441\u0435\u0441\u0441\u0438\u044E",
      "Archive {title}": "\u0410\u0440\u0445\u0438\u0432\u0438\u0440\u043E\u0432\u0430\u0442\u044C {title}",
      "Expand Workspaces": "\u0420\u0430\u0437\u0432\u0435\u0440\u043D\u0443\u0442\u044C Workspaces",
      Open: "\u041E\u0442\u043A\u0440\u044B\u0442\u044C",
      Rename: "\u041F\u0435\u0440\u0435\u0438\u043C\u0435\u043D\u043E\u0432\u0430\u0442\u044C",
      "Rename session": "\u041F\u0435\u0440\u0435\u0438\u043C\u0435\u043D\u043E\u0432\u0430\u0442\u044C \u0441\u0435\u0441\u0441\u0438\u044E",
      "Rename workspace": "\u041F\u0435\u0440\u0435\u0438\u043C\u0435\u043D\u043E\u0432\u0430\u0442\u044C \u0440\u0430\u0431\u043E\u0447\u0443\u044E \u043E\u0431\u043B\u0430\u0441\u0442\u044C",
      Delete: "\u0423\u0434\u0430\u043B\u0438\u0442\u044C",
      "Save name": "\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u0438\u043C\u044F",
      Cancel: "\u041E\u0442\u043C\u0435\u043D\u0430",
      "Session name": "\u0418\u043C\u044F \u0441\u0435\u0441\u0441\u0438\u0438",
      "Workspace name": "\u0418\u043C\u044F \u0440\u0430\u0431\u043E\u0447\u0435\u0439 \u043E\u0431\u043B\u0430\u0441\u0442\u0438",
      "Unsupported local Workspaces action": "\u041B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0435 \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0435 Workspaces \u043D\u0435 \u043F\u043E\u0434\u0434\u0435\u0440\u0436\u0438\u0432\u0430\u0435\u0442\u0441\u044F \u0442\u0435\u043A\u0443\u0449\u0438\u043C DSH host",
      "Rename failed": "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0435\u0440\u0435\u0438\u043C\u0435\u043D\u043E\u0432\u0430\u0442\u044C",
      "Action menu": "\u041C\u0435\u043D\u044E \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0439",
      Retry: "\u041F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u044C",
      Question: "\u0412\u043E\u043F\u0440\u043E\u0441",
      "The session asked a question without structured details.": "\u0421\u0435\u0441\u0441\u0438\u044F \u0437\u0430\u0434\u0430\u043B\u0430 \u0432\u043E\u043F\u0440\u043E\u0441 \u0431\u0435\u0437 \u0441\u0442\u0440\u0443\u043A\u0442\u0443\u0440\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u044B\u0445 \u0434\u0435\u0442\u0430\u043B\u0435\u0439.",
      "Your answer": "\u0412\u0430\u0448 \u043E\u0442\u0432\u0435\u0442",
      "Answer to {question}": "\u041E\u0442\u0432\u0435\u0442 \u043D\u0430 {question}",
      "Submit answer": "\u041E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u044C \u043E\u0442\u0432\u0435\u0442",
      "Remote answers may require owner verification on this PC.": "\u0423\u0434\u0430\u043B\u0451\u043D\u043D\u044B\u0435 \u043E\u0442\u0432\u0435\u0442\u044B \u043C\u043E\u0433\u0443\u0442 \u0442\u0440\u0435\u0431\u043E\u0432\u0430\u0442\u044C \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A.",
      You: "\u0412\u044B",
      Assistant: "\u0410\u0441\u0441\u0438\u0441\u0442\u0435\u043D\u0442",
      "Loading history\u2026": "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430 \u0438\u0441\u0442\u043E\u0440\u0438\u0438\u2026",
      "Load earlier history": "\u0417\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044C \u0431\u043E\u043B\u0435\u0435 \u0440\u0430\u043D\u043D\u044E\u044E \u0438\u0441\u0442\u043E\u0440\u0438\u044E",
      "Loading earlier history\u2026": "\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430 \u0431\u043E\u043B\u0435\u0435 \u0440\u0430\u043D\u043D\u0435\u0439 \u0438\u0441\u0442\u043E\u0440\u0438\u0438\u2026",
      "Last known": "\u041F\u043E\u0441\u043B\u0435\u0434\u043D\u0435\u0435 \u0438\u0437\u0432\u0435\u0441\u0442\u043D\u043E\u0435",
      "No events in this session yet.": "\u0412 \u044D\u0442\u043E\u0439 \u0441\u0435\u0441\u0441\u0438\u0438 \u043F\u043E\u043A\u0430 \u043D\u0435\u0442 \u0441\u043E\u0431\u044B\u0442\u0438\u0439.",
      "Owner verification: {error}": "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430: {error}",
      "Message the remote session": "\u041D\u0430\u043F\u0438\u0441\u0430\u0442\u044C \u0432 \u0443\u0434\u0430\u043B\u0451\u043D\u043D\u0443\u044E \u0441\u0435\u0441\u0441\u0438\u044E",
      "Offline \u2014 history is read-only": "\u041E\u0444\u043B\u0430\u0439\u043D \u2014 \u0438\u0441\u0442\u043E\u0440\u0438\u044F \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0447\u0442\u0435\u043D\u0438\u044F",
      "This session cannot accept messages": "\u042D\u0442\u0430 \u0441\u0435\u0441\u0441\u0438\u044F \u043D\u0435 \u043F\u0440\u0438\u043D\u0438\u043C\u0430\u0435\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F",
      Send: "\u041E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u044C",
      "Workspace: {title}": "\u0420\u0430\u0431\u043E\u0447\u0430\u044F \u043E\u0431\u043B\u0430\u0441\u0442\u044C: {title}",
      unassigned: "\u043D\u0435 \u043D\u0430\u0437\u043D\u0430\u0447\u0435\u043D\u0430",
      Environment: "\u041E\u043A\u0440\u0443\u0436\u0435\u043D\u0438\u0435",
      Subagents: "\u0421\u0443\u0431\u0430\u0433\u0435\u043D\u0442\u044B",
      "Waiting for you": "\u041E\u0436\u0438\u0434\u0430\u0435\u0442 \u0432\u0430\u0441",
      None: "\u041D\u0435\u0442",
      "No subagents": "\u041D\u0435\u0442 \u0441\u0443\u0431\u0430\u0433\u0435\u043D\u0442\u043E\u0432",
      "Approval needed: {tool}": "\u0422\u0440\u0435\u0431\u0443\u0435\u0442\u0441\u044F \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435: {tool}",
      Allow: "\u0420\u0430\u0437\u0440\u0435\u0448\u0438\u0442\u044C",
      Deny: "\u0417\u0430\u043F\u0440\u0435\u0442\u0438\u0442\u044C",
      "Decided as the local owner UI on this PC.": "\u0420\u0435\u0448\u0435\u043D\u0438\u0435 \u043F\u0440\u0438\u043D\u044F\u0442\u043E \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u043C \u0438\u043D\u0442\u0435\u0440\u0444\u0435\u0439\u0441\u043E\u043C \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A.",
      "Opens this PC\u2019s loopback owner page for user verification.": "\u041E\u0442\u043A\u0440\u043E\u0435\u0442 loopback-\u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A \u0434\u043B\u044F \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044F.",
      "Return to conversation": "\u0412\u0435\u0440\u043D\u0443\u0442\u044C\u0441\u044F \u043A \u0440\u0430\u0437\u0433\u043E\u0432\u043E\u0440\u0443",
      "Return to previous session": "\u0412\u0435\u0440\u043D\u0443\u0442\u044C\u0441\u044F \u043A \u043F\u0440\u0435\u0434\u044B\u0434\u0443\u0449\u0435\u0439 \u0441\u0435\u0441\u0441\u0438\u0438",
      "Remote session": "\u0423\u0434\u0430\u043B\u0451\u043D\u043D\u0430\u044F \u0441\u0435\u0441\u0441\u0438\u044F",
      "{node} is offline \u2014 showing the last loaded history as read-only. Sending and decisions are disabled. Drafts are preserved and not auto-sent. Select Retry to reconnect.": "{node} \u043E\u0444\u043B\u0430\u0439\u043D \u2014 \u043F\u043E\u043A\u0430\u0437\u0430\u043D\u0430 \u043F\u043E\u0441\u043B\u0435\u0434\u043D\u044F\u044F \u0437\u0430\u0433\u0440\u0443\u0436\u0435\u043D\u043D\u0430\u044F \u0438\u0441\u0442\u043E\u0440\u0438\u044F \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0447\u0442\u0435\u043D\u0438\u044F. \u041E\u0442\u043F\u0440\u0430\u0432\u043A\u0430 \u0438 \u0440\u0435\u0448\u0435\u043D\u0438\u044F \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u044B. \u0427\u0435\u0440\u043D\u043E\u0432\u0438\u043A\u0438 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u044B \u0438 \u043D\u0435 \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u044F\u044E\u0442\u0441\u044F \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438. \u041D\u0430\u0436\u043C\u0438\u0442\u0435 \xAB\u041F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u044C\xBB, \u0447\u0442\u043E\u0431\u044B \u043F\u0435\u0440\u0435\u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F.",
      "Waiting for owner verification ({label}) in the system browser.": "\u041E\u0436\u0438\u0434\u0430\u043D\u0438\u0435 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 ({label}) \u0432 \u0441\u0438\u0441\u0442\u0435\u043C\u043D\u043E\u043C \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0435.",
      "Open owner verification page": "\u041E\u0442\u043A\u0440\u044B\u0442\u044C \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430",
      ". The decision applies only after the waiting PC confirms it.": ". \u0420\u0435\u0448\u0435\u043D\u0438\u0435 \u043F\u0440\u0438\u043C\u0435\u043D\u0438\u0442\u0441\u044F \u0442\u043E\u043B\u044C\u043A\u043E \u043F\u043E\u0441\u043B\u0435 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u043E\u0436\u0438\u0434\u0430\u044E\u0449\u0438\u043C \u041F\u041A.",
      "Select a remote session in Workspaces.": "\u0412\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u0443\u0434\u0430\u043B\u0451\u043D\u043D\u0443\u044E \u0441\u0435\u0441\u0441\u0438\u044E \u0432 Workspaces.",
      "Remote session history": "\u0418\u0441\u0442\u043E\u0440\u0438\u044F \u0443\u0434\u0430\u043B\u0451\u043D\u043D\u043E\u0439 \u0441\u0435\u0441\u0441\u0438\u0438",
      "Session panel": "\u041F\u0430\u043D\u0435\u043B\u044C \u0441\u0435\u0441\u0441\u0438\u0438",
      Stop: "\u041E\u0441\u0442\u0430\u043D\u043E\u0432\u0438\u0442\u044C",
      "Stop accepted.": "\u041E\u0441\u0442\u0430\u043D\u043E\u0432\u043A\u0430 \u043F\u0440\u0438\u043D\u044F\u0442\u0430.",
      "Stop refused{detail}": "\u041E\u0441\u0442\u0430\u043D\u043E\u0432\u043A\u0430 \u043E\u0442\u043A\u043B\u043E\u043D\u0435\u043D\u0430{detail}",
      "Stop outcome unknown; retry reuses this request id{detail}": "\u0420\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442 \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043A\u0438 \u043D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u0435\u043D; \u043F\u043E\u0432\u0442\u043E\u0440 \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0435\u0442 \u044D\u0442\u043E\u0442 \u0436\u0435 request id{detail}",
      "Stop outcome unknown; retry reuses this request id: {message}": "\u0420\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442 \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043A\u0438 \u043D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u0435\u043D; \u043F\u043E\u0432\u0442\u043E\u0440 \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0435\u0442 \u044D\u0442\u043E\u0442 \u0436\u0435 request id: {message}",
      "Send refused{detail}": "\u041E\u0442\u043F\u0440\u0430\u0432\u043A\u0430 \u043E\u0442\u043A\u043B\u043E\u043D\u0435\u043D\u0430{detail}",
      "Send outcome unknown; retry reuses this request id{detail}": "\u0420\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442 \u043E\u0442\u043F\u0440\u0430\u0432\u043A\u0438 \u043D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u0435\u043D; \u043F\u043E\u0432\u0442\u043E\u0440 \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0435\u0442 \u044D\u0442\u043E\u0442 \u0436\u0435 request id{detail}",
      "Send {outcome}{detail}": "\u041E\u0442\u043F\u0440\u0430\u0432\u043A\u0430: {outcome}{detail}",
      "Send outcome unknown; retry reuses this request id: {message}": "\u0420\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442 \u043E\u0442\u043F\u0440\u0430\u0432\u043A\u0438 \u043D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u0435\u043D; \u043F\u043E\u0432\u0442\u043E\u0440 \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0435\u0442 \u044D\u0442\u043E\u0442 \u0436\u0435 request id: {message}",
      "No enrolled owner device on this PC; enroll one in Remote agents settings.": "\u041D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A \u043D\u0435\u0442 \u0437\u0430\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u043E\u0433\u043E \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430; \u0434\u043E\u0431\u0430\u0432\u044C\u0442\u0435 \u0435\u0433\u043E \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 \xAB\u0423\u0434\u0430\u043B\u0451\u043D\u043D\u044B\u0435 \u0430\u0433\u0435\u043D\u0442\u044B\xBB.",
      "No enrolled owner device on this PC": "\u041D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A \u043D\u0435\u0442 \u0437\u0430\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u043E\u0433\u043E \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430",
      "system browser is not available": "\u0441\u0438\u0441\u0442\u0435\u043C\u043D\u044B\u0439 \u0431\u0440\u0430\u0443\u0437\u0435\u0440 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D",
      "the system browser could not open the owner verification page": "\u0441\u0438\u0441\u0442\u0435\u043C\u043D\u044B\u0439 \u0431\u0440\u0430\u0443\u0437\u0435\u0440 \u043D\u0435 \u0441\u043C\u043E\u0433 \u043E\u0442\u043A\u0440\u044B\u0442\u044C \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0443 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430",
      "owner verification returned no proof": "\u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 \u043D\u0435 \u0432\u0435\u0440\u043D\u0443\u043B\u043E proof",
      "decision failed": "\u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0440\u0438\u043D\u044F\u0442\u044C \u0440\u0435\u0448\u0435\u043D\u0438\u0435",
      "session address no longer matches the selected PC, profile or instance": "\u0430\u0434\u0440\u0435\u0441 \u0441\u0435\u0441\u0441\u0438\u0438 \u0431\u043E\u043B\u044C\u0448\u0435 \u043D\u0435 \u0441\u043E\u043E\u0442\u0432\u0435\u0442\u0441\u0442\u0432\u0443\u0435\u0442 \u0432\u044B\u0431\u0440\u0430\u043D\u043D\u043E\u043C\u0443 \u041F\u041A, \u043F\u0440\u043E\u0444\u0438\u043B\u044E \u0438\u043B\u0438 \u044D\u043A\u0437\u0435\u043C\u043F\u043B\u044F\u0440\u0443",
      "read failed": "\u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0440\u043E\u0447\u0438\u0442\u0430\u0442\u044C",
      "send failed": "\u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u044C",
      "stop failed": "\u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u0438\u0442\u044C",
      tool: "\u0438\u043D\u0441\u0442\u0440\u0443\u043C\u0435\u043D\u0442",
      "Needs approval": "\u041D\u0443\u0436\u043D\u043E \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435",
      "Remote agents": "\u0423\u0434\u0430\u043B\u0451\u043D\u043D\u044B\u0435 \u0430\u0433\u0435\u043D\u0442\u044B",
      "Paired PCs elect a leader and expose their real workspaces and sessions inside Workspaces. Remote actions require an owner device verified by this PC's loopback owner page.": "\u0421\u043F\u0430\u0440\u0435\u043D\u043D\u044B\u0435 \u041F\u041A \u0432\u044B\u0431\u0438\u0440\u0430\u044E\u0442 \u043B\u0438\u0434\u0435\u0440\u0430 \u0438 \u043F\u043E\u043A\u0430\u0437\u044B\u0432\u0430\u044E\u0442 \u0441\u0432\u043E\u0438 \u0440\u0435\u0430\u043B\u044C\u043D\u044B\u0435 \u0440\u0430\u0431\u043E\u0447\u0438\u0435 \u043E\u0431\u043B\u0430\u0441\u0442\u0438 \u0438 \u0441\u0435\u0441\u0441\u0438\u0438 \u0432\u043D\u0443\u0442\u0440\u0438 Workspaces. \u0414\u043B\u044F \u0443\u0434\u0430\u043B\u0451\u043D\u043D\u044B\u0445 \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0439 \u043D\u0443\u0436\u043D\u043E \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430, \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0451\u043D\u043D\u043E\u0435 loopback-\u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0435\u0439 \u044D\u0442\u043E\u0433\u043E \u041F\u041A.",
      "Working\u2026": "\u0412\u044B\u043F\u043E\u043B\u043D\u044F\u0435\u0442\u0441\u044F\u2026",
      "This PC": "\u042D\u0442\u043E\u0442 \u041F\u041A",
      "Activation:": "\u0410\u043A\u0442\u0438\u0432\u0430\u0446\u0438\u044F:",
      "Node:": "\u0423\u0437\u0435\u043B:",
      "Role:": "\u0420\u043E\u043B\u044C:",
      "Leader:": "\u041B\u0438\u0434\u0435\u0440:",
      "Cluster:": "\u041A\u043B\u0430\u0441\u0442\u0435\u0440:",
      "Fingerprint:": "\u041E\u0442\u043F\u0435\u0447\u0430\u0442\u043E\u043A:",
      "not configured": "\u043D\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u043E",
      "Loopback owner page:": "Loopback-\u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0430 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430:",
      "Owner verification unavailable: {code} \u2014 {message}": "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E: {code} \u2014 {message}",
      "Disable cluster setup": "\u041E\u0442\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0443 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430",
      "Reset local trust": "\u0421\u0431\u0440\u043E\u0441\u0438\u0442\u044C \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0435 \u0434\u043E\u0432\u0435\u0440\u0438\u0435",
      "Workspaces integration": "\u0418\u043D\u0442\u0435\u0433\u0440\u0430\u0446\u0438\u044F \u0441 Workspaces",
      "Shows remote PCs, their real workspaces and sessions, and Local workspaces in a plugin-owned Workspaces region. Off by default while local Workspaces parity is being verified; disabling it returns the native Workspaces region immediately.": "\u041F\u043E\u043A\u0430\u0437\u044B\u0432\u0430\u0435\u0442 \u0443\u0434\u0430\u043B\u0451\u043D\u043D\u044B\u0435 \u041F\u041A, \u0438\u0445 \u0440\u0435\u0430\u043B\u044C\u043D\u044B\u0435 \u0440\u0430\u0431\u043E\u0447\u0438\u0435 \u043E\u0431\u043B\u0430\u0441\u0442\u0438 \u0438 \u0441\u0435\u0441\u0441\u0438\u0438, \u0430 \u0442\u0430\u043A\u0436\u0435 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0435 \u0440\u0430\u0431\u043E\u0447\u0438\u0435 \u043E\u0431\u043B\u0430\u0441\u0442\u0438 \u0432 \u0441\u043E\u0431\u0441\u0442\u0432\u0435\u043D\u043D\u043E\u043C \u0440\u0435\u0433\u0438\u043E\u043D\u0435 Workspaces. \u041F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E \u0432\u044B\u043A\u043B\u044E\u0447\u0435\u043D\u043E, \u043F\u043E\u043A\u0430 \u043F\u0440\u043E\u0432\u0435\u0440\u044F\u0435\u0442\u0441\u044F \u043F\u0430\u0440\u0438\u0442\u0435\u0442 \u0441 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u043C\u0438 Workspaces; \u043E\u0442\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u0441\u0440\u0430\u0437\u0443 \u0432\u043E\u0437\u0432\u0440\u0430\u0449\u0430\u0435\u0442 \u0441\u0442\u0430\u043D\u0434\u0430\u0440\u0442\u043D\u044B\u0439 \u0440\u0435\u0433\u0438\u043E\u043D Workspaces.",
      "Enable Workspaces integration (experimental)": "\u0412\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u0438\u043D\u0442\u0435\u0433\u0440\u0430\u0446\u0438\u044E \u0441 Workspaces (\u044D\u043A\u0441\u043F\u0435\u0440\u0438\u043C\u0435\u043D\u0442\u0430\u043B\u044C\u043D\u043E)",
      "Owner devices": "\u0423\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430",
      "The private key stays in the platform authenticator or hardware security key. Only the public key and credential metadata are stored.": "\u0417\u0430\u043A\u0440\u044B\u0442\u044B\u0439 \u043A\u043B\u044E\u0447 \u043E\u0441\u0442\u0430\u0451\u0442\u0441\u044F \u0432 \u043F\u043B\u0430\u0442\u0444\u043E\u0440\u043C\u0435\u043D\u043D\u043E\u043C \u0430\u0443\u0442\u0435\u043D\u0442\u0438\u0444\u0438\u043A\u0430\u0442\u043E\u0440\u0435 \u0438\u043B\u0438 \u0430\u043F\u043F\u0430\u0440\u0430\u0442\u043D\u043E\u043C \u043A\u043B\u044E\u0447\u0435. \u0425\u0440\u0430\u043D\u044F\u0442\u0441\u044F \u0442\u043E\u043B\u044C\u043A\u043E \u043E\u0442\u043A\u0440\u044B\u0442\u044B\u0439 \u043A\u043B\u044E\u0447 \u0438 \u043C\u0435\u0442\u0430\u0434\u0430\u043D\u043D\u044B\u0435 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445.",
      "No owner device is enrolled on this cluster.": "\u0412 \u044D\u0442\u043E\u043C \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0435 \u043D\u0435\u0442 \u0437\u0430\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u044B\u0445 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430.",
      "preferred signer \xB7 ": "\u043F\u0440\u0435\u0434\u043F\u043E\u0447\u0442\u0438\u0442\u0435\u043B\u044C\u043D\u044B\u0439 \u043F\u043E\u0434\u043F\u0438\u0441\u0430\u043D\u0442 \xB7 ",
      "added {time}": "\u0434\u043E\u0431\u0430\u0432\u043B\u0435\u043D\u043E {time}",
      "Use for signing": "\u0418\u0441\u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u044C \u0434\u043B\u044F \u043F\u043E\u0434\u043F\u0438\u0441\u0438",
      Revoke: "\u041E\u0442\u043E\u0437\u0432\u0430\u0442\u044C",
      "The last owner device cannot be removed through this surface": "\u041F\u043E\u0441\u043B\u0435\u0434\u043D\u0435\u0435 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 \u043D\u0435\u043B\u044C\u0437\u044F \u0443\u0434\u0430\u043B\u0438\u0442\u044C \u0447\u0435\u0440\u0435\u0437 \u044D\u0442\u043E\u0442 \u0438\u043D\u0442\u0435\u0440\u0444\u0435\u0439\u0441",
      "Owner device label (optional)": "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 (\u043D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u043E)",
      "Owner device label": "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430",
      "This PC role": "\u0420\u043E\u043B\u044C \u044D\u0442\u043E\u0433\u043E \u041F\u041A",
      Participant: "\u0423\u0447\u0430\u0441\u0442\u043D\u0438\u043A",
      Worker: "\u0418\u0441\u043F\u043E\u043B\u043D\u0438\u0442\u0435\u043B\u044C",
      "Participant and worker": "\u0423\u0447\u0430\u0441\u0442\u043D\u0438\u043A \u0438 \u0438\u0441\u043F\u043E\u043B\u043D\u0438\u0442\u0435\u043B\u044C",
      "Paired only": "\u0422\u043E\u043B\u044C\u043A\u043E \u0441\u043F\u0430\u0440\u0435\u043D",
      "Role for {node}": "\u0420\u043E\u043B\u044C \u0434\u043B\u044F {node}",
      "Change role": "\u0418\u0437\u043C\u0435\u043D\u0438\u0442\u044C \u0440\u043E\u043B\u044C",
      "Configure cluster with this owner device": "\u041D\u0430\u0441\u0442\u0440\u043E\u0438\u0442\u044C \u043A\u043B\u0430\u0441\u0442\u0435\u0440 \u0441 \u044D\u0442\u0438\u043C \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E\u043C \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430",
      "Configure as an additional member": "\u041D\u0430\u0441\u0442\u0440\u043E\u0438\u0442\u044C \u043A\u0430\u043A \u0434\u043E\u043F\u043E\u043B\u043D\u0438\u0442\u0435\u043B\u044C\u043D\u043E\u0433\u043E \u0443\u0447\u0430\u0441\u0442\u043D\u0438\u043A\u0430",
      "Move section up": "\u041F\u0435\u0440\u0435\u043C\u0435\u0441\u0442\u0438\u0442\u044C \u0441\u0435\u043A\u0446\u0438\u044E \u0432\u0432\u0435\u0440\u0445",
      "Move section down": "\u041F\u0435\u0440\u0435\u043C\u0435\u0441\u0442\u0438\u0442\u044C \u0441\u0435\u043A\u0446\u0438\u044E \u0432\u043D\u0438\u0437",
      "Matching code: {code}. Enter it on the trusted PC, confirm it there, then click Join PC again.": "\u041A\u043E\u0434 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F: {code}. \u0412\u0432\u0435\u0434\u0438\u0442\u0435 \u0435\u0433\u043E \u043D\u0430 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u043E\u043C \u041F\u041A, \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u0435 \u0442\u0430\u043C, \u0437\u0430\u0442\u0435\u043C \u0441\u043D\u043E\u0432\u0430 \u043D\u0430\u0436\u043C\u0438\u0442\u0435 \xAB\u041F\u0440\u0438\u0441\u043E\u0435\u0434\u0438\u043D\u0438\u0442\u044C\u0441\u044F \u043A \u041F\u041A\xBB.",
      "This PC joined the cluster as an additional member. Owner trust comes from the replicated cluster.": "\u042D\u0442\u043E\u0442 \u041F\u041A \u043F\u0440\u0438\u0441\u043E\u0435\u0434\u0438\u043D\u0438\u043B\u0441\u044F \u043A \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0443 \u043A\u0430\u043A \u0434\u043E\u043F\u043E\u043B\u043D\u0438\u0442\u0435\u043B\u044C\u043D\u044B\u0439 \u0443\u0447\u0430\u0441\u0442\u043D\u0438\u043A. \u0414\u043E\u0432\u0435\u0440\u0438\u0435 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0435\u0432 \u043F\u043E\u043B\u0443\u0447\u0435\u043D\u043E \u0438\u0437 \u0440\u0435\u043F\u043B\u0438\u0446\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u043E\u0433\u043E \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430.",
      "Enroll owner device": "\u0417\u0430\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u043E\u0432\u0430\u0442\u044C \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430",
      "Owner trust is configured but no trusted owner device is available on this PC.": "\u0414\u043E\u0432\u0435\u0440\u0438\u0435 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0435\u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u043E, \u043D\u043E \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A \u043D\u0435\u0442 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u043E\u0433\u043E \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430.",
      Pairing: "\u0421\u043E\u043F\u0440\u044F\u0436\u0435\u043D\u0438\u0435",
      "Create pairing invitation": "\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u0435 \u0434\u043B\u044F \u0441\u043E\u043F\u0440\u044F\u0436\u0435\u043D\u0438\u044F",
      "Share the invitation JSON with the joining PC.": "\u041F\u0435\u0440\u0435\u0434\u0430\u0439\u0442\u0435 JSON \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u044F \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0430\u0435\u043C\u043E\u043C\u0443 \u041F\u041A.",
      "Pairing invitation JSON": "JSON \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u044F \u0434\u043B\u044F \u0441\u043E\u043F\u0440\u044F\u0436\u0435\u043D\u0438\u044F",
      "Joining PC {node} \xB7 invitation {id}": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0430\u0435\u043C\u044B\u0439 \u041F\u041A {node} \xB7 \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u0435 {id}",
      "code {code}": "\u043A\u043E\u0434 {code}",
      "Confirmation code for {node}": "\u041A\u043E\u0434 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0434\u043B\u044F {node}",
      "Matching code": "\u0421\u043E\u0432\u043F\u0430\u0434\u0430\u044E\u0449\u0438\u0439 \u043A\u043E\u0434",
      "Confirm matching code": "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u044C \u0441\u043E\u0432\u043F\u0430\u0434\u0430\u044E\u0449\u0438\u0439 \u043A\u043E\u0434",
      "Discovered PCs": "\u041D\u0430\u0439\u0434\u0435\u043D\u043D\u044B\u0435 \u041F\u041A",
      "No unpaired PCs discovered on the LAN. Discovery only offers candidates and never enrolls them.": "\u0412 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438 \u043D\u0435\u0442 \u043D\u0435\u0441\u043F\u0430\u0440\u0435\u043D\u043D\u044B\u0445 \u041F\u041A. \u041E\u0431\u043D\u0430\u0440\u0443\u0436\u0435\u043D\u0438\u0435 \u0442\u043E\u043B\u044C\u043A\u043E \u043F\u0440\u0435\u0434\u043B\u0430\u0433\u0430\u0435\u0442 \u043A\u0430\u043D\u0434\u0438\u0434\u0430\u0442\u043E\u0432 \u0438 \u043D\u0435 \u0434\u043E\u0431\u0430\u0432\u043B\u044F\u0435\u0442 \u0438\u0445 \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438.",
      "last seen {time}": "\u043F\u043E\u0441\u043B\u0435\u0434\u043D\u0438\u0439 \u0440\u0430\u0437 \u0432\u0438\u0434\u0435\u043D {time}",
      "Configure this PC before creating a pairing invitation.": "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u0442\u0435 \u044D\u0442\u043E\u0442 \u041F\u041A \u043F\u0435\u0440\u0435\u0434 \u0441\u043E\u0437\u0434\u0430\u043D\u0438\u0435\u043C \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u044F \u0434\u043B\u044F \u0441\u043E\u043F\u0440\u044F\u0436\u0435\u043D\u0438\u044F.",
      "Join another PC": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F \u043A \u0434\u0440\u0443\u0433\u043E\u043C\u0443 \u041F\u041A",
      "Paste an invitation from a trusted PC and enter the matching code.": "\u0412\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u0435 \u043E\u0442 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u043E\u0433\u043E \u041F\u041A \u0438 \u0432\u0432\u0435\u0434\u0438\u0442\u0435 \u0441\u043E\u0432\u043F\u0430\u0434\u0430\u044E\u0449\u0438\u0439 \u043A\u043E\u0434.",
      "Invitation JSON to join": "JSON \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u044F \u0434\u043B\u044F \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u044F",
      "Invitation JSON": "JSON \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u044F",
      "Inviting PC node id": "ID \u0443\u0437\u043B\u0430 \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0430\u044E\u0449\u0435\u0433\u043E \u041F\u041A",
      "Invitation id": "ID \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u044F",
      "Joining code": "\u041A\u043E\u0434 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u044F",
      "Join PC": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u041F\u041A",
      "Trusted PCs": "\u0414\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0435 \u041F\u041A",
      "No paired PCs yet.": "\u0421\u043F\u0430\u0440\u0435\u043D\u043D\u044B\u0445 \u041F\u041A \u043F\u043E\u043A\u0430 \u043D\u0435\u0442.",
      "Local first-owner reset limit": "\u041E\u0433\u0440\u0430\u043D\u0438\u0447\u0435\u043D\u0438\u0435 \u0441\u0431\u0440\u043E\u0441\u0430 \u043F\u0435\u0440\u0432\u043E\u0433\u043E \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430",
      "Losing every trusted owner device has no remote recovery. Reset each voter locally and bootstrap again, or restore a verified pre-loss backup.": "\u041F\u0440\u0438 \u043F\u043E\u0442\u0435\u0440\u0435 \u0432\u0441\u0435\u0445 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0445 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 \u0443\u0434\u0430\u043B\u0451\u043D\u043D\u043E\u0435 \u0432\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u0435 \u043D\u0435\u0432\u043E\u0437\u043C\u043E\u0436\u043D\u043E. \u0421\u0431\u0440\u043E\u0441\u044C\u0442\u0435 \u043A\u0430\u0436\u0434\u043E\u0433\u043E \u0438\u0437\u0431\u0438\u0440\u0430\u0442\u0435\u043B\u044F \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E \u0438 \u0432\u044B\u043F\u043E\u043B\u043D\u0438\u0442\u0435 \u043D\u0430\u0447\u0430\u043B\u044C\u043D\u0443\u044E \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0443 \u0437\u0430\u043D\u043E\u0432\u043E \u0438\u043B\u0438 \u0432\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u0438\u0442\u0435 \u043F\u0440\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u0443\u044E \u0440\u0435\u0437\u0435\u0440\u0432\u043D\u0443\u044E \u043A\u043E\u043F\u0438\u044E.",
      "No trusted owner device is available to prove this action": "\u041D\u0435\u0442 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u043E\u0433\u043E \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 \u0434\u043B\u044F \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u044D\u0442\u043E\u0433\u043E \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u044F",
      "registration returned no credential": "\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0430\u0446\u0438\u044F \u043D\u0435 \u0432\u0435\u0440\u043D\u0443\u043B\u0430 \u0443\u0447\u0451\u0442\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435",
      "Cluster configured with owner device {id}.": "\u041A\u043B\u0430\u0441\u0442\u0435\u0440 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D \u0441 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E\u043C \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 {id}.",
      "Owner device {id} added.": "\u0423\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 {id} \u0434\u043E\u0431\u0430\u0432\u043B\u0435\u043D\u043E.",
      "Revoke owner device {label}?": "\u0423\u0434\u0430\u043B\u0438\u0442\u044C \u043A\u043B\u044E\u0447 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F {label}?",
      "Owner device removed.": "\u041A\u043B\u044E\u0447 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0443\u0434\u0430\u043B\u0451\u043D.",
      "Pairing invitation created. Share it with the joining PC.": "\u041F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u0435 \u0434\u043B\u044F \u0441\u043E\u043F\u0440\u044F\u0436\u0435\u043D\u0438\u044F \u0441\u043E\u0437\u0434\u0430\u043D\u043E. \u041F\u0435\u0440\u0435\u0434\u0430\u0439\u0442\u0435 \u0435\u0433\u043E \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0430\u0435\u043C\u043E\u043C\u0443 \u041F\u041A.",
      "Enter the code shown on the joining PC": "\u0412\u0432\u0435\u0434\u0438\u0442\u0435 \u043A\u043E\u0434, \u043F\u043E\u043A\u0430\u0437\u0430\u043D\u043D\u044B\u0439 \u043D\u0430 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0430\u0435\u043C\u043E\u043C \u041F\u041A",
      "Pairing confirmation recorded.": "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u0441\u043E\u043F\u0440\u044F\u0436\u0435\u043D\u0438\u044F \u0437\u0430\u043F\u0438\u0441\u0430\u043D\u043E.",
      "Deny pairing request from {node}?": "\u041E\u0442\u043A\u043B\u043E\u043D\u0438\u0442\u044C \u0437\u0430\u043F\u0440\u043E\u0441 \u043D\u0430 \u0441\u043E\u043F\u0440\u044F\u0436\u0435\u043D\u0438\u0435 \u043E\u0442 {node}?",
      "Pairing request from {node} denied.": "\u0417\u0430\u043F\u0440\u043E\u0441 \u043D\u0430 \u0441\u043E\u043F\u0440\u044F\u0436\u0435\u043D\u0438\u0435 \u043E\u0442 {node} \u043E\u0442\u043A\u043B\u043E\u043D\u0451\u043D.",
      "Joined the trusted PC.": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u043A \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u043E\u043C\u0443 \u041F\u041A \u0432\u044B\u043F\u043E\u043B\u043D\u0435\u043D\u043E.",
      "Revoke paired PC {node}?": "\u041E\u0442\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u041F\u041A {node} \u043E\u0442 \u0441\u0435\u0442\u0438?",
      "Node {node} revoked.": "\u041F\u041A {node} \u043E\u0442\u043A\u043B\u044E\u0447\u0451\u043D \u043E\u0442 \u0441\u0435\u0442\u0438.",
      "Role for {node} is already {role}.": "\u0420\u043E\u043B\u044C \u0434\u043B\u044F {node} \u0443\u0436\u0435 {role}.",
      "Change role of {node} from {current} to {target}? The trusted nodes receive the change only after owner verification.": "\u0418\u0437\u043C\u0435\u043D\u0438\u0442\u044C \u0440\u043E\u043B\u044C {node} \u0441 {current} \u043D\u0430 {target}? \u0414\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0435 \u041F\u041A \u043F\u043E\u043B\u0443\u0447\u0430\u0442 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435 \u0442\u043E\u043B\u044C\u043A\u043E \u043F\u043E\u0441\u043B\u0435 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430.",
      "Role for {node} updated to {role}.": "\u0420\u043E\u043B\u044C \u0434\u043B\u044F {node} \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u0430 \u0434\u043E {role}.",
      "Disable cluster setup on this PC?": "\u041E\u0442\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0443 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430 \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A?",
      "Cluster setup disabled.": "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430 \u043E\u0442\u043A\u043B\u044E\u0447\u0435\u043D\u0430.",
      "Reset local cluster trust? This backs up local cluster files and requires fresh bootstrap.": "\u0421\u0431\u0440\u043E\u0441\u0438\u0442\u044C \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0435 \u0434\u043E\u0432\u0435\u0440\u0438\u0435 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430? \u041B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0435 \u0444\u0430\u0439\u043B\u044B \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430 \u0431\u0443\u0434\u0443\u0442 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u044B \u0432 \u0440\u0435\u0437\u0435\u0440\u0432\u043D\u0443\u044E \u043A\u043E\u043F\u0438\u044E, \u0430 \u0434\u043B\u044F \u043F\u0440\u043E\u0434\u043E\u043B\u0436\u0435\u043D\u0438\u044F \u043F\u043E\u0442\u0440\u0435\u0431\u0443\u0435\u0442\u0441\u044F \u043D\u043E\u0432\u0430\u044F \u043D\u0430\u0447\u0430\u043B\u044C\u043D\u0430\u044F \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430.",
      "Local cluster state reset. Configure again with a fresh owner device.": "\u041B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0435 \u0441\u043E\u0441\u0442\u043E\u044F\u043D\u0438\u0435 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430 \u0441\u0431\u0440\u043E\u0448\u0435\u043D\u043E. \u041D\u0430\u0441\u0442\u0440\u043E\u0439\u0442\u0435 \u043A\u043B\u0430\u0441\u0442\u0435\u0440 \u0437\u0430\u043D\u043E\u0432\u043E \u0441 \u043D\u043E\u0432\u044B\u043C \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E\u043C \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430.",
      "Create a cluster on this PC": "\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u043A\u043B\u0430\u0441\u0442\u0435\u0440 \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A",
      "Create the first cluster with this PC\u2019s owner device. Other PCs on this LAN can then find this PC and request to join from their own Settings page.": "\u0421\u043E\u0437\u0434\u0430\u0439\u0442\u0435 \u043F\u0435\u0440\u0432\u044B\u0439 \u043A\u043B\u0430\u0441\u0442\u0435\u0440 \u0441 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E\u043C \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 \u044D\u0442\u043E\u0433\u043E \u041F\u041A. \u041F\u043E\u0441\u043B\u0435 \u044D\u0442\u043E\u0433\u043E \u0434\u0440\u0443\u0433\u0438\u0435 \u041F\u041A \u0432 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438 \u0441\u043C\u043E\u0433\u0443\u0442 \u043D\u0430\u0439\u0442\u0438 \u044D\u0442\u043E\u0442 \u041F\u041A \u0438 \u0437\u0430\u043F\u0440\u043E\u0441\u0438\u0442\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u043D\u0430 \u0441\u0432\u043E\u0435\u0439 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A.",
      "Create cluster with this owner device": "\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u043A\u043B\u0430\u0441\u0442\u0435\u0440 \u0441 \u044D\u0442\u0438\u043C \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E\u043C \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430",
      "Join a cluster on this LAN": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F \u043A \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0443 \u0432 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438",
      "Find a trusted PC on this LAN. Discovery only lists join targets and never enrolls this PC or grants trust.": "\u041D\u0430\u0439\u0434\u0438\u0442\u0435 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0439 \u041F\u041A \u0432 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438. \u041E\u0431\u043D\u0430\u0440\u0443\u0436\u0435\u043D\u0438\u0435 \u0442\u043E\u043B\u044C\u043A\u043E \u043F\u043E\u043A\u0430\u0437\u044B\u0432\u0430\u0435\u0442 \u0446\u0435\u043B\u0438 \u0434\u043B\u044F \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u044F \u0438 \u043D\u0438\u043A\u043E\u0433\u0434\u0430 \u043D\u0435 \u0434\u043E\u0431\u0430\u0432\u043B\u044F\u0435\u0442 \u044D\u0442\u043E\u0442 \u041F\u041A \u0438 \u043D\u0435 \u0432\u044B\u0434\u0430\u0451\u0442 \u0434\u043E\u0432\u0435\u0440\u0438\u0435.",
      "Searching\u2026": "\u041F\u043E\u0438\u0441\u043A\u2026",
      "Find clusters on this LAN": "\u041D\u0430\u0439\u0442\u0438 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u044B \u0432 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438",
      "Stop searching": "\u041E\u0441\u0442\u0430\u043D\u043E\u0432\u0438\u0442\u044C \u043F\u043E\u0438\u0441\u043A",
      "Looking for clusters on this LAN\u2026": "\u041F\u043E\u0438\u0441\u043A \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u043E\u0432 \u0432 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438\u2026",
      "No joinable cluster found on this LAN yet.": "\u0412 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438 \u043F\u043E\u043A\u0430 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D \u043A\u043B\u0430\u0441\u0442\u0435\u0440 \u0434\u043B\u044F \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u044F.",
      "Request to join {pc}": "\u0417\u0430\u043F\u0440\u043E\u0441\u0438\u0442\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u043A {pc}",
      "Request to join": "\u0417\u0430\u043F\u0440\u043E\u0441\u0438\u0442\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435",
      "Joining PC {pc}": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u043A \u041F\u041A {pc}",
      "Matching code on this PC:": "\u0421\u043E\u0432\u043F\u0430\u0434\u0430\u044E\u0449\u0438\u0439 \u043A\u043E\u0434 \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A:",
      "Compare this code with the trusted PC, then confirm it on both PCs.": "\u0421\u0440\u0430\u0432\u043D\u0438\u0442\u0435 \u044D\u0442\u043E\u0442 \u043A\u043E\u0434 \u0441 \u043A\u043E\u0434\u043E\u043C \u043D\u0430 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u043E\u043C \u041F\u041A \u0438 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u0435 \u0435\u0433\u043E \u043D\u0430 \u043E\u0431\u043E\u0438\u0445 \u041F\u041A.",
      "Confirm this code": "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u044C \u044D\u0442\u043E\u0442 \u043A\u043E\u0434",
      "Waiting for approval on the trusted PC\u2026": "\u041E\u0436\u0438\u0434\u0430\u043D\u0438\u0435 \u043E\u0434\u043E\u0431\u0440\u0435\u043D\u0438\u044F \u043D\u0430 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u043E\u043C \u041F\u041A\u2026",
      "Cluster parameters received. Syncing membership and owner trust\u2026": "\u041F\u0430\u0440\u0430\u043C\u0435\u0442\u0440\u044B \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430 \u043F\u043E\u043B\u0443\u0447\u0435\u043D\u044B. \u0421\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0430\u0446\u0438\u044F \u0441\u043E\u0441\u0442\u0430\u0432\u0430 \u0438 \u0434\u043E\u0432\u0435\u0440\u0438\u044F \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0435\u0432\u2026",
      "The trusted PC denied this join request.": "\u0414\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0439 \u041F\u041A \u043E\u0442\u043A\u043B\u043E\u043D\u0438\u043B \u044D\u0442\u043E\u0442 \u0437\u0430\u043F\u0440\u043E\u0441 \u043D\u0430 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435.",
      "Find clusters and retry": "\u041D\u0430\u0439\u0442\u0438 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u044B \u0438 \u043F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u044C",
      "The join request expired. Start a new request.": "\u0417\u0430\u043F\u0440\u043E\u0441 \u043D\u0430 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u0438\u0441\u0442\u0451\u043A. \u041D\u0430\u0447\u043D\u0438\u0442\u0435 \u043D\u043E\u0432\u044B\u0439 \u0437\u0430\u043F\u0440\u043E\u0441.",
      "Join failed: {message}": "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F: {message}",
      "unknown error": "\u043D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043D\u0430\u044F \u043E\u0448\u0438\u0431\u043A\u0430",
      "Looking for clusters on this LAN. Only discovered join targets are listed; discovery grants no trust.": "\u041F\u043E\u0438\u0441\u043A \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u043E\u0432 \u0432 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438. \u041F\u043E\u043A\u0430\u0437\u0430\u043D\u044B \u0442\u043E\u043B\u044C\u043A\u043E \u043D\u0430\u0439\u0434\u0435\u043D\u043D\u044B\u0435 \u0446\u0435\u043B\u0438 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u044F; \u043E\u0431\u043D\u0430\u0440\u0443\u0436\u0435\u043D\u0438\u0435 \u043D\u0435 \u0432\u044B\u0434\u0430\u0451\u0442 \u0434\u043E\u0432\u0435\u0440\u0438\u0435.",
      "Join request sent. Compare and confirm the matching code on this PC.": "\u0417\u0430\u043F\u0440\u043E\u0441 \u043D\u0430 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D. \u0421\u0440\u0430\u0432\u043D\u0438\u0442\u0435 \u0438 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u0435 \u0441\u043E\u0432\u043F\u0430\u0434\u0430\u044E\u0449\u0438\u0439 \u043A\u043E\u0434 \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A.",
      "Code confirmed. Waiting for approval on the trusted PC.": "\u041A\u043E\u0434 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0451\u043D. \u041E\u0436\u0438\u0434\u0430\u043D\u0438\u0435 \u043E\u0434\u043E\u0431\u0440\u0435\u043D\u0438\u044F \u043D\u0430 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u043E\u043C \u041F\u041A.",
      "Discovery restarted. Choose the trusted PC and request to join again.": "\u041F\u043E\u0438\u0441\u043A \u043F\u0435\u0440\u0435\u0437\u0430\u043F\u0443\u0449\u0435\u043D. \u0412\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0439 \u041F\u041A \u0438 \u0441\u043D\u043E\u0432\u0430 \u0437\u0430\u043F\u0440\u043E\u0441\u0438\u0442\u0435 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435.",
      "Join request canceled.": "\u0417\u0430\u043F\u0440\u043E\u0441 \u043D\u0430 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u043E\u0442\u043C\u0435\u043D\u0451\u043D.",
      "The matching code is not available yet": "\u0421\u043E\u0432\u043F\u0430\u0434\u0430\u044E\u0449\u0438\u0439 \u043A\u043E\u0434 \u043F\u043E\u043A\u0430 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D",
      "PC {node} approved and added as a worker.": "\u041F\u041A {node} \u043E\u0434\u043E\u0431\u0440\u0435\u043D \u0438 \u0434\u043E\u0431\u0430\u0432\u043B\u0435\u043D \u043A\u0430\u043A \u0438\u0441\u043F\u043E\u043B\u043D\u0438\u0442\u0435\u043B\u044C.",
      "Creating the cluster above enrolls this PC as the first owner device.": "\u0421\u043E\u0437\u0434\u0430\u043D\u0438\u0435 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430 \u0432\u044B\u0448\u0435 \u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u0443\u0435\u0442 \u044D\u0442\u043E\u0442 \u041F\u041A \u043A\u0430\u043A \u043F\u0435\u0440\u0432\u043E\u0435 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430.",
      "Join requests": "\u0417\u0430\u043F\u0440\u043E\u0441\u044B \u043D\u0430 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435",
      "Other PCs on this LAN can find this PC under Settings \u2192 Remote agents \u2192 Join a cluster. Approve a pending request after checking the matching code shown on both PCs.": "\u0414\u0440\u0443\u0433\u0438\u0435 \u041F\u041A \u0432 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438 \u043C\u043E\u0433\u0443\u0442 \u043D\u0430\u0439\u0442\u0438 \u044D\u0442\u043E\u0442 \u041F\u041A \u0432 \u0440\u0430\u0437\u0434\u0435\u043B\u0435 \xAB\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u2192 \u0423\u0434\u0430\u043B\u0451\u043D\u043D\u044B\u0435 \u0430\u0433\u0435\u043D\u0442\u044B \u2192 \u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F \u043A \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0443\xBB. \u041E\u0434\u043E\u0431\u0440\u044F\u0439\u0442\u0435 \u043E\u0436\u0438\u0434\u0430\u044E\u0449\u0438\u0439 \u0437\u0430\u043F\u0440\u043E\u0441 \u043F\u043E\u0441\u043B\u0435 \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 \u0441\u043E\u0432\u043F\u0430\u0434\u0430\u044E\u0449\u0435\u0433\u043E \u043A\u043E\u0434\u0430, \u043F\u043E\u043A\u0430\u0437\u0430\u043D\u043D\u043E\u0433\u043E \u043D\u0430 \u043E\u0431\u043E\u0438\u0445 \u041F\u041A.",
      "No PCs are waiting to join this cluster.": "\u041D\u0435\u0442 \u041F\u041A, \u043E\u0436\u0438\u0434\u0430\u044E\u0449\u0438\u0445 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u044F \u043A \u044D\u0442\u043E\u043C\u0443 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0443.",
      "Joining PC {node}": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0430\u0435\u043C\u044B\u0439 \u041F\u041A {node}",
      "Code confirmed on the joining PC": "\u041A\u043E\u0434 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0451\u043D \u043D\u0430 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0430\u0435\u043C\u043E\u043C \u041F\u041A",
      "Waiting for the joining PC to confirm the code": "\u041E\u0436\u0438\u0434\u0430\u043D\u0438\u0435 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u043A\u043E\u0434\u0430 \u043D\u0430 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0430\u0435\u043C\u043E\u043C \u041F\u041A",
      "Approve PC": "\u041E\u0434\u043E\u0431\u0440\u0438\u0442\u044C \u041F\u041A",
      "PC {node} admission is awaiting cluster quorum confirmation.": "\u041F\u0440\u0438\u043D\u044F\u0442\u0438\u0435 \u041F\u041A {node} \u043E\u0436\u0438\u0434\u0430\u0435\u0442 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u043A\u0432\u043E\u0440\u0443\u043C\u0430 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430.",
      "Advanced: manual pairing invitation": "\u0414\u043E\u043F\u043E\u043B\u043D\u0438\u0442\u0435\u043B\u044C\u043D\u043E: \u0440\u0443\u0447\u043D\u043E\u0435 \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u0435 \u0434\u043B\u044F \u0441\u043E\u043F\u0440\u044F\u0436\u0435\u043D\u0438\u044F",
      "Fallback only: configure as an additional member without using LAN discovery.": "\u0422\u043E\u043B\u044C\u043A\u043E \u0437\u0430\u043F\u0430\u0441\u043D\u043E\u0439 \u0432\u0430\u0440\u0438\u0430\u043D\u0442: \u043D\u0430\u0441\u0442\u0440\u043E\u0438\u0442\u044C \u043A\u0430\u043A \u0434\u043E\u043F\u043E\u043B\u043D\u0438\u0442\u0435\u043B\u044C\u043D\u043E\u0433\u043E \u0443\u0447\u0430\u0441\u0442\u043D\u0438\u043A\u0430 \u0431\u0435\u0437 \u043E\u0431\u043D\u0430\u0440\u0443\u0436\u0435\u043D\u0438\u044F \u0432 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438.",
      "This PC joined the cluster.": "\u042D\u0442\u043E\u0442 \u041F\u041A \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u043B\u0441\u044F \u043A \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0443.",
      "This PC was revoked from the cluster.": "\u042D\u0442\u043E\u0442 \u041F\u041A \u0431\u044B\u043B \u043E\u0442\u043E\u0437\u0432\u0430\u043D \u0438\u0437 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430.",
      "Retry join": "\u041F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435",
      "Retrying join provisioning\u2026": "\u041F\u043E\u0432\u0442\u043E\u0440\u043D\u043E\u0435 \u043F\u043E\u043B\u0443\u0447\u0435\u043D\u0438\u0435 \u043F\u0430\u0440\u0430\u043C\u0435\u0442\u0440\u043E\u0432 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u044F\u2026",
      "Remote PC is offline; history is read-only. Reconnect to continue.": "\u0423\u0434\u0430\u043B\u0451\u043D\u043D\u044B\u0439 \u041F\u041A \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D; \u0438\u0441\u0442\u043E\u0440\u0438\u044F \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0447\u0442\u0435\u043D\u0438\u044F. \u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u0435\u0441\u044C, \u0447\u0442\u043E\u0431\u044B \u043F\u0440\u043E\u0434\u043E\u043B\u0436\u0438\u0442\u044C.",
      "Prompt text is required": "\u0412\u0432\u0435\u0434\u0438\u0442\u0435 \u0442\u0435\u043A\u0441\u0442 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F",
      "The owning PC does not advertise {capability} for this session.": "\u0423\u0434\u0430\u043B\u0451\u043D\u043D\u044B\u0439 \u041F\u041A \u043D\u0435 \u043F\u043E\u0434\u0434\u0435\u0440\u0436\u0438\u0432\u0430\u0435\u0442 {capability} \u0434\u043B\u044F \u044D\u0442\u043E\u0439 \u0441\u0435\u0441\u0441\u0438\u0438.",
      "Cloud workspace on {pc}: {workspace}": "\u041E\u0431\u043B\u0430\u0447\u043D\u0430\u044F \u0440\u0430\u0431\u043E\u0447\u0430\u044F \u043E\u0431\u043B\u0430\u0441\u0442\u044C \u043D\u0430 {pc}: {workspace}",
      "Remote workspace {workspace} on {pc}": "\u0423\u0434\u0430\u043B\u0451\u043D\u043D\u0430\u044F \u0440\u0430\u0431\u043E\u0447\u0430\u044F \u043E\u0431\u043B\u0430\u0441\u0442\u044C {workspace} \u043D\u0430 {pc}",
      "Reorder {label} with Alt+Arrow Up or Down": "\u041F\u0435\u0440\u0435\u043C\u0435\u0441\u0442\u0438\u0442\u044C {label} \u0441\u043E\u0447\u0435\u0442\u0430\u043D\u0438\u0435\u043C Alt+\u0421\u0442\u0440\u0435\u043B\u043A\u0430 \u0432\u0432\u0435\u0440\u0445 \u0438\u043B\u0438 \u0432\u043D\u0438\u0437",
      "Native Workspaces adapter is incompatible with this DSH version; local Workspaces remain available.": "\u041D\u0430\u0442\u0438\u0432\u043D\u044B\u0439 \u0430\u0434\u0430\u043F\u0442\u0435\u0440 Workspaces \u043D\u0435\u0441\u043E\u0432\u043C\u0435\u0441\u0442\u0438\u043C \u0441 \u044D\u0442\u043E\u0439 \u0432\u0435\u0440\u0441\u0438\u0435\u0439 DSH; \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0435 Workspaces \u043E\u0441\u0442\u0430\u044E\u0442\u0441\u044F \u0434\u043E\u0441\u0442\u0443\u043F\u043D\u044B.",
      "Native Workspaces adapter failed to register; local Workspaces remain available.": "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0437\u0430\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u043E\u0432\u0430\u0442\u044C \u043D\u0430\u0442\u0438\u0432\u043D\u044B\u0439 \u0430\u0434\u0430\u043F\u0442\u0435\u0440 Workspaces; \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0435 Workspaces \u043E\u0441\u0442\u0430\u044E\u0442\u0441\u044F \u0434\u043E\u0441\u0442\u0443\u043F\u043D\u044B.",
      "Native Workspaces adapter: {state}": "\u041D\u0430\u0442\u0438\u0432\u043D\u044B\u0439 \u0430\u0434\u0430\u043F\u0442\u0435\u0440 Workspaces: {state}",
      "Cloud workspace on {pc}: {workspace} (offline last contact {time})": "\u041E\u0431\u043B\u0430\u0447\u043D\u0430\u044F \u0440\u0430\u0431\u043E\u0447\u0430\u044F \u043E\u0431\u043B\u0430\u0441\u0442\u044C \u043D\u0430 {pc}: {workspace} (\u043E\u0444\u043B\u0430\u0439\u043D, \u043F\u043E\u0441\u043B\u0435\u0434\u043D\u0438\u0439 \u043A\u043E\u043D\u0442\u0430\u043A\u0442 {time})",
      Overview: "\u041E\u0431\u0437\u043E\u0440",
      Computers: "\u041A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440\u044B",
      "Keys and access": "\u041A\u043B\u044E\u0447\u0438 \u0438 \u0434\u043E\u0441\u0442\u0443\u043F",
      PC: "\u041F\u041A",
      PCs: "\u041F\u041A",
      "Local PC": "\u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0439",
      "Keeps network trust and takes part in leader election.": "\u0425\u0440\u0430\u043D\u0438\u0442 \u0434\u043E\u0432\u0435\u0440\u0438\u0435 \u0441\u0435\u0442\u0438 \u0438 \u0443\u0447\u0430\u0441\u0442\u0432\u0443\u0435\u0442 \u0432 \u0432\u044B\u0431\u043E\u0440\u0435 \u043B\u0438\u0434\u0435\u0440\u0430.",
      "Runs sessions and shares its Workspaces.": "\u0417\u0430\u043F\u0443\u0441\u043A\u0430\u0435\u0442 \u0441\u0435\u0441\u0441\u0438\u0438 \u0438 \u043E\u0442\u0434\u0430\u0451\u0442 \u0441\u0432\u043E\u0438 Workspaces.",
      "Keeps network trust and runs sessions.": "\u0425\u0440\u0430\u043D\u0438\u0442 \u0434\u043E\u0432\u0435\u0440\u0438\u0435 \u0441\u0435\u0442\u0438 \u0438 \u0432\u044B\u043F\u043E\u043B\u043D\u044F\u0435\u0442 \u0437\u0430\u0434\u0430\u0447\u0438.",
      "Your personal network of computers. Connect a second PC to work with its sessions and files without switching computers.": "\u0412\u0430\u0448\u0430 \u043B\u0438\u0447\u043D\u0430\u044F \u0441\u0435\u0442\u044C \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440\u043E\u0432. \u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u0435 \u0432\u0442\u043E\u0440\u043E\u0439 \u041F\u041A, \u0447\u0442\u043E\u0431\u044B \u0440\u0430\u0431\u043E\u0442\u0430\u0442\u044C \u0441 \u0435\u0433\u043E \u0441\u0435\u0441\u0441\u0438\u044F\u043C\u0438 \u0438 \u0444\u0430\u0439\u043B\u0430\u043C\u0438, \u043D\u0435 \u043F\u0435\u0440\u0435\u043A\u043B\u044E\u0447\u0430\u044F \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440.",
      "Network is running": "\u0421\u0435\u0442\u044C \u0440\u0430\u0431\u043E\u0442\u0430\u0435\u0442",
      "Network is not set up": "\u0421\u0435\u0442\u044C \u043D\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u0430",
      "Network setup": "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430 \u0441\u0435\u0442\u0438",
      "Network ready": "\u0421\u0435\u0442\u044C \u0433\u043E\u0442\u043E\u0432\u0430",
      "One step left": "\u041E\u0441\u0442\u0430\u043B\u0441\u044F \u043E\u0434\u0438\u043D \u0448\u0430\u0433",
      "Network has {count} PCs": "\u0412 \u0441\u0435\u0442\u0438 {count} \u041F\u041A",
      "Your network is already created on this PC. Connect a second computer to use its sessions and Workspaces here.": "\u0421\u0435\u0442\u044C \u0443\u0436\u0435 \u0441\u043E\u0437\u0434\u0430\u043D\u0430 \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A. \u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u0435 \u0432\u0442\u043E\u0440\u043E\u0439 \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440, \u0447\u0442\u043E\u0431\u044B \u0440\u0430\u0431\u043E\u0442\u0430\u0442\u044C \u0441 \u0435\u0433\u043E \u0441\u0435\u0441\u0441\u0438\u044F\u043C\u0438 \u0438 Workspaces.",
      "Open sessions and Workspaces of other PCs without switching computers.": "\u041E\u0442\u043A\u0440\u044B\u0432\u0430\u0439\u0442\u0435 \u0441\u0435\u0441\u0441\u0438\u0438 \u0438 Workspaces \u0434\u0440\u0443\u0433\u0438\u0445 \u041F\u041A, \u043D\u0435 \u043F\u0435\u0440\u0435\u043A\u043B\u044E\u0447\u0430\u044F \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440.",
      "Network created on this PC": "\u0421\u0435\u0442\u044C \u0441\u043E\u0437\u0434\u0430\u043D\u0430 \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A",
      "Confirmation key added": "\u041A\u043B\u044E\u0447 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0434\u043E\u0431\u0430\u0432\u043B\u0435\u043D",
      "Connect a second PC": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u0435 \u0432\u0442\u043E\u0440\u043E\u0439 \u041F\u041A",
      "Add confirmation key": "\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u043A\u043B\u044E\u0447 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F",
      "Connect PC": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u041F\u041A",
      "Connect another PC": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u0435\u0449\u0451 \u043E\u0434\u0438\u043D \u041F\u041A",
      "Show paired PCs in Workspaces": "\u041F\u043E\u043A\u0430\u0437\u044B\u0432\u0430\u0442\u044C \u0441\u0432\u044F\u0437\u0430\u043D\u043D\u044B\u0435 \u041F\u041A \u0432 Workspaces",
      "Paired PCs and their workspaces appear in the sidebar above your local workspaces. The local tree stays unchanged.": "\u0421\u0432\u044F\u0437\u0430\u043D\u043D\u044B\u0435 \u041F\u041A \u0438 \u0438\u0445 Workspaces \u043F\u043E\u044F\u0432\u044F\u0442\u0441\u044F \u0432 \u0431\u043E\u043A\u043E\u0432\u043E\u0439 \u043F\u0430\u043D\u0435\u043B\u0438 \u043D\u0430\u0434 \u0432\u0430\u0448\u0438\u043C\u0438. \u041B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0435 \u0434\u0435\u0440\u0435\u0432\u043E \u043E\u0441\u0442\u0430\u043D\u0435\u0442\u0441\u044F \u043F\u0440\u0435\u0436\u043D\u0438\u043C.",
      "Action confirmation": "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0439",
      "Confirmation keys approve connecting and disconnecting PCs, role changes and other owner actions.": "\u041A\u043B\u044E\u0447\u0438 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0430\u044E\u0442 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u0438 \u043E\u0442\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u041F\u041A, \u0441\u043C\u0435\u043D\u0443 \u0440\u043E\u043B\u0435\u0439 \u0438 \u0434\u0440\u0443\u0433\u0438\u0435 \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u044F \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430.",
      "Manage keys": "\u0423\u043F\u0440\u0430\u0432\u043B\u044F\u0442\u044C \u043A\u043B\u044E\u0447\u0430\u043C\u0438",
      "Create a new network": "\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u043D\u043E\u0432\u0443\u044E \u0441\u0435\u0442\u044C",
      "Create the first network on this PC. Other PCs on this LAN can find it and ask to join from their own Settings page.": "\u0421\u043E\u0437\u0434\u0430\u0439\u0442\u0435 \u043F\u0435\u0440\u0432\u0443\u044E \u0441\u0435\u0442\u044C \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A. \u0414\u0440\u0443\u0433\u0438\u0435 \u041F\u041A \u0432 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438 \u0441\u043C\u043E\u0433\u0443\u0442 \u043D\u0430\u0439\u0442\u0438 \u0435\u0451 \u0438 \u0437\u0430\u043F\u0440\u043E\u0441\u0438\u0442\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u043D\u0430 \u0441\u0432\u043E\u0435\u0439 \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A.",
      "Key name (optional)": "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u043A\u043B\u044E\u0447\u0430 (\u043D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u043E)",
      "Key name": "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u043A\u043B\u044E\u0447\u0430",
      "For example, Windows Hello on this PC": "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440, Windows Hello \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A",
      "For example, YubiKey 5": "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440, YubiKey 5",
      "Role of this PC": "\u0420\u043E\u043B\u044C \u044D\u0442\u043E\u0433\u043E \u041F\u041A",
      "Create network with confirmation key": "\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u0441\u0435\u0442\u044C \u0441 \u043A\u043B\u044E\u0447\u043E\u043C \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F",
      "A browser page will open to confirm the action with Windows Hello or a hardware key.": "\u041E\u0442\u043A\u0440\u043E\u0435\u0442\u0441\u044F \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0430 \u0432 \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0435 \u0434\u043B\u044F \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u044F \u0447\u0435\u0440\u0435\u0437 Windows Hello \u0438\u043B\u0438 \u0430\u043F\u043F\u0430\u0440\u0430\u0442\u043D\u044B\u0439 \u043A\u043B\u044E\u0447.",
      "Join a network": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F \u043A \u0441\u0435\u0442\u0438",
      "Connect this PC to a network": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u044D\u0442\u043E\u0442 \u041F\u041A \u043A \u0441\u0435\u0442\u0438",
      "Find a trusted PC on this LAN and ask to join. Files and sessions stay on this PC.": "\u041D\u0430\u0439\u0434\u0438\u0442\u0435 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0439 \u041F\u041A \u0432 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438 \u0438 \u0437\u0430\u043F\u0440\u043E\u0441\u0438\u0442\u0435 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435. \u0424\u0430\u0439\u043B\u044B \u0438 \u0441\u0435\u0441\u0441\u0438\u0438 \u043E\u0441\u0442\u0430\u043D\u0443\u0442\u0441\u044F \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A.",
      "Connect this PC": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u044D\u0442\u043E\u0442 \u041F\u041A",
      "Network created with a confirmation key.": "\u0421\u0435\u0442\u044C \u0441\u043E\u0437\u0434\u0430\u043D\u0430. \u041A\u043B\u044E\u0447 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0434\u043E\u0431\u0430\u0432\u043B\u0435\u043D.",
      "Confirmation key added.": "\u041A\u043B\u044E\u0447 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0434\u043E\u0431\u0430\u0432\u043B\u0435\u043D.",
      "PC approved and added to the network.": "\u041F\u041A \u043E\u0434\u043E\u0431\u0440\u0435\u043D \u0438 \u0434\u043E\u0431\u0430\u0432\u043B\u0435\u043D \u0432 \u0441\u0435\u0442\u044C.",
      "Confirmation key removed.": "\u041A\u043B\u044E\u0447 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u0443\u0434\u0430\u043B\u0451\u043D.",
      "Remote agents sections": "\u0420\u0430\u0437\u0434\u0435\u043B\u044B \u0443\u0434\u0430\u043B\u0451\u043D\u043D\u044B\u0445 \u0430\u0433\u0435\u043D\u0442\u043E\u0432",
      "Computers in the network": "\u041A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440\u044B \u0432 \u0441\u0435\u0442\u0438",
      "These PCs are on your network. Their roles decide what each PC does.": "\u041F\u041A \u0432 \u0432\u0430\u0448\u0435\u0439 \u0441\u0435\u0442\u0438. \u0420\u043E\u043B\u044C \u043E\u043F\u0440\u0435\u0434\u0435\u043B\u044F\u0435\u0442, \u0447\u0442\u043E \u0434\u0435\u043B\u0430\u0435\u0442 \u043A\u0430\u0436\u0434\u044B\u0439 \u041F\u041A.",
      Leader: "\u041B\u0438\u0434\u0435\u0440",
      "Join request": "\u0417\u0430\u043F\u0440\u043E\u0441 \u043D\u0430 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435",
      "New PC": "\u041D\u043E\u0432\u044B\u0439 \u041F\u041A",
      "Unnamed PC": "\u041F\u041A \u0431\u0435\u0437 \u0438\u043C\u0435\u043D\u0438",
      Disconnect: "\u041E\u0442\u043A\u043B\u044E\u0447\u0438\u0442\u044C",
      "What should this PC do on the network? The change is confirmed by a confirmation key.": "\u0427\u0442\u043E \u044D\u0442\u043E\u0442 \u041F\u041A \u0434\u0435\u043B\u0430\u0435\u0442 \u0432 \u0441\u0435\u0442\u0438? \u0418\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0430\u0435\u0442\u0441\u044F \u043A\u043B\u044E\u0447\u043E\u043C \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F.",
      Save: "\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C",
      "Only this PC so far": "\u041F\u043E\u043A\u0430 \u0442\u043E\u043B\u044C\u043A\u043E \u044D\u0442\u043E\u0442 \u041F\u041A",
      "Connect a second computer to work with its sessions and files.": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u0435 \u0432\u0442\u043E\u0440\u043E\u0439 \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440, \u0447\u0442\u043E\u0431\u044B \u0440\u0430\u0431\u043E\u0442\u0430\u0442\u044C \u0441 \u0435\u0433\u043E \u0441\u0435\u0441\u0441\u0438\u044F\u043C\u0438 \u0438 \u0444\u0430\u0439\u043B\u0430\u043C\u0438.",
      "Confirmation keys": "\u041A\u043B\u044E\u0447\u0438 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F",
      "Use them to confirm connecting and disconnecting PCs, role changes and other owner actions. The private key stays in Windows Hello or a hardware security key.": "\u0418\u043C\u0438 \u0432\u044B \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0430\u0435\u0442\u0435 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u0438 \u043E\u0442\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u041F\u041A, \u0441\u043C\u0435\u043D\u0443 \u0440\u043E\u043B\u0435\u0439 \u0438 \u0434\u0440\u0443\u0433\u0438\u0435 \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u044F \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430. \u0417\u0430\u043A\u0440\u044B\u0442\u044B\u0439 \u043A\u043B\u044E\u0447 \u043E\u0441\u0442\u0430\u0451\u0442\u0441\u044F \u0432 Windows Hello \u0438\u043B\u0438 \u043D\u0430 \u0430\u043F\u043F\u0430\u0440\u0430\u0442\u043D\u043E\u043C \u043A\u043B\u044E\u0447\u0435.",
      "Add key": "\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u043A\u043B\u044E\u0447",
      "No confirmation keys yet": "\u041A\u043B\u044E\u0447\u0435\u0439 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u043F\u043E\u043A\u0430 \u043D\u0435\u0442",
      "Unnamed key": "\u041A\u043B\u044E\u0447 \u0431\u0435\u0437 \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u044F",
      Primary: "\u041E\u0441\u043D\u043E\u0432\u043D\u043E\u0439",
      "Make primary": "\u0421\u0434\u0435\u043B\u0430\u0442\u044C \u043E\u0441\u043D\u043E\u0432\u043D\u044B\u043C",
      Remove: "\u0423\u0434\u0430\u043B\u0438\u0442\u044C",
      "If you lose every confirmation key, remote recovery is not possible. You will need to reset locally on each PC or restore a verified backup.": "\u0415\u0441\u043B\u0438 \u043F\u043E\u0442\u0435\u0440\u044F\u0442\u044C \u0432\u0441\u0435 \u043A\u043B\u044E\u0447\u0438 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F, \u0432\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u0438\u0442\u044C \u0434\u043E\u0441\u0442\u0443\u043F \u0443\u0434\u0430\u043B\u0451\u043D\u043D\u043E \u043D\u0435 \u043F\u043E\u043B\u0443\u0447\u0438\u0442\u0441\u044F. \u041F\u043E\u043D\u0430\u0434\u043E\u0431\u0438\u0442\u0441\u044F \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0439 \u0441\u0431\u0440\u043E\u0441 \u043D\u0430 \u043A\u0430\u0436\u0434\u043E\u043C \u041F\u041A \u0438\u043B\u0438 \u0432\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u0435 \u0438\u0437 \u0437\u0430\u0440\u0430\u043D\u0435\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D\u043D\u043E\u0439 \u043A\u043E\u043F\u0438\u0438.",
      Advanced: "\u0414\u043E\u043F\u043E\u043B\u043D\u0438\u0442\u0435\u043B\u044C\u043D\u043E",
      "Technical data, manual invitation and reset. You do not need this for everyday use.": "\u0422\u0435\u0445\u043D\u0438\u0447\u0435\u0441\u043A\u0438\u0435 \u0434\u0430\u043D\u043D\u044B\u0435, \u0440\u0443\u0447\u043D\u043E\u0435 \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u0435 \u0438 \u0441\u0431\u0440\u043E\u0441. \u0414\u043B\u044F \u043F\u043E\u0432\u0441\u0435\u0434\u043D\u0435\u0432\u043D\u043E\u0439 \u0440\u0430\u0431\u043E\u0442\u044B \u044D\u0442\u043E \u043D\u0435 \u043D\u0443\u0436\u043D\u043E.",
      "Technical data": "\u0422\u0435\u0445\u043D\u0438\u0447\u0435\u0441\u043A\u0438\u0435 \u0434\u0430\u043D\u043D\u044B\u0435",
      "This PC ID": "ID \u044D\u0442\u043E\u0433\u043E \u041F\u041A",
      "Cluster ID": "ID \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430",
      Fingerprint: "\u041E\u0442\u043F\u0435\u0447\u0430\u0442\u043E\u043A",
      "Confirmation page": "\u0421\u0442\u0440\u0430\u043D\u0438\u0446\u0430 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F",
      "Disconnecting and resetting": "\u041E\u0442\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u0438 \u0441\u0431\u0440\u043E\u0441",
      "Disable cluster setup on this PC": "\u041E\u0442\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0443 \u043A\u043B\u0430\u0441\u0442\u0435\u0440\u0430 \u043D\u0430 \u044D\u0442\u043E\u043C \u041F\u041A",
      "This PC leaves the network. Sessions and files stay in place.": "\u041F\u041A \u0432\u044B\u0439\u0434\u0435\u0442 \u0438\u0437 \u0441\u0435\u0442\u0438. \u0421\u0435\u0441\u0441\u0438\u0438 \u0438 \u0444\u0430\u0439\u043B\u044B \u043E\u0441\u0442\u0430\u043D\u0443\u0442\u0441\u044F \u043D\u0430 \u043C\u0435\u0441\u0442\u0435.",
      "You will need to create the network and add keys again.": "\u041F\u043E\u043D\u0430\u0434\u043E\u0431\u0438\u0442\u0441\u044F \u0437\u0430\u043D\u043E\u0432\u043E \u0441\u043E\u0437\u0434\u0430\u0442\u044C \u0441\u0435\u0442\u044C \u0438 \u0434\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u043A\u043B\u044E\u0447\u0438.",
      "Connect a new PC": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u043D\u043E\u0432\u044B\u0439 \u041F\u041A",
      "Four short steps. The code and confirmation protect your network from unknown PCs.": "\u0427\u0435\u0442\u044B\u0440\u0435 \u043A\u043E\u0440\u043E\u0442\u043A\u0438\u0445 \u0448\u0430\u0433\u0430. \u041A\u043E\u0434 \u0438 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u0437\u0430\u0449\u0438\u0449\u0430\u044E\u0442 \u0441\u0435\u0442\u044C \u043E\u0442 \u0447\u0443\u0436\u043E\u0433\u043E \u041F\u041A.",
      "Connection steps": "\u0428\u0430\u0433\u0438 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u044F",
      "Open settings on it": "\u041E\u0442\u043A\u0440\u043E\u0439\u0442\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u043D\u0430 \u043D\u0451\u043C",
      "Check code": "\u0421\u0432\u0435\u0440\u044C\u0442\u0435 \u043A\u043E\u0434",
      "It must match": "\u041E\u043D \u0434\u043E\u043B\u0436\u0435\u043D \u0441\u043E\u0432\u043F\u0430\u0434\u0430\u0442\u044C",
      Confirmation: "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435",
      "Windows Hello or key": "Windows Hello \u0438\u043B\u0438 \u043A\u043B\u044E\u0447",
      "PC is on your network": "\u041F\u041A \u0432 \u0432\u0430\u0448\u0435\u0439 \u0441\u0435\u0442\u0438",
      "Already on the network": "\u0423\u0436\u0435 \u0432 \u0441\u0435\u0442\u0438",
      "Will join the network": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0430\u0435\u0442\u0441\u044F \u043A \u0441\u0435\u0442\u0438",
      "Open settings on the new PC": "\u041E\u0442\u043A\u0440\u043E\u0439\u0442\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438 \u043D\u0430 \u043D\u043E\u0432\u043E\u043C \u041F\u041A",
      "On the new PC open the same section and click \u201CConnect this PC\u201D. Then choose this computer in the list.": "\u041D\u0430 \u043D\u043E\u0432\u043E\u043C \u041F\u041A \u043E\u0442\u043A\u0440\u043E\u0439\u0442\u0435 \u0442\u043E\u0442 \u0436\u0435 \u0440\u0430\u0437\u0434\u0435\u043B \u0438 \u043D\u0430\u0436\u043C\u0438\u0442\u0435 \xAB\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u044D\u0442\u043E\u0442 \u041F\u041A\xBB. \u0417\u0430\u0442\u0435\u043C \u0432\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u0432 \u0441\u043F\u0438\u0441\u043A\u0435 \u044D\u0442\u043E\u0442 \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440.",
      Settings: "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0438",
      "I have opened it on the new PC": "\u042F \u043E\u0442\u043A\u0440\u044B\u043B \u043D\u0430 \u043D\u043E\u0432\u043E\u043C \u041F\u041A",
      "Check the code on both PCs": "\u0421\u0432\u0435\u0440\u044C\u0442\u0435 \u043A\u043E\u0434 \u043D\u0430 \u0434\u0432\u0443\u0445 \u041F\u041A",
      "The new PC shows the same code. Confirm only if all digits match.": "\u041D\u0430 \u043D\u043E\u0432\u043E\u043C \u041F\u041A \u043F\u043E\u043A\u0430\u0437\u0430\u043D \u0442\u0430\u043A\u043E\u0439 \u0436\u0435 \u043A\u043E\u0434. \u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0430\u0439\u0442\u0435, \u0442\u043E\u043B\u044C\u043A\u043E \u0435\u0441\u043B\u0438 \u0432\u0441\u0435 \u0446\u0438\u0444\u0440\u044B \u0441\u043E\u0432\u043F\u0430\u0434\u0430\u044E\u0442.",
      "The trusted PC shows the same code. Confirm only if all digits match.": "\u041D\u0430 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u043E\u043C \u041F\u041A \u043F\u043E\u043A\u0430\u0437\u0430\u043D \u0442\u0430\u043A\u043E\u0439 \u0436\u0435 \u043A\u043E\u0434. \u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0430\u0439\u0442\u0435, \u0442\u043E\u043B\u044C\u043A\u043E \u0435\u0441\u043B\u0438 \u0432\u0441\u0435 \u0446\u0438\u0444\u0440\u044B \u0441\u043E\u0432\u043F\u0430\u0434\u0430\u044E\u0442.",
      "Confirmation code: {code}": "\u041A\u043E\u0434 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F: {code}",
      "Waiting for a join request from the new PC\u2026": "\u041E\u0436\u0438\u0434\u0430\u0435\u043C \u0437\u0430\u043F\u0440\u043E\u0441 \u043E\u0442 \u043D\u043E\u0432\u043E\u0433\u043E \u041F\u041A\u2026",
      "Waiting for the matching code\u2026": "\u041E\u0436\u0438\u0434\u0430\u0435\u043C \u043A\u043E\u0434 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F\u2026",
      "The code was confirmed on the new PC.": "\u041A\u043E\u0434 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0451\u043D \u043D\u0430 \u043D\u043E\u0432\u043E\u043C \u041F\u041A.",
      "Waiting for the new PC to confirm the code.": "\u041E\u0436\u0438\u0434\u0430\u0435\u043C \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u043A\u043E\u0434\u0430 \u043D\u0430 \u043D\u043E\u0432\u043E\u043C \u041F\u041A.",
      "The code is valid for 10 minutes. If the code differs on the new PC, go back.": "\u041A\u043E\u0434 \u0434\u0435\u0439\u0441\u0442\u0432\u0443\u0435\u0442 10 \u043C\u0438\u043D\u0443\u0442. \u0415\u0441\u043B\u0438 \u043D\u0430 \u043D\u043E\u0432\u043E\u043C \u041F\u041A \u0434\u0440\u0443\u0433\u043E\u0439 \u043A\u043E\u0434, \u0432\u0435\u0440\u043D\u0438\u0442\u0435\u0441\u044C \u043D\u0430 \u0448\u0430\u0433 \u043D\u0430\u0437\u0430\u0434.",
      Back: "\u041D\u0430\u0437\u0430\u0434",
      "Code matches": "\u041A\u043E\u0434 \u0441\u043E\u0432\u043F\u0430\u0434\u0430\u0435\u0442",
      "Confirm that it is you": "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u0435, \u0447\u0442\u043E \u044D\u0442\u043E \u0432\u044B",
      "A browser page will open. Confirm with Windows Hello or a hardware key so nobody else can connect a PC to your network.": "\u041E\u0442\u043A\u0440\u043E\u0435\u0442\u0441\u044F \u0441\u0442\u0440\u0430\u043D\u0438\u0446\u0430 \u0432\u043B\u0430\u0434\u0435\u043B\u044C\u0446\u0430 \u0432 \u0431\u0440\u0430\u0443\u0437\u0435\u0440\u0435. \u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u0435 \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0435 \u0447\u0435\u0440\u0435\u0437 Windows Hello \u0438\u043B\u0438 \u0430\u043F\u043F\u0430\u0440\u0430\u0442\u043D\u044B\u0439 \u043A\u043B\u044E\u0447 \u2014 \u0442\u0430\u043A \u043D\u0438\u043A\u0442\u043E \u0447\u0443\u0436\u043E\u0439 \u043D\u0435 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442 \u041F\u041A \u043A \u0432\u0430\u0448\u0435\u0439 \u0441\u0435\u0442\u0438.",
      "Primary confirmation key": "\u041E\u0441\u043D\u043E\u0432\u043D\u043E\u0439 \u043A\u043B\u044E\u0447 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F",
      "Confirmation key": "\u041A\u043B\u044E\u0447 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F",
      "Confirm with a key": "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u044C \u043A\u043B\u044E\u0447\u043E\u043C",
      "PC connected": "\u041F\u041A \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0451\u043D",
      "The new PC is now on your network. Its workspaces and sessions are already available in Workspaces.": "\u041D\u043E\u0432\u044B\u0439 \u041F\u041A \u0442\u0435\u043F\u0435\u0440\u044C \u0432 \u0432\u0430\u0448\u0435\u0439 \u0441\u0435\u0442\u0438. \u0415\u0433\u043E Workspaces \u0438 \u0441\u0435\u0441\u0441\u0438\u0438 \u0443\u0436\u0435 \u0434\u043E\u0441\u0442\u0443\u043F\u043D\u044B.",
      "Go to Computers": "\u041A \u0441\u043F\u0438\u0441\u043A\u0443 \u043A\u043E\u043C\u043F\u044C\u044E\u0442\u0435\u0440\u043E\u0432",
      "Find a trusted PC on this LAN and ask to join. Discovery only lists PCs and does not grant trust by itself.": "\u041D\u0430\u0439\u0434\u0438\u0442\u0435 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0439 \u041F\u041A \u0432 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438 \u0438 \u0437\u0430\u043F\u0440\u043E\u0441\u0438\u0442\u0435 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435. \u041E\u0431\u043D\u0430\u0440\u0443\u0436\u0435\u043D\u0438\u0435 \u0442\u043E\u043B\u044C\u043A\u043E \u043F\u043E\u043A\u0430\u0437\u044B\u0432\u0430\u0435\u0442 \u041F\u041A \u0438 \u0441\u0430\u043C\u043E \u043F\u043E \u0441\u0435\u0431\u0435 \u043D\u0435 \u0432\u044B\u0434\u0430\u0451\u0442 \u0434\u043E\u0432\u0435\u0440\u0438\u0435.",
      "Choose a trusted PC": "\u0412\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0439 \u041F\u041A",
      "It must be on the same local network and already set up.": "\u041E\u043D \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0432 \u0442\u043E\u0439 \u0436\u0435 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438 \u0438 \u0443\u0436\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D.",
      "Trusted PC on this LAN": "\u0414\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0439 \u041F\u041A \u0432 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438",
      Connect: "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F",
      "No joinable network found yet": "\u041F\u043E\u043A\u0430 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u043E \u0441\u0435\u0442\u0435\u0439 \u0434\u043B\u044F \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u044F",
      "Make sure the trusted PC is on and on the same network.": "\u0423\u0431\u0435\u0434\u0438\u0442\u0435\u0441\u044C, \u0447\u0442\u043E \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0439 \u041F\u041A \u0432\u043A\u043B\u044E\u0447\u0451\u043D \u0438 \u043D\u0430\u0445\u043E\u0434\u0438\u0442\u0441\u044F \u0432 \u0442\u043E\u0439 \u0436\u0435 \u0441\u0435\u0442\u0438.",
      "Search again": "\u0418\u0441\u043A\u0430\u0442\u044C \u0441\u043D\u043E\u0432\u0430",
      "Trusted PC": "\u0414\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0439 \u041F\u041A",
      "Find on this LAN": "\u041D\u0430\u0439\u0442\u0438 \u0432 \u043B\u043E\u043A\u0430\u043B\u044C\u043D\u043E\u0439 \u0441\u0435\u0442\u0438",
      Approval: "\u041E\u0434\u043E\u0431\u0440\u0435\u043D\u0438\u0435",
      "On the trusted PC": "\u041D\u0430 \u0434\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u043E\u043C \u041F\u041A",
      "Preparing the matching code\u2026": "\u041F\u043E\u0434\u0433\u043E\u0442\u043E\u0432\u043A\u0430 \u043A\u043E\u0434\u0430 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F\u2026",
      "Waiting for approval": "\u041E\u0436\u0438\u0434\u0430\u043D\u0438\u0435 \u043E\u0434\u043E\u0431\u0440\u0435\u043D\u0438\u044F",
      "Waiting for approval on {pc}\u2026": "\u041E\u0436\u0438\u0434\u0430\u043D\u0438\u0435 \u043E\u0434\u043E\u0431\u0440\u0435\u043D\u0438\u044F \u043D\u0430 {pc}\u2026",
      "The trusted PC will ask you to confirm the code.": "\u0414\u043E\u0432\u0435\u0440\u0435\u043D\u043D\u044B\u0439 \u041F\u041A \u0437\u0430\u043F\u0440\u043E\u0441\u0438\u0442 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435 \u043A\u043E\u0434\u0430.",
      "Connecting to the network": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u043A \u0441\u0435\u0442\u0438",
      "Connection declined": "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u043E\u0442\u043A\u043B\u043E\u043D\u0435\u043D\u043E",
      "Connection failed": "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C\u0441\u044F",
      "Request expired": "\u0417\u0430\u043F\u0440\u043E\u0441 \u0438\u0441\u0442\u0451\u043A",
      "The join request is no longer active. Check the code on the new PC again.": "\u0417\u0430\u043F\u0440\u043E\u0441 \u043D\u0430 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u0431\u043E\u043B\u044C\u0448\u0435 \u043D\u0435 \u0430\u043A\u0442\u0438\u0432\u0435\u043D. \u0421\u0432\u0435\u0440\u044C\u0442\u0435 \u043A\u043E\u0434 \u043D\u0430 \u043D\u043E\u0432\u043E\u043C \u041F\u041A \u0435\u0449\u0451 \u0440\u0430\u0437.",
      "PC connected to the network": "\u041F\u041A \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0451\u043D \u043A \u0441\u0435\u0442\u0438",
      "This PC is now on the network. Its workspaces and sessions are available in Workspaces.": "\u042D\u0442\u043E\u0442 \u041F\u041A \u0442\u0435\u043F\u0435\u0440\u044C \u0432 \u0441\u0435\u0442\u0438. \u0415\u0433\u043E Workspaces \u0438 \u0441\u0435\u0441\u0441\u0438\u0438 \u0434\u043E\u0441\u0442\u0443\u043F\u043D\u044B."
    };
    var EN = Object.fromEntries(
      Object.keys(RU).map((key) => [key, key])
    );
    var translateEn = (key, params) => {
      if (params === void 0) return key;
      return key.replace(
        /\{(\w+)\}/g,
        (match, name2) => name2 in params ? String(params[name2]) : match
      );
    };
    function registerLocale(ctx, locale) {
      let t = translateEn;
      if (locale === void 0) return t;
      ctx.effect(
        () => locale.register(NS, "en", EN),
        "remote agents locale en"
      );
      ctx.effect(
        () => locale.register(NS, "ru", RU),
        "remote agents locale ru"
      );
      t = locale.bind(NS);
      return t;
    }

    // packages/plugin-remote-agents/src/client/types.ts
    var REMOTE_PANEL_ID = "remote-agents-session";
    var API_BASE = "/api/plugins/dsh-studio-remote-agents";
    var WORKSPACES_FLAG_KEY = "dsh.remoteAgents.workspacesOverride";
    var PREFERRED_OWNER_KEY = "dsh.remoteAgents.preferredOwnerCredential";

    // packages/plugin-remote-agents/src/client/api.ts
    var ApiError = class extends Error {
      constructor(code, message, nodeId) {
        super(message);
        this.code = code;
        this.nodeId = nodeId;
      }
      code;
      nodeId;
      name = "ApiError";
    };
    async function requestJson(path, init) {
      let response;
      try {
        response = await fetch(path, {
          ...init,
          headers: {
            accept: "application/json",
            ...init?.body === void 0 ? {} : { "content-type": "application/json" },
            ...init?.headers ?? {}
          }
        });
      } catch (error) {
        throw new ApiError("network", error instanceof Error ? error.message : "request failed");
      }
      let body;
      try {
        body = await response.json();
      } catch {
        throw new ApiError("invalid-response", `HTTP ${String(response.status)}`);
      }
      const envelope = body;
      if (!response.ok || envelope.ok === false) {
        throw new ApiError(
          envelope.error?.code ?? `http-${String(response.status)}`,
          envelope.error?.message ?? `HTTP ${String(response.status)}`,
          envelope.error?.nodeId
        );
      }
      return body;
    }
    var get = (path) => requestJson(`${API_BASE}${path}`);
    var post = (path, body) => requestJson(`${API_BASE}${path}`, { method: "POST", body: JSON.stringify(body) });
    async function postWithSignal(path, body, signal) {
      return await requestJson(`${API_BASE}${path}`, {
        method: "POST",
        body: JSON.stringify(body),
        ...signal === void 0 ? {} : { signal }
      });
    }
    async function fetchHostState() {
      const data = await get("/state");
      return {
        loaded: true,
        configured: data.configured === true,
        ...data.activation === void 0 ? {} : { activation: data.activation },
        ...typeof data.localNodeId === "string" ? { localNodeId: data.localNodeId } : {},
        ...data.cluster === void 0 ? {} : { cluster: data.cluster },
        ...data.admin === void 0 ? {} : { admin: data.admin },
        ...data.owner === void 0 ? {} : { owner: data.owner },
        ...data.join === void 0 ? {} : { join: data.join },
        ...data.joinTargets === void 0 ? {} : { joinTargets: data.joinTargets },
        ...data.joinAdmissions === void 0 ? {} : { joinAdmissions: data.joinAdmissions }
      };
    }
    async function fetchCatalog() {
      const data = await get("/catalog");
      return {
        ...data.local === void 0 ? {} : { local: data.local },
        peers: data.peers ?? []
      };
    }
    async function fetchSession(nodeId, sessionId, afterSeq, address, beforeSeq) {
      const query = new URLSearchParams({ node: nodeId, sessionId });
      if (afterSeq !== void 0) query.set("afterSeq", String(afterSeq));
      if (beforeSeq !== void 0) query.set("beforeSeq", String(beforeSeq));
      if (address?.clusterId !== void 0) query.set("clusterId", address.clusterId);
      if (address?.profileId !== void 0) query.set("profileId", address.profileId);
      if (address?.instanceId !== void 0) query.set("instanceId", address.instanceId);
      const data = await get(`/session?${query.toString()}`);
      return data.result;
    }
    async function promptSession(nodeId, sessionId, text, requestId, address) {
      const data = await post("/prompt", {
        node: nodeId,
        sessionId,
        text,
        requestId,
        ...address?.clusterId === void 0 ? {} : { clusterId: address.clusterId },
        ...address?.profileId === void 0 ? {} : { profileId: address.profileId },
        ...address?.instanceId === void 0 ? {} : { instanceId: address.instanceId }
      });
      return data.outcome;
    }
    async function stopSession(nodeId, sessionId, requestId, address) {
      const data = await post("/stop", {
        node: nodeId,
        sessionId,
        requestId,
        ...address?.clusterId === void 0 ? {} : { clusterId: address.clusterId },
        ...address?.profileId === void 0 ? {} : { profileId: address.profileId },
        ...address?.instanceId === void 0 ? {} : { instanceId: address.instanceId }
      });
      return data.outcome;
    }
    async function sessionAction(nodeId, body, address, signal) {
      const data = await postWithSignal(
        "/action",
        {
          node: nodeId,
          ...body,
          ...address?.clusterId === void 0 ? {} : { clusterId: address.clusterId },
          ...address?.profileId === void 0 ? {} : { profileId: address.profileId },
          ...address?.instanceId === void 0 ? {} : { instanceId: address.instanceId }
        },
        signal
      );
      return data.outcome;
    }
    async function fetchSessionUi(nodeId, sessionId, kind, address, revisit = false) {
      const query = new URLSearchParams({ node: nodeId, sessionId, kind });
      if (revisit) query.set("revisit", "1");
      if (address?.clusterId !== void 0) query.set("clusterId", address.clusterId);
      if (address?.profileId !== void 0) query.set("profileId", address.profileId);
      if (address?.instanceId !== void 0) query.set("instanceId", address.instanceId);
      const data = await get(`/session-ui?${query.toString()}`);
      return data.snapshot ?? { available: false, state: null };
    }
    async function decideInteraction(nodeId, interactionId, value, proof, requestId) {
      const data = await post("/decision", {
        node: nodeId,
        interactionId,
        value,
        ...proof === void 0 ? {} : { proof },
        ...requestId === void 0 ? {} : { requestId }
      });
      if (data.outcome !== void 0 && data.outcome.outcome !== "accepted") {
        throw new ApiError(
          data.outcome.code ?? "delivery-unknown",
          data.outcome.message ?? "decision delivery could not be confirmed",
          nodeId
        );
      }
      if (data.interaction === void 0) {
        throw new ApiError("delivery-unknown", "decision result was not confirmed", nodeId);
      }
      return { interaction: data.interaction };
    }
    async function failOwnerRequest(requestId, code, message) {
      await post("/owner/fail", {
        requestId,
        code,
        ...message === void 0 ? {} : { message }
      });
    }
    async function beginOwnerRegistration(label) {
      const data = await post("/owner/begin", {
        kind: "registration",
        ...label === void 0 ? {} : { label }
      });
      return data.handle;
    }
    async function beginOwnerAssertion(input) {
      const data = await post("/owner/begin", {
        kind: "assertion",
        ...input
      });
      return data.handle;
    }
    async function beginAdminAssertion(input) {
      const data = await post("/admin/begin", input);
      return data.handle;
    }
    async function fetchOwnerRequest(requestId) {
      const data = await get(
        `/owner?id=${encodeURIComponent(requestId)}`
      );
      return data.request;
    }
    async function adminAction(body) {
      return await post("/admin", body);
    }
    async function fetchRelations(sessionId, address) {
      const query = new URLSearchParams({ sessionId });
      if (address?.nodeId !== void 0) query.set("node", address.nodeId);
      if (address?.profileId !== void 0) query.set("profileId", address.profileId);
      if (address?.instanceId !== void 0) query.set("instanceId", address.instanceId);
      const data = await get(`/relations?${query.toString()}`);
      return { kind: data.kind, rows: data.rows ?? [] };
    }
    async function waitForOwnerRequest(requestId, signal) {
      const deadline = Date.now() + 125e3;
      while (Date.now() < deadline) {
        if (signal?.aborted === true)
          throw new ApiError("cancelled", "owner verification was cancelled");
        const view = await fetchOwnerRequest(requestId);
        if (view.state === "completed") return view;
        if (view.state === "failed") {
          throw new ApiError(
            view.error?.code ?? "verification-failed",
            view.error?.message ?? "owner verification failed"
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 900));
      }
      throw new ApiError("timed-out", "owner verification timed out");
    }

    // packages/plugin-remote-agents/src/client/state.ts
    var Store = class {
      value;
      listeners = /* @__PURE__ */ new Set();
      constructor(initial) {
        this.value = initial;
      }
      getSnapshot = () => this.value;
      subscribe = (listener) => {
        this.listeners.add(listener);
        return () => {
          this.listeners.delete(listener);
        };
      };
      set(next) {
        if (Object.is(this.value, next)) return;
        this.value = next;
        for (const listener of [...this.listeners]) listener();
      }
    };
    function readStorage(key) {
      try {
        return typeof window === "undefined" ? null : window.localStorage.getItem(key);
      } catch {
        return null;
      }
    }
    function writeStorage(key, value) {
      try {
        if (typeof window !== "undefined") window.localStorage.setItem(key, value);
      } catch {
      }
    }
    function persistentBoolean(key) {
      const store = new Store(readStorage(key) === "1");
      const originalSet = store.set.bind(store);
      store.set = (next) => {
        writeStorage(key, next ? "1" : "0");
        originalSet(next);
      };
      return store;
    }
    var workspacesFlag = persistentBoolean(WORKSPACES_FLAG_KEY);
    var preferredOwnerCredential = new Store(readStorage(PREFERRED_OWNER_KEY) ?? "");
    function setPreferredOwnerCredential(credentialId) {
      writeStorage(PREFERRED_OWNER_KEY, credentialId);
      preferredOwnerCredential.set(credentialId);
    }
    var remoteSelection = new Store(null);
    var localSelection = new Store(null);
    var remoteReturnStack = new Store([]);
    var DraftStore = class {
      values = /* @__PURE__ */ new Map();
      listeners = /* @__PURE__ */ new Map();
      get(key) {
        return this.values.get(key);
      }
      set(key, value) {
        if (this.values.get(key) === value) return;
        this.values.set(key, value);
        this.notify(key);
      }
      delete(key) {
        if (!this.values.delete(key)) return;
        this.notify(key);
      }
      subscribe(key, listener) {
        let listeners = this.listeners.get(key);
        if (listeners === void 0) {
          listeners = /* @__PURE__ */ new Set();
          this.listeners.set(key, listeners);
        }
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0) this.listeners.delete(key);
        };
      }
      notify(key) {
        for (const listener of [...this.listeners.get(key) ?? []]) listener();
      }
    };
    var drafts = new DraftStore();
    function remoteAddressKey(address) {
      return [
        address.clusterId ?? "",
        address.nodeId,
        address.profileId ?? "",
        address.instanceId ?? "",
        address.sessionId
      ].map((part) => encodeURIComponent(part)).join("\0");
    }
    function draftKey(nodeId, sessionId, address) {
      return remoteAddressKey({ nodeId, sessionId, ...address });
    }
    function clearRemoteReturn() {
      if (remoteReturnStack.getSnapshot().length > 0) remoteReturnStack.set([]);
    }
    function pushRemoteReturn(target) {
      remoteReturnStack.set([...remoteReturnStack.getSnapshot(), target]);
    }
    function popRemoteReturn() {
      const stack = remoteReturnStack.getSnapshot();
      const previous = stack.at(-1);
      if (previous === void 0) return null;
      remoteReturnStack.set(stack.slice(0, -1));
      return previous;
    }
    var offlineSessions = /* @__PURE__ */ new Set();
    function markSessionOffline(key) {
      offlineSessions.add(key);
    }
    function clearSessionOffline(key) {
      offlineSessions.delete(key);
    }
    function isSessionOffline(key) {
      return offlineSessions.has(key);
    }
    var pendingPrompts = /* @__PURE__ */ new Map();
    var pendingStops = /* @__PURE__ */ new Map();
    function promptCommandId(key, text) {
      const existing = pendingPrompts.get(key);
      if (existing?.text === text) return existing.requestId;
      const requestId = globalThis.crypto.randomUUID();
      pendingPrompts.set(key, { text, requestId });
      return requestId;
    }
    function settlePromptCommand(key, requestId, outcome) {
      if (outcome !== "accepted" && outcome !== "refused") return;
      if (pendingPrompts.get(key)?.requestId === requestId) pendingPrompts.delete(key);
    }
    function stopCommandId(key) {
      const existing = pendingStops.get(key);
      if (existing !== void 0) return existing;
      const requestId = globalThis.crypto.randomUUID();
      pendingStops.set(key, requestId);
      return requestId;
    }
    function settleStopCommand(key, requestId, outcome) {
      if (outcome !== "accepted" && outcome !== "refused") return;
      if (pendingStops.get(key) === requestId) pendingStops.delete(key);
    }
    function createLatestRequestGuard() {
      let current = 0;
      return {
        begin: () => ++current,
        isCurrent: (request) => request === current,
        invalidate: () => {
          current += 1;
        }
      };
    }
    function mergeHistory(previous, next, append) {
      if (!append || next.reset) return next.history;
      const lastSeq = previous.at(-1)?.seq ?? -1;
      const fresh = next.history.filter((event) => event.seq > lastSeq);
      return fresh.length === 0 ? previous : [...previous, ...fresh];
    }
    function prependHistory(previous, page) {
      const firstSeq = previous[0]?.seq;
      if (firstSeq === void 0) return previous;
      const older = page.filter((event) => event.seq < firstSeq);
      return older.length === 0 ? previous : [...older, ...previous];
    }
    function nextHistoryState(previous, next, append) {
      const freshBaseline = !append || next.reset;
      const hasOlder = freshBaseline ? next.hasOlder === true : previous?.hasOlder === true;
      if (hasOlder) return { result: { ...next, hasOlder: true }, hasOlder: true };
      const { hasOlder: _hasOlder, ...rest } = next;
      return { result: rest, hasOlder: false };
    }
    function canApplyOlderPage(mounted, requestIsCurrent, baselineFirstSeq, currentFirstSeq) {
      return mounted && requestIsCurrent && currentFirstSeq === baselineFirstSeq;
    }
    function shouldClearOlderLoading(mounted, requestIsCurrent) {
      return mounted && requestIsCurrent;
    }
    var sessionCache = /* @__PURE__ */ new Map();
    function createHostRuntime() {
      const state = new Store({ loaded: false, configured: false });
      const catalog = new Store({ loaded: false, peers: [] });
      let timer;
      let inFlight = false;
      const refresh = async () => {
        if (inFlight) return;
        inFlight = true;
        try {
          let nextState;
          try {
            nextState = await fetchHostState();
          } catch (error) {
            const previous = state.getSnapshot();
            const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "network";
            const unavailable = code === "http-404" || code === "invalid-response";
            nextState = {
              ...previous,
              loaded: true,
              configured: unavailable ? false : previous.configured,
              error: error instanceof Error ? error.message : "Remote Agents is unavailable"
            };
          }
          state.set(nextState);
          if (!nextState.configured) {
            catalog.set({ loaded: true, checking: false, peers: [] });
            return;
          }
          const beforeCatalog = catalog.getSnapshot();
          catalog.set({ ...beforeCatalog, checking: true });
          try {
            const result = await fetchCatalog();
            catalog.set({
              loaded: true,
              checking: false,
              ...result.local === void 0 ? {} : { local: result.local },
              peers: result.peers
            });
          } catch (error) {
            const previous = catalog.getSnapshot();
            const message = error instanceof Error ? error.message : "catalog failed";
            catalog.set({
              ...previous,
              loaded: true,
              checking: false,
              error: message,
              peers: previous.peers.map((peer) => ({
                ...peer,
                reachable: false,
                stale: true,
                checking: false,
                error: peer.error ?? { code: "catalog-unavailable", message }
              }))
            });
          }
        } finally {
          inFlight = false;
        }
      };
      return {
        state,
        catalog,
        refresh,
        start() {
          if (timer !== void 0) return;
          void refresh();
          timer = setInterval(() => void refresh(), 3500);
        },
        stop() {
          if (timer !== void 0) clearInterval(timer);
          timer = void 0;
        }
      };
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/adapted/WorkspaceBrowser.tsx
    var import_react5 = require("react");

    // packages/plugin-remote-agents/src/client/native-workspaces/shims/clsx.ts
    function clsx(...args) {
      const out = [];
      for (const value of args) {
        if (!value) continue;
        if (typeof value === "string") out.push(value);
        else if (Array.isArray(value)) {
          const nested = clsx(...value);
          if (nested !== "") out.push(nested);
        } else if (typeof value === "object") {
          for (const [key, enabled] of Object.entries(value)) if (enabled) out.push(key);
        }
      }
      return out.join(" ");
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/rows/WorkspaceDialogs.tsx
    var import_react = require("react");
    var import_client = require("@deepseek-ai/dsh-client-ui-primitives/client");

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/rows/WorkspaceBrowser.module.css
    var WorkspaceBrowser_default = { "root": "raOJah_root", "rail": "raOJah_rail", "searchExpanded": "raOJah_searchExpanded", "iconButton": "raOJah_iconButton", "headerActionList": "raOJah_headerActionList", "searchButton": "raOJah_searchButton", "clearButton": "raOJah_clearButton", "viewOptionsMenu": "raOJah_viewOptionsMenu", "sectionHeader": "raOJah_sectionHeader", "searchSpacingMotion": "raOJah_searchSpacingMotion", "sectionLabel": "raOJah_sectionLabel", "sectionLabelHidden": "raOJah_sectionLabelHidden", "searchSlot": "raOJah_searchSlot", "searchSlotExpanded": "raOJah_searchSlotExpanded", "headerActions": "raOJah_headerActions", "headerActionsHidden": "raOJah_headerActionsHidden", "search": "raOJah_search", "wide": "raOJah_wide", "searchInput": "raOJah_searchInput", "listArea": "raOJah_listArea", "collapsing": "raOJah_collapsing", "treeBody": "raOJah_treeBody", "list": "raOJah_list", "flatList": "raOJah_flatList", "searchTree": "raOJah_searchTree", "groupSection": "raOJah_groupSection", "emptyState": "raOJah_emptyState", "searchTail": "raOJah_searchTail", "searchMore": "raOJah_searchMore", "skeletonRow": "raOJah_skeletonRow", "skeletonDot": "raOJah_skeletonDot", "skeletonBars": "raOJah_skeletonBars", "skeletonBar": "raOJah_skeletonBar", "skeletonPulse": "raOJah_skeletonPulse", "skeletonBarWide": "raOJah_skeletonBarWide", "listTopDropIndicator": "raOJah_listTopDropIndicator", "workspaceDropBefore": "raOJah_workspaceDropBefore", "workspaceDropAfter": "raOJah_workspaceDropAfter", "listTopDropActive": "raOJah_listTopDropActive", "sessionOverflowButton": "raOJah_sessionOverflowButton", "empty": "raOJah_empty", "emptyAction": "raOJah_emptyAction", "renameInput": "raOJah_renameInput", "renameError": "raOJah_renameError", "deleteAction": "raOJah_deleteAction", "deleteStatus": "raOJah_deleteStatus", "archiveActivity": "raOJah_archiveActivity" };

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/rows/WorkspaceDialogs.tsx
    var import_jsx_runtime = require("react/jsx-runtime");
    function WorkspaceDialogs({ request, workspaces, deleteWorkspace, settleWorkspaceAction, t }) {
      const [deleting, setDeleting] = (0, import_react.useState)(false);
      const [deleteCommittedId, setDeleteCommittedId] = (0, import_react.useState)(null);
      const [deleteError, setDeleteError] = (0, import_react.useState)(null);
      (0, import_react.useEffect)(() => {
        if (deleteCommittedId === null || workspaces.some((workspace) => workspace.workspaceId === deleteCommittedId)) return;
        setDeleting(false);
        setDeleteCommittedId(null);
        settleWorkspaceAction();
      }, [deleteCommittedId, workspaces, settleWorkspaceAction]);
      const closeDelete = (0, import_react.useCallback)(() => {
        if (deleting) return;
        settleWorkspaceAction();
        setDeleteError(null);
      }, [deleting, settleWorkspaceAction]);
      const confirmDelete = (0, import_react.useCallback)(() => {
        if (deleting) return;
        setDeleting(true);
        setDeleteCommittedId(null);
        setDeleteError(null);
        deleteWorkspace(request.workspaceId).then(() => {
          setDeleteCommittedId(request.workspaceId);
        }).catch((reason) => {
          setDeleting(false);
          setDeleteError(reason instanceof Error ? reason.message : String(reason));
        });
      }, [request.workspaceId, deleteWorkspace, deleting]);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
        import_client.Modal,
        {
          open: true,
          onClose: closeDelete,
          closeLabel: t("close"),
          tone: "warning",
          title: t("delete.workspace"),
          description: t("delete.desc", { name: request.displayTitle }),
          footer: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_client.Button, { variant: "outline", disabled: deleting, onClick: closeDelete, children: t("cancel") }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              import_client.Button,
              {
                variant: "outline",
                className: WorkspaceBrowser_default.deleteAction,
                disabled: deleting,
                onClick: confirmDelete,
                children: t("delete")
              }
            )
          ] }),
          children: [
            deleting && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: WorkspaceBrowser_default.deleteStatus, role: "status", children: t("delete.pending") }),
            deleteError !== null && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: WorkspaceBrowser_default.renameError, role: "alert", children: deleteError })
          ]
        }
      );
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/adapted/WorkspaceBrowser.tsx
    var import_client8 = require("@deepseek-ai/dsh-client-ui-primitives/client");

    // packages/plugin-remote-agents/src/client/native-workspaces/shims/default-workspace.ts
    var DEFAULT_WORKSPACE_DIRECTORY = "default-workspace";
    function workspaceDisplayTitle(title, localizedDefault) {
      return title === DEFAULT_WORKSPACE_DIRECTORY ? localizedDefault : title;
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/shims/text-search.ts
    var FUZZY_PREFIX = 4;
    var FUZZY_SUBSTRING = 3;
    var FUZZY_SUBSEQUENCE = 2;
    var SUBSTRING = 1;
    var WORD_CHAR = /[\p{L}\p{N}]/u;
    var UPPER = /\p{Lu}/u;
    var LOWER = /\p{Ll}/u;
    var UNSPACED = /[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}]/u;
    function codePointAt(text, index) {
      return String.fromCodePoint(text.codePointAt(index));
    }
    function codePointBefore(text, index) {
      const low = text.charCodeAt(index - 1);
      return codePointAt(text, low >= 56320 && low <= 57343 && index >= 2 ? index - 2 : index - 1);
    }
    function wordStart(text, index) {
      if (index === 0) return true;
      const char = codePointAt(text, index);
      const previous = codePointBefore(text, index);
      return !WORD_CHAR.test(previous) || UNSPACED.test(char) || UPPER.test(char) && LOWER.test(previous);
    }
    var PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
    var DIACRITIC = /[\u0300-\u036f]/gu;
    var STROKED = {
      \u00F8: "o",
      \u00D8: "O",
      \u0142: "l",
      \u0141: "L",
      \u0111: "d",
      \u0110: "D",
      \u00F0: "d",
      \u00D0: "D",
      \u0131: "i",
      \u0127: "h",
      \u0126: "H",
      \u0167: "t",
      \u0166: "T"
    };
    var STROKED_CHAR = /[øØłŁđĐðÐıħĦŧŦ]/gu;
    function strip(value) {
      if (PRINTABLE_ASCII.test(value)) return value;
      return value.normalize("NFKD").replace(DIACRITIC, "").normalize("NFKC").replace(STROKED_CHAR, (char) => STROKED[char]);
    }
    function foldText(value) {
      return strip(value).toLowerCase();
    }
    function prepareKeys(keys, reuse, into) {
      return {
        fuzzy: (keys.fuzzy ?? []).flatMap((value) => {
          if (value === void 0 || value === "") return [];
          let name2 = into.fuzzy.get(value) ?? reuse?.fuzzy.get(value);
          if (name2 === void 0) {
            const stripped = strip(value);
            name2 = {
              stripped,
              folded: stripped.toLowerCase(),
              starts: void 0,
              tails: /* @__PURE__ */ new Map()
            };
          }
          into.fuzzy.set(value, name2);
          return [name2];
        }),
        substring: (keys.substring ?? []).flatMap((value) => {
          if (value === void 0 || value === "") return [];
          const folded = into.substring.get(value) ?? reuse?.substring.get(value) ?? foldText(value);
          into.substring.set(value, folded);
          return [folded];
        })
      };
    }
    function build(items, keys, reuse) {
      const preparations = { fuzzy: /* @__PURE__ */ new Map(), substring: /* @__PURE__ */ new Map() };
      return {
        keys: items.map((item) => prepareKeys(keys(item), reuse, preparations)),
        preparations
      };
    }
    function inOrder(term, text) {
      let at = 0;
      for (const char of term) {
        at = text.indexOf(char, at);
        if (at === -1) return false;
        at += char.length;
      }
      return true;
    }
    var fuzzysort = {
      prepare(text) {
        return { target: text.toLowerCase() };
      },
      single(term, prepared) {
        const needle = term.toLowerCase();
        let at = 0;
        let last = -1;
        let gaps = 0;
        const indexes = [];
        for (const char of needle) {
          const next = prepared.target.indexOf(char, at);
          if (next === -1) return null;
          indexes.push(next);
          if (last >= 0 && next > last + 1) gaps += 1;
          last = next;
          at = next + char.length;
        }
        const span = (indexes.at(-1) ?? -1) - (indexes[0] ?? 0) + 1;
        const density = span <= 0 ? 1 : needle.length / span;
        const score = Math.max(0, Math.min(0.99, 0.5 + density * 0.49 - gaps * 0.02));
        return { score, indexes };
      }
    };
    function fuzzyNameScore(term, name2) {
      if (!inOrder(term.folded, name2.folded)) return void 0;
      if (name2.starts === void 0) {
        const starts = [];
        let index = 0;
        for (const char of name2.stripped) {
          if (wordStart(name2.stripped, index)) starts.push(index);
          index += char.length;
        }
        name2.starts = starts;
      }
      const first = codePointAt(term.stripped, 0).toLowerCase();
      let best;
      for (const start of name2.starts) {
        if (codePointAt(name2.stripped, start).toLowerCase() !== first) continue;
        let tail = name2.tails.get(start);
        if (tail === void 0) {
          tail = fuzzysort.prepare(name2.stripped.slice(start));
          name2.tails.set(start, tail);
        }
        const result = fuzzysort.single(term.stripped, tail);
        if (result !== null && wordStart(name2.stripped, start + result.indexes[0])) {
          best = best === void 0 ? result.score : Math.max(best, result.score);
        }
      }
      return best;
    }
    function termScore(term, keys) {
      let best;
      const take = (score) => {
        best = best === void 0 ? score : Math.max(best, score);
      };
      for (const name2 of keys.fuzzy) {
        const at = name2.folded.indexOf(term.folded);
        if (at === 0) take(FUZZY_PREFIX);
        else if (at > 0) take(FUZZY_SUBSTRING);
        else {
          const score = fuzzyNameScore(term, name2);
          if (score !== void 0) take(FUZZY_SUBSEQUENCE + Math.min(score, 0.99));
        }
      }
      for (const text of keys.substring) if (text.includes(term.folded)) take(SUBSTRING);
      return best;
    }
    var TextSearchIndex = class _TextSearchIndex {
      #items;
      #keys;
      #preparations;
      constructor(items, keys) {
        const built = build(items, keys, void 0);
        this.#items = items;
        this.#keys = built.keys;
        this.#preparations = built.preparations;
      }
      update(items, keys) {
        const next = new _TextSearchIndex([], keys);
        const built = build(items, keys, this.#preparations);
        next.#items = items;
        next.#keys = built.keys;
        next.#preparations = built.preparations;
        return next;
      }
      search(query) {
        const terms = query.trim().split(/\s+/u).map((term) => ({ stripped: strip(term), folded: foldText(term) })).filter((term) => term.folded !== "");
        if (terms.length === 0) return this.#items;
        const ranked = [];
        this.#keys.forEach((itemKeys, index) => {
          let score = 0;
          for (const term of terms) {
            const hit = termScore(term, itemKeys);
            if (hit === void 0) return;
            score += hit;
          }
          ranked.push({ index, score });
        });
        ranked.sort((left, right) => right.score - left.score || left.index - right.index);
        return ranked.map((entry) => this.#items[entry.index]);
      }
    };

    // packages/plugin-remote-agents/src/client/native-workspaces/shims/values.ts
    function assertNever(value, context) {
      const rendered = JSON.stringify(value) ?? String(value);
      throw new Error(`unreachable variant${context ? ` in ${context}` : ""}: ${rendered}`);
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/shims/workspace-path.ts
    function isWindowsStylePath(value) {
      return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith("\\\\");
    }
    function workspaceTitleOf(path) {
      const trimmed = path.replace(/[/\\]+$/, "");
      const separator = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
      return trimmed.slice(separator + 1);
    }
    function abbreviateHomePath(path, home) {
      if (home === void 0 || home === "") return path;
      if (isWindowsStylePath(path) || isWindowsStylePath(home)) return path;
      const root = home.replace(/\/+$/, "");
      if (root === "" || root === "/") return path;
      if (path.replace(/\/+$/, "") === root) return "~";
      if (path.startsWith(`${root}/`)) return `~${path.slice(root.length)}`;
      return path;
    }
    function listedWorkingDirectory(list, id) {
      const row = Object.hasOwn(list.byId, id) ? list.byId[id] : void 0;
      const projected = row?.projectionValues?.workingDirectory;
      return typeof projected === "string" ? projected : row?.cwd;
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/tree.ts
    var UNGROUPED_KEY = "";
    function owningGroupKey(workspaces, sessionId) {
      return workspaces.find((workspace) => workspace.sessionIds.includes(sessionId))?.workspaceId ?? UNGROUPED_KEY;
    }
    function currentRowSessionId(list) {
      let session = Object.values(list.byId).find((row) => (row.retainedBy.mainView ?? 0) > 0);
      const seen = /* @__PURE__ */ new Set();
      while ((session?.origin === "subagent" || session?.origin === "side") && session.parentId !== void 0 && !seen.has(session.id)) {
        seen.add(session.id);
        const parent = list.byId[session.parentId];
        if (parent === void 0) break;
        session = parent;
      }
      return session?.id;
    }
    function workspaceLabel(cwd) {
      if (cwd === void 0 || cwd === "") return "";
      const base = workspaceTitleOf(cwd);
      return base !== "" ? base : cwd;
    }
    function orderByRecency(sessionIds, summaries) {
      return sessionIds.flatMap((id) => {
        const summary = summaries[id];
        if (summary === void 0) return [];
        return [{ id, rank: summary.updatedAt }];
      }).sort((a, b) => {
        if (a.rank !== b.rank) return b.rank - a.rank;
        return a.id < b.id ? -1 : 1;
      }).map((member) => member.id);
    }
    function reconcileManualOrder(memberIds, savedOrder, summaries, rowState) {
      const members = new Map(memberIds.map((id) => [id, id]));
      const included = /* @__PURE__ */ new Set();
      const ordered = [];
      for (const key of savedOrder ?? []) {
        const id = members.get(key);
        if (id === void 0 || included.has(key)) continue;
        ordered.push(id);
        included.add(key);
      }
      const archived = new Set(rowState?.archivedSessionIds);
      const pins = [];
      for (const sessionId of rowState?.pinnedSessionIds ?? []) {
        const id = members.get(sessionId);
        if (id === void 0 || included.has(id) || archived.has(id) || summaries[id] === void 0) continue;
        pins.push(id);
        included.add(id);
      }
      const ordinary = [];
      const archives = [];
      for (const id of orderByRecency([...members.values()].filter((id2) => !included.has(id2)), summaries)) {
        if (archived.has(id)) archives.push(id);
        else ordinary.push(id);
      }
      return [...pins, ...ordered, ...ordinary, ...archives];
    }
    function pinCurrentBlank(order, currentBlank) {
      if (currentBlank === void 0) return [...order];
      return [currentBlank, ...order.filter((id) => id !== currentBlank)];
    }
    function sessionVisible(session, current, archived, archivedFilter) {
      if (session.origin === "subagent" || session.origin === "side") return false;
      if (session.blank && session.id !== current) return false;
      switch (archivedFilter) {
        case "default":
          return !archived.has(session.id);
        case "show":
          return true;
        case "only":
          return archived.has(session.id);
        /* v8 ignore next 2 -- closed-union backstop; only reached if the filter is forged */
        default:
          return assertNever(archivedFilter);
      }
    }
    function sectionMembers(members, pinned, archived) {
      const placeholders = [];
      const leading = [];
      const rest = [];
      for (const member of members) {
        if (member.blank) placeholders.push(member);
        else if (!archived.has(member.id) && pinned.has(member.id)) leading.push(member);
        else rest.push(member);
      }
      return [...placeholders, ...leading, ...rest];
    }
    function sessionTitle(session) {
      return session.blank ? "" : session.title?.trim() ?? "";
    }
    function buildGroup(key, workspaceId, cwd, createdAt, label, members) {
      return { key, workspaceId, cwd, createdAt, label, sessions: [...members] };
    }
    function orderedUngrouped(members, stored, summaries) {
      const byId = new Map(members.map((session) => [session.id, session]));
      const ids = stored === void 0 ? orderByRecency(members.map((session) => session.id), summaries) : reconcileManualOrder(members.map((session) => session.id), stored, summaries);
      return ids.flatMap((id) => {
        const session = byId.get(id);
        return session === void 0 ? [] : [session];
      });
    }
    function groupByWorkspace(list, workspaces, archived, archivedFilter, ungroupedOrder) {
      const current = currentRowSessionId(list);
      const groups = [];
      const accounted = /* @__PURE__ */ new Set();
      for (const workspace of workspaces) {
        const members = [];
        for (const id of workspace.sessionIds) {
          const summary = list.byId[id];
          if (summary === void 0) continue;
          accounted.add(id);
          if (!sessionVisible(summary, current, archived, archivedFilter)) continue;
          members.push(summary);
        }
        if (archivedFilter === "only" && members.length === 0) continue;
        groups.push(buildGroup(
          workspace.workspaceId,
          workspace.workspaceId,
          workspace.path,
          Date.parse(workspace.createdAt),
          workspace.title,
          members
        ));
      }
      const stray = list.ids.map((id) => list.byId[id]).filter((s) => s !== void 0 && !accounted.has(s.id) && sessionVisible(s, current, archived, archivedFilter));
      if (stray.length > 0) {
        groups.push(buildGroup(
          UNGROUPED_KEY,
          void 0,
          void 0,
          void 0,
          "",
          orderedUngrouped(stray, ungroupedOrder, list.byId)
        ));
      }
      return groups;
    }
    function visiblePendingKind(kind) {
      switch (kind) {
        case "approval":
        case "plan-review":
        case "question":
          return kind;
        default:
          return void 0;
      }
    }
    function runningChildCount(list, parentId, statuses) {
      return list.projectionsBySession[parentId]?.values.subagentCatalog?.reduce(
        (count, child) => count + ((statuses.get(child.id)?.running ?? list.byId[child.id]?.running) === true ? 1 : 0),
        0
      ) ?? 0;
    }
    function sessionNode(s, list, statuses, pinned, archived) {
      const status = statuses.get(s.id);
      const pendingInteraction = visiblePendingKind(status?.pendingInteraction?.kind);
      const root = listedWorkingDirectory(list, s.id);
      return {
        id: s.id,
        title: sessionTitle(s),
        blank: s.blank,
        running: status?.running ?? s.running,
        runningSubagentCount: runningChildCount(list, s.id, statuses),
        completed: status?.completionUnread === true,
        failed: status?.completionFailed === true,
        pinned: !archived.has(s.id) && pinned.has(s.id),
        archived: archived.has(s.id),
        updatedAt: s.updatedAt,
        ...root === void 0 || root === "" ? {} : { cwd: root },
        ...pendingInteraction === void 0 ? {} : { pendingInteraction }
      };
    }
    function deriveGroups(list, workspaces, rowState, statuses, view) {
      const archived = new Set(rowState.archivedSessionIds);
      const pinned = new Set(rowState.pinnedSessionIds);
      const expandedGroups = new Set(view.expandedGroups);
      const current = currentRowSessionId(list);
      const currentGroup = current === void 0 ? void 0 : owningGroupKey(workspaces, current);
      const groups = [];
      for (const g of groupByWorkspace(list, workspaces, archived, rowState.archivedFilter, view.ungroupedOrder)) {
        const expanded = expandedGroups.has(g.key);
        groups.push({
          key: g.key,
          workspaceId: g.workspaceId,
          cwd: g.cwd,
          createdAt: g.createdAt,
          label: g.label,
          sessionCount: g.sessions.length,
          expanded,
          containsCurrent: g.key === currentGroup,
          sessions: expanded ? sectionMembers(g.sessions, pinned, archived).map((session) => sessionNode(session, list, statuses, pinned, archived)) : []
        });
      }
      return groups;
    }
    function sessionMemberIds(list) {
      return visibleSessionIds(list, [], "show");
    }
    function visibleSessionIds(list, archivedSessionIds, archivedFilter) {
      const archived = new Set(archivedSessionIds);
      const current = currentRowSessionId(list);
      return list.ids.filter((id) => {
        const s = list.byId[id];
        return s !== void 0 && sessionVisible(s, current, archived, archivedFilter);
      });
    }
    function deriveFlat(list, sessionIds, rowState, statuses) {
      const archived = new Set(rowState.archivedSessionIds);
      const pinned = new Set(rowState.pinnedSessionIds);
      const current = currentRowSessionId(list);
      const members = sessionIds.flatMap((id) => {
        const session = list.byId[id];
        return session !== void 0 && sessionVisible(session, current, archived, rowState.archivedFilter) ? [session] : [];
      });
      return sectionMembers(members, pinned, archived).map((session) => sessionNode(session, list, statuses, pinned, archived));
    }
    function workspaceLabels(workspaces) {
      const workspaceBySession = /* @__PURE__ */ new Map();
      for (const workspace of workspaces) {
        for (const sessionId of workspace.sessionIds) {
          if (!workspaceBySession.has(sessionId)) workspaceBySession.set(sessionId, workspace.title);
        }
      }
      return (summary) => workspaceBySession.get(summary.id) ?? workspaceLabel(summary.cwd);
    }
    function sessionSearchIndex(list, workspaces, archivedSessionIds, archivedFilter, previous) {
      const archived = new Set(archivedSessionIds);
      const current = currentRowSessionId(list);
      const labelOf = workspaceLabels(workspaces);
      const visible = list.ids.filter((id) => {
        const summary = list.byId[id];
        return summary !== void 0 && !summary.blank && sessionVisible(summary, current, archived, archivedFilter);
      });
      const sessions = orderByRecency(visible, list.byId).map((id) => list.byId[id]);
      const keys = (summary) => ({ fuzzy: [sessionTitle(summary), labelOf(summary)], substring: [summary.id] });
      const text = previous === void 0 ? new TextSearchIndex(sessions, keys) : previous.text.update(sessions, keys);
      return { list, text, labelOf, visible: new Set(visible), archived };
    }
    var WORD_CHAR2 = /[\p{L}\p{N}\p{M}_]/u;
    var NO_SESSIONS = /* @__PURE__ */ new Set();
    var PHRASE_GAP = 3;
    function wordAt(text, index) {
      return index >= 0 && index < text.length && WORD_CHAR2.test(text[index]);
    }
    function wholeWord(key, term) {
      for (let at = key.indexOf(term); at !== -1; at = key.indexOf(term, at + 1)) {
        const opens = !wordAt(term, 0) || !wordAt(key, at - 1);
        const closes = !wordAt(term, term.length - 1) || !wordAt(key, at + term.length);
        if (opens && closes) return true;
      }
      return false;
    }
    function phrase(key, terms) {
      const [first, ...rest] = terms;
      for (let at = key.indexOf(first); at !== -1; at = key.indexOf(first, at + 1)) {
        let end = at + first.length;
        const joined = rest.every((term) => {
          for (let gap = 0; gap <= PHRASE_GAP; gap += 1) {
            if (gap > 0 && wordAt(key, end + gap - 1)) return false;
            if (key.startsWith(term, end + gap)) {
              end += gap + term.length;
              return true;
            }
          }
          return false;
        });
        if (joined) return true;
      }
      return false;
    }
    function matchSessionMetadata(index, query) {
      const phrases = [];
      const words = [];
      const partial = [];
      const fuzzy = [];
      const trimmed = query.trim();
      if (!trimmed) return void 0;
      const terms = trimmed.split(/\s+/u).map(foldText).filter((term) => term !== "");
      for (const summary of index.text.search(trimmed)) {
        const keys = [sessionTitle(summary), index.labelOf(summary), summary.id].map(foldText);
        if (terms.length === 0 || !terms.every((term) => keys.some((key) => key.includes(term)))) fuzzy.push(summary);
        else if (terms.length > 1 && keys.some((key) => phrase(key, terms))) phrases.push(summary);
        else if (terms.every((term) => keys.some((key) => wholeWord(key, term)))) words.push(summary);
        else partial.push(summary);
      }
      return { index, literal: [...phrases, ...words], partial, fuzzy };
    }
    function deriveSearchResults(local, statuses, content, limit) {
      if (!local) return { items: [], hasMore: false };
      const { list, labelOf, archived, visible } = local.index;
      const ordered = /* @__PURE__ */ new Map();
      for (const summary of local.literal) {
        ordered.set(summary.id, summary);
        if (ordered.size > limit) break;
      }
      const contentBySession = /* @__PURE__ */ new Map();
      for (const item of content.items) {
        if (!visible.has(item.sessionId) || contentBySession.has(item.sessionId)) continue;
        contentBySession.set(item.sessionId, item);
        if (ordered.size <= limit) ordered.set(item.sessionId, list.byId[item.sessionId]);
      }
      for (const summary of [...local.partial, ...local.fuzzy]) {
        if (ordered.size > limit) break;
        ordered.set(summary.id, summary);
      }
      return {
        items: [...ordered.values()].slice(0, limit).map((summary) => {
          const match = contentBySession.get(summary.id);
          const node = sessionNode(summary, list, statuses, NO_SESSIONS, archived);
          return {
            ...node,
            // A Session the list has not read a title for yet shows the title the search index holds.
            title: node.title || (match?.title?.trim() ?? ""),
            workspace: labelOf(summary),
            ...match === void 0 ? {} : { field: match.field, snippet: match.snippet, highlights: match.highlights }
          };
        }),
        hasMore: content.hasMore || ordered.size > limit
      };
    }
    function folderPath(path) {
      const windows = /^[A-Za-z]:[/\\]/.test(path) || path.startsWith("\\\\");
      return (windows ? path.replaceAll("\\", "/") : path).replace(/\/+$/, "");
    }
    function owningParentFolder(path, parents) {
      const child = folderPath(path);
      let owner;
      let length = -1;
      for (const parent of parents) {
        const root = folderPath(parent);
        if (root.length > length && child !== root && child.startsWith(`${root}/`)) {
          owner = parent;
          length = root.length;
        }
      }
      return owner;
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/adapted/Rows.tsx
    var import_react2 = require("react");
    var import_client3 = require("@deepseek-ai/dsh-client-ui-primitives/client");

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/rows/Rows.module.css
    var Rows_default = { "projectRow": "raFhFV_projectRow", "sessionRow": "raFhFV_sessionRow", "selected": "raFhFV_selected", "dragPreview": "raFhFV_dragPreview", "searchResultRow": "raFhFV_searchResultRow", "searchResultHeading": "raFhFV_searchResultHeading", "searchResultTitle": "raFhFV_searchResultTitle", "searchResultMeta": "raFhFV_searchResultMeta", "searchResultWorkspace": "raFhFV_searchResultWorkspace", "searchResultSnippet": "raFhFV_searchResultSnippet", "searchHighlight": "raFhFV_searchHighlight", "rowActions": "raFhFV_rowActions", "title": "raFhFV_title", "slot": "raFhFV_slot", "visuallyHidden": "raFhFV_visuallyHidden", "folderActive": "raFhFV_folderActive", "chevron": "raFhFV_chevron", "folder": "raFhFV_folder", "arrow": "raFhFV_arrow", "arrowOpen": "raFhFV_arrowOpen", "projectText": "raFhFV_projectText", "renameInput": "raFhFV_renameInput", "meta": "raFhFV_meta", "time": "raFhFV_time", "pinIndicator": "raFhFV_pinIndicator", "archived": "raFhFV_archived", "dot": "raFhFV_dot", "menuOpen": "raFhFV_menuOpen", "rowQuickActions": "raFhFV_rowQuickActions", "rowResting": "raFhFV_rowResting", "timestamp": "raFhFV_timestamp", "pinnedAction": "raFhFV_pinnedAction", "dropBefore": "raFhFV_dropBefore", "dropAfter": "raFhFV_dropAfter", "hoverContent": "raFhFV_hoverContent", "hoverTitle": "raFhFV_hoverTitle", "hoverPath": "raFhFV_hoverPath", "hoverTime": "raFhFV_hoverTime", "hoverStatus": "raFhFV_hoverStatus", "hoverArchived": "raFhFV_hoverArchived", "iconButton": "raFhFV_iconButton" };

    // packages/plugin-remote-agents/src/client/native-workspaces/adapted/Rows.tsx
    var import_jsx_runtime2 = require("react/jsx-runtime");
    function RemoteCloudIcon() {
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("svg", { width: "16", height: "16", viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
        "path",
        {
          d: "M4.6 12.2h7a2.6 2.6 0 0 0 .5-5.15A4 4 0 0 0 4.2 6.1 3 3 0 0 0 4.6 12.2Z",
          stroke: "currentColor",
          strokeWidth: "1.2",
          strokeLinecap: "round",
          strokeLinejoin: "round"
        }
      ) });
    }
    var DRAG_PREVIEW_PROPERTIES = [
      "--dsh-sidebar-row-padding",
      "--dsh-sidebar-label-gap",
      "--dsh-sidebar-paint-inset"
    ];
    var SESSION_DRAG_TYPE = "application/x-dsh-session";
    function displayTitle(node, t) {
      return node.blank ? t("session.new") : node.title || t("session.untitled");
    }
    function timeLabel(updatedAt, now, t) {
      const { unit, n } = (0, import_client3.relativeTime)(updatedAt, now);
      return unit === "now" ? t("time.now") : t(`time.${unit}`, { n });
    }
    function hoverTimeLabel(updatedAt, now, t) {
      const { unit, n } = (0, import_client3.relativeTime)(updatedAt, now);
      return unit === "now" ? t("time.now") : t("time.ago", { t: t(`time.${unit}`, { n }) });
    }
    function createdLabel(createdAt, t) {
      const d = new Date(createdAt);
      const pad2 = (v) => String(v).padStart(2, "0");
      const date = t("date.ymd", { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() });
      return t("hover.created", { time: `${date} ${pad2(d.getHours())}:${pad2(d.getMinutes())}` });
    }
    function WorkspaceHoverContent({ label, cwd, createdAt, t }) {
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: Rows_default.hoverContent, children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: Rows_default.hoverTitle, children: label }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: Rows_default.hoverPath, children: cwd }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: Rows_default.hoverTime, children: createdLabel(createdAt, t) })
      ] });
    }
    function rowHalf(e) {
      const rect = e.currentTarget.getBoundingClientRect();
      return e.clientY < rect.top + rect.height / 2 ? "before" : "after";
    }
    function ProjectRowItem(props) {
      const workspaceId = props.group.workspaceId;
      return workspaceId === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(UngroupedProjectRow, { ...props }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(WorkspaceProjectRow, { ...props, workspaceId });
    }
    function UngroupedProjectRow(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(ProjectRow, { ...props, actions: { reorder: false } });
    }
    function WorkspaceProjectRow({ workspaceId, ...props }) {
      const { useWorkspaceAccess } = props;
      const accessCreate = useWorkspaceAccess(workspaceId, "session/create");
      const accessReorder = useWorkspaceAccess(workspaceId, "workspace/insertBefore");
      const remote = props.remote;
      const create = accessCreate;
      const actions = {
        create: create ? () => {
          props.onCreate(workspaceId);
        } : void 0,
        reorder: remote !== void 0 ? true : accessReorder
      };
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(ProjectRow, { ...props, actions });
    }
    function ProjectRow({
      group,
      containsCurrentDescendant = false,
      onToggle,
      drag: offeredDrag,
      home,
      newShortcut,
      t,
      actions,
      remote,
      renderFactorySlot,
      useContextMenuOpener,
      useContextMenu
    }) {
      const { getTriggerProps } = useContextMenu();
      const drag = actions.reorder ? offeredDrag : void 0;
      const create = actions.create;
      const row = group;
      const label = row.workspaceId === void 0 ? t("group.ungrouped") : row.label;
      const active = containsCurrentDescendant || group.expanded && group.containsCurrent;
      const menuOpener = (0, import_react2.useId)();
      const menuOpen = useContextMenuOpener((opener) => opener === menuOpener);
      const dragPreview = (0, import_client3.useRowDragPreview)(Rows_default.dragPreview, DRAG_PREVIEW_PROPERTIES);
      const workspaceMenuTarget = remote === void 0 && row.workspaceId !== void 0 && row.cwd !== void 0 ? { workspaceId: row.workspaceId, path: row.cwd } : void 0;
      const ownRow = /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
        "div",
        {
          className: clsx(Rows_default.projectRow, menuOpen && Rows_default.menuOpen),
          "data-row-key": `workspace:${group.key}`,
          role: "treeitem",
          "aria-expanded": row.expanded,
          onClick: onToggle,
          ...getTriggerProps(workspaceMenuTarget === void 0 ? void 0 : { kind: "workspace", value: { ...workspaceMenuTarget, displayTitle: label } }, void 0, menuOpener),
          draggable: drag !== void 0,
          onDragStart: drag === void 0 ? void 0 : (e) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", row.key);
            drag.start();
            dragPreview.start(e);
          },
          onDragEnd: () => {
            if (dragPreview.clear()) drag?.end();
          },
          children: [
            remote === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: clsx(Rows_default.slot, Rows_default.folder, active && Rows_default.folderActive), children: row.expanded ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_client3.IconFolderOpenRegular, {}) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_client3.IconFolderCloseRegular, {}) }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_client3.Tooltip, { label: remote.tooltip, side: "bottom", delayMs: 300, portal: true, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
              "span",
              {
                className: clsx(Rows_default.slot, Rows_default.folder, active && Rows_default.folderActive),
                role: "img",
                "aria-label": remote.ariaLabel,
                "data-remote-workspace": remote.pcNodeId,
                children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(RemoteCloudIcon, {})
              }
            ) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: clsx(Rows_default.slot, Rows_default.chevron), children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_client3.IconTriangleRightFillRegular, { className: clsx(Rows_default.arrow, row.expanded && Rows_default.arrowOpen) }) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: Rows_default.projectText, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: Rows_default.title, children: label }) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: Rows_default.rowActions, children: [
              workspaceMenuTarget !== void 0 && renderFactorySlot("contextMenu.button", {
                target: { kind: "workspace", value: { ...workspaceMenuTarget, displayTitle: label } },
                label: t("actions.workspace.aria", { name: label }),
                size: "row",
                opener: menuOpener
              }),
              create !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_client3.Tooltip, { label: t("actions.newSession"), shortcutKeys: newShortcut?.keys, side: "bottom", align: "end", delayMs: 500, portal: true, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                "button",
                {
                  type: "button",
                  className: Rows_default.iconButton,
                  "aria-keyshortcuts": newShortcut?.aria,
                  "aria-label": t("actions.newSession.aria", { name: label }),
                  onClick: (e) => {
                    e.stopPropagation();
                    create();
                  },
                  children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_client3.IconNewChatOutlineRegular, { size: 14 })
                }
              ) })
            ] })
          ]
        }
      );
      if (row.createdAt === void 0) return ownRow;
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
        import_client3.HoverCard,
        {
          anchor: ownRow,
          content: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            WorkspaceHoverContent,
            {
              label: row.label,
              cwd: row.cwd === void 0 ? void 0 : abbreviateHomePath(row.cwd, home),
              createdAt: row.createdAt,
              t
            }
          ),
          openDelayMs: 800,
          grouped: true,
          disabled: menuOpen,
          copyText: row.cwd,
          copyLabel: t("copy"),
          copiedLabel: t("hover.copied")
        }
      );
    }
    function assertNever2(value) {
      throw new Error(`unknown pending interaction: ${String(value)}`);
    }
    function sessionStatuses(node, t) {
      const subagents = node.runningSubagentCount === 0 ? void 0 : {
        state: "ongoing",
        label: t(
          node.runningSubagentCount === 1 ? "status.subagentsRunning.one" : "status.subagentsRunning.other",
          { n: node.runningSubagentCount }
        )
      };
      let pending;
      switch (node.pendingInteraction) {
        case "approval":
          pending = {
            state: "warning",
            label: t("status.waitingApproval"),
            trailingLabel: t("status.compact.approval")
          };
          break;
        case "plan-review":
          pending = {
            state: "warning",
            label: t("status.planReview"),
            trailingLabel: t("status.compact.planReview")
          };
          break;
        case "question":
          pending = {
            state: "warning",
            label: t("status.waitingAnswer"),
            trailingLabel: t("status.compact.answer")
          };
          break;
        case void 0:
          break;
        /* v8 ignore next -- closed PendingInteractionStatus union */
        default:
          return assertNever2(node.pendingInteraction);
      }
      const completion = node.failed ? { state: "error", label: t("status.failed") } : { state: "done", label: t("status.unread") };
      const unread = node.completed ? [completion] : [];
      if (pending !== void 0) return subagents === void 0 ? [pending, ...unread] : [pending, subagents, ...unread];
      if (node.running) {
        const primary = { state: "ongoing", label: t("status.running") };
        return subagents === void 0 ? [primary, ...unread] : [primary, subagents, ...unread];
      }
      if (subagents !== void 0) return [subagents, ...unread];
      if (node.completed) return [completion];
      return [{ state: "idle", label: t("status.idle") }];
    }
    function SessionStatusDots({ statuses }) {
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_client3.StateDot, { state: statuses[0].state }),
        statuses.map((status) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: Rows_default.visuallyHidden, children: status.label }, status.label))
      ] });
    }
    function PinnedIndicator({ t }) {
      const label = t("row.pinned");
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: Rows_default.pinIndicator, role: "img", "aria-label": label, title: label, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_client3.IconPinFillRegular, { size: 14 }) });
    }
    function SessionHoverContent({ node, cwd, now, renderSlot, t }) {
      const statuses = sessionStatuses(node.archived ? { ...node, completed: false } : node, t).filter((status) => !(node.archived && status.state === "idle"));
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: Rows_default.hoverContent, children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: Rows_default.hoverTitle, children: displayTitle(node, t) }),
        cwd !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: Rows_default.hoverPath, children: cwd }),
        !node.blank && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: Rows_default.hoverTime, children: hoverTimeLabel(node.updatedAt, now, t) }),
        renderSlot("sidebar.session.row.hover", { sessionId: node.id }),
        statuses.map((status) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: Rows_default.hoverStatus, children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_client3.StateDot, { state: status.state }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: status.label })
        ] }, status.label)),
        node.archived && /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: clsx(Rows_default.hoverStatus, Rows_default.hoverArchived), children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_client3.IconArchiveOutlineRegular, { size: 14 }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t("row.archived") })
        ] })
      ] });
    }
    function SessionNodeItem({
      node,
      currentId,
      now,
      onOpen,
      onRenameRequest,
      renderSlot,
      renderFactorySlot,
      useContextMenuOpener,
      useContextMenu,
      onReveal,
      drag,
      home,
      useSessionAccess,
      t
    }) {
      const { getTriggerProps } = useContextMenu();
      const row = node;
      const title = displayTitle(node, t);
      const selected = node.id === currentId;
      const statuses = sessionStatuses(node, t);
      const primaryStatus = statuses[0];
      const showStatus = primaryStatus.state !== "idle";
      const renamable = useSessionAccess(node.id, "session/rename");
      const reorderable = useSessionAccess(node.id, "workspace/insertSessionBefore");
      const draggable = !row.blank && !row.archived;
      const reorderDraggable = draggable && drag !== void 0 && reorderable;
      const menuOpener = (0, import_react2.useId)();
      const menuOpen = useContextMenuOpener((opener) => opener === menuOpener);
      const dragPreview = (0, import_client3.useRowDragPreview)(Rows_default.dragPreview, DRAG_PREVIEW_PROPERTIES);
      const rowRef = (0, import_react2.useRef)(null);
      const titleRef = (0, import_react2.useRef)(null);
      const renameArmed = (0, import_react2.useRef)(false);
      const disarmRename = (0, import_react2.useRef)(() => {
        renameArmed.current = false;
      }).current;
      const marquee = (0, import_client3.useHoverMarquee)(titleRef, { hold: menuOpen });
      (0, import_react2.useEffect)(() => {
        if (onReveal === void 0) return;
        rowRef.current?.scrollIntoView({ block: "nearest" });
        onReveal(node);
      }, [node, onReveal]);
      const armRename = (0, import_react2.useCallback)((e) => {
        if (e.detail !== 1) return;
        renameArmed.current = true;
        window.addEventListener("blur", disarmRename, { once: true });
      }, [disarmRename]);
      const requestRename = (0, import_react2.useCallback)((e) => {
        e.stopPropagation();
        if (!renameArmed.current) return;
        renameArmed.current = false;
        onRenameRequest(node.id, row.title);
      }, [node.id, onRenameRequest, row.title]);
      const ownRow = /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
        "div",
        {
          ref: rowRef,
          "data-row-key": `session:${node.id}`,
          className: clsx(
            Rows_default.sessionRow,
            selected && Rows_default.selected,
            menuOpen && Rows_default.menuOpen,
            row.archived && Rows_default.archived,
            drag?.marker === "before" && Rows_default.dropBefore,
            drag?.marker === "after" && Rows_default.dropAfter
          ),
          role: "treeitem",
          "aria-selected": selected,
          "aria-description": row.archived ? t("toast.archivedNotOpenable") : void 0,
          tabIndex: 0,
          onClick: () => {
            onOpen(node.id);
          },
          ...getTriggerProps(row.blank ? void 0 : { kind: "session", value: { sessionId: node.id, displayTitle: row.title } }, { onKeyDown: (event) => {
            if (event.target !== event.currentTarget || event.key !== "Enter" && event.key !== " ") return;
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            event.preventDefault();
            onOpen(node.id);
          } }, menuOpener),
          onPointerEnter: marquee.onPointerEnter,
          onPointerLeave: marquee.onPointerLeave,
          draggable,
          onDragStart: !draggable ? void 0 : (e) => {
            e.dataTransfer.effectAllowed = reorderDraggable ? "copyMove" : "copy";
            e.dataTransfer.setData(SESSION_DRAG_TYPE, node.id);
            if (reorderDraggable) {
              e.dataTransfer.setData("text/plain", node.id);
              drag.start();
            }
            dragPreview.start(e);
          },
          onDragEnd: (e) => {
            if (dragPreview.clear()) drag?.end(e.dataTransfer.dropEffect === "copy");
          },
          onDragOver: drag === void 0 ? void 0 : (e) => {
            if (!drag.active) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            drag.hover(rowHalf(e));
          },
          onDrop: drag === void 0 ? void 0 : (e) => {
            if (!drag.active) return;
            e.preventDefault();
            drag.drop(rowHalf(e));
          },
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: Rows_default.slot, children: !row.archived && !row.blank && (showStatus ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(SessionStatusDots, { statuses }) : renderSlot("sidebar.session.row.leading", { sessionId: node.id })) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
              import_client3.MarqueeText,
              {
                ref: titleRef,
                className: Rows_default.title,
                onMouseDown: armRename,
                onDoubleClick: row.blank || !renamable ? void 0 : requestRename,
                children: title
              }
            ),
            !row.blank && /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: Rows_default.rowResting, children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                "span",
                {
                  className: clsx(Rows_default.time, primaryStatus.trailingLabel === void 0 && Rows_default.timestamp),
                  "aria-hidden": primaryStatus.trailingLabel === void 0 ? void 0 : true,
                  children: primaryStatus.trailingLabel ?? timeLabel(row.updatedAt, now, t)
                }
              ),
              renderSlot("sidebar.session.row.trailing", { sessionId: node.id }),
              row.pinned && !row.archived && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(PinnedIndicator, { t })
            ] }),
            !row.blank && /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: Rows_default.rowActions, onClick: (e) => {
              e.stopPropagation();
            }, children: [
              renderFactorySlot("contextMenu.button", {
                target: { kind: "session", value: { sessionId: node.id, displayTitle: row.title } },
                label: t("actions.session.aria", { name: title }),
                size: "row",
                opener: menuOpener
              }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: Rows_default.rowQuickActions, children: renderSlot("sidebar.workspaces.session.row.action", { sessionId: node.id, displayTitle: row.title }) })
            ] })
          ]
        }
      );
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
        import_client3.HoverCard,
        {
          anchor: ownRow,
          content: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            SessionHoverContent,
            {
              node,
              cwd: row.cwd === void 0 ? void 0 : abbreviateHomePath(row.cwd, home),
              now,
              renderSlot,
              t
            }
          ),
          openDelayMs: 800,
          grouped: true,
          disabled: menuOpen || drag?.active === true,
          copyText: row.blank || row.title === "" ? void 0 : row.title,
          copyLabel: t("copy"),
          copiedLabel: t("hover.copied")
        }
      );
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/rows/SearchResultItem.tsx
    var import_client5 = require("@deepseek-ai/dsh-client-ui-primitives/client");

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/rows/Rows.tsx
    var import_react3 = require("react");
    var import_client4 = require("@deepseek-ai/dsh-client-ui-primitives/client");
    var import_jsx_runtime3 = require("react/jsx-runtime");
    function displayTitle2(node, t) {
      return node.blank ? t("session.new") : node.title || t("session.untitled");
    }
    function hoverTimeLabel2(updatedAt, now, t) {
      const { unit, n } = (0, import_client4.relativeTime)(updatedAt, now);
      return unit === "now" ? t("time.now") : t("time.ago", { t: t(`time.${unit}`, { n }) });
    }
    function assertNever3(value) {
      throw new Error(`unknown pending interaction: ${String(value)}`);
    }
    function sessionStatuses2(node, t) {
      const subagents = node.runningSubagentCount === 0 ? void 0 : {
        state: "ongoing",
        label: t(
          node.runningSubagentCount === 1 ? "status.subagentsRunning.one" : "status.subagentsRunning.other",
          { n: node.runningSubagentCount }
        )
      };
      let pending;
      switch (node.pendingInteraction) {
        case "approval":
          pending = {
            state: "warning",
            label: t("status.waitingApproval"),
            trailingLabel: t("status.compact.approval")
          };
          break;
        case "plan-review":
          pending = {
            state: "warning",
            label: t("status.planReview"),
            trailingLabel: t("status.compact.planReview")
          };
          break;
        case "question":
          pending = {
            state: "warning",
            label: t("status.waitingAnswer"),
            trailingLabel: t("status.compact.answer")
          };
          break;
        case void 0:
          break;
        /* v8 ignore next -- closed PendingInteractionStatus union */
        default:
          return assertNever3(node.pendingInteraction);
      }
      const completion = node.failed ? { state: "error", label: t("status.failed") } : { state: "done", label: t("status.unread") };
      const unread = node.completed ? [completion] : [];
      if (pending !== void 0) return subagents === void 0 ? [pending, ...unread] : [pending, subagents, ...unread];
      if (node.running) {
        const primary = { state: "ongoing", label: t("status.running") };
        return subagents === void 0 ? [primary, ...unread] : [primary, subagents, ...unread];
      }
      if (subagents !== void 0) return [subagents, ...unread];
      if (node.completed) return [completion];
      return [{ state: "idle", label: t("status.idle") }];
    }
    function SessionStatusDots2({ statuses }) {
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(import_jsx_runtime3.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(import_client4.StateDot, { state: statuses[0].state }),
        statuses.map((status) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: Rows_default.visuallyHidden, children: status.label }, status.label))
      ] });
    }
    function SessionHoverContent2({ node, cwd, now, renderSlot, t }) {
      const statuses = sessionStatuses2(node.archived ? { ...node, completed: false } : node, t).filter((status) => !(node.archived && status.state === "idle"));
      return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: Rows_default.hoverContent, children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: Rows_default.hoverTitle, children: displayTitle2(node, t) }),
        cwd !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: Rows_default.hoverPath, children: cwd }),
        !node.blank && /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: Rows_default.hoverTime, children: hoverTimeLabel2(node.updatedAt, now, t) }),
        renderSlot("sidebar.session.row.hover", { sessionId: node.id }),
        statuses.map((status) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: Rows_default.hoverStatus, children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(import_client4.StateDot, { state: status.state }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: status.label })
        ] }, status.label)),
        node.archived && /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: clsx(Rows_default.hoverStatus, Rows_default.hoverArchived), children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(import_client4.IconArchiveOutlineRegular, { size: 14 }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { children: t("row.archived") })
        ] })
      ] });
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/rows/SearchResultItem.tsx
    var import_jsx_runtime4 = require("react/jsx-runtime");
    function SearchResultItem({
      result,
      query,
      currentId,
      onOpen,
      onUnarchive,
      useSessionAccess,
      now,
      renderSlot,
      home,
      t
    }) {
      const selected = result.id === currentId;
      const canUnarchive = useSessionAccess(result.id, "workspace/unarchiveSession");
      const statuses = sessionStatuses2(result, t);
      const primaryStatus = statuses[0];
      const title = plainTitle(result.title);
      const workspace = result.workspace || t("group.ungrouped");
      const excerpt = result.field === "title" ? void 0 : result.snippet;
      const ownRow = /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(
        "div",
        {
          className: clsx(Rows_default.searchResultRow, selected && Rows_default.selected, result.archived && Rows_default.archived),
          role: "treeitem",
          "aria-selected": selected,
          "aria-description": result.archived ? t("toast.archivedNotOpenable") : void 0,
          onClick: () => {
            onOpen(result.id);
          },
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: Rows_default.searchResultHeading, children: [
              /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: Rows_default.slot, children: !result.archived && primaryStatus.state !== "idle" && /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(SessionStatusDots2, { statuses }) }),
              /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: Rows_default.searchResultTitle, children: title === "" ? t("session.untitled") : markedText(title, queryRanges(title, query)) }),
              result.archived && canUnarchive && /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: Rows_default.rowActions, children: /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(import_client5.Tooltip, { label: t("actions.unarchive"), side: "bottom", align: "end", delayMs: 500, portal: true, children: /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
                "button",
                {
                  type: "button",
                  className: Rows_default.iconButton,
                  "aria-label": t("menu.unarchiveSession"),
                  onClick: (e) => {
                    e.stopPropagation();
                    onUnarchive(result.id);
                  },
                  children: /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(import_client5.IconUnarchiveOutlineRegular, { size: 14 })
                }
              ) }) })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: Rows_default.searchResultMeta, children: excerpt === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: Rows_default.searchResultWorkspace, children: markedText(workspace, queryRanges(workspace, query)) }) : /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: Rows_default.searchResultSnippet, children: highlightedSnippet(excerpt, result.highlights ?? [], result.field) }) })
          ]
        }
      );
      return /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
        import_client5.HoverCard,
        {
          anchor: ownRow,
          content: /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
            SessionHoverContent2,
            {
              node: result,
              cwd: result.cwd === void 0 ? void 0 : abbreviateHomePath(result.cwd, home),
              now,
              renderSlot,
              t
            }
          ),
          openDelayMs: 800,
          grouped: true,
          copyText: result.title === "" ? void 0 : result.title,
          copyLabel: t("copy"),
          copiedLabel: t("hover.copied")
        }
      );
    }
    var SNIPPET_LEAD_CHARS = 16;
    var NON_WORD = /^[^\p{L}\p{N}\p{M}_]*$/u;
    function leadingMatch(text, ranges) {
      let best = { start: ranges[0]?.start ?? 0, length: 0 };
      let run = best;
      let previousEnd = -Infinity;
      for (const { start, end } of ranges) {
        const joins = start - previousEnd <= PHRASE_GAP && NON_WORD.test(text.slice(previousEnd, start));
        run = joins ? { start: run.start, length: run.length + end - start } : { start, length: end - start };
        if (run.length > best.length) best = run;
        previousEnd = end;
      }
      return best.start;
    }
    function plainTitle(title) {
      return title.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+)/u, "").trim();
    }
    function queryRanges(text, query) {
      const lower = text.toLowerCase();
      if (lower.length !== text.length) return [];
      const found = [];
      for (const term of query.replaceAll('"', " ").toLowerCase().split(/\s+/u)) {
        if (term === "") continue;
        for (let at = lower.indexOf(term); at !== -1; at = lower.indexOf(term, at + 1)) found.push({ start: at, end: at + term.length });
      }
      found.sort((left, right) => left.start - right.start || right.end - left.end);
      const merged = [];
      for (const range of found) {
        const last = merged.at(-1);
        if (last !== void 0 && range.start <= last.end) last.end = Math.max(last.end, range.end);
        else merged.push({ ...range });
      }
      return merged;
    }
    function markedText(text, ranges) {
      const parts = [];
      let cursor = 0;
      for (const { start, end } of ranges) {
        if (start > cursor) parts.push(text.slice(cursor, start));
        parts.push(/* @__PURE__ */ (0, import_jsx_runtime4.jsx)("mark", { className: Rows_default.searchHighlight, children: text.slice(start, end) }, start));
        cursor = end;
      }
      if (cursor < text.length) parts.push(text.slice(cursor));
      return parts;
    }
    var JSON_ESCAPES = { '"': '"', "\\": "\\", "/": "/" };
    function displayedUnit(source) {
      if (source.startsWith("\\u")) return String.fromCharCode(Number.parseInt(source.slice(2), 16));
      const escaped = source.length === 2 && source.startsWith("\\") ? JSON_ESCAPES[source[1]] : void 0;
      return escaped ?? " ";
    }
    function readable(text, field) {
      const units = field === "tool-call" ? /(?:\s|\\[nrt])+|\\(?:u[0-9a-fA-F]{4}|["\\/])/gu : /\s+/gu;
      let shown = "";
      const from = [];
      const to = [];
      let cursor = 0;
      const copy = (until) => {
        for (; cursor < until; cursor += 1) {
          from.push(shown.length);
          to.push(shown.length);
          shown += text[cursor];
        }
      };
      for (const unit of text.matchAll(units)) {
        copy(unit.index);
        const source = unit[0];
        const start = shown.length;
        shown += displayedUnit(source);
        from.push(start);
        to.push(start);
        for (let index = 1; index < source.length; index += 1) {
          from.push(start);
          to.push(shown.length);
        }
        cursor = unit.index + source.length;
      }
      copy(text.length);
      from.push(shown.length);
      to.push(shown.length);
      return { text: shown, from, to };
    }
    function highlightedSnippet(snippet, highlights, field) {
      const shown = readable(snippet, field);
      const ranges = highlights.flatMap(({ start, end }) => end <= start || end > snippet.length ? [] : [{ start: shown.from[start], end: shown.to[end] }]);
      const first = leadingMatch(shown.text, ranges);
      let cursor = first > SNIPPET_LEAD_CHARS ? first - SNIPPET_LEAD_CHARS : 0;
      const unit = shown.text.charCodeAt(cursor);
      if (cursor > 0 && unit >= 56320 && unit <= 57343) cursor -= 1;
      const parts = cursor === 0 ? [] : ["\u2026"];
      for (const { start, end } of ranges) {
        if (start < cursor || end <= start) continue;
        if (start > cursor) parts.push(shown.text.slice(cursor, start));
        parts.push(/* @__PURE__ */ (0, import_jsx_runtime4.jsx)("mark", { className: Rows_default.searchHighlight, children: shown.text.slice(start, end) }, start));
        cursor = end;
      }
      if (cursor < shown.text.length) parts.push(shown.text.slice(cursor));
      return parts;
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/stores.ts
    var import_dsh_client_store = require("@deepseek-ai/dsh-client-store");
    var FLAT_SESSION_ORDER_KEY = "__flat_session_order__";
    function copySessionOrders(orders) {
      return Object.fromEntries(Object.entries(orders).map(([key, order]) => [key, [...order]]));
    }
    function createWorkspaceViewStore() {
      return (0, import_dsh_client_store.defineStore)({
        init: () => ({
          groupBy: "workspace",
          orderBy: "updated",
          groupExpansion: {},
          sessionOrderByAccount: {},
          archivedFilter: "default"
        }),
        persist: "dsh.workspace.view.v5",
        actions: {
          setGroupBy: (d, mode) => {
            d.groupBy = mode;
          },
          setOrderBy: (d, mode, initialOrders) => {
            if (mode === d.orderBy) return;
            d.sessionOrderByAccount = mode === "manual" ? copySessionOrders(initialOrders) : {};
            d.orderBy = mode;
          },
          setGroupExpanded: (d, key, expanded) => {
            d.groupExpansion[key] = expanded;
          },
          retainAccountKeys: (d, workspaceKeys) => {
            const retained = new Set(workspaceKeys);
            d.groupExpansion = Object.fromEntries(
              Object.entries(d.groupExpansion).filter(([key]) => retained.has(key))
            );
            d.sessionOrderByAccount = Object.fromEntries(
              Object.entries(d.sessionOrderByAccount).filter(([key]) => retained.has(key))
            );
            delete d.sessionUpdatedAtByAccount;
          },
          syncSessionOrders: (d, orders) => {
            if (d.orderBy !== "manual") return;
            Object.assign(d.sessionOrderByAccount, copySessionOrders(orders));
          },
          setSessionOrder: (d, accountKey, order, initialOrders) => {
            if (d.orderBy === "updated") d.sessionOrderByAccount = copySessionOrders(initialOrders);
            else Object.assign(d.sessionOrderByAccount, copySessionOrders(initialOrders));
            d.orderBy = "manual";
            d.sessionOrderByAccount[accountKey] = [...order];
          },
          pinSessionOrder: (d, sessionId, accountKeys, source) => {
            const selected = new Set(accountKeys);
            d.sessionOrderByAccount = Object.fromEntries(Object.entries(source.members).map(([key, members]) => {
              const order = reconcileManualOrder(members, d.sessionOrderByAccount[key], source.summaries, source.rowState);
              return [key, selected.has(key) ? [sessionId, ...order.filter((id) => id !== sessionId)] : order];
            }));
          },
          placeForkOrder: (d, childId, sourceId, accountKeys, source) => {
            if (d.orderBy !== "manual") return;
            const selected = new Set(accountKeys);
            for (const [key, members] of Object.entries(source.members)) {
              if (!selected.has(key) || d.sessionOrderByAccount[key]?.includes(childId)) continue;
              const order = reconcileManualOrder(members, d.sessionOrderByAccount[key], source.summaries, source.rowState).filter((id) => id !== childId);
              const at = order.indexOf(sourceId);
              if (at === -1) continue;
              d.sessionOrderByAccount[key] = [...order.slice(0, at), childId, ...order.slice(at)];
            }
          },
          setArchivedFilter: (d, filter) => {
            d.archivedFilter = filter;
          }
        }
      });
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/WorkspacePicker.tsx
    var import_react4 = require("react");
    var import_client6 = require("@deepseek-ai/dsh-client-ui-primitives/client");

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/path-suffix.ts
    function distinguishingPathSuffixes(workspaces) {
      const rows = workspaces.map((workspace) => ({ ...workspace, parts: workspace.path.split(/([\\/])/) }));
      const suffix = (parts, count) => parts.slice(-(2 * count - 1)).join("");
      const suffixes = /* @__PURE__ */ new Map();
      for (const row of rows) {
        const peers = rows.filter((other) => other !== row && other.title === row.title);
        if (peers.length === 0) continue;
        let count = 1;
        while (2 * count - 1 < row.parts.length && (suffix(row.parts, count) === "" || peers.some((peer) => suffix(peer.parts, count) === suffix(row.parts, count)))) count++;
        suffixes.set(row.id, suffix(row.parts, count));
      }
      return suffixes;
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/WorkspacePicker.module.css
    var WorkspacePicker_default = { "modalAction": "raVYpR_modalAction", "modalError": "raVYpR_modalError", "menuStatus": "raVYpR_menuStatus", "pathSuffix": "raVYpR_pathSuffix", "disambiguated": "raVYpR_disambiguated", "title": "raVYpR_title" };

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/WorkspacePicker.tsx
    var import_jsx_runtime5 = require("react/jsx-runtime");
    var ADD_WORKSPACE = "::add-workspace";
    var VISIBLE_WORKSPACE_ROWS = 6;
    function WorkspacePickFlow({
      t,
      open,
      anchorRef,
      useWorkspaces,
      createWorkspace,
      useDirectoryFlow,
      renderDirectoryFlow,
      onPick,
      onClose,
      addOnly = false,
      onBusyChange,
      side = "bottom",
      selectedId,
      ref
    }) {
      const absentAnchor = (0, import_react4.useRef)(null);
      const workspaceSnapshot = useWorkspaces((state) => state);
      const workspaces = workspaceSnapshot.items;
      const showSearch = !addOnly && workspaces.length > 1;
      const [query, setQuery] = (0, import_react4.useState)("");
      if ((!open || !showSearch) && query !== "") setQuery("");
      const [errorOpen, setErrorOpen] = (0, import_react4.useState)(false);
      const [modalError, setModalError] = (0, import_react4.useState)(null);
      const [errorRetryable, setErrorRetryable] = (0, import_react4.useState)(true);
      const [flowOpen, setFlowOpen] = (0, import_react4.useState)(false);
      const [pickingFolder, setPickingFolder] = (0, import_react4.useState)(false);
      const flowBusy = flowOpen || pickingFolder;
      (0, import_react4.useEffect)(() => {
        onBusyChange?.(flowBusy);
      }, [flowBusy, onBusyChange]);
      const adopting = (0, import_react4.useRef)(false);
      const flowAvailable = useDirectoryFlow((occupied) => occupied);
      (0, import_react4.useEffect)(() => {
        if (flowOpen && !flowAvailable) setFlowOpen(false);
      }, [flowOpen, flowAvailable]);
      const addEntries = flowAvailable ? [{ id: ADD_WORKSPACE, label: t("menu.addWorkspace"), icon: /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(import_client6.IconPlusOutlineRegular, { size: 16 }), disabled: flowBusy }] : [];
      const pinAdd = !addOnly && workspaces.length > 0;
      const defaultWorkspaceName = t("workspace.defaultName");
      const listed = (0, import_react4.useMemo)(() => {
        if (!pinAdd) return [];
        const rows = workspaces.map((workspace) => ({
          id: workspace.workspaceId,
          title: workspaceDisplayTitle(workspace.title, defaultWorkspaceName),
          path: workspace.path
        }));
        const suffixes = distinguishingPathSuffixes(rows);
        return rows.map((row) => ({ ...row, suffix: suffixes.get(row.id) }));
      }, [pinAdd, workspaces, defaultWorkspaceName]);
      const searchIndex = (0, import_react4.useMemo)(() => open && showSearch ? new TextSearchIndex(listed, ({ title, path }) => ({ fuzzy: [title], substring: [path] })) : void 0, [open, showSearch, listed]);
      const matching = searchIndex?.search(query) ?? listed;
      const items = pinAdd ? matching.map(({ id, title, path, suffix }) => ({
        id,
        // The title gives way first, so the suffix that tells the rows apart
        // stays visible; the native tooltip carries the full path.
        label: suffix === void 0 ? title : /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("span", { className: WorkspacePicker_default.disambiguated, title: path, children: [
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { className: WorkspacePicker_default.title, children: title }),
          " ",
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { className: WorkspacePicker_default.pathSuffix, children: suffix })
        ] }),
        icon: /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(import_client6.IconFolderCloseRegular, { size: 16 }),
        disabled: flowBusy
      })) : addEntries;
      const menuIsEmpty = !pinAdd && addEntries.length === 0;
      const closeModal = (0, import_react4.useCallback)(() => {
        setErrorOpen(false);
        setModalError(null);
      }, []);
      const adoptDirectory = (path, pickedInFlow) => {
        adopting.current = true;
        setPickingFolder(true);
        return createWorkspace({ path }).then((workspace) => {
          setFlowOpen(false);
          onPick(workspace.workspaceId);
          return true;
        }).catch((reason) => {
          setModalError(reason instanceof Error ? reason.message : String(reason));
          setErrorRetryable(pickedInFlow);
          setFlowOpen(false);
          setErrorOpen(true);
          return false;
        }).finally(() => {
          adopting.current = false;
          setPickingFolder(false);
        });
      };
      (0, import_react4.useImperativeHandle)(ref, () => ({
        adopt: (path) => flowOpen || adopting.current ? Promise.resolve(false) : adoptDirectory(path, false)
      }));
      const openDirectoryFlow = (0, import_react4.useCallback)(() => {
        onClose();
        setErrorOpen(false);
        setModalError(null);
        setFlowOpen(true);
      }, [onClose]);
      const listSettled = addOnly || workspaceSnapshot.phase === "ready";
      const addIsTheOnlyEntry = !pinAdd && listSettled && addEntries.length === 1;
      (0, import_react4.useEffect)(() => {
        if (open && addIsTheOnlyEntry && !flowBusy) openDirectoryFlow();
      }, [open, addIsTheOnlyEntry, flowBusy, openDirectoryFlow]);
      const flowOwner = {
        open: flowOpen,
        busy: pickingFolder,
        onPicked: (path) => {
          void adoptDirectory(path, true);
        },
        onCancel: () => {
          setFlowOpen(false);
        },
        onError: (message) => {
          setFlowOpen(false);
          setModalError(message);
          setErrorRetryable(true);
          setErrorOpen(true);
        }
      };
      const handleSelect = (0, import_react4.useCallback)((id) => {
        if (id === ADD_WORKSPACE) {
          openDirectoryFlow();
          return;
        }
        onPick(id);
      }, [onPick, openDirectoryFlow]);
      return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(import_jsx_runtime5.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
          import_client6.Menu,
          {
            open: open && !addIsTheOnlyEntry && !menuIsEmpty,
            anchor: null,
            items,
            ...pinAdd ? { footer: addEntries } : {},
            search: showSearch ? {
              label: t("picker.search"),
              value: query,
              onChange: setQuery,
              emptyMessage: t("picker.noResults"),
              skipAutoFocusOnTouch: true
            } : void 0,
            maxVisibleRows: pinAdd ? VISIBLE_WORKSPACE_ROWS : void 0,
            selectedId,
            onSelect: handleSelect,
            onClose,
            side,
            portal: true,
            anchorRef: anchorRef ?? absentAnchor
          }
        ),
        open && !addIsTheOnlyEntry && !menuIsEmpty && workspaceSnapshot.phase === "pending" && /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("div", { className: WorkspacePicker_default.menuStatus, role: "status", children: t("picker.loading") }),
        renderDirectoryFlow(flowOwner),
        /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
          import_client6.Modal,
          {
            open: errorOpen,
            onClose: closeModal,
            closeLabel: t("close"),
            title: t("folderError.title"),
            footer: /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(import_jsx_runtime5.Fragment, { children: [
              /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(import_client6.Button, { variant: "outline", className: WorkspacePicker_default.modalAction, onClick: closeModal, children: t("cancel") }),
              errorRetryable && /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(import_client6.Button, { variant: "primary", className: WorkspacePicker_default.modalAction, disabled: !flowAvailable, onClick: openDirectoryFlow, children: t("folderError.retry") })
            ] }),
            children: /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("div", { className: WorkspacePicker_default.modalError, role: "alert", children: modalError })
          }
        )
      ] });
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/adapted/PcGroupRow.tsx
    var import_client7 = require("@deepseek-ai/dsh-client-ui-primitives/client");

    // packages/plugin-remote-agents/src/client/native-workspaces/adapted/PcRow.module.css
    var PcRow_default = { "pcRow": "raaoXj_pcRow", "pcIcon": "raaoXj_pcIcon", "status": "raaoXj_status", "online": "raaoXj_online", "role": "raaoXj_role", "empty": "raaoXj_empty" };

    // packages/plugin-remote-agents/src/client/native-workspaces/adapted/PcGroupRow.tsx
    var import_jsx_runtime6 = require("react/jsx-runtime");
    function contactText(lastContact, t) {
      if (lastContact === null) return t("no contact yet");
      try {
        return new Date(lastContact).toLocaleString();
      } catch {
        return new Date(lastContact).toISOString();
      }
    }
    function PcIcon() {
      return /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("svg", { width: "16", height: "16", viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true", children: [
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("rect", { x: "1.8", y: "2.8", width: "12.4", height: "8.2", rx: "1.4", stroke: "currentColor", strokeWidth: "1.2" }),
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("path", { d: "M5.4 13.2h5.2M8 11v2.2", stroke: "currentColor", strokeWidth: "1.2", strokeLinecap: "round" })
      ] });
    }
    function PcGroupRow({
      pc,
      expanded,
      t,
      dragging = false,
      onToggle,
      onDragStart,
      onDragEnd,
      onReorderKey
    }) {
      const status = pc.reachable ? t("Online") : t("Offline");
      const statusTooltip = t("{label}: {status} \xB7 last contact {time}", {
        label: pc.label,
        status,
        time: contactText(pc.lastContact, t)
      });
      const reorderHint = t("Reorder {label} with Alt+Arrow Up or Down", { label: pc.label });
      return /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)(
        "div",
        {
          className: clsx(Rows_default.projectRow, PcRow_default.pcRow, dragging && Rows_default.dragPreview),
          "data-row-key": `pc:${pc.nodeId}`,
          "data-ra-pc-group": pc.nodeId,
          role: "treeitem",
          "aria-expanded": expanded,
          "aria-label": `${statusTooltip}. ${reorderHint}`,
          title: statusTooltip,
          tabIndex: 0,
          draggable: true,
          onClick: onToggle,
          onKeyDown: (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onToggle();
              return;
            }
            if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
              event.preventDefault();
              event.stopPropagation();
              onReorderKey(event.key === "ArrowUp" ? -1 : 1);
            }
          },
          onDragStart,
          onDragEnd,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: clsx(Rows_default.slot, Rows_default.folder, PcRow_default.pcIcon), children: /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(PcIcon, {}) }),
            /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: clsx(Rows_default.slot, Rows_default.chevron), children: /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(import_client7.IconTriangleRightFillRegular, { className: clsx(Rows_default.arrow, expanded && Rows_default.arrowOpen) }) }),
            /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: Rows_default.projectText, children: /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: Rows_default.title, children: pc.label }) }),
            pc.role === void 0 || pc.role === "" ? null : /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: PcRow_default.role, children: t(pc.role) }),
            /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(import_client7.Tooltip, { label: statusTooltip, side: "bottom", align: "end", delayMs: 500, portal: true, children: /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: clsx(PcRow_default.status, pc.reachable && PcRow_default.online), children: status.toLowerCase() }) })
          ]
        }
      );
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/presentation-order.ts
    var PC_ORDER_STORAGE_KEY = "dsh.remoteAgents.workspacePcOrder.v1";
    function emptyPresentationOrder() {
      return { version: 1, groups: [] };
    }
    function parsePresentationOrder(raw) {
      let value = raw;
      if (typeof raw === "string") {
        try {
          value = JSON.parse(raw);
        } catch {
          return emptyPresentationOrder();
        }
      }
      if (typeof value !== "object" || value === null) return emptyPresentationOrder();
      const record = value;
      if (!Array.isArray(record.groups)) return emptyPresentationOrder();
      const seen = /* @__PURE__ */ new Set();
      const groups = [];
      for (const item of record.groups) {
        if (typeof item !== "object" || item === null) continue;
        const entry = item;
        if (typeof entry.nodeId !== "string" || entry.nodeId === "" || seen.has(entry.nodeId)) continue;
        if (typeof entry.index !== "number" || !Number.isFinite(entry.index)) continue;
        const after = typeof entry.afterWorkspaceId === "string" && entry.afterWorkspaceId !== "" ? entry.afterWorkspaceId : void 0;
        const before = typeof entry.beforeWorkspaceId === "string" && entry.beforeWorkspaceId !== "" ? entry.beforeWorkspaceId : void 0;
        seen.add(entry.nodeId);
        groups.push({
          nodeId: entry.nodeId,
          ...after === void 0 ? {} : { afterWorkspaceId: after },
          ...before === void 0 ? {} : { beforeWorkspaceId: before },
          index: entry.index
        });
      }
      return { version: 1, groups };
    }
    function orderTopLevel(localWorkspaceIds, pcNodeIds, entries) {
      const locals = [...localWorkspaceIds];
      const position = new Map(locals.map((id, i) => [id, i]));
      const gaps = Array.from(
        { length: locals.length + 1 },
        () => []
      );
      const present = new Set(pcNodeIds);
      const stored = /* @__PURE__ */ new Map();
      for (const entry of entries) {
        if (present.has(entry.nodeId) && !stored.has(entry.nodeId)) stored.set(entry.nodeId, entry);
      }
      for (const nodeId of pcNodeIds) {
        const entry = stored.get(nodeId);
        if (entry === void 0) {
          gaps[0].push({ nodeId, index: Number.MAX_SAFE_INTEGER });
          continue;
        }
        const after = entry.afterWorkspaceId === void 0 ? -1 : position.get(entry.afterWorkspaceId) ?? -1;
        const before = entry.beforeWorkspaceId === void 0 ? -1 : position.get(entry.beforeWorkspaceId) ?? -1;
        const gap = after >= 0 ? after + 1 : before >= 0 ? before : 0;
        gaps[gap].push({ nodeId, index: entry.index });
      }
      const sequence = [];
      for (let gap = 0; gap <= locals.length; gap += 1) {
        const sorted = [...gaps[gap]].sort(
          (a, b) => a.index - b.index || a.nodeId.localeCompare(b.nodeId)
        );
        for (const pc of sorted) sequence.push({ kind: "pc", nodeId: pc.nodeId });
        if (gap < locals.length) sequence.push({ kind: "local", workspaceId: locals[gap] });
      }
      return sequence;
    }
    function entriesFromTopLevel(sequence, localWorkspaceIds) {
      const locals = [...localWorkspaceIds];
      const entries = [];
      const indices = /* @__PURE__ */ new Map();
      let gap = 0;
      for (const item of sequence) {
        if (item.kind === "local") {
          const at = locals.indexOf(item.workspaceId);
          gap = at === -1 ? gap : at + 1;
          continue;
        }
        const index = indices.get(gap) ?? 0;
        indices.set(gap, index + 1);
        entries.push({
          nodeId: item.nodeId,
          ...gap > 0 ? { afterWorkspaceId: locals[gap - 1] } : {},
          ...gap < locals.length ? { beforeWorkspaceId: locals[gap] } : {},
          index
        });
      }
      return entries;
    }
    function sameItem(a, b) {
      return a.kind === b.kind && (a.kind === "local" ? a.workspaceId === b.workspaceId : a.nodeId === b.nodeId);
    }
    function movePcTo(entries, localWorkspaceIds, pcNodeIds, nodeId, target) {
      if (!pcNodeIds.includes(nodeId)) return [...entries];
      const sequence = orderTopLevel(localWorkspaceIds, pcNodeIds, entries);
      const sourceIndex = sequence.findIndex((item) => item.kind === "pc" && item.nodeId === nodeId);
      if (sourceIndex === -1) return [...entries];
      const moving = sequence[sourceIndex];
      const remaining = sequence.filter((_, index) => index !== sourceIndex);
      const targetIndex = remaining.findIndex((item) => sameItem(item, target.item));
      if (targetIndex === -1) {
        if (target.item.kind === "pc" && target.item.nodeId === nodeId) return [...entries];
        return [...entries];
      }
      const insertAt = target.kind === "before" ? targetIndex : targetIndex + 1;
      remaining.splice(insertAt, 0, moving);
      return entriesFromTopLevel(remaining, localWorkspaceIds);
    }
    function movePcByStep(entries, localWorkspaceIds, pcNodeIds, nodeId, delta) {
      if (!pcNodeIds.includes(nodeId)) return [...entries];
      const sequence = orderTopLevel(localWorkspaceIds, pcNodeIds, entries);
      const sourceIndex = sequence.findIndex((item) => item.kind === "pc" && item.nodeId === nodeId);
      const targetIndex = sourceIndex + delta;
      if (sourceIndex === -1 || targetIndex < 0 || targetIndex >= sequence.length) return [...entries];
      const next = [...sequence];
      const [moving] = next.splice(sourceIndex, 1);
      next.splice(targetIndex, 0, moving);
      return entriesFromTopLevel(next, localWorkspaceIds);
    }
    function movePcToLocal(entries, localWorkspaceIds, pcNodeIds, nodeId, localWorkspaceId, side) {
      return movePcTo(entries, localWorkspaceIds, pcNodeIds, nodeId, {
        kind: side,
        item: { kind: "local", workspaceId: localWorkspaceId }
      });
    }
    function resolveWorkspaceDragEnd(boundary, over) {
      if (boundary !== null) return { kind: "boundary", target: boundary };
      if (over !== null) return { kind: "host", target: over };
      return { kind: "none" };
    }
    function browserOrderStorage() {
      try {
        if (typeof window === "undefined" || window.localStorage === void 0) return void 0;
        return window.localStorage;
      } catch {
        return void 0;
      }
    }
    function createPresentationOrderStore(storage, key = PC_ORDER_STORAGE_KEY) {
      let state = emptyPresentationOrder();
      try {
        const raw = storage?.getItem(key) ?? null;
        if (raw !== null) state = parsePresentationOrder(raw);
      } catch {
        state = emptyPresentationOrder();
      }
      const listeners = /* @__PURE__ */ new Set();
      const publish = (groups) => {
        state = { version: 1, groups };
        try {
          storage?.setItem(key, JSON.stringify(state));
        } catch {
        }
        for (const listener of [...listeners]) listener();
      };
      return {
        getSnapshot: () => state,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        entries: () => state.groups,
        moveTo: (localWorkspaceIds, pcNodeIds, nodeId, target) => {
          publish(movePcTo(state.groups, localWorkspaceIds, pcNodeIds, nodeId, target));
        },
        moveToLocal: (localWorkspaceIds, pcNodeIds, nodeId, localWorkspaceId, side) => {
          publish(
            movePcToLocal(state.groups, localWorkspaceIds, pcNodeIds, nodeId, localWorkspaceId, side)
          );
        },
        moveByStep: (localWorkspaceIds, pcNodeIds, nodeId, delta) => {
          publish(movePcByStep(state.groups, localWorkspaceIds, pcNodeIds, nodeId, delta));
        },
        replace: (groups) => {
          publish(groups);
        },
        reset: () => {
          publish([]);
        }
      };
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/workspace-view.ts
    var TITLE_PREFIX = "\u2601 ";
    function remoteWorkspaceDisplayTitle(item) {
      const hostName = item.remote?.hostName;
      if (hostName === void 0) return item.title;
      let title = item.title;
      if (title.startsWith(TITLE_PREFIX)) title = title.slice(TITLE_PREFIX.length);
      const suffix = ` \xB7 ${hostName}`;
      if (title.endsWith(suffix)) title = title.slice(0, -suffix.length);
      return title || item.title;
    }
    function splitRemoteWorkspaces(items) {
      const local = [];
      const remoteByPc = /* @__PURE__ */ new Map();
      for (const item of items) {
        const nodeId = item.remote?.nodeId;
        if (typeof nodeId === "string" && nodeId !== "") {
          const list = remoteByPc.get(nodeId);
          if (list === void 0) remoteByPc.set(nodeId, [item]);
          else list.push(item);
        } else {
          local.push(item);
        }
      }
      return { local, remoteByPc };
    }
    function workspaceViewAccountKeys(storedWorkspaces, bucketKeys) {
      return [...bucketKeys, ...storedWorkspaces.map((workspace) => workspace.workspaceId)];
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/adapted/WorkspaceBrowser.tsx
    var import_jsx_runtime7 = require("react/jsx-runtime");
    var NOOP_SUBSCRIBE = () => () => void 0;
    var EMPTY_PCS = [];
    var EMPTY_ORDER = { version: 1, groups: [] };
    var EMPTY_EXPANSION = {};
    var SEARCH_DEBOUNCE_MS = 150;
    var SEARCH_QUERY_MAX_CODE_UNITS = 500;
    var SESSION_WATERMARK_BASE = 5;
    var SESSION_WATERMARK_AUTO_MAX = 50;
    function watermarkRows(sessions, watermark) {
      let count = 0;
      const rows = sessions.filter((session) => {
        if (session.blank) return true;
        count += 1;
        return count <= watermark;
      });
      return { rows, hiddenCount: sessions.length - rows.length };
    }
    function requiredWatermark(sessions, current, revealSessionId) {
      let index = 0;
      let required = 0;
      for (const session of sessions) {
        if (session.blank) continue;
        index += 1;
        const attention = index <= SESSION_WATERMARK_AUTO_MAX && (session.running || session.runningSubagentCount > 0 || session.pendingInteraction !== void 0 || session.completed || session.id === current);
        if (attention || session.id === revealSessionId) required = index;
      }
      return required;
    }
    function raiseWatermarks(marks, required) {
      let raised = marks;
      for (const [key, watermark] of required) {
        if (watermark > (raised[key] ?? SESSION_WATERMARK_BASE)) raised = { ...raised, [key]: watermark };
      }
      return raised;
    }
    function sanitizeSearchQuery(value) {
      const withoutNul = value.replaceAll("\0", "");
      if (withoutNul.length <= SEARCH_QUERY_MAX_CODE_UNITS) return withoutNul;
      let end = SEARCH_QUERY_MAX_CODE_UNITS;
      const last = withoutNul.charCodeAt(end - 1);
      const next = withoutNul.charCodeAt(end);
      if (last >= 55296 && last <= 56319 && next >= 56320 && next <= 57343) end--;
      return withoutNul.slice(0, end);
    }
    function useNativeDragAcceptance(active) {
      (0, import_react5.useEffect)(() => {
        if (!active) return;
        const acceptDrag = (event) => {
          event.preventDefault();
          if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "move";
        };
        const acceptDrop = (event) => {
          event.preventDefault();
        };
        document.addEventListener("dragover", acceptDrag);
        document.addEventListener("drop", acceptDrop);
        return () => {
          document.removeEventListener("dragover", acceptDrag);
          document.removeEventListener("drop", acceptDrop);
        };
      }, [active]);
    }
    function ViewOptionsMenu({ groupBy, orderBy, archivedFilter, onGroupPick, onOrderPick, onArchivedFilterPick, t }) {
      const [open, setOpen] = (0, import_react5.useState)(false);
      const closeOptions = (0, import_react5.useCallback)(() => {
        setOpen(false);
      }, []);
      const selectOption = (0, import_react5.useCallback)((id) => {
        if (id === "workspace" || id === "workspace-tree" || id === "flat") onGroupPick(id);
        else if (id === "manual" || id === "updated") onOrderPick(id);
        else if (id === "hide-archived") onArchivedFilterPick("default");
        else if (id === "show-archived") onArchivedFilterPick("show");
        else if (id === "only-archived") onArchivedFilterPick("only");
        setOpen(false);
      }, [onArchivedFilterPick, onGroupPick, onOrderPick]);
      return /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
        import_client8.Menu,
        {
          open,
          onClose: closeOptions,
          items: [
            { type: "label", id: "group-by", text: t("groupBy.label") },
            { id: "workspace", label: t("groupBy.workspace"), icon: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconFolderCloseRegular, {}) },
            { id: "workspace-tree", label: t("groupBy.workspaceTree"), icon: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconWorkspaceTreeOutlineRegular, {}) },
            { id: "flat", label: t("groupBy.flat"), icon: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconFlatListOutlineRegular, {}) },
            { type: "separator", id: "order-by-separator" },
            { type: "label", id: "order-by", text: t("orderBy.label") },
            { id: "manual", label: t("orderBy.manual"), icon: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconChevronsUpDownOutlineRegular, {}) },
            { id: "updated", label: t("orderBy.updated"), icon: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconClockOutlineRegular, {}) },
            { type: "separator", id: "archived-filter-separator" },
            { type: "label", id: "filter-by", text: t("filterBy.label") },
            { id: "hide-archived", label: t("viewOptions.hideArchived"), icon: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconArchiveOffOutlineRegular, {}) },
            { id: "show-archived", label: t("viewOptions.showArchived"), icon: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconQueueOutlineRegular, {}) },
            { id: "only-archived", label: t("viewOptions.onlyArchived"), icon: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconArchiveCheckOutlineRegular, {}) }
          ],
          selectedIds: [
            groupBy,
            orderBy,
            { default: "hide-archived", show: "show-archived", only: "only-archived" }[archivedFilter]
          ],
          onSelect: selectOption,
          align: "end",
          dense: true,
          listClassName: WorkspaceBrowser_default.viewOptionsMenu,
          portal: true,
          anchor: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.Tooltip, { label: t("viewOptions.label"), side: "bottom", delayMs: 500, portal: true, children: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
            "button",
            {
              type: "button",
              className: clsx(WorkspaceBrowser_default.iconButton, WorkspaceBrowser_default.wide),
              "aria-label": t("viewOptions.label"),
              onClick: () => {
                setOpen((v) => !v);
              },
              children: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconSlidersTwoOutlineRegular, {})
            }
          ) })
        }
      );
    }
    function sessionDragOrder(order, rows, drag, over) {
      const source = rows.find((row) => row.id === drag.sessionId);
      const target = rows.find((row) => row.id === over.id);
      if (source === void 0 || target === void 0 || source.blank || source.pinned !== drag.pinned || target.pinned !== drag.pinned || source.id === target.id || !order.includes(source.id)) return;
      const section = rows.filter((row) => row.pinned === drag.pinned);
      const sourceIndex = section.findIndex((row) => row.id === source.id);
      const withoutSource = section.filter((row) => row.id !== source.id);
      const insertAt = withoutSource.findIndex((row) => row.id === target.id) + (over.half === "after" ? 1 : 0);
      if (insertAt === sourceIndex) return;
      const next = order.filter((id) => id !== source.id);
      const targetIndex = next.indexOf(target.id);
      if (targetIndex === -1) return;
      next.splice(targetIndex + (over.half === "after" ? 1 : 0), 0, source.id);
      return pinCurrentBlank(next, rows.find((row) => row.blank)?.id);
    }
    function workspaceGroupHalf(e) {
      const rect = e.currentTarget.getBoundingClientRect();
      return e.clientY < rect.top + rect.height / 2 ? "before" : "after";
    }
    function EmptySessions({ rowState, onLeaveArchivedOnly, t }) {
      const archivedOnly = rowState.archivedFilter === "only";
      return /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: WorkspaceBrowser_default.emptyState, "data-row-key": "empty", children: [
        archivedOnly ? /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconArchiveOutlineRegular, { size: 24 }) : /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconQueueOutlineRegular, { size: 24 }),
        /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { children: archivedOnly ? t("empty.noneArchived") : t("empty.none") }),
        archivedOnly && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("button", { type: "button", className: WorkspaceBrowser_default.emptyAction, onClick: onLeaveArchivedOnly, children: t("empty.viewOthers") })
      ] });
    }
    function withinGroupOf(parents, key, root) {
      for (let owner = key; owner !== void 0; owner = parents.get(owner)) {
        if (owner === root) return true;
      }
      return false;
    }
    function GroupProjectRow({ group, parents, dropWatermarks, setGroupExpanded, startSession, ...rest }) {
      const toggle = (0, import_react5.useCallback)(() => {
        if (group.expanded) dropWatermarks((key) => withinGroupOf(parents, key, group.key));
        setGroupExpanded(group.key, !group.expanded);
      }, [dropWatermarks, group.expanded, group.key, parents, setGroupExpanded]);
      const create = (0, import_react5.useCallback)((workspaceId) => {
        setGroupExpanded(group.key, true);
        startSession(workspaceId);
      }, [group.key, setGroupExpanded, startSession]);
      return /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(ProjectRowItem, { ...rest, group, onToggle: toggle, onCreate: create });
    }
    function SessionTree({
      list,
      useSessionStatus,
      startSession,
      open,
      workspaces,
      ungroupedSessionIds,
      rowState,
      onLeaveArchivedOnly,
      workspaceReady,
      animationResetKey,
      usePanelInfo,
      useSessionAccess,
      useWorkspaceAccess,
      onSessionRenameRequest,
      renderSlot,
      renderFactorySlot,
      useContextMenuOpener,
      useContextMenu,
      insertWorkspaceBefore,
      nestWorkspaces,
      groupExpansion,
      setGroupExpanded,
      setSessionOrder,
      home,
      t,
      revealSessionId,
      onSessionRevealed,
      shortcuts,
      remotePcTrees,
      native,
      orderSnapshot
    }) {
      const panelActive = usePanelInfo((info) => info.activePanelId !== null);
      const statuses = useSessionStatus((s) => s);
      const current = panelActive ? void 0 : currentRowSessionId(list);
      const revealGroup = revealSessionId === void 0 || !workspaceReady ? void 0 : owningGroupKey(workspaces, revealSessionId);
      const revealSession = (0, import_react5.useCallback)((node) => {
        onSessionRevealed(node.id);
      }, [onSessionRevealed]);
      const [storedWatermarks, setStoredWatermarks] = (0, import_react5.useState)({});
      const [watermarkMotionKey, setWatermarkMotionKey] = (0, import_react5.useState)(0);
      const [drag, setDrag] = (0, import_react5.useState)(null);
      const sessionDropCommitted = (0, import_react5.useRef)(false);
      const [workspaceDrag, setWorkspaceDrag] = (0, import_react5.useState)(null);
      const workspaceDropCommitted = (0, import_react5.useRef)(false);
      const [collapsedPcs, setCollapsedPcs] = (0, import_react5.useState)(/* @__PURE__ */ new Set());
      const [pcDrag, setPcDrag] = (0, import_react5.useState)(null);
      const [pcDrop, setPcDrop] = (0, import_react5.useState)(null);
      const [workspaceBoundaryDrop, setWorkspaceBoundaryDrop] = (0, import_react5.useState)(null);
      const nativeDragActive = drag !== null || workspaceDrag !== null || pcDrag !== null;
      useNativeDragAcceptance(nativeDragActive);
      const currentGroup = current === void 0 || !workspaceReady ? void 0 : owningGroupKey(workspaces, current);
      (0, import_react5.useEffect)(() => {
        if (current === void 0 || currentGroup === void 0 || Object.hasOwn(groupExpansion, currentGroup)) return;
        setGroupExpanded(currentGroup, true);
      }, [current, currentGroup, setGroupExpanded, groupExpansion]);
      const parents = (0, import_react5.useMemo)(() => {
        if (!nestWorkspaces) return /* @__PURE__ */ new Map();
        const keysByPath = new Map(workspaces.map((workspace) => [workspace.path, workspace.workspaceId]));
        const paths = [...keysByPath.keys()];
        return new Map(workspaces.map((workspace) => {
          const path = owningParentFolder(workspace.path, paths);
          return [workspace.workspaceId, path === void 0 ? void 0 : keysByPath.get(path)];
        }));
      }, [nestWorkspaces, workspaces]);
      const currentAncestors = (0, import_react5.useMemo)(() => {
        const keys = /* @__PURE__ */ new Set();
        for (let key = currentGroup === void 0 ? void 0 : parents.get(currentGroup); key !== void 0; key = parents.get(key)) {
          keys.add(key);
        }
        return keys;
      }, [currentGroup, parents]);
      const expandedGroups = (0, import_react5.useMemo)(() => {
        const ancestorKeys = new Set(parents.values());
        return [...workspaces.map((workspace) => workspace.workspaceId), UNGROUPED_KEY].filter((key) => groupExpansion[key] ?? ancestorKeys.has(key));
      }, [groupExpansion, parents, workspaces]);
      const groups = (0, import_react5.useMemo)(
        () => deriveGroups(list, workspaces, rowState, statuses, {
          expandedGroups,
          ungroupedOrder: ungroupedSessionIds
        }),
        [list, workspaces, rowState, statuses, expandedGroups, ungroupedSessionIds]
      );
      (0, import_react5.useEffect)(() => {
        for (let key = revealGroup; key !== void 0; key = parents.get(key)) {
          if (groupExpansion[key] === false || key === revealGroup && groupExpansion[key] !== true) {
            setGroupExpanded(key, true);
          }
        }
      }, [groupExpansion, parents, revealGroup, setGroupExpanded]);
      const baselines = new Map(groups.map((group) => [group.key, Math.max(SESSION_WATERMARK_BASE, requiredWatermark(
        group.sessions,
        current,
        group.key === revealGroup ? revealSessionId : void 0
      ))]));
      const foldedKeys = new Set(groups.filter((group) => !group.expanded).map((group) => group.key));
      const underFoldedAncestor = (key) => {
        for (let owner = parents.get(key); owner !== void 0; owner = parents.get(owner)) {
          if (foldedKeys.has(owner)) return true;
        }
        return false;
      };
      const requiredWatermarks = new Map([...baselines].filter(([key]) => !underFoldedAncestor(key)));
      const sessionWatermarks = raiseWatermarks(storedWatermarks, requiredWatermarks);
      if (sessionWatermarks !== storedWatermarks) setStoredWatermarks((marks) => raiseWatermarks(marks, requiredWatermarks));
      const dropWatermarks = (0, import_react5.useCallback)((drop) => {
        if (!Object.keys(storedWatermarks).some(drop)) return;
        setStoredWatermarks((marks) => Object.fromEntries(Object.entries(marks).filter(([key]) => !drop(key))));
        setWatermarkMotionKey((key) => key + 1);
      }, [storedWatermarks]);
      const now = Date.now();
      const commitSessionDrag = (activeDrag, over) => {
        if (sessionDropCommitted.current) return;
        sessionDropCommitted.current = true;
        setDrag(null);
        let group = groups.find((candidate) => candidate.key === activeDrag.accountKey);
        let accountSessionIds = activeDrag.accountKey === UNGROUPED_KEY ? ungroupedSessionIds : workspaces.find((workspace) => workspace.workspaceId === activeDrag.accountKey)?.sessionIds;
        if (group === void 0 && native !== void 0) {
          group = pcTrees.flatMap((pc) => pc.groups).find((candidate) => candidate.key === activeDrag.accountKey);
          accountSessionIds = remotePcTrees.flatMap((pc) => pc.workspaces).find((workspace) => workspace.workspaceId === activeDrag.accountKey)?.sessionIds;
        }
        if (group === void 0 || accountSessionIds === void 0) return;
        if (over.id === activeDrag.sessionId) return;
        const renderedSessions = watermarkRows(group.sessions, sessionWatermarks[group.key] ?? SESSION_WATERMARK_BASE).rows;
        const nextOrder = sessionDragOrder(accountSessionIds, renderedSessions, activeDrag, over);
        if (nextOrder === void 0) return;
        if (native !== void 0 && native.isRemoteWorkspaceId(activeDrag.accountKey)) {
          const movedIndex = nextOrder.indexOf(activeDrag.sessionId);
          const beforeSessionId = movedIndex === -1 ? void 0 : nextOrder[movedIndex + 1];
          void native.reorderRemoteSession(activeDrag.accountKey, activeDrag.sessionId, beforeSessionId).catch((reason) => {
            console.warn("remote session reorder rejected:", reason);
          });
          return;
        }
        setSessionOrder(activeDrag.accountKey, nextOrder);
      };
      const commitWorkspaceDrag = (activeDrag, over) => {
        if (workspaceDropCommitted.current) return;
        workspaceDropCommitted.current = true;
        setWorkspaceDrag(null);
        if (native !== void 0 && (native.isRemoteWorkspaceId(activeDrag.workspaceId) || native.isRemoteWorkspaceId(over.id))) return;
        const owner = parents.get(activeDrag.workspaceId);
        const siblings = workspaces.filter((workspace) => parents.get(workspace.workspaceId) === owner);
        const rowIndex = siblings.findIndex((workspace) => workspace.workspaceId === over.id);
        if (rowIndex === -1) return;
        const anchor = over.half === "before" ? over.id : siblings[rowIndex + 1]?.workspaceId;
        if (anchor === activeDrag.workspaceId) return;
        const sourceIndex = siblings.findIndex((workspace) => workspace.workspaceId === activeDrag.workspaceId);
        const anchorIndex = anchor === void 0 ? siblings.length : siblings.findIndex((workspace) => workspace.workspaceId === anchor);
        if (sourceIndex !== -1 && (anchorIndex === sourceIndex || anchorIndex === sourceIndex + 1)) return;
        insertWorkspaceBefore(activeDrag.workspaceId, anchor).catch((reason) => {
          console.warn("workspace reorder rejected:", reason);
        });
      };
      const childrenByParent = (0, import_react5.useMemo)(() => {
        const rendered = new Set(groups.map((group) => group.key));
        const children = /* @__PURE__ */ new Map();
        for (const group of groups) {
          let parent = parents.get(group.key);
          while (parent !== void 0 && !rendered.has(parent)) parent = parents.get(parent);
          const siblings = children.get(parent);
          if (siblings === void 0) children.set(parent, [group]);
          else siblings.push(group);
        }
        return children;
      }, [groups, parents]);
      const rootGroups = childrenByParent.get(void 0) ?? [];
      const workspaceDropAtListStart = rootGroups[0]?.workspaceId !== void 0 && workspaceDrag?.over?.id === rootGroups[0].workspaceId && workspaceDrag.over.half === "before";
      const localRootIds = rootGroups.map((group) => group.workspaceId ?? UNGROUPED_KEY);
      const pcNodeIds = remotePcTrees.map((pc) => pc.nodeId);
      const topLevel = native === void 0 ? rootGroups.map((group) => ({ kind: "local", workspaceId: group.workspaceId ?? UNGROUPED_KEY })) : orderTopLevel(localRootIds, pcNodeIds, orderSnapshot.groups);
      const remoteWorkspaceCues = (0, import_react5.useMemo)(() => {
        const cues = /* @__PURE__ */ new Map();
        if (native === void 0) return cues;
        for (const pc of remotePcTrees) {
          for (const workspace of pc.workspaces) {
            cues.set(workspace.workspaceId, {
              pcNodeId: pc.nodeId,
              pcLabel: pc.label,
              workspaceLabel: workspace.title,
              tooltip: native.t("Cloud workspace on {pc}: {workspace}", { pc: pc.label, workspace: workspace.title }),
              ariaLabel: native.t("Remote workspace {workspace} on {pc}", { pc: pc.label, workspace: workspace.title })
            });
          }
        }
        return cues;
      }, [native, remotePcTrees]);
      const pcTrees = (0, import_react5.useMemo)(() => {
        if (native === void 0) return [];
        return remotePcTrees.map((pc) => {
          const memberIds = /* @__PURE__ */ new Set();
          for (const workspace of pc.workspaces) for (const id of workspace.sessionIds) memberIds.add(id);
          const scopedList = { ...list, ids: list.ids.filter((id) => memberIds.has(id)) };
          const workspaceKeys = pc.workspaces.map((workspace) => workspace.workspaceId);
          const expanded = workspaceKeys.filter((key) => groupExpansion[key] ?? true);
          const pcGroups = deriveGroups(scopedList, pc.workspaces, rowState, statuses, {
            expandedGroups: expanded,
            ungroupedOrder: []
          }).filter((group) => group.key !== UNGROUPED_KEY);
          return { ...pc, groups: pcGroups };
        });
      }, [native, remotePcTrees, list, rowState, statuses, groupExpansion]);
      const pcById = (0, import_react5.useMemo)(() => new Map(pcTrees.map((pc) => [pc.nodeId, pc])), [pcTrees]);
      const commitPcDrop = (drop = pcDrop) => {
        const dragged = pcDrag;
        setPcDrag(null);
        setPcDrop(null);
        if (dragged === null || drop === null || native === void 0) return;
        if (drop.kind === "local") {
          native.orderStore.moveToLocal(localRootIds, pcNodeIds, dragged.nodeId, drop.id, drop.half);
        } else {
          native.orderStore.moveTo(localRootIds, pcNodeIds, dragged.nodeId, {
            kind: drop.half,
            item: { kind: "pc", nodeId: drop.id }
          });
        }
      };
      const commitBoundaryWorkspaceDrop = (activeDrag, over) => {
        if (workspaceDropCommitted.current || native === void 0) return;
        workspaceDropCommitted.current = true;
        setWorkspaceDrag(null);
        setWorkspaceBoundaryDrop(null);
        const source = activeDrag.workspaceId;
        if (native.isRemoteWorkspaceId(source)) {
          const sourcePc = remotePcTrees.find((pc) => pc.workspaces.some((workspace) => workspace.workspaceId === source))?.nodeId;
          if (sourcePc === void 0) return;
          if (over.kind === "pc") {
            if (over.id === sourcePc) return;
            native.orderStore.moveTo(localRootIds, pcNodeIds, sourcePc, {
              kind: over.half,
              item: { kind: "pc", nodeId: over.id }
            });
          } else {
            native.orderStore.moveToLocal(localRootIds, pcNodeIds, sourcePc, over.id, over.half);
          }
          return;
        }
        if (over.kind === "pc") {
          native.orderStore.moveTo(localRootIds, pcNodeIds, over.id, {
            kind: over.half === "before" ? "after" : "before",
            item: { kind: "local", workspaceId: source }
          });
        }
      };
      const rowKeys = groups.length === 0 && pcTrees.length === 0 ? ["empty"] : [];
      const renderGroup = (group, depth) => {
        const workspaceId = group.workspaceId;
        const children = childrenByParent.get(group.key) ?? [];
        const remote = workspaceId === void 0 ? void 0 : remoteWorkspaceCues.get(workspaceId);
        const isRemoteGroup = workspaceId !== void 0 && remote !== void 0;
        const compatibleDrag = workspaceId !== void 0 && remote === void 0 && workspaceDrag !== null && !(native !== void 0 && native.isRemoteWorkspaceId(workspaceDrag.workspaceId)) && parents.get(workspaceDrag.workspaceId) === parents.get(group.key);
        const watermark = sessionWatermarks[group.key] ?? SESSION_WATERMARK_BASE;
        const collapsed = watermarkRows(group.sessions, baselines.get(group.key) ?? SESSION_WATERMARK_BASE);
        const visible = watermarkRows(group.sessions, watermark);
        const sessionsExpanded = visible.hiddenCount === 0;
        rowKeys.push(`workspace:${group.key}`);
        const childRows = group.expanded ? children.map((child) => renderGroup(child, depth + 1)) : [];
        const sessions = visible.rows;
        for (const node of sessions) rowKeys.push(`session:${node.id}`);
        if (collapsed.hiddenCount > 0) rowKeys.push(`overflow:${group.key}`);
        const workspaceMarker = workspaceId !== void 0 && workspaceDrag?.over?.id === workspaceId ? workspaceDrag.over.half : null;
        const boundaryMarker = workspaceId !== void 0 && workspaceBoundaryDrop?.kind === "local" && workspaceBoundaryDrop.id === workspaceId && depth === 0 && !isRemoteGroup ? workspaceBoundaryDrop.half : null;
        const pcLocalTarget = pcDrag !== null && depth === 0 && workspaceId !== void 0 && !isRemoteGroup;
        const pcMarker = workspaceId !== void 0 && pcDrop?.kind === "local" && pcDrop.id === workspaceId && depth === 0 ? pcDrop.half : null;
        const remoteWorkspaceDrag = workspaceDrag !== null && native !== void 0 && native.isRemoteWorkspaceId(workspaceDrag.workspaceId);
        const workspaceDragProps = workspaceId === void 0 ? void 0 : {
          start: () => {
            workspaceDropCommitted.current = false;
            setWorkspaceBoundaryDrop(null);
            setWorkspaceDrag({ workspaceId, over: null });
          },
          end: () => {
            const decision = resolveWorkspaceDragEnd(workspaceBoundaryDrop, workspaceDrag?.over ?? null);
            if (decision.kind === "boundary" && workspaceDrag !== null) {
              commitBoundaryWorkspaceDrop(workspaceDrag, decision.target);
            } else if (decision.kind === "host" && workspaceDrag !== null) {
              commitWorkspaceDrag(workspaceDrag, decision.target);
            } else {
              setWorkspaceDrag(null);
            }
            setWorkspaceBoundaryDrop(null);
            workspaceDropCommitted.current = false;
          }
        };
        const hoverWorkspace = workspaceId === void 0 || !compatibleDrag ? void 0 : (half) => {
          setWorkspaceBoundaryDrop(null);
          setWorkspaceDrag((active) => active === null ? active : { ...active, over: { id: workspaceId, half } });
        };
        const dropWorkspace = workspaceId === void 0 || !compatibleDrag ? void 0 : (half) => {
          commitWorkspaceDrag(workspaceDrag, { id: workspaceId, half });
        };
        return (
          // Group section: header, descendant Workspaces, and own Session rows. The
          // inter-group breathing room is the section's own margin
          // (WorkspaceBrowser.module.css).
          /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)(
            "div",
            {
              style: { "--dsh-workspace-indent": `${depth * 12}px` },
              className: clsx(
                WorkspaceBrowser_default.groupSection,
                (boundaryMarker ?? workspaceMarker ?? pcMarker) === "before" && WorkspaceBrowser_default.workspaceDropBefore,
                (boundaryMarker ?? workspaceMarker ?? pcMarker) === "after" && WorkspaceBrowser_default.workspaceDropAfter
              ),
              onDragOver: workspaceDrag === null && !pcLocalTarget ? void 0 : (e) => {
                if (pcLocalTarget) {
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = "move";
                  setPcDrop({ kind: "local", id: workspaceId, half: workspaceGroupHalf(e) });
                  return;
                }
                if (workspaceDrag === null) return;
                if (isRemoteGroup) return;
                if (remoteWorkspaceDrag) {
                  if (depth === 0 && workspaceId !== void 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = "move";
                    setWorkspaceDrag({ ...workspaceDrag, over: null });
                    setWorkspaceBoundaryDrop({ kind: "local", id: workspaceId, half: workspaceGroupHalf(e) });
                  }
                  return;
                }
                e.preventDefault();
                if (hoverWorkspace === void 0 && parents.get(group.key) !== void 0) return;
                e.stopPropagation();
                if (hoverWorkspace === void 0) {
                  e.dataTransfer.dropEffect = "none";
                  if (workspaceDrag.over !== null) setWorkspaceDrag({ ...workspaceDrag, over: null });
                } else {
                  e.dataTransfer.dropEffect = "move";
                  hoverWorkspace(workspaceGroupHalf(e));
                }
              },
              onDrop: workspaceDrag === null && !pcLocalTarget ? void 0 : (e) => {
                if (pcLocalTarget) {
                  e.preventDefault();
                  e.stopPropagation();
                  commitPcDrop({ kind: "local", id: workspaceId, half: workspaceGroupHalf(e) });
                  return;
                }
                if (workspaceDrag === null) return;
                if (isRemoteGroup) return;
                if (remoteWorkspaceDrag) {
                  if (depth === 0 && workspaceId !== void 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    commitBoundaryWorkspaceDrop(workspaceDrag, {
                      kind: "local",
                      id: workspaceId,
                      half: workspaceGroupHalf(e)
                    });
                  }
                  return;
                }
                e.preventDefault();
                if (dropWorkspace === void 0 && parents.get(group.key) !== void 0) return;
                e.stopPropagation();
                if (dropWorkspace === void 0) {
                  workspaceDropCommitted.current = true;
                  setWorkspaceDrag(null);
                } else {
                  dropWorkspace(workspaceGroupHalf(e));
                }
              },
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
                  GroupProjectRow,
                  {
                    newShortcut: shortcuts.find((row) => row.id === "session.new"),
                    group,
                    renderFactorySlot,
                    useContextMenu,
                    useContextMenuOpener,
                    useWorkspaceAccess,
                    containsCurrentDescendant: currentAncestors.has(group.key),
                    home,
                    t,
                    parents,
                    dropWatermarks,
                    setGroupExpanded,
                    startSession,
                    drag: workspaceDragProps,
                    remote
                  }
                ),
                childRows.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { role: "group", children: childRows }),
                sessions.map((node) => {
                  const sameGroupDrag = drag !== null && drag.accountKey === group.key;
                  const compatibleTarget = sameGroupDrag && drag.pinned === node.pinned;
                  const normalizeHalf = (half) => node.blank ? "after" : half;
                  const dragProps = {
                    start: () => {
                      sessionDropCommitted.current = false;
                      setDrag({ accountKey: group.key, sessionId: node.id, pinned: node.pinned, over: null });
                    },
                    active: compatibleTarget,
                    marker: sameGroupDrag && drag.over?.id === node.id ? drag.over.half : null,
                    hover: (half) => {
                      setDrag((d) => d === null ? d : {
                        ...d,
                        over: { id: node.id, half: normalizeHalf(half) }
                      });
                    },
                    drop: (half) => {
                      if (drag === null) return;
                      commitSessionDrag(drag, { id: node.id, half: normalizeHalf(half) });
                    },
                    end: (claimed) => {
                      if (!claimed && drag?.over !== null && drag?.over !== void 0) commitSessionDrag(drag, drag.over);
                      else setDrag(null);
                      sessionDropCommitted.current = false;
                    }
                  };
                  return /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
                    SessionNodeItem,
                    {
                      node,
                      currentId: current,
                      now,
                      onOpen: open,
                      onRenameRequest: onSessionRenameRequest,
                      renderSlot,
                      renderFactorySlot,
                      useContextMenu,
                      useContextMenuOpener,
                      onReveal: node.id === revealSessionId && group.key === revealGroup ? revealSession : void 0,
                      drag: dragProps,
                      home,
                      useSessionAccess,
                      t
                    },
                    node.id
                  );
                }),
                collapsed.hiddenCount > 0 && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
                  "button",
                  {
                    type: "button",
                    className: WorkspaceBrowser_default.sessionOverflowButton,
                    "data-row-key": `overflow:${group.key}`,
                    "aria-expanded": sessionsExpanded,
                    onClick: () => {
                      if (sessionsExpanded) {
                        dropWatermarks((key) => key === group.key);
                        return;
                      }
                      setStoredWatermarks((marks) => ({
                        ...marks,
                        [group.key]: visible.hiddenCount <= SESSION_WATERMARK_BASE ? Infinity : watermark + SESSION_WATERMARK_BASE
                      }));
                      setWatermarkMotionKey((key) => key + 1);
                    },
                    children: sessionsExpanded ? t("sessions.collapse") : t("sessions.expand", { n: visible.hiddenCount })
                  }
                )
              ]
            },
            group.key
          )
        );
      };
      const localGroupByKey = new Map(rootGroups.map((group) => [group.workspaceId ?? UNGROUPED_KEY, group]));
      const groupRows = topLevel.map((entry) => {
        if (entry.kind === "local") {
          const group = localGroupByKey.get(entry.workspaceId);
          return group === void 0 ? null : renderGroup(group, 0);
        }
        const pc = pcById.get(entry.nodeId);
        if (pc === void 0) return null;
        rowKeys.push(`pc:${pc.nodeId}`);
        const collapsed = collapsedPcs.has(pc.nodeId);
        const isDropTarget = pcDrop?.kind === "pc" && pcDrop.id === pc.nodeId;
        const boundaryDrop = workspaceBoundaryDrop?.kind === "pc" && workspaceBoundaryDrop.id === pc.nodeId ? workspaceBoundaryDrop : null;
        return /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)(
          "div",
          {
            style: { "--dsh-workspace-indent": "0px" },
            className: clsx(
              WorkspaceBrowser_default.groupSection,
              isDropTarget && pcDrop.half === "before" && WorkspaceBrowser_default.workspaceDropBefore,
              isDropTarget && pcDrop.half === "after" && WorkspaceBrowser_default.workspaceDropAfter,
              boundaryDrop?.half === "before" && WorkspaceBrowser_default.workspaceDropBefore,
              boundaryDrop?.half === "after" && WorkspaceBrowser_default.workspaceDropAfter
            ),
            onDragOver: pcDrag === null && workspaceDrag === null ? void 0 : (e) => {
              if (pcDrag !== null) {
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = "move";
                setPcDrop({ kind: "pc", id: pc.nodeId, half: workspaceGroupHalf(e) });
                return;
              }
              if (workspaceDrag === null || native === void 0) return;
              if (native.isRemoteWorkspaceId(workspaceDrag.workspaceId)) {
                const sourcePc = remotePcTrees.find((candidate) => candidate.workspaces.some((workspace) => workspace.workspaceId === workspaceDrag.workspaceId))?.nodeId;
                if (sourcePc === pc.nodeId) {
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = "none";
                  if (workspaceDrag.over !== null || workspaceBoundaryDrop !== null) {
                    setWorkspaceDrag({ ...workspaceDrag, over: null });
                    setWorkspaceBoundaryDrop(null);
                  }
                  return;
                }
              }
              e.preventDefault();
              e.stopPropagation();
              e.dataTransfer.dropEffect = "move";
              setWorkspaceDrag({ ...workspaceDrag, over: null });
              setWorkspaceBoundaryDrop({ kind: "pc", id: pc.nodeId, half: workspaceGroupHalf(e) });
            },
            onDrop: pcDrag === null && workspaceDrag === null ? void 0 : (e) => {
              if (pcDrag !== null) {
                e.preventDefault();
                e.stopPropagation();
                commitPcDrop({ kind: "pc", id: pc.nodeId, half: workspaceGroupHalf(e) });
                return;
              }
              if (workspaceDrag === null) return;
              e.preventDefault();
              e.stopPropagation();
              setWorkspaceDrag({ ...workspaceDrag, over: null });
              commitBoundaryWorkspaceDrop(workspaceDrag, {
                kind: "pc",
                id: pc.nodeId,
                half: workspaceGroupHalf(e)
              });
            },
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
                PcGroupRow,
                {
                  pc,
                  expanded: !collapsed,
                  t: native?.t ?? ((key) => key),
                  dragging: pcDrag?.nodeId === pc.nodeId,
                  onToggle: () => {
                    setCollapsedPcs((previous) => {
                      const next = new Set(previous);
                      if (next.has(pc.nodeId)) next.delete(pc.nodeId);
                      else next.add(pc.nodeId);
                      return next;
                    });
                  },
                  onDragStart: (event) => {
                    setPcDrag({ nodeId: pc.nodeId });
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", `pc:${pc.nodeId}`);
                  },
                  onDragEnd: () => {
                    setPcDrag(null);
                    setPcDrop(null);
                    setWorkspaceBoundaryDrop(null);
                  },
                  onReorderKey: (delta) => {
                    native?.orderStore.moveByStep(localRootIds, pcNodeIds, pc.nodeId, delta);
                  }
                }
              ),
              !collapsed && pc.groups.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { role: "group", children: pc.groups.map((group) => renderGroup(group, 1)) }),
              !collapsed && pc.groups.length === 0 && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { className: WorkspaceBrowser_default.empty, children: pc.reachable ? native?.t("No workspaces reported") : "" })
            ]
          },
          `pc:${pc.nodeId}`
        );
      });
      return /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)(import_client8.HoverCardGroup, { className: clsx(WorkspaceBrowser_default.treeBody, WorkspaceBrowser_default.wide), "data-ra-workspaces-adapter": "1", children: [
        workspaceDropAtListStart && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: WorkspaceBrowser_default.listTopDropIndicator, "aria-hidden": "true" }),
        /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)(
          import_client8.AnimatedRows,
          {
            className: clsx(WorkspaceBrowser_default.list, workspaceDropAtListStart && WorkspaceBrowser_default.listTopDropActive),
            role: "tree",
            label: t("section.sessions"),
            rowKeys,
            ready: list.phase === "ready" && workspaceReady && !nativeDragActive,
            resetKey: JSON.stringify([animationResetKey, watermarkMotionKey]),
            children: [
              groups.length === 0 && pcTrees.length === 0 && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(EmptySessions, { rowState, onLeaveArchivedOnly, t }),
              groupRows
            ]
          }
        )
      ] });
    }
    function FlatList({
      list,
      sessionIds,
      rowState,
      onLeaveArchivedOnly,
      useSessionStatus,
      useSessionAccess,
      open,
      onSessionRenameRequest,
      usePanelInfo,
      setSessionOrder,
      workspaceReady,
      animationResetKey,
      revealSessionId,
      onSessionRevealed,
      renderSlot,
      renderFactorySlot,
      useContextMenuOpener,
      useContextMenu,
      home,
      t
    }) {
      const revealSession = (0, import_react5.useCallback)((node) => {
        onSessionRevealed(node.id);
      }, [onSessionRevealed]);
      const panelActive = usePanelInfo((info) => info.activePanelId !== null);
      const statuses = useSessionStatus((s) => s);
      const rows = (0, import_react5.useMemo)(
        () => deriveFlat(list, sessionIds, rowState, statuses),
        [list, sessionIds, rowState, statuses]
      );
      const [drag, setDrag] = (0, import_react5.useState)(null);
      const dropCommitted = (0, import_react5.useRef)(false);
      useNativeDragAcceptance(drag !== null);
      const currentId = panelActive ? void 0 : currentRowSessionId(list);
      const commitDrag = (activeDrag, over) => {
        if (dropCommitted.current) return;
        dropCommitted.current = true;
        setDrag(null);
        const nextOrder = sessionDragOrder(sessionIds, rows, activeDrag, over);
        if (nextOrder !== void 0) setSessionOrder(FLAT_SESSION_ORDER_KEY, nextOrder);
      };
      const now = Date.now();
      return /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.HoverCardGroup, { className: clsx(WorkspaceBrowser_default.treeBody, WorkspaceBrowser_default.wide), "data-ra-workspaces-adapter": "1", children: /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)(
        import_client8.AnimatedRows,
        {
          className: clsx(WorkspaceBrowser_default.list, WorkspaceBrowser_default.flatList),
          role: "tree",
          label: t("section.sessions"),
          rowKeys: rows.length === 0 ? ["empty"] : rows.map((row) => `session:${row.id}`),
          ready: list.phase === "ready" && workspaceReady && drag === null,
          resetKey: animationResetKey,
          children: [
            rows.length === 0 && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(EmptySessions, { rowState, onLeaveArchivedOnly, t }),
            rows.map((node) => {
              const active = drag !== null && drag.pinned === node.pinned;
              const normalizeHalf = (half) => node.blank ? "after" : half;
              return /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
                SessionNodeItem,
                {
                  node,
                  currentId,
                  now,
                  onOpen: open,
                  onRenameRequest: onSessionRenameRequest,
                  renderSlot,
                  renderFactorySlot,
                  useContextMenu,
                  useContextMenuOpener,
                  onReveal: node.id === revealSessionId ? revealSession : void 0,
                  useSessionAccess,
                  drag: {
                    start: () => {
                      dropCommitted.current = false;
                      setDrag({ accountKey: FLAT_SESSION_ORDER_KEY, sessionId: node.id, pinned: node.pinned, over: null });
                    },
                    active,
                    marker: active && drag.over?.id === node.id ? drag.over.half : null,
                    hover: (half) => {
                      setDrag((current) => current === null ? current : {
                        ...current,
                        over: { id: node.id, half: normalizeHalf(half) }
                      });
                    },
                    drop: (half) => {
                      if (drag !== null) commitDrag(drag, { id: node.id, half: normalizeHalf(half) });
                    },
                    end: (claimed) => {
                      if (!claimed && drag?.over !== null && drag?.over !== void 0) commitDrag(drag, drag.over);
                      else setDrag(null);
                      dropCommitted.current = false;
                    }
                  },
                  home,
                  t
                },
                node.id
              );
            })
          ]
        }
      ) });
    }
    var ARCHIVED_SEARCH = { default: "exclude", show: "include", only: "only" };
    function SearchResults({
      useSessions,
      useSessionStatus,
      open,
      onUnarchive,
      workspaces,
      archivedSessionIds,
      archivedFilter,
      query,
      remote,
      resultLimit,
      showMore,
      usePanelInfo,
      useSessionAccess,
      renderSlot,
      home,
      t
    }) {
      const panelActive = usePanelInfo((info) => info.activePanelId !== null);
      const list = useSessions((s) => s);
      const statuses = useSessionStatus((s) => s);
      const currentRemote = remote.query === query ? remote : { query, status: "loading", items: [], hasMore: false, complete: true };
      const [built, setBuilt] = (0, import_react5.useState)(() => ({
        list,
        workspaces,
        archivedSessionIds,
        archivedFilter,
        index: sessionSearchIndex(list, workspaces, archivedSessionIds, archivedFilter)
      }));
      let index = built.index;
      if (built.list !== list || built.workspaces !== workspaces || built.archivedSessionIds !== archivedSessionIds || built.archivedFilter !== archivedFilter) {
        index = sessionSearchIndex(list, workspaces, archivedSessionIds, archivedFilter, built.index);
        setBuilt({ list, workspaces, archivedSessionIds, archivedFilter, index });
      }
      const local = (0, import_react5.useMemo)(() => matchSessionMetadata(index, query), [index, query]);
      const results = (0, import_react5.useMemo)(
        () => deriveSearchResults(local, statuses, currentRemote, resultLimit),
        [local, statuses, currentRemote, resultLimit]
      );
      const now = Date.now();
      const loading = currentRemote.status === "loading";
      const indexing = !currentRemote.complete && (currentRemote.progress?.state ?? "indexing") === "indexing";
      const skeleton = (loading || indexing || results.hasMore) && /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("span", { className: WorkspaceBrowser_default.skeletonRow, "aria-hidden": "true", children: [
        /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: WorkspaceBrowser_default.skeletonDot }),
        /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("span", { className: WorkspaceBrowser_default.skeletonBars, children: [
          /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: WorkspaceBrowser_default.skeletonBar }),
          /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: clsx(WorkspaceBrowser_default.skeletonBar, WorkspaceBrowser_default.skeletonBarWide) })
        ] })
      ] });
      const currentId = panelActive ? void 0 : currentRowSessionId(list);
      const more = (0, import_react5.useRef)(null);
      const moreShown = !loading && results.hasMore;
      (0, import_react5.useEffect)(() => {
        if (!moreShown) return;
        const area = more.current?.closest("[data-sidebar-list-area]");
        if (area == null) return;
        const reachBottom = () => {
          if (area.ownerDocument.activeElement === more.current) return;
          if (area.scrollTop > 0 && Math.ceil(area.scrollTop + area.clientHeight) >= area.scrollHeight) showMore();
        };
        area.addEventListener("scroll", reachBottom, { passive: true });
        return () => {
          area.removeEventListener("scroll", reachBottom);
        };
      }, [moreShown, showMore]);
      return /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { className: clsx(WorkspaceBrowser_default.treeBody, WorkspaceBrowser_default.wide), children: /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: WorkspaceBrowser_default.list, children: [
        /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { className: WorkspaceBrowser_default.searchTree, role: "tree", "aria-label": t("search.results.aria"), children: results.items.map((result) => /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
          SearchResultItem,
          {
            result,
            query,
            currentId,
            onOpen: open,
            onUnarchive,
            useSessionAccess,
            now,
            renderSlot,
            home,
            t
          },
          result.id
        )) }),
        moreShown ? /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("button", { ref: more, type: "button", className: WorkspaceBrowser_default.searchMore, "aria-label": t("search.more"), onClick: showMore, children: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: WorkspaceBrowser_default.skeletonPulse, children: skeleton }) }) : skeleton && /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { role: "status", className: clsx(WorkspaceBrowser_default.searchTail, WorkspaceBrowser_default.skeletonPulse), "aria-label": t("search.pending"), children: [
          skeleton,
          results.items.length === 0 && skeleton
        ] }),
        !skeleton && results.items.length === 0 && currentRemote.status === "unavailable" && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { className: WorkspaceBrowser_default.empty, children: t("search.metadataOnly") }),
        !skeleton && results.items.length === 0 && (currentRemote.status === "ready" || currentRemote.status === "error") && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { className: WorkspaceBrowser_default.empty, children: t("search.noMatches") })
      ] }) });
    }
    function WorkspaceBrowser({
      wide,
      collapsed,
      usePanelInfo,
      expandSidebar,
      useSectionScroller,
      useSessions,
      useSessionStatus,
      useSessionAccess,
      useWorkspaceAccess,
      useWorkspaces,
      useStore,
      actions,
      startSession,
      open,
      requestSessionRename,
      notifyArchivedNotOpenable,
      useWorkspaceActionRequest,
      settleWorkspaceAction,
      deleteWorkspace,
      insertWorkspaceBefore,
      unarchiveSession,
      createWorkspace,
      searchSessions,
      searchResultLimit,
      useDirectoryFlow,
      useHeaderActionCount,
      useHostInfo,
      useSearchRetryMs,
      useSearchRetryMaxMs,
      useShortcuts,
      useWorkspaceShortcuts,
      requestSearch,
      requestAddWorkspace,
      closeAddWorkspace,
      setDirectoryBusy,
      renderSlot,
      renderFactorySlot,
      useContextMenuOpener,
      useContextMenu,
      t,
      native
    }) {
      const home = useHostInfo((info) => info.home);
      const searchRetryMs = useSearchRetryMs((ms) => ms);
      const searchRetryMaxMs = useSearchRetryMaxMs((ms) => ms);
      const shortcuts = useShortcuts((rows) => rows);
      const searchShortcut = shortcuts.find((row) => row.id === "session.search");
      const addShortcut = shortcuts.find((row) => row.id === "workspace.add");
      const shortcutState = useWorkspaceShortcuts((state) => state);
      const list = useSessions((state) => state);
      const storedWorkspaces = useWorkspaces((state) => state.items);
      const split = (0, import_react5.useMemo)(
        () => native === void 0 ? { local: storedWorkspaces, remoteByPc: /* @__PURE__ */ new Map() } : native.splitWorkspaces(storedWorkspaces),
        [storedWorkspaces, native]
      );
      const remotePcs = (0, import_react5.useSyncExternalStore)(
        native?.pcSource.subscribe ?? NOOP_SUBSCRIBE,
        native?.pcSource.getSnapshot ?? (() => EMPTY_PCS)
      );
      const orderSnapshot = (0, import_react5.useSyncExternalStore)(
        native?.orderStore.subscribe ?? NOOP_SUBSCRIBE,
        native?.orderStore.getSnapshot ?? (() => EMPTY_ORDER)
      );
      const defaultWorkspaceName = t("workspace.defaultName");
      const workspaces = (0, import_react5.useMemo)(
        () => split.local.map((workspace) => ({
          ...workspace,
          title: workspaceDisplayTitle(workspace.title, defaultWorkspaceName)
        })),
        [split.local, defaultWorkspaceName]
      );
      const workspacePhase = useWorkspaces((state) => state.phase);
      const workspaceStreamState = useWorkspaces((state) => state.state);
      const archivedSessionIds = useWorkspaces((state) => state.archivedSessionIds);
      const pinnedSessionIds = useWorkspaces((state) => state.pinnedSessionIds);
      const directoryFlowAvailable = useDirectoryFlow((occupied) => occupied);
      const headerActionCount = useHeaderActionCount((count) => count);
      const headerActions = wide ? headerActionCount : 0;
      const groupBy = useStore((s) => s.groupBy);
      const orderBy = useStore((s) => s.orderBy);
      const archivedFilter = useStore((s) => s.archivedFilter ?? "default");
      const stockGroupExpansion = useStore((s) => s.groupExpansion);
      const remoteExpansion = (0, import_react5.useSyncExternalStore)(
        native?.remoteExpansion.subscribe ?? NOOP_SUBSCRIBE,
        native?.remoteExpansion.getSnapshot ?? (() => EMPTY_EXPANSION)
      );
      const groupExpansion = (0, import_react5.useMemo)(
        () => ({ ...stockGroupExpansion, ...remoteExpansion }),
        [stockGroupExpansion, remoteExpansion]
      );
      const setGroupExpanded = (0, import_react5.useCallback)((key, expanded) => {
        if (native?.isRemoteWorkspaceId(key) === true) native.remoteExpansion.set(key, expanded);
        else actions.setGroupExpanded(key, expanded);
      }, [actions, native]);
      const sessionOrderByAccount = useStore((s) => s.sessionOrderByAccount);
      const guardedOpen = (0, import_react5.useCallback)((sessionId) => {
        if (archivedSessionIds.includes(sessionId)) {
          notifyArchivedNotOpenable();
          return;
        }
        open(sessionId);
      }, [archivedSessionIds, notifyArchivedNotOpenable, open]);
      const leaveArchivedOnly = (0, import_react5.useCallback)(() => {
        actions.setArchivedFilter("default");
      }, [actions]);
      const workspaceReady = workspacePhase === "ready" && workspaceStreamState !== "loading";
      const currentRowId = currentRowSessionId(list);
      const currentBlank = currentRowId !== void 0 && list.byId[currentRowId]?.blank === true ? currentRowId : void 0;
      const ungroupedMemberIds = (0, import_react5.useMemo)(() => {
        const accounted = new Set(workspaces.flatMap((workspace) => workspace.sessionIds));
        for (const rows of split.remoteByPc.values()) {
          for (const workspace of rows) for (const id of workspace.sessionIds) accounted.add(id);
        }
        return list.ids.filter((id) => list.byId[id] !== void 0 && !accounted.has(id));
      }, [list, workspaces, split]);
      const orderState = (0, import_react5.useMemo)(
        () => ({ pinnedSessionIds, archivedSessionIds }),
        [archivedSessionIds, pinnedSessionIds]
      );
      const rowState = (0, import_react5.useMemo)(
        () => ({ ...orderState, archivedFilter }),
        [orderState, archivedFilter]
      );
      const flatMemberIds = (0, import_react5.useMemo)(() => sessionMemberIds(list), [list]);
      const orderedWorkspaces = (0, import_react5.useMemo)(() => workspaces.map((workspace) => {
        const memberIds = workspace.sessionIds;
        const baseOrder = orderBy === "updated" ? orderByRecency(memberIds, list.byId) : reconcileManualOrder(memberIds, sessionOrderByAccount[workspace.workspaceId], list.byId, orderState);
        return {
          ...workspace,
          sessionIds: pinCurrentBlank(
            baseOrder,
            currentBlank !== void 0 && memberIds.includes(currentBlank) ? currentBlank : void 0
          )
        };
      }), [currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, workspaces]);
      const remotePcTrees = (0, import_react5.useMemo)(() => {
        if (native === void 0) return [];
        const rows = (remotePcs.length > 0 ? remotePcs : [...split.remoteByPc.keys()].map((nodeId) => ({
          nodeId,
          label: nodeId,
          reachable: false,
          lastContact: null
        }))).map((pc) => {
          const members = split.remoteByPc.get(pc.nodeId) ?? [];
          const ordered = members.map((workspace) => {
            const memberIds = workspace.sessionIds;
            const baseOrder = orderBy === "updated" ? orderByRecency(memberIds, list.byId) : reconcileManualOrder(memberIds, sessionOrderByAccount[workspace.workspaceId], list.byId, orderState);
            return {
              ...workspace,
              title: workspaceDisplayTitle(native.displayTitle(workspace), defaultWorkspaceName),
              sessionIds: pinCurrentBlank(
                baseOrder,
                currentBlank !== void 0 && memberIds.includes(currentBlank) ? currentBlank : void 0
              )
            };
          });
          return { ...pc, workspaces: ordered };
        });
        return rows;
      }, [native, remotePcs, split, currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, defaultWorkspaceName]);
      const orderedUngroupedSessionIds = (0, import_react5.useMemo)(() => {
        const baseOrder = orderBy === "updated" ? orderByRecency(ungroupedMemberIds, list.byId) : reconcileManualOrder(ungroupedMemberIds, sessionOrderByAccount[UNGROUPED_KEY], list.byId, orderState);
        return pinCurrentBlank(
          baseOrder,
          currentBlank !== void 0 && ungroupedMemberIds.includes(currentBlank) ? currentBlank : void 0
        );
      }, [currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, ungroupedMemberIds]);
      const orderedFlatSessionIds = (0, import_react5.useMemo)(() => {
        const baseOrder = orderBy === "updated" ? orderByRecency(flatMemberIds, list.byId) : reconcileManualOrder(flatMemberIds, sessionOrderByAccount[FLAT_SESSION_ORDER_KEY], list.byId, orderState);
        return pinCurrentBlank(
          baseOrder,
          currentBlank !== void 0 && flatMemberIds.includes(currentBlank) ? currentBlank : void 0
        );
      }, [currentBlank, flatMemberIds, list.byId, orderBy, orderState, sessionOrderByAccount]);
      const activeSessionOrders = (0, import_react5.useMemo)(() => Object.fromEntries([
        ...orderedWorkspaces.map((workspace) => [workspace.workspaceId, workspace.sessionIds]),
        [UNGROUPED_KEY, orderedUngroupedSessionIds],
        [FLAT_SESSION_ORDER_KEY, orderedFlatSessionIds]
      ]), [orderedFlatSessionIds, orderedUngroupedSessionIds, orderedWorkspaces]);
      (0, import_react5.useEffect)(() => {
        if (workspacePhase !== "ready") return;
        actions.retainAccountKeys(workspaceViewAccountKeys(
          storedWorkspaces,
          [UNGROUPED_KEY, FLAT_SESSION_ORDER_KEY]
        ));
      }, [actions.retainAccountKeys, workspacePhase, storedWorkspaces]);
      (0, import_react5.useEffect)(() => {
        if (native === void 0) return;
        const legacy = {};
        for (const [key, expanded] of Object.entries(stockGroupExpansion)) {
          if (native.isRemoteWorkspaceId(key)) legacy[key] = expanded;
        }
        native.remoteExpansion.seed(legacy);
      }, [native, stockGroupExpansion]);
      (0, import_react5.useEffect)(() => {
        if (list.phase !== "ready" || workspaceReady || orderBy !== "manual" || currentBlank === void 0) return;
        const changed = {};
        for (const [key, ids] of Object.entries(activeSessionOrders)) {
          if (key !== FLAT_SESSION_ORDER_KEY && workspacePhase !== "ready") continue;
          const saved = sessionOrderByAccount[key] ?? [];
          if (ids[0] !== currentBlank || saved[0] === currentBlank) continue;
          changed[key] = [currentBlank, ...saved.filter((id) => id !== currentBlank)];
        }
        if (Object.keys(changed).length > 0) actions.syncSessionOrders(changed);
      }, [
        actions.syncSessionOrders,
        activeSessionOrders,
        currentBlank,
        list.phase,
        orderBy,
        sessionOrderByAccount,
        workspacePhase,
        workspaceReady
      ]);
      (0, import_react5.useEffect)(() => {
        if (list.phase !== "ready" || !workspaceReady || orderBy !== "manual" || currentBlank === void 0) return;
        const moved = Object.entries(activeSessionOrders).some(([key, ids]) => ids[0] === currentBlank && sessionOrderByAccount[key]?.[0] !== currentBlank);
        if (moved) actions.syncSessionOrders(activeSessionOrders);
      }, [
        actions.syncSessionOrders,
        activeSessionOrders,
        currentBlank,
        list.phase,
        orderBy,
        sessionOrderByAccount,
        workspaceReady
      ]);
      const saveSessionOrder = (0, import_react5.useCallback)((accountKey, order) => {
        actions.setSessionOrder(accountKey, order, activeSessionOrders);
      }, [actions, activeSessionOrders]);
      const [query, setQuery] = (0, import_react5.useState)("");
      const [searchExpanded, setSearchExpanded] = (0, import_react5.useState)(false);
      const [searchSpacingMotionEnabled, setSearchSpacingMotionEnabled] = (0, import_react5.useState)(false);
      const [lastSearchRequest, setLastSearchRequest] = (0, import_react5.useState)(0);
      if (lastSearchRequest !== shortcutState.searchRequest) {
        setLastSearchRequest(shortcutState.searchRequest);
        if (shortcutState.searchRequest !== 0) {
          setSearchExpanded(true);
          setSearchSpacingMotionEnabled(wide);
        }
      }
      if (!wide && searchSpacingMotionEnabled) setSearchSpacingMotionEnabled(false);
      const changeSearchExpanded = (0, import_react5.useCallback)((expanded) => {
        setSearchSpacingMotionEnabled(wide);
        setSearchExpanded(expanded);
      }, [wide]);
      const [revealSessionId, setRevealSessionId] = (0, import_react5.useState)(void 0);
      const normalizedQuery = sanitizeSearchQuery(query).trim();
      const [remoteSearch, setRemoteSearch] = (0, import_react5.useState)({
        query: "",
        status: "idle",
        items: [],
        hasMore: false,
        complete: true
      });
      const searchRoot = (0, import_react5.useRef)(null);
      const searchInput = (0, import_react5.useRef)(null);
      const { bindScrollerRef } = useSectionScroller();
      const focusSearch = (0, import_react5.useCallback)(() => {
        searchInput.current?.focus({ preventScroll: true });
      }, []);
      const wsPickerOpen = shortcutState.addRequested;
      const wsPlusRef = (0, import_react5.useRef)(null);
      const pickFlow = (0, import_react5.useRef)(null);
      const addWorkspace = (0, import_react5.useCallback)(async (path) => await pickFlow.current?.adopt(path) ?? false, []);
      const workspaceActionRequest = useWorkspaceActionRequest((value) => value);
      const openSearchResult = (0, import_react5.useCallback)((sessionId) => {
        if (archivedSessionIds.includes(sessionId)) {
          notifyArchivedNotOpenable();
          return;
        }
        setRevealSessionId(sessionId);
        setQuery("");
        changeSearchExpanded(false);
        open(sessionId);
      }, [archivedSessionIds, changeSearchExpanded, notifyArchivedNotOpenable, open]);
      const acknowledgeSessionReveal = (0, import_react5.useCallback)((sessionId) => {
        setRevealSessionId((current) => current === sessionId ? void 0 : current);
      }, []);
      (0, import_react5.useEffect)(() => {
        if (normalizedQuery !== "") setRevealSessionId(void 0);
      }, [normalizedQuery]);
      const searchFocusPending = (0, import_react5.useRef)(false);
      (0, import_react5.useEffect)(() => {
        searchFocusPending.current = searchExpanded;
      }, [searchExpanded]);
      (0, import_react5.useEffect)(() => {
        if (shortcutState.searchRequest === 0) return;
        closeAddWorkspace();
        if (!wide || searchInput.current?.closest("[inert]")) {
          searchFocusPending.current = true;
          expandSidebar();
        } else focusSearch();
      }, [shortcutState.searchRequest, focusSearch]);
      (0, import_react5.useEffect)(() => {
        if (!wide || collapsed || !searchExpanded || !searchFocusPending.current) return;
        searchFocusPending.current = false;
        focusSearch();
      }, [wide, collapsed, searchExpanded, focusSearch]);
      (0, import_react5.useEffect)(() => {
        if (!wide || !searchExpanded) return;
        const onClick = (event) => {
          if (searchRoot.current?.contains(event.target) === true) return;
          searchInput.current?.blur();
          if (normalizedQuery !== "") return;
          changeSearchExpanded(false);
        };
        document.addEventListener("click", onClick, true);
        return () => {
          document.removeEventListener("click", onClick, true);
        };
      }, [normalizedQuery, wide, searchExpanded, changeSearchExpanded]);
      const archivedSearch = ARCHIVED_SEARCH[archivedFilter];
      const searchedArchive = archivedSearch === "include" ? void 0 : archivedSessionIds;
      const scope = (0, import_react5.useMemo)(
        () => ({ normalizedQuery, archivedSearch, searchedArchive, collapsed }),
        [normalizedQuery, archivedSearch, searchedArchive, collapsed]
      );
      const [page, setPage] = (0, import_react5.useState)({ scope, limit: searchResultLimit });
      if (page.scope !== scope) setPage({ scope, limit: searchResultLimit });
      const { before } = page;
      const showMore = (0, import_react5.useCallback)(() => {
        const fetch2 = remoteSearch.hasMore && remoteSearch.items.length <= page.limit;
        setPage({ scope, limit: page.limit + searchResultLimit, before: fetch2 ? remoteSearch.items : before });
      }, [scope, page.limit, searchResultLimit, before, remoteSearch]);
      (0, import_react5.useEffect)(() => {
        if (collapsed || normalizedQuery === "") {
          setRemoteSearch({ query: "", status: "idle", items: [], hasMore: false, complete: true });
          return;
        }
        const controller = new AbortController();
        const base = { query: normalizedQuery };
        const expanded = before !== void 0;
        setRemoteSearch((previous) => expanded ? { ...previous, status: "loading" } : { ...base, status: "loading", items: [], hasMore: false, complete: true });
        const seen = before?.map((item) => item.sessionId);
        let windowItems = [];
        const run = async (refresh) => {
          const fresh = /* @__PURE__ */ new Map();
          const frames = searchSessions({
            ...base,
            archived: archivedSearch,
            ...seen ? { expanded: true, seen } : {},
            ...refresh || expanded ? { continuation: true } : {}
          }, controller.signal);
          for await (const frame of frames) {
            if (controller.signal.aborted) return true;
            if (frame.type === "matches") {
              for (const item of frame.items) fresh.set(item.sessionId, item);
              if (!refresh && !expanded) {
                setRemoteSearch({ ...base, status: "loading", items: [...fresh.values()], hasMore: false, complete: true });
              }
            } else {
              const retained = [];
              for (const item of windowItems) {
                const updated = fresh.get(item.sessionId);
                if (updated) {
                  retained.push(updated);
                  fresh.delete(item.sessionId);
                }
              }
              windowItems = [...retained, ...fresh.values()];
              setRemoteSearch({
                ...base,
                status: frame.available ? "ready" : "unavailable",
                items: [...before ?? [], ...windowItems],
                complete: frame.complete,
                progress: frame.progress,
                hasMore: frame.hasMore && windowItems.length > 0
              });
              return frame.complete || frame.progress !== void 0 && frame.progress.state !== "indexing";
            }
          }
          return true;
        };
        let timer = 0;
        const retry = searchRetryMs === void 0 || searchRetryMaxMs === void 0 ? void 0 : { delay: Math.min(searchRetryMs, searchRetryMaxMs), max: searchRetryMaxMs };
        const schedule = (refresh, delay) => {
          timer = window.setTimeout(() => {
            run(refresh).then((complete) => {
              if (complete || controller.signal.aborted || retry === void 0) return;
              schedule(true, retry.delay);
              retry.delay = Math.min(retry.delay * 2, retry.max);
            }, () => {
              if (controller.signal.aborted) return;
              setRemoteSearch((previous) => ({
                ...previous,
                status: "error",
                complete: true,
                hasMore: false
              }));
            });
          }, delay);
        };
        schedule(false, expanded ? 0 : SEARCH_DEBOUNCE_MS);
        return () => {
          window.clearTimeout(timer);
          controller.abort();
        };
      }, [
        collapsed,
        normalizedQuery,
        archivedSearch,
        searchedArchive,
        before,
        searchSessions,
        searchRetryMs,
        searchRetryMaxMs
      ]);
      const onSessionUnarchive = (0, import_react5.useCallback)((sessionId) => {
        unarchiveSession(sessionId).catch((reason) => {
          console.warn("session unarchive rejected:", reason);
        });
      }, [unarchiveSession]);
      const pickOrder = (0, import_react5.useCallback)((mode) => {
        actions.setOrderBy(mode, activeSessionOrders);
      }, [actions, activeSessionOrders]);
      const renderDirectoryFlow = (0, import_react5.useCallback)(
        (owner) => renderSlot("sidebar.workspaces.directoryFlow", owner),
        [renderSlot]
      );
      const pickWorkspace = (0, import_react5.useCallback)((workspaceId) => {
        closeAddWorkspace();
        startSession(workspaceId, { clearPreviousDraft: false });
      }, [closeAddWorkspace, startSession]);
      const closePicker = (0, import_react5.useCallback)(() => {
        closeAddWorkspace();
      }, [closeAddWorkspace]);
      return /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: clsx(WorkspaceBrowser_default.root, !wide && WorkspaceBrowser_default.rail), children: [
        /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: clsx(WorkspaceBrowser_default.sectionHeader, wide && searchSpacingMotionEnabled && WorkspaceBrowser_default.searchSpacingMotion), "data-sidebar-workspace-header": "", children: [
          wide && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: clsx(WorkspaceBrowser_default.sectionLabel, WorkspaceBrowser_default.wide, searchExpanded && WorkspaceBrowser_default.sectionLabelHidden), children: groupBy === "flat" ? t("section.sessions") : t("section.workspaces") }),
          wide && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { className: clsx(WorkspaceBrowser_default.searchSlot, searchExpanded && WorkspaceBrowser_default.searchSlotExpanded), children: /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)(
            "div",
            {
              ref: searchRoot,
              className: clsx(WorkspaceBrowser_default.search, searchExpanded && WorkspaceBrowser_default.searchExpanded),
              onClick: () => {
                closeAddWorkspace();
                changeSearchExpanded(true);
                focusSearch();
              },
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.Tooltip, { label: t("search"), shortcutKeys: searchShortcut?.keys, side: "bottom", delayMs: 500, disabled: searchExpanded, portal: true, children: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
                  "button",
                  {
                    type: "button",
                    className: WorkspaceBrowser_default.searchButton,
                    "aria-label": t("search.sessions.aria"),
                    "aria-keyshortcuts": searchShortcut?.aria,
                    "aria-expanded": searchExpanded,
                    onClick: () => {
                      requestSearch();
                    },
                    children: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconSearchOutlineRegular, { size: searchExpanded ? 11 : 14 })
                  }
                ) }),
                /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
                  "input",
                  {
                    ref: searchInput,
                    className: WorkspaceBrowser_default.searchInput,
                    type: "text",
                    placeholder: t("search.placeholder"),
                    maxLength: SEARCH_QUERY_MAX_CODE_UNITS,
                    value: query,
                    tabIndex: searchExpanded ? 0 : -1,
                    onChange: (e) => {
                      setQuery(sanitizeSearchQuery(e.target.value));
                    },
                    onKeyDown: (e) => {
                      if (e.key !== "Escape") return;
                      setQuery("");
                      changeSearchExpanded(false);
                    }
                  }
                ),
                searchExpanded && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
                  "button",
                  {
                    type: "button",
                    className: WorkspaceBrowser_default.clearButton,
                    "aria-label": t("search.clear"),
                    onClick: (e) => {
                      e.stopPropagation();
                      setQuery("");
                      changeSearchExpanded(false);
                    },
                    children: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconCloseFillRegular, {})
                  }
                )
              ]
            }
          ) }),
          /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: clsx(WorkspaceBrowser_default.headerActions, wide && searchExpanded && WorkspaceBrowser_default.headerActionsHidden), children: [
            wide && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
              ViewOptionsMenu,
              {
                groupBy,
                orderBy,
                archivedFilter,
                onGroupPick: actions.setGroupBy,
                onOrderPick: pickOrder,
                onArchivedFilterPick: actions.setArchivedFilter,
                t
              }
            ),
            directoryFlowAvailable && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.Tooltip, { label: t("workspace.add"), shortcutKeys: addShortcut?.keys, side: "bottom", delayMs: 500, portal: true, children: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
              "button",
              {
                ref: wsPlusRef,
                type: "button",
                className: WorkspaceBrowser_default.iconButton,
                "aria-label": t("workspace.add"),
                "aria-keyshortcuts": addShortcut?.aria,
                onClick: () => {
                  requestAddWorkspace();
                },
                children: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconProjectAddOutlineRegular, { size: wide ? 16 : 18 })
              }
            ) })
          ] }),
          headerActions > 0 && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
            "div",
            {
              className: clsx(WorkspaceBrowser_default.headerActions, WorkspaceBrowser_default.headerActionList, searchExpanded && WorkspaceBrowser_default.headerActionsHidden),
              style: { "--workspace-header-action-count": headerActions },
              children: renderSlot("sidebar.workspaces.header.action", { busy: shortcutState.directoryBusy, addWorkspace })
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
            WorkspacePickFlow,
            {
              t,
              open: wsPickerOpen,
              anchorRef: wsPlusRef,
              useWorkspaces,
              createWorkspace,
              useDirectoryFlow,
              renderDirectoryFlow,
              addOnly: true,
              ref: pickFlow,
              onBusyChange: setDirectoryBusy,
              side: "right",
              onPick: pickWorkspace,
              onClose: closePicker
            }
          )
        ] }),
        !wide && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { className: WorkspaceBrowser_default.search, children: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.Tooltip, { label: t("search"), shortcutKeys: searchShortcut?.keys, portal: true, children: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
          "button",
          {
            type: "button",
            className: WorkspaceBrowser_default.searchButton,
            "aria-label": t("search.sessions.aria"),
            "aria-keyshortcuts": searchShortcut?.aria,
            onClick: () => {
              requestSearch();
            },
            children: /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(import_client8.IconSearchOutlineRegular, { size: 18 })
          }
        ) }) }),
        /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)(
          "div",
          {
            ref: wide ? bindScrollerRef : void 0,
            className: clsx(WorkspaceBrowser_default.listArea, collapsed && WorkspaceBrowser_default.collapsing),
            "data-sidebar-list-area": "",
            children: [
              wide && normalizedQuery !== "" && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
                SearchResults,
                {
                  usePanelInfo,
                  useSessionAccess,
                  useSessions,
                  useSessionStatus,
                  open: openSearchResult,
                  onUnarchive: onSessionUnarchive,
                  workspaces,
                  archivedSessionIds,
                  archivedFilter,
                  query: normalizedQuery,
                  remote: remoteSearch,
                  resultLimit: page.limit,
                  showMore,
                  renderSlot,
                  home,
                  t
                }
              ),
              wide && normalizedQuery === "" && (groupBy === "flat" ? /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
                FlatList,
                {
                  useSessionAccess,
                  usePanelInfo,
                  list,
                  sessionIds: orderedFlatSessionIds,
                  rowState,
                  onLeaveArchivedOnly: leaveArchivedOnly,
                  workspaceReady,
                  animationResetKey: `${groupBy}/${orderBy}/${archivedFilter}`,
                  useSessionStatus,
                  open: guardedOpen,
                  onSessionRenameRequest: requestSessionRename,
                  renderSlot,
                  renderFactorySlot,
                  useContextMenu,
                  useContextMenuOpener,
                  setSessionOrder: saveSessionOrder,
                  revealSessionId,
                  onSessionRevealed: acknowledgeSessionReveal,
                  home,
                  t
                }
              ) : /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
                SessionTree,
                {
                  useSessionAccess,
                  useWorkspaceAccess,
                  usePanelInfo,
                  list,
                  shortcuts,
                  useSessionStatus,
                  onSessionRenameRequest: requestSessionRename,
                  renderSlot,
                  renderFactorySlot,
                  useContextMenu,
                  useContextMenuOpener,
                  workspaces: orderedWorkspaces,
                  ungroupedSessionIds: orderedUngroupedSessionIds,
                  workspaceReady,
                  nestWorkspaces: groupBy === "workspace-tree",
                  animationResetKey: `${groupBy}/${orderBy}/${archivedFilter}`,
                  groupExpansion,
                  setGroupExpanded,
                  setSessionOrder: saveSessionOrder,
                  rowState,
                  onLeaveArchivedOnly: leaveArchivedOnly,
                  startSession,
                  open: guardedOpen,
                  insertWorkspaceBefore,
                  revealSessionId,
                  onSessionRevealed: acknowledgeSessionReveal,
                  home,
                  t,
                  remotePcTrees,
                  native,
                  orderSnapshot
                }
              ))
            ]
          }
        ),
        workspaceActionRequest !== null && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
          WorkspaceDialogs,
          {
            request: workspaceActionRequest,
            workspaces,
            deleteWorkspace,
            settleWorkspaceAction,
            t
          },
          `${workspaceActionRequest.action}/${workspaceActionRequest.workspaceId}`
        )
      ] });
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/contract.ts
    var MINIMUM_DSH_VERSION = "0.4.0-rc.2";
    var REQUIRED_CONTRACT = {
      package: "@deepseek-ai/dsh-client-ui-workspace",
      slot: {
        name: "sidebar.workspaces",
        kind: "single",
        priority: -100,
        shadowedPriority: 0
      },
      slots: ["inject", "register", "entries", "subscribe"],
      externals: [
        "@deepseek-ai/cordis",
        "@deepseek-ai/dsh-client-store",
        "@deepseek-ai/dsh-client-ui-primitives/client",
        "react",
        "react/jsx-runtime"
      ],
      workspaceSnapshot: ["items", "pinnedSessionIds", "archivedSessionIds"],
      workspaceSources: ["list", "environments", "checkResources"],
      workspaceView: ["workspaceId", "defaultEnvironmentId", "path", "title", "sessionIds"],
      sessionSources: ["list", "searchStream", "searchResultLimit", "using"],
      uiWorkspace: ["openSession", "startSession"],
      hooks: [
        "useWorkspaces",
        "useWorkspaceAccess",
        "useSessions",
        "useSessionStatus",
        "useSessionAccess",
        "usePanelInfo",
        "useSectionScroller"
      ],
      stylesheetsMeta: "meta().stylesheets[path].text(context)",
      indentFormula: "calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset) + var(--dsh-workspace-indent, 0px))",
      rowHeight: 32,
      iconSlot: "16x20"
    };
    function contractFingerprint(value) {
      const text = JSON.stringify(value);
      let hash = 0xcbf29ce484222325n;
      const prime = 0x100000001b3n;
      const mask = 0xffffffffffffffffn;
      for (let index = 0; index < text.length; index += 1) {
        hash ^= BigInt(text.charCodeAt(index));
        hash = hash * prime & mask;
      }
      return hash.toString(16).padStart(16, "0");
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/compat.ts
    function isRecord(value) {
      return typeof value === "object" && value !== null;
    }
    function isFunction(value) {
      return typeof value === "function";
    }
    function isObservable(value) {
      return isRecord(value) && isFunction(value.getSnapshot) && isFunction(value.subscribe);
    }
    var SEMVER_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
    function parseSemver(version) {
      const match = SEMVER_PATTERN.exec(version);
      if (match === null) return void 0;
      const prerelease = match[4] === void 0 ? [] : match[4].split(".").map((part) => /^\d+$/.test(part) ? Number(part) : part);
      return [Number(match[1]), Number(match[2]), Number(match[3]), prerelease];
    }
    function meetsMinimumDshVersion(version, minimum) {
      const installed = parseSemver(version);
      const floor = parseSemver(minimum);
      if (installed === void 0 || floor === void 0) return false;
      for (let index = 0; index < 3; index += 1) {
        if (installed[index] !== floor[index])
          return installed[index] > floor[index];
      }
      if (installed[3].length === 0 || floor[3].length === 0) return installed[3].length === 0;
      for (let index = 0; index < Math.max(installed[3].length, floor[3].length); index += 1) {
        const left = installed[3][index];
        const right = floor[3][index];
        if (left === right) continue;
        if (left === void 0) return false;
        if (right === void 0) return true;
        if (typeof left === "number" && typeof right === "number") return left > right;
        if (typeof left === "number") return false;
        if (typeof right === "number") return true;
        return left > right;
      }
      return true;
    }
    function installedDshVersion(globalObject = globalThis) {
      if (!isRecord(globalObject)) return void 0;
      const boot = globalObject.__DSH_BOOT__;
      if (!isRecord(boot)) return void 0;
      const release = boot.release;
      if (!isRecord(release)) return void 0;
      return typeof release.version === "string" ? release.version : void 0;
    }
    function checkNativeWorkspacesCompat(probe, options = {}) {
      const reasons = [];
      const version = options.version;
      if (version === void 0) reasons.push("dsh-version:unknown");
      else if (!meetsMinimumDshVersion(version, MINIMUM_DSH_VERSION)) {
        reasons.push(`dsh-version:${version}`);
      }
      const slots = probe.slots;
      if (!isRecord(slots)) reasons.push("missing:slots");
      else {
        for (const method of REQUIRED_CONTRACT.slots) {
          if (!isFunction(slots[method])) reasons.push(`slots.${method}`);
        }
      }
      const workspaces = probe.workspaces;
      if (!isRecord(workspaces)) reasons.push("missing:workspaces");
      else {
        if (!isObservable(workspaces.list)) reasons.push("workspaces.list");
        else {
          try {
            const snapshot = workspaces.list.getSnapshot();
            if (!isRecord(snapshot)) reasons.push("workspaces.list.snapshot");
            else {
              for (const field of REQUIRED_CONTRACT.workspaceSnapshot) {
                if (!Array.isArray(snapshot[field])) reasons.push(`workspaces.list.${field}`);
              }
              if (Array.isArray(snapshot.items)) {
                const first = snapshot.items[0];
                if (isRecord(first)) {
                  for (const field of REQUIRED_CONTRACT.workspaceView) {
                    if (!(field in first)) reasons.push(`workspaceView.${field}`);
                  }
                }
              }
            }
          } catch {
            reasons.push("workspaces.list.threw");
          }
        }
        for (const source of REQUIRED_CONTRACT.workspaceSources) {
          if (source === "checkResources") {
            if (!isFunction(workspaces.checkResources)) reasons.push("workspaces.checkResources");
          } else if (!isObservable(workspaces[source])) reasons.push(`workspaces.${source}`);
        }
      }
      const sessions = probe.sessions;
      if (!isRecord(sessions)) reasons.push("missing:sessions");
      else {
        if (!isObservable(sessions.list)) reasons.push("sessions.list");
        for (const method of REQUIRED_CONTRACT.sessionSources) {
          if (method === "list") continue;
          if (!isFunction(sessions[method]) && !(method === "searchResultLimit" && typeof sessions[method] === "number")) {
            reasons.push(`sessions.${method}`);
          }
        }
      }
      const uiWorkspace = probe.uiWorkspace;
      if (!isRecord(uiWorkspace)) reasons.push("missing:uiWorkspace");
      else {
        for (const method of REQUIRED_CONTRACT.uiWorkspace) {
          if (!isFunction(uiWorkspace[method])) reasons.push(`uiWorkspace.${method}`);
        }
      }
      if (!isRecord(probe.shortcuts) || !isObservable(probe.shortcuts.catalog))
        reasons.push("shortcuts.catalog");
      if (!isRecord(probe.contextMenus) || !isObservable(probe.contextMenus.opener))
        reasons.push("contextMenus.opener");
      if (!isRecord(probe.remote) || !("$host" in probe.remote)) reasons.push("remote.$host");
      return {
        compatible: reasons.length === 0,
        reasons,
        ...version === void 0 ? {} : { version },
        contractFingerprint: contractFingerprint(REQUIRED_CONTRACT)
      };
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/controller.ts
    var NativeWorkspacesStatusStore = class {
      value = { state: "inactive", reasons: [] };
      listeners = /* @__PURE__ */ new Set();
      getSnapshot = () => this.value;
      subscribe = (listener) => {
        this.listeners.add(listener);
        return () => {
          this.listeners.delete(listener);
        };
      };
      set(next) {
        const same = this.value.state === next.state && this.value.version === next.version && this.value.reasons.length === next.reasons.length && this.value.reasons.every((reason, index) => reason === next.reasons[index]);
        if (same) return;
        this.value = { ...next, reasons: [...next.reasons] };
        for (const listener of [...this.listeners]) listener();
      }
    };
    var nativeWorkspacesStatus = new NativeWorkspacesStatusStore();
    function createNativeWorkspacesController(options) {
      const status = options.status ?? new NativeWorkspacesStatusStore();
      let release;
      let stopped = false;
      const releaseRegistration = () => {
        const dispose = release;
        release = void 0;
        if (dispose !== void 0) {
          try {
            dispose();
          } catch {
          }
        }
      };
      return {
        status,
        sync() {
          if (stopped) return;
          const configured = options.host.state.getSnapshot().configured === true;
          const version = options.version !== void 0 ? options.version() : installedDshVersion();
          const compat = checkNativeWorkspacesCompat(options.probe(), { version });
          if (!compat.compatible) {
            releaseRegistration();
            status.set({
              state: configured ? "incompatible" : "inactive",
              reasons: compat.reasons,
              ...compat.version === void 0 ? {} : { version: compat.version }
            });
            return;
          }
          if (!configured) {
            releaseRegistration();
            status.set({
              state: "inactive",
              reasons: [],
              ...compat.version === void 0 ? {} : { version: compat.version }
            });
            return;
          }
          if (release === void 0) {
            const registerOptions = typeof options.registerOptions === "function" ? options.registerOptions() : options.registerOptions;
            if (registerOptions === void 0) {
              status.set({
                state: "inactive",
                reasons: [],
                ...compat.version === void 0 ? {} : { version: compat.version }
              });
              return;
            }
            try {
              release = options.slots.inject("sidebar.workspaces", () => {
                const dispose = options.slots.register(
                  registerOptions,
                  options.component
                );
                const children = options.childrenSource?.();
                let borrowed;
                if (children !== void 0 && typeof options.slots.entries === "function") {
                  const own = options.slots.entries("sidebar.workspaces").find(
                    (entry) => entry.options?.priority === -100
                  );
                  if (own !== void 0 && own.children === void 0) {
                    own.children = children;
                    borrowed = own;
                  }
                }
                return () => {
                  if (borrowed !== void 0) {
                    delete borrowed.children;
                    borrowed = void 0;
                  }
                  dispose();
                };
              });
            } catch (error) {
              release = void 0;
              status.set({
                state: "error",
                reasons: [error instanceof Error ? error.message : String(error)],
                ...compat.version === void 0 ? {} : { version: compat.version }
              });
              return;
            }
          }
          status.set({
            state: release === void 0 ? "inactive" : "active",
            reasons: [],
            ...compat.version === void 0 ? {} : { version: compat.version }
          });
        },
        dispose() {
          stopped = true;
          releaseRegistration();
          status.set({ state: "inactive", reasons: [] });
        }
      };
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/stock/shortcuts.ts
    var import_dsh_client_store2 = require("@deepseek-ai/dsh-client-store");
    function createWorkspaceShortcutControls() {
      const state = (0, import_dsh_client_store2.createSnapshotStore)({
        searchRequest: 0,
        addRequested: false,
        directoryBusy: false,
        renameTarget: null
      });
      return {
        state,
        search: () => {
          state.set({ ...state.getSnapshot(), searchRequest: state.getSnapshot().searchRequest + 1 });
        },
        add: () => {
          state.set(state.getSnapshot().directoryBusy ? state.getSnapshot() : { ...state.getSnapshot(), addRequested: true });
        },
        closeAdd: () => {
          state.set({ ...state.getSnapshot(), addRequested: false });
        },
        directoryBusy: (busy) => {
          state.set({ ...state.getSnapshot(), directoryBusy: busy });
        },
        rename: (sessionId, currentTitle) => {
          state.set({ ...state.getSnapshot(), renameTarget: { sessionId, currentTitle } });
        },
        closeRename: () => {
          state.set({ ...state.getSnapshot(), renameTarget: null });
        }
      };
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/workspace-expansion.ts
    var REMOTE_EXPANSION_STORAGE_KEY = "dsh.remoteAgents.workspaceExpansion.v1";
    var EMPTY = {};
    function parseRemoteExpansion(raw) {
      let value = raw;
      if (typeof raw === "string") {
        try {
          value = JSON.parse(raw);
        } catch {
          return EMPTY;
        }
      }
      if (typeof value !== "object" || value === null || Array.isArray(value)) return EMPTY;
      const state = {};
      for (const [workspaceId, expanded] of Object.entries(value)) {
        if (workspaceId !== "" && typeof expanded === "boolean") state[workspaceId] = expanded;
      }
      return state;
    }
    function createRemoteExpansionStore(storage, key = REMOTE_EXPANSION_STORAGE_KEY) {
      let state = EMPTY;
      try {
        const raw = storage?.getItem(key) ?? null;
        if (raw !== null) state = parseRemoteExpansion(raw);
      } catch {
        state = EMPTY;
      }
      const listeners = /* @__PURE__ */ new Set();
      const publish = (next) => {
        state = next;
        try {
          storage?.setItem(key, JSON.stringify(state));
        } catch {
        }
        for (const listener of [...listeners]) listener();
      };
      return {
        getSnapshot: () => state,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        set: (workspaceId, expanded) => {
          if (state[workspaceId] === expanded) return;
          publish({ ...state, [workspaceId]: expanded });
        },
        seed: (entries) => {
          const missing = Object.entries(entries).filter(
            ([workspaceId, expanded]) => workspaceId !== "" && typeof expanded === "boolean" && !Object.hasOwn(state, workspaceId)
          );
          if (missing.length === 0) return;
          publish({ ...state, ...Object.fromEntries(missing) });
        }
      };
    }

    // packages/plugin-remote-agents/src/client/native-workspaces/register.tsx
    var import_jsx_runtime8 = require("react/jsx-runtime");
    function pcRole(nodeId, host, peer) {
      const state = host.state.getSnapshot();
      const leaderId = state.cluster?.leaderId ?? state.admin?.leaderId;
      if (leaderId === nodeId) return "leader";
      if (peer.roles?.worker === true) return "worker";
      if (peer.roles?.voter === true) return "voter";
      return void 0;
    }
    function computeRemotePcs(host) {
      const snapshot = host.catalog.getSnapshot();
      return snapshot.peers.map((peer) => ({
        nodeId: peer.nodeId,
        label: peer.catalog?.hostName?.trim() || peer.label || peer.nodeId,
        reachable: peer.reachable === true,
        lastContact: peer.lastContact,
        role: pcRole(peer.nodeId, host, peer)
      }));
    }
    function createNativeWorkspacesRuntime(options) {
      const { host, workspaces, t } = options;
      const pcSource = new Store([]);
      const syncPcs = () => {
        pcSource.set(computeRemotePcs(host));
      };
      syncPcs();
      const orderStore = createPresentationOrderStore(browserOrderStorage());
      const remoteExpansion = createRemoteExpansionStore(browserOrderStorage());
      const runtime = {
        t,
        pcSource,
        orderStore,
        remoteExpansion,
        splitWorkspaces: (items) => splitRemoteWorkspaces(items),
        displayTitle: remoteWorkspaceDisplayTitle,
        isRemoteWorkspaceId: (workspaceId) => typeof workspaceId === "string" && workspaceId.startsWith("rw-"),
        reorderRemoteSession: async (workspaceId, sessionId, beforeSessionId) => {
          if (typeof workspaces.insertSessionBefore !== "function") return;
          return await workspaces.insertSessionBefore(workspaceId, sessionId, beforeSessionId);
        },
        notifyArchivedNotOpenable: () => {
          console.warn("[remote-agents] archived session is not openable");
        }
      };
      return { runtime, syncPcs, pcSource };
    }
    function buildBrowserInjected(options) {
      const { services, ctx, workspaceActionRequest, shortcutControls } = options;
      const { slots, workspaces, sessions, uiWorkspace, shortcuts, contextMenus, remote } = services;
      const directoryFlow = {
        getSnapshot: () => slots.entries("sidebar.workspaces.directoryFlow").length > 0,
        subscribe: (listener) => slots.subscribe("sidebar.workspaces.directoryFlow", listener)
      };
      const headerActionCount = {
        getSnapshot: () => slots.entries("sidebar.workspaces.header.action").length,
        subscribe: (listener) => slots.subscribe("sidebar.workspaces.header.action", listener)
      };
      const hostInfo = {
        getSnapshot: () => remote.$host,
        subscribe: (listener) => typeof ctx.on === "function" ? ctx.on("connection/reset", listener) : () => void 0
      };
      return {
        settleWorkspaceAction: () => {
          workspaceActionRequest.set(null);
        },
        startSession: (workspaceId, options2) => uiWorkspace.startSession(workspaceId, options2),
        open: (sessionId) => uiWorkspace.openSession(sessionId),
        searchSessions: (request, signal) => sessions.searchStream(request, signal),
        searchResultLimit: sessions.searchResultLimit,
        requestSessionRename: shortcutControls.rename,
        notifyArchivedNotOpenable: () => {
          console.warn("[remote-agents] archived session is not openable");
        },
        deleteWorkspace: async (workspaceId) => {
          await workspaces.delete(workspaceId);
        },
        insertWorkspaceBefore: async (workspaceId, beforeWorkspaceId) => {
          await workspaces.insertBefore(workspaceId, beforeWorkspaceId);
        },
        unarchiveSession: async (sessionId) => {
          await workspaces.unarchiveSession(sessionId);
        },
        createWorkspace: (input) => workspaces.create(input),
        requestSearch: shortcutControls.search,
        requestAddWorkspace: shortcutControls.add,
        closeAddWorkspace: shortcutControls.closeAdd,
        setDirectoryBusy: shortcutControls.directoryBusy,
        hooks: {
          workspaceActionRequest,
          contextMenuOpener: contextMenus.opener,
          directoryFlow,
          hostInfo,
          headerActionCount,
          searchRetryMs: { getSnapshot: () => void 0, subscribe: () => () => void 0 },
          searchRetryMaxMs: { getSnapshot: () => void 0, subscribe: () => () => void 0 },
          workspaceShortcuts: shortcutControls.state,
          shortcuts: shortcuts.catalog
        }
      };
    }
    function installNativeWorkspacesAdapter(options) {
      const { ctx, scope, host, t } = options;
      const get2 = (name2) => {
        try {
          return scope.get(name2);
        } catch {
          return void 0;
        }
      };
      const slots = get2("slots");
      const uiWorkspace = get2("uiWorkspace");
      const workspaces = get2("workspaces");
      const sessions = get2("sessions");
      const shortcuts = get2("shortcuts");
      const contextMenus = get2("contextMenus");
      const remote = get2("remote");
      if (slots === void 0 || uiWorkspace === void 0 || workspaces === void 0 || sessions === void 0 || shortcuts === void 0 || contextMenus === void 0 || remote === void 0) {
        return void 0;
      }
      const viewStore = createWorkspaceViewStore();
      const shortcutControls = createWorkspaceShortcutControls();
      const workspaceActionRequest = new Store(null);
      const { runtime, syncPcs } = createNativeWorkspacesRuntime({ host, workspaces, t });
      const services = { slots, uiWorkspace, workspaces, sessions, shortcuts, contextMenus, remote };
      const browserInjected = buildBrowserInjected({
        services,
        ctx,
        workspaceActionRequest,
        shortcutControls
      });
      const component = (props) => /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(WorkspaceBrowser, { ...props, native: runtime });
      const probe = () => services;
      const registerOptions = () => {
        const entries = typeof slots.entries === "function" ? slots.entries("sidebar.workspaces") : [];
        const stockEntry = entries.find(
          (entry) => (entry?.options?.priority ?? 0) === 0 && typeof entry?.inject === "function"
        );
        if (stockEntry === void 0) return void 0;
        return {
          name: "sidebar.workspaces",
          priority: -100,
          locale: "workspace",
          inject: stockEntry.inject,
          store: stockEntry.store
        };
      };
      const childrenSource = () => {
        const entries = typeof slots.entries === "function" ? slots.entries("sidebar.workspaces") : [];
        return entries.find(
          (entry) => (entry?.options?.priority ?? 0) === 0 && typeof entry?.inject === "function"
        )?.children;
      };
      const controller = createNativeWorkspacesController({
        slots,
        component,
        registerOptions,
        childrenSource,
        host,
        probe,
        status: nativeWorkspacesStatus
      });
      let disposed = false;
      const dispose = () => {
        if (disposed) return;
        disposed = true;
        offHost();
        offCatalog();
        offSlots();
        controller.dispose();
      };
      const offHost = host.state.subscribe(() => {
        controller.sync();
      });
      const offCatalog = host.catalog.subscribe(() => {
        syncPcs();
      });
      const offSlots = typeof slots.subscribe === "function" ? slots.subscribe("sidebar.workspaces", () => controller.sync()) : () => void 0;
      scope.effect(
        () => () => {
          dispose();
        },
        "remote agents native workspaces adapter"
      );
      controller.sync();
      return { controller, dispose };
    }

    // packages/plugin-remote-agents/src/client/session.tsx
    var import_react6 = require("react");

    // packages/plugin-remote-agents/src/client/browser.ts
    function openOwnerPage(url, t) {
      if (typeof window === "undefined" || typeof window.open !== "function") {
        throw new Error(t("system browser is not available"));
      }
      const opened = window.open(url, "_blank");
      if (opened === null) {
        if (globalThis.dshDesktop !== void 0) return;
        throw new Error(t("the system browser could not open the owner verification page"));
      }
      try {
        opened.opener = null;
      } catch {
      }
    }

    // packages/plugin-remote-agents/src/client/focus.ts
    function captureFocusRestorer() {
      const active = typeof document === "undefined" ? null : document.activeElement;
      return () => {
        const restore = () => {
          if (active === null || active.isConnected === false) return;
          if (typeof active.focus === "function") active.focus();
        };
        if (typeof setTimeout === "function") setTimeout(restore, 0);
        else restore();
      };
    }

    // packages/plugin-remote-agents/src/client/interaction.ts
    function decisionValueKey(value) {
      if (typeof value === "string") return value;
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    }
    function decisionRequestId(interactionId, value) {
      return `decision:${interactionId}:${decisionValueKey(value)}`;
    }
    function isComposerReadOnly(offline, canPrompt) {
      return offline || canPrompt !== true;
    }
    function createRefreshGate() {
      let inFlight = false;
      return {
        tryBegin(offline, force) {
          if (offline && !force) return false;
          if (inFlight) return false;
          inFlight = true;
          return true;
        },
        finish() {
          inFlight = false;
        }
      };
    }
    function shouldClearDraftAfterSend(currentDraft, sentText) {
      return currentDraft === sentText;
    }
    function stopControlVisible(input) {
      return input.initialized && input.running && !input.offline && input.canStop === true;
    }
    function openLocalSession(services, sessionId) {
      localSelection.set(sessionId);
      services.uiWorkspace?.openSession(sessionId);
    }

    // packages/plugin-remote-agents/src/client/sections.ts
    var DEFAULT_REMOTE_SECTIONS = [
      "environment",
      "subagents",
      "waiting",
      "relation"
    ];
    var SECTION_ORDER_KEY = "dsh-studio.remote-agents.section-order";
    function normalizeSectionOrder(value) {
      const known = new Set(DEFAULT_REMOTE_SECTIONS);
      const result = [];
      if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === "string" && known.has(item)) {
            const id = item;
            if (!result.includes(id)) result.push(id);
          }
        }
      }
      for (const id of DEFAULT_REMOTE_SECTIONS) {
        if (!result.includes(id)) result.push(id);
      }
      return result;
    }
    function visibleSectionIds(order, visible) {
      return normalizeSectionOrder(order).filter(
        (id) => id === "environment" || id === "subagents" || id === "waiting" && visible.waiting || id === "relation" && visible.relation
      );
    }
    function moveSectionAmong(order, id, direction, visible) {
      const next = normalizeSectionOrder(order);
      const from = next.indexOf(id);
      if (from < 0) return next;
      let target = from + direction;
      while (target >= 0 && target < next.length) {
        const candidate = next[target];
        if (candidate === void 0 || visible.includes(candidate)) break;
        target += direction;
      }
      if (target < 0 || target >= next.length) return next;
      const moved = next[from];
      const crossed = next[target];
      if (moved === void 0 || crossed === void 0) return next;
      next[from] = crossed;
      next[target] = moved;
      return next;
    }
    function readSectionOrder() {
      try {
        if (typeof window === "undefined") return [...DEFAULT_REMOTE_SECTIONS];
        const raw = window.localStorage.getItem(SECTION_ORDER_KEY);
        return normalizeSectionOrder(raw === null ? null : JSON.parse(raw));
      } catch {
        return [...DEFAULT_REMOTE_SECTIONS];
      }
    }
    function writeSectionOrder(order) {
      try {
        if (typeof window !== "undefined") {
          window.localStorage.setItem(SECTION_ORDER_KEY, JSON.stringify(normalizeSectionOrder(order)));
        }
      } catch {
      }
    }

    // packages/plugin-remote-agents/src/client/selection.ts
    function targetFromSession(row, catalog) {
      return {
        nodeId: row.nodeId,
        sessionId: row.sessionId,
        title: row.title,
        ...row.role === void 0 ? {} : { role: row.role },
        ...row.leadSessionId === void 0 ? {} : { leadSessionId: row.leadSessionId },
        ...row.taskId === void 0 ? {} : { taskId: row.taskId },
        ...row.workspaceId === void 0 ? {} : { workspaceId: row.workspaceId },
        ...(row.clusterId ?? catalog?.clusterId) === void 0 ? {} : { clusterId: row.clusterId ?? catalog?.clusterId },
        ...(row.profileId ?? catalog?.profileId) === void 0 ? {} : { profileId: row.profileId ?? catalog?.profileId },
        ...(row.instanceId ?? catalog?.instanceId) === void 0 ? {} : { instanceId: row.instanceId ?? catalog?.instanceId }
      };
    }
    function resultMatchesTarget(target, result) {
      return result.nodeId === target.nodeId && (target.clusterId === void 0 || result.clusterId === target.clusterId) && (target.profileId === void 0 || result.profileId === target.profileId) && (target.instanceId === void 0 || result.instanceId === target.instanceId);
    }

    // packages/plugin-remote-agents/src/client/session.tsx
    var import_jsx_runtime9 = require("react/jsx-runtime");
    var scrollPositions = /* @__PURE__ */ new Map();
    function parseQuestions(interaction) {
      return (interaction.questions ?? []).filter(
        (item) => typeof item === "object" && item !== null && !Array.isArray(item)
      );
    }
    function eventText(data) {
      if (typeof data === "string") return data;
      if (typeof data !== "object" || data === null) return void 0;
      const record = data;
      if (typeof record.text === "string" && record.text.trim() !== "") return record.text;
      if (typeof record.message === "string" && record.message.trim() !== "") return record.message;
      if (Array.isArray(record.content)) {
        const parts = record.content.map((part) => {
          if (typeof part === "string") return part;
          if (typeof part === "object" && part !== null && "text" in part) {
            const text = part.text;
            return typeof text === "string" ? text : "";
          }
          return "";
        }).filter((part) => part !== "");
        if (parts.length > 0) return parts.join("\n");
      }
      if (typeof record.content === "string") return record.content;
      return void 0;
    }
    function summarize(data) {
      if (data === void 0) return "";
      try {
        const text = JSON.stringify(data);
        if (text === void 0) return "";
        return text.length > 1200 ? `${text.slice(0, 1200)}\u2026` : text;
      } catch {
        return String(data);
      }
    }
    function EventRow({
      event,
      t
    }) {
      const type = event.type;
      const text = eventText(event.data);
      if ((type === "user/message" || type.startsWith("user/")) && text !== void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-msg user", "data-ra-event": type, children: [
          /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-msg-role", children: t("You") }),
          text
        ] });
      }
      if ((type === "assistant/message" || type.startsWith("assistant/")) && text !== void 0) {
        return /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-msg assistant", "data-ra-event": type, children: [
          /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-msg-role", children: t("Assistant") }),
          text
        ] });
      }
      const summary = summarize(event.data);
      return /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("details", { className: "ra-event", "data-ra-event": type, children: [
        /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("summary", { children: [
          type,
          typeof event.time === "number" ? ` \xB7 ${new Date(event.time).toLocaleTimeString()}` : ""
        ] }),
        summary === "" ? null : /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("pre", { children: summary })
      ] });
    }
    function questionTitle(question, t) {
      return typeof question.question === "string" ? question.question : typeof question.header === "string" ? question.header : t("Question");
    }
    function QuestionCard(props) {
      const questions = parseQuestions(props.interaction);
      const [selected, setSelected] = (0, import_react6.useState)({});
      const [custom, setCustom] = (0, import_react6.useState)({});
      const answer = () => {
        props.onSubmit({
          answers: questions.map((question) => {
            const id = typeof question.id === "string" ? question.id : "question";
            const chosen = selected[id] ?? [];
            const other = custom[id]?.trim();
            return {
              id,
              selected: chosen,
              ...other === void 0 || other === "" ? {} : { custom: other }
            };
          })
        });
      };
      return /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-card q", children: [
        /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-card-title", children: props.t("Question") }),
        questions.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-card-desc", children: props.t("The session asked a question without structured details.") }) : questions.map((question, index) => {
          const id = typeof question.id === "string" ? question.id : `question-${String(index)}`;
          const options = Array.isArray(question.options) ? question.options.filter(
            (option) => typeof option === "object" && option !== null
          ) : [];
          const multi = question.multiSelect === true;
          return /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-card-desc", children: [
            /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { children: /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("strong", { children: questionTitle(question, props.t) }) }),
            typeof question.detail === "string" ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-card-note", children: question.detail }) : null,
            /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-card-actions", style: { marginTop: 6 }, children: options.map((option) => {
              const label = typeof option.label === "string" ? option.label : String(option);
              const active = (selected[id] ?? []).includes(label);
              return /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
                "button",
                {
                  type: "button",
                  className: `ra-btn${active ? " ra-primary" : ""}`,
                  disabled: props.disabled,
                  "aria-pressed": active,
                  title: typeof option.description === "string" ? option.description : void 0,
                  onClick: () => setSelected((previous) => {
                    const current = previous[id] ?? [];
                    return {
                      ...previous,
                      [id]: multi ? active ? current.filter((item) => item !== label) : [...current, label] : [label]
                    };
                  }),
                  children: label
                },
                label
              );
            }) }),
            options.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
              "input",
              {
                type: "text",
                "aria-label": props.t("Answer to {question}", {
                  question: questionTitle(question, props.t)
                }),
                placeholder: props.t("Your answer"),
                disabled: props.disabled,
                value: custom[id] ?? "",
                onChange: (event) => setCustom((previous) => ({ ...previous, [id]: event.target.value })),
                style: { marginTop: 6, width: "100%", boxSizing: "border-box" }
              }
            ) : null
          ] }, id);
        }),
        /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-card-actions", children: /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
          "button",
          {
            type: "button",
            className: "ra-btn ra-primary",
            disabled: props.disabled,
            onClick: answer,
            children: props.t("Submit answer")
          }
        ) }),
        /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-card-note", children: props.t("Remote answers may require owner verification on this PC.") })
      ] });
    }
    function SessionView(props) {
      const { target, hostState, services, t } = props;
      const key = draftKey(target.nodeId, target.sessionId, target);
      const cached = sessionCache.get(key);
      const [result, setResult] = (0, import_react6.useState)(cached?.result ?? null);
      const [history, setHistory] = (0, import_react6.useState)(cached?.history ?? []);
      const [offline, setOffline] = (0, import_react6.useState)(() => isSessionOffline(key));
      const [initialized, setInitialized] = (0, import_react6.useState)(false);
      const [hasOlder, setHasOlder] = (0, import_react6.useState)(() => cached?.result.hasOlder === true);
      const [loadingOlder, setLoadingOlder] = (0, import_react6.useState)(false);
      const [relationsStale, setRelationsStale] = (0, import_react6.useState)(false);
      const [error, setError] = (0, import_react6.useState)(null);
      const [notice, setNotice] = (0, import_react6.useState)(null);
      const [busy, setBusy] = (0, import_react6.useState)(false);
      const draft = (0, import_react6.useSyncExternalStore)(
        (listener) => drafts.subscribe(key, listener),
        () => drafts.get(key) ?? ""
      );
      const [relations, setRelations] = (0, import_react6.useState)({ kind: "none", rows: [] });
      const [verification, setVerification] = (0, import_react6.useState)(null);
      const [verificationError, setVerificationError] = (0, import_react6.useState)(null);
      const [sectionOrder, setSectionOrder] = (0, import_react6.useState)(readSectionOrder);
      const resultRef = (0, import_react6.useRef)(result);
      const historyRef = (0, import_react6.useRef)(history);
      const draftRef = (0, import_react6.useRef)(draft);
      const offlineRef = (0, import_react6.useRef)(isSessionOffline(key));
      const requestGuardRef = (0, import_react6.useRef)(createLatestRequestGuard());
      const olderGuardRef = (0, import_react6.useRef)(createLatestRequestGuard());
      const mountedRef = (0, import_react6.useRef)(true);
      const refreshGateRef = (0, import_react6.useRef)(createRefreshGate());
      const threadRef = (0, import_react6.useRef)(null);
      const panelRef = (0, import_react6.useRef)(null);
      const returnStack = (0, import_react6.useSyncExternalStore)(
        remoteReturnStack.subscribe,
        remoteReturnStack.getSnapshot
      );
      resultRef.current = result;
      historyRef.current = history;
      draftRef.current = draft;
      const applyResult = (0, import_react6.useCallback)(
        (next, append) => {
          const historyState = nextHistoryState(resultRef.current, next, append);
          setResult(historyState.result);
          setHasOlder(historyState.hasOlder);
          if (next.reset) {
            olderGuardRef.current.invalidate();
            setLoadingOlder(false);
          }
          setHistory((previous) => {
            return mergeHistory(previous, next, append);
          });
          setOffline(false);
          offlineRef.current = false;
          clearSessionOffline(key);
          setInitialized(true);
          setError(null);
          const mergedHistory = mergeHistory(historyRef.current, next, append);
          resultRef.current = historyState.result;
          historyRef.current = mergedHistory;
          sessionCache.set(key, { result: historyState.result, history: mergedHistory });
        },
        [key]
      );
      const refresh = (0, import_react6.useCallback)(
        async (force = false) => {
          if (!refreshGateRef.current.tryBegin(offlineRef.current, force)) return;
          const requestSeq = requestGuardRef.current.begin();
          try {
            const current = resultRef.current;
            const next = await fetchSession(
              target.nodeId,
              target.sessionId,
              current === null ? void 0 : current.cursor,
              target
            );
            if (!requestGuardRef.current.isCurrent(requestSeq)) return;
            if (!resultMatchesTarget(target, next)) {
              throw new ApiError(
                "address-mismatch",
                t("session address no longer matches the selected PC, profile or instance")
              );
            }
            applyResult(next, current !== null);
          } catch (cause) {
            if (!requestGuardRef.current.isCurrent(requestSeq)) return;
            const code = cause instanceof ApiError ? cause.code : "network";
            const message = cause instanceof Error ? cause.message : t("read failed");
            setOffline(true);
            offlineRef.current = true;
            markSessionOffline(key);
            setInitialized(true);
            setError(`${target.nodeId}: ${message}`);
            if (code === "session-not-found") setResult(null);
          } finally {
            refreshGateRef.current.finish();
          }
        },
        [applyResult, target.nodeId, target.sessionId]
      );
      (0, import_react6.useEffect)(() => {
        mountedRef.current = true;
        draftRef.current = drafts.get(key) ?? "";
        void refresh();
        const timer = setInterval(() => {
          if (!offlineRef.current) void refresh();
        }, 2600);
        return () => {
          mountedRef.current = false;
          requestGuardRef.current.invalidate();
          olderGuardRef.current.invalidate();
          clearInterval(timer);
        };
      }, [key, refresh]);
      (0, import_react6.useEffect)(() => {
        let disposed = false;
        const load = async () => {
          try {
            const next = await fetchRelations(target.sessionId, {
              nodeId: target.nodeId,
              ...target.profileId === void 0 ? {} : { profileId: target.profileId },
              ...target.instanceId === void 0 ? {} : { instanceId: target.instanceId }
            });
            if (!disposed) {
              setRelations({
                kind: next.kind,
                rows: next.rows
              });
              setRelationsStale(false);
            }
          } catch {
            if (!disposed) setRelationsStale(true);
          }
        };
        void load();
        const timer = setInterval(() => void load(), 6e3);
        return () => {
          disposed = true;
          clearInterval(timer);
        };
      }, [target.instanceId, target.nodeId, target.profileId, target.sessionId]);
      (0, import_react6.useEffect)(() => {
        const node = threadRef.current;
        if (node === null) return;
        const saved = scrollPositions.get(key);
        if (saved !== void 0) node.scrollTop = saved;
        const onScroll = () => {
          scrollPositions.set(key, node.scrollTop);
        };
        node.addEventListener("scroll", onScroll);
        return () => node.removeEventListener("scroll", onScroll);
      }, [key]);
      const loadOlder = async () => {
        if (loadingOlder || offline || !initialized) return;
        const firstSeq = historyRef.current[0]?.seq;
        if (firstSeq === void 0) return;
        setLoadingOlder(true);
        const request = olderGuardRef.current.begin();
        const baselineFirstSeq = firstSeq;
        const thread = threadRef.current;
        const previousHeight = thread?.scrollHeight ?? 0;
        const previousTop = thread?.scrollTop ?? 0;
        try {
          const page = await fetchSession(target.nodeId, target.sessionId, void 0, target, firstSeq);
          if (!canApplyOlderPage(
            mountedRef.current,
            olderGuardRef.current.isCurrent(request),
            baselineFirstSeq,
            historyRef.current[0]?.seq
          )) {
            return;
          }
          if (!resultMatchesTarget(target, page)) {
            throw new ApiError(
              "address-mismatch",
              t("session address no longer matches the selected PC, profile or instance")
            );
          }
          const merged = prependHistory(historyRef.current, page.history);
          historyRef.current = merged;
          setHistory(merged);
          const nextHasOlder = page.hasOlder === true || page.truncated;
          setHasOlder(nextHasOlder);
          const base = resultRef.current;
          if (base !== null) {
            const updated = nextHasOlder ? { ...base, hasOlder: true } : (() => {
              const { hasOlder: _hasOlder, ...rest } = base;
              return rest;
            })();
            resultRef.current = updated;
            setResult(updated);
            sessionCache.set(key, { result: updated, history: merged });
          }
          if (thread !== null && typeof requestAnimationFrame === "function") {
            requestAnimationFrame(() => {
              const current = threadRef.current;
              if (current !== null) {
                current.scrollTop = previousTop + (current.scrollHeight - previousHeight);
              }
            });
          }
        } catch (cause) {
          if (mountedRef.current && olderGuardRef.current.isCurrent(request)) {
            setNotice(`${target.nodeId}: ${cause instanceof Error ? cause.message : t("read failed")}`);
          }
        } finally {
          if (shouldClearOlderLoading(mountedRef.current, olderGuardRef.current.isCurrent(request))) {
            setLoadingOlder(false);
          }
        }
      };
      (0, import_react6.useEffect)(() => {
        panelRef.current?.focus();
      }, [key]);
      const localNodeId = hostState.localNodeId;
      const session = result?.session ?? null;
      const capability = result?.capabilities;
      const readOnly = isComposerReadOnly(offline, capability?.prompt) || !initialized;
      const title = result?.title ?? target.title ?? target.sessionId;
      const role = session?.role ?? target.role ?? (relations.kind === "none" ? void 0 : relations.kind);
      const pending = (result?.pendingInteractions ?? []).filter((item) => item.status === "pending");
      const relationVisible = relations.kind !== "none" && relations.rows.length > 0;
      const visibleSections = visibleSectionIds(sectionOrder, {
        waiting: pending.length > 0,
        relation: relationVisible
      });
      const relationUpRef = (0, import_react6.useRef)(null);
      const relationDownRef = (0, import_react6.useRef)(null);
      const moveRelation = (direction) => {
        const next = moveSectionAmong(sectionOrder, "relation", direction, visibleSections);
        if (next.join("|") === sectionOrder.join("|")) return;
        setSectionOrder(next);
        writeSectionOrder(next);
        const nextVisible = visibleSectionIds(next, {
          waiting: pending.length > 0,
          relation: relationVisible
        });
        const atEdge = direction === -1 ? nextVisible[0] === "relation" : nextVisible[nextVisible.length - 1] === "relation";
        const focusRef = atEdge ? direction === -1 ? relationDownRef : relationUpRef : direction === -1 ? relationUpRef : relationDownRef;
        requestAnimationFrame(() => focusRef.current?.focus());
      };
      const openRelated = (row) => {
        if (row.nodeId === localNodeId) {
          remoteSelection.set(null);
          clearRemoteReturn();
          services.layout?.selectPanel(null);
          openLocalSession(services, row.sessionId);
          return;
        }
        pushRemoteReturn(target);
        remoteSelection.set(
          targetFromSession(row, {
            ...result?.clusterId === void 0 ? {} : { clusterId: result.clusterId },
            ...result?.profileId === void 0 ? {} : { profileId: result.profileId },
            ...result?.instanceId === void 0 ? {} : { instanceId: result.instanceId }
          })
        );
        services.layout?.selectPanel("remote-agents-session");
      };
      const send = async () => {
        const text = draftRef.current;
        if (readOnly || busy || text.trim() === "") return;
        setBusy(true);
        setNotice(null);
        const requestId = promptCommandId(key, text);
        try {
          const outcome = await promptSession(target.nodeId, target.sessionId, text, requestId, target);
          settlePromptCommand(key, requestId, outcome.outcome);
          if (outcome.outcome === "accepted") {
            if (shouldClearDraftAfterSend(drafts.get(key), text)) {
              drafts.delete(key);
              draftRef.current = "";
            }
            await refresh();
          } else {
            const detail = outcome.message === void 0 ? "" : `: ${outcome.message}`;
            setNotice(
              outcome.outcome === "refused" ? t("Send refused{detail}", { detail }) : outcome.outcome === "unknown" ? t("Send outcome unknown; retry reuses this request id{detail}", { detail }) : t("Send {outcome}{detail}", { outcome: outcome.outcome, detail })
            );
          }
        } catch (cause) {
          setNotice(
            t("Send outcome unknown; retry reuses this request id: {message}", {
              message: cause instanceof Error ? cause.message : t("send failed")
            })
          );
        } finally {
          setBusy(false);
        }
      };
      const stop = async () => {
        if (busy || offline || !initialized) return;
        setBusy(true);
        setNotice(null);
        const requestId = stopCommandId(key);
        try {
          const outcome = await stopSession(target.nodeId, target.sessionId, requestId, target);
          settleStopCommand(key, requestId, outcome.outcome);
          setNotice(
            outcome.outcome === "accepted" ? t("Stop accepted.") : outcome.outcome === "refused" ? t("Stop refused{detail}", {
              detail: outcome.message === void 0 ? "" : `: ${outcome.message}`
            }) : t("Stop outcome unknown; retry reuses this request id{detail}", {
              detail: outcome.message === void 0 ? "" : `: ${outcome.message}`
            })
          );
          await refresh();
        } catch (cause) {
          setNotice(
            t("Stop outcome unknown; retry reuses this request id: {message}", {
              message: cause instanceof Error ? cause.message : t("stop failed")
            })
          );
        } finally {
          setBusy(false);
        }
      };
      const decide = async (interaction, value) => {
        if (offline || busy || !initialized) return;
        const restoreFocus = captureFocusRestorer();
        setBusy(true);
        setNotice(null);
        setVerificationError(null);
        try {
          const requestId = decisionRequestId(interaction.id, value);
          if (localNodeId !== void 0 && target.nodeId === localNodeId) {
            await decideInteraction("local", interaction.id, value, void 0, requestId);
            await refresh();
            return;
          }
          const owners = hostState.admin?.owners ?? [];
          if (owners.length === 0) {
            throw new Error(
              t("No enrolled owner device on this PC; enroll one in Remote agents settings.")
            );
          }
          const preferred = preferredOwnerCredential.getSnapshot();
          const owner = owners.find((item) => item.credentialId === preferred) ?? owners[0];
          if (owner === void 0) throw new Error(t("No enrolled owner device on this PC"));
          const handle = await beginOwnerAssertion({
            credentialId: owner.credentialId,
            interaction,
            interactionId: interaction.id,
            node: target.nodeId,
            value
          });
          setVerification({
            interactionId: interaction.id,
            requestId: handle.requestId,
            url: handle.url,
            label: owner.label ?? owner.credentialId.slice(0, 8)
          });
          try {
            openOwnerPage(handle.url, t);
          } catch (browserError) {
            await failOwnerRequest(
              handle.requestId,
              "missing-browser",
              browserError instanceof Error ? browserError.message : t("system browser is not available")
            ).catch(() => void 0);
            throw new ApiError(
              "missing-browser",
              t("the system browser could not open the owner verification page")
            );
          }
          const view = await waitForOwnerRequest(handle.requestId);
          if (view.proof === void 0) throw new Error(t("owner verification returned no proof"));
          await decideInteraction(target.nodeId, interaction.id, value, view.proof, requestId);
          setVerification(null);
          await refresh();
        } catch (cause) {
          const message = cause instanceof ApiError ? `${cause.code}: ${cause.message}` : cause instanceof Error ? cause.message : t("decision failed");
          setVerificationError(message);
          setVerification(null);
          setNotice(message);
        } finally {
          setBusy(false);
          restoreFocus();
        }
      };
      const relationSection = relationVisible ? /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-panel-section", children: [
        /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-panel-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
            "button",
            {
              type: "button",
              className: "ra-icon-btn",
              ref: relationUpRef,
              title: t("Move section up"),
              "aria-label": t("Move section up"),
              disabled: visibleSections[0] === "relation",
              onClick: () => moveRelation(-1),
              children: "\u2191"
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
            "button",
            {
              type: "button",
              className: "ra-icon-btn",
              ref: relationDownRef,
              title: t("Move section down"),
              "aria-label": t("Move section down"),
              disabled: visibleSections[visibleSections.length - 1] === "relation",
              onClick: () => moveRelation(1),
              children: "\u2193"
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { children: relations.kind === "lead" ? t("Remote subordinary agents") : t("Lead agent") }),
          /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "ra-panel-count", children: relations.rows.length })
        ] }),
        relations.rows.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-empty", children: t("None") }) : relations.rows.map((row) => /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)(
          "button",
          {
            type: "button",
            className: "ra-panel-row",
            onClick: () => openRelated(row),
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "ra-panel-row-title", children: row.title }),
              /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("span", { className: "ra-panel-row-sub", children: [
                row.nodeId,
                " \xB7",
                " ",
                offline || relationsStale ? t("Last known") : row.attention ? t("Needs approval") : row.running ? t("Running") : t("Done"),
                row.taskId === void 0 ? "" : ` \xB7 ${row.taskId}`,
                row.updatedAt === void 0 ? "" : ` \xB7 ${new Date(row.updatedAt).toLocaleTimeString()}`
              ] })
            ]
          },
          remoteAddressKey(row)
        ))
      ] }) : null;
      const environmentSection = /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-panel-section", children: [
        /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-panel-head", children: /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { children: t("Environment") }) }),
        /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-panel-value", children: [
          t("PC: {node}", { node: target.nodeId }),
          /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("br", {}),
          t("Workspace: {title}", {
            title: result?.workspace?.title ?? t("unassigned")
          }),
          result?.workspace?.path === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)(import_jsx_runtime9.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("br", {}),
            result.workspace.path
          ] })
        ] })
      ] });
      const subagentsSection = /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-panel-section", children: [
        /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-panel-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { children: t("Subagents") }),
          /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "ra-panel-count", children: result?.subagents.length ?? 0 })
        ] }),
        (result?.subagents ?? []).length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-empty", children: t("No subagents") }) : (result?.subagents ?? []).map((row) => /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)(
          "button",
          {
            type: "button",
            className: "ra-panel-row",
            onClick: () => openRelated(row),
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "ra-panel-row-title", children: row.title }),
              /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "ra-panel-row-sub", children: offline ? t("Last known") : row.running ? t("Running") : row.attention ? t("Needs you") : t("Done") })
            ]
          },
          row.sessionId
        ))
      ] });
      const waitingSection = /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(import_jsx_runtime9.Fragment, { children: pending.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-panel-section", children: [
        /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-panel-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { children: t("Waiting for you") }),
          /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "ra-panel-count", children: pending.length })
        ] }),
        pending.map(
          (interaction) => interaction.kind === "approval" ? /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-card-title", children: t("Approval needed: {tool}", {
              tool: interaction.toolName ?? t("tool")
            }) }),
            interaction.reason === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-card-desc", children: interaction.reason }),
            /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-card-actions", children: [
              /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
                "button",
                {
                  type: "button",
                  className: "ra-btn ra-primary",
                  disabled: busy || offline || verification !== null || !initialized,
                  onClick: () => void decide(interaction, "allowed-once"),
                  children: t("Allow")
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
                "button",
                {
                  type: "button",
                  className: "ra-btn ra-danger",
                  disabled: busy || offline || verification !== null || !initialized,
                  onClick: () => void decide(interaction, "rejected"),
                  children: t("Deny")
                }
              )
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-card-note", children: localNodeId === target.nodeId ? t("Decided as the local owner UI on this PC.") : t("Opens this PC\u2019s loopback owner page for user verification.") })
          ] }, interaction.id) : /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
            QuestionCard,
            {
              interaction,
              disabled: busy || offline || verification !== null || !initialized,
              onSubmit: (value) => void decide(interaction, value),
              t
            },
            interaction.id
          )
        )
      ] }) });
      const sections = {
        environment: environmentSection,
        subagents: subagentsSection,
        waiting: waitingSection,
        relation: relationSection
      };
      return /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
        "section",
        {
          ref: panelRef,
          className: "ra-remote-panel",
          tabIndex: -1,
          "aria-label": t("Remote session"),
          "data-ra-node": target.nodeId,
          "data-ra-session": target.sessionId,
          children: /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-remote-main", children: [
            /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-remote-head", children: [
              /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
                "button",
                {
                  type: "button",
                  className: "ra-icon-btn",
                  title: returnStack.length > 0 ? t("Return to previous session") : t("Return to conversation"),
                  "aria-label": returnStack.length > 0 ? t("Return to previous session") : t("Return to conversation"),
                  onClick: () => {
                    const previous = popRemoteReturn();
                    if (previous !== null) {
                      remoteSelection.set(previous);
                      services.layout?.selectPanel("remote-agents-session");
                      return;
                    }
                    clearRemoteReturn();
                    services.layout?.selectPanel(null);
                  },
                  children: "\u2190"
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "ra-remote-head-title", children: title }),
              /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("span", { className: "ra-remote-head-meta", children: [
                /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: `ra-dot ${offline ? "offline" : "online"}` }),
                /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { children: target.nodeId }),
                role === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "ra-badge", children: t(role) })
              ] }),
              stopControlVisible({
                initialized,
                running: session?.running === true,
                offline,
                canStop: capability?.stop
              }) ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("button", { type: "button", className: "ra-btn", disabled: busy, onClick: () => void stop(), children: t("Stop") }) : null
            ] }),
            offline ? /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-banner", role: "status", children: [
              t(
                "{node} is offline \u2014 showing the last loaded history as read-only. Sending and decisions are disabled. Drafts are preserved and not auto-sent. Select Retry to reconnect.",
                { node: target.nodeId }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
                "button",
                {
                  type: "button",
                  className: "ra-btn",
                  style: { marginLeft: 8 },
                  onClick: () => {
                    offlineRef.current = false;
                    void refresh(true);
                  },
                  children: t("Retry")
                }
              )
            ] }) : null,
            error === null ? null : /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-banner error", role: "alert", children: error }),
            notice === null ? null : /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-banner error", role: "status", children: notice }),
            verification === null ? null : /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-banner", role: "status", children: [
              t("Waiting for owner verification ({label}) in the system browser.", {
                label: verification.label
              }),
              " ",
              /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("a", { href: verification.url, target: "_blank", rel: "noreferrer", children: t("Open owner verification page") }),
              t(". The decision applies only after the waiting PC confirms it.")
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-remote-body", children: [
              /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-thread-wrap", children: [
                /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)(
                  "div",
                  {
                    className: "ra-thread",
                    ref: threadRef,
                    role: "log",
                    "aria-label": t("Remote session history"),
                    children: [
                      hasOlder ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-thread-more", children: /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
                        "button",
                        {
                          type: "button",
                          className: "ra-btn",
                          disabled: loadingOlder || offline || !initialized,
                          onClick: () => void loadOlder(),
                          children: loadingOlder ? t("Loading earlier history\u2026") : t("Load earlier history")
                        }
                      ) }) : null,
                      history.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-empty", children: result === null ? t("Loading history\u2026") : t("No events in this session yet.") }) : history.map((event) => /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(EventRow, { event, t }, event.seq))
                    ]
                  }
                ),
                verificationError === null ? null : /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-banner error", role: "alert", children: t("Owner verification: {error}", { error: verificationError }) }),
                /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ra-composer", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
                    "textarea",
                    {
                      className: "ra-textarea",
                      "aria-label": t("Message the remote session"),
                      placeholder: readOnly ? offline ? t("Offline \u2014 history is read-only") : t("This session cannot accept messages") : t("Message the remote session"),
                      value: draft,
                      disabled: readOnly || busy,
                      onChange: (event) => {
                        const next = event.target.value;
                        draftRef.current = next;
                        drafts.set(key, next);
                      },
                      onKeyDown: (event) => {
                        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          void send();
                        }
                      }
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-btn ra-primary",
                      disabled: readOnly || busy || draft.trim() === "",
                      onClick: () => void send(),
                      children: t("Send")
                    }
                  )
                ] })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("aside", { className: "ra-panel-side", "aria-label": t("Session panel"), children: visibleSections.map((id) => /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(import_react6.Fragment, { children: sections[id] }, id)) })
            ] })
          ] })
        }
      );
    }
    function RemoteSessionPanel(props) {
      const selection = (0, import_react6.useSyncExternalStore)(remoteSelection.subscribe, remoteSelection.getSnapshot);
      const hostState = (0, import_react6.useSyncExternalStore)(props.host.state.subscribe, props.host.state.getSnapshot);
      if (selection === null) {
        return /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-remote-panel", children: /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { className: "ra-empty", children: props.t("Select a remote session in Workspaces.") }) });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
        SessionView,
        {
          target: selection,
          hostState,
          services: props.services,
          t: props.t
        },
        remoteAddressKey(selection)
      );
    }

    // packages/plugin-remote-agents/src/client/settings.tsx
    var import_react7 = require("react");

    // packages/plugin-remote-agents/src/client/onboarding.ts
    function joinScanPayload() {
      return { action: "join.scan" };
    }
    function joinScanStopPayload() {
      return { action: "join.scan.stop" };
    }
    function joinRequestPayload(targetNodeId) {
      return { action: "join.request", targetNodeId };
    }
    function joinConfirmPayload(code) {
      return { action: "join.confirm", ...code === void 0 ? {} : { code } };
    }
    function joinPollPayload() {
      return { action: "join.poll" };
    }
    function joinCancelPayload() {
      return { action: "join.cancel" };
    }
    function joinApprovePayload(invitationId, code, proof) {
      return { action: "pair.approve", invitationId, code, proof };
    }
    function joinDenyPayload(invitationId) {
      return { action: "pair.deny", invitationId };
    }
    function joinPresentation(join) {
      switch (join?.stage) {
        case "scanning":
          return { state: "scanning", retry: false, polling: false };
        case "requested":
          return { state: "confirm-code", retry: false, polling: false };
        case "awaiting-approval":
        case "confirmed":
          return { state: "waiting-approval", retry: false, polling: true };
        case "syncing":
          return { state: "syncing", retry: false, polling: true };
        case "joined":
          return { state: "success", retry: false, polling: false };
        case "denied":
          return { state: "denied", retry: true, polling: false };
        case "expired":
          return { state: "expired", retry: true, polling: false };
        case "error":
          return { state: "error", retry: true, polling: false };
        default:
          return { state: "idle", retry: false, polling: false };
      }
    }
    function joinRetryMode(join) {
      if (join?.stage === "denied") return join.error?.code === "node-revoked" ? "none" : "new-request";
      if (join?.stage === "expired") return "new-request";
      if (join?.stage !== "error") return "none";
      const code = join.error?.code;
      return code === "not-trusted" || code === "invitation-expired" || code === "unknown-pairing" ? "new-request" : "poll";
    }
    var LanJoinClient = class {
      constructor(call) {
        this.call = call;
      }
      call;
      async state(payload) {
        const result = await this.call(payload);
        const join = result.join;
        if (typeof join !== "object" || join === null) {
          throw new Error("Host returned no join state");
        }
        return join;
      }
      scan() {
        return this.state(joinScanPayload());
      }
      stopScan() {
        return this.state(joinScanStopPayload());
      }
      requestToJoin(targetNodeId) {
        return this.state(joinRequestPayload(targetNodeId));
      }
      confirmCode(code) {
        return this.state(joinConfirmPayload(code));
      }
      poll() {
        return this.state(joinPollPayload());
      }
      approve(invitationId, code, proof) {
        return this.state(joinApprovePayload(invitationId, code, proof));
      }
      async deny(invitationId) {
        await this.call(joinDenyPayload(invitationId));
      }
      cancel() {
        return this.state(joinCancelPayload());
      }
    };

    // packages/plugin-remote-agents/src/client/roles.ts
    function roleOfNode(voters, workers, nodeId) {
      const voter = voters?.includes(nodeId) === true;
      const worker = workers?.includes(nodeId) === true;
      if (voter && worker) return "both";
      if (voter) return "voter";
      if (worker) return "worker";
      return "none";
    }
    function roleLabel(role) {
      if (role === "both") return "Participant and worker";
      if (role === "voter") return "Participant";
      if (role === "worker") return "Worker";
      return "Paired only";
    }
    function roleChangeKinds(current, target) {
      const currentVoter = current === "voter" || current === "both";
      const currentWorker = current === "worker" || current === "both";
      const wantVoter = target !== "worker";
      const wantWorker = target !== "voter";
      const kinds = [];
      if (currentVoter && !wantVoter) kinds.push("voter.remove");
      if (currentWorker && !wantWorker) kinds.push("worker.remove");
      if (!currentVoter && wantVoter) kinds.push("voter.add");
      if (!currentWorker && wantWorker) kinds.push("worker.add");
      return kinds;
    }

    // packages/plugin-remote-agents/src/client/settings-model.ts
    var SETTINGS_TABS = ["overview", "computers", "keys", "advanced"];
    function networkPcCount(trustedPcCount) {
      return trustedPcCount + 1;
    }
    function networkSetupStage(ownerCount, trustedPcCount) {
      if (ownerCount <= 0) return "add-key";
      if (trustedPcCount <= 0) return "add-pc";
      return "ready";
    }
    function pcDisplayName(nodeId, admin, peers, fallback) {
      const peer = peers.find((item) => item.nodeId === nodeId);
      const catalogName = peer?.catalog?.hostName?.trim();
      if (catalogName !== void 0 && catalogName !== "") return catalogName;
      const peerLabel = peer?.label?.trim();
      if (peerLabel !== void 0 && peerLabel !== "" && peerLabel !== nodeId) return peerLabel;
      const candidateName = admin?.candidates?.find((item) => item.nodeId === nodeId)?.label?.trim();
      if (candidateName !== void 0 && candidateName !== "") return candidateName;
      return fallback;
    }
    function ownerDisplayName(owner, fallback) {
      const label = owner.label?.trim();
      return label === void 0 || label === "" ? fallback : label;
    }
    function localNodeRole(admin, localNodeId) {
      if (localNodeId !== void 0) {
        const role = roleOfNode(admin?.voters, admin?.workers, localNodeId);
        if (role !== "none") return role;
      }
      const declared = admin?.role;
      if (declared === "voter" || declared === "worker" || declared === "both") return declared;
      return "none";
    }
    function trustedPcOnline(nodeId, peers) {
      return peers.find((peer) => peer.nodeId === nodeId)?.reachable === true;
    }
    function roleTargetFor(admin, nodeId, targets) {
      const chosen = targets[nodeId];
      if (chosen !== void 0) return chosen;
      const current = roleOfNode(admin?.voters, admin?.workers, nodeId);
      return current === "none" ? "worker" : current;
    }
    function wizardPendingPairing(pending, step, invitationId) {
      if (step >= 3) {
        return invitationId === void 0 ? void 0 : pending.find((item) => item.invitationId === invitationId);
      }
      return pending.find((item) => item.code !== void 0) ?? pending[0];
    }
    function joinWizardStep(stage) {
      switch (stage) {
        case "requested":
          return 2;
        case "awaiting-approval":
        case "confirmed":
        case "syncing":
        case "denied":
        case "expired":
        case "error":
          return 3;
        case "joined":
          return 4;
        default:
          return 1;
      }
    }
    function codeGroups(code) {
      const trimmed = code.trim();
      if (trimmed === "") return [];
      const parts = trimmed.split(/\s+/);
      if (parts.length > 1) return parts;
      if (trimmed.length < 6) return [trimmed];
      const middle = Math.ceil(trimmed.length / 2);
      return [trimmed.slice(0, middle), trimmed.slice(middle)];
    }

    // packages/plugin-remote-agents/src/client/settings.tsx
    var import_jsx_runtime10 = require("react/jsx-runtime");
    var TAB_LABELS = {
      overview: "Overview",
      computers: "Computers",
      keys: "Keys and access",
      advanced: "Advanced"
    };
    var ROLE_DESCRIPTIONS = {
      voter: "Keeps network trust and takes part in leader election.",
      worker: "Runs sessions and shares its Workspaces.",
      both: "Keeps network trust and runs sessions."
    };
    function messageOf(error) {
      return error instanceof Error ? error.message : String(error);
    }
    function MonitorGlyph() {
      return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(
        "svg",
        {
          width: "16",
          height: "16",
          viewBox: "0 0 16 16",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: "1.3",
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("rect", { x: "1.8", y: "2.8", width: "12.4", height: "8.2", rx: "1.4" }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("path", { d: "M5.4 13.2h5.2M8 11v2.2" })
          ]
        }
      );
    }
    function KeyGlyph() {
      return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(
        "svg",
        {
          width: "16",
          height: "16",
          viewBox: "0 0 16 16",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: "1.3",
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("circle", { cx: "5.4", cy: "8", r: "2.7" }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("path", { d: "M8.1 8h5.9M11.4 8v2.2M13.4 8v1.6" })
          ]
        }
      );
    }
    function ShieldGlyph() {
      return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(
        "svg",
        {
          width: "16",
          height: "16",
          viewBox: "0 0 16 16",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: "1.3",
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("path", { d: "M8 1.8 13 3.8v3.6c0 3-2 5.5-5 6.8-3-1.3-5-3.8-5-6.8V3.8L8 1.8Z" }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("path", { d: "m5.6 8 1.7 1.7 3.1-3.3" })
          ]
        }
      );
    }
    function LargeCheckGlyph() {
      return /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
        "svg",
        {
          width: "22",
          height: "22",
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: "2",
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
          children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("path", { d: "m5 12.5 4.4 4.4L19 7.5" })
        }
      );
    }
    function SmallCheckGlyph() {
      return /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
        "svg",
        {
          width: "10",
          height: "10",
          viewBox: "0 0 12 12",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: "1.8",
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
          children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("path", { d: "m2.5 6.3 2.2 2.2 4.8-5" })
        }
      );
    }
    function InfoGlyph() {
      return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(
        "svg",
        {
          width: "15",
          height: "15",
          viewBox: "0 0 16 16",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: "1.3",
          strokeLinecap: "round",
          "aria-hidden": "true",
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("circle", { cx: "8", cy: "8", r: "6" }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("path", { d: "M8 7.2v3.4M8 4.9v.2" })
          ]
        }
      );
    }
    function SetupIllustration() {
      return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("svg", { viewBox: "0 0 168 124", fill: "none", role: "presentation", children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
          "rect",
          {
            x: "8",
            y: "22",
            width: "76",
            height: "50",
            rx: "7",
            className: "ra-ill-fill ra-ill-accent",
            strokeWidth: "1.5"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
          "path",
          {
            d: "M32 84h28M46 72v12",
            className: "ra-ill-line",
            strokeWidth: "1.5",
            strokeLinecap: "round"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("circle", { cx: "46", cy: "47", r: "9", className: "ra-ill-fill ra-ill-accent", strokeWidth: "1.5" }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
          "path",
          {
            d: "M42 47l3 3 5-6",
            className: "ra-ill-accent",
            strokeWidth: "1.6",
            strokeLinecap: "round",
            strokeLinejoin: "round"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
          "rect",
          {
            x: "96",
            y: "44",
            width: "64",
            height: "42",
            rx: "6",
            className: "ra-ill-fill",
            stroke: "var(--dsw-alias-border-l2,#30333c)",
            strokeWidth: "1.5"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
          "path",
          {
            d: "M114 96h28M128 86v10",
            className: "ra-ill-line",
            strokeWidth: "1.5",
            strokeLinecap: "round"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("rect", { x: "108", y: "56", width: "40", height: "4", rx: "2", className: "ra-ill-soft" }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("rect", { x: "108", y: "65", width: "26", height: "4", rx: "2", className: "ra-ill-soft" }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
          "path",
          {
            d: "M88 47c6 0 4 2 8-2M88 56c6 0 4-2 8 2",
            className: "ra-ill-accent",
            strokeWidth: "1.6",
            strokeLinecap: "round",
            strokeDasharray: "3 3"
          }
        )
      ] });
    }
    function RemoteSettings(props) {
      const t = props.t;
      const state = (0, import_react7.useSyncExternalStore)(props.host.state.subscribe, props.host.state.getSnapshot);
      const catalog = (0, import_react7.useSyncExternalStore)(props.host.catalog.subscribe, props.host.catalog.getSnapshot);
      const flag = (0, import_react7.useSyncExternalStore)(workspacesFlag.subscribe, workspacesFlag.getSnapshot);
      const nativeAdapter = (0, import_react7.useSyncExternalStore)(
        nativeWorkspacesStatus.subscribe,
        nativeWorkspacesStatus.getSnapshot
      );
      const preferred = (0, import_react7.useSyncExternalStore)(
        preferredOwnerCredential.subscribe,
        preferredOwnerCredential.getSnapshot
      );
      const [notice, setNotice] = (0, import_react7.useState)(null);
      const [error, setError] = (0, import_react7.useState)(null);
      const [busy, setBusy] = (0, import_react7.useState)(false);
      const [role, setRole] = (0, import_react7.useState)("voter");
      const [ownerLabel, setOwnerLabel] = (0, import_react7.useState)("");
      const [invitationText, setInvitationText] = (0, import_react7.useState)("");
      const [pairingCode, setPairingCode] = (0, import_react7.useState)({});
      const [roleTargets, setRoleTargets] = (0, import_react7.useState)({});
      const [tab, setTab] = (0, import_react7.useState)("overview");
      const [editingNode, setEditingNode] = (0, import_react7.useState)(null);
      const [addingKey, setAddingKey] = (0, import_react7.useState)(false);
      const [wizard, setWizard] = (0, import_react7.useState)(false);
      const [wizardStep, setWizardStep] = (0, import_react7.useState)(1);
      const [wizardInvitation, setWizardInvitation] = (0, import_react7.useState)(void 0);
      const [joinFlow, setJoinFlow] = (0, import_react7.useState)(false);
      const [joinStep, setJoinStep] = (0, import_react7.useState)(1);
      const [joinDismissed, setJoinDismissed] = (0, import_react7.useState)(false);
      const headingRef = (0, import_react7.useRef)(null);
      const admin = state.admin;
      const join = state.join;
      const joinView = joinPresentation(join);
      const joinClient = new LanJoinClient((body) => adminAction(body));
      const owners = admin?.owners ?? [];
      const trustedNodes = admin?.trustedNodes ?? [];
      const pendingPairings = admin?.pendingPairings ?? [];
      const peers = catalog.peers;
      const signingCredential = owners.find((owner) => owner.credentialId === preferred)?.credentialId ?? owners[0]?.credentialId;
      const configured = admin?.configured === true || state.configured;
      const localNodeId = admin?.nodeId ?? state.localNodeId;
      const localRole = localNodeRole(admin, localNodeId);
      const localIsLeader = localNodeId !== void 0 && admin?.leaderId === localNodeId;
      (0, import_react7.useEffect)(() => {
        if (!joinView.polling) return;
        let active = true;
        const timer = setInterval(() => {
          void (async () => {
            try {
              await joinClient.poll();
              if (active) await props.host.refresh();
            } catch {
            }
          })();
        }, 1200);
        return () => {
          active = false;
          clearInterval(timer);
        };
      }, [joinView.polling, join?.stage, props.host]);
      (0, import_react7.useEffect)(() => {
        if (!wizard && !joinFlow) return;
        headingRef.current?.focus({ preventScroll: true });
      }, [wizard, wizardStep, joinFlow, joinStep]);
      (0, import_react7.useEffect)(() => {
        if (!joinFlow) return;
        const stage = join?.stage;
        if (stage === "joined") setJoinStep(4);
        else if (stage === "awaiting-approval" || stage === "confirmed" || stage === "syncing") {
          setJoinStep((previous) => previous < 3 ? 3 : previous);
        } else if (stage === "requested") {
          setJoinStep((previous) => previous === 1 ? 2 : previous);
        }
      }, [joinFlow, join?.stage]);
      (0, import_react7.useEffect)(() => {
        if (configured || wizard || joinFlow || joinDismissed) return;
        const step = joinWizardStep(join?.stage);
        if (step === 1) return;
        setJoinStep(step);
        setJoinFlow(true);
      }, [configured, wizard, joinFlow, joinDismissed, join?.stage]);
      (0, import_react7.useEffect)(() => {
        if (!wizard || wizardStep < 3 || wizardInvitation === void 0) return;
        const invitations = admin?.pendingPairings ?? [];
        if (invitations.some((item) => item.invitationId === wizardInvitation)) return;
        setWizardInvitation(void 0);
        setWizardStep(2);
        setError(t("The join request is no longer active. Check the code on the new PC again."));
      }, [admin?.pendingPairings, t, wizard, wizardInvitation, wizardStep]);
      const run = async (action) => {
        const restoreFocus = captureFocusRestorer();
        setBusy(true);
        setError(null);
        setNotice(null);
        let ok = false;
        try {
          await action();
          await props.host.refresh();
          ok = true;
        } catch (cause) {
          setError(messageOf(cause));
        } finally {
          setBusy(false);
          restoreFocus();
        }
        return ok;
      };
      const assertWithOwner = async (input) => {
        if (signingCredential === void 0) {
          throw new Error(t("No trusted owner device is available to prove this action"));
        }
        const handle = await beginAdminAssertion({
          ...input,
          credentialId: signingCredential
        });
        try {
          openOwnerPage(handle.url, t);
        } catch (browserError) {
          await failOwnerRequest(handle.requestId, "missing-browser", messageOf(browserError)).catch(
            () => void 0
          );
          throw browserError;
        }
        const view = await waitForOwnerRequest(handle.requestId);
        if (view.proof === void 0) throw new Error(t("owner verification returned no proof"));
        return view.proof;
      };
      const enrollOwner = async () => {
        const handle = await beginOwnerRegistration(ownerLabel.trim() || void 0);
        try {
          openOwnerPage(handle.url, t);
        } catch (browserError) {
          await failOwnerRequest(handle.requestId, "missing-browser", messageOf(browserError)).catch(
            () => void 0
          );
          throw browserError;
        }
        const view = await waitForOwnerRequest(handle.requestId);
        if (view.registration === void 0) {
          throw new Error(t("registration returned no credential"));
        }
        const registration = view.registration;
        if (!configured) {
          await adminAction({
            action: "configure",
            role,
            ...ownerLabel.trim() === "" ? {} : { label: ownerLabel.trim() },
            bootstrapOwner: { registration, localConfirmation: true }
          });
          setNotice(t("Network created with a confirmation key."));
          setOwnerLabel("");
          return;
        }
        const proof = await assertWithOwner({ action: "owner.add", registration });
        await adminAction({ action: "owner.add", registration, proof });
        setNotice(t("Confirmation key added."));
        setOwnerLabel("");
      };
      const startLanScan = async () => {
        await joinClient.scan();
      };
      const requestToJoin = async (targetNodeId) => {
        await joinClient.requestToJoin(targetNodeId);
      };
      const confirmLanJoin = async () => {
        const current = props.host.state.getSnapshot().join;
        await joinClient.confirmCode(current?.code);
      };
      const retryLanJoin = async () => {
        await joinClient.cancel();
        await joinClient.scan();
      };
      const retryLanPoll = async () => {
        await joinClient.poll();
        await props.host.refresh();
      };
      const approveLanJoin = async (pending) => {
        const code = pending.code ?? "";
        if (code === "") throw new Error(t("The matching code is not available yet"));
        const proof = await assertWithOwner({
          action: "join.approve",
          invitationId: pending.invitationId
        });
        await joinClient.approve(pending.invitationId, code, proof);
        setNotice(t("PC approved and added to the network."));
      };
      const removeOwner = async (owner) => {
        const label = ownerDisplayName(owner, t("Unnamed key"));
        if (typeof window !== "undefined" && !window.confirm(t("Revoke owner device {label}?", { label }))) {
          return;
        }
        const proof = await assertWithOwner({
          action: "owner.remove",
          targetCredentialId: owner.credentialId
        });
        await adminAction({ action: "owner.remove", credentialId: owner.credentialId, proof });
        setNotice(t("Confirmation key removed."));
      };
      const createInvitation = async () => {
        const result = await adminAction({ action: "invite" });
        setInvitationText(JSON.stringify(result.invitation));
        setNotice(t("Pairing invitation created. Share it with the joining PC."));
      };
      const confirmPairing = async (invitationId) => {
        const code = (pairingCode[invitationId] ?? "").trim();
        if (code === "") throw new Error(t("Enter the code shown on the joining PC"));
        await adminAction({ action: "pair.confirm", invitationId, code });
        setNotice(t("Pairing confirmation recorded."));
      };
      const denyPairing = async (invitationId, name2) => {
        if (typeof window !== "undefined" && !window.confirm(t("Deny pairing request from {node}?", { node: name2 }))) {
          return;
        }
        await adminAction({ action: "pair.deny", invitationId });
        setNotice(t("Pairing request from {node} denied.", { node: name2 }));
      };
      const revokeNode = async (nodeId, name2) => {
        if (typeof window !== "undefined" && !window.confirm(t("Revoke paired PC {node}?", { node: name2 })))
          return;
        const proof = await assertWithOwner({ action: "revoke", nodeId });
        await adminAction({ action: "revoke", nodeId, proof });
        setNotice(t("Node {node} revoked.", { node: name2 }));
      };
      const changeRole = async (nodeId, name2, target) => {
        const current = roleOfNode(admin?.voters, admin?.workers, nodeId);
        if (current === target) {
          setNotice(t("Role for {node} is already {role}.", { node: name2, role: t(roleLabel(target)) }));
          return;
        }
        if (typeof window !== "undefined" && !window.confirm(
          t(
            "Change role of {node} from {current} to {target}? The trusted nodes receive the change only after owner verification.",
            { node: name2, current: t(roleLabel(current)), target: t(roleLabel(target)) }
          )
        )) {
          return;
        }
        const proofs = {};
        for (const kind of roleChangeKinds(current, target)) {
          proofs[kind] = await assertWithOwner({ action: kind, nodeId });
        }
        await adminAction({ action: "node.role", nodeId, role: target, proofs });
        setNotice(t("Role for {node} updated to {role}.", { node: name2, role: t(roleLabel(target)) }));
      };
      const openWizard = () => {
        setNotice(null);
        setError(null);
        setWizardInvitation(void 0);
        setWizardStep(1);
        setWizard(true);
      };
      const closeWizard = (goTo) => {
        setWizard(false);
        setWizardStep(1);
        setWizardInvitation(void 0);
        if (goTo !== void 0) setTab(goTo);
      };
      const wizardPending = wizardPendingPairing(pendingPairings, wizardStep, wizardInvitation);
      const approveWizard = async () => {
        if (wizardPending === void 0) return;
        const ok = await run(() => approveLanJoin(wizardPending));
        if (ok) setWizardStep(4);
      };
      const openJoinFlow = () => {
        setNotice(null);
        setError(null);
        setJoinDismissed(false);
        const stage = props.host.state.getSnapshot().join?.stage;
        const step = joinWizardStep(stage);
        setJoinStep(step);
        setJoinFlow(true);
        if (step === 1 && stage !== "scanning") void run(startLanScan);
      };
      const leaveJoinFlow = (cancelActive) => {
        void (async () => {
          if (cancelActive) {
            const snapshot = props.host.state.getSnapshot().join;
            if (snapshot?.stage === "scanning" || snapshot?.stage === "requested" || snapshot?.stage === "awaiting-approval" || snapshot?.stage === "confirmed") {
              await run(async () => {
                if (snapshot.stage === "scanning") await joinClient.stopScan();
                else await joinClient.cancel();
              });
            }
          }
          setJoinDismissed(true);
          setJoinFlow(false);
          setJoinStep(1);
          setTab("overview");
        })();
      };
      const requestJoinTarget = async (nodeId) => {
        const ok = await run(() => requestToJoin(nodeId));
        if (ok) setJoinStep(2);
      };
      const confirmJoinCode = async () => {
        const ok = await run(confirmLanJoin);
        if (ok) setJoinStep(3);
      };
      const retryJoinNewRequest = async () => {
        const ok = await run(retryLanJoin);
        if (ok) setJoinStep(1);
      };
      const finishJoinFlow = () => {
        void run(async () => {
          await props.host.refresh();
        });
        setJoinDismissed(false);
        setJoinFlow(false);
        setJoinStep(1);
        setTab("overview");
      };
      const onTabKeyDown = (event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        const index = SETTINGS_TABS.indexOf(tab);
        const next = SETTINGS_TABS[(index + (event.key === "ArrowRight" ? 1 : SETTINGS_TABS.length - 1)) % SETTINGS_TABS.length];
        if (next === void 0) return;
        setTab(next);
        if (typeof document !== "undefined") document.getElementById(`ra-tab-${next}`)?.focus();
      };
      const renderNotices = () => /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
        notice === null ? null : /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-settings-notice ok", role: "status", children: notice }),
        error === null ? null : /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-settings-notice error", role: "alert", children: error }),
        state.owner?.error === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-settings-notice error", role: "alert", children: t("Owner verification unavailable: {code} \u2014 {message}", {
          code: state.owner.error.code,
          message: state.owner.error.message
        }) }),
        busy ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-settings-notice", role: "status", children: t("Working\u2026") }) : null
      ] });
      const renderSteps = (current, items, label) => /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("ol", { className: "ra-wsteps", "aria-label": label, children: items.map(([title, sub], index) => {
        const step = index + 1;
        const stateClass = step === current ? " active" : step < current ? " done" : "";
        return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(
          "li",
          {
            className: `ra-wstep${stateClass}`,
            "aria-current": step === current ? "step" : void 0,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-wnum", "aria-hidden": "true", children: step < current ? "\u2713" : String(step) }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("span", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("b", { children: title }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("small", { children: sub })
              ] })
            ]
          },
          title
        );
      }) });
      const renderJoinError = () => /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(import_jsx_runtime10.Fragment, { children: joinView.state === "denied" ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Connection declined") }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: join?.error?.code === "node-revoked" ? t("This PC was revoked from the cluster.") : t("The trusted PC denied this join request.") }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-wactions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
            "button",
            {
              type: "button",
              className: "ra-btn ra-btn-ghost left",
              disabled: busy,
              onClick: () => leaveJoinFlow(true),
              children: t("Cancel")
            }
          ),
          joinRetryMode(join) === "new-request" ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
            "button",
            {
              type: "button",
              className: "ra-btn ra-primary",
              disabled: busy,
              onClick: () => void retryJoinNewRequest(),
              children: t("Find clusters and retry")
            }
          ) : null
        ] })
      ] }) : joinView.state === "expired" ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Request expired") }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t("The join request expired. Start a new request.") }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-wactions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
            "button",
            {
              type: "button",
              className: "ra-btn ra-btn-ghost left",
              disabled: busy,
              onClick: () => leaveJoinFlow(true),
              children: t("Cancel")
            }
          ),
          joinRetryMode(join) === "new-request" ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
            "button",
            {
              type: "button",
              className: "ra-btn ra-primary",
              disabled: busy,
              onClick: () => void retryJoinNewRequest(),
              children: t("Find clusters and retry")
            }
          ) : null
        ] })
      ] }) : /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Connection failed") }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t("Join failed: {message}", { message: join?.error?.message ?? t("unknown error") }) }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-wactions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
            "button",
            {
              type: "button",
              className: "ra-btn ra-btn-ghost left",
              disabled: busy,
              onClick: () => leaveJoinFlow(true),
              children: t("Cancel")
            }
          ),
          joinRetryMode(join) === "new-request" ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
            "button",
            {
              type: "button",
              className: "ra-btn ra-primary",
              disabled: busy,
              onClick: () => void retryJoinNewRequest(),
              children: t("Find clusters and retry")
            }
          ) : /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
            "button",
            {
              type: "button",
              className: "ra-btn ra-primary",
              disabled: busy,
              onClick: () => void run(retryLanPoll),
              children: t("Retry join")
            }
          )
        ] })
      ] }) });
      if (wizard) {
        const pending = wizardPending;
        const pendingCode = pending?.code;
        const canMatch = pending !== void 0 && pendingCode !== void 0 && pending.joinerConfirmed === true;
        const signingOwner = owners.find((owner) => owner.credentialId === signingCredential);
        const ownerName = signingOwner === void 0 ? t("Confirmation key") : ownerDisplayName(signingOwner, t("Confirmation key"));
        const wizardItems = [
          [t("New PC"), t("Open settings on it")],
          [t("Check code"), t("It must match")],
          [t("Confirmation"), t("Windows Hello or key")],
          [t("Done"), t("PC is on your network")]
        ];
        return /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-settings ra-set", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("section", { className: "ra-wizard", "aria-labelledby": "ra-wizard-title", children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-wizard-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h2", { ref: headingRef, tabIndex: -1, id: "ra-wizard-title", children: t("Connect a new PC") }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t(
                "Four short steps. The code and confirmation protect your network from unknown PCs."
              ) })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
              "button",
              {
                type: "button",
                className: "ra-btn ra-btn-ghost ra-btn-small",
                disabled: busy,
                onClick: () => closeWizard(),
                children: t("Cancel")
              }
            )
          ] }),
          renderNotices(),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-wizard-grid", children: [
            renderSteps(wizardStep, wizardItems, t("Connection steps")),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-wpanel", children: [
              wizardStep === 1 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pair-art", "aria-hidden": "true", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pair-pc", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(MonitorGlyph, {}),
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("b", { children: t("This PC") }),
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: t("Already on the network") })
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-pair-arrow", children: "\u2192" }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pair-pc", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(MonitorGlyph, {}),
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("b", { children: t("New PC") }),
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: t("Will join the network") })
                  ] })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Open settings on the new PC") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t(
                  "On the new PC open the same section and click \u201CConnect this PC\u201D. Then choose this computer in the list."
                ) }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-path-hint", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("b", { children: t("Settings") }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: "\u2192" }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("b", { children: t("Remote agents") }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: "\u2192" }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("b", { children: t("Connect this PC") })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-wactions", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                  "button",
                  {
                    type: "button",
                    className: "ra-btn ra-primary",
                    onClick: () => setWizardStep(2),
                    children: t("I have opened it on the new PC")
                  }
                ) })
              ] }) : null,
              wizardStep === 2 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Check the code on both PCs") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t("The new PC shows the same code. Confirm only if all digits match.") }),
                pending === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-waiting", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-spinner", "aria-hidden": "true" }),
                  t("Waiting for a join request from the new PC\u2026")
                ] }) : pendingCode === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-waiting", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-spinner", "aria-hidden": "true" }),
                  t("Waiting for the matching code\u2026")
                ] }) : /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "div",
                    {
                      className: "ra-code-card",
                      role: "img",
                      "aria-label": t("Confirmation code: {code}", { code: pendingCode }),
                      children: codeGroups(pendingCode).map((part, index) => /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: part }, `${part}-${index}`))
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "ra-micro", children: pending.joinerConfirmed === true ? t("The code was confirmed on the new PC.") : t("Waiting for the new PC to confirm the code.") })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "ra-micro", children: t(
                  "The code is valid for 10 minutes. If the code differs on the new PC, go back."
                ) }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-wactions", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-btn ra-btn-ghost left",
                      disabled: busy,
                      onClick: () => {
                        setWizardInvitation(void 0);
                        setWizardStep(1);
                      },
                      children: t("Back")
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-btn ra-primary",
                      disabled: !canMatch || pending === void 0 || busy,
                      onClick: () => {
                        if (pending === void 0) return;
                        setWizardInvitation(pending.invitationId);
                        setWizardStep(3);
                      },
                      children: t("Code matches")
                    }
                  )
                ] })
              ] }) : null,
              wizardStep === 3 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Confirm that it is you") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t(
                  "A browser page will open. Confirm with Windows Hello or a hardware key so nobody else can connect a PC to your network."
                ) }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-verify-box", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-glyph", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(ShieldGlyph, {}) }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("b", { children: ownerName }),
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("small", { children: t("Primary confirmation key") })
                  ] })
                ] }),
                signingCredential === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-settings-notice error", role: "alert", children: t(
                  "Owner trust is configured but no trusted owner device is available on this PC."
                ) }) : null,
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-wactions", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-btn ra-btn-ghost left",
                      disabled: busy,
                      onClick: () => {
                        setWizardInvitation(void 0);
                        setWizardStep(2);
                      },
                      children: t("Back")
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-btn ra-primary",
                      disabled: busy || signingCredential === void 0 || pending === void 0,
                      onClick: () => void approveWizard(),
                      children: t("Confirm with a key")
                    }
                  )
                ] })
              ] }) : null,
              wizardStep === 4 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-success-mark", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(LargeCheckGlyph, {}) }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("PC connected") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t(
                  "The new PC is now on your network. Its workspaces and sessions are already available in Workspaces."
                ) }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-wactions", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("button", { type: "button", className: "ra-btn ra-btn-ghost left", onClick: openWizard, children: t("Connect another PC") }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-btn ra-primary",
                      onClick: () => closeWizard("computers"),
                      children: t("Go to Computers")
                    }
                  )
                ] })
              ] }) : null
            ] })
          ] })
        ] }) });
      }
      if (joinFlow) {
        const failed = joinView.state === "denied" || joinView.state === "expired" || joinView.state === "error";
        const joinItems = [
          [t("Trusted PC"), t("Find on this LAN")],
          [t("Check code"), t("It must match")],
          [t("Approval"), t("On the trusted PC")],
          [t("Done"), t("PC is on your network")]
        ];
        return /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-settings ra-set", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("section", { className: "ra-wizard", "aria-labelledby": "ra-join-wizard-title", children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-wizard-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h2", { ref: headingRef, tabIndex: -1, id: "ra-join-wizard-title", children: t("Connect this PC") }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t(
                "Find a trusted PC on this LAN and ask to join. Discovery only lists PCs and does not grant trust by itself."
              ) })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
              "button",
              {
                type: "button",
                className: "ra-btn ra-btn-ghost ra-btn-small",
                disabled: busy,
                onClick: () => leaveJoinFlow(true),
                children: t("Cancel")
              }
            )
          ] }),
          renderNotices(),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-wizard-grid", children: [
            renderSteps(joinStep, joinItems, t("Connection steps")),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-wpanel", children: [
              joinStep === 1 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Choose a trusted PC") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t("It must be on the same local network and already set up.") }),
                join?.scanning ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-waiting", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-spinner", "aria-hidden": "true" }),
                  t("Looking for clusters on this LAN\u2026")
                ] }) : null,
                (state.joinTargets ?? []).length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-join-targets", children: (state.joinTargets ?? []).map((target) => /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-join-target", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-glyph", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(MonitorGlyph, {}) }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pc-main", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-pc-name", children: target.label.trim() === "" ? t("Unnamed PC") : target.label }),
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-pc-sub", children: t("Trusted PC on this LAN") })
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-btn ra-primary ra-btn-small",
                      disabled: busy,
                      onClick: () => void requestJoinTarget(target.nodeId),
                      children: t("Connect")
                    }
                  )
                ] }, target.nodeId)) }) : null,
                !join?.scanning && (state.joinTargets ?? []).length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-empty-card", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("b", { children: t("No joinable network found yet") }),
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: t("Make sure the trusted PC is on and on the same network.") })
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-btn",
                      disabled: busy,
                      onClick: () => void run(startLanScan),
                      children: t("Search again")
                    }
                  )
                ] }) : null,
                join?.scanning ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-wactions", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                  "button",
                  {
                    type: "button",
                    className: "ra-btn ra-btn-ghost left",
                    disabled: busy,
                    onClick: () => void run(async () => {
                      await joinClient.stopScan();
                    }),
                    children: t("Stop searching")
                  }
                ) }) : null
              ] }) : null,
              joinStep === 2 ? failed ? renderJoinError() : joinView.state === "confirm-code" && join?.code !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Check the code on both PCs") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t("The trusted PC shows the same code. Confirm only if all digits match.") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                  "div",
                  {
                    className: "ra-code-card",
                    role: "img",
                    "aria-label": t("Confirmation code: {code}", { code: join.code }),
                    children: codeGroups(join.code).map((part, index) => /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: part }, `${part}-${index}`))
                  }
                ),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "ra-micro", children: t("Compare this code with the trusted PC, then confirm it on both PCs.") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-wactions", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-btn ra-btn-ghost left",
                      disabled: busy,
                      onClick: () => void retryJoinNewRequest(),
                      children: t("Back")
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-btn ra-primary",
                      disabled: busy,
                      onClick: () => void confirmJoinCode(),
                      children: t("Confirm this code")
                    }
                  )
                ] })
              ] }) : /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-waiting", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-spinner", "aria-hidden": "true" }),
                  t("Preparing the matching code\u2026")
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-wactions", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                  "button",
                  {
                    type: "button",
                    className: "ra-btn ra-btn-ghost left",
                    disabled: busy,
                    onClick: () => leaveJoinFlow(true),
                    children: t("Cancel")
                  }
                ) })
              ] }) : null,
              joinStep === 3 ? failed ? renderJoinError() : joinView.state === "syncing" ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Connecting to the network") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t("Cluster parameters received. Syncing membership and owner trust\u2026") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-waiting", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-spinner", "aria-hidden": "true" }),
                  t("Working\u2026")
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-wactions", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                  "button",
                  {
                    type: "button",
                    className: "ra-btn ra-btn-ghost left",
                    disabled: busy,
                    onClick: () => leaveJoinFlow(true),
                    children: t("Cancel")
                  }
                ) })
              ] }) : /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Waiting for approval") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: join?.target === void 0 ? t("Waiting for approval on the trusted PC\u2026") : t("Waiting for approval on {pc}\u2026", { pc: join.target.label }) }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-waiting", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-spinner", "aria-hidden": "true" }),
                  t("The trusted PC will ask you to confirm the code.")
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-wactions", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                  "button",
                  {
                    type: "button",
                    className: "ra-btn ra-btn-ghost left",
                    disabled: busy,
                    onClick: () => leaveJoinFlow(true),
                    children: t("Cancel")
                  }
                ) })
              ] }) : null,
              joinStep === 4 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-success-mark", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(LargeCheckGlyph, {}) }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("PC connected to the network") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t(
                  "This PC is now on the network. Its workspaces and sessions are available in Workspaces."
                ) }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-wactions", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("button", { type: "button", className: "ra-btn ra-primary", onClick: finishJoinFlow, children: t("Done") }) })
              ] }) : null
            ] })
          ] })
        ] }) });
      }
      const renderOverview = () => {
        const stage = networkSetupStage(owners.length, trustedNodes.length);
        const ready = stage === "ready";
        const pcCount = networkPcCount(trustedNodes.length);
        return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(
            "section",
            {
              className: `ra-setup-card${ready ? " done" : ""}`,
              "aria-labelledby": "ra-setup-title",
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-setup-copy", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-setup-eyebrow", children: ready ? t("Network ready") : t("Network setup") }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { id: "ra-setup-title", children: ready ? t("Network has {count} PCs", { count: pcCount }) : t("One step left") }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: ready ? t("Open sessions and Workspaces of other PCs without switching computers.") : t(
                    "Your network is already created on this PC. Connect a second computer to use its sessions and Workspaces here."
                  ) }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("ul", { className: "ra-checklist", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("li", { className: "ra-checklist-item done", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-check-mark", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(SmallCheckGlyph, {}) }),
                      t("Network created on this PC")
                    ] }),
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("li", { className: `ra-checklist-item${owners.length > 0 ? " done" : " todo"}`, children: [
                      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-check-mark", "aria-hidden": "true", children: owners.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(SmallCheckGlyph, {}) : null }),
                      t("Confirmation key added")
                    ] }),
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("li", { className: `ra-checklist-item${ready ? " done" : " todo"}`, children: [
                      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-check-mark", "aria-hidden": "true", children: ready ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(SmallCheckGlyph, {}) : null }),
                      t("Connect a second PC")
                    ] })
                  ] }),
                  stage === "add-key" ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("button", { type: "button", className: "ra-btn ra-primary", onClick: () => setTab("keys"), children: t("Add confirmation key") }) : /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("button", { type: "button", className: "ra-btn ra-primary", onClick: openWizard, children: ready ? t("Connect another PC") : t("Connect PC") })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-setup-art", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(SetupIllustration, {}) })
              ]
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-overview-stack", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-set-card", children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-setting-row", children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-setting-title", children: t("Show paired PCs in Workspaces") }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-setting-desc", children: t(
                    "Paired PCs and their workspaces appear in the sidebar above your local workspaces. The local tree stays unchanged."
                  ) })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                  "button",
                  {
                    type: "button",
                    role: "switch",
                    "aria-checked": flag,
                    "aria-label": t("Show paired PCs in Workspaces"),
                    className: "ra-switch",
                    disabled: !configured,
                    onClick: () => workspacesFlag.set(!flag),
                    children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { "aria-hidden": "true" })
                  }
                )
              ] }),
              state.configured && nativeAdapter.state === "incompatible" ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-settings-notice", role: "status", children: [
                t(
                  "Native Workspaces adapter is incompatible with this DSH version; local Workspaces remain available."
                ),
                nativeAdapter.reasons.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("span", { className: "ra-muted", children: [
                  " (",
                  nativeAdapter.reasons.join(", "),
                  ")"
                ] }) : null
              ] }) : null,
              state.configured && nativeAdapter.state === "error" ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-settings-notice", role: "status", children: t(
                "Native Workspaces adapter failed to register; local Workspaces remain available."
              ) }) : null
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-set-card", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-card-line", children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Action confirmation") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t(
                  "Confirmation keys approve connecting and disconnecting PCs, role changes and other owner actions."
                ) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("button", { type: "button", className: "ra-link-btn", onClick: () => setTab("keys"), children: t("Manage keys") })
            ] }) })
          ] })
        ] });
      };
      const renderOnboarding = () => /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-onboarding-grid", children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("section", { className: "ra-setup-card ra-option", "aria-labelledby": "ra-create-title", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-setup-copy", children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-setup-eyebrow", children: t("Network setup") }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { id: "ra-create-title", children: t("Create a new network") }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t(
            "Create the first network on this PC. Other PCs on this LAN can find it and ask to join from their own Settings page."
          ) }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("label", { className: "ra-field", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: t("Key name (optional)") }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
              "input",
              {
                type: "text",
                placeholder: t("For example, Windows Hello on this PC"),
                "aria-label": t("Key name"),
                value: ownerLabel,
                onChange: (event) => setOwnerLabel(event.target.value)
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("label", { className: "ra-field", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: t("Role of this PC") }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(
              "select",
              {
                "aria-label": t("Role of this PC"),
                value: role,
                onChange: (event) => setRole(event.target.value),
                children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("option", { value: "voter", children: t(roleLabel("voter")) }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("option", { value: "worker", children: t(roleLabel("worker")) }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("option", { value: "both", children: t(roleLabel("both")) })
                ]
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
            "button",
            {
              type: "button",
              className: "ra-btn ra-primary",
              disabled: busy || state.owner?.state !== "running",
              onClick: () => void run(enrollOwner),
              children: t("Create network with confirmation key")
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "ra-micro", children: t(
            "A browser page will open to confirm the action with Windows Hello or a hardware key."
          ) })
        ] }) }),
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("section", { className: "ra-setup-card ra-option", "aria-labelledby": "ra-join-title", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-setup-copy", children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-setup-eyebrow", children: t("Join a network") }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { id: "ra-join-title", children: t("Connect this PC to a network") }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t(
            "Find a trusted PC on this LAN and ask to join. Files and sessions stay on this PC."
          ) }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("button", { type: "button", className: "ra-btn", onClick: openJoinFlow, children: t("Connect this PC") })
        ] }) })
      ] });
      const renderConfigured = () => /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
          "div",
          {
            className: "ra-tabs",
            role: "tablist",
            "aria-label": t("Remote agents sections"),
            onKeyDown: onTabKeyDown,
            children: SETTINGS_TABS.map((item) => /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
              "button",
              {
                id: `ra-tab-${item}`,
                type: "button",
                role: "tab",
                "aria-selected": tab === item,
                "aria-controls": `ra-panel-${item}`,
                tabIndex: tab === item ? 0 : -1,
                className: `ra-tab${tab === item ? " active" : ""}`,
                onClick: () => setTab(item),
                children: t(TAB_LABELS[item])
              },
              item
            ))
          }
        ),
        SETTINGS_TABS.map((item) => /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
          "section",
          {
            id: `ra-panel-${item}`,
            className: "ra-set-panel",
            role: "tabpanel",
            "aria-labelledby": `ra-tab-${item}`,
            hidden: tab !== item,
            children: item === "overview" ? renderOverview() : item === "computers" ? renderComputers() : item === "keys" ? renderKeysTab() : renderAdvanced()
          },
          item
        ))
      ] });
      const renderComputers = () => {
        const displayLocalRole = localRole === "none" ? "voter" : localRole;
        return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-tab-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Computers in the network") }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t("These PCs are on your network. Their roles decide what each PC does.") })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("button", { type: "button", className: "ra-btn ra-primary", onClick: openWizard, children: [
              "\uFF0B ",
              trustedNodes.length > 0 ? t("Connect another PC") : t("Connect PC")
            ] })
          ] }),
          pendingPairings.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-request-list", children: pendingPairings.map((pending) => {
            const name2 = pcDisplayName(pending.joinerNodeId, admin, peers, t("New PC"));
            return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-request-card", children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-request-main", children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-request-title", children: [
                  t("Join request"),
                  " \xB7 ",
                  name2
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-request-sub", children: [
                  pending.code === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                    t("Matching code"),
                    ": ",
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("code", { children: pending.code }),
                    " \xB7",
                    " "
                  ] }),
                  pending.joinerConfirmed === true ? t("Code confirmed on the joining PC") : t("Waiting for the joining PC to confirm the code")
                ] })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-request-actions", children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                  "button",
                  {
                    type: "button",
                    className: "ra-btn ra-primary ra-btn-small",
                    disabled: busy || pending.joinerConfirmed !== true || pending.code === void 0 || signingCredential === void 0,
                    onClick: () => void run(() => approveLanJoin(pending)),
                    children: t("Approve PC")
                  }
                ),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                  "button",
                  {
                    type: "button",
                    className: "ra-btn ra-btn-danger-ghost ra-btn-small",
                    disabled: busy,
                    onClick: () => void run(() => denyPairing(pending.invitationId, name2)),
                    children: t("Deny")
                  }
                )
              ] })
            ] }, pending.invitationId);
          }) }) : null,
          (state.joinAdmissions ?? []).filter((record) => record.state !== "approved").map((record) => /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-settings-notice error", role: "status", children: t("PC {node} admission is awaiting cluster quorum confirmation.", {
            node: record.joinerLabel || record.joinerNodeId
          }) }, record.invitationId)),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pc-list", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pc-row", children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-glyph", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(MonitorGlyph, {}) }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pc-main", children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pc-name", children: [
                  t("This PC"),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-chip ra-chip-local", children: t("Local PC") })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pc-sub", children: [
                  localIsLeader ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-role-tag", children: t("Leader") }),
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { "aria-hidden": "true", children: "\xB7" })
                  ] }) : null,
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-role-tag", children: t(roleLabel(displayLocalRole)) })
                ] })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("span", { className: "ra-pc-status online", children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-status-dot", "aria-hidden": "true" }),
                t("Online")
              ] })
            ] }),
            trustedNodes.map((node) => {
              const name2 = pcDisplayName(node.nodeId, admin, peers, t("Unnamed PC"));
              const role2 = roleOfNode(admin?.voters, admin?.workers, node.nodeId);
              const online = trustedPcOnline(node.nodeId, peers);
              const leader = admin?.leaderId === node.nodeId;
              const editing = editingNode === node.nodeId;
              const target = roleTargetFor(admin, node.nodeId, roleTargets);
              return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pc-block", children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pc-row", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-glyph", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(MonitorGlyph, {}) }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pc-main", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-pc-name", children: name2 }),
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pc-sub", children: [
                      leader ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-role-tag", children: t("Leader") }),
                        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { "aria-hidden": "true", children: "\xB7" })
                      ] }) : null,
                      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-role-tag", children: t(roleLabel(role2 === "none" ? "worker" : role2)) })
                    ] })
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("span", { className: `ra-pc-status${online ? " online" : ""}`, children: [
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-status-dot", "aria-hidden": "true" }),
                    online ? t("Online") : t("Offline")
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("span", { className: "ra-pc-actions", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                      "button",
                      {
                        type: "button",
                        className: "ra-link-btn",
                        disabled: busy || admin?.configured !== true,
                        onClick: () => {
                          setEditingNode(editing ? null : node.nodeId);
                          setRoleTargets((previous) => ({ ...previous, [node.nodeId]: target }));
                        },
                        children: t("Change role")
                      }
                    ),
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                      "button",
                      {
                        type: "button",
                        className: "ra-link-btn ra-link-danger",
                        disabled: busy || admin?.configured !== true,
                        onClick: () => void run(() => revokeNode(node.nodeId, name2)),
                        children: t("Disconnect")
                      }
                    )
                  ] })
                ] }),
                editing ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-role-editor", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t(
                    "What should this PC do on the network? The change is confirmed by a confirmation key."
                  ) }),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "div",
                    {
                      className: "ra-choice-list",
                      role: "radiogroup",
                      "aria-label": t("Role for {node}", { node: name2 }),
                      children: ["voter", "worker", "both"].map((option) => /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("label", { className: "ra-choice", children: [
                        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                          "input",
                          {
                            type: "radio",
                            name: `ra-role-${node.nodeId}`,
                            value: option,
                            checked: target === option,
                            onChange: () => setRoleTargets((previous) => ({ ...previous, [node.nodeId]: option }))
                          }
                        ),
                        /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("span", { children: [
                          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("b", { children: t(roleLabel(option)) }),
                          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("small", { children: t(ROLE_DESCRIPTIONS[option]) })
                        ] })
                      ] }, option))
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-role-actions", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                      "button",
                      {
                        type: "button",
                        className: "ra-btn ra-btn-ghost ra-btn-small",
                        disabled: busy,
                        onClick: () => setEditingNode(null),
                        children: t("Cancel")
                      }
                    ),
                    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                      "button",
                      {
                        type: "button",
                        className: "ra-btn ra-primary ra-btn-small",
                        disabled: busy || admin?.configured !== true || signingCredential === void 0,
                        onClick: () => void run(async () => {
                          await changeRole(node.nodeId, name2, target);
                          setEditingNode(null);
                        }),
                        children: t("Save")
                      }
                    )
                  ] })
                ] }) : null
              ] }, node.nodeId);
            })
          ] }),
          trustedNodes.length === 0 && pendingPairings.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-empty-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("b", { children: t("Only this PC so far") }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: t("Connect a second computer to work with its sessions and files.") })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("button", { type: "button", className: "ra-btn ra-primary", onClick: openWizard, children: t("Connect PC") })
          ] }) : null
        ] });
      };
      const renderKeysTab = () => /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-tab-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Confirmation keys") }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t(
              "Use them to confirm connecting and disconnecting PCs, role changes and other owner actions. The private key stays in Windows Hello or a hardware security key."
            ) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(
            "button",
            {
              type: "button",
              className: "ra-btn ra-primary",
              disabled: busy || state.owner?.state !== "running",
              onClick: () => setAddingKey(true),
              children: [
                "\uFF0B ",
                t("Add key")
              ]
            }
          )
        ] }),
        signingCredential === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-settings-notice error", role: "alert", children: t("Owner trust is configured but no trusted owner device is available on this PC.") }) : null,
        owners.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-empty-card", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("b", { children: t("No confirmation keys yet") }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: t("No owner device is enrolled on this cluster.") })
        ] }) }) : /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-set-card ra-key-list", children: owners.map((owner) => {
          const name2 = ownerDisplayName(owner, t("Unnamed key"));
          const primary = owner.credentialId === signingCredential;
          return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-key-row", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-glyph", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(KeyGlyph, {}) }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pc-main", children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-pc-name", children: [
                name2,
                primary ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-chip ra-chip-primary", children: t("Primary") }) : null
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-pc-sub", children: t("added {time}", { time: new Date(owner.addedAt).toLocaleString() }) })
            ] }),
            !primary ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
              "button",
              {
                type: "button",
                className: "ra-link-btn",
                disabled: busy,
                onClick: () => setPreferredOwnerCredential(owner.credentialId),
                children: t("Make primary")
              }
            ) : null,
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
              "button",
              {
                type: "button",
                className: "ra-link-btn ra-link-danger",
                disabled: busy || !configured || owners.length <= 1,
                title: owners.length <= 1 ? t("The last owner device cannot be removed through this surface") : void 0,
                onClick: () => void run(() => removeOwner(owner)),
                children: t("Remove")
              }
            )
          ] }, owner.credentialId);
        }) }),
        addingKey ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-set-card ra-add-key", children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("label", { className: "ra-field", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: t("Key name (optional)") }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
              "input",
              {
                type: "text",
                placeholder: t("For example, YubiKey 5"),
                "aria-label": t("Key name"),
                value: ownerLabel,
                onChange: (event) => setOwnerLabel(event.target.value)
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-role-actions", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
              "button",
              {
                type: "button",
                className: "ra-btn ra-btn-ghost ra-btn-small",
                disabled: busy,
                onClick: () => {
                  setAddingKey(false);
                  setOwnerLabel("");
                },
                children: t("Cancel")
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
              "button",
              {
                type: "button",
                className: "ra-btn ra-primary ra-btn-small",
                disabled: busy || state.owner?.state !== "running",
                onClick: () => void (async () => {
                  if (await run(enrollOwner)) setAddingKey(false);
                })(),
                children: t("Add key")
              }
            )
          ] })
        ] }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-info-note", role: "note", children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(InfoGlyph, {}),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: t(
            "If you lose every confirmation key, remote recovery is not possible. You will need to reset locally on each PC or restore a verified backup."
          ) })
        ] })
      ] });
      const renderAdvanced = () => {
        const ownerOrigin = state.owner?.origin ?? admin?.origin ?? "http://localhost:47823";
        return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-tab-head", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Advanced") }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { children: t(
              "Technical data, manual invitation and reset. You do not need this for everyday use."
            ) })
          ] }) }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-set-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: t("Technical data") }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("dl", { className: "ra-kv", children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("dt", { children: t("This PC ID") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("dd", { children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("code", { children: admin?.nodeId ?? state.localNodeId ?? "\u2014" }) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("dt", { children: t("Cluster ID") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("dd", { children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("code", { children: admin?.clusterId ?? "\u2014" }) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("dt", { children: t("Fingerprint") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("dd", { children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("code", { children: admin?.fingerprint ?? "\u2014" }) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("dt", { children: t("Confirmation page") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("dd", { children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("code", { children: ownerOrigin }),
                  " ",
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-ok-text", children: t(state.owner?.state ?? "stopped") })
                ] })
              ] })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-tech-actions", children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                "button",
                {
                  type: "button",
                  className: "ra-btn ra-btn-small",
                  disabled: busy,
                  onClick: () => void run(createInvitation),
                  children: t("Create pairing invitation")
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-micro", children: t("Share the invitation JSON with the joining PC.") })
            ] }),
            invitationText === "" ? null : /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
              "textarea",
              {
                className: "ra-code-area",
                readOnly: true,
                "aria-label": t("Pairing invitation JSON"),
                value: invitationText,
                onFocus: (event) => event.currentTarget.select()
              }
            ),
            pendingPairings.map((pending) => {
              const name2 = pcDisplayName(pending.joinerNodeId, admin, peers, t("New PC"));
              return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-manual-row", children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("span", { children: [
                  t("Joining PC {node} \xB7 invitation {id}", {
                    node: name2,
                    id: pending.invitationId.slice(0, 8)
                  }),
                  pending.code === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
                    " \xB7 ",
                    t("code {code}", { code: pending.code })
                  ] })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("span", { className: "ra-manual-actions", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "input",
                    {
                      type: "text",
                      "aria-label": t("Confirmation code for {node}", { node: name2 }),
                      placeholder: t("Matching code"),
                      value: pairingCode[pending.invitationId] ?? "",
                      onChange: (event) => setPairingCode((previous) => ({
                        ...previous,
                        [pending.invitationId]: event.target.value
                      }))
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-btn ra-btn-small",
                      disabled: busy,
                      onClick: () => void run(() => confirmPairing(pending.invitationId)),
                      children: t("Confirm matching code")
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "ra-btn ra-btn-danger-ghost ra-btn-small",
                      disabled: busy,
                      onClick: () => void run(() => denyPairing(pending.invitationId, name2)),
                      children: t("Deny")
                    }
                  )
                ] })
              ] }, pending.invitationId);
            }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h4", { children: t("Discovered PCs") }),
            (admin?.candidates ?? []).length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-settings-notice", children: t(
              "No unpaired PCs discovered on the LAN. Discovery only offers candidates and never enrolls them."
            ) }) : (admin?.candidates ?? []).map((candidate) => /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-manual-row", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("span", { children: [
              candidate.label?.trim() ? candidate.label : t("Unnamed PC"),
              " ",
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("span", { className: "ra-muted", children: [
                candidate.nodeId,
                candidate.host === void 0 ? "" : ` \xB7 ${candidate.host}${candidate.port === void 0 ? "" : `:${String(candidate.port)}`}`,
                candidate.seenAt === void 0 ? "" : ` \xB7 ${t("last seen {time}", { time: new Date(candidate.seenAt).toLocaleString() })}`
              ] })
            ] }) }, candidate.nodeId))
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-danger-zone", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "ra-danger-title", children: t("Disconnecting and resetting") }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-danger-row", children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("b", { children: t("Disable cluster setup on this PC") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: t("This PC leaves the network. Sessions and files stay in place.") })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                "button",
                {
                  type: "button",
                  className: "ra-btn ra-btn-danger-ghost ra-btn-small",
                  disabled: busy,
                  onClick: () => {
                    if (typeof window !== "undefined" && !window.confirm(t("Disable cluster setup on this PC?")))
                      return;
                    void run(async () => {
                      await adminAction({ action: "disable" });
                      setNotice(t("Cluster setup disabled."));
                    });
                  },
                  children: t("Disable cluster setup")
                }
              )
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-danger-row", children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("b", { children: t("Reset local trust") }),
                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { children: t("You will need to create the network and add keys again.") })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                "button",
                {
                  type: "button",
                  className: "ra-btn ra-btn-danger-ghost ra-btn-small",
                  disabled: busy,
                  onClick: () => {
                    if (typeof window !== "undefined" && !window.confirm(
                      t(
                        "Reset local cluster trust? This backs up local cluster files and requires fresh bootstrap."
                      )
                    ))
                      return;
                    void run(async () => {
                      await adminAction({ action: "reset" });
                      setNotice(
                        t("Local cluster state reset. Configure again with a fresh owner device.")
                      );
                    });
                  },
                  children: t("Reset local trust")
                }
              )
            ] })
          ] })
        ] });
      };
      return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { className: "ra-settings ra-set", children: [
        /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("header", { className: "ra-set-hero", children: [
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h2", { children: t("Remote agents") }),
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "ra-set-lead", children: t(
              "Your personal network of computers. Connect a second PC to work with its sessions and files without switching computers."
            ) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("span", { className: `ra-status-pill${configured ? "" : " is-down"}`, role: "status", children: [
            /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("span", { className: "ra-status-dot", "aria-hidden": "true" }),
            configured ? `${t("Network is running")} \xB7 ${networkPcCount(trustedNodes.length)} ${t(networkPcCount(trustedNodes.length) === 1 ? "PC" : "PCs")}` : t("Network is not set up")
          ] })
        ] }),
        renderNotices(),
        !configured ? renderOnboarding() : renderConfigured()
      ] });
    }

    // packages/plugin-remote-agents/src/client/styles.ts
    var CLIENT_CSS = `
    .ra-ws{display:flex;flex-direction:column;min-height:0;height:100%;color:var(--dsw-alias-label-primary,#e7e9ee);font:13px/1.4 var(--dsw-font-sans,system-ui,sans-serif)}
    .ra-ws-collapsed{align-items:center;padding:8px 4px;gap:8px}
    .ra-ws-head{display:flex;align-items:center;justify-content:space-between;padding:8px 10px 4px;gap:6px}
    .ra-ws-title{font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary,#8f96a6)}
    .ra-ws-actions{display:flex;gap:2px}
    .ra-icon-btn{display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:24px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#a9afbd);font:inherit;cursor:pointer}
    .ra-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#fff)}
    .ra-search{margin:2px 10px 8px;box-sizing:border-box;width:calc(100% - 20px);background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:6px;color:inherit;font:inherit;padding:5px 8px;outline:none}
    .ra-search:focus{border-color:var(--dsw-alias-border-focus,#4d7cff)}
    .ra-ws-scroll{flex:1;min-height:0;overflow:auto;padding:0 6px 12px}
    .ra-section{margin-top:6px}
    .ra-section-head{display:flex;align-items:center;justify-content:space-between;padding:4px 4px;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:10px;font-weight:600;letter-spacing:.06em;text-transform:uppercase}
    .ra-pc,.ra-local-ws{margin:1px 0}
    .ra-pc-head,.ra-folder-row{display:flex;align-items:center;gap:4px;width:100%;box-sizing:border-box;border:0;background:transparent;color:inherit;font:inherit;text-align:left;border-radius:6px;padding:4px 4px;cursor:pointer}
    .ra-pc-head:hover,.ra-folder-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
    .ra-pc-name{font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ra-dot{display:inline-block;width:7px;height:7px;border-radius:50%;flex:none}
    .ra-dot.online{background:var(--dsw-alias-state-business-primary,#35c777);box-shadow:0 0 0 2px rgba(53,199,119,.16)}
    .ra-dot.offline{background:var(--dsw-alias-label-dimmed,#6b7280)}
    .ra-dot.checking,.ra-dot.attention{background:var(--dsw-alias-state-warn-primary,#c9a227)}
    .ra-rg-root{display:block}
    .ra-rg{display:flex;flex-direction:column;color:var(--dsw-alias-label-primary,#e7e9ee);font-family:inherit}
    .ra-rg button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;text-align:left}
    .ra-rg button:focus-visible{outline:2px solid var(--dsw-alias-border-focus,#4d7cff);outline-offset:-2px}
    .ra-rg-pc{display:flex;flex-direction:column}
    .ra-rg-pc-head{width:100%;height:32px;box-sizing:border-box;display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,6px);border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;background-clip:padding-box;padding:0 8px;padding-inline-start:calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));border-radius:var(--dsw-radius-md,8px)}
    .ra-rg-pc-head:hover{background-color:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
    .ra-rg-chev{color:var(--dsw-alias-label-tertiary,#8f96a6);flex:none;transition:transform .15s var(--ds-ease-in-out,ease);width:16px;height:20px;display:inline-flex;align-items:center;justify-content:center}
    .ra-rg-pc-head[aria-expanded=false]>.ra-rg-chev{transform:rotate(-90deg)}
    .ra-rg-pc-icon{color:var(--dsw-alias-label-tertiary,#8f96a6);flex:none}
    .ra-rg-pc-head.offline .ra-rg-pc-icon{color:var(--dsw-alias-label-caption,#6f7782)}
    .ra-rg-pc-name{font-size:14px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
    .ra-rg-pc-head.offline .ra-rg-pc-name{color:var(--dsw-alias-label-secondary,#a9afbd)}
    .ra-rg-role{flex:none;padding:2px 4px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.09));border-radius:4px;color:var(--dsw-alias-label-tertiary,#9ba5b3);font:700 8px/1 ui-monospace,Consolas,monospace;letter-spacing:.045em;text-transform:uppercase}
    .ra-rg-pc-status{margin-left:auto;flex:none;display:inline-flex;align-items:center;gap:5px;color:var(--dsw-alias-state-business-primary,#4ed17e);font-size:10px;line-height:16px;font-weight:600;white-space:nowrap}
    .ra-rg-pc-head.offline .ra-rg-pc-status{color:var(--dsw-alias-label-tertiary,#7e858f)}
    .ra-rg-dot{display:inline-block;width:6px;height:6px;border-radius:50%;flex:none}
    .ra-rg-dot.online{background:var(--dsw-alias-state-business-primary,#4ed17e)}
    .ra-rg-dot.offline{background:var(--dsw-alias-label-dimmed,#6f7782)}
    .ra-rg-dot.attention{background:var(--dsw-alias-state-warn-primary,#f5a623)}
    .ra-rg-workspace{display:flex;flex-direction:column}
    .ra-rg-ws-row{width:100%;height:32px;box-sizing:border-box;display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,6px);border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;background-clip:padding-box;padding:0 8px;padding-inline-start:calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));border-radius:var(--dsw-radius-md,8px);color:var(--dsw-alias-label-primary,#e7e9ee);font-size:14px;line-height:20px}
    .ra-rg-ws-row:hover{background-color:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
    .ra-rg-slot{flex:none;width:16px;height:20px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary,#8f96a6)}
    .ra-rg-folder.active{color:var(--dsw-alias-state-business-primary,#4d7cff)}
    .ra-rg-ws-row .ra-rg-chev{display:none}
    @media (hover:hover){.ra-rg-ws-row:hover .ra-rg-folder{display:none}.ra-rg-ws-row:hover .ra-rg-chev{display:inline-flex}}
    .ra-rg-arrow{transition:transform 150ms var(--ds-ease-in-out,ease)}
    .ra-rg-arrow.open{transform:rotate(90deg)}
    .ra-rg-ws-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ra-rg-pc.offline .ra-rg-ws-row{color:var(--dsw-alias-label-secondary,#a9afbd)}
    .ra-rg-pc.offline .ra-rg-slot{color:var(--dsw-alias-label-caption,#6f7782)}
    .ra-rg-sess-row{width:100%;height:32px;box-sizing:border-box;display:flex;align-items:center;gap:0;border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;background-clip:padding-box;padding:0 8px;padding-inline-start:calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));border-radius:var(--dsw-radius-md,8px);color:var(--dsw-alias-label-primary,#e7e9ee);font-size:14px;line-height:20px}
    .ra-rg-sess-row:hover,.ra-rg-sess-row.selected{background-color:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
    .ra-rg-sess-title{flex:1;min-width:0;margin:0 12px 0 var(--dsh-sidebar-label-gap,6px);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
    .ra-rg-sess-time{flex:none;font-size:10px;line-height:16px;color:var(--dsw-alias-label-tertiary,#8f96a6);margin-inline-end:-1px}
    .ra-rg-sess-row.offline .ra-rg-sess-title{color:var(--dsw-alias-label-secondary,#a9afbd)}
    .ra-rg-sess-row.offline .ra-rg-sess-time{color:var(--dsw-alias-label-caption,#6f7782)}
    .ra-rg-empty{padding:2px 8px 6px calc(var(--dsh-sidebar-row-padding,12px) + 24px);color:var(--dsw-alias-label-tertiary,#7e8794);font-size:12px;line-height:18px}
    .ra-badge{font-size:9px;line-height:1;padding:2px 4px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover,rgba(77,124,255,.16));color:var(--dsw-alias-link,#a9c1ff);text-transform:uppercase;letter-spacing:.04em}
    .ra-folder-row{padding-left:14px;color:var(--dsw-alias-label-secondary,#b6bdca);font-size:12px}
    .ra-folder-icon{opacity:.65;font-size:11px}
    .ra-folder-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ra-session-row{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:4px 6px 4px 26px;border-radius:6px;cursor:pointer}
    .ra-session-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
    .ra-session-row.selected{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#fff)}
    .ra-session-row.local{padding:0 4px 0 0;gap:2px}
    .ra-session-open{display:flex;align-items:center;gap:6px;flex:1;min-width:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:4px 6px 4px 26px;border-radius:6px;cursor:pointer}
    .ra-session-open:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
    .ra-session-row.offline{opacity:.62}
    .ra-session-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
    .ra-session-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}
    .ra-session-meta{font-size:10px;color:var(--dsw-alias-label-tertiary,#8f96a6);display:flex;gap:6px;align-items:center}
    .ra-pill{font-size:9px;border-radius:4px;padding:1px 4px;white-space:nowrap}
    .ra-pill.attention{background:rgba(245,166,35,.16);color:var(--dsw-alias-state-warn-label,#f5b454)}
    .ra-pill.running{background:rgba(53,199,119,.14);color:var(--dsw-alias-state-business-primary,#7fe0a8)}
    .ra-pill.done{background:rgba(255,255,255,.06);color:var(--dsw-alias-label-tertiary,#8f96a6)}
    .ra-pill.offline{background:rgba(255,255,255,.04);color:var(--dsw-alias-label-dimmed,#7f8797)}
    .ra-pill.checking{background:rgba(201,162,39,.14);color:var(--dsw-alias-state-warn-label,#c9a227)}
    .ra-row-actions{display:inline-flex;gap:1px;opacity:0}
    .ra-session-row:hover .ra-row-actions,.ra-session-row:focus-within .ra-row-actions{opacity:1}
    .ra-folder-row:hover .ra-row-actions,.ra-folder-row:focus-within .ra-row-actions{opacity:1}
    .ra-row-actions .ra-icon-btn{min-width:20px;height:20px;font-size:11px}
    .ra-empty{padding:5px 12px;color:var(--dsw-alias-label-tertiary,#7f8797);font-size:11px}
    .ra-error{padding:5px 12px;color:var(--dsw-alias-state-error-primary,#f0a8a8);font-size:11px}
    .ra-remote-panel{display:flex;height:100%;min-height:0;background:var(--dsw-alias-bg-layer-1,#17181b);color:var(--dsw-alias-label-primary,#e7e9ee);font:13px/1.5 var(--dsw-font-sans,system-ui,sans-serif)}
    .ra-remote-panel:focus{outline:none}
    .ra-remote-main{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
    .ra-remote-head{display:flex;align-items:center;gap:8px;padding:10px 16px;border-bottom:1px solid var(--dsw-alias-border-l2,#2b2e36);min-height:44px;box-sizing:border-box}
    .ra-remote-head-title{font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ra-remote-head-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#8f96a6);display:flex;gap:6px;align-items:center}
    .ra-banner{padding:7px 16px;font-size:12px;background:var(--dsw-alias-state-warn-tertiary,rgba(245,166,35,.10));color:var(--dsw-alias-state-warn-label,#e8c27e);border-bottom:1px solid var(--dsw-alias-state-warn-secondary,rgba(245,166,35,.18))}
    .ra-banner.error{background:rgba(240,100,100,.1);color:var(--dsw-alias-state-error-primary,#f0a8a8)}
    .ra-remote-body{display:flex;flex:1;min-height:0;min-width:0}
    .ra-thread-wrap{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
    .ra-thread{flex:1;min-height:0;overflow:auto;padding:16px 22px;display:flex;flex-direction:column;gap:12px}
    .ra-thread-more{display:flex;justify-content:center}
    .ra-msg{max-width:min(720px,92%);border-radius:10px;padding:8px 11px;white-space:pre-wrap;word-break:break-word}
    .ra-msg.user{align-self:flex-end;background:rgba(77,124,255,.16);border:1px solid rgba(77,124,255,.22)}
    .ra-msg.assistant{align-self:flex-start;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#2e323c)}
    .ra-msg-role{font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--dsw-alias-label-tertiary,#8f96a6);margin-bottom:3px}
    .ra-event{align-self:flex-start;font:11px/1.4 ui-monospace,Consolas,monospace;color:var(--dsw-alias-label-tertiary,#8f96a6);padding:3px 2px;max-width:100%;overflow-wrap:anywhere}
    .ra-event summary{cursor:pointer}
    .ra-event pre{margin:4px 0 0;white-space:pre-wrap;max-height:240px;overflow:auto;color:var(--dsw-alias-label-secondary,#b6bdca)}
    .ra-composer{border-top:1px solid var(--dsw-alias-border-l2,#2b2e36);padding:10px 16px 12px;display:flex;gap:8px;align-items:flex-end}
    .ra-textarea{flex:1;min-height:38px;max-height:180px;resize:vertical;box-sizing:border-box;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:8px;color:inherit;font:inherit;padding:8px 10px;outline:none}
    .ra-textarea:focus{border-color:var(--dsw-alias-border-focus,#4d7cff)}
    .ra-textarea:disabled{opacity:.5}
    .ra-btn{border:1px solid var(--dsw-alias-border-l2,#343844);background:var(--dsw-alias-bg-layer-2,#22242a);color:inherit;border-radius:7px;padding:6px 10px;font:inherit;cursor:pointer}
    .ra-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}
    .ra-btn:disabled{opacity:.45;cursor:default}
    .ra-primary{background:var(--dsw-alias-button-primary-fill,#3d6df2);border-color:var(--dsw-alias-button-primary-fill,#3d6df2);color:var(--dsw-alias-label-primary-foreground,light-dark(#fff,#222))}
    .ra-primary:hover{background:var(--dsw-alias-button-primary-hover,#4d7cff);border-color:var(--dsw-alias-button-primary-hover,#4d7cff)}
    .ra-danger{color:var(--dsw-alias-state-error-primary,#f0a8a8);border-color:rgba(240,100,100,.3)}
    .ra-panel-side{width:280px;flex:none;border-left:1px solid var(--dsw-alias-border-l2,#2b2e36);overflow:auto;padding:10px 0;display:flex;flex-direction:column}
    .ra-panel-section{margin:0 0 10px}
    .ra-panel-head{display:flex;align-items:center;gap:6px;width:100%;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:5px 12px;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--dsw-alias-label-secondary,#a9afbd)}
    .ra-panel-count{margin-left:auto;color:var(--dsw-alias-label-tertiary,#8f96a6);font-weight:400}
    .ra-panel-row{display:flex;flex-direction:column;gap:1px;width:100%;box-sizing:border-box;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:4px 12px;cursor:pointer}
    .ra-panel-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
    .ra-panel-row-title{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ra-panel-row-sub{font-size:10px;color:var(--dsw-alias-label-tertiary,#8f96a6);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ra-panel-value{padding:4px 12px;font-size:11px;color:var(--dsw-alias-label-secondary,#b6bdca);word-break:break-word}
    .ra-card{margin:0 12px 8px;padding:9px 10px;border:1px solid rgba(245,166,35,.24);border-radius:8px;background:rgba(245,166,35,.06)}
    .ra-card.q{border-color:rgba(77,124,255,.25);background:rgba(77,124,255,.06)}
    .ra-card-title{font-weight:600;font-size:12px;margin-bottom:2px}
    .ra-card-desc{font-size:11px;color:var(--dsw-alias-label-secondary,#b6bdca);margin-bottom:7px;overflow-wrap:anywhere}
    .ra-card-actions{display:flex;gap:6px;flex-wrap:wrap}
    .ra-card-note{font-size:10px;color:var(--dsw-alias-label-tertiary,#8f96a6);margin-top:6px;overflow-wrap:anywhere}
    .ra-settings{max-width:860px;padding:20px 26px 36px;color:var(--dsw-alias-label-primary,#e7e9ee);font:13px/1.5 var(--dsw-font-sans,system-ui,sans-serif)}
    .ra-settings input[type=text],.ra-settings input[type=password],.ra-settings select,.ra-settings textarea{background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:6px;color:inherit;font:inherit;padding:5px 7px}
    .ra-settings textarea{width:100%;min-height:90px;box-sizing:border-box;font:11px/1.4 ui-monospace,Consolas,monospace}
    .ra-settings code{font:11px/1.4 ui-monospace,Consolas,monospace;color:var(--dsw-alias-link,#b6c6ea)}
    .ra-settings-notice{padding:7px 9px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#30333c);font-size:12px;margin:8px 0;overflow-wrap:anywhere}
    .ra-settings-notice.error{border-color:rgba(240,100,100,.35);color:var(--dsw-alias-state-error-primary,#f0a8a8)}
    .ra-settings-notice.ok{border-color:var(--dsw-alias-state-success-tertiary,rgba(53,199,119,.3));color:var(--dsw-alias-state-success-primary,#8fe0ae)}
    .ra-muted{color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px}
    .ra-set .ra-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:32px;padding:0 13px;border-radius:8px;font-size:12.5px;font-weight:550;white-space:nowrap}
    .ra-set .ra-btn-small{min-height:28px;padding:0 10px;font-size:11.5px}
    .ra-set .ra-btn-ghost{background:transparent;border-color:transparent;color:var(--dsw-alias-label-secondary,#a9afbd)}
    .ra-set .ra-btn-ghost:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-set .ra-btn-danger-ghost{background:transparent;border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f08f8f) 28%,transparent);color:var(--dsw-alias-state-error-primary,#f08f8f)}
    .ra-set .ra-btn-danger-ghost:hover{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f08f8f) 10%,transparent)}
    .ra-set-hero{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;flex-wrap:wrap;margin-bottom:6px}
    .ra-set-hero h2{margin:0 0 6px;font-size:22px;line-height:1.2;font-weight:650;letter-spacing:-.015em}
    .ra-set-lead{margin:0;color:var(--dsw-alias-label-secondary,#a9afbd);font-size:13px;max-width:56ch}
    .ra-status-pill{display:inline-flex;align-items:center;gap:7px;min-height:28px;padding:0 10px;border-radius:14px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 25%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 10%,transparent);color:var(--dsw-alias-state-success-primary,#69d193);font-size:11.5px;font-weight:550;white-space:nowrap;flex:none}
    .ra-status-pill.is-down{border-color:var(--dsw-alias-border-l2,#30333c);background:var(--dsw-alias-bg-layer-2,#202227);color:var(--dsw-alias-label-secondary,#a9afbd)}
    .ra-status-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}
    .ra-tabs{display:flex;gap:22px;margin-top:22px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.09));overflow-x:auto;scrollbar-width:none}
    .ra-tabs::-webkit-scrollbar{display:none}
    .ra-tab{position:relative;border:0;background:transparent;padding:9px 0 11px;color:var(--dsw-alias-label-tertiary,#8f96a6);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;flex:none}
    .ra-tab:hover{color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-tab.active{color:var(--dsw-alias-label-primary,#e7e9ee);font-weight:600}
    .ra-tab.active::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;background:var(--dsw-alias-state-business-primary,#4d7cff);border-radius:2px 2px 0 0}
    .ra-set-panel{padding-top:22px}
    .ra-tab-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:14px}
    .ra-tab-head h3{margin:0 0 4px;font-size:15px;font-weight:620;color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-tab-head p{margin:0;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:12px;max-width:60ch;line-height:1.45}
    .ra-setup-card{display:flex;align-items:center;justify-content:space-between;gap:26px;padding:22px 24px;border-radius:14px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d7cff) 30%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d7cff) 8%,var(--dsw-alias-bg-layer-2,#202227))}
    .ra-setup-card.done{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 28%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 8%,var(--dsw-alias-bg-layer-2,#202227))}
    .ra-setup-card.ra-option{display:block;min-width:0}
    .ra-setup-copy{min-width:0;max-width:480px}
    .ra-setup-copy h3{margin:0 0 5px;font-size:18px;font-weight:650;letter-spacing:-.01em;color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-setup-copy p{margin:0 0 13px;color:var(--dsw-alias-label-secondary,#a9afbd);font-size:12.5px;max-width:50ch;line-height:1.45}
    .ra-setup-copy .ra-micro{margin:10px 0 0;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px}
    .ra-setup-eyebrow{color:var(--dsw-alias-state-business-primary,#5c8df6);font-size:11.5px;font-weight:600;margin-bottom:4px}
    .ra-setup-card.done .ra-setup-eyebrow{color:var(--dsw-alias-state-success-primary,#69d193)}
    .ra-setup-art{flex:none;width:168px}
    .ra-setup-art svg{width:100%;height:auto;display:block}
    .ra-ill-fill{fill:var(--dsw-alias-bg-layer-1,#18191c)}
    .ra-ill-accent{stroke:var(--dsw-alias-state-business-primary,#4d7cff)}
    .ra-ill-line{stroke:var(--dsw-alias-label-tertiary,#8f96a6)}
    .ra-ill-soft{fill:var(--dsw-alias-bg-layer-3,#2a2d36)}
    .ra-checklist{list-style:none;padding:0;margin:0 0 16px;display:grid;gap:7px}
    .ra-checklist-item{display:flex;align-items:flex-start;gap:8px;color:var(--dsw-alias-label-secondary,#a9afbd);font-size:12.5px}
    .ra-checklist-item.done{color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-checklist-item.todo{color:var(--dsw-alias-label-primary,#e7e9ee);font-weight:550}
    .ra-check-mark{flex:none;width:16px;height:16px;margin-top:1px;border-radius:50%;display:grid;place-items:center;background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 15%,transparent);color:var(--dsw-alias-state-success-primary,#69d193);font-size:10px;line-height:1}
    .ra-checklist-item.done .ra-check-mark{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 15%,transparent);color:var(--dsw-alias-state-success-primary,#69d193)}
    .ra-checklist-item.todo .ra-check-mark{border:1.5px solid var(--dsw-alias-state-business-primary,#4d7cff);background:transparent}
    .ra-overview-stack{margin-top:16px;display:grid;gap:12px}
    .ra-set-card{border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:12px;padding:16px 18px;background:var(--dsw-alias-bg-layer-2,#202227);min-width:0}
    .ra-set-card h3{margin:0 0 3px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-set-card h4{margin:16px 0 6px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-set-card + .ra-set-card{margin-top:12px}
    .ra-setting-row{display:flex;align-items:center;justify-content:space-between;gap:22px}
    .ra-setting-title{font-size:12.5px;font-weight:550;color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-setting-desc{margin-top:2px;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11.5px;max-width:56ch;line-height:1.45}
    .ra-switch{position:relative;width:36px;height:20px;flex:none;padding:0;border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:12px;background:var(--dsw-alias-bg-layer-1,#18191c);cursor:pointer;transition:background .16s ease,border-color .16s ease}
    .ra-switch>span{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-secondary,#a9afbd);transition:transform .16s ease,background .16s ease}
    .ra-switch[aria-checked="true"]{background:var(--dsw-alias-button-primary-fill,#3d6df2);border-color:var(--dsw-alias-button-primary-fill,#3d6df2)}
    .ra-switch[aria-checked="true"]>span{transform:translateX(16px);background:var(--dsw-alias-label-primary-foreground,#fff)}
    .ra-switch:disabled{opacity:.45;cursor:default}
    .ra-card-line{display:flex;align-items:center;justify-content:space-between;gap:16px}
    .ra-card-line h3{margin:0 0 3px;font-size:13px;font-weight:600}
    .ra-card-line p{margin:0;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11.5px;line-height:1.45;max-width:60ch}
    .ra-link-btn{border:0;background:transparent;padding:0;color:var(--dsw-alias-link,#7aaaff);font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap}
    .ra-link-btn:hover:not(:disabled){text-decoration:underline}
    .ra-link-btn:disabled{opacity:.45;cursor:default}
    .ra-link-btn.ra-link-danger{color:var(--dsw-alias-state-error-primary,#f08f8f)}
    .ra-onboarding-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;align-items:start;margin-top:18px}
    .ra-field{display:grid;gap:6px;margin:0 0 12px}
    .ra-field>span{font-size:11.5px;color:var(--dsw-alias-label-secondary,#a9afbd)}
    .ra-set .ra-field input,.ra-set .ra-field select{height:32px;min-height:32px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#30333c);background:var(--dsw-alias-bg-layer-1,#18191c);color:var(--dsw-alias-label-primary,#e7e9ee);font:inherit;font-size:12.5px;box-sizing:border-box;width:100%}
    .ra-micro{margin:0;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px;line-height:1.45}
    .ra-request-list{display:grid;gap:10px;margin-bottom:14px}
    .ra-request-card{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;padding:12px 14px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e6b566) 32%,transparent);border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e6b566) 8%,transparent)}
    .ra-request-main{min-width:0}
    .ra-request-title{font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-request-sub{color:var(--dsw-alias-label-secondary,#a9afbd);font-size:11.5px;margin-top:2px}
    .ra-request-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
    .ra-pc-list{min-width:0}
    .ra-pc-row{display:flex;align-items:center;gap:12px;padding:12px 2px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08));flex-wrap:wrap}
    .ra-pc-list>.ra-pc-row:first-child{border-top:0}
    .ra-pc-block{border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
    .ra-pc-block .ra-pc-row{border-top:0}
    .ra-glyph{width:32px;height:32px;border-radius:9px;display:grid;place-items:center;background:var(--dsw-alias-bg-layer-1,#18191c);color:var(--dsw-alias-label-secondary,#a9afbd);flex:none}
    .ra-pc-main{flex:1;min-width:0}
    .ra-pc-name{display:flex;align-items:center;flex-wrap:wrap;gap:7px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee);overflow-wrap:anywhere}
    .ra-pc-sub{margin-top:2px;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11.5px;display:flex;flex-wrap:wrap;gap:5px;align-items:center}
    .ra-chip{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:5px;font-size:10.5px;font-weight:600;line-height:1}
    .ra-chip-local{color:var(--dsw-alias-label-secondary,#a9afbd);background:var(--dsw-alias-bg-layer-1,#18191c);font-weight:500}
    .ra-chip-primary{color:var(--dsw-alias-state-business-primary,#6b97f7);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#6b97f7) 14%,transparent)}
    .ra-pc-status{display:inline-flex;align-items:center;gap:6px;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11.5px;white-space:nowrap}
    .ra-pc-status.online{color:var(--dsw-alias-state-success-primary,#69d193)}
    .ra-pc-status .ra-status-dot{background:currentColor}
    .ra-pc-actions{display:flex;align-items:center;gap:12px;flex:none;flex-wrap:wrap}
    .ra-role-editor{margin:0 0 12px 44px;padding:12px 14px;border-radius:10px;background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-l2,#30333c)}
    .ra-role-editor>p{margin:0 0 8px;color:var(--dsw-alias-label-secondary,#a9afbd);font-size:11.5px}
    .ra-choice-list{display:grid;gap:7px}
    .ra-choice{display:flex;align-items:flex-start;gap:9px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#202227);cursor:pointer}
    .ra-choice:has(input:checked){border-color:var(--dsw-alias-state-business-primary,#4d7cff);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary,#4d7cff)}
    .ra-choice input{margin:3px 0 0;accent-color:var(--dsw-alias-state-business-primary,#4d7cff)}
    .ra-choice b{display:block;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-choice small{display:block;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px;margin-top:1px;line-height:1.4}
    .ra-role-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:10px;flex-wrap:wrap}
    .ra-empty-card{display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap;padding:16px 18px;border:1px dashed var(--dsw-alias-border-l2,#30333c);border-radius:12px;background:var(--dsw-alias-bg-layer-2,#202227);margin-top:12px}
    .ra-empty-card b{display:block;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-empty-card span{display:block;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:12px;margin-top:2px}
    .ra-key-list{padding:2px 16px}
    .ra-key-row{display:flex;align-items:center;gap:11px;padding:11px 0;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08));flex-wrap:wrap}
    .ra-key-row:last-child{border-bottom:0}
    .ra-add-key{margin-top:12px;display:grid;gap:4px}
    .ra-info-note{display:flex;gap:9px;align-items:flex-start;margin-top:14px;padding:10px 12px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e6b566) 7%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e6b566) 20%,transparent);color:var(--dsw-alias-label-secondary,#a9afbd);font-size:11.5px;line-height:1.45}
    .ra-info-note svg{flex:none;margin-top:1px;color:var(--dsw-alias-state-warn-primary,#e6b566)}
    .ra-kv{margin:10px 0 0;display:grid;gap:8px}
    .ra-kv>div{display:flex;gap:14px;align-items:baseline;flex-wrap:wrap}
    .ra-kv dt{flex:none;width:170px;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11.5px}
    .ra-kv dd{margin:0;color:var(--dsw-alias-label-secondary,#a9afbd);font-size:11.5px;overflow-wrap:anywhere}
    .ra-ok-text{color:var(--dsw-alias-state-success-primary,#69d193);margin-left:6px}
    .ra-tech-actions{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-top:14px}
    .ra-code-area{margin-top:10px;min-height:90px;box-sizing:border-box;font:11px/1.4 ui-monospace,Consolas,monospace}
    .ra-manual-row{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:9px 0;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08));margin-top:10px}
    .ra-manual-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
    .ra-danger-zone{margin-top:14px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#f08f8f) 22%,transparent);border-radius:10px;padding:12px 14px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f08f8f) 4%,transparent)}
    .ra-danger-title{color:var(--dsw-alias-state-error-primary,#f08f8f);font-size:11.5px;font-weight:600;margin-bottom:5px}
    .ra-danger-row{display:flex;align-items:center;justify-content:space-between;gap:18px;padding:8px 0;flex-wrap:wrap}
    .ra-danger-row+.ra-danger-row{border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
    .ra-danger-row b{display:block;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-danger-row span{display:block;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11.5px;margin-top:1px}
    .ra-wizard{padding-top:4px}
    .ra-wizard-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:18px}
    .ra-wizard-head h2{margin:0 0 4px;font-size:20px;font-weight:650;letter-spacing:-.012em;outline:none}
    .ra-wizard-head p{margin:0;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:12px;max-width:60ch;line-height:1.45}
    .ra-wizard-grid{display:grid;grid-template-columns:204px minmax(0,1fr);gap:30px;align-items:start}
    .ra-wsteps{list-style:none;padding:0;margin:0;display:grid}
    .ra-wstep{position:relative;display:flex;align-items:flex-start;gap:10px;padding:0 0 22px;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:12px}
    .ra-wstep:last-child{padding-bottom:0}
    .ra-wstep::before{content:"";position:absolute;left:10px;top:22px;bottom:2px;width:1px;background:var(--dsw-alias-border-l2,#30333c)}
    .ra-wstep:last-child::before{display:none}
    .ra-wnum{width:21px;height:21px;border-radius:50%;flex:none;display:grid;place-items:center;border:1px solid var(--dsw-alias-border-l2,#30333c);background:var(--dsw-alias-bg-layer-2,#202227);color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums}
    .ra-wstep.active{color:var(--dsw-alias-label-primary,#e7e9ee);font-weight:600}
    .ra-wstep.active .ra-wnum{background:var(--dsw-alias-button-primary-fill,#3d6df2);border-color:var(--dsw-alias-button-primary-fill,#3d6df2);color:var(--dsw-alias-label-primary-foreground,#fff)}
    .ra-wstep.done{color:var(--dsw-alias-label-secondary,#a9afbd)}
    .ra-wstep.done .ra-wnum{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 15%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 30%,transparent);color:var(--dsw-alias-state-success-primary,#69d193)}
    .ra-wstep b{display:block;line-height:21px;font-weight:inherit}
    .ra-wstep small{display:block;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px;margin-top:2px;font-weight:400}
    .ra-wpanel h3{margin:0 0 6px;font-size:17px;font-weight:650;letter-spacing:-.005em;color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-wpanel>p{margin:0 0 13px;color:var(--dsw-alias-label-secondary,#a9afbd);font-size:12.5px;max-width:56ch;line-height:1.45}
    .ra-wactions{display:flex;justify-content:flex-end;align-items:center;flex-wrap:wrap;gap:8px;margin-top:20px}
    .ra-wactions .left{margin-right:auto}
    .ra-path-hint{display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;margin:2px 0 14px;padding:8px 11px;border-radius:9px;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#30333c);font-size:12px;color:var(--dsw-alias-label-secondary,#a9afbd)}
    .ra-path-hint b{color:var(--dsw-alias-label-primary,#e7e9ee);font-weight:600}
    .ra-pair-art{display:flex;align-items:center;justify-content:center;gap:16px;padding:18px;border-radius:12px;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#30333c);margin-bottom:16px}
    .ra-pair-pc{width:128px;padding:12px 10px;border-radius:10px;background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-l2,#30333c);text-align:center;color:var(--dsw-alias-label-secondary,#a9afbd)}
    .ra-pair-pc svg{margin:0 auto 7px;color:var(--dsw-alias-label-secondary,#a9afbd)}
    .ra-pair-pc b{display:block;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-pair-pc span{display:block;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8f96a6);margin-top:1px}
    .ra-pair-arrow{color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:17px}
    .ra-code-card{display:flex;justify-content:center;gap:16px;padding:20px 16px;margin:6px 0 10px;background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d7cff) 9%,var(--dsw-alias-bg-layer-2,#202227));border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d7cff) 30%,transparent);border-radius:12px}
    .ra-code-card span{font:650 34px/1 ui-monospace,Consolas,monospace;letter-spacing:.08em;color:var(--dsw-alias-label-primary,#e7e9ee);padding:4px 8px;border-radius:8px;background:var(--dsw-alias-bg-layer-1,#18191c)}
    .ra-waiting{display:flex;align-items:center;gap:9px;padding:12px 14px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,#30333c);background:var(--dsw-alias-bg-layer-2,#202227);color:var(--dsw-alias-label-secondary,#a9afbd);font-size:12.5px}
    .ra-spinner{width:14px;height:14px;border-radius:50%;border:2px solid color-mix(in srgb,var(--dsw-alias-label-tertiary,#8f96a6) 35%,transparent);border-top-color:var(--dsw-alias-state-business-primary,#4d7cff);animation:ra-spin .8s linear infinite;flex:none}
    @keyframes ra-spin{to{transform:rotate(360deg)}}
    .ra-verify-box{display:flex;align-items:center;gap:11px;padding:12px 13px;border-radius:10px;background:var(--dsw-alias-bg-layer-2,#202227);border:1px solid var(--dsw-alias-border-l2,#30333c)}
    .ra-verify-box .ra-glyph{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d7cff) 14%,transparent);color:var(--dsw-alias-state-business-primary,#6b97f7)}
    .ra-verify-box b{display:block;font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary,#e7e9ee)}
    .ra-verify-box small{display:block;color:var(--dsw-alias-label-tertiary,#8f96a6);font-size:11px;margin-top:1px}
    .ra-success-mark{width:46px;height:46px;border-radius:50%;display:grid;place-items:center;background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 14%,transparent);color:var(--dsw-alias-state-success-primary,#69d193);border:1px solid color-mix(in srgb,var(--dsw-alias-state-success-primary,#69d193) 28%,transparent);margin-bottom:14px}
    .ra-join-targets{display:grid;gap:8px;margin-top:6px}
    .ra-join-target{display:flex;align-items:center;gap:11px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,#30333c);border-radius:10px;background:var(--dsw-alias-bg-layer-2,#202227)}
    @media (max-width:720px){
      .ra-wizard-grid{grid-template-columns:1fr;gap:18px}
      .ra-wsteps{grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
      .ra-wstep{padding-bottom:0;flex-direction:column;gap:5px;font-size:11px}
      .ra-wstep::before{display:none}
      .ra-wstep small{display:none}
      .ra-role-editor{margin-left:0}
      .ra-setup-art{display:none}
    }
    @media (prefers-reduced-motion:reduce){
      .ra-spinner{animation:none}
      .ra-switch,.ra-switch>span{transition:none}
    }
    .ra-ws button:focus-visible,.ra-ws input:focus-visible,.ra-menu button:focus-visible,.ra-remote-panel button:focus-visible,.ra-remote-panel textarea:focus-visible,.ra-remote-panel a:focus-visible,.ra-remote-panel summary:focus-visible,.ra-settings button:focus-visible,.ra-settings input:focus-visible,.ra-settings select:focus-visible,.ra-settings textarea:focus-visible{outline:2px solid var(--dsw-alias-border-focus,#4d7cff);outline-offset:1px}
    .ra-menu{position:fixed;z-index:1000;min-width:180px;padding:4px;border:1px solid var(--dsw-alias-border-l2,#333640);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#202227);box-shadow:0 8px 24px rgba(0,0,0,.35);display:flex;flex-direction:column}
    .ra-menu button{border:0;background:transparent;color:inherit;text-align:left;padding:6px 10px;border-radius:5px;font:inherit;cursor:pointer}
    .ra-menu button:hover,.ra-menu button:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}
    .ra-rename-form{display:flex;gap:2px;align-items:center;flex:1;min-width:0}
    .ra-rename-input{flex:1;min-width:0;background:var(--dsw-alias-bg-layer-1,#18191c);border:1px solid var(--dsw-alias-border-focus,#4d7cff);border-radius:5px;color:inherit;font:inherit;padding:2px 5px}
    .ra-local-ws[draggable=true],.ra-session-row.local[draggable=true]{cursor:grab}
    `;

    // packages/plugin-remote-agents/src/client/remote-session-bridge.ts
    var REMOTE_ID_PREFIX = "ra-";
    var ACTION_CAPABILITIES = {
      create: "create",
      prompt: "prompt",
      rename: "rename",
      fork: "fork",
      stop: "stop",
      archive: "archive",
      unarchive: "unarchive",
      pin: "pin",
      unpin: "unpin",
      reorder: "reorder",
      search: "search",
      updateQueue: "queue",
      resumeQueue: "steerQueue",
      selectModel: "selectModel",
      command: "command",
      attachment: "attachment",
      upload: "upload",
      uploadImage: "uploadImage"
    };
    var NativeEventError = class extends Error {
      name = "NativeEventError";
      code = "invalid-native-event";
    };
    var NATIVE_SURFACE_TYPES = /* @__PURE__ */ new Set([
      "system/message",
      "developer/message",
      "user/message",
      "assistant/message",
      "tool/result"
    ]);
    function safeNonNegativeInteger(value) {
      return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
    }
    function validReplaceOp(value) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
      const op = value;
      return Object.keys(op).length === 3 && op.op === "replace" && safeNonNegativeInteger(op.startSeq) && safeNonNegativeInteger(op.endSeq) && op.startSeq <= op.endSeq;
    }
    function assertNativeEvent(value) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new NativeEventError("session event must be an object");
      }
      const event = value;
      for (const key of Object.keys(event)) {
        if (key !== "type" && key !== "seq" && key !== "time" && key !== "data" && key !== "ignorable" && key !== "surfaceOp" && key !== "sourceEventSeqs") {
          throw new NativeEventError(`session event has unexpected field ${key}`);
        }
      }
      if (typeof event.type !== "string" || !safeNonNegativeInteger(event.seq) || typeof event.time !== "number" || !Number.isSafeInteger(event.time) || !Object.hasOwn(event, "data") || event.data === void 0 || Object.hasOwn(event, "ignorable") && event.ignorable !== true) {
        throw new NativeEventError("session event has an invalid envelope");
      }
      const surface = NATIVE_SURFACE_TYPES.has(event.type);
      if (!surface) {
        if (event.ignorable !== true && (event.surfaceOp !== void 0 || event.sourceEventSeqs !== void 0)) {
          throw new NativeEventError("non-surface session event carries surface metadata");
        }
        return;
      }
      const op = event.surfaceOp;
      if (op !== "append" && !validReplaceOp(op)) {
        throw new NativeEventError("surface session event has an invalid surfaceOp");
      }
      if (op !== "append") {
        const replace = op;
        if (replace.startSeq >= event.seq || replace.endSeq >= event.seq) {
          throw new NativeEventError("surface replacement must reference earlier events");
        }
      }
      const sources = event.sourceEventSeqs;
      if (sources !== void 0) {
        if (event.type === "assistant/message") {
          throw new NativeEventError("assistant/message cannot cite source events");
        }
        if (!Array.isArray(sources) || sources.length === 0) {
          throw new NativeEventError("sourceEventSeqs must be a non-empty array");
        }
        const seen = /* @__PURE__ */ new Set();
        for (const source of sources) {
          if (!safeNonNegativeInteger(source) || source >= event.seq || seen.has(source)) {
            throw new NativeEventError("sourceEventSeqs contains an invalid reference");
          }
          seen.add(source);
        }
      }
    }
    var RemoteProjectionStore = class {
      rows = /* @__PURE__ */ new Map();
      channels = /* @__PURE__ */ new Map();
      anyListeners = /* @__PURE__ */ new Set();
      valuesCache;
      faceOf(key) {
        return this.channel(key).face;
      }
      get(key) {
        return this.rows.get(key)?.value;
      }
      seqOf(key) {
        const row = this.rows.get(key);
        return row?.kind === "sequenced" ? row.seq : void 0;
      }
      values() {
        this.valuesCache ??= Object.freeze(
          Object.fromEntries([...this.rows].map(([key, row]) => [key, row.value]))
        );
        return this.valuesCache;
      }
      subscribeAny(listener) {
        this.anyListeners.add(listener);
        return () => {
          this.anyListeners.delete(listener);
        };
      }
      apply(key, value, seq) {
        const row = this.rows.get(key);
        if (row?.kind === "sequenced" && row.seq !== void 0 && seq <= row.seq) return;
        this.rows.set(key, { kind: "sequenced", value, seq });
        this.changed(key);
      }
      applyCached(values) {
        for (const key of Object.keys(values)) {
          if (this.rows.get(key)?.kind === "sequenced") continue;
          this.rows.set(key, { kind: "cached", value: values[key] });
          this.changed(key);
        }
      }
      seed(baseline) {
        for (const key of [...this.rows.keys()]) {
          if (this.rows.get(key)?.kind === "cached") {
            this.rows.delete(key);
            this.changed(key);
          }
        }
        for (const key of Object.keys(baseline.values)) {
          this.apply(key, baseline.values[key], baseline.asOfSeq);
        }
        for (const [key, row] of [...this.rows]) {
          if (Object.hasOwn(baseline.values, key)) continue;
          if (row.kind === "sequenced" && row.seq !== void 0 && row.seq > baseline.asOfSeq) continue;
          this.rows.delete(key);
          this.changed(key);
        }
      }
      clear() {
        for (const key of [...this.rows.keys()]) {
          this.rows.delete(key);
          this.changed(key);
        }
      }
      changed(key) {
        this.valuesCache = void 0;
        for (const listener of [...this.channels.get(key)?.listeners ?? []]) listener();
        for (const listener of [...this.anyListeners]) listener();
      }
      channel(key) {
        let channel = this.channels.get(key);
        if (channel === void 0) {
          const listeners = /* @__PURE__ */ new Set();
          channel = {
            listeners,
            face: {
              getSnapshot: () => this.rows.get(key)?.value,
              subscribe: (listener) => {
                listeners.add(listener);
                return () => {
                  listeners.delete(listener);
                };
              }
            }
          };
          this.channels.set(key, channel);
        }
        return channel;
      }
    };
    function failure(code, message) {
      return { ok: false, error: { code, message } };
    }
    var RemoteEventSource = class {
      entries = [];
      hasMore = false;
      revision = 0;
      snapshot = {
        entries: [],
        hasMore: false,
        revision: 0,
        change: { kind: "replace", entries: [] }
      };
      listeners = /* @__PURE__ */ new Set();
      getSnapshot = () => this.snapshot;
      subscribe = (listener) => {
        this.listeners.add(listener);
        return () => {
          this.listeners.delete(listener);
        };
      };
      replace(entries, hasMore) {
        this.entries = [...entries];
        this.hasMore = hasMore;
        this.publish({ kind: "replace", entries });
      }
      prepend(entries, hasMore) {
        this.entries = [...entries, ...this.entries];
        this.hasMore = hasMore;
        this.publish({ kind: "prepend", entries });
      }
      append(entries) {
        if (entries.length === 0) return;
        this.entries = [...this.entries, ...entries];
        this.publish({ kind: "append", entries });
      }
      settleAssistant(attemptId, entry) {
        const entries = this.entries.filter((candidate) => {
          if (candidate.type !== "transient") return true;
          const data = candidate.event.data;
          return data?.attemptId !== attemptId;
        });
        if (entry !== void 0) {
          const index = entries.findIndex((candidate) => candidate.event.seq > entry.event.seq);
          if (index < 0) entries.push(entry);
          else entries.splice(index, 0, entry);
        }
        this.entries = entries;
        const snapshot = this.snapshot;
        this.publish(
          {
            kind: "settle-assistant",
            attemptId,
            ...entry === void 0 ? {} : { entry }
          },
          entries,
          snapshot.hasMore
        );
      }
      firstSeq() {
        return this.entries[0]?.event.seq;
      }
      lastSeq() {
        return this.entries.at(-1)?.event.seq;
      }
      publish(change, entries = this.entries, hasMore = this.hasMore) {
        this.revision += 1;
        this.snapshot = {
          entries,
          hasMore,
          revision: this.revision,
          change
        };
        for (const listener of [...this.listeners]) listener();
      }
    };
    function toEntry(event) {
      assertNativeEvent(event);
      return {
        type: "event",
        event: { ...event, time: event.time ?? 0 }
      };
    }
    function normalizePath(path) {
      const trimmed = path.replace(/\\/gu, "/").replace(/\/+$/u, "");
      return (trimmed === "" ? "/" : trimmed).toLowerCase();
    }
    var RemoteSession = class {
      constructor(sessionId, target, bridge) {
        this.bridge = bridge;
        this.sessionId = sessionId;
        this.target = target;
        this.title = target.title ?? target.sessionId;
        const initialProjections = this.bridge.catalogProjections(target);
        if (initialProjections !== void 0) {
          if (initialProjections.kind === "cached") {
            this.projections.applyCached(
              encodeProjectionValues(target.nodeId, initialProjections.values)
            );
          } else {
            this.projections.seed({
              ...initialProjections,
              values: encodeProjectionValues(target.nodeId, initialProjections.values)
            });
          }
        }
        this.snapshot = {
          sessionId,
          pendingSubmissions: [],
          running: false,
          subagent: null,
          removed: false,
          openState: "cold",
          openError: null,
          hasMore: false,
          historyWasPartial: false,
          loadingOlder: false,
          historyLoadStatus: "idle",
          promptError: null,
          blank: false,
          lastAgentError: null,
          promptAttempted: false,
          awaitingFirstTurn: false,
          ...this.bridge.catalogCwd(target) === void 0 ? {} : { cwd: this.bridge.catalogCwd(target) }
        };
      }
      bridge;
      sessionId;
      eventSource = new RemoteEventSource();
      projections = new RemoteProjectionStore();
      listeners = /* @__PURE__ */ new Set();
      submissions = /* @__PURE__ */ new Map();
      snapshot;
      target;
      title;
      openPromise = null;
      pollTimer;
      polling = false;
      disposed = false;
      loadedOnce = false;
      pendingConsume = false;
      pendingOlder = null;
      olderInFlight = null;
      cursor = 0;
      getSnapshot = () => this.snapshot;
      subscribe = (listener) => {
        this.listeners.add(listener);
        return () => {
          this.listeners.delete(listener);
        };
      };
      workingDirectory() {
        return this.snapshot.cwd;
      }
      executionWorkingDirectory() {
        return this.snapshot.cwd;
      }
      applyHostProjections(baseline) {
        const values = encodeProjectionValues(this.target.nodeId, baseline.values);
        if (baseline.kind === "cached") this.projections.applyCached(values);
        else this.projections.seed({ ...baseline, values });
        const projectedTitle = this.projections.get("title");
        if (typeof projectedTitle === "string" && projectedTitle.trim() !== "") {
          this.title = projectedTitle;
          this.bridge.updateActiveRow(this.sessionId, {
            title: projectedTitle,
            projectionValues: this.projections.values()
          });
        }
      }
      bindScope(_ctx) {
      }
      unbindScope() {
      }
      handleDirectory(cwd) {
        if (cwd !== void 0 && cwd !== this.snapshot.cwd) this.publish({ cwd });
      }
      markOffline() {
        if (this.snapshot.running) this.publish({ running: false });
      }
      bufferOlder() {
      }
      disconnect() {
        this.stopPolling();
        if (this.snapshot.openState === "open") this.publish({ openState: "cold" });
      }
      dispose() {
        this.disposed = true;
        this.stopPolling();
        for (const record of this.submissions.values()) {
          if (!record.accepted) record.onRetire?.({ reason: "failed" });
        }
        this.submissions.clear();
      }
      open() {
        if (this.openStateIsOpen() || this.disposed) return Promise.resolve();
        if (this.openPromise !== null) return this.openPromise;
        const promise = this.loadInitial().finally(() => {
          if (this.openPromise === promise) this.openPromise = null;
        });
        this.openPromise = promise;
        return promise;
      }
      openStateIsOpen() {
        return this.snapshot.openState === "open";
      }
      async loadInitial() {
        this.publish({ openState: "loading", openError: null });
        const afterSeq = this.loadedOnce ? this.cursor : void 0;
        try {
          const result = await fetchSession(
            this.target.nodeId,
            this.target.sessionId,
            afterSeq,
            this.address()
          );
          if (this.disposed) return;
          this.applyResult(result, afterSeq !== void 0, true);
          this.publish({ openState: "open", openError: null });
          this.loadedOnce = true;
          this.startPolling();
        } catch (error) {
          if (this.disposed) return;
          const failure2 = error;
          this.publish({
            openState: "error",
            openError: {
              code: typeof failure2.code === "string" ? failure2.code : "network",
              message: typeof failure2.message === "string" ? failure2.message : "remote session failed to load"
            }
          });
        }
      }
      applyResult(result, incremental, first) {
        const incoming = result.history;
        const entries = incoming.map(toEntry);
        const hasMore = result.hasOlder === true || result.reset === true && result.truncated === true;
        if (incremental && !result.reset) {
          const fresh = entries.filter((entry) => entry.event.seq > this.cursor);
          if (fresh.length > 0) {
            this.eventSource.append(fresh);
            this.cursor = Math.max(this.cursor, ...fresh.map((entry) => entry.event.seq));
          }
        } else {
          this.pendingOlder = null;
          this.pendingConsume = false;
          this.eventSource.replace(
            entries,
            first || result.reset ? hasMore : this.eventSource.getSnapshot().hasMore
          );
          this.cursor = incoming.at(-1)?.seq ?? result.cursor ?? 0;
        }
        if (result.projections !== void 0) {
          this.projections.seed({
            ...result.projections,
            values: encodeProjectionValues(this.target.nodeId, result.projections.values)
          });
        }
        const projectedTitle = this.projections.get("title");
        const title = typeof projectedTitle === "string" && projectedTitle.trim() !== "" ? projectedTitle : result.title || this.title;
        this.title = title;
        const metadata = this.projections.get("sessionListMetadata");
        const blank = metadata?.blank === true;
        const projectionValues = this.projections.values();
        this.observeSubmissions(entries, projectionValues);
        this.bridge.capturePendingInteractions(this.target, result.pendingInteractions ?? []);
        this.publish({
          running: result.session?.running === true,
          ...result.session?.cwd === void 0 ? {} : { cwd: result.session.cwd },
          ...first || result.reset ? { hasMore } : {},
          ...result.projections === void 0 ? {} : { blank }
        });
        this.bridge.updateActiveRow(this.sessionId, {
          title,
          ...result.session?.cwd === void 0 ? {} : { cwd: result.session.cwd },
          running: result.session?.running === true,
          ...result.session?.updatedAt === void 0 ? {} : { updatedAt: result.session.updatedAt },
          projectionValues,
          ...metadata === void 0 ? {} : { blank }
        });
      }
      publish(patch) {
        this.snapshot = { ...this.snapshot, ...patch, sessionId: this.sessionId };
        for (const listener of [...this.listeners]) listener();
      }
      address() {
        return {
          ...this.target.clusterId === void 0 ? {} : { clusterId: this.target.clusterId },
          ...this.target.profileId === void 0 ? {} : { profileId: this.target.profileId },
          ...this.target.instanceId === void 0 ? {} : { instanceId: this.target.instanceId }
        };
      }
      startPolling() {
        if (this.polling || this.disposed) return;
        this.polling = true;
        this.schedulePoll(700);
      }
      stopPolling() {
        this.polling = false;
        if (this.pollTimer !== void 0) {
          clearTimeout(this.pollTimer);
          this.pollTimer = void 0;
        }
      }
      schedulePoll(delay) {
        if (!this.polling || this.disposed) return;
        if (this.pollTimer !== void 0) clearTimeout(this.pollTimer);
        this.pollTimer = setTimeout(() => {
          this.pollTimer = void 0;
          void this.pollNow();
        }, delay);
      }
      async pollNow(immediate = false) {
        if (!this.polling || this.disposed) {
          if (immediate) void this.refreshOnce();
          return;
        }
        if (this.pollTimer !== void 0) {
          clearTimeout(this.pollTimer);
          this.pollTimer = void 0;
        }
        await this.refreshOnce();
        if (this.polling && !this.disposed) this.schedulePoll(1e3);
      }
      async refreshOnce() {
        if (this.disposed) return;
        try {
          for (let hop = 0; hop < 5; hop += 1) {
            const result = await fetchSession(
              this.target.nodeId,
              this.target.sessionId,
              this.cursor,
              this.address()
            );
            if (this.disposed) return;
            this.applyResult(result, true, false);
            if (result.truncated !== true) break;
          }
        } catch {
        }
      }
      async loadOlder(options) {
        if (this.olderInFlight !== null) return this.olderInFlight;
        if (!this.snapshot.hasMore || this.snapshot.loadingOlder) return;
        const beforeSeq = this.eventSource.firstSeq();
        if (beforeSeq === void 0) return;
        this.publish({ loadingOlder: true, historyLoadStatus: "loading" });
        const run = (async () => {
          try {
            const result = await fetchSession(
              this.target.nodeId,
              this.target.sessionId,
              void 0,
              this.address(),
              beforeSeq
            );
            if (this.disposed) return;
            if (this.eventSource.firstSeq() !== beforeSeq) {
              this.publish({ historyLoadStatus: "error" });
              return;
            }
            const older = result.history.filter((event) => event.seq < beforeSeq).map(toEntry);
            const hasMore = result.hasOlder === true || result.truncated === true;
            if (options?.deferConsumption === true) {
              this.pendingOlder = { entries: older, hasMore, beforeSeq };
              this.publish({ hasMore, historyLoadStatus: "pendingConsumption" });
            } else {
              this.pendingOlder = null;
              this.publishOlderPage(older, hasMore);
              this.pendingConsume = true;
              this.publish({ hasMore, historyLoadStatus: "idle" });
            }
          } catch {
            if (!this.disposed) this.publish({ historyLoadStatus: "error" });
          } finally {
            if (!this.disposed) this.publish({ loadingOlder: false });
          }
        })();
        this.olderInFlight = run;
        try {
          await run;
        } finally {
          if (this.olderInFlight === run) this.olderInFlight = null;
        }
      }
      consumeOlder() {
        const pending = this.pendingOlder;
        if (pending === null) {
          if (!this.pendingConsume) return false;
          this.pendingConsume = false;
          if (this.snapshot.historyLoadStatus === "pendingConsumption") {
            this.publish({ historyLoadStatus: "idle" });
          }
          return true;
        }
        this.pendingOlder = null;
        if (this.eventSource.firstSeq() !== pending.beforeSeq) {
          this.publish({ historyLoadStatus: "error" });
          return false;
        }
        this.publishOlderPage(pending.entries, pending.hasMore);
        this.publish({ hasMore: pending.hasMore, historyLoadStatus: "idle" });
        return true;
      }
      publishOlderPage(entries, hasMore) {
        if (entries.length > 0) this.eventSource.prepend(entries, hasMore);
        else this.eventSource.replace(this.eventSource.getSnapshot().entries, hasMore);
      }
      async loadThrough(seq) {
        for (let page = 0; page < 50; page += 1) {
          this.consumeOlder();
          const first = this.eventSource.firstSeq();
          if (first === void 0 || first <= seq || !this.snapshot.hasMore) return;
          await this.loadOlder();
        }
      }
      beginSubmission(input) {
        const requestId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `ra-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const placement = this.snapshot.running ? input.mode === "steer" ? "steering" : "queued" : "transcript";
        const record = {
          requestId,
          placement,
          time: Date.now(),
          text: input.text,
          attachments: input.attachments,
          accepted: false,
          ...input.onAccept === void 0 ? {} : { onAccept: input.onAccept },
          ...input.onRetire === void 0 ? {} : { onRetire: input.onRetire }
        };
        this.submissions.set(requestId, record);
        return {
          requestId,
          abandon: () => {
            this.retireSubmission(requestId, false);
          }
        };
      }
      retireSubmission(requestId, observed) {
        const record = this.submissions.get(requestId);
        if (record === void 0) return;
        this.submissions.delete(requestId);
        this.publish({
          pendingSubmissions: this.snapshot.pendingSubmissions.filter(
            (item) => item.requestId !== requestId
          )
        });
        record.onRetire?.(observed ? { reason: "observed", attachments: [] } : { reason: "failed" });
      }
      acceptSubmission(record) {
        if (record.accepted) return;
        record.accepted = true;
        const pending = {
          requestId: record.requestId,
          placement: record.placement,
          time: record.time,
          text: record.text,
          attachments: record.attachments
        };
        this.publish({
          pendingSubmissions: [...this.snapshot.pendingSubmissions, pending]
        });
        record.onAccept?.();
      }
      observeSubmissions(entries, projectionValues) {
        if (this.submissions.size === 0) return;
        for (const [requestId, record] of [...this.submissions]) {
          if (!record.accepted) continue;
          let observed = false;
          for (const entry of entries) {
            const event = entry.event;
            if (event.type === "user/message") {
              const data = event.data;
              if (data?.source?.rpcId === requestId) {
                observed = true;
                break;
              }
            }
            if (event.type === "agent/inbox/spliced" && record.placement !== "transcript") {
              const data = event.data;
              if (data?.inserted?.some((item) => item.source?.rpcId === requestId) === true) {
                observed = true;
                break;
              }
            }
          }
          if (!observed && record.placement !== "transcript") {
            const inbox = projectionValues.inbox;
            observed = inbox !== void 0 && Object.values(inbox).some(
              (items) => Array.isArray(items) ? items.some((item) => item.source?.rpcId === requestId) : false
            );
          }
          if (observed) this.retireSubmission(requestId, true);
        }
      }
      async prompt(content, mode, signal, requestId) {
        const text = content.flatMap((part) => {
          if (typeof part !== "object" || part === null) return [];
          const record2 = part;
          return record2.type === "text" && typeof record2.text === "string" ? [record2.text] : [];
        }).join("\n");
        const id = requestId ?? (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `ra-${Date.now()}`);
        const plainTextOnly = content.every(
          (part) => typeof part === "object" && part !== null && part.type === "text"
        );
        if (content.length > 0 && plainTextOnly && text.trim() === "") {
          return failure("empty-prompt", this.bridge.translate("Prompt text is required"));
        }
        const unavailable = this.bridge.capabilityRefusal(this.target.nodeId, {
          action: "prompt",
          mode
        });
        if (unavailable !== void 0) {
          this.publish({ promptError: { op: "send", error: unavailable } });
          return failure(unavailable.code, unavailable.message);
        }
        let response;
        if (plainTextOnly && mode === "queue") {
          try {
            const outcome = await promptSession(
              this.target.nodeId,
              this.target.sessionId,
              text,
              id,
              this.address()
            );
            response = outcome.outcome === "accepted" ? { ok: true, result: void 0 } : {
              ok: false,
              error: {
                code: outcome.code ?? (outcome.outcome === "refused" ? "prompt-refused" : "delivery-unknown"),
                message: outcome.message ?? `prompt ${outcome.outcome}`
              }
            };
          } catch (error) {
            const cause = error;
            response = {
              ok: false,
              error: {
                code: typeof cause.code === "string" ? cause.code : "delivery-unknown",
                message: typeof cause.message === "string" ? cause.message : "prompt failed"
              }
            };
          }
        } else {
          response = await this.act({ action: "prompt", text, content, mode, requestId: id }, signal);
        }
        if (!response.ok) {
          this.publish({ promptError: { op: "send", error: response.error } });
          this.retireSubmission(id, false);
          return failure(response.error.code, response.error.message);
        }
        const record = this.submissions.get(id);
        if (record !== void 0) this.acceptSubmission(record);
        this.publish({ running: true, promptAttempted: true, blank: false, promptError: null });
        return { ok: true, value: { accepted: true } };
      }
      async cancel() {
        const response = await this.act({ action: "stop" });
        if (!response.ok) {
          this.publish({ promptError: { op: "stop", error: response.error } });
          return { ok: false, error: response.error };
        }
        this.publish({ running: false });
        void this.pollNow(true);
        return { ok: true, value: { accepted: true } };
      }
      async act(body, signal) {
        const payload = { sessionId: this.target.sessionId, ...body };
        const unavailable = this.bridge.capabilityRefusal(this.target.nodeId, payload);
        if (unavailable !== void 0) return { ok: false, error: unavailable };
        const { requestId, signature } = this.bridge.requestIdFor(this.target.nodeId, payload);
        try {
          const outcome = await sessionAction(
            this.target.nodeId,
            { ...payload, requestId },
            this.address(),
            signal
          );
          if (outcome.outcome !== "accepted") {
            this.bridge.trackActionOutcome(signature, requestId, outcome.outcome === "unknown");
            return {
              ok: false,
              error: {
                code: outcome.code ?? (outcome.outcome === "refused" ? "remote-action-refused" : "delivery-unknown"),
                message: outcome.message ?? `remote action ${outcome.outcome}`
              }
            };
          }
          this.bridge.trackActionOutcome(signature, requestId, false);
          return { ok: true, result: outcome.result };
        } catch (error) {
          const cause = error;
          const code = typeof cause.code === "string" ? cause.code : cause.name === "AbortError" ? "aborted" : "delivery-unknown";
          const message = typeof cause.message === "string" ? cause.message : "remote action failed";
          this.bridge.trackActionOutcome(signature, requestId, !DEFINITE_ACTION_CODES.has(code));
          return { ok: false, error: { code, message } };
        }
      }
      async updateQueue(itemId, action) {
        const response = await this.act({ action: "updateQueue", itemId, queueAction: action });
        if (!response.ok) return failure(response.error.code, response.error.message);
        return { ok: true, value: { accepted: true } };
      }
      async resumeQueue() {
        const response = await this.act({ action: "resumeQueue" });
        if (!response.ok) return failure(response.error.code, response.error.message);
        return { ok: true, value: { accepted: true } };
      }
      async rename(title) {
        const response = await this.act({ action: "rename", title });
        if (!response.ok) return failure(response.error.code, response.error.message);
        const result = response.result;
        const acceptedTitle = typeof result?.title === "string" ? result.title : title;
        const seq = typeof result?.seq === "number" ? result.seq : 0;
        this.title = acceptedTitle;
        this.bridge.updateActiveRow(this.sessionId, { title: acceptedTitle });
        return { ok: true, value: { title: acceptedTitle, seq } };
      }
      async command(line) {
        const response = await this.act({ action: "command", line });
        if (!response.ok) return failure(response.error.code, response.error.message);
        const result = response.result;
        return {
          ok: true,
          value: { matched: typeof result?.matched === "boolean" ? result.matched : true }
        };
      }
      async readAttachment(attachment) {
        const response = await this.act({ action: "attachment", attachment });
        if (!response.ok) return failure(response.error.code, response.error.message);
        const result = response.result;
        if (typeof result?.data !== "string") {
          return failure("invalid-response", "attachment response has no data");
        }
        try {
          const binary = atob(result.data);
          const data = new Uint8Array(binary.length);
          for (let index = 0; index < binary.length; index += 1) data[index] = binary.charCodeAt(index);
          return { ok: true, value: { attachment: result.attachment ?? attachment, data } };
        } catch {
          return failure("invalid-response", "attachment data is not valid base64");
        }
      }
    };
    var REMOTE_EVENT_NOT_HANDLED = /* @__PURE__ */ Symbol("remote-agents.remote-event-not-handled");
    function encodeTarget(target) {
      const payload = JSON.stringify([target.nodeId, target.sessionId]);
      const encoded = btoa(payload).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/u, "");
      return `${REMOTE_ID_PREFIX}${encoded}`;
    }
    function decodeTarget(id) {
      if (!id.startsWith(REMOTE_ID_PREFIX)) return null;
      try {
        let encoded = id.slice(REMOTE_ID_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
        while (encoded.length % 4 !== 0) encoded += "=";
        const parsed = JSON.parse(atob(encoded));
        if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" && typeof parsed[1] === "string" && parsed[0] !== "" && parsed[1] !== "") {
          return { nodeId: parsed[0], sessionId: parsed[1] };
        }
      } catch {
        return null;
      }
      return null;
    }
    function encodeRemoteSessionId(target) {
      return encodeTarget(target);
    }
    function decodeRemoteSessionId(id) {
      return decodeTarget(id);
    }
    var REMOTE_WORKSPACE_PREFIX = "rw-";
    var REMOTE_ENVIRONMENT_PREFIX = "re-";
    function bytesToBase64(bytes) {
      let binary = "";
      const chunk = 32768;
      for (let offset = 0; offset < bytes.length; offset += chunk) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
      }
      return btoa(binary);
    }
    function canonicalActionValue(value) {
      if (Array.isArray(value)) return value.map((item) => canonicalActionValue(item));
      if (typeof value === "object" && value !== null) {
        return Object.fromEntries(
          Object.entries(value).filter(([, entry]) => entry !== void 0).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => [key, canonicalActionValue(entry)])
        );
      }
      return value;
    }
    function actionSignature(nodeId, body) {
      const { requestId: _requestId, ...rest } = body;
      return `${nodeId}\0${JSON.stringify(canonicalActionValue(rest))}`;
    }
    var DEFINITE_ACTION_CODES = /* @__PURE__ */ new Set([
      "invalid-request",
      "forbidden",
      "not-trusted",
      "node-revoked",
      "node-offline",
      "owner-proof-required",
      "invalid-proof",
      "interaction-not-found",
      "interaction-closed",
      "request-id-conflict",
      "unconfigured",
      "address-mismatch",
      "payload-too-large",
      "workspace/remote-workspace-readonly"
    ]);
    async function uploadBytesOf(data) {
      if (data instanceof Uint8Array) return data;
      if (typeof data !== "object" || data === null) return null;
      const candidate = data;
      if (typeof candidate.arrayBuffer === "function") {
        return new Uint8Array(await candidate.arrayBuffer());
      }
      const chunks = [];
      if (typeof candidate.getReader === "function") {
        const reader = candidate.getReader();
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          if (next.value instanceof Uint8Array) chunks.push(next.value);
        }
      } else if (typeof candidate[Symbol.asyncIterator] === "function") {
        for await (const chunk of data) {
          if (chunk instanceof Uint8Array) chunks.push(chunk);
        }
      } else {
        return null;
      }
      const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bytes;
    }
    function encodeComposite(prefix, nodeId, value) {
      const encoded = btoa(JSON.stringify([nodeId, value])).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/u, "");
      return `${prefix}${encoded}`;
    }
    function decodeComposite(prefix, id) {
      if (!id.startsWith(prefix)) return null;
      try {
        let encoded = id.slice(prefix.length).replace(/-/g, "+").replace(/_/g, "/");
        while (encoded.length % 4 !== 0) encoded += "=";
        const parsed = JSON.parse(atob(encoded));
        if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" && typeof parsed[1] === "string" && parsed[0] !== "" && parsed[1] !== "") {
          return { nodeId: parsed[0], value: parsed[1] };
        }
      } catch {
        return null;
      }
      return null;
    }
    function encodeWorkspace(nodeId, workspaceId) {
      return encodeComposite(REMOTE_WORKSPACE_PREFIX, nodeId, workspaceId);
    }
    function decodeWorkspace(id) {
      const decoded = decodeComposite(REMOTE_WORKSPACE_PREFIX, id);
      return decoded === null ? null : { nodeId: decoded.nodeId, workspaceId: decoded.value };
    }
    function encodeEnvironment(nodeId, environmentId) {
      return encodeComposite(REMOTE_ENVIRONMENT_PREFIX, nodeId, environmentId);
    }
    function decodeEnvironment(id) {
      const decoded = decodeComposite(REMOTE_ENVIRONMENT_PREFIX, id);
      return decoded === null ? null : { nodeId: decoded.nodeId, environmentId: decoded.value };
    }
    var RemoteSessionBridge = class {
      constructor(nativeSessions, host, scope, translate = (key, params) => params === void 0 ? key : key.replace(
        /\{(\w+)\}/g,
        (match, name2) => name2 in params ? String(params[name2]) : match
      )) {
        this.host = host;
        this.scope = scope;
        this.translate = translate;
        const sessions = nativeSessions;
        if (sessions === void 0 || sessions === null || sessions.list === void 0 || typeof sessions.list.set !== "function" || sessions.manager === void 0 || typeof sessions.manager.get !== "function" || typeof sessions.manager.resolveTarget !== "function" || typeof sessions.manager.drop !== "function") {
          throw new Error("native sessions service shape is not supported");
        }
        this.native = sessions;
        this.store = sessions.list;
        this.localBase = this.stripRemote(this.store.getSnapshot());
        this.originalSet = this.store.set.bind(this.store);
        this.rawSet = (snapshot) => {
          this.originalSet(snapshot);
        };
        this.store.set = (next) => {
          this.localBase = this.stripRemote(next);
          this.rawSet(this.mergeList());
        };
        this.uninstall.push(() => {
          this.store.set = this.originalSet;
          this.rawSet(this.localBase);
        });
        const manager = sessions.manager;
        const originalResolve = manager.resolveTarget.bind(manager);
        manager.resolveTarget = (target) => {
          if (typeof target === "string" && decodeTarget(target) !== null) {
            this.seedRow(target);
            return target;
          }
          return originalResolve(target);
        };
        this.uninstall.push(() => {
          manager.resolveTarget = originalResolve;
        });
        const originalGet = manager.get.bind(manager);
        manager.get = (id) => {
          if (decodeTarget(id) !== null) return this.ensureSession(id);
          return originalGet(id);
        };
        this.uninstall.push(() => {
          manager.get = originalGet;
        });
        const originalDrop = manager.drop.bind(manager);
        manager.drop = (id, expected) => {
          if (decodeTarget(id) !== null && this.sessions.get(id) === expected) {
            ;
            expected.dispose();
            this.sessions.delete(id);
            this.active.set(null);
            return Promise.resolve();
          }
          return originalDrop(id, expected);
        };
        this.uninstall.push(() => {
          manager.drop = originalDrop;
        });
        const sessionsRecord = sessions;
        const originalRetain = typeof sessionsRecord.retain === "function" ? sessionsRecord.retain.bind(sessions) : void 0;
        const retainDescriptor = Object.getOwnPropertyDescriptor(sessionsRecord, "retain");
        if (originalRetain !== void 0) {
          const wrappedRetain = (target, options) => {
            if (typeof options === "object" && options !== null && options.source === "mainView") {
              if (typeof target === "string") {
                const decoded = decodeTarget(target);
                if (decoded !== null) {
                  this.markActive(
                    this.resolveTarget(target) ?? {
                      nodeId: decoded.nodeId,
                      sessionId: decoded.sessionId
                    }
                  );
                } else if (this.active.getSnapshot() !== null) {
                  this.markActive(null);
                }
              } else if (this.active.getSnapshot() !== null) {
                this.markActive(null);
              }
            }
            return originalRetain(target, options);
          };
          try {
            Object.defineProperty(sessionsRecord, "retain", {
              configurable: true,
              enumerable: true,
              writable: true,
              value: wrappedRetain
            });
            this.uninstall.push(() => {
              if (retainDescriptor === void 0) Reflect.deleteProperty(sessionsRecord, "retain");
              else Object.defineProperty(sessionsRecord, "retain", retainDescriptor);
            });
          } catch {
          }
        }
        const originalRefreshProjections = manager.refreshProjections?.bind(manager);
        if (typeof manager.refreshProjections === "function" && originalRefreshProjections !== void 0) {
          manager.refreshProjections = (id) => {
            if (decodeTarget(id) !== null) return Promise.resolve();
            return originalRefreshProjections(id);
          };
          this.uninstall.push(() => {
            manager.refreshProjections = originalRefreshProjections;
          });
        }
        this.offCatalog = this.host.catalog.subscribe(() => {
          this.refreshRowsFromCatalog();
          this.invalidateWorkspaceCache();
          this.notifyWorkspaces();
          this.syncOfflineBlocks();
        });
        this.refreshRowsFromCatalog();
        this.syncNativeAdapters();
        this.adapterTimer = setInterval(() => {
          this.syncNativeAdapters();
        }, 1e3);
        this.adapterTimer.unref?.();
      }
      host;
      scope;
      translate;
      active = new Store(null);
      sessions = /* @__PURE__ */ new Map();
      targets = /* @__PURE__ */ new Map();
      rows = /* @__PURE__ */ new Map();
      native;
      store;
      rawSet;
      localBase;
      originalSet;
      uninstall = [];
      offCatalog;
      wrappedNamespaceFlags = /* @__PURE__ */ new Set();
      workspaceListeners = /* @__PURE__ */ new Set();
      blockedOffline = /* @__PURE__ */ new Set();
      fileUploadWrapped = false;
      remoteAccessWrapped = false;
      composerBlocks;
      archivedOverrides = /* @__PURE__ */ new Map();
      pinnedOverrides = /* @__PURE__ */ new Map();
      pendingInteractions = /* @__PURE__ */ new Map();
      remoteEventListeners = /* @__PURE__ */ new Map();
      interactionPresentations = /* @__PURE__ */ new Map();
      suppressedInteractions = /* @__PURE__ */ new Set();
      remoteEventsWrapped = false;
      unknownRequestIds = /* @__PURE__ */ new Map();
      workspacesWrapped = false;
      lastWorkspaceView;
      lastEnvironmentView;
      wrappedWorkspacesService;
      adapterTimer;
      adapterUndo = [];
      get available() {
        return true;
      }
      /** Open a remote session through the stock ui-workspace navigation path. */
      openTarget(target) {
        const id = encodeTarget(target);
        this.targets.set(id, target);
        this.rows.set(id, {
          target,
          title: target.title ?? target.sessionId,
          running: false
        });
        this.seedRow(id);
        return id;
      }
      isRemoteSessionId(id) {
        return decodeTarget(id) !== null;
      }
      targetOf(id) {
        return this.resolveTarget(id);
      }
      catalogCwd(target) {
        const row = this.findCatalogSession(target.nodeId, target.sessionId);
        return row?.cwd;
      }
      catalogProjections(target) {
        const hints = this.findCatalogSession(target.nodeId, target.sessionId)?.projections;
        if (hints === void 0) return void 0;
        return {
          kind: hints.kind,
          asOfSeq: hints.asOfSeq,
          values: encodeProjectionValues(target.nodeId, hints.values)
        };
      }
      updateActiveRow(id, patch) {
        const row = this.rows.get(id);
        if (row === void 0) return;
        const next = {
          ...row,
          ...patch.title === void 0 ? {} : { title: patch.title },
          ...patch.cwd === void 0 ? {} : { cwd: patch.cwd },
          ...patch.running === void 0 ? {} : { running: patch.running },
          ...patch.updatedAt === void 0 ? {} : { updatedAt: patch.updatedAt },
          ...patch.blank === void 0 ? {} : { blank: patch.blank },
          ...patch.projectionValues === void 0 ? {} : { projectionValues: patch.projectionValues }
        };
        if (next.title === row.title && next.cwd === row.cwd && next.running === row.running && next.updatedAt === row.updatedAt && next.blank === row.blank && JSON.stringify(next.projectionValues) === JSON.stringify(row.projectionValues)) {
          return;
        }
        this.rows.set(id, next);
        this.publishList();
      }
      seedRow(id) {
        const target = this.resolveTarget(id);
        if (target === null) return;
        this.targets.set(id, target);
        const catalogSession = this.findCatalogSession(target.nodeId, target.sessionId);
        const existing = this.rows.get(id);
        const title = existing?.title !== void 0 && existing.title !== target.sessionId ? existing.title : catalogSession?.title ?? target.title ?? target.sessionId;
        this.rows.set(id, {
          target,
          title,
          running: catalogSession?.running ?? existing?.running ?? false,
          ...(catalogSession?.workspaceId === void 0 ? existing?.workspaceId : encodeWorkspace(target.nodeId, catalogSession.workspaceId)) === void 0 ? {} : {
            workspaceId: catalogSession?.workspaceId === void 0 ? existing?.workspaceId : encodeWorkspace(target.nodeId, catalogSession.workspaceId)
          },
          ...(catalogSession?.parentSessionId === void 0 ? existing?.parentSessionId : encodeTarget({ nodeId: target.nodeId, sessionId: catalogSession.parentSessionId })) === void 0 ? {} : {
            parentSessionId: catalogSession?.parentSessionId === void 0 ? existing?.parentSessionId : encodeTarget({
              nodeId: target.nodeId,
              sessionId: catalogSession.parentSessionId
            })
          },
          ...catalogSession === void 0 ? existing?.archived === void 0 ? {} : { archived: existing.archived } : { archived: this.archivedOverrides.get(id) ?? catalogSession.archived },
          ...catalogSession === void 0 ? existing?.attention === void 0 ? {} : { attention: existing.attention } : { attention: catalogSession.attention },
          ...(catalogSession?.role ?? existing?.role) === void 0 ? {} : { role: catalogSession?.role ?? existing?.role },
          ...(catalogSession?.projections === void 0 ? existing?.projectionValues : encodeProjectionValues(target.nodeId, catalogSession.projections.values)) === void 0 ? {} : {
            projectionValues: catalogSession?.projections === void 0 ? existing?.projectionValues : encodeProjectionValues(target.nodeId, catalogSession.projections.values)
          },
          ...typeof catalogSession?.projections?.values.sessionListMetadata === "object" && catalogSession.projections.values.sessionListMetadata !== null && "blank" in catalogSession.projections.values.sessionListMetadata ? {
            blank: catalogSession.projections.values.sessionListMetadata.blank === true
          } : existing?.blank === void 0 ? {} : { blank: existing.blank },
          ...(catalogSession?.cwd ?? existing?.cwd) === void 0 ? {} : { cwd: catalogSession?.cwd ?? existing?.cwd },
          ...(catalogSession?.updatedAt ?? existing?.updatedAt) === void 0 ? {} : { updatedAt: catalogSession?.updatedAt ?? existing?.updatedAt }
        });
        this.publishList();
      }
      refreshRowsFromCatalog() {
        let changed = false;
        const snapshot = this.host.catalog.getSnapshot();
        const catalogs = [
          ...snapshot.local === void 0 ? [] : [snapshot.local],
          ...snapshot.peers.flatMap((peer) => peer.catalog === void 0 ? [] : [peer.catalog])
        ];
        for (const catalog of catalogs) {
          if (catalog.nodeId === this.host.state.getSnapshot().localNodeId) continue;
          for (const row of [...catalog.sessions, ...catalog.subagents]) {
            const id = encodeTarget({ nodeId: catalog.nodeId, sessionId: row.sessionId });
            const target = targetFromSession(row, catalog);
            const existing = this.rows.get(id);
            if (existing === void 0) changed = true;
            this.targets.set(id, target);
            const projectionValues = row.projections === void 0 ? existing?.projectionValues : encodeProjectionValues(catalog.nodeId, row.projections.values);
            const metadata = projectionValues?.sessionListMetadata;
            const blank = row.blank === true || metadata?.blank === true ? true : row.blank === false || metadata?.blank === false ? false : existing?.blank;
            this.rows.set(id, {
              ...existing ?? {},
              target,
              title: row.title || existing?.title || row.sessionId,
              running: row.running,
              ...blank === void 0 ? {} : { blank },
              ...(row.cwd ?? existing?.cwd) === void 0 ? {} : { cwd: row.cwd ?? existing?.cwd },
              ...(row.updatedAt ?? existing?.updatedAt) === void 0 ? {} : { updatedAt: row.updatedAt ?? existing?.updatedAt },
              ...row.workspaceId === void 0 ? {} : {
                workspaceId: encodeWorkspace(catalog.nodeId, row.workspaceId)
              },
              ...row.parentSessionId === void 0 ? {} : {
                parentSessionId: encodeTarget({
                  nodeId: catalog.nodeId,
                  sessionId: row.parentSessionId
                })
              },
              archived: this.archivedOverrides.get(id) ?? row.archived,
              attention: row.attention,
              ...row.role === void 0 ? {} : { role: row.role },
              ...projectionValues === void 0 ? {} : { projectionValues }
            });
          }
        }
        for (const [id, row] of this.rows) {
          const target = this.resolveTarget(id);
          if (target === null) continue;
          const catalogSession = this.findCatalogSession(target.nodeId, target.sessionId);
          if (catalogSession === void 0) continue;
          const nextTitle = catalogSession.title || row.title;
          const nextRunning = catalogSession.running;
          const nextCwd = catalogSession.cwd ?? row.cwd;
          const nextUpdated = catalogSession.updatedAt ?? row.updatedAt;
          const catalogProjectionValues = catalogSession.projections === void 0 ? void 0 : encodeProjectionValues(target.nodeId, catalogSession.projections.values);
          const nextProjectionValues = catalogProjectionValues ?? row.projectionValues;
          const metadata = catalogProjectionValues?.sessionListMetadata;
          const nextBlank = catalogSession.blank === void 0 && metadata === void 0 ? row.blank : catalogSession.blank === true || metadata?.blank === true;
          if (nextTitle !== row.title || nextRunning !== row.running || nextCwd !== row.cwd || nextUpdated !== row.updatedAt || nextBlank !== row.blank || JSON.stringify(nextProjectionValues) !== JSON.stringify(row.projectionValues)) {
            this.rows.set(id, {
              ...row,
              target: { ...target, title: nextTitle },
              title: nextTitle,
              running: nextRunning,
              ...nextCwd === void 0 ? {} : { cwd: nextCwd },
              ...nextUpdated === void 0 ? {} : { updatedAt: nextUpdated },
              ...nextBlank === void 0 ? {} : { blank: nextBlank },
              ...nextProjectionValues === void 0 ? {} : { projectionValues: nextProjectionValues }
            });
            changed = true;
          }
          const session = this.sessions.get(id);
          if (session !== void 0) {
            session.handleDirectory(nextCwd);
            if (catalogSession.projections !== void 0) {
              session.applyHostProjections(catalogSession.projections);
            }
          }
        }
        if (changed) this.publishList();
      }
      findCatalogSession(nodeId, sessionId) {
        const snapshot = this.host.catalog.getSnapshot();
        const catalogs = [
          snapshot.local,
          ...snapshot.peers.map((peer) => peer.catalog)
        ];
        for (const catalog of catalogs) {
          if (catalog === void 0 || catalog.nodeId !== nodeId) continue;
          const row = catalog.sessions.find((item) => item.sessionId === sessionId) ?? catalog.subagents.find((item) => item.sessionId === sessionId);
          if (row !== void 0) return row;
        }
        return void 0;
      }
      resolveTarget(id) {
        const decoded = decodeTarget(id);
        if (decoded === null) return null;
        const known = this.targets.get(id);
        if (known !== void 0) return known;
        const snapshot = this.host.catalog.getSnapshot();
        const catalogs = [
          snapshot.local,
          ...snapshot.peers.map((peer) => peer.catalog)
        ];
        for (const catalog of catalogs) {
          if (catalog === void 0 || catalog.nodeId !== decoded.nodeId) continue;
          const row = catalog.sessions.find((item) => item.sessionId === decoded.sessionId) ?? catalog.subagents.find((item) => item.sessionId === decoded.sessionId);
          if (row !== void 0) return targetFromSession(row, catalog);
        }
        return decoded;
      }
      ensureSession(id) {
        const existing = this.sessions.get(id);
        if (existing !== void 0) return existing;
        const target = this.resolveTarget(id) ?? { nodeId: "", sessionId: "" };
        const session = new RemoteSession(id, target, this);
        this.sessions.set(id, session);
        return session;
      }
      stripRemote(state) {
        let touched = false;
        const byId = {};
        for (const [id, row] of Object.entries(state.byId ?? {})) {
          if (decodeTarget(id) !== null) {
            touched = true;
            continue;
          }
          byId[id] = row;
        }
        const ids = (state.ids ?? []).filter((id) => decodeTarget(id) === null);
        if (ids.length !== (state.ids ?? []).length) touched = true;
        let projectionsBySession = state.projectionsBySession;
        if (projectionsBySession !== void 0) {
          const kept = {};
          let removed = false;
          for (const [id, value] of Object.entries(projectionsBySession)) {
            if (decodeTarget(id) !== null) {
              removed = true;
              continue;
            }
            kept[id] = value;
          }
          if (removed) {
            projectionsBySession = kept;
            touched = true;
          }
        }
        return touched ? {
          ...state,
          ids,
          byId,
          ...projectionsBySession === void 0 ? {} : { projectionsBySession }
        } : state;
      }
      mergeList() {
        const base = this.localBase;
        if (this.rows.size === 0) return base;
        const byId = { ...base.byId };
        const ids = [...base.ids];
        const projectionsBySession = {
          ...base.projectionsBySession ?? {}
        };
        for (const [id, row] of this.rows) {
          if (!ids.includes(id)) ids.push(id);
          const info = this.native.retainInfo(id)?.getSnapshot() ?? { retainedBy: {} };
          byId[id] = {
            id,
            displayTitle: row.title,
            title: row.title,
            running: row.running,
            blank: row.blank ?? false,
            updatedAt: row.updatedAt ?? 0,
            agentAvailable: true,
            retainedBy: info.retainedBy,
            ...row.workspaceId === void 0 ? {} : { workspaceId: row.workspaceId },
            ...row.parentSessionId === void 0 ? {} : { parentSessionId: row.parentSessionId },
            ...row.parentSessionId === void 0 ? {} : { parentId: row.parentSessionId },
            ...row.role === void 0 ? {} : { origin: row.role === "helper" ? "subagent" : void 0 },
            ...row.projectionValues === void 0 ? {} : { projectionValues: row.projectionValues },
            ...row.cwd === void 0 ? {} : { cwd: row.cwd }
          };
          projectionsBySession[id] = {
            values: row.projectionValues ?? {},
            state: "ready",
            error: null
          };
        }
        return { ...base, ids, byId, projectionsBySession };
      }
      publishList() {
        this.rawSet(this.mergeList());
      }
      /** Publish the active remote target when the native UI selects one. */
      markActive(target) {
        const previous = this.active.getSnapshot();
        this.active.set(target);
        const previousKey = previous === null ? null : `${previous.nodeId}\0${previous.instanceId ?? ""}`;
        const nextKey = target === null ? null : `${target.nodeId}\0${target.instanceId ?? ""}`;
        if (previousKey !== nextKey) {
          try {
            const directories = this.scope?.get("modelDirectories");
            void directories?.refreshCatalog?.().catch(() => void 0);
          } catch {
          }
        }
      }
      syncNativeAdapters() {
        const scope = this.scope;
        if (scope === void 0) return;
        try {
          const remote = (() => {
            try {
              return scope.get("remote") ?? {};
            } catch {
              return {};
            }
          })();
          if (typeof remote === "object") {
            const namespaceOf = (name2, fallback) => {
              try {
                const direct = scope.get(`remote:${name2}`);
                if (direct !== void 0) return direct;
              } catch {
              }
              try {
                return fallback();
              } catch {
                return void 0;
              }
            };
            const attempt = (run) => {
              try {
                run();
              } catch {
              }
            };
            attempt(() => this.wrapRemoteEventsService(remote));
            attempt(
              () => this.wrapSessionUiNamespace(
                namespaceOf("forgePanel", () => remote.forgePanel),
                "forge"
              )
            );
            attempt(
              () => this.wrapSessionUiNamespace(
                namespaceOf("worktreeUi", () => remote.worktreeUi),
                "worktree"
              )
            );
            attempt(() => this.wrapSessionNamespace(namespaceOf("session", () => remote.session)));
            attempt(() => this.wrapWorkspaceNamespace(namespaceOf("workspace", () => remote.workspace)));
            attempt(
              () => this.wrapUserQuestionsNamespace(namespaceOf("userQuestions", () => remote.userQuestions))
            );
            attempt(
              () => this.wrapAgentPresetsNamespace(namespaceOf("agentPresets", () => remote.agentPresets))
            );
            attempt(() => this.wrapModelsNamespace(namespaceOf("models", () => remote.models)));
          }
        } catch {
        }
        try {
          const workspaces = scope.get("workspaces");
          if (workspaces !== void 0 && workspaces !== null && typeof workspaces.checkResources === "function") {
            this.wrapWorkspaces(workspaces);
          }
        } catch {
        }
        try {
          const conversation = scope.get("conversation");
          if (conversation?.blocks !== void 0) {
            this.composerBlocks = conversation.blocks;
            this.syncOfflineBlocks();
          }
        } catch {
        }
        try {
          this.wrapRemoteAccessService(scope.get("remoteAccess"));
        } catch {
        }
        try {
          if (!this.fileUploadWrapped) {
            const fileUpload = scope.get("fileUpload");
            if (fileUpload !== void 0 && fileUpload !== null && typeof fileUpload === "object") {
              this.fileUploadWrapped = true;
              for (const key of ["upload", "uploadImage"]) {
                const value = fileUpload[key];
                if (typeof value !== "function") continue;
                const original = value.bind(fileUpload);
                const wrapped = (...args) => this.routeFileUpload(key, original, args);
                this.replaceNamespaceMethod(fileUpload, key, wrapped);
              }
            }
          }
        } catch {
        }
      }
      async routeFileUpload(method, original, args) {
        const sessionId = typeof args[0] === "string" ? args[0] : void 0;
        const decoded = sessionId === void 0 ? null : decodeTarget(sessionId);
        if (decoded === null) return original(...args);
        const bytes = await uploadBytesOf(args[1]);
        if (bytes === null) {
          return this.errorResult("invalid-request", "upload data is not readable");
        }
        const name2 = method === "uploadImage" ? args[3] : args[2];
        const mediaType = method === "uploadImage" ? args[2] : void 0;
        const signal = method === "uploadImage" ? args[4] : args[3];
        const response = await this.performRemoteAction(
          decoded.nodeId,
          {
            action: method === "uploadImage" ? "uploadImage" : "upload",
            sessionId: decoded.sessionId,
            data: bytesToBase64(bytes),
            ...typeof name2 === "string" ? { name: name2 } : {},
            ...typeof mediaType === "string" ? { mediaType } : {}
          },
          typeof signal === "object" && signal !== null && typeof signal.aborted === "boolean" ? signal : void 0
        );
        if (!response.ok) return response;
        return { ok: true, value: response.result };
      }
      syncOfflineBlocks() {
        if (this.composerBlocks === void 0) return;
        const snapshot = this.host.catalog.getSnapshot();
        const peers = new Map(snapshot.peers.map((peer) => [peer.nodeId, peer]));
        for (const [id, session] of this.sessions) {
          const target = this.targets.get(id);
          if (target === void 0) continue;
          const peer = peers.get(target.nodeId);
          const offline = peer !== void 0 && peer.reachable === false;
          if (offline) {
            session.markOffline();
            if (!this.blockedOffline.has(id)) {
              this.blockedOffline.add(id);
              this.composerBlocks.set(id, {
                reason: this.translate(
                  "Remote PC is offline; history is read-only. Reconnect to continue."
                )
              });
            }
          } else if (this.blockedOffline.delete(id)) {
            this.composerBlocks.set(id, void 0);
          }
        }
      }
      claimNamespace(key) {
        if (this.wrappedNamespaceFlags.has(key)) return false;
        this.wrappedNamespaceFlags.add(key);
        return true;
      }
      replaceNamespaceMethod(record, key, wrapped) {
        const descriptor = Object.getOwnPropertyDescriptor(record, key);
        try {
          Object.defineProperty(record, key, {
            configurable: true,
            enumerable: true,
            writable: true,
            value: wrapped
          });
        } catch {
          return;
        }
        this.adapterUndo.push(() => {
          const current = Object.getOwnPropertyDescriptor(record, key);
          if (current === void 0 || current.value !== wrapped) return;
          if (descriptor !== void 0) Object.defineProperty(record, key, descriptor);
          else delete record[key];
        });
      }
      wrapSessionUiNamespace(namespace, kind) {
        if (typeof namespace !== "object" || namespace === null || !this.claimNamespace(`session-ui:${kind}`)) {
          return;
        }
        const record = namespace;
        for (const key of Object.keys(record)) {
          const value = record[key];
          if (typeof value !== "function") continue;
          const original = value.bind(namespace);
          const wrapped = (...args) => {
            const sessionId = typeof args[0] === "string" ? args[0] : void 0;
            if (sessionId === void 0 || !this.isRemoteSessionId(sessionId)) {
              return original(...args);
            }
            if (key === "follow") {
              return this.remoteSessionUiFollow(kind, sessionId, args[1]);
            }
            if (key === "revisit" || key === "refresh") {
              void this.fetchRemoteSessionUi(sessionId, kind, true);
              return Promise.resolve({ ok: true, value: null });
            }
            return Promise.resolve({
              ok: false,
              error: {
                code: "remote-session-action-unsupported",
                message: `remote ${kind} action ${key} is not routed yet`
              }
            });
          };
          this.replaceNamespaceMethod(record, key, wrapped);
        }
      }
      async fetchRemoteSessionUi(sessionId, kind, revisit = false) {
        const target = this.resolveTarget(sessionId);
        if (target === null) return { available: false, state: null };
        return await fetchSessionUi(
          target.nodeId,
          target.sessionId,
          kind,
          {
            ...target.clusterId === void 0 ? {} : { clusterId: target.clusterId },
            ...target.profileId === void 0 ? {} : { profileId: target.profileId },
            ...target.instanceId === void 0 ? {} : { instanceId: target.instanceId }
          },
          revisit
        );
      }
      remoteSessionUiFollow(kind, sessionId, signal) {
        const controller = new AbortController();
        const stop = () => {
          controller.abort();
        };
        if (signal?.aborted === true) controller.abort();
        else signal?.addEventListener("abort", stop, { once: true });
        let last;
        const bridge = this;
        const iterable = (async function* () {
          while (!controller.signal.aborted) {
            try {
              const snapshot = await bridge.fetchRemoteSessionUi(sessionId, kind);
              if (snapshot.available && snapshot.state !== null && snapshot.state !== void 0) {
                const key = JSON.stringify(snapshot.state);
                if (key !== last) {
                  last = key;
                  yield snapshot.state;
                }
              }
            } catch {
            }
            if (controller.signal.aborted) break;
            await new Promise((resolve) => {
              const timer = setTimeout(() => {
                controller.signal.removeEventListener("abort", onAbort);
                resolve();
              }, 800);
              const onAbort = () => {
                clearTimeout(timer);
                resolve();
              };
              controller.signal.addEventListener("abort", onAbort, { once: true });
            });
          }
        })();
        return {
          [Symbol.asyncIterator]: () => iterable,
          dispose: () => {
            controller.abort();
            signal?.removeEventListener("abort", stop);
          }
        };
      }
      wrapWorkspaces(service2) {
        if (this.workspacesWrapped) return;
        this.workspacesWrapped = true;
        this.wrappedWorkspacesService = service2;
        const record = service2;
        const undo = [];
        const listSource = record.list;
        if (listSource !== void 0 && typeof listSource.getSnapshot === "function") {
          const originalGet = listSource.getSnapshot.bind(listSource);
          const originalSubscribe = listSource.subscribe?.bind(listSource);
          const getSnapshot = () => {
            const local = originalGet();
            const catalog = this.host.catalog.getSnapshot();
            if (this.lastWorkspaceView !== void 0 && this.lastWorkspaceView.local === local && this.lastWorkspaceView.catalog === catalog) {
              return this.lastWorkspaceView.merged;
            }
            const merged = this.mergeWorkspaceSnapshot(local, catalog);
            this.lastWorkspaceView = { local, catalog, merged };
            return merged;
          };
          const subscribe = originalSubscribe === void 0 ? (listener) => {
            this.workspaceListeners.add(listener);
            return () => this.workspaceListeners.delete(listener);
          } : (listener) => {
            const offLocal = originalSubscribe(listener);
            this.workspaceListeners.add(listener);
            return () => {
              offLocal();
              this.workspaceListeners.delete(listener);
            };
          };
          try {
            listSource.getSnapshot = getSnapshot;
            listSource.subscribe = subscribe;
            undo.push(() => {
              listSource.getSnapshot = originalGet;
              if (originalSubscribe !== void 0) listSource.subscribe = originalSubscribe;
            });
          } catch {
          }
        }
        const envSource = record.environments;
        if (envSource !== void 0 && typeof envSource.getSnapshot === "function") {
          const originalGet = envSource.getSnapshot.bind(envSource);
          const originalSubscribe = envSource.subscribe?.bind(envSource);
          const getSnapshot = () => {
            const local = originalGet();
            const catalog = this.host.catalog.getSnapshot();
            if (this.lastEnvironmentView !== void 0 && this.lastEnvironmentView.local === local && this.lastEnvironmentView.catalog === catalog) {
              return this.lastEnvironmentView.merged;
            }
            const merged = this.mergeEnvironmentSnapshot(local, catalog);
            this.lastEnvironmentView = { local, catalog, merged };
            return merged;
          };
          const subscribe = originalSubscribe === void 0 ? (listener) => {
            this.workspaceListeners.add(listener);
            return () => this.workspaceListeners.delete(listener);
          } : (listener) => {
            const offLocal = originalSubscribe(listener);
            this.workspaceListeners.add(listener);
            return () => {
              offLocal();
              this.workspaceListeners.delete(listener);
            };
          };
          try {
            envSource.getSnapshot = getSnapshot;
            envSource.subscribe = subscribe;
            undo.push(() => {
              envSource.getSnapshot = originalGet;
              if (originalSubscribe !== void 0) envSource.subscribe = originalSubscribe;
            });
          } catch {
          }
        }
        const original = service2.checkResources;
        if (typeof original === "function") {
          const bound = original.bind(service2);
          const wrapped = (resources) => {
            if (!Array.isArray(resources)) return bound(resources);
            const local = [];
            let remoteCount = 0;
            for (const resource of resources) {
              const path = typeof resource === "object" && resource !== null && "path" in resource && typeof resource.path === "string" ? resource.path : void 0;
              if (path !== void 0 && this.isRemotePath(path)) remoteCount += 1;
              else local.push(resource);
            }
            if (remoteCount === 0) return bound(resources);
            if (local.length === 0) return Promise.resolve(true);
            return bound(local);
          };
          try {
            service2.checkResources = wrapped;
            undo.push(() => {
              if (service2.checkResources === wrapped) service2.checkResources = original;
            });
          } catch {
          }
        }
        this.adapterUndo.push(() => {
          for (const restore of undo.reverse()) restore();
          this.workspacesWrapped = false;
          if (this.wrappedWorkspacesService === service2) this.wrappedWorkspacesService = void 0;
        });
      }
      remoteCatalogs(snapshot = this.host.catalog.getSnapshot()) {
        const localNodeId = this.host.state.getSnapshot().localNodeId;
        return [
          ...snapshot.local === void 0 ? [] : [snapshot.local],
          ...snapshot.peers.flatMap((peer) => peer.catalog === void 0 ? [] : [peer.catalog])
        ].filter((catalog) => catalog.nodeId !== localNodeId);
      }
      mergeWorkspaceSnapshot(local, catalogSnapshot) {
        void catalogSnapshot;
        const base = typeof local === "object" && local !== null ? local : {};
        const localItems = Array.isArray(base.items) ? base.items : [];
        const items = localItems.filter((item) => {
          const id = item.workspaceId;
          return typeof id !== "string" || decodeWorkspace(id) === null;
        });
        const archived = Array.isArray(base.archivedSessionIds) ? [...base.archivedSessionIds] : [];
        const pinned = Array.isArray(base.pinnedSessionIds) ? [...base.pinnedSessionIds] : [];
        const seenWorkspaces = new Set(items.map((item) => String(item.workspaceId)));
        const seenArchived = new Set(archived);
        const seenPinned = new Set(pinned);
        for (const catalog of this.remoteCatalogs()) {
          const nodeId = catalog.nodeId;
          const stamp = new Date(catalog.generatedAt || 0).toISOString();
          for (const workspace of catalog.workspaces) {
            const id = encodeWorkspace(nodeId, workspace.id);
            if (seenWorkspaces.has(id)) continue;
            const environment = workspace.environment;
            const catalogEnvironment = workspace.defaultEnvironmentId === void 0 ? void 0 : catalog.environments?.find((env) => env.id === workspace.defaultEnvironmentId);
            const resources = environment?.resources ?? catalogEnvironment?.resources ?? [];
            const rawEnvironmentId = workspace.defaultEnvironmentId ?? environment?.id ?? catalogEnvironment?.id ?? environment?.id ?? workspace.id;
            const path = workspace.path ?? resources[0]?.path ?? "";
            const sessionIds = new Set(
              (workspace.sessionIds ?? []).map((sessionId) => encodeTarget({ nodeId, sessionId }))
            );
            for (const row of [...catalog.sessions, ...catalog.subagents]) {
              if (row.workspaceId === workspace.id) {
                sessionIds.add(encodeTarget({ nodeId, sessionId: row.sessionId }));
              }
            }
            items.push({
              workspaceId: id,
              defaultEnvironmentId: encodeEnvironment(nodeId, rawEnvironmentId),
              path: path === "" ? stamp : path,
              title: `\u2601 ${workspace.title} \xB7 ${catalog.hostName ?? nodeId}`,
              sessionIds: [...sessionIds],
              createdAt: stamp,
              updatedAt: stamp,
              remote: {
                nodeId,
                hostName: catalog.hostName ?? nodeId,
                workspaceId: workspace.id,
                reachable: this.host.catalog.getSnapshot().peers.find((peer) => peer.nodeId === nodeId)?.reachable === true
              }
            });
            seenWorkspaces.add(id);
          }
          for (const row of [...catalog.sessions, ...catalog.subagents]) {
            const id = encodeTarget({ nodeId, sessionId: row.sessionId });
            const override = this.archivedOverrides.get(id);
            const archivedState = override ?? row.archived;
            if (archivedState && !seenArchived.has(id)) {
              archived.push(id);
              seenArchived.add(id);
            } else if (!archivedState) {
              const index = archived.indexOf(id);
              if (index !== -1) archived.splice(index, 1);
              seenArchived.delete(id);
            }
            const pinnedOverride = this.pinnedOverrides.get(id);
            const isPinned = pinnedOverride ?? row.pinned === true;
            if (isPinned && !seenPinned.has(id)) {
              pinned.unshift(id);
              seenPinned.add(id);
            } else if (!isPinned) {
              const index = pinned.indexOf(id);
              if (index !== -1) pinned.splice(index, 1);
              seenPinned.delete(id);
            }
          }
        }
        for (const [id, value] of this.archivedOverrides) {
          if (decodeTarget(id) === null) continue;
          if (value && !seenArchived.has(id)) {
            archived.push(id);
            seenArchived.add(id);
          } else if (!value) {
            const index = archived.indexOf(id);
            if (index !== -1) archived.splice(index, 1);
            seenArchived.delete(id);
          }
        }
        for (const [id, value] of this.pinnedOverrides) {
          if (decodeTarget(id) === null) continue;
          if (value && !seenPinned.has(id)) {
            pinned.unshift(id);
            seenPinned.add(id);
          } else if (!value) {
            const index = pinned.indexOf(id);
            if (index !== -1) pinned.splice(index, 1);
            seenPinned.delete(id);
          }
        }
        return { ...base, items, archivedSessionIds: archived, pinnedSessionIds: pinned };
      }
      mergeEnvironmentSnapshot(local, catalogSnapshot) {
        void catalogSnapshot;
        const base = Array.isArray(local) ? [...local] : [];
        const seen = /* @__PURE__ */ new Set();
        for (const catalog of this.remoteCatalogs()) {
          const stamp = new Date(catalog.generatedAt || 0).toISOString();
          const environments = [...catalog.environments ?? []];
          for (const workspace of catalog.workspaces) {
            if (workspace.environment === void 0) continue;
            if (!environments.some((env) => env.id === workspace.environment?.id)) {
              environments.push(workspace.environment);
            }
          }
          for (const environment of environments) {
            const id = encodeEnvironment(catalog.nodeId, environment.id);
            if (seen.has(id)) continue;
            seen.add(id);
            base.push({
              environmentId: id,
              resources: environment.resources,
              createdAt: stamp,
              updatedAt: stamp
            });
          }
        }
        return base;
      }
      notifyWorkspaces() {
        for (const listener of [...this.workspaceListeners]) listener();
      }
      invalidateWorkspaceCache() {
        this.lastWorkspaceView = void 0;
        this.lastEnvironmentView = void 0;
      }
      remoteWorkspaceView(nodeId, workspaceId) {
        const catalog = this.remoteCatalogs().find((item) => item.nodeId === nodeId);
        const workspace = catalog?.workspaces.find((item) => item.id === workspaceId);
        const stamp = new Date(catalog?.generatedAt ?? 0).toISOString();
        const environment = workspace?.environment;
        const rawEnvironmentId = workspace?.defaultEnvironmentId ?? environment?.id ?? `workspace:${workspaceId}`;
        const sessionIds = (workspace?.sessionIds ?? []).map(
          (sessionId) => encodeTarget({ nodeId, sessionId })
        );
        return {
          workspaceId: encodeWorkspace(nodeId, workspaceId),
          defaultEnvironmentId: encodeEnvironment(nodeId, rawEnvironmentId),
          path: workspace?.path ?? environment?.resources[0]?.path ?? stamp,
          title: workspace?.title ?? workspaceId,
          sessionIds,
          createdAt: stamp,
          updatedAt: stamp
        };
      }
      currentArchived() {
        const snapshot = this.wrappedWorkspacesService;
        const value = snapshot?.list?.getSnapshot?.().archivedSessionIds ?? [];
        return [...value];
      }
      currentPinned() {
        const snapshot = this.wrappedWorkspacesService;
        const value = snapshot?.list?.getSnapshot?.().pinnedSessionIds ?? [];
        return [...value];
      }
      errorResult(code, message) {
        return { ok: false, error: { code, message } };
      }
      addressForNode(nodeId) {
        const catalog = this.remoteCatalogs().find((item) => item.nodeId === nodeId);
        return {
          ...catalog?.clusterId === void 0 ? {} : { clusterId: catalog.clusterId },
          ...catalog?.profileId === void 0 ? {} : { profileId: catalog.profileId },
          ...catalog?.instanceId === void 0 ? {} : { instanceId: catalog.instanceId }
        };
      }
      wrapRemoteAccessService(service2) {
        if (this.remoteAccessWrapped) return;
        if (typeof service2 !== "object" || service2 === null) return;
        const record = service2;
        if (typeof record.source !== "function") return;
        this.remoteAccessWrapped = true;
        const original = record.source.bind(service2);
        const wrapped = (...args) => {
          const [kind, id, action] = args;
          if (kind === "workspace" && typeof id === "string") {
            const decoded = decodeWorkspace(id);
            if (decoded !== null) {
              return this.remoteWorkspaceAccess(decoded.nodeId, decoded.workspaceId, String(action));
            }
          }
          return original(...args);
        };
        this.replaceNamespaceMethod(record, "source", wrapped);
      }
      remoteWorkspaceAccess(nodeId, workspaceId, action) {
        const read = () => {
          const peer = this.host.catalog.getSnapshot().peers.find((item) => item.nodeId === nodeId);
          if (peer === void 0 || peer.reachable !== true || peer.catalog === void 0) return false;
          if (!peer.catalog.workspaces.some((workspace) => workspace.id === workspaceId)) return false;
          if (action === "session/create") return peer.catalog.capabilities?.create !== false;
          return false;
        };
        return { getSnapshot: read, subscribe: (listener) => this.host.catalog.subscribe(listener) };
      }
      capabilityRefusal(nodeId, body) {
        const action = body.action;
        if (typeof action !== "string") return void 0;
        let capability = ACTION_CAPABILITIES[action];
        if (capability === void 0) return void 0;
        if (action === "prompt" && body.mode === "steer") capability = "steer";
        const snapshot = this.host.catalog.getSnapshot();
        const localNodeId = this.host.state.getSnapshot().localNodeId;
        const catalog = nodeId === localNodeId ? snapshot.local : snapshot.peers.find((peer) => peer.nodeId === nodeId)?.catalog;
        if (catalog?.capabilities?.[capability] !== false) return void 0;
        return {
          code: "capability-unavailable",
          message: this.translate("The owning PC does not advertise {capability} for this session.", {
            capability
          })
        };
      }
      requestIdFor(nodeId, body) {
        if (typeof body.requestId === "string" && body.requestId !== "") {
          return { requestId: body.requestId };
        }
        const signature = actionSignature(nodeId, body);
        const existing = this.unknownRequestIds.get(signature);
        if (existing !== void 0) return { requestId: existing, signature };
        const requestId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `ra-${Date.now()}`;
        return { requestId, signature };
      }
      trackActionOutcome(signature, requestId, uncertain) {
        if (signature === void 0) return;
        if (uncertain) {
          this.unknownRequestIds.set(signature, requestId);
        } else if (this.unknownRequestIds.get(signature) === requestId) {
          this.unknownRequestIds.delete(signature);
        }
      }
      async performRemoteAction(nodeId, body, signal) {
        const unavailable = this.capabilityRefusal(nodeId, body);
        if (unavailable !== void 0) return { ok: false, error: unavailable };
        const { requestId, signature } = this.requestIdFor(nodeId, body);
        try {
          const outcome = await sessionAction(
            nodeId,
            { ...body, requestId },
            this.addressForNode(nodeId),
            signal
          );
          if (outcome.outcome !== "accepted") {
            this.trackActionOutcome(signature, requestId, outcome.outcome === "unknown");
            return this.errorResult(
              outcome.code ?? (outcome.outcome === "refused" ? "remote-action-refused" : "delivery-unknown"),
              outcome.message ?? `remote action ${outcome.outcome}`
            );
          }
          this.trackActionOutcome(signature, requestId, false);
          return { ok: true, result: outcome.result };
        } catch (error) {
          const cause = error;
          const code = typeof cause.code === "string" ? cause.code : cause.name === "AbortError" ? "aborted" : "delivery-unknown";
          this.trackActionOutcome(signature, requestId, !DEFINITE_ACTION_CODES.has(code));
          return this.errorResult(
            code,
            typeof cause.message === "string" ? cause.message : "remote action failed"
          );
        }
      }
      capturePendingInteractions(target, interactions) {
        this.pendingInteractions.set(`${target.nodeId}\0${target.sessionId}`, interactions);
        this.reconcileInteractionPresentations(target);
      }
      wrapRemoteEventsService(remote) {
        if (this.remoteEventsWrapped) return;
        if (typeof remote !== "object" || remote === null) return;
        const record = remote;
        if (typeof record.$on !== "function") return;
        this.remoteEventsWrapped = true;
        const traced = record;
        const target = traced[/* @__PURE__ */ Symbol.for("cordis.original")] ?? record;
        const prototype = Object.getPrototypeOf(target);
        const original = prototype !== null && typeof prototype.$on === "function" ? prototype.$on : target.$on;
        const bridge = this;
        const wrapped = function(event, listener) {
          const dispose = original.call(this, event, listener);
          if (event !== "approval/request" && event !== "user-questions/request" || typeof listener !== "function") {
            return dispose;
          }
          let listeners = bridge.remoteEventListeners.get(event);
          if (listeners === void 0) {
            listeners = /* @__PURE__ */ new Set();
            bridge.remoteEventListeners.set(event, listeners);
          }
          const registered = listener;
          listeners.add(registered);
          bridge.suppressedInteractions.clear();
          bridge.reconcileAllInteractionPresentations();
          return () => {
            listeners?.delete(registered);
            if (typeof dispose === "function") dispose();
          };
        };
        this.replaceNamespaceMethod(record, "$on", wrapped);
      }
      reconcileAllInteractionPresentations() {
        for (const target of this.targets.values()) {
          this.reconcileInteractionPresentations(target);
        }
      }
      interactionListeners(event) {
        const events = this.scope?.events;
        if (events?._hooks !== void 0) {
          const suffix = `/${event}`;
          const found = [];
          for (const [name2, hooks] of Object.entries(events._hooks)) {
            if (!name2.endsWith(suffix)) continue;
            for (const hook of hooks) {
              if (hook.removed === true || typeof hook.callback !== "function") continue;
              found.push(hook.callback);
            }
          }
          if (found.length > 0) return found;
        }
        return [...this.remoteEventListeners.get(event) ?? []];
      }
      reconcileInteractionPresentations(target) {
        const encoded = encodeTarget(target);
        const interactions = this.pendingInteractions.get(`${target.nodeId}\0${target.sessionId}`);
        const pending = new Map(
          (interactions ?? []).filter((interaction) => interaction.status === "pending").map((interaction) => [interaction.id, interaction])
        );
        for (const [key, presentation] of this.interactionPresentations) {
          if (presentation.encodedSessionId !== encoded) continue;
          if (pending.has(presentation.interaction.id)) continue;
          this.interactionPresentations.delete(key);
          presentation.abort.abort();
          presentation.releaseOwner();
        }
        const prefix = `${encoded}\0`;
        for (const key of [...this.suppressedInteractions]) {
          if (!key.startsWith(prefix)) continue;
          if (!pending.has(key.slice(prefix.length))) this.suppressedInteractions.delete(key);
        }
        for (const [interactionId, interaction] of pending) {
          const key = `${encoded}\0${interactionId}`;
          if (this.interactionPresentations.has(key) || this.suppressedInteractions.has(key)) {
            continue;
          }
          this.startInteractionPresentation(target, encoded, interaction, key);
        }
      }
      startInteractionPresentation(target, encoded, interaction, key) {
        const event = interaction.kind === "approval" ? "approval/request" : "user-questions/request";
        const listeners = this.interactionListeners(event);
        if (listeners.length === 0) return;
        const retain = this.native.retain;
        if (typeof retain !== "function") return;
        let reference;
        try {
          reference = retain.call(this.native, encoded, {
            source: "gateway",
            connection: false
          });
        } catch {
          reference = void 0;
        }
        const owner = reference?.binding?.ctx;
        if (owner === void 0) {
          reference?.release?.();
          return;
        }
        let released = false;
        const releaseOwner = () => {
          if (released) return;
          released = true;
          reference?.release?.();
        };
        const presentation = {
          key,
          target,
          encodedSessionId: encoded,
          interaction,
          abort: new AbortController(),
          releaseOwner
        };
        this.interactionPresentations.set(key, presentation);
        void this.runInteractionPresentation(presentation, owner, listeners);
      }
      async runInteractionPresentation(presentation, owner, listeners) {
        const { interaction } = presentation;
        const request = interaction.kind === "approval" ? {
          toolName: interaction.toolName ?? "tool",
          ...interaction.callId === void 0 ? {} : { callId: interaction.callId },
          ...interaction.reason === void 0 ? {} : { reason: interaction.reason },
          ...interaction.displayReason === void 0 ? {} : { displayReason: interaction.displayReason },
          signal: presentation.abort.signal
        } : {
          questions: interaction.questions ?? [],
          ...interaction.callId === void 0 ? {} : { wait: { callId: interaction.callId } },
          ...interaction.timeout === void 0 ? {} : { timeout: interaction.timeout },
          signal: presentation.abort.signal
        };
        const next = async () => REMOTE_EVENT_NOT_HANDLED;
        let outcome = REMOTE_EVENT_NOT_HANDLED;
        try {
          for (const listener of listeners) {
            const value = await listener.call(owner, request, next);
            if (value !== void 0 && value !== REMOTE_EVENT_NOT_HANDLED) {
              outcome = value;
              break;
            }
          }
          if (outcome === REMOTE_EVENT_NOT_HANDLED) {
            this.suppressedInteractions.add(presentation.key);
            return;
          }
          if (presentation.abort.signal.aborted) return;
          const decision = await this.decideRemoteInteraction(
            presentation.target.nodeId,
            interaction,
            outcome
          );
          if (!decision.ok) this.suppressedInteractions.add(presentation.key);
        } catch {
          if (!presentation.abort.signal.aborted) {
            this.suppressedInteractions.add(presentation.key);
          }
        } finally {
          if (this.interactionPresentations.get(presentation.key) === presentation) {
            this.interactionPresentations.delete(presentation.key);
            presentation.abort.abort();
            presentation.releaseOwner();
          }
        }
      }
      async decideRemoteInteraction(nodeId, interaction, value) {
        const requestId = decisionRequestId(interaction.id, value);
        try {
          const state = this.host.state.getSnapshot();
          if (state.localNodeId === nodeId) {
            await decideInteraction("local", interaction.id, value, void 0, requestId);
            return { ok: true, value: true };
          }
          const owners = state.admin?.owners ?? [];
          const owner = owners.find((item) => item.credentialId === preferredOwnerCredential.getSnapshot()) ?? owners[0];
          if (owner === void 0) {
            return this.errorResult(
              "owner-proof-required",
              this.translate(
                "No enrolled owner device on this PC; enroll one in Remote agents settings."
              )
            );
          }
          const handle = await beginOwnerAssertion({
            credentialId: owner.credentialId,
            interaction,
            interactionId: interaction.id,
            node: nodeId,
            value
          });
          try {
            openOwnerPage(handle.url, this.translate);
          } catch (browserError) {
            await failOwnerRequest(
              handle.requestId,
              "missing-browser",
              browserError instanceof Error ? browserError.message : "system browser is not available"
            ).catch(() => void 0);
            return this.errorResult(
              "missing-browser",
              this.translate("the system browser could not open the owner verification page")
            );
          }
          const view = await waitForOwnerRequest(handle.requestId);
          if (view.proof === void 0) {
            return this.errorResult(
              "owner-proof-required",
              this.translate("owner verification returned no proof")
            );
          }
          await decideInteraction(nodeId, interaction.id, value, view.proof, requestId);
          return { ok: true, value: true };
        } catch (error) {
          if (error instanceof ApiError) return this.errorResult(error.code, error.message);
          return this.errorResult(
            "decision-failed",
            error instanceof Error ? error.message : "decision failed"
          );
        }
      }
      wrapUserQuestionsNamespace(namespace) {
        if (typeof namespace !== "object" || namespace === null || !this.claimNamespace("userQuestions")) {
          return;
        }
        const record = namespace;
        for (const key of Object.keys(record)) {
          const value = record[key];
          if (typeof value !== "function") continue;
          const original = value.bind(namespace);
          const wrapped = (...args) => {
            const sessionId = typeof args[0] === "string" ? args[0] : void 0;
            const decoded = sessionId === void 0 ? null : decodeTarget(sessionId);
            if (decoded === null) return original(...args);
            if (key === "answer") {
              const callId = typeof args[1] === "string" ? args[1] : void 0;
              const answer = args[2];
              const interactions = this.pendingInteractions.get(`${decoded.nodeId}\0${decoded.sessionId}`) ?? [];
              const interaction = interactions.find(
                (item) => item.status === "pending" && (item.callId === callId || item.id === callId || item.id === args[1])
              ) ?? interactions.find((item) => item.status === "pending");
              if (interaction === void 0) {
                return Promise.resolve(
                  this.errorResult("interaction-not-found", "the pending interaction does not exist")
                );
              }
              return this.decideRemoteInteraction(decoded.nodeId, interaction, answer);
            }
            if (key === "watchTimeout") {
              return (async function* () {
                await Promise.resolve();
                yield* [];
              })();
            }
            if (key === "holdTimeout") {
              return Promise.resolve({ ok: true, value: false });
            }
            if (key === "attachWait") {
              return {
                dispose: () => void 0,
                [Symbol.asyncIterator]: async function* () {
                  yield* [];
                }
              };
            }
            return Promise.resolve(
              this.errorResult(
                "remote-session-action-unsupported",
                `remote user-questions action ${key} is not routed`
              )
            );
          };
          this.replaceNamespaceMethod(record, key, wrapped);
        }
      }
      wrapSessionNamespace(namespace) {
        this.wrapSessionNamespaceInner(namespace);
      }
      wrapAgentPresetsNamespace(namespace) {
        if (typeof namespace !== "object" || namespace === null || !this.claimNamespace("agentPresets")) {
          return;
        }
        const record = namespace;
        for (const key of Object.keys(record)) {
          const value = record[key];
          if (typeof value !== "function") continue;
          const original = value.bind(namespace);
          const wrapped = (...args) => {
            if (key === "select" || key === "composed" || key === "label") {
              const sessionId = typeof args[0] === "string" ? args[0] : void 0;
              const decoded = sessionId === void 0 ? null : decodeTarget(sessionId);
              if (decoded === null) return original(...args);
              if (key === "select") {
                if (typeof args[1] !== "string") {
                  return Promise.resolve(
                    this.errorResult("invalid-request", "agent preset id is required")
                  );
                }
                return this.performRemoteAction(decoded.nodeId, {
                  action: "selectPreset",
                  sessionId: decoded.sessionId,
                  agentPreset: args[1]
                }).then((response) => response.ok ? { ok: true, value: response.result } : response);
              }
              return this.performRemoteAction(decoded.nodeId, {
                action: key === "composed" ? "presetComposed" : "presetLabel",
                sessionId: decoded.sessionId
              }).then((response) => response.ok ? { ok: true, value: response.result } : response);
            }
            if (key === "list") {
              return (async () => {
                const result = await original(...args);
                if (result?.ok !== true || result.value === void 0) return result;
                const active = this.active.getSnapshot();
                if (active === null) return result;
                const catalog = this.remoteCatalogs().find((item) => item.nodeId === active.nodeId);
                const presets = (catalog?.presets ?? []).map((preset) => ({
                  id: preset.id,
                  ...preset.name === void 0 ? {} : { name: preset.name },
                  ...preset.description === void 0 ? {} : { description: preset.description },
                  ...preset.broken === void 0 ? {} : { broken: preset.broken },
                  ...preset.isDefault === void 0 ? {} : { isDefault: preset.isDefault },
                  source: catalog?.hostName ?? active.nodeId
                }));
                return { ...result, value: { ...result.value, presets } };
              })();
            }
            return original(...args);
          };
          this.replaceNamespaceMethod(record, key, wrapped);
        }
      }
      wrapModelsNamespace(namespace) {
        if (typeof namespace !== "object" || namespace === null || !this.claimNamespace("models")) {
          return;
        }
        const record = namespace;
        for (const key of Object.keys(record)) {
          const value = record[key];
          if (typeof value !== "function") continue;
          const original = value.bind(namespace);
          if (key !== "catalog") continue;
          const wrapped = (...args) => {
            return (async () => {
              const result = await original(...args);
              if (result?.ok !== true || result.value === void 0) {
                return result;
              }
              const active = this.active.getSnapshot();
              if (active === null) return result;
              const catalog = this.remoteCatalogs().find((item) => item.nodeId === active.nodeId);
              const groups = [];
              for (const model of catalog?.models ?? []) {
                let group = groups.find((item) => item.id === model.provider);
                if (group === void 0) {
                  group = { id: model.provider, name: model.provider, models: [] };
                  groups.push(group);
                }
                if (group.models.some((item) => item.id === model.id)) continue;
                group.models.push({
                  id: model.id,
                  name: model.name ?? model.id,
                  ...model.description === void 0 ? {} : { description: model.description },
                  ...model.badge === void 0 ? {} : { badge: model.badge }
                });
              }
              return {
                ...result,
                value: {
                  ...result.value,
                  groups,
                  routableProviders: groups.map((group) => group.id),
                  failures: []
                }
              };
            })();
          };
          this.replaceNamespaceMethod(record, key, wrapped);
        }
      }
      wrapSessionNamespaceInner(namespace) {
        if (typeof namespace !== "object" || namespace === null || !this.claimNamespace("session")) {
          return;
        }
        const record = namespace;
        const originalMethods = /* @__PURE__ */ new Map();
        for (const key of Object.keys(record)) {
          const value = record[key];
          if (typeof value !== "function") continue;
          const original = value.bind(namespace);
          originalMethods.set(key, original);
          if (key === "searchStream") {
            const wrapped2 = (...args) => this.searchSessions(
              original,
              args[0] ?? {},
              args[1]
            );
            this.replaceNamespaceMethod(record, key, wrapped2);
            continue;
          }
          const wrapped = (...args) => {
            const request = typeof args[0] === "object" && args[0] !== null ? args[0] : void 0;
            const sessionId = typeof request?.sessionId === "string" ? request.sessionId : void 0;
            const workspaceId = typeof request?.workspaceId === "string" ? request.workspaceId : void 0;
            const decodedSession = sessionId === void 0 ? null : decodeTarget(sessionId);
            const decodedWorkspace = workspaceId === void 0 ? null : decodeWorkspace(workspaceId);
            if (decodedSession === null && decodedWorkspace === null) return original(...args);
            const nodeId = decodedWorkspace?.nodeId ?? decodedSession?.nodeId;
            if (nodeId === void 0) {
              return Promise.resolve(this.errorResult("invalid-request", "remote target is invalid"));
            }
            const rawSessionId = decodedSession?.sessionId;
            const rawWorkspaceId = decodedWorkspace?.workspaceId;
            const signal = args.find(
              (arg) => typeof arg === "object" && arg !== null && typeof arg.aborted === "boolean"
            );
            return this.routeSessionNamespace(
              key,
              nodeId,
              rawSessionId,
              rawWorkspaceId,
              request ?? {},
              signal
            );
          };
          this.replaceNamespaceMethod(record, key, wrapped);
        }
      }
      async routeSessionNamespace(key, nodeId, rawSessionId, rawWorkspaceId, request, signal) {
        if (key === "create") {
          if (typeof request.cwd === "string" && this.isRemotePath(request.cwd)) {
            return this.errorResult(
              "invalid-request",
              "arbitrary remote cwd is forbidden; name a registered workspace"
            );
          }
          if (rawWorkspaceId === void 0) {
            if (rawSessionId === void 0) {
              return this.errorResult("invalid-request", "workspace id is required");
            }
            const row = this.findCatalogSession(nodeId, rawSessionId);
            if (row?.workspaceId === void 0) {
              return this.errorResult("workspace-not-found", "the session workspace is unknown");
            }
            rawWorkspaceId = row.workspaceId;
          }
          const response = await this.performRemoteAction(
            nodeId,
            {
              action: "create",
              workspaceId: rawWorkspaceId,
              ...rawSessionId === void 0 ? {} : { sessionId: rawSessionId },
              ...typeof request.agentPreset === "string" ? { agentPreset: request.agentPreset } : {}
            },
            signal
          );
          if (!response.ok) return response;
          const result = response.result;
          if (typeof result?.sessionId !== "string") {
            return this.errorResult("invalid-response", "session create response has no id");
          }
          const encoded = this.openTarget({
            nodeId,
            sessionId: result.sessionId,
            ...rawWorkspaceId === void 0 ? {} : { workspaceId: rawWorkspaceId }
          });
          await this.host.refresh();
          return { ok: true, value: { sessionId: encoded } };
        }
        if (key === "fork") {
          if (rawSessionId === void 0) {
            return this.errorResult("invalid-request", "session id is required");
          }
          const response = await this.performRemoteAction(
            nodeId,
            {
              action: "fork",
              sessionId: rawSessionId,
              ...typeof request.atSeq === "number" ? { atSeq: request.atSeq } : {},
              ...typeof request.allowMigration === "boolean" ? { allowMigration: request.allowMigration } : {}
            },
            signal
          );
          if (!response.ok) return response;
          const result = response.result;
          if (typeof result?.sessionId !== "string") {
            return this.errorResult("invalid-response", "session fork response has no id");
          }
          const parent = this.findCatalogSession(nodeId, rawSessionId);
          const encoded = this.openTarget({
            nodeId,
            sessionId: result.sessionId,
            ...parent?.workspaceId === void 0 ? {} : { workspaceId: parent.workspaceId },
            ...parent?.cwd === void 0 ? {} : {}
          });
          await this.host.refresh();
          return { ok: true, value: { sessionId: encoded } };
        }
        if (rawSessionId === void 0) {
          return this.errorResult("invalid-request", "session id is required");
        }
        if (key === "rename") {
          if (typeof request.title !== "string") {
            return this.errorResult("invalid-request", "title is required");
          }
          const response = await this.performRemoteAction(
            nodeId,
            { action: "rename", sessionId: rawSessionId, title: request.title },
            signal
          );
          if (!response.ok) return response;
          const result = response.result;
          const title = typeof result?.title === "string" ? result.title : request.title;
          const encoded = encodeTarget({ nodeId, sessionId: rawSessionId });
          this.updateActiveRow(encoded, { title });
          return {
            ok: true,
            value: { title, seq: typeof result?.seq === "number" ? result.seq : 0 }
          };
        }
        if (key === "selectModel") {
          if (typeof request.provider !== "string" || typeof request.model !== "string") {
            return this.errorResult("invalid-request", "provider and model are required");
          }
          return await this.performRemoteAction(
            nodeId,
            {
              action: "selectModel",
              sessionId: rawSessionId,
              provider: request.provider,
              model: request.model,
              ...typeof request.reasoningEffort === "string" ? { reasoningEffort: request.reasoningEffort } : {}
            },
            signal
          ).then((response) => response.ok ? { ok: true, value: response.result } : response);
        }
        if (key === "prompt") {
          return await this.routeNamespacePrompt(nodeId, rawSessionId, request, signal);
        }
        if (key === "updateQueue") {
          return await this.performRemoteAction(
            nodeId,
            {
              action: "updateQueue",
              sessionId: rawSessionId,
              itemId: request.itemId,
              queueAction: request.action
            },
            signal
          ).then(
            (response) => response.ok ? { ok: true, value: response.result ?? { accepted: true } } : response
          );
        }
        if (key === "resumeQueue") {
          return await this.performRemoteAction(
            nodeId,
            { action: "resumeQueue", sessionId: rawSessionId },
            signal
          ).then(
            (response) => response.ok ? { ok: true, value: response.result ?? { accepted: true } } : response
          );
        }
        if (key === "cancel") {
          return await this.performRemoteAction(
            nodeId,
            { action: "stop", sessionId: rawSessionId },
            signal
          ).then(
            (response) => response.ok ? { ok: true, value: response.result ?? { accepted: true } } : response
          );
        }
        if (key === "attachment") {
          return await this.performRemoteAction(
            nodeId,
            { action: "attachment", sessionId: rawSessionId, attachment: request.attachment },
            signal
          ).then((response) => response.ok ? { ok: true, value: response.result } : response);
        }
        if (key === "projections") {
          const row = this.findCatalogSession(nodeId, rawSessionId);
          if (row?.projections === void 0) return { ok: true, value: null };
          return {
            ok: true,
            value: {
              kind: "sequenced",
              asOfSeq: row.projections.asOfSeq,
              values: encodeProjectionValues(nodeId, row.projections.values)
            }
          };
        }
        return this.errorResult(
          "remote-session-action-unsupported",
          `remote session action ${key} is not routed`
        );
      }
      async routeNamespacePrompt(nodeId, rawSessionId, request, signal) {
        const response = await this.performRemoteAction(
          nodeId,
          {
            action: "prompt",
            sessionId: rawSessionId,
            ...typeof request.requestId === "string" ? { requestId: request.requestId } : {},
            ...typeof request.mode === "string" ? { mode: request.mode } : {},
            ...Array.isArray(request.content) ? { content: request.content } : {},
            ...typeof request.clientTimeZone === "string" ? { clientTimeZone: request.clientTimeZone } : {}
          },
          signal
        );
        if (!response.ok) return response;
        return { ok: true, value: { accepted: true } };
      }
      searchSessions(originalSearch, request, signal) {
        const bridge = this;
        return (async function* () {
          const items = [];
          let hasMore = false;
          let available = false;
          let complete = true;
          let sawRemote = false;
          let localError;
          try {
            for await (const frame of originalSearch(request, signal)) {
              if (frame?.type === "matches" && Array.isArray(frame.items)) {
                items.push(...frame.items);
              } else if (frame?.type === "done") {
                hasMore = frame.hasMore === true;
                available = frame.available === true;
                complete = frame.complete === true;
              }
            }
          } catch (error) {
            localError = error;
            complete = false;
          }
          for (const catalog of bridge.remoteCatalogs()) {
            if (signal.aborted) break;
            if (typeof request.query !== "string" || request.query.trim() === "") continue;
            const peer = bridge.host.catalog.getSnapshot().peers.find((item) => item.nodeId === catalog.nodeId);
            if (peer === void 0 || !peer.reachable) {
              complete = false;
              continue;
            }
            sawRemote = true;
            const outcome = await bridge.performRemoteAction(
              catalog.nodeId,
              {
                action: "search",
                nodeId: catalog.nodeId,
                query: request.query,
                ...typeof request.archived === "string" ? { archived: request.archived } : {},
                ...typeof request.expanded === "boolean" ? { expanded: request.expanded } : {},
                ...Array.isArray(request.seen) ? { seen: request.seen } : {},
                ...typeof request.continuation === "boolean" ? { continuation: request.continuation } : {}
              },
              signal
            );
            if (!outcome.ok) {
              complete = false;
              continue;
            }
            const result = outcome.result;
            if (Array.isArray(result?.items)) {
              for (const raw of result.items) {
                if (typeof raw !== "object" || raw === null) continue;
                const item = raw;
                if (typeof item.sessionId !== "string") continue;
                items.push({
                  ...item,
                  sessionId: encodeTarget({ nodeId: catalog.nodeId, sessionId: item.sessionId }),
                  nodeId: catalog.nodeId
                });
              }
            }
            if (result?.done !== void 0) {
              hasMore = hasMore || result.done.hasMore === true;
              available = available || result.done.available === true;
              complete = complete && result.done.complete === true;
            }
          }
          if (items.length === 0 && localError !== void 0 && !sawRemote) throw localError;
          if (items.length > 0) yield { type: "matches", items };
          yield { type: "done", hasMore, available, complete };
        })();
      }
      wrapWorkspaceNamespace(namespace) {
        if (typeof namespace !== "object" || namespace === null || !this.claimNamespace("workspace")) {
          return;
        }
        const record = namespace;
        for (const key of Object.keys(record)) {
          const value = record[key];
          if (typeof value !== "function") continue;
          const original = value.bind(namespace);
          const wrapped = (...args) => {
            if (typeof args[0] !== "object" || args[0] === null || typeof args[0].aborted === "boolean") {
              return original(...args);
            }
            const request = args[0];
            const workspaceId = typeof request.workspaceId === "string" ? request.workspaceId : void 0;
            const beforeWorkspaceId = typeof request.beforeWorkspaceId === "string" ? request.beforeWorkspaceId : void 0;
            const sessionId = typeof request.sessionId === "string" ? request.sessionId : void 0;
            const beforeSessionId = typeof request.beforeSessionId === "string" ? request.beforeSessionId : void 0;
            const environmentId = typeof request.environmentId === "string" ? request.environmentId : void 0;
            const remote = workspaceId !== void 0 && decodeWorkspace(workspaceId) !== null || beforeWorkspaceId !== void 0 && decodeWorkspace(beforeWorkspaceId) !== null || sessionId !== void 0 && decodeTarget(sessionId) !== null || beforeSessionId !== void 0 && decodeTarget(beforeSessionId) !== null || environmentId !== void 0 && decodeEnvironment(environmentId) !== null || key === "create" && typeof request.path === "string" && this.isRemotePath(request.path) || key === "checkResources" && Array.isArray(request.resources) && request.resources.some(
              (resource) => typeof resource === "object" && resource !== null && typeof resource.path === "string" && this.isRemotePath(resource.path)
            );
            if (!remote) return original(...args);
            return this.routeWorkspaceNamespace(key, request, original, args);
          };
          this.replaceNamespaceMethod(record, key, wrapped);
        }
      }
      async routeWorkspaceNamespace(key, request, original, args) {
        const workspaceId = typeof request.workspaceId === "string" ? request.workspaceId : void 0;
        const beforeWorkspaceId = typeof request.beforeWorkspaceId === "string" ? request.beforeWorkspaceId : void 0;
        const sessionId = typeof request.sessionId === "string" ? request.sessionId : void 0;
        const beforeSessionId = typeof request.beforeSessionId === "string" ? request.beforeSessionId : void 0;
        const environmentId = typeof request.environmentId === "string" ? request.environmentId : void 0;
        const decodedWorkspace = workspaceId === void 0 ? null : decodeWorkspace(workspaceId);
        const decodedSession = sessionId === void 0 ? null : decodeTarget(sessionId);
        if (key === "create") {
          if (typeof request.path === "string" && this.isRemotePath(request.path)) {
            return this.errorResult(
              "workspace/remote-workspace-readonly",
              "Remote workspaces cannot be added, renamed or deleted from this PC"
            );
          }
          return original(...args);
        }
        if (key === "checkResources") {
          if (!Array.isArray(request.resources)) return original(...args);
          const local = request.resources.filter((resource) => {
            const path = typeof resource === "object" && resource !== null && typeof resource.path === "string" ? resource.path : void 0;
            return path === void 0 || !this.isRemotePath(path);
          });
          if (local.length === 0) return { ok: true, value: { unavailable: [] } };
          const result = await original({ ...request, resources: local }, ...args.slice(1));
          if (local.length === request.resources.length) return result;
          if (result?.ok === true) return { ok: true, value: { unavailable: [] } };
          return result;
        }
        if (key === "create" || key === "initializeDefault") return original(...args);
        if (key === "rename" || key === "delete" || key === "insertBefore" || key === "updateEnvironment") {
          const touchesRemote2 = decodedWorkspace !== null || beforeWorkspaceId !== void 0 && decodeWorkspace(beforeWorkspaceId) !== null || environmentId !== void 0 && decodeEnvironment(environmentId) !== null;
          if (touchesRemote2) {
            return this.errorResult(
              "workspace/remote-workspace-readonly",
              "Remote workspaces and environments are read-only on this PC"
            );
          }
          return original(...args);
        }
        if (key === "archiveSession" || key === "unarchiveSession") {
          if (decodedSession === null) return original(...args);
          const encoded = encodeTarget({
            nodeId: decodedSession.nodeId,
            sessionId: decodedSession.sessionId
          });
          const response = await this.performRemoteAction(decodedSession.nodeId, {
            action: key === "archiveSession" ? "archive" : "unarchive",
            sessionId: decodedSession.sessionId,
            ...key === "archiveSession" && request.stopActivity === true ? { stopActivity: true } : {}
          });
          if (!response.ok) return response;
          this.archivedOverrides.set(encoded, key === "archiveSession");
          if (key === "archiveSession") this.pinnedOverrides.set(encoded, false);
          this.invalidateWorkspaceCache();
          this.notifyWorkspaces();
          return { ok: true, value: { archivedSessionIds: this.currentArchived() } };
        }
        if (key === "pinSession" || key === "unpinSession") {
          if (decodedSession === null) return original(...args);
          const encoded = encodeTarget({
            nodeId: decodedSession.nodeId,
            sessionId: decodedSession.sessionId
          });
          const response = await this.performRemoteAction(decodedSession.nodeId, {
            action: key === "pinSession" ? "pin" : "unpin",
            sessionId: decodedSession.sessionId
          });
          if (!response.ok) return response;
          this.pinnedOverrides.set(encoded, key === "pinSession");
          if (key === "pinSession") this.archivedOverrides.set(encoded, false);
          this.invalidateWorkspaceCache();
          this.notifyWorkspaces();
          return { ok: true, value: { pinnedSessionIds: this.currentPinned() } };
        }
        if (key === "insertSessionBefore") {
          if (decodedWorkspace !== null) {
            if (decodedSession === null || decodedSession.nodeId !== decodedWorkspace.nodeId) {
              return this.errorResult(
                "invalid-request",
                "session does not belong to the remote workspace"
              );
            }
            const decodedBefore = beforeSessionId === void 0 ? null : decodeTarget(beforeSessionId);
            if (beforeSessionId !== void 0 && decodedBefore?.nodeId !== decodedWorkspace.nodeId) {
              return this.errorResult("invalid-request", "reorder anchor must belong to the same PC");
            }
            const response = await this.performRemoteAction(decodedWorkspace.nodeId, {
              action: "reorder",
              workspaceId: decodedWorkspace.workspaceId,
              sessionId: decodedSession.sessionId,
              ...decodedBefore === null ? {} : { beforeSessionId: decodedBefore.sessionId }
            });
            if (!response.ok) return response;
            await this.host.refresh();
            return {
              ok: true,
              value: {
                workspace: this.remoteWorkspaceView(
                  decodedWorkspace.nodeId,
                  decodedWorkspace.workspaceId
                )
              }
            };
          }
          if (decodedSession !== null) {
            return this.errorResult(
              "workspace/remote-workspace-readonly",
              "Remote sessions stay ordered inside their owning Workspace"
            );
          }
          return original(...args);
        }
        if (key === "archiveAllSessions") {
          if (decodedWorkspace === null) return original(...args);
          const catalog = this.remoteCatalogs().find((item) => item.nodeId === decodedWorkspace.nodeId);
          const rawIds = catalog?.workspaces.find((item) => item.id === decodedWorkspace.workspaceId)?.sessionIds ?? [];
          const newlyArchivedSessionIds = [];
          for (const rawId of rawIds) {
            const encoded = encodeTarget({
              nodeId: decodedWorkspace.nodeId,
              sessionId: rawId
            });
            const before = this.archivedOverrides.get(encoded) ?? false;
            if (before) continue;
            const response = await this.performRemoteAction(decodedWorkspace.nodeId, {
              action: "archive",
              sessionId: rawId
            });
            if (!response.ok) return response;
            this.archivedOverrides.set(encoded, true);
            this.pinnedOverrides.set(encoded, false);
            newlyArchivedSessionIds.push(encoded);
          }
          this.invalidateWorkspaceCache();
          this.notifyWorkspaces();
          return {
            ok: true,
            value: {
              archivedSessionIds: this.currentArchived(),
              newlyArchivedSessionIds
            }
          };
        }
        const touchesRemote = decodedWorkspace !== null || decodedSession !== null || environmentId !== void 0 && decodeEnvironment(environmentId) !== null || beforeWorkspaceId !== void 0 && decodeWorkspace(beforeWorkspaceId) !== null;
        if (touchesRemote) {
          return this.errorResult(
            "workspace/remote-workspace-readonly",
            `Remote workspace action ${key} is not supported on this PC`
          );
        }
        return original(...args);
      }
      isRemotePath(path) {
        const normalized = normalizePath(path);
        const snapshot = this.host.catalog.getSnapshot();
        for (const peer of snapshot.peers) {
          const catalog = peer.catalog;
          if (catalog === void 0) continue;
          const paths = [
            ...catalog.workspaces.map((workspace) => workspace.path),
            ...catalog.sessions.map((session) => session.cwd),
            ...catalog.subagents.map((session) => session.cwd)
          ];
          for (const candidate of paths) {
            if (candidate === void 0) continue;
            const root = normalizePath(candidate);
            if (normalized === root || normalized.startsWith(`${root}/`)) return true;
          }
        }
        return false;
      }
      dispose() {
        for (const presentation of this.interactionPresentations.values()) {
          presentation.abort.abort();
          presentation.releaseOwner();
        }
        this.interactionPresentations.clear();
        this.suppressedInteractions.clear();
        this.remoteEventListeners.clear();
        if (this.adapterTimer !== void 0) clearInterval(this.adapterTimer);
        this.adapterTimer = void 0;
        for (const id of this.blockedOffline) this.composerBlocks?.set(id, void 0);
        this.blockedOffline.clear();
        for (const undo of this.adapterUndo.splice(0).reverse()) undo();
        this.offCatalog();
        for (const session of this.sessions.values()) session.dispose();
        this.sessions.clear();
        for (const undo of this.uninstall.splice(0).reverse()) undo();
        this.rows.clear();
        this.active.set(null);
      }
    };
    function encodeProjectionValues(nodeId, values) {
      const catalog = values.subagentCatalog;
      if (!Array.isArray(catalog)) return values;
      let changed = false;
      const entries = catalog.map((entry) => {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return entry;
        const record = entry;
        if (record.mode === "external" || typeof record.id !== "string" || record.id.startsWith(REMOTE_ID_PREFIX)) {
          return entry;
        }
        changed = true;
        return { ...record, id: encodeTarget({ nodeId, sessionId: record.id }) };
      });
      return changed ? { ...values, subagentCatalog: entries } : values;
    }
    function installRemoteSessionBridge(scope, host, translate) {
      try {
        const native = scope.get("sessions");
        if (native === void 0 || native === null) return null;
        const bridge = new RemoteSessionBridge(native, host, scope, translate);
        scope.effect(() => () => bridge.dispose(), "remote agents native session bridge");
        return bridge;
      } catch (error) {
        console.warn(
          "[remote-agents] native session bridge unavailable:",
          error instanceof Error ? error.message : error
        );
        return null;
      }
    }

    // packages/plugin-remote-agents/src/client/activities.ts
    function itemStatus(row) {
      if (row.attention) return "attention";
      if (row.running) return "running";
      if (row.status === "archived") return "canceled";
      return "done";
    }
    function buildSource(kind, services, host, t) {
      const sources = /* @__PURE__ */ new Map();
      return (sessionId) => {
        const existing = sources.get(sessionId);
        if (existing !== void 0) return existing;
        let snapshot = [];
        let signature = "";
        let timer;
        const listeners = /* @__PURE__ */ new Set();
        let inFlight = false;
        const clearRows = () => {
          if (snapshot.length === 0) return;
          signature = "[]";
          snapshot = [];
          for (const listener of [...listeners]) listener();
        };
        const load = async () => {
          if (inFlight) return;
          inFlight = true;
          try {
            const hostState = host.state.getSnapshot();
            if (!hostState.configured || hostState.error !== void 0) {
              clearRows();
              return;
            }
            const decoded = decodeRemoteSessionId(sessionId);
            const result = await fetchRelations(decoded?.sessionId ?? sessionId, {
              ...decoded === null ? {} : { nodeId: decoded.nodeId }
            });
            const rows = result.kind === "lead" && kind === "lead" || result.kind === "helper" && kind === "helper" ? result.rows : [];
            const next = rows.map((row) => {
              let onClick = () => void 0;
              onClick = () => {
                const localNodeId = host.state.getSnapshot().localNodeId;
                if (row.nodeId === localNodeId) {
                  remoteSelection.set(null);
                  clearRemoteReturn();
                  services.layout?.selectPanel(null);
                  openLocalSession(services, row.sessionId);
                  return;
                }
                clearRemoteReturn();
                const target = {
                  nodeId: row.nodeId,
                  sessionId: row.sessionId,
                  title: row.title,
                  ...row.clusterId === void 0 ? {} : { clusterId: row.clusterId },
                  ...row.profileId === void 0 ? {} : { profileId: row.profileId },
                  ...row.instanceId === void 0 ? {} : { instanceId: row.instanceId },
                  ...row.workspaceId === void 0 ? {} : { workspaceId: row.workspaceId },
                  ...row.role === void 0 ? {} : { role: row.role },
                  ...row.leadSessionId === void 0 ? {} : { leadSessionId: row.leadSessionId },
                  ...row.taskId === void 0 ? {} : { taskId: row.taskId }
                };
                remoteSelection.set(target);
                if (services.uiWorkspace?.openSession !== void 0) {
                  services.uiWorkspace.openSession(
                    encodeRemoteSessionId({ nodeId: row.nodeId, sessionId: row.sessionId })
                  );
                } else {
                  services.layout?.selectPanel(REMOTE_PANEL_ID);
                }
              };
              return {
                id: remoteAddressKey(row),
                status: itemStatus(row),
                text: `${row.title} \xB7 ${row.nodeId}`,
                ...row.updatedAt === void 0 ? {} : { time: row.updatedAt },
                action: { kind: "goto", onClick },
                details: {
                  description: [
                    t("PC: {node}", { node: row.nodeId }),
                    ...row.taskId === void 0 ? [] : [t("Task: {task}", { task: row.taskId })],
                    ...row.attention ? [t("Waiting for owner approval or answer")] : []
                  ]
                }
              };
            });
            const nextSignature = JSON.stringify([
              next.map((item) => [
                item.id,
                item.status,
                item.text,
                item.time,
                item.details.description
              ]),
              rows.map((row) => [
                row.role ?? "",
                row.leadSessionId ?? "",
                row.taskId ?? "",
                row.workspaceId ?? ""
              ])
            ]);
            if (nextSignature !== signature) {
              signature = nextSignature;
              snapshot = next;
              for (const listener of [...listeners]) listener();
            }
          } catch {
            clearRows();
          } finally {
            inFlight = false;
          }
        };
        const source = {
          getSnapshot: () => snapshot,
          subscribe(listener) {
            listeners.add(listener);
            if (timer === void 0) {
              void load();
              timer = setInterval(() => void load(), 5e3);
            }
            return () => {
              listeners.delete(listener);
              if (listeners.size === 0 && timer !== void 0) {
                clearInterval(timer);
                timer = void 0;
              }
            };
          }
        };
        sources.set(sessionId, source);
        return source;
      };
    }
    function createActivityDefinitions(services, host, t = translateEn) {
      const leadSource = buildSource("lead", services, host, t);
      const helperSource = buildSource("helper", services, host, t);
      return [
        {
          id: "remote-agents",
          order: 210,
          title: () => t("Remote subordinary agents"),
          observe: (sessionId) => leadSource(sessionId)
        },
        {
          id: "remote-agents-lead",
          order: 211,
          title: () => t("Lead agent"),
          observe: (sessionId) => helperSource(sessionId)
        }
      ];
    }

    // packages/plugin-remote-agents/src/client/surfaces.ts
    var name = "@dsh-studio/plugin-remote-agents";
    function service(scope, name2) {
      try {
        return scope.get(name2);
      } catch {
        return void 0;
      }
    }
    function registerClientSurfaces(ctx, host, t, components) {
      const bridge = new Store(null);
      ctx.inject(["sessions"], (scope) => {
        const instance = installRemoteSessionBridge(scope, host, t);
        if (instance === null) return;
        bridge.set(instance);
        scope.effect(
          () => () => {
            if (bridge.getSnapshot() === instance) bridge.set(null);
          },
          "remote agents native session bridge holder"
        );
      });
      ctx.inject(["slots", "layout", "uiWorkspace"], (scope) => {
        const slots = service(scope, "slots");
        const layout = service(scope, "layout");
        if (slots === void 0 || layout === void 0) return;
        const uiWorkspace = service(scope, "uiWorkspace");
        const services = { layout, uiWorkspace, bridge };
        let release;
        const sync = () => {
          const wanted = workspacesFlag.getSnapshot() && host.state.getSnapshot().configured;
          if (wanted && release === void 0) {
            release = slots.inject(
              "sidebar.workspaces.header.action",
              () => slots.register(
                { name: "sidebar.workspaces.header.action", id: "remote-agents.groups" },
                (() => components.groups(services))
              )
            );
          } else if (!wanted && release !== void 0) {
            release();
            release = void 0;
          }
        };
        scope.effect(() => {
          const offFlag = workspacesFlag.subscribe(sync);
          const offState = host.state.subscribe(sync);
          sync();
          return () => {
            offFlag();
            offState();
            release?.();
            release = void 0;
          };
        }, "remote agents workspace groups");
      });
      ctx.inject(["sessionPanelActivities", "slots", "layout", "uiWorkspace"], (scope) => {
        const activities = service(scope, "sessionPanelActivities");
        if (activities === void 0) return;
        const layout = service(scope, "layout");
        const uiWorkspace = service(scope, "uiWorkspace");
        const definitions = createActivityDefinitions({ layout, uiWorkspace }, host, t);
        let registered = false;
        let disposers = [];
        const disposeActivities = () => {
          for (const dispose of disposers.splice(0)) dispose();
          registered = false;
        };
        const sync = () => {
          const configured = host.state.getSnapshot().configured;
          if (configured && !registered) {
            registered = true;
            disposers = definitions.map((definition) => activities.register(definition));
          } else if (!configured && registered) {
            disposeActivities();
          }
        };
        scope.effect(() => {
          const off = host.state.subscribe(sync);
          sync();
          return () => {
            off();
            disposeActivities();
          };
        }, "remote agents activities");
      });
      ctx.inject(["slots"], (scope) => {
        const slots = service(scope, "slots");
        if (slots === void 0) return;
        const SettingsComponent = () => components.settings();
        scope.effect(
          () => slots.inject(
            "settings.section",
            () => slots.register(
              {
                name: "settings.section",
                id: "remote-agents",
                order: 210,
                label: () => t("Remote agents")
              },
              SettingsComponent
            )
          ),
          "remote agents settings section"
        );
      });
    }

    // packages/plugin-remote-agents/src/client/workspace-indicator.tsx
    var import_client9 = require("@deepseek-ai/dsh-client-ui-primitives/client");
    var import_react8 = require("react");
    var import_react_dom = require("react-dom");

    // packages/plugin-remote-agents/src/client/tree.ts
    function matches(value, query) {
      return query.trim() === "" || value.toLowerCase().includes(query.trim().toLowerCase());
    }
    function byActivity(left, right) {
      const rank = (row) => row.attention ? 0 : row.running ? 1 : row.archived ? 3 : 2;
      return rank(left) - rank(right) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0);
    }
    function buildCatalogTree(catalog, query, keyPrefix) {
      const sessions = catalog?.sessions ?? [];
      const rows = [];
      for (const workspace of catalog?.workspaces ?? []) {
        const workspaceMatches = matches(workspace.title, query);
        const matchingSessions = sessions.filter((session) => session.workspaceId === workspace.id && matches(session.title, query)).sort(byActivity);
        if (query.trim() !== "" && !workspaceMatches && matchingSessions.length === 0) continue;
        rows.push({
          key: `${keyPrefix}:${workspace.id}`,
          workspace,
          sessions: matchingSessions
        });
      }
      return rows;
    }

    // packages/plugin-remote-agents/src/client/workspace-indicator.tsx
    var import_jsx_runtime11 = require("react/jsx-runtime");
    var ICON_PATHS = {
      chevron: "m5 9.5 7 7 7-7",
      monitor: "M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm5 14h8M12 16v4"
    };
    function RgIcon(props) {
      return /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(
        "svg",
        {
          className: props.className,
          width: props.size ?? 13,
          height: props.size ?? 13,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: "1.8",
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
          children: /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("path", { d: ICON_PATHS[props.name] })
        }
      );
    }
    function relativeTime3(updatedAt) {
      if (updatedAt === void 0) return "";
      const age = Date.now() - updatedAt;
      if (age < 6e4) return "now";
      if (age < 36e5) return `${Math.floor(age / 6e4)}m`;
      if (age < 864e5) return `${Math.floor(age / 36e5)}h`;
      return `${Math.floor(age / 864e5)}d`;
    }
    function contactText2(lastContact, t) {
      if (lastContact === null) return t("no contact yet");
      try {
        return new Date(lastContact).toLocaleString();
      } catch {
        return new Date(lastContact).toISOString();
      }
    }
    function SessionState(props) {
      const { row, reachable } = props;
      if (row.archived) return /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { className: "ra-rg-slot" });
      if (row.attention) {
        return /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { className: "ra-rg-slot", children: /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(import_client9.StateDot, { state: "warning" }) });
      }
      if (reachable && row.running) {
        return /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { className: "ra-rg-slot", children: /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(import_client9.StateDot, { state: "ongoing" }) });
      }
      return /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { className: "ra-rg-slot" });
    }
    function useSidebarListArea() {
      const [target, setTarget] = (0, import_react8.useState)(null);
      (0, import_react8.useEffect)(() => {
        const locate = () => [...document.querySelectorAll("[data-sidebar-list-area]")].find(
          (element) => element.getClientRects().length > 0
        ) ?? null;
        setTarget(locate());
        const observer = new MutationObserver(() => {
          const next = locate();
          if (next !== null) setTarget((current) => current === next ? current : next);
        });
        observer.observe(document.body, { childList: true, subtree: true });
        return () => observer.disconnect();
      }, []);
      return target;
    }
    function RemoteWorkspaceGroups(props) {
      const { host, services, t } = props;
      const state = (0, import_react8.useSyncExternalStore)(host.state.subscribe, host.state.getSnapshot);
      const catalog = (0, import_react8.useSyncExternalStore)(host.catalog.subscribe, host.catalog.getSnapshot);
      const selected = (0, import_react8.useSyncExternalStore)(remoteSelection.subscribe, remoteSelection.getSnapshot);
      const bridged = (0, import_react8.useSyncExternalStore)(services.bridge.subscribe, services.bridge.getSnapshot) !== null;
      const target = useSidebarListArea();
      const [mount, setMount] = (0, import_react8.useState)(null);
      const [collapsedPcs, setCollapsedPcs] = (0, import_react8.useState)(/* @__PURE__ */ new Set());
      const [collapsedWorkspaces, setCollapsedWorkspaces] = (0, import_react8.useState)(/* @__PURE__ */ new Set());
      (0, import_react8.useEffect)(() => {
        if (target === null || !state.configured) return;
        const element = document.createElement("div");
        element.className = "ra-rg-root";
        element.setAttribute("data-ra-sidebar-groups", "");
        const ensureFirst = () => {
          if (!element.isConnected) target.insertBefore(element, target.firstChild);
          else if (target.firstElementChild !== element) target.insertBefore(element, target.firstChild);
        };
        ensureFirst();
        setMount(element);
        const observer = new MutationObserver(ensureFirst);
        observer.observe(target, { childList: true });
        return () => {
          observer.disconnect();
          element.remove();
          setMount(null);
        };
      }, [target, state.configured]);
      if (mount === null || !state.configured || bridged) return null;
      const leaderId = state.cluster?.leaderId ?? state.admin?.leaderId ?? null;
      const toggle = (setter, value) => {
        setter((previous) => {
          const next = new Set(previous);
          if (next.has(value)) next.delete(value);
          else next.add(value);
          return next;
        });
      };
      const content = /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("div", { className: "ra-rg", children: catalog.loaded && catalog.peers.length === 0 ? null : catalog.peers.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("div", { className: "ra-rg-empty", children: state.configured ? t("Loading PCs\u2026") : null }) : catalog.peers.map((peer) => {
        const attention = peer.reachable && [...peer.catalog?.sessions ?? [], ...peer.catalog?.subagents ?? []].some(
          (row) => row.attention
        );
        const tone = !peer.reachable ? "offline" : attention ? "attention" : "online";
        const status = peer.reachable ? t("Online") : t("Offline");
        const label = peer.catalog?.hostName?.trim() || peer.label || peer.nodeId;
        const lastContact = contactText2(peer.lastContact, t);
        const collapsed = collapsedPcs.has(peer.nodeId);
        const tree = buildCatalogTree(peer.catalog, "", peer.nodeId);
        const role = peer.nodeId === leaderId ? t("leader") : peer.roles?.worker ? t("worker") : peer.roles?.voter ? t("voter") : "";
        return /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)(
          "div",
          {
            className: `ra-rg-pc${peer.reachable ? "" : " offline"}`,
            "data-ra-pc": peer.nodeId,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)(
                "button",
                {
                  type: "button",
                  className: `ra-rg-pc-head${peer.reachable ? "" : " offline"}`,
                  "aria-expanded": !collapsed,
                  title: t("{label}: {status} \xB7 last contact {time}", {
                    label,
                    status,
                    time: lastContact
                  }),
                  onClick: () => {
                    toggle(setCollapsedPcs, peer.nodeId);
                  },
                  children: [
                    /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(RgIcon, { name: "chevron", className: "ra-rg-chev", size: 12 }),
                    /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(RgIcon, { name: "monitor", className: "ra-rg-pc-icon", size: 14 }),
                    /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { className: "ra-rg-pc-name", children: label }),
                    role === "" ? null : /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { className: "ra-rg-role", children: role }),
                    /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("span", { className: "ra-rg-pc-status", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { className: `ra-rg-dot ${tone}`, "aria-hidden": "true" }),
                      status.toLowerCase()
                    ] })
                  ]
                }
              ),
              collapsed ? null : tree.length === 0 ? peer.reachable ? /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("div", { className: "ra-rg-empty", children: t("No workspaces reported") }) : null : tree.map(({ key, workspace, sessions }) => {
                const workspaceCollapsed = collapsedWorkspaces.has(key);
                const folderActive = sessions.some((row) => {
                  const target2 = targetFromSession(row, peer.catalog);
                  return selected?.nodeId === target2.nodeId && selected.sessionId === target2.sessionId;
                });
                return /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("div", { className: "ra-rg-workspace", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)(
                    "button",
                    {
                      type: "button",
                      className: "ra-rg-ws-row",
                      "aria-expanded": !workspaceCollapsed,
                      title: workspace.path,
                      onClick: () => toggle(setCollapsedWorkspaces, key),
                      children: [
                        /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { className: `ra-rg-slot ra-rg-folder${folderActive ? " active" : ""}`, children: workspaceCollapsed ? /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(import_client9.IconFolderCloseRegular, { size: 16 }) : /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(import_client9.IconFolderOpenRegular, { size: 16 }) }),
                        /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { className: "ra-rg-slot ra-rg-chev", children: /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(
                          import_client9.IconTriangleRightFillRegular,
                          {
                            className: `ra-rg-arrow${workspaceCollapsed ? "" : " open"}`,
                            size: 14
                          }
                        ) }),
                        /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { className: "ra-rg-ws-name", children: workspace.title })
                      ]
                    }
                  ),
                  workspaceCollapsed ? null : sessions.map((row) => {
                    const target2 = targetFromSession(row, peer.catalog);
                    const isSelected = selected?.nodeId === row.nodeId && selected.sessionId === row.sessionId;
                    return /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)(
                      "button",
                      {
                        type: "button",
                        className: `ra-rg-sess-row${peer.reachable ? "" : " offline"}${isSelected ? " selected" : ""}`,
                        title: row.title,
                        onClick: () => {
                          clearRemoteReturn();
                          remoteSelection.set(target2);
                          services.layout?.selectPanel(REMOTE_PANEL_ID);
                        },
                        children: [
                          /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(SessionState, { row, reachable: peer.reachable }),
                          /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { className: "ra-rg-sess-title", children: row.title }),
                          /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { className: "ra-rg-sess-time", children: relativeTime3(row.updatedAt) })
                        ]
                      },
                      row.sessionId
                    );
                  })
                ] }, key);
              })
            ]
          },
          peer.nodeId
        );
      }) });
      return (0, import_react_dom.createPortal)(content, mount);
    }

    // packages/plugin-remote-agents/src/client/index.tsx
    var import_jsx_runtime12 = require("react/jsx-runtime");
    function installStyles(ctx) {
      if (typeof document === "undefined") return;
      ctx.effect(() => {
        const existing = document.getElementById("dsh-studio-remote-agents-style");
        if (existing !== null) return () => void 0;
        const style = document.createElement("style");
        style.id = "dsh-studio-remote-agents-style";
        style.textContent = CLIENT_CSS;
        document.head.appendChild(style);
        return () => style.remove();
      }, "remote agents styles");
    }
    function apply(ctx) {
      installStyles(ctx);
      const t = registerLocale(ctx, ctx.get("locale"));
      const host = createHostRuntime();
      host.start();
      ctx.effect(
        () => () => {
          host.stop();
        },
        "remote agents host polling"
      );
      registerClientSurfaces(ctx, host, t, {
        groups: (services) => /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(RemoteWorkspaceGroups, { host, services, t }),
        remotePanel: (services) => /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(RemoteSessionPanel, { host, services, t }),
        settings: () => /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(RemoteSettings, { host, t })
      });
      ctx.inject(
        ["slots", "uiWorkspace", "workspaces", "sessions", "shortcuts", "contextMenus", "remote"],
        (scope) => {
          installNativeWorkspacesAdapter({ ctx, scope, host, t });
        }
      );
    }
    return module.exports;
  },
});
