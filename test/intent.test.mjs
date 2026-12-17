import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeRecord } from '../src/carrier.mjs';
import { encodeIntent } from '../src/intent-record.mjs';
import { DEVNET_GENESIS, TESTNET_GENESIS, MAINNET_GENESIS, intentView } from '../src/intent.mjs';
import { sync } from '../src/indexer.mjs';

const txid = n => n.toString(16).padStart(64, '0');
const pub = Buffer.from(`02${'11'.repeat(32)}`, 'hex');
const seller = createHash('ripemd160').update(createHash('sha256').update(pub).digest()).digest('hex');
const buyer = 'b'.repeat(40);
const p2pkh = `76a914${seller}88ac`;
const signature = Buffer.from('300602010102010101', 'hex');
const scriptSig = Buffer.concat([Buffer.from([signature.length]), signature,
  Buffer.from([33]), pub]).toString('hex');
const carrier = bytes => `6a${bytes.length.toString(16).padStart(2, '0')}${bytes.toString('hex')}`;
const terms = { ticker: 'SALE', amount: '100', nonce: '0', priceCatemoto: '1000', expiryHeight: '20' };
const source = { txid: txid(10), vout: [{ valueZat: 5000, scriptPubKey: { hex: p2pkh } }] };
const deploy = { txid: txid(11), vin: [{ scriptSig: { hex: scriptSig },
  prevout: { scriptPubKey: { hex: p2pkh } } }],
  vout: [{ valueZat: 0, scriptPubKey: { hex: carrier(encodeRecord({ op: 'deploy-standard', tick: 'SALE' })) } }] };
function intentTx(value = terms, id = 12, network = 'devnet') {
  return { txid: txid(id), expiryheight: 20,
    vin: [{ txid: source.txid, vout: 0, scriptSig: { hex: scriptSig },
      prevout: { height: 1, scriptPubKey: { hex: p2pkh } } }],
    vout: [{ valueZat: 0, scriptPubKey: { hex: carrier(encodeIntent(value, network)) } },
      { valueZat: 1000, scriptPubKey: { hex: p2pkh } }] };
}
function transferTx(nonce, id = 15) {
  return { txid: txid(id), vin: [{ scriptSig: { hex: scriptSig },
    prevout: { scriptPubKey: { hex: p2pkh } } }],
  vout: [{ valueZat: 0, scriptPubKey: { hex: carrier(encodeRecord({ op: 'transfer',
    tick: 'SALE', amt: '5', n: nonce, to: buyer })) } }] };
}
function chain(second = [intentTx()], genesis = DEVNET_GENESIS) {
  const blocks = new Map([
    [1, { height: 1, hash: txid(101), previousblockhash: genesis, tx: [deploy, source] }],
    [2, { height: 2, hash: txid(102), previousblockhash: txid(101), tx: second }]
  ]);
  const rpc = { async call(method, params = []) {
    if (method === 'getblockcount') return 2;
    if (method === 'getblockhash') return params[0] === 0 ? genesis : blocks.get(params[0]).hash;
    if (method === 'getblock') return [...blocks.values()].find(b => b.hash === params[0]);
    throw Error(method);
  } };
  return { blocks, rpc };
}

test('confirmed intent becomes accepted relay state and consumes seller nonce', async () => {
  const { rpc } = chain();
  const db = join(await mkdtemp(join(tmpdir(), 'cate-intent-')), 'index.json');
  const result = await sync(rpc, db, DEVNET_GENESIS);
  const accepted = result.state.intents[`${txid(12)}:1`];
  assert.deepEqual({ seller: accepted.seller, ticker: accepted.ticker, amount: accepted.amount,
    priceCatemoto: accepted.priceCatemoto, expiryHeight: accepted.expiryHeight, status: accepted.status },
  { seller, ticker: 'SALE', amount: '100', priceCatemoto: '1000', expiryHeight: 20,
    status: 'accepted' });
  assert.equal(result.state.nonces[seller], '1');
  assert.equal(result.state.tokens.SALE.balances[seller], '4200000000000000000');
  assert.equal(result.intentActivationHeight, 1);
  assert.equal(intentView(result, txid(12)).status, 'accepted');
  assert.equal(intentView(result, txid(12)).confirmations, 1);
  assert.equal(intentView(result, txid(13)), null);
  assert.equal(intentView({ ...result, scannedHeight: 21 }, txid(12)).status, 'expired');
});

test('Testnet accepts only activated Testnet intents and keeps seller ticker locked', async () => {
  const testIntent = intentTx(terms, 12, 'testnet');
  const blocked = transferTx('1');
  const { rpc } = chain([testIntent, blocked], TESTNET_GENESIS);
  const db = join(await mkdtemp(join(tmpdir(), 'cate-intent-testnet-')), 'index.json');
  const result = await sync(rpc, db, TESTNET_GENESIS, 1, null, null, 2);
  assert.equal(result.state.intents[`${txid(12)}:1`].status, 'accepted');
  assert.equal(result.state.tokens.SALE.balances[buyer], undefined);
  assert.equal(result.state.nonces[seller], '1');
  assert.equal(intentView(result, txid(12)).network, 'testnet');
  const wrongDb = join(await mkdtemp(join(tmpdir(), 'cate-intent-wrong-net-')), 'index.json');
  const wrong = chain([intentTx()], TESTNET_GENESIS);
  const inert = await sync(wrong.rpc, wrongDb, TESTNET_GENESIS, 1, null, null, 2);
  assert.deepEqual(inert.state.intents, {});
  const inactiveDb = join(await mkdtemp(join(tmpdir(), 'cate-intent-inactive-')), 'index.json');
  const inactive = await sync(rpc, inactiveDb, TESTNET_GENESIS);
  assert.deepEqual(inactive.state.intents, {});
});

test('Mainnet accepts only explicitly activated Mainnet intents', async () => {
  const mainIntent = intentTx(terms, 12, 'mainnet');
  const { rpc } = chain([mainIntent, transferTx('1')], MAINNET_GENESIS);
  const db = join(await mkdtemp(join(tmpdir(), 'cate-intent-mainnet-')), 'index.json');
  const result = await sync(rpc, db, MAINNET_GENESIS, 1, null, null, 2);
  assert.equal(result.state.intents[`${txid(12)}:1`].status, 'accepted');
  assert.equal(result.state.tokens.SALE.balances[buyer], undefined);
  assert.equal(result.state.nonces[seller], '1');
  assert.equal(intentView(result, txid(12)).network, 'mainnet');
  const inactiveDb = join(await mkdtemp(join(tmpdir(), 'cate-intent-mainnet-inactive-')), 'index.json');
  const inactive = await sync(rpc, inactiveDb, MAINNET_GENESIS);
  assert.deepEqual(inactive.state.intents, {});
  const wrongDb = join(await mkdtemp(join(tmpdir(), 'cate-intent-mainnet-wrong-')), 'index.json');
  const wrong = chain([intentTx(terms, 12, 'testnet')], MAINNET_GENESIS);
  const inert = await sync(wrong.rpc, wrongDb, MAINNET_GENESIS, 1, null, null, 2);
  assert.deepEqual(inert.state.intents, {});
});

test('invalid and competing intents are inert; reorganization removes accepted intent', async () => {
  const invalid = intentTx({ ...terms, nonce: '1' }, 13);
  const { blocks, rpc } = chain([invalid, intentTx(), intentTx(terms, 14)]);
  const db = join(await mkdtemp(join(tmpdir(), 'cate-intent-')), 'index.json');
  let result = await sync(rpc, db, DEVNET_GENESIS);
  assert.deepEqual(Object.keys(result.state.intents), [`${txid(12)}:1`]);
  assert.deepEqual(result.state.nonces[seller], '1');
  blocks.set(2, { height: 2, hash: txid(103), previousblockhash: txid(101), tx: [invalid] });
  result = await sync(rpc, db, DEVNET_GENESIS);
  assert.deepEqual(result.state.intents, {});
  assert.deepEqual(result.state.nonces, {});
});

test('reorganization removing an intent replays a formerly blocked transfer normally', async () => {
  const { blocks, rpc } = chain([intentTx(), transferTx('1')]);
  const db = join(await mkdtemp(join(tmpdir(), 'cate-intent-')), 'index.json');
  let result = await sync(rpc, db, DEVNET_GENESIS);
  assert.equal(result.state.tokens.SALE.balances[buyer], undefined);
  assert.equal(result.state.nonces[seller], '1');
  blocks.set(2, { height: 2, hash: txid(104), previousblockhash: txid(101),
    tx: [transferTx('0')] });
  result = await sync(rpc, db, DEVNET_GENESIS);
  assert.deepEqual(result.state.intents, {});
  assert.equal(result.state.tokens.SALE.balances[buyer], '5');
  assert.equal(result.state.nonces[seller], '1');
});
