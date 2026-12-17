import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeRecord } from '../src/carrier.mjs';
import { encodeDexRecord } from '../src/dex.mjs';
import { encodeIntent, encodeFill } from '../src/intent-record.mjs';
import { replay } from '../src/chain-reducer.mjs';
import { DEVNET_GENESIS } from '../src/intent.mjs';

const seller = 'a'.repeat(40), buyer = 'b'.repeat(40);
const token = op => ({ sender: seller, hex: encodeRecord(op).toString('hex') });
const intent = (nonce, expiryHeight = '20', txid = '11'.repeat(32)) => ({ kind: 'intent', sender: seller, txid,
  anchorVout: 1, hex: encodeIntent({ ticker: 'SALE', amount: '100', nonce,
    priceCatemoto: '1000', expiryHeight }).toString('hex') });
const dex = op => ({ sender: seller, hex: encodeDexRecord(op).toString('hex') });
const fill = (height = 20, txid = '33'.repeat(32), priceCatemoto = '1000') => ({
  kind: 'fill', txid, sender: seller, buyer, intentTxid: '11'.repeat(32),
  anchorVout: 1, expiryHeight: height, priceCatemoto,
  hex: encodeFill({ intentTxid: '11'.repeat(32), intentVout: '1' }).toString('hex') });
function oldSale(nonce) {
  const bytes = Buffer.alloc(51);
  bytes.write('CATS'); bytes.set([1, 1, 1], 4); bytes.write('SALE', 7);
  bytes.writeBigUInt64BE(100n, 23);
  bytes.writeBigUInt64BE(BigInt(nonce), 31);
  bytes.writeBigUInt64BE(1000n, 39);
  bytes.writeUInt32BE(20, 47);
  return { kind: 'sale', sender: seller, buyer, hex: bytes.toString('hex') };
}
const transfer = (tick, n, amt = '5') => token({ op: 'transfer', tick, amt, n, to: buyer });
const setup = [token({ op: 'deploy-standard', tick: 'SALE' }),
  token({ op: 'deploy-standard', tick: 'OTHER' })];

test('accepted intent blocks same-ticker debits through expiry, not earlier or unrelated transfers', () => {
  const before = transfer('SALE', '0', '7');
  const accepted = intent('1');
  const blocked = transfer('SALE', '2');
  const blockedSale = oldSale('2');
  const blockedDex = dex({ op: 'create', token0: 'OTHER', token1: 'SALE', n: '2',
    deadline: '20', amount0: '10000', amount1: '10000', minShares: '9000' });
  const other = transfer('OTHER', '2', '3');
  const lastBlock = transfer('SALE', '3');
  const afterExpiry = transfer('SALE', '3');
  const state = replay([{ height: 1, records: setup },
    { height: 2, records: [before, accepted, blocked, blockedSale, blockedDex, other] },
    { height: 20, records: [lastBlock] },
    { height: 21, records: [afterExpiry] }], DEVNET_GENESIS, 1, 1, 1);
  assert.deepEqual([before.applied, accepted.applied, blocked.applied, blockedSale.applied,
    blockedDex.applied, other.applied, lastBlock.applied, afterExpiry.applied],
  [true, true, false, false, false, true, false, true]);
  assert.equal(state.tokens.SALE.balances[buyer], '12');
  assert.equal(state.tokens.OTHER.balances[buyer], '3');
  assert.equal(state.nonces[seller], '4');
  assert.deepEqual(state.pools, {});
});

test('a seller intent leaves another holder free to transfer the same ticker', () => {
  const otherSeller = 'c'.repeat(40);
  const fund = { sender: seller,
    hex: encodeRecord({ op: 'transfer', tick: 'SALE', amt: '10', n: '0', to: otherSeller }).toString('hex') };
  const accepted = intent('1');
  const sellerDebit = transfer('SALE', '2');
  const otherDebit = { sender: otherSeller,
    hex: encodeRecord({ op: 'transfer', tick: 'SALE', amt: '3', n: '0', to: buyer }).toString('hex') };
  const state = replay([{ height: 1, records: setup },
    { height: 2, records: [fund, accepted, sellerDebit, otherDebit] }],
  DEVNET_GENESIS, null, null, 1);
  assert.deepEqual([fund.applied, accepted.applied, sellerDebit.applied, otherDebit.applied],
    [true, true, false, true]);
  assert.equal(state.tokens.SALE.balances[otherSeller], '7');
  assert.equal(state.tokens.SALE.balances[buyer], '3');
  assert.equal(state.nonces[otherSeller], '1');
});

test('a transfer before the intent can make it inert; later transfer then uses its nonce', () => {
  const first = transfer('SALE', '0', '7');
  const stale = intent('0');
  const second = transfer('SALE', '1', '5');
  const state = replay([{ height: 1, records: setup },
    { height: 2, records: [first, stale, second] }], DEVNET_GENESIS, null, null, 1);
  assert.deepEqual([first.applied, stale.applied, second.applied], [true, false, true]);
  assert.deepEqual(state.intents, {});
  assert.equal(state.tokens.SALE.balances[buyer], '12');
  assert.equal(state.nonces[seller], '2');
});

test('a new intent can replace the active account index after the prior expiry', () => {
  const first = intent('0');
  const second = intent('1', '30', '22'.repeat(32));
  const state = replay([{ height: 1, records: setup },
    { height: 2, records: [first] }, { height: 21, records: [second] }],
  DEVNET_GENESIS, null, null, 1);
  assert.deepEqual([first.applied, second.applied], [true, true]);
  assert.equal(state.activeIntents[`${seller}:SALE`], `${'22'.repeat(32)}:1`);
  assert.equal(state.intents[`${'11'.repeat(32)}:1`].status, 'accepted');
  assert.equal(state.nonces[seller], '2');
});

test('one fill at the inclusive expiry moves the accepted amount without another nonce check', () => {
  const accepted = intent('0');
  const other = transfer('OTHER', '1');
  const spent = fill();
  const duplicate = fill(20, '44'.repeat(32));
  const state = replay([{ height: 1, records: setup },
    { height: 2, records: [accepted, other] },
    { height: 20, records: [spent, duplicate] }], DEVNET_GENESIS, null, null, 1);
  assert.deepEqual([accepted.applied, other.applied, spent.applied, duplicate.applied],
    [true, true, true, false]);
  assert.equal(state.tokens.SALE.balances[buyer], '100');
  assert.equal(state.nonces[seller], '2');
  assert.deepEqual({ status: state.intents[`${'11'.repeat(32)}:1`].status,
    fillTxid: state.intents[`${'11'.repeat(32)}:1`].fillTxid },
  { status: 'filled', fillTxid: '33'.repeat(32) });
  assert.equal(state.activeIntents[`${seller}:SALE`], undefined);
});

test('wrong price, expiry, missing intent and post-expiry fill remain inert', () => {
  const accepted = intent('0');
  const wrongPrice = fill(20, '33'.repeat(32), '999');
  const wrongExpiry = fill(21, '44'.repeat(32));
  const late = fill(20, '55'.repeat(32));
  const missing = { ...fill(20, '66'.repeat(32)), intentTxid: 'aa'.repeat(32) };
  const state = replay([{ height: 1, records: setup },
    { height: 2, records: [accepted, wrongPrice, wrongExpiry, missing] },
    { height: 21, records: [late] }], DEVNET_GENESIS, null, null, 1);
  assert.deepEqual([wrongPrice.applied, wrongExpiry.applied, missing.applied, late.applied],
    [false, false, false, false]);
  assert.equal(state.tokens.SALE.balances[buyer], undefined);
  assert.equal(state.intents[`${'11'.repeat(32)}:1`].status, 'accepted');
});
