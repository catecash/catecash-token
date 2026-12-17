# Hosted CATE-20 indexers and relays

The Catecash node validates transactions. These separate indexers interpret
CATE-20 records, replay chain history, and serve balances. They never hold a
token signing key. Each service pins its network genesis and keeps its own
checkpoint. A relay exposes `GET /status` and `GET /balance/ADDRESS`. Devnet
also exposes `GET /intent/TXID`. `/state`, RPC, and the indexer listener stay
private.

The status and intent endpoints return JSON error codes: `relay_starting`
and `relay_sync_failed` with HTTP 503, `invalid_intent_id` with HTTP 400,
and `intent_not_found` with HTTP 404. A successful status response has complete
indexed block data and no `error` field. The service logs sync diagnostics
on the host.

| Network | Indexer host and loopback | Public relay |
| --- | --- | --- |
| Devnet | Devnet node, `127.0.0.1:18080` | `relay-devnet.catecash.com` on the web gateway |
| Testnet | Node two, `127.0.0.1:18081` | `relay-testnet.catecash.com` on the explorer VM |
| Mainnet | Miner two, `127.0.0.1:18081` | `relay.catecash.com` on that miner, after launch checks |

Devnet and Testnet use restricted SSH port forwards from the relay host to the
indexer loopback port. Mainnet's relay is on the same miner as its indexer and
proxies over loopback. DNS is DNS-only while each Caddy service obtains its TLS
certificate. The Mainnet RPC cookie is mounted as a read-only file from the
host into the indexer container at `/run/secrets/rpc-cookie`; it is absent
from the image and environment variables. Indexer data is restricted to the
`catecash` service account.

## Promotion checks

### Testnet intent candidate

The Testnet confirmed-intent wire format uses network tag `02` and the pinned
Testnet genesis `15999c77e978a180c2f3fe2ec8478f8123e5c923f20bedaaf1b156fc38c4dda2`.
Testnet intent accounting stays inactive when `INTENT_ACTIVATION_HEIGHT` is
unset. The candidate unit `cate20-indexer-testnet-intent.service` requires an
explicit future height in `/etc/catecash-token/testnet-intent.env`, for example
`INTENT_ACTIVATION_HEIGHT=<approved-future-height>`. The candidate uses a
separate `/data/intent-index.json` checkpoint and the existing loopback port,
so stop the current Testnet indexer only at the reviewed cutover. Replay the
candidate from height 1 and compare token balances, nonces, scanned height,
and scanned hash before that cutover. The Testnet relay route adds
`GET /intent/*`; the DEX route is staged separately in the DEX repository.

Do not select the activation height or start this candidate unit until the
Testnet DEX writer, wallet, funded-trade rehearsal, and rollback evidence are
ready. Retain the previous image and indexer checkpoint for recovery.

### Shared indexer promotion checks

1. Run `npm test` and test the writer. Build a source-only container image;
   verify its digest on each host. Keep `local/` and all secret files out of
   the build context.
2. Replay from block one on Testnet and Mainnet. Confirm genesis, scan height,
   tip, zero sync errors, and deterministic balances against a separate replay.
   Exercise a real chain reorganization before Mainnet token launch as required
   by [SPEC.md](../SPEC.md#live-launch-gate).
3. Stage the relevant systemd unit and Caddyfile from this directory. Validate
   Caddy configuration before reload. Keep copies of prior units and config.
   Start the persistent indexer from its checkpoint and verify it catches up.
4. Expose the relay only after the indexer is ready. Confirm HTTPS, CORS,
   `/status`, a balance and ticker query, and rejection of `/state` and POST.
   Check that the explorer and Zebra node remain healthy.
5. If verification fails, restore the prior Caddyfile and unit, reload Caddy,
   and leave the indexer's checkpoint in place for diagnosis.

The iOS app selects the relay by its wallet network. The Create Token action
requires a caught-up protocol version 3 availability result before signing.
An existing Devnet version 1 or 2 record retains its original meaning on
replay. No new mint operation is accepted for version 3 tokens.
