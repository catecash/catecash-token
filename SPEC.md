# CATE-20 reference draft (v0.1)

Status: **prototype**. This is an application-level fungible token convention
for Catecash, not a consensus asset. No live chain deployment is claimed.

## Chain and carrier

The intended carrier is a transparent Catecash transaction. The exact script
encoding is still under test and is not part of this draft. A conforming
indexer must extract records only from verified blocks on one explicitly
configured Catecash network. Its configured chain ID is the 64-character,
lowercase, displayed genesis block hash. The reference reducer accepts
already extracted records, not raw blocks or untrusted web API data.

Records are applied in ascending `(height, transaction index, record index)`.
The record index is the position of a token record within its transaction and
will be fixed by the carrier specification.
An invalid record is inert. A chain reorganization requires replay from the
fork point; a provisional balance must not be presented as final.

## Wire record

One record is a UTF-8 JSON object of at most 512 bytes. All keys and values are
ASCII strings. Keys are sorted in ascending byte order with no whitespace.
Duplicate keys, unknown keys, numeric JSON values, noncanonical encoding,
and records larger than 512 bytes are inert. The protocol field is
`"p":"cate-20"`; tickers are lowercase ASCII letters or digits, 1–8 bytes.

The supported operations are:

| Operation | Fields | Effect |
| --- | --- | --- |
| `deploy` | `p`, `op`, `tick`, `max`; optional `lim`, `dec`, `start` | First valid deployment claims ticker. |
| `mint` | `p`, `op`, `tick`, `amt`, `acct`, `n`, `sig` | Credits the signing account up to the remaining supply. |
| `transfer` | `p`, `op`, `tick`, `amt`, `acct`, `to`, `n`, `sig` | Moves the exact amount from signer to recipient. |

`max`, `lim`, `amt`, `n`, and `start` are unsigned base-10 strings with no
leading zeros, bounded by 128 bits. `start` must also fit a safe JavaScript
integer. `max`, `lim`, and `amt` must be positive. `lim` defaults to `max` and
cannot exceed it. `dec` is a string from `"0"` through `"18"` and defaults to
`"0"`; it changes display only, not arithmetic. `start` defaults to `"0"`.

`acct` and `to` are lowercase hex encodings of compressed secp256k1 public
keys (33 bytes). They are token account identifiers, **not** Catecash wallet
addresses. `sig` is lowercase hex encoding of a 64-byte IEEE P1363 ECDSA
signature. A holder should use a separate token account key rather than
assuming a Catecash payment key can safely sign arbitrary token messages.

## Authorization and replay protection

For mint and transfer, the signed message is:

```text
UTF8("CATE-20" || 0x00 || genesis_hex || 0x00 || canonical_json_without_sig)
```

The signature uses ECDSA secp256k1 with SHA-256. The signer is `acct`; the
public key is included in the record. The configured genesis hash binds the
signature to one Catecash network. Each token account has one nonce across all
tickers, starting at `0`. A valid mint or transfer must supply its current
nonce and then increments it by one. Inert records leave the nonce unchanged.

`deploy` is unsigned and first valid claim wins. A later competing deploy is
inert. Minting opens at `start` and is capped by `lim` per record and `max`
overall. When a valid mint would exceed the remaining supply, it is partially
filled to exactly the remaining supply. A transfer never partially fills and
cannot target the sender account.

## Remaining before testnet use

- Confirm a transparent script carrier with Catecash consensus and relay rules.
- Implement a separate transaction writer and independent block decoder.
- Bind the decoder to the intended Catecash genesis and testnet checkpoints.
- Add reorganization handling and confirmation-depth reporting to the indexer.
- Review signatures, keys, fees, and denial-of-service limits before accepting
  value or exposing a public launchpad.
