import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { createMemo, parseMemo, publicKeyHex, signOperation, verifyOperation } from '../src/protocol.mjs';
import { applyRecord, createState, replayRecords, snapshot } from '../src/reducer.mjs';

const genesis = 'a'.repeat(64);
const otherGenesis = 'b'.repeat(64);
const aliceKey = generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).privateKey;
const bobKey = generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).privateKey;
const alice = publicKeyHex(aliceKey);
const bob = publicKeyHex(bobKey);
const deploy = createMemo({ p: 'cate-20', op: 'deploy', tick: 'cat', max: '150', lim: '100', dec: '2' });
const signed = (operation, key = aliceKey) => createMemo(signOperation({ p: 'cate-20', tick: 'cat', ...operation }, key, genesis));

test('canonical wire format rejects duplicate keys, whitespace and JSON numbers', () => {
  assert.deepEqual(parseMemo(deploy), { dec: '2', lim: '100', max: '150', op: 'deploy', p: 'cate-20', tick: 'cat' });
  assert.equal(parseMemo('{"p":"cate-20","p":"cate-20"}'), null);
  assert.equal(parseMemo(` ${deploy}`), null);
  assert.equal(parseMemo('{"amt":1,"op":"mint","p":"cate-20"}'), null);
  assert.equal(parseMemo('x'.repeat(513)), null);
});

test('signatures bind operations to the Catecash genesis and account', () => {
  const op = signOperation({ p: 'cate-20', op: 'mint', tick: 'cat', amt: '25', acct: alice, n: '0' }, aliceKey, genesis);
  assert.equal(verifyOperation(op, genesis), true);
  assert.equal(verifyOperation(op, otherGenesis), false);
  assert.equal(verifyOperation({ ...op, amt: '26' }, genesis), false);
  assert.throws(() => signOperation({ p: 'cate-20', op: 'mint', tick: 'cat', amt: '25', acct: bob, n: '0' }, aliceKey, genesis));
});

test('deploy, mint and transfer replay deterministically with nonces and supply cap', () => {
  const mint = signed({ op: 'mint', amt: '100', acct: alice, n: '0' });
  const tail = signed({ op: 'mint', amt: '100', acct: alice, n: '1' });
  const transfer = signed({ op: 'transfer', amt: '40', acct: alice, to: bob, n: '2' });
  const replay = replayRecords(genesis, [
    { height: 2, txIndex: 1, recordIndex: 0, memo: transfer },
    { height: 1, txIndex: 1, recordIndex: 0, memo: mint },
    { height: 1, txIndex: 2, recordIndex: 0, memo: tail },
    { height: 1, txIndex: 0, recordIndex: 0, memo: deploy }
  ]);
  assert.deepEqual(snapshot(replay), { cat: {
    max: '150', lim: '100', dec: 2, start: 0, minted: '150',
    balances: { [alice]: '110', [bob]: '40' }
  } });
  assert.equal(replay.nonces.get(alice), 3n);
  assert.equal(applyRecord(replay, transfer, 3), false);
  assert.equal(applyRecord(replay, signed({ op: 'mint', amt: '1', acct: alice, n: '3' }), 3), false);
});

test('inert records do not consume a nonce or alter balances', () => {
  const state = createState(genesis);
  assert.equal(applyRecord(state, signed({ op: 'mint', amt: '5', acct: alice, n: '0' }), 0), false);
  assert.equal(applyRecord(state, deploy, 1), true);
  assert.equal(applyRecord(state, signed({ op: 'transfer', amt: '1', acct: alice, to: bob, n: '0' }), 2), false);
  assert.equal(state.nonces.has(alice), false);
  assert.equal(applyRecord(state, signed({ op: 'mint', amt: '10', acct: alice, n: '0' }), 3), true);
  assert.equal(applyRecord(state, signed({ op: 'transfer', amt: '11', acct: alice, to: bob, n: '1' }), 4), false);
  assert.equal(state.nonces.get(alice), 1n);
});
