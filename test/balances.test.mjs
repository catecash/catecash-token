import test from 'node:test';
import assert from 'node:assert/strict';
import { balancesForAddress } from '../src/balances.mjs';

test('Tests that an address lookup returns only its balances when other accounts hold tokens.', () => {
  const address = 'yPjbGP9fPeS3gNSK5E1AwyXGYPN1hmU4N9V';
  const snapshot = { scannedHeight: 29551, tip: 29551, state: { nonces: {
    '7d806ac2bb3bf5725172aad89f4a548338f1285b': '3',
  }, tokens: {
    ctest: { dec: '2', balances: {
      '7d806ac2bb3bf5725172aad89f4a548338f1285b': '250',
      '3258567852ec32a78c5c1e57794e8b91382f8f37': '750',
    } },
    empty: { dec: '0', balances: {} },
  } } };
  assert.deepEqual(balancesForAddress(snapshot, address, 'devnet'), {
    network: 'devnet', address, protocolVersion: 3, scannedHeight: 29551, tip: 29551, nextNonce: '3',
    tokens: [{ ticker: 'ctest', amount: '250', decimals: 2 }], activeIntents: [],
  });
});

test('An address balance lists only its accepted intents through inclusive expiry', () => {
  const address = 'yPjbGP9fPeS3gNSK5E1AwyXGYPN1hmU4N9V';
  const seller = '7d806ac2bb3bf5725172aad89f4a548338f1285b';
  const other = '3258567852ec32a78c5c1e57794e8b91382f8f37';
  const intent = { txid: 'ab'.repeat(32), seller, ticker: 'SALE',
    expiryHeight: 100, status: 'accepted' };
  const state = { tokens: { SALE: { dec: '0', balances: { [seller]: '5' } },
    OTHER: { dec: '0', balances: { [seller]: '3' } } }, nonces: {},
  intents: { [`${intent.txid}:1`]: intent,
    [`${'cd'.repeat(32)}:1`]: { ...intent, txid: 'cd'.repeat(32), seller: other, ticker: 'OTHER' } },
  activeIntents: { [`${seller}:SALE`]: `${intent.txid}:1`,
    [`${other}:OTHER`]: `${'cd'.repeat(32)}:1` } };
  const snapshot = { state, scannedHeight: 100, tip: 100 };
  assert.deepEqual(balancesForAddress(snapshot, address, 'devnet').activeIntents,
    [{ ticker: 'SALE', txid: intent.txid, expiryHeight: 100 }]);
  assert.deepEqual(balancesForAddress({ ...snapshot, scannedHeight: 101, tip: 101 },
    address, 'devnet').activeIntents, []);
  state.intents[`${intent.txid}:1`].status = 'filled';
  assert.deepEqual(balancesForAddress(snapshot, address, 'devnet').activeIntents, []);
});
