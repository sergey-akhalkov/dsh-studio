# Design

## Desired state

The Desktop mirror remains authoritative for ordinary dependencies and bundles. Pinned third-party
bundles declared by `dsh.json` are an explicit exception: they are part of the default development
setup even when Desktop is stale or lacks them.

`withPinnedBundles` takes the ordinary mirror plan and appends each pinned package before the
requested workspace target. A pinned package replaces any Desktop install entry of the same name,
so an old Desktop commit cannot win over the declared pin. The requested target stays last.

Before building that plan, `runDev` resolves each spec's package name from the development or
Desktop manifest. When neither records the exact spec, it installs the pinned spec into the
development home with the resolved DSH CLI and reads the recorded name back. Installs always use
`DSH_HOME` pointing at the isolated development home; inherited profile markers are already removed
from that environment. A failed fetch or an unrecorded name warns and skips that optional bundle.

`mirrorDependencyRemovals` sees the extended plan, so pinned dependencies and selections are not
cleaned up as development-only drift on the next start. Without a Desktop profile, the existing
development selections are kept and the pinned bundles are inserted before the requested target.

## Risks

- Installing a pinned bundle into the development home fails offline; the warning is intentional
  and does not block plugins that do not need the missing bundle.
- Package names are read from the profile after installation, not derived from repository names,
  so scoped or renamed packages still select correctly.
- A Desktop profile carrying a different commit for the same pinned package is overridden for the
  development host only; the live profile is never written.
