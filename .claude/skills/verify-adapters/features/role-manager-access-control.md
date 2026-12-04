# Role Manager access control (Stellar)

A user adds a Stellar contract to Role Manager, and adapter-stellar loads its spec, detects
its access-control capabilities, and reads its owner, admin and role members (on-chain reads
plus the access-control indexer). UI Builder does not surface access control, so this is
the only consumer journey that exercises adapter-stellar `capabilities/access-control.ts`
and `access-control/*`. Runs against a disposable Role Manager clone (`VERIFY_CONSUMER=role-manager`).

## Sub-features

- `rm-stellar-add-contract` adds a Stellar Testnet contract by id: schema loaded and access control detected.
- `rm-stellar-roles-read` shows the contract's owner, admin and enumerable roles.
- `rm-stellar-assign-form` opens a role's `Assign` dialog and fills the account, stopping before any wallet signs.

## How to get to it (user POV)

- Empty dashboard: `Add Contract` (or the sidebar `Select Contract` menu, `Add new contract`).
- Dialog `Add Contract`: combobox `Blockchain` → menu item `Stellar`; the network combobox → `Stellar Testnet`; `Contract Name`; `Contract ID` (placeholder `C...`); `Add`. Success shows `Done`; failure shows `Could not load contract`.
- Sidebar `Dashboard` (cards `Roles` / `Authorized Accounts`), `Roles` (list left, details right; `Assign` on enumerable roles only, not Owner or Contract Admin).

## Driving it with drive.sh

Status: **proven (20261204-015029 `adapter`, 20261204-014932 `keep`)**, SF-3 Tests of 006. Every step passed: the contract is added (AccessControl, Ownable, two-step ownership and admin, enumerable roles), selected through the sidebar network, the dashboard shows 7 roles and 6 authorized accounts, the roles page lists Owner, Contract Admin and the enumerable roles, and the `Assign` dialog opens and fills, stopping at `Wallet Disconnected` before signing.

Preconditions:

- Launched with `VERIFY_CONSUMER=role-manager bash scripts/launch.sh` (own clone `.verify-work/role-manager`, port `5181`, run state `.verify-work/run-role-manager/`), and `VERIFY_CONSUMER=role-manager bash scripts/doctor.sh` reports `doctor: healthy`. The doctor lists packed adapters Role Manager does not depend on (Midnight, Solana) as `not used by the consumer`.
- The browser reaches Stellar Testnet Soroban RPC and the access-control indexer configured in adapter-stellar's testnet network config.
- Contract `CAY5WHNBXMBFAFGCGYWZUXLPCSGXNUWQUYATPHDVRDKN2OKKY33OCCKC` exists on testnet. It is the contract adapter-stellar's `test:integration` reads (`test/access-control/indexer-integration.test.ts`): `get_owner`, `get_admin`, `has_role`, `grant_role`, `list_minters` and more.

- **Run.** `VERIFY_CONSUMER=role-manager bash scripts/drive.sh role-manager-stellar-access-control`.
- **Add contract.** Steps `open-add-contract`, `select-stellar-testnet` (the `Contract ID` field appears once the Stellar runtime loaded), `add-contract` (dialog text in `facts.addContractDialog`).
- **Read.** Step `dashboard` (text in `facts.dashboardText`), step `roles` requires `Owner`, `Admin` and `minter` on the Roles page (`facts.rolesText`), step `owner-details` requires a `G…`/`C…` address in the owner's details (`facts.ownerDetails`).
- **Assign form.** Step `assign-dialog` selects the `minter` role, clicks `Assign`, fills the first textbox with a valid `G…` address; dialog text in `facts.assignDialog`. No wallet is connected, so nothing can be signed.
- **Proof.** `.verify-work/evidence/<run-id>/role-manager-stellar-access-control/`: screenshots per step and `result.json` `status: pass`.

## Gotchas

- **Two consumers at once.** UI Builder (`5179`, `.verify-work/run/`) and Role Manager (`5181`, `.verify-work/run-role-manager/`) can run side by side. Every script acts on the consumer `VERIFY_CONSUMER` names (default `ui-builder`), so pass it to `doctor.sh`, `drive.sh` and `cleanup.sh` too.
- **Role Manager pins pnpm 11.29.0** (`packageManager`). `pnpm exec vite` re-executed pnpm and left the server outside the recorded process group, so `launch.sh` runs the app's own `node_modules/.bin/vite`.
- **The sidebar menu item `Add new contract` animates in** and Playwright found it never stable; the journey uses the empty dashboard's `Add Contract` button.
- **The wallet UI remounts once at start.** Role Manager's `WalletStateProvider` remounts its wallet UI tree after the default EVM runtime configures (`App.tsx`), which resets the dashboard and closes an `Add Contract` dialog opened just before. The journey lets the dialog settle and reopens it (fact `addContractDialogReopened`) (run `20261204-013954`).
- **The empty dashboard's `Add Contract` does not select the new contract.** Only the sidebar's dialog passes `onContractAdded` (`Sidebar.tsx`). The journey selects it by switching the sidebar network to `Stellar Testnet`; contracts are listed per network and the first is auto-selected (run `20261204-014405`).
- **Ecosystem choices are menu items**, not options: `getByRole('menuitem', { name: 'Stellar' })`.
- The `Mainnet networks are disabled on this hosted Role Manager` notice is expected (hosted policy); testnets stay available.
- A firewall that holds Chromium shows up here as `Failed to load contract schema`, with `[stellar:contract-load] ... CONTRACT_TYPE_UNAVAILABLE` and `ERR_CONNECTION_RESET` in `console.log`. See the README Gotcha.
