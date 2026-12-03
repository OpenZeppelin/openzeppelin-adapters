---
'@openzeppelin/adapters-vite': patch
---

Carry each adapter fragment's `resolve.alias` through `loadOpenZeppelinAdapterViteConfig`.

The merge took plugins, `resolve.dedupe`, `optimizeDeps` and `ssr.noExternal` from each adapter's
Vite fragment, but not its `resolve.alias`. The returned config, and so `defineOpenZeppelinAdapterViteConfig`,
`defineOpenZeppelinAdapterVitestConfig` and `createOpenZeppelinAdapterIntegration`, only had the
shared `@openzeppelin/relayer-sdk` alias. For `@openzeppelin/adapter-stellar` this meant its
`@stellar/stellar-sdk` alias never reached the app: in an app that pins an older SDK at its root,
the adapter ran on that SDK in the browser instead of its own copy, with no error.

Now every fragment's aliases are in `resolve.alias`, next to the shared entries.

- Your own `resolve.alias` entries still win over an adapter's for the same module, as they do for
  the shared entries. If your config aliases a module an adapter also aliases (for Stellar,
  `@stellar/stellar-sdk`), check that this is what you want.
- Two adapters that alias the same module to different files now fail the config load with an
  error that names both, instead of one silently replacing the other.
- An adapter fragment that declares `resolve.alias` in Vite's array form is refused with an error.
  No published adapter does.

Today only `@openzeppelin/adapter-stellar` declares an alias.
