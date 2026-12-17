import test from 'node:test';
import assert from 'node:assert/strict';
import { intentResponse, statusResponse } from '../src/service-response.mjs';
import { DEVNET_GENESIS, TESTNET_GENESIS, MAINNET_GENESIS } from '../src/intent.mjs';

const txid = 'ab'.repeat(32);
const config = { network: 'devnet', genesis: DEVNET_GENESIS,
  dexActivationHeight: null, saleActivationHeight: null, intentActivationHeight: 29523 };
const current = { genesis: DEVNET_GENESIS, scannedHeight: 100, tip: 100, scannedHash: 'ef'.repeat(32),
  intentActivationHeight: 29523, state: { intents: {
    [`${txid}:1`]: { id: `${txid}:1`, txid, anchorVout: 1,
      seller: '11'.repeat(20), ticker: 'SALE', amount: '100000000',
      priceCatemoto: '5000', nonce: '1', expiryHeight: 200,
      acceptedHeight: 90, status: 'accepted' }
  } } };

test('startup and sync failures return stable codes without partial status', () => {
  assert.deepEqual(statusResponse(null, null, config),
    { status: 503, body: { error: 'relay_starting' } });
  assert.deepEqual(statusResponse(null, 'RPC connection refused', config),
    { status: 503, body: { error: 'relay_sync_failed' } });
  assert.deepEqual(statusResponse(current, 'checkpoint corrupt', config),
    { status: 503, body: { error: 'relay_sync_failed' } });
  assert.deepEqual(intentResponse(null, null, txid),
    { status: 503, body: { error: 'relay_starting' } });
  assert.deepEqual(intentResponse(current, 'checkpoint corrupt', txid),
    { status: 503, body: { error: 'relay_sync_failed' } });
});

test('invalid and absent intent IDs have distinct coded responses', () => {
  assert.deepEqual(intentResponse(current, null, 'bad'),
    { status: 400, body: { error: 'invalid_intent_id' } });
  assert.deepEqual(intentResponse(current, null, '12'.repeat(32)),
    { status: 404, body: { error: 'intent_not_found' } });
});

test('healthy status and accepted intent return complete records without an error field', () => {
  const status = statusResponse(current, null, config);
  assert.equal(status.status, 200);
  assert.deepEqual(status.body, { network: 'devnet', genesis: config.genesis,
    scannedHeight: 100, tip: 100, scannedHash: current.scannedHash,
    dexActivationHeight: null, saleActivationHeight: null,
    intentActivationHeight: 29523 });
  const intent = intentResponse(current, null, txid);
  assert.equal(intent.status, 200);
  assert.equal(intent.body.status, 'accepted');
  assert.equal(intent.body.amount, '100000000');
  assert.equal(intent.body.priceCatemoto, '5000');
  assert.equal(intent.body.scannedHash, current.scannedHash);
  assert.equal('error' in intent.body, false);
});

test('Testnet and Mainnet relay intent responses identify their network', () => {
  for (const [network, genesis] of [['testnet', TESTNET_GENESIS], ['mainnet', MAINNET_GENESIS]]) {
    const snapshot = { ...current, genesis };
    const networkConfig = { ...config, network, genesis };
    const status = statusResponse(snapshot, null, networkConfig);
    const intent = intentResponse(snapshot, null, txid);
    assert.equal(status.body.network, network);
    assert.equal(intent.body.network, network);
    assert.equal(intent.body.id, `${txid}:1`);
    assert.equal(intent.body.priceCatemoto, '5000');
  }
});
