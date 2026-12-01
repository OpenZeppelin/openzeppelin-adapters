---
'@openzeppelin/adapter-midnight': patch
---

Escape and validate the values written to the export bootstrap files. The contract address and private state ID in the exported app's `src/midnight/artifacts.ts` are now written as escaped string literals, after surrounding whitespace is trimmed. The contract address must be a Midnight contract address (68 hex characters starting with `0200`). The private state ID must be 1-128 letters, digits, spaces, `_`, `.`, `:` or `-`. If either value is invalid, `getExportBootstrapFiles` logs an error and returns `null`, as it already does when a value is missing.
