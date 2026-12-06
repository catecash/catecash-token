import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeRecord, decodeRecord, recordFromOutput, p2pkhSigner, addressHash } from '../src/carrier.mjs';
import { extract, sync } from '../src/indexer.mjs';

const genesis = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
const pub = Buffer.from(`02${'11'.repeat(32)}`, 'hex');
const account = createHash('ripemd160').update(createHash('sha256').update(pub).digest()).digest('hex');
const sig = Buffer.from('300602010102010101', 'hex');
const scriptSig = Buffer.concat([Buffer.from([sig.length]), sig, Buffer.from([33]), pub]).toString('hex');
const input = { scriptSig: { hex: scriptSig }, prevout: { scriptPubKey: { hex: `76a914${account}88ac` } } };
const tx = (op, txid) => {
  const b = encodeRecord(op);
  return { txid, vin: [input], vout: [{ valueZat: 0, scriptPubKey: { hex: Buffer.concat([Buffer.from([0x6a, b.length]), b]).toString('hex') } }] };
};

test('compact carrier round trips and rejects malformed output', () => {
  for (const op of [
    { op: 'deploy', tick: 'cate', max: '1000', lim: '100', dec: '2', start: '1' },
    { op: 'deploy-fixed', tick: 'new', dec: '2' },
    { op: 'deploy-standard', tick: 'CATE' },
    { op: 'mint', tick: 'cate', amt: '50', n: '0' },
    { op: 'transfer', tick: 'cate', amt: '20', n: '1', to: 'b'.repeat(40) },
    { op: 'transfer', tick: 'CATE', amt: '20', n: '1', to: 'b'.repeat(40) }
  ]) {
    const b = encodeRecord(op);
    assert.deepEqual(decodeRecord(b), op);
    assert.deepEqual(recordFromOutput(Buffer.concat([Buffer.from([0x6a, b.length]), b]).toString('hex')), op);
    assert.equal(decodeRecord(Buffer.concat([b, Buffer.from([0])])), null);
  }
  assert.equal(p2pkhSigner(input), account);
  assert.equal(p2pkhSigner({ ...input, prevout: { scriptPubKey: { hex: '51' } } }), null);
  const weakSig = Buffer.from(scriptSig, 'hex');
  weakSig[weakSig[0]] = 0x02;
  assert.equal(p2pkhSigner({ ...input, scriptSig: { hex: weakSig.toString('hex') } }), null);
  assert.throws(() => encodeRecord({ op: 'mint', tick: 'cate', amt: 1, n: '0' }));
  assert.throws(() => encodeRecord({ op: 'mint', tick: 'cate', amt: '1', n: '0', sig: 'extra' }));
  const body = Buffer.from(`0784${account}`, 'hex');
  const checksum = createHash('sha256').update(createHash('sha256').update(body).digest()).digest().subarray(0, 4);
  let n = BigInt(`0x${Buffer.concat([body, checksum]).toString('hex')}`);
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let address = '';
  while (n) { address = alphabet[Number(n % 58n)] + address; n /= 58n; }
  assert.equal(addressHash(address, 'testnet'), account);
  assert.throws(() => addressHash(address, 'devnet'));
});

test('indexer replays balances and rolls back a reorganized block', async () => {
  const blocks = new Map([
    [29532, { height: 29532, hash: '1'.repeat(64), previousblockhash: '0'.repeat(64),
      tx: [tx({ op: 'deploy', tick: 'cate', max: '1000', lim: '100', dec: '2', start: '1' }, 'd')] }],
    [29533, { height: 29533, hash: '2'.repeat(64), previousblockhash: '1'.repeat(64),
      tx: [tx({ op: 'mint', tick: 'cate', amt: '50', n: '0' }, 'm')] }],
    [29534, { height: 29534, hash: '3'.repeat(64), previousblockhash: '2'.repeat(64),
      tx: [tx({ op: 'transfer', tick: 'cate', amt: '20', n: '1', to: 'b'.repeat(40) }, 't')] }]
  ]);
  const rpc = { async call(method, params = []) {
    if (method === 'getblockcount') return 29534;
    if (method === 'getblockhash') return params[0] === 0 ? genesis : blocks.get(params[0]).hash;
    if (method === 'getblock') return [...blocks.values()].find(x => x.hash === params[0]);
    throw Error(method);
  } };
  const db = join(await mkdtemp(join(tmpdir(), 'cate20-')), 'index.json');
  let result = await sync(rpc, db, genesis, 29532);
  assert.equal(result.state.tokens.cate.balances[account], '30');
  assert.equal(result.state.tokens.cate.balances['b'.repeat(40)], '20');
  blocks.set(29534, { height: 29534, hash: '4'.repeat(64), previousblockhash: '2'.repeat(64), tx: [] });
  result = await sync(rpc, db, genesis, 29532);
  assert.equal(result.state.tokens.cate.balances[account], '50');
  assert.equal(result.state.tokens.cate.balances['b'.repeat(40)], undefined);
  assert.equal(JSON.parse(await readFile(db, 'utf8')).blocks.at(-1).hash, '4'.repeat(64));
  assert.equal(extract(blocks.get(29534)).length, 0);
});

test('fixed deployment assigns all base units and rejects minting', async () => {
  const { emptyState, apply } = await import('../src/chain-reducer.mjs');
  const state = emptyState();
  const sender = account;
  const record = op => ({ hex: encodeRecord(op).toString('hex') });
  assert.equal(apply(state, record({ op: 'deploy-fixed', tick: 'fixed', dec: '18' }), sender, 29533, genesis), true);
  assert.equal(state.tokens.fixed.balances[sender], '1000000000000000000000000000');
  assert.equal(apply(state, record({ op: 'mint', tick: 'fixed', amt: '1', n: '0' }), sender, 29534, genesis), false);
  assert.equal(apply(state, record({ op: 'transfer', tick: 'fixed', amt: '1', n: '0', to: 'b'.repeat(40) }), sender, 29534, genesis), true);
  assert.equal(state.tokens.fixed.minted, '1000000000000000000000000000');
  assert.equal(apply(state, record({ op: 'deploy', tick: 'late', max: '1', lim: '1', dec: '0', start: '0' }), sender, 29533, genesis), false);
});

test('standard deployment fixes supply and ticker, then closes version 2 creation', async () => {
  const { emptyState, apply } = await import('../src/chain-reducer.mjs');
  const state = emptyState();
  const sender = account;
  const record = op => ({ hex: encodeRecord(op).toString('hex') });
  const deploy = { op: 'deploy-standard', tick: 'EIGHT' };
  assert.equal(encodeRecord(deploy).length, 14);
  assert.throws(() => encodeRecord({ ...deploy, tick: 'é' }));
  assert.throws(() => encodeRecord({ ...deploy, tick: 'ninechars' }));
  assert.throws(() => encodeRecord({ ...deploy, dec: '8' }));
  const nonAscii = encodeRecord(deploy);
  nonAscii[6] = 0xc5;
  assert.equal(decodeRecord(nonAscii), null);
  assert.throws(() => encodeRecord({ op: 'transfer', tick: 'EIGHT1', amt: '1', n: '0', to: 'b'.repeat(40) }));
  assert.equal(apply(state, record({ op: 'deploy', tick: 'legacy', max: '1', lim: '1', dec: '0', start: '0' }), sender, 29532, genesis), true);
  assert.equal(apply(state, record({ op: 'deploy-standard', tick: 'LEGACY' }), sender, 29533, genesis), false);
  assert.equal(apply(state, record(deploy), sender, 29534, genesis), true);
  assert.equal(state.tokens.EIGHT.dec, '8');
  assert.equal(state.tokens.EIGHT.balances[sender], '4200000000000000000');
  assert.equal(apply(state, record({ op: 'deploy-fixed', tick: 'later', dec: '2' }), sender, 29535, genesis), false);
  assert.equal(apply(state, record({ op: 'transfer', tick: 'EIGHT', amt: '1', n: '0', to: 'b'.repeat(40) }), sender, 29535, genesis), true);
  assert.equal(state.tokens.EIGHT.minted, '4200000000000000000');
});
