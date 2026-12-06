# DEX indexer code promotion — 2026-12-06

The CATE-20 v3 and draft DEX v1 record parser and deterministic pool reducer
were promoted to Devnet, Testnet, then Mainnet indexers. **DEX activation is
unset on all three networks**: no live pool or trade was enabled by this
release. Native CATE is not a DEX pool asset.

## Source and artifact

- Source commit: `74aa8c483ae19da9274bf31629a656d632e66b51` in `catecash/catecash-token`.
- Source-only build context: `Dockerfile`, `package.json`, and `src/`.
  SHA-256 of the transferred tarball:
  `4b3e16e245b4c2e5086b2f962f4f835f205f5c5ed942840fd3796a64fee0bd75`.
  The context did not contain local keys, RPC cookies, credentials, or data.
- The ARM64 image was built on Devnet with the existing `node:22-alpine`
  base and `--pull=never`. Immutable image ID:
  `2c624e08483ceb7ddc7ecd810d9eb4b27a91491d14e42e5dce5e40533ded62de`.
- The OCI archive SHA-256 was
  `38648dea232e75802e152a888c6f25dece9cc2936ec79fa10ba1065234da9b60`.
  All nine `blobs/sha256/*` members matched their names. The archive hash
  matched after transfer to Testnet and Mainnet, and each imported image had
  the same immutable ID and ARM64 architecture.

## Verification and rollout

`npm test` passed 13 tests, covering record encoding, pool transitions,
conservation, slippage rejection, deadlines, nonces, ordering, and replay.
`cargo +1.91.0 test --offline` passed the transaction writer test, including
CAT2 and CATD carrier signatures. `git diff --check` passed. The built
container decoded a 58-byte DEX create record before promotion.

| Network | Indexer host | Verification after restart |
| --- | --- | --- |
| Devnet | `157.90.173.220` | Expected image ID; genesis `6b9c4d78…`; scanned height and tip both 43,992; `error: null`; known wallet CTEST and ABC balances returned; DEX activation null. |
| Testnet | `91.99.162.121` | Expected image ID; genesis `15999c77…`; scanned height and tip both 43,442; `error: null`; ABIO and IOSROUND remained indexed; zero pools; public relay HTTP 200; DEX activation null. |
| Mainnet | `178.104.149.171` | Expected image ID; genesis `050bf747…`; scanned height and tip both 40,939; `error: null`; zero pools; public relay HTTP 200; DEX activation null. |

The Mainnet `ABC` balances checksum before and after restart was identical:
`9ce5c5fcce3a3e14882ca3a0ab4747b0f6ce01fc76ed4be8779c8711cce51569`.
The indexer listeners and Zebra RPC remained on host loopback. Existing
read-only RPC cookie mounts and data volumes were preserved.

Each host has its prior unit and `index.json.state` snapshot under
`/var/backups/catecash-token/dex-74aa8c4/`. The prior container image remains
available. Rollback consists of restoring the saved unit, reloading systemd,
and restarting the indexer; the checkpoint can be replayed. Do not set
`DEX_ACTIVATION_HEIGHT` as part of rollback.

## Activation gate

This promotion installed the parser and reducer only. Before choosing an
activation height for any network, publish independent byte-level vectors and
state roots, run a second independent replay, rehearse funded create/add/swap/
remove and reorganization behavior on Devnet and Testnet, and complete an
independent security review. Announce the genesis and activation height to
wallets and indexers as one immutable protocol version.
