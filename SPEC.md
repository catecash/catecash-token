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
| 4 | 1 | mandatory on-chain format version: `01` (legacy records), `02` (legacy fixed deployment), `03` (standard deployment and transfer) |
| 5 | 1 | deploy `01`, mint `02`, transfer `03` |
| 6 | 8 | ASCII ticker, 1–8 characters, NUL padded |

| Operation | Total bytes | Tail after offset 14 |
| --- | ---: | --- |
| deploy | 51 | max u128, limit u128, decimals u8, start height u32 |
| mint | 38 | amount u128, account nonce u64 |
| transfer | 58 | amount u128, account nonce u64, recipient P2PKH HASH160 |
| fixed deployment (version 2) | 15 | decimals u8 |
| standard deployment (version 3) | 14 | no tail |

Every CATE-20 operation carries its format version in payload byte 4, immediately
after `CAT2`; it is not metadata supplied by a wallet or indexer. The writer
sets this byte to `01`, `02`, or `03` for the corresponding layouts above. The
indexer reads it before choosing an operation and exact length. A missing or
unsupported version is inert. For example, the 14-byte standard deployment of
`CATE` is `4341543203014341544500000000`: `03` is the encoded version byte.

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
original rules. After that deployment cutoff, valid version 1 mints for
previously deployed version 1 tokens and valid version 1 transfers remain
usable on Devnet under their original supply, limit, start-height, balance,
and nonce rules. The cutoff does not reopen version 1 deployment, and version
1 operations remain inert on Testnet and Mainnet.

## Forward compatibility rule

Every future CATE-20 format change MUST be backwards compatible. A record that
was valid under the rules for its network, version, and block height MUST keep
the same operation, account, ticker, amount, nonce effect, and balance effect
when canonical history is replayed. Existing balances remain balances of the
same CATE-20 ledger; a later format revision MUST NOT reinterpret, erase, or
implicitly move them. The version 1–3 validity and activation rules above
remain in force for their historical records.

Compatibility applies to new records as well as replay: a later reader or
format revision MUST keep accepting version 1 operations wherever the original
version 1 network, height, token, supply, and nonce rules permit them. It MUST
NOT apply version 3 deployment, ticker, supply, or transfer semantics to a
version 1 record. The existing Devnet deployment cutoff and Testnet/Mainnet
inertness still apply. Any future node or wallet format migration MUST test
continued version 1 mint and transfer use for eligible Devnet tokens before
activation; current prospective node-valid rules do not establish that gate.

New writers MUST continue to emit the exact version 1–3 layouts when using
those versions. They MUST NOT append fields to those exact-length records or
reuse an existing byte with a new meaning. An extension MUST use a distinct
encoded version byte or explicitly defined operation and activation rule, with
specified field lengths, defaults, and behavior for absent or unknown optional
fields. New readers MUST preserve the old parsing and state transitions;
readers that do not support an extension MUST leave its records inert rather
than guess at their meaning. A writer MUST wait for the intended network's
activated reader support before emitting an extension.

A format proposal MUST include byte-level valid, malformed, and unknown-field
vectors; expected ledger state after replaying mixed old and new records from
the fixed start height; and reorganization replay results. Compatibility
checks MUST show that the same historical chain produces the same old-record
effects and balances before and after the reader upgrade.

If a proposal cannot satisfy this rule, it is a new, explicitly activated
standard with its own ledger and start state, not a silent CATE-20 revision.
In particular, a separately activated node-valid token ledger starts empty at
activation; old CATE-20 balances do not automatically carry into it. Any
transfer of value between ledgers requires a separately specified and
explicitly authorized mechanism.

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

## Confirmed-intent extension (Devnet and Testnet candidate)

The version 2 `CATS` confirmed-intent record is active on Devnet. A distinct
Testnet-tagged candidate uses the same accounting rules and requires an explicit
future activation height. Its [wire format and transaction layout](../catecash-dex/confirmed-intent-devnet.md)
are fixed for testing. An accepted intent consumes its seller's shared
nonce but leaves the offered units in the seller's CATE-20 account. At that
transaction's position and through its inclusive expiry height, a subsequent
CAT2 transfer by that seller of the intent's ticker is inert. A v1 CATS sale
or CATD operation that would debit that same ticker is also inert. These
records change no balance or nonce when blocked. Transfers before the intent
in block order retain their normal effect; transfers of other tickers and
credits to the seller remain valid. At the next block after expiry, ordinary
debits resume automatically without an unlock record. A confirmed fill through
the expiry block must spend the intent's seller-owned anchor as input 0, pay
the two seller input values plus the intent price to that seller, and carry
the canonical fill record. Input 2's signer receives the intent amount. The
relay marks that intent filled and applies its token move once. It does not
repeat the seller balance or nonce check at fill time.

This extension adds an indexer accounting rule; it does not change
the bytes or replay effects of pre-activation CAT2 records. Indexers must
agree on the network's activation height and replay from the fixed start height
before accepting an intent. Mainnet remains unchanged. Testnet activation is
unset. An accepted
intent alone is not a completed trade; only a matching confirmed fill moves
its tokens.

## Live launch gate

The devnet deploy, mint, transfer, and indexer replay have succeeded with a
disposable token. Before a production launch, exercise a real reorganization,
run the indexer from the chosen start height on the selected launch network,
and compare balances independently. A token exists only when its deployment
transaction is mined on the selected network.
