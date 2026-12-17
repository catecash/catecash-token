import { addressHash } from './carrier.mjs';
import { activeIntentFor } from './intent.mjs';

export function balancesForAddress(snapshot, address, network) {
  const account = addressHash(address, network);
  const activeIntents = [];
  const tokens = Object.entries(snapshot.state.tokens).flatMap(([ticker, token]) => {
    const amount = token.balances[account] ?? '0';
    const intent = activeIntentFor(snapshot.state, account, ticker, snapshot.scannedHeight);
    if (intent) activeIntents.push({ ticker, txid: intent.txid,
      expiryHeight: intent.expiryHeight });
    return BigInt(amount) > 0n
      ? [{ ticker, amount, decimals: Number(token.dec) }]
      : [];
  });
  return { network, address, protocolVersion: 3, scannedHeight: snapshot.scannedHeight,
    tip: snapshot.tip, nextNonce: snapshot.state.nonces[account] ?? '0', tokens, activeIntents };
}
