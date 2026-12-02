# CATE-20 transparent protocol v1

Status: `ctest` has been deployed and exercised on devnet; no mainnet token has
been deployed. Balances are an
application-level index of Catecash transactions, not consensus assets. The
older signed-JSON prototype in `src/protocol.mjs` and `src/reducer.mjs` is
historical reference and is not used by the active writer or indexer.

## Carrier and authorization

Each operation is one zero-value transparent `OP_RETURN` output with a single
direct data push. Its payload is at most 58 bytes, below the builder's
80-byte limit. A transaction with more than one valid CATE-20 output is inert.

The token account is HASH160 of the compressed public key in the transaction's
first transparent input. That input must spend a P2PKH output paying to the
same hash. The indexer checks the previous output through Zebra's
`getblock(hash, 3)` response; Catecash block validation checks the transaction
signature. The first input must use `SIGHASH_ALL` (`01`) so its signature
commits the token output. No extra token key or signature is used. The writer creates P2PKH
inputs and returns change to the same key. A sender needs spendable CATE for
each token operation. The browser wallet is unchanged.

## Binary record

All integers are unsigned big-endian. Exact lengths and zero padding are
required; malformed records are inert.

| Offset | Bytes | Value |
| --- | ---: | --- |
| 0 | 4 | ASCII `CAT2` |
| 4 | 1 | version `01` |
| 5 | 1 | deploy `01`, mint `02`, transfer `03` |
| 6 | 8 | lowercase ASCII ticker, 1–8 characters, NUL padded |

| Operation | Total bytes | Tail after offset 14 |
| --- | ---: | --- |
| deploy | 51 | max u128, limit u128, decimals u8, start height u32 |
| mint | 38 | amount u128, account nonce u64 |
| transfer | 58 | amount u128, account nonce u64, recipient P2PKH HASH160 |

Ticker characters are `a-z` and `0-9`. Max, limit, and amount are positive.
Limit cannot exceed max; decimals are 0–18. The first valid deployment claims
the ticker. The deployer is recorded for display but anyone may mint up to the
per-record limit until supply is exhausted. Minting begins at `start` height;
the last mint fills only the remaining supply. Transfers are all-or-nothing
and cannot target the sender.

An account has one nonce across all tickers, starting at zero. Successful
mint and transfer increment it; inert records do not. Catecash transaction
signatures bind spending to the chain's branch ID, and the indexer pins the
network's genesis hash.

## Ordering and reorganization

Apply records in block height and transaction order. There is at most one
record per transaction. On a reorganization, remove disconnected blocks and
replay the canonical chain. The service reports scanned height and node tip;
clients choose their confirmation threshold.

The default start height is 1. A later start ignores all prior operations and
must be chosen before a new protocol launch, then kept fixed across restarts.

## Live launch gate

The devnet deploy, mint, transfer, and indexer replay have succeeded with a
disposable token. Before a production launch, exercise a real reorganization,
run the indexer from the chosen start height on the selected launch network,
and compare balances independently. A token exists only when its deployment
transaction is mined on the selected network.
