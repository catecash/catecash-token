# Catecash CATE-20 transparent token tools

This local repository contains a compact transparent transaction carrier, a
separate Rust transaction writer, and a Catecash Zebra block indexer. It does
not modify the browser wallet. See [SPEC.md](SPEC.md) for the encoded version
field, exact layouts, and future format compatibility rule.

The indexer also contains the draft [CATE-20 DEX v1](https://github.com/catecash/catecash-dex/blob/main/SPEC.md)
record parser and pool reducer for version 3 token pairs. DEX records are inert
unless `DEX_ACTIVATION_HEIGHT` is set for the selected network. No activation
height is configured in the hosted service units; a code rollout alone does
not open a live pool. Native CATE is not a DEX pool asset.

Devnet indexer code now accepts the [confirmed-intent record](../catecash-dex/confirmed-intent-devnet.md)
from its configured start height by default, or from `INTENT_ACTIVATION_HEIGHT`
when set. An accepted intent consumes the seller's CATE-20 nonce and appears
in `/state` and `GET /intent/INTENT_TXID`. Through its inclusive expiry block,
same-ticker transfers and other seller debits are inert; other ticker transfers
remain valid. A matching confirmed fill moves the accepted amount once, using
the accepted intent's terms without another seller balance or nonce check.
The relay reports the intent as `filled` with its buyer and fill transaction.
`GET /balance/ADDRESS` also reports `activeIntents` as an array of
`{ticker, txid, expiryHeight}` for that address at `scannedHeight`; callers
must check `scannedHeight === tip` before relying on an empty array.
The indexer rescans older checkpoints once to recover fill records; it rejects
a checkpoint whose intent activation setting differs. Testnet and Mainnet
intent and fill records use distinct network tags `02` and `03`. Both remain
inactive until an explicit future `INTENT_ACTIVATION_HEIGHT` is configured.

Requirements: Node.js 20+, Rust 1.91 and local `../catecash-zebra/vendor`
crates for the writer, plus Catecash Zebra JSON-RPC with `getblock` verbosity
3, `getaddressutxos`, `getrawtransaction`, and `sendrawtransaction`.

## Write an operation

Keep a 32-byte hex transparent private key in `local/transparent-key` with
mode 600. The writer also accepts an owner-only Catecash miner JSON key file
containing `network` and `private_key_wif`. `local/` is ignored by Git and
Docker. The writer reads the file directly; the key is never a command-line
argument or environment variable.

Examples, each in its own JSON file:

```json
{"op":"deploy-standard","tick":"CATE"}
{"op":"transfer","tick":"CATE","amt":"100000000","n":"0","to":"RECIPIENT_P2PKH_ADDRESS"}
```

The standard deployment assigns 42,000,000,000 displayed tokens, or
4,200,000,000,000,000,000 base units at eight fixed decimals, to the creator.
The transfer example sends one displayed token. There is no later mint. The
transfer nonce is the creator account's current nonce, which starts at zero.
`to` may be a Catecash P2PKH address on the selected network or a lowercase
20-byte hex hash. Amounts are integer base units; decimals affect display.

```sh
node src/cli.mjs write --network testnet --rpc-url http://127.0.0.1:34352 \
  --address YOUR_TRANSPARENT_ADDRESS --key-file local/transparent-key \
  --op-file local/deploy.json --auth-file local/rpc-auth
```

This prints signed raw transaction hex. Append `--broadcast true` to send it
with Zebra `sendrawtransaction`. Review the operation and network first.
The writer verifies genesis and the source key, uses confirmed non-coinbase
UTXOs, and
returns the txid after broadcast.

The optional auth file contains `username:password`; keep it owner-only.
Do not place credentials in the RPC URL.

For a hosted node, `--ssh-host USER@HOST --ssh-identity /absolute/key/path`
can replace `--rpc-url` and `--auth-file` for both commands. The hosted node's
RPC cookie is read by a short-lived process on that host; it is never copied
to the token workstation. This transport expects Zebra RPC on hosted loopback
port 34342 and its cookie at `/var/lib/catecash/rpc/.cookie`.

## Index blocks

```sh
node src/cli.mjs index --network testnet --rpc-url http://127.0.0.1:34352 \
  --auth-file local/rpc-auth --db local/index.json
```

The indexer pins genesis, scans blocks, writes an atomic checkpoint after
each block, and rolls back on reorganization. `local/index.json.state`
contains balances and scan progress.

For continuous operation, configure and run `compose.example.yml`. Set the
RPC URL and external Docker network, and mount `local/rpc-auth` as the shown
read-only Docker secret. The container serves read-only `/status` and
`/state` on localhost port 8080 and stores checkpoints in a Docker volume.

The local devnet service is defined in `compose.devnet.yml` and currently
starts at height 25995, before any CATE-20 transaction. It serves
`http://127.0.0.1:18080/status` and can be checked with
`docker compose -f compose.devnet.yml ps`. It mounts the devnet Zebra RPC
cookie directory read-only, so the indexer reads a newly rotated cookie after
the node restarts.

The hosted devnet runs `deploy/cate20-indexer-devnet.service` in Podman. The
Devnet intent-enabled image and separate replay checkpoint are documented in
the [DEX rollout record](../catecash-dex/deploy/devnet-intent-rollout-2026-12-06.md). It
serves `GET /balance/ADDRESS` on loopback port 18080. The dedicated public
relay is `https://relay-devnet.catecash.com`; the older explorer route
`https://scan-devnet.catecash.com/api/tokens/ADDRESS` remains available for
older clients. The response
contains that address's positive token balances, integer base-unit amounts,
decimals, the next account nonce, scan progress, and the supported protocol
version. The iOS creator waits for protocol version 3 before sending a new
deployment so an older hosted indexer cannot miss the token.
For creation, `GET /balance/ADDRESS?ticker=SYMBOL` also returns
`tickerAvailable`. The query accepts 1–8 uppercase ASCII letters and checks
all existing tickers without regard to case, including legacy deployments.
The explorer forwards the same query through `/api/tokens/ADDRESS`.

Testnet runs `deploy/cate20-indexer-testnet.service` on node two, replayed
from block one and exposed through `https://relay-testnet.catecash.com`.
The indexer binds only to loopback; a restricted SSH tunnel reaches it from
the Testnet relay VM. The Testnet explorer remains a separate service.
See [deploy/README.md](deploy/README.md) for the network-specific rollout and
rollback checks. Mainnet uses a separate indexer and relay on miner two and
must pass the [launch gate](SPEC.md#live-launch-gate) before token creation.

Run `npm test` and `cargo +1.91.0 test --offline` in `writer/` for local checks.
On hosted Catecash devnet, a disposable `ctest` deploy, mint of 1,000 base
units, and transfer of 250 base units were mined at heights 29532, 29539,
and 29551. A one-shot indexer replay from height 29523 reports 1,000 minted,
750 at the miner address, and 250 at the recipient. This is a devnet test
token, not a mainnet launch. The local continuous devnet indexer uses a
separate Zebra node; its scan height must catch up before it can serve these
transactions. The older JSON prototype tests remain for reference;
the binary carrier and chain reducer are the active path.

A later mined transfer sent 100 base units (1.00 CTEST) to the iOS test
wallet address `yPwSCSeH17rYZHaNjqgcT75BQdTC9YxXoX4` in transaction
`ba1f76e51b6bb60c611bcfadfda1f12cffa4808c2593b2cdf6f00de1a5c9b11c`
at height 29565. The hosted indexer reports that balance.
