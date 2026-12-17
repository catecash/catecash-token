import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeRecord } from '../src/carrier.mjs';
import { sync } from '../src/indexer.mjs';
import { decodeSale, saleFromOutput, protocolOutputCount } from '../src/sale.mjs';

const genesis = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
const pub = n => Buffer.concat([Buffer.from([2]), Buffer.alloc(32, n)]);
const owner = p => createHash('ripemd160').update(createHash('sha256').update(p).digest()).digest('hex');
const seller = owner(pub(1)), buyer = owner(pub(2)), other = owner(pub(3));
const script = hash => `76a914${hash}88ac`;
const sig = (p, type) => {
  const der = Buffer.from('3006020101020101', 'hex');
  const signed = Buffer.concat([der, Buffer.from([type])]);
  return Buffer.concat([Buffer.from([signed.length]), signed, Buffer.from([33]), p]).toString('hex');
};
const record = payload => `6a${payload.length.toString(16).padStart(2, '0')}${payload.toString('hex')}`;
function salePayload(nonce = 0n) {
  const b = Buffer.alloc(51);
  b.write('CATS'); b.set([1, 1, 1], 4); b.write('SALE', 7);
  b.writeBigUInt64BE(100n, 23); // 128-bit amount: high half remains zero.
  b.writeBigUInt64BE(nonce, 31);
  b.writeBigUInt64BE(1000n, 39);
  b.writeUInt32BE(20, 47);
  return b;
}
const txid = n => n.toString(16).padStart(64, '0');
function saleTx(id, payload = salePayload(), payout = 1700, extras = [], sellerIds = [10, 11]) {
  return { txid: txid(id), expiryheight: 20,
    vin: [{ txid: txid(sellerIds[0]), vout: 0, prevout: { height: 1, scriptPubKey: { hex: script(seller) } },
      scriptSig: { hex: sig(pub(1), 0x83) } },
    { txid: txid(sellerIds[1]), vout: 0, prevout: { height: 1, scriptPubKey: { hex: script(seller) } },
      scriptSig: { hex: sig(pub(1), 0x83) } },
    { txid: txid(12), vout: 0, prevout: { height: 1, scriptPubKey: { hex: script(buyer) } },
      scriptSig: { hex: sig(pub(2), 0x01) } }],
    vout: [{ valueZat: payout, scriptPubKey: { hex: script(seller) } },
      { valueZat: 0, scriptPubKey: { hex: record(payload) } }, ...extras] };
}
function cat2(op, id) {
  const payload = encodeRecord(op);
  return { txid: txid(id), vin: [{ scriptSig: { hex: sig(pub(1), 0x01) },
    prevout: { scriptPubKey: { hex: script(seller) } } }],
  vout: [{ valueZat: 0, scriptPubKey: { hex: record(payload) } }] };
}
function fixture(sales) {
  const source = n => ({ txid: txid(n), vout: [{ valueZat: [10, 13].includes(n) ? 500 : [11, 14].includes(n) ? 200 : 2000,
    scriptPubKey: { hex: script(n === 12 ? buyer : seller) } }] });
  const blocks = new Map([
    [1, { height: 1, hash: txid(101), previousblockhash: genesis,
      tx: [cat2({ op: 'deploy-standard', tick: 'SALE' }, 1), source(10), source(11), source(12), source(13), source(14)] }],
    [2, { height: 2, hash: txid(102), previousblockhash: txid(101), tx: sales }]
  ]);
  const rpc = { async call(method, params = []) {
    if (method === 'getblockcount') return 2;
    if (method === 'getblockhash') return params[0] === 0 ? genesis : blocks.get(params[0]).hash;
    if (method === 'getblock') return [...blocks.values()].find(block => block.hash === params[0]);
    throw Error(method);
  } };
  return { blocks, rpc };
}
async function run(sales, activation = 2) {
  const { rpc } = fixture(sales);
  const dir = await mkdtemp(join(tmpdir(), 'cate-sale-'));
  return sync(rpc, join(dir, 'index.json'), genesis, 1, null, activation);
}

test('CATS is separate from CAT2 and canonical bytes reject trailing data', () => {
  const payload = salePayload();
  assert.equal(decodeSale(payload).ticker, 'SALE');
  assert.equal(saleFromOutput(record(payload)).priceZat, '1000');
  assert.equal(decodeSale(Buffer.concat([payload, Buffer.from([0])])), null);
  for (const [offset, value] of [[4, 2], [5, 2], [6, 9], [7, 97], [15, 0]]) {
    const changed = Buffer.from(payload); changed[offset] = value;
    if (offset !== 15) assert.equal(decodeSale(changed), null);
  }
  assert.equal(saleFromOutput(`6a4c33${payload.toString('hex')}`), null);
  assert.equal(protocolOutputCount(saleTx(2, payload, 1700,
    [{ valueZat: 0, scriptPubKey: { hex: record(encodeRecord({ op: 'deploy-standard', tick: 'EXTRA' })) } }])), 2);
  const padded = `6a4d3300${payload.toString('hex')}`;
  assert.equal(protocolOutputCount(saleTx(2, payload, 1700,
    [{ valueZat: 0, scriptPubKey: { hex: padded } }])), 2);
});

test('confirmed CATS sale uses exact chain prevouts and shared CAT2 nonce', async () => {
  const result = await run([saleTx(2), saleTx(3, salePayload(), 1700, [], [13, 14])]);
  const token = result.state.tokens.SALE;
  assert.equal(token.balances[buyer], '100');
  assert.equal(token.balances[seller], (42_000_000_000n * 100_000_000n - 100n).toString());
  assert.equal(result.state.nonces[seller], '1');
  assert.deepEqual(result.state.tokens.SALE.balances[other], undefined);
  assert.deepEqual(result.state.pools, {});
});

test('bad payout, extra record, stale nonce and inactive CATS are inert; CAT2 remains valid', async () => {
  const extra = { valueZat: 0, scriptPubKey: { hex: record(encodeRecord({ op: 'deploy-standard', tick: 'EXTRA' })) } };
  const invalid = [saleTx(2, salePayload(), 1699), saleTx(3, salePayload(), 1700, [extra]),
    saleTx(4, salePayload(1n), 1700),
    cat2({ op: 'transfer', tick: 'SALE', amt: '7', n: '0', to: other }, 5)];
  const result = await run(invalid);
  assert.equal(result.state.tokens.SALE.balances[buyer], undefined);
  assert.equal(result.state.tokens.SALE.balances[other], '7');
  assert.equal(result.state.nonces[seller], '1');
  const inactive = await run([saleTx(2)], null);
  assert.equal(inactive.state.tokens.SALE.balances[buyer], undefined);
});
