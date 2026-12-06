# CATE-20 transparent protocol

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
| 4 | 1 | version `01` (legacy records), `02` (legacy fixed deployment), `03` (standard deployment and transfer) |
| 5 | 1 | deploy `01`, mint `02`, transfer `03` |
| 6 | 8 | ASCII ticker, 1–8 characters, NUL padded |

| Operation | Total bytes | Tail after offset 14 |
| --- | ---: | --- |
| deploy | 51 | max u128, limit u128, decimals u8, start height u32 |
| mint | 38 | amount u128, account nonce u64 |
| transfer | 58 | amount u128, account nonce u64, recipient P2PKH HASH160 |
| fixed deployment (version 2) | 15 | decimals u8 |
| standard deployment (version 3) | 14 | no tail |

Version 3 tickers contain only `A-Z`, with 1–8 ASCII characters. Their `tick`
field holds those bytes followed by NUL padding. The first valid deployment
claims the ticker regardless of letter case in earlier versions. Version 3
deployment assigns exactly 42,000,000,000 displayed tokens, or
4,200,000,000,000,000,000 base units at eight fixed decimals, to its signer.
No decimals or supply value is carried in the record. Mint records for this
token are inert. Version 3 transfers use the same 58-byte layout with an
uppercase ticker. Transfers are all-or-nothing and cannot target the sender.
If a burn operation is introduced, it must lower circulating supply without
enabling later issuance.

Version 2 deployment remains valid on Devnet until the first valid version 3
deployment. It uses lowercase `a-z` and `0-9`, 1–8 characters, and assigns
`1,000,000,000 × 10^decimals` base units, with decimals 0–18. It is inert on
Testnet and Mainnet. Existing version 2 balances and transfers retain their
original meaning on replay.

Version 1 deployment and mint rules remain for mined Devnet history. A version 1
deployment is valid only on Devnet through height 29532, inclusive. Its max,
limit, and amount are positive; limit cannot exceed max. Anyone may mint up to
the per-record limit from `start` height until supply is exhausted. The last
mint fills the remaining supply. Version 1 deployment is inert on Testnet and
Mainnet. Existing Devnet transfers and mints continue to replay under their
original rules.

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
