# Integration Review — redesign-owner-access-dock

## Bounded simplification pass (task 1.1)

- **Result:** no safe simplification available. The dock uses the exact composer-dock geometry
  (single centered width axis, four dock insets, elevated menu surface) already shipped by Goal and
  the OpenSpec life line; the disclosure logic is two small exported predicates
  (`shouldAutoExpandOwnerAccess`, `shouldCloseOwnerAccessOnEscape`) shared by the component and its
  tests; the spawned-session mapping is one helper (`ownerAccessSessionEntries`) covering local
  links, plain-text navigation fallback, untitled labels, and remote children; the Host view filter
  is one `lineageChildren(...).filter(campaign)` projection with the four sanitized fields. No
  duplicate selectors, tokens, or redundant state/adapters remain to remove without diverging from
  the approved variant C prototype or weakening the boundary.
