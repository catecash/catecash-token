# Catecash fungible token reference

This is an isolated prototype for a **fungible token protocol on transparent
Catecash transactions**. It does not change the existing Catecash node, browser
wallet, website, ZINC fork, or ordinal tools fork. It is not a live token,
launchpad, transaction writer, or indexer.

The reference code defines three operations: `deploy`, `mint`, and `transfer`.
Each operation is canonical JSON of at most 512 UTF-8 bytes. Mint and transfer
records carry a secp256k1 account public key, a signature, and an account nonce.
The signature includes the Catecash genesis hash as a domain separator, so an
operation signed for testnet cannot authorize a mainnet operation. Amounts use
integer base units; the `dec` field only controls display.

An indexer must obtain records from **verified transparent Catecash blocks** and
pass them in block, transaction, and carrier record order. The reference reducer sorts
those positions and produces balances. A production indexer must independently
validate the transaction carrier, handle chain reorganizations, and report
confirmation depth. Records supplied directly to this library are assumed to
have passed those chain checks.

## Transparent carrier decision

The existing Catecash wallet only sends transparent CATE and does not attach
arbitrary token records. A standard transparent `OP_RETURN` is too small for a
complete signed transfer. The next prototype will test a separate, opt-in
transaction writer using a transparent script inscription, followed by a
read-only decoder. It will not modify the current wallet or node. The exact
carrier and its relay and fee rules are **not finalized** until a Catecash
testnet round trip proves them.

This token is an application-level balance convention. Catecash consensus
validates CATE transactions, not these token balances. A user must verify an
indexer's rules and chain view before relying on any balance.

Run `npm test` with Node.js 20 or newer. The package has no external
dependencies and does not connect to a node or store keys.
