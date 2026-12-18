---
'@openzeppelin/adapter-evm': minor
'@openzeppelin/adapter-polkadot': minor
'@openzeppelin/adapter-stellar': minor
'@openzeppelin/adapter-midnight': minor
---

`amount` form fields accept a base-unit amount as a string, exactly. `formatTransactionData` reads a
string value in an `amount` field as a non-negative integer in base units, such as
`'12345678901234567890'`, and passes it on with no `Number` conversion. A string that is not one
(empty, whitespace, a sign, a decimal point, an exponent, a `0x` prefix) throws `InvalidAmount` from
`@openzeppelin/ui-types`, naming the field, before anything is sent. A number in an `amount` field
behaves as before, and so do other field types and view-function queries. On Midnight, a string for
a `number` parameter above `Number.MAX_SAFE_INTEGER` throws `InvalidAmount` instead of rounding. An
empty string for an optional (`Option` / `Maybe`) parameter still means none.
