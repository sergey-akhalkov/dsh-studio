import { PINNED_DSH_VERSION } from './contract.js'

/** DSH version the vendored `ui-workspace` source was copied from. */
export const UPSTREAM_VERSION = PINNED_DSH_VERSION
export const UPSTREAM_PACKAGE = '@deepseek-ai/dsh-client-ui-workspace'
export const VENDOR_MANIFEST = 'vendor-manifest.json'

/** SHA-256 of vendor-manifest.json; see native-workspaces/README.md for the pin procedure. */
export const SOURCE_FINGERPRINT = '12618dbf022032dd27844cbf62afee427b48ca632a5416b9e9f3a5bf67f7e9ee'

/** FNV-1a fingerprint of REQUIRED_CONTRACT at DSH 0.4.0-rc.1. */
export const CONTRACT_FINGERPRINT = 'c90f0bb3ccb7bd6b'
