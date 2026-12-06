import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeRecord } from '../src/carrier.mjs';
import { encodeDexRecord, decodeDexRecord, dexRecordFromOutput } from '../src/dex.mjs';
import { emptyState, apply, replay } from '../src/chain-reducer.mjs';
import { extract } from '../src/indexer.mjs';

const genesis = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
const alice = 'a'.repeat(40), bob = 'b'.repeat(40);
const height = 30000;
const pair = { token0: 'AAA', token1: 'BBB' };
const rec = op => ({ hex: (op.token0 ? encodeDexRecord(op) : encodeRecord(op)).toString('hex') });
const dex = (op, n, extra = {}) => ({ op, ...pair, n: String(n), deadline: String(height), ...extra });
const applyOp = (state, op, owner = alice, h = height, activation = height) =>
  apply(state, rec(op), owner, h, genesis, activation);

function fixture() {
  const state = emptyState();
  assert.equal(applyOp(state, { op: 'deploy-standard', tick: 'AAA' }), true);
  assert.equal(applyOp(state, { op: 'deploy-standard', tick: 'BBB' }), true);
  return state;
}
function conservation(state) {
  for (const tick of ['AAA', 'BBB']) {
    const accounts = Object.values(state.tokens[tick].balances).reduce((n, x) => n + BigInt(x), 0n);
    const reserves = Object.values(state.pools).reduce((n, p) =>
      n + BigInt(tick === 'AAA' ? p.reserve0 : p.reserve1), 0n);
    assert.equal(accounts + reserves, BigInt(state.tokens[tick].minted));
  }
}

test('DEX records have exact canonical bytes and reject malformed fields', () => {
  const ops = [
    dex('create', 0, { amount0: '10000', amount1: '10000', minShares: '9000' }),
    dex('add', 1, { amount0: '5000', amount1: '5000', minShares: '5000' }),
    dex('remove', 2, { shares: '5000', min0: '1', min1: '1' }),
    dex('swap-exact-in', 3, { direction: '0', amountIn: '1000', minOut: '900' })
  ];
  for (const op of ops) {
    const b = encodeDexRecord(op);
    assert.ok(b.length <= 75);
    assert.deepEqual(decodeDexRecord(b), op);
    assert.deepEqual(dexRecordFromOutput(Buffer.concat([Buffer.from([0x6a, b.length]), b]).toString('hex')), op);
    assert.equal(decodeDexRecord(Buffer.concat([b, Buffer.from([0])])), null);
  }
  assert.throws(() => encodeDexRecord({ ...ops[0], token0: 'BBB' }));
  assert.throws(() => encodeDexRecord({ ...ops[0], amount0: '18446744073709551616' }));
  assert.throws(() => encodeDexRecord({ ...ops[3], direction: '2' }));
});

test('create, add, swap, remove are atomic and conserve both token supplies', () => {
  const state = fixture();
  const create = dex('create', 0, { amount0: '10000', amount1: '10000', minShares: '9000' });
  assert.equal(applyOp(state, create, alice, height, null), false);
  assert.equal(applyOp(state, create), true);
  assert.deepEqual(state.pools['AAA/BBB'], {
    reserve0: '10000', reserve1: '10000', totalShares: '10000', shares: { [alice]: '9000' }
  });
  conservation(state);
  const add = dex('add', 1, { amount0: '5000', amount1: '5000', minShares: '5000' });
  assert.equal(applyOp(state, add), true);
  assert.equal(state.pools['AAA/BBB'].totalShares, '15000');
  conservation(state);
  const before = structuredClone(state);
  assert.equal(applyOp(state, dex('swap-exact-in', 2,
    { direction: '0', amountIn: '1000', minOut: '1000' })), false);
  assert.deepEqual(state, before);
  assert.equal(applyOp(state, dex('swap-exact-in', 2,
    { direction: '0', amountIn: '1000', minOut: '900' })), true);
  const pool = state.pools['AAA/BBB'];
  assert.equal(pool.reserve0, '16000');
  assert.equal(pool.reserve1, '14066');
  assert.ok(BigInt(pool.reserve0) * BigInt(pool.reserve1) >= 15000n * 15000n);
  conservation(state);
  assert.equal(applyOp(state, dex('remove', 3,
    { shares: '5000', min0: '1', min1: '1' })), true);
  assert.equal(state.pools['AAA/BBB'].totalShares, '10000');
  conservation(state);
  const after = structuredClone(state);
  assert.equal(applyOp(state, dex('remove', 4,
    { shares: '9001', min0: '1', min1: '1' })), false);
  assert.deepEqual(state, after);
});

test('deadline, nonce, order, and reorganization replay deterministically', () => {
  const deployments = [
    { ...rec({ op: 'deploy-standard', tick: 'AAA' }), sender: alice },
    { ...rec({ op: 'deploy-standard', tick: 'BBB' }), sender: alice }
  ];
  const create = { ...rec(dex('create', 0,
    { amount0: '10000', amount1: '10000', minShares: '9000' })), sender: alice };
  const swap = { ...rec(dex('swap-exact-in', 1,
    { direction: '0', amountIn: '1000', minOut: '900' })), sender: alice };
  const blocks = [{ height, records: [...deployments, create, swap] }];
  const one = replay(blocks, genesis, height);
  assert.deepEqual(blocks[0].records.map(x => x.applied), [true, true, true, true]);
  assert.equal(one.pools['AAA/BBB'].reserve0, '11000');
  assert.equal(replay(blocks, genesis, height).pools['AAA/BBB'].reserve1, one.pools['AAA/BBB'].reserve1);
  const reordered = replay([{ height, records: [...deployments, swap, create] }], genesis, height);
  assert.equal(reordered.pools['AAA/BBB'].reserve0, '10000');
  assert.equal(reordered.nonces[alice], '1');
  const expired = dex('swap-exact-in', 1,
    { direction: '0', amountIn: '1000', minOut: '900', deadline: String(height - 1) });
  const snapshot = structuredClone(reordered);
  assert.equal(applyOp(reordered, expired), false);
  assert.deepEqual(reordered, snapshot);
  const rollback = replay([{ height, records: deployments }], genesis, height);
  assert.deepEqual(rollback.pools, {});
  conservation(rollback);
});

test('indexer ignores transactions with both token and DEX records', () => {
  const pub = Buffer.from(`02${'11'.repeat(32)}`, 'hex');
  const owner = createHash('ripemd160').update(createHash('sha256').update(pub).digest()).digest('hex');
  const sig = Buffer.from('300602010102010101', 'hex');
  const scriptSig = Buffer.concat([Buffer.from([sig.length]), sig, Buffer.from([33]), pub]).toString('hex');
  const output = op => {
    const b = Buffer.from(rec(op).hex, 'hex');
    return { valueZat: 0, scriptPubKey: { hex: Buffer.concat([Buffer.from([0x6a, b.length]), b]).toString('hex') } };
  };
  const tx = { txid: 'x', vin: [{ scriptSig: { hex: scriptSig },
    prevout: { scriptPubKey: { hex: `76a914${owner}88ac` } } }],
    vout: [output({ op: 'deploy-standard', tick: 'AAA' }),
      output(dex('create', 0, { amount0: '10000', amount1: '10000', minShares: '9000' }))] };
  assert.equal(extract({ tx: [tx] }).length, 0);
  tx.vout.pop();
  assert.equal(extract({ tx: [tx] }).length, 1);
});
