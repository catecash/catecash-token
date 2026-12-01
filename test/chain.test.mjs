import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeRecord, decodeRecord, recordFromOutput, p2pkhSigner, addressHash } from '../src/carrier.mjs';
import { extract, sync } from '../src/indexer.mjs';

const genesis = 'a'.repeat(64);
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
    { op: 'mint', tick: 'cate', amt: '50', n: '0' },
    { op: 'transfer', tick: 'cate', amt: '20', n: '1', to: 'b'.repeat(40) }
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
    [1, { height: 1, hash: '1'.repeat(64), previousblockhash: genesis,
      tx: [tx({ op: 'deploy', tick: 'cate', max: '1000', lim: '100', dec: '2', start: '1' }, 'd')] }],
    [2, { height: 2, hash: '2'.repeat(64), previousblockhash: '1'.repeat(64),
      tx: [tx({ op: 'mint', tick: 'cate', amt: '50', n: '0' }, 'm')] }],
    [3, { height: 3, hash: '3'.repeat(64), previousblockhash: '2'.repeat(64),
      tx: [tx({ op: 'transfer', tick: 'cate', amt: '20', n: '1', to: 'b'.repeat(40) }, 't')] }]
  ]);
  const rpc = { async call(method, params = []) {
    if (method === 'getblockcount') return 3;
    if (method === 'getblockhash') return params[0] === 0 ? genesis : blocks.get(params[0]).hash;
    if (method === 'getblock') return [...blocks.values()].find(x => x.hash === params[0]);
    throw Error(method);
  } };
  const db = join(await mkdtemp(join(tmpdir(), 'cate20-')), 'index.json');
  let result = await sync(rpc, db, genesis);
  assert.equal(result.state.tokens.cate.balances[account], '30');
  assert.equal(result.state.tokens.cate.balances['b'.repeat(40)], '20');
  blocks.set(3, { height: 3, hash: '4'.repeat(64), previousblockhash: '2'.repeat(64), tx: [] });
  result = await sync(rpc, db, genesis);
  assert.equal(result.state.tokens.cate.balances[account], '50');
  assert.equal(result.state.tokens.cate.balances['b'.repeat(40)], undefined);
  assert.equal(JSON.parse(await readFile(db, 'utf8')).blocks.at(-1).hash, '4'.repeat(64));
  assert.equal(extract(blocks.get(3)).length, 0);
});
