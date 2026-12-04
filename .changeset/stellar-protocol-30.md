---
'@openzeppelin/adapter-stellar': major
---

Upgrade to `@stellar/stellar-sdk` 16.4 so contracts with large specs load, and load Stellar Asset
Contracts with their protocol 30 interface.

**Why**

SDK 14 refused any contract spec with more than 50 cases in one enum, union or error enum. Such a
contract failed to load with `XDR Read Error: saw 66 length VarArray, max allowed is 50`. SDK 16
has no such limits (the same goes for more than 10 function inputs, 40 struct fields or 50 event
params), and it reads protocol 30 XDR.

The adapter's own API is the same: no export, subpath or function signature changes. This is a
major release because of what it requires from the app around it.

**What you need to do**

1. **Use Node.js 22 or later.** `@stellar/stellar-sdk` 16 declares `engines.node >=22.0.0`. On an
   older Node the install warns and the SDK fails at runtime. This also applies to apps exported
   from UI Builder with the Stellar adapter.
2. **Raise or remove your own `@stellar/stellar-sdk` pin.** If your app declares the SDK itself,
   move it to `^16.4.1` or drop it. With the adapter's Vite config the browser bundle runs the
   adapter's SDK copy either way, but TypeScript and any Node-side code that imports the SDK
   directly would still get your pinned version, and two copies would be installed.
3. **Keep `@creit.tech/stellar-wallets-kit` on 1.9.x.** The adapter now requires `^1.9.5`. Kit 2.x
   is not supported.
4. **Update `@openzeppelin/adapters-vite`** to the major published together with this release
   (16.0.0), if you use it. Its peer range on this adapter moves to the 7.x line, and it is the
   first version that passes this adapter's `@stellar/stellar-sdk` alias on to your app. Earlier
   versions drop the alias, so with an older SDK pinned at your app root the adapter would run on
   that SDK in the browser. The functions you call are the same, but your whole app, its own
   `@stellar/stellar-sdk` imports and their subpaths included, now builds against the adapter's
   SDK copy; see the `adapters-vite` 16.0.0 changelog.
5. **Re-test what the sections below describe:** inputs that pass numbers as strings, code that
   reads contract loading errors, wallet signing, including hardware wallets, and saved UI Builder
   forms for the `approve` function of a Stellar Asset Contract.

**Dependencies**

| Dependency                        | Before           | After                        |
| --------------------------------- | ---------------- | ---------------------------- |
| `@stellar/stellar-sdk`            | `^14.1.1`        | `^16.4.1`                    |
| `@creit.tech/stellar-wallets-kit` | `^1.8.0`         | `^1.9.5`                     |
| `@stellar/stellar-base`           | (through SDK 14) | `^14.1.0`, declared directly |
| `@stellar/stellar-xdr-json`       | `^23.0.0`        | `^30.0.0`                    |

- `@stellar/stellar-base` is there only for the wallet kit, which declares it as a peer
  dependency. SDK 16 no longer brings it. The adapter never imports it, and the wallet kit modules
  the adapter loads do not pull it into the browser bundle. npm marks the package as deprecated,
  so the install prints a deprecation notice; that is expected.
- Only strings cross the wallet kit boundary (the transaction as XDR going in, the signed XDR
  coming back), so the kit's `stellar-base` 14 and the adapter's SDK 16 never share an object.
- Peer dependencies of the adapter are the same.
- Apps exported from UI Builder get the same four ranges from now on. Apps exported earlier are
  not touched.
- SDK 16 makes its HTTP requests with `fetch` instead of axios.

**Integer inputs are checked more strictly**

SDK 14 accepted some malformed or out-of-range integers and encoded a different number without an
error. SDK 16 rejects them or encodes the right value:

| Input                                | Before (SDK 14)           | Now (SDK 16) |
| ------------------------------------ | ------------------------- | ------------ |
| `"123abc"` as a 32-bit integer       | encoded 123               | rejected     |
| `"0x10"` as a 32-bit integer         | encoded 0                 | encodes 16   |
| one past the unsigned 64-bit maximum | encoded 0                 | rejected     |
| one past the signed 64-bit maximum   | encoded the minimum value | rejected     |

A transaction can no longer carry a silently wrong amount or ID from such an input. Input that
used to go through is now refused, so re-test forms and any stored or scripted inputs that pass
numbers as strings. Values that were valid before encode to the same bytes as before.

The adapter's form parsing already refused integer strings with non-digit characters, so the
first two rows matter for transaction data built without it. The two out-of-range rows apply to
form input as well.

When an argument is rejected, nothing is simulated, signed or sent, and the error names the
argument: `Invalid value for argument 2 ("amount", U64): …`. With the EOA strategy that text
follows the existing `Failed to execute Stellar EOA transaction: ` prefix.

**Contract loading errors**

A contract that cannot be loaded rejects with an `Error` whose `message` is ready to show and
whose `code` says why:

| `code`                      | When                                                                      |
| --------------------------- | ------------------------------------------------------------------------- |
| `CONTRACT_NOT_FOUND`        | No contract with this ID on the selected network                          |
| `CONTRACT_WASM_NOT_FOUND`   | The contract exists, but its Wasm is not available from the network       |
| `CONTRACT_TYPE_UNAVAILABLE` | The contract could not be read from the RPC endpoint                      |
| `SAC_SPEC_UNAVAILABLE`      | The contract is a Stellar Asset Contract and its spec could not be loaded |

- Read `code` from the error object. The error classes are not exported.
- Error messages starting with `NO_WASM:` no longer occur. If you match on that text, switch to
  `code`.
- The adapter first reads what kind of contract the ID points at, and that read now decides the
  outcome. If it fails, the load fails with `CONTRACT_TYPE_UNAVAILABLE`. Before, the adapter went
  on and tried the SDK's generic client.
- A Stellar Asset Contract loads only from the adapter's SAC spec. If that spec cannot be loaded,
  the load fails with `SAC_SPEC_UNAVAILABLE`. It never falls back to the SAC interface built into
  the SDK, which is older.
- Other failures keep the `Failed to load contract: …` message.

**Stellar Asset Contracts**

The adapter now loads the Stellar Asset Contract spec from commit
`4f08d14f8b3e09e195f2cc4aab51c7f8a34f52ea` of `stellar/stellar-asset-contract-spec`, the protocol
30 interface, and encodes it with `@stellar/stellar-xdr-json` 30. What a SAC shows changes:

- The function `trust` is new.
- The fourth input of `approve` is `live_until_ledger`. It was `expiration_ledger`. A saved UI
  Builder form for SAC `approve` stores the old name, so re-test it.
- The event `TransferMuxed` is gone. `TransferWithAmountOnly`, `TransferWithMuxedString`,
  `TransferWithMuxedBytes`, `MintWithAmountOnly`, `MintWithMuxedString` and `MintWithMuxedBytes`
  are new.
- The `to` input of `transfer` is a muxed address (`muxed_address`). It takes `G…` and `C…`
  addresses as before, and also `M…` muxed account addresses.
- `admin`, `set_admin` and the other functions are unchanged.
- Whether a SAC function reads or writes now comes from the SAC interface, not from a simulation.
  `trust` is listed with the write functions; a simulation saw no change and classed it as a read,
  which hid it in UI Builder. The native SAC's `admin` is listed as a read; it was classed as a
  write. Contracts other than SACs are classified as before.

The spec stays pinned to a commit, never a branch. The encoder's WASM still comes from `unpkg.com`,
at the version of `@stellar/stellar-xdr-json` installed in your app. If the spec or the WASM cannot
be loaded, the load fails with `SAC_SPEC_UNAVAILABLE` and the same messages as before. The failure
is logged once, with the URL that failed on the error's `cause`; the separate
`[stellar:sac:spec-source]` and `[stellar:sac:xdr]` log lines are gone.

**Vite config**

`getStellarViteConfig()` returns the same shape. Its `@stellar/stellar-sdk` alias now points at
the SDK's ES module entry inside the adapter's own SDK copy, with the CommonJS entry as the
fallback. The alias also has one entry for each subpath the SDK exports (`@stellar/stellar-sdk/contract`,
`/rpc`, `/base`, `/axios` and the rest), each pointing at that subpath's ES module file in the
same copy, so subpath imports such as the ones `stellar contract bindings typescript` generates
keep building and use the same SDK. The alias is what keeps the adapter on SDK 16 in the browser
when the app root still has an older SDK. It applies to the whole app: your own imports of
`@stellar/stellar-sdk` and its subpaths also get the adapter's copy, unless your Vite config
aliases them itself. Keep using the fragment, directly or through `@openzeppelin/adapters-vite`
16.0.0 or later; earlier versions of `adapters-vite` drop the alias.

The `vite-config` entry is ESM-only for type-checking. Its declarations import Vite's types,
which Vite publishes as ES modules only. A CommonJS file that imports it and type-checks with
`"module": "node16"` or `"node18"` (or `"nodenext"` before TypeScript 5.8) and
`skipLibCheck: false` gets `TS1479`. This was already the case before 7.0.0, and
`@openzeppelin/adapters-vite` behaves the same. Run-time behavior is not affected. Write the Vite
config as an ES module (`vite.config.mts`, or a package with `"type": "module"`), or set
`skipLibCheck: true`.

**Not supported**

Muxed contract addresses (`W…`) are refused, as before. They need SDK 17.
