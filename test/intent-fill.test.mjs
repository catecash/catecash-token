import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeRecord } from '../src/carrier.mjs';
import { encodeIntent, encodeFill } from '../src/intent-record.mjs';
import { DEVNET_GENESIS, TESTNET_GENESIS, MAINNET_GENESIS, extractFill, intentView } from '../src/intent.mjs';
import { sync } from '../src/indexer.mjs';

const txid = n => n.toString(16).padStart(64, '0');
const pub = n => Buffer.from(`02${n.toString(16).padStart(2, '0').repeat(32)}`, 'hex');
const owner = p => createHash('ripemd160').update(createHash('sha256').update(p).digest()).digest('hex');
const seller = owner(pub(1)), buyer = owner(pub(2));
const script = hash => `76a914${hash}88ac`;
const carrier = bytes => `6a${bytes.length.toString(16).padStart(2, '0')}${bytes.toString('hex')}`;
const sig = (p, type) => {
  const der = Buffer.from('3006020101020101', 'hex');
  const signed = Buffer.concat([der, Buffer.from([type])]);
  return Buffer.concat([Buffer.from([signed.length]), signed, Buffer.from([33]), p]).toString('hex');
};
const input = (id, height, hash, p, type, vout = 0) => ({ txid: txid(id), vout,
  prevout: { height, scriptPubKey: { hex: script(hash) } },
  scriptSig: { hex: sig(p, type) } });
const output = (valueZat, hex) => ({ valueZat, scriptPubKey: { hex } });
const deploy = { txid: txid(1), vin: [input(10, 1, seller, pub(1), 1)],
  vout: [output(0, carrier(encodeRecord({ op: 'deploy-standard', tick: 'SALE' })))] };
const source = (id, hash, valueZat) => ({ txid: txid(id),
  vout: [output(valueZat, script(hash))] });
const intent = { txid: txid(20), expiryheight: 20,
  vin: [input(10, 1, seller, pub(1), 1)],
  vout: [output(0, carrier(encodeIntent({ ticker: 'SALE', amount: '100',
    nonce: '0', priceCatemoto: '1000', expiryHeight: '20' }))),
  output(1000, script(seller))] };
function fill(id = 30, payout = 4000, network = 'devnet') {
  return { txid: txid(id), expiryheight: 20,
    vin: [input(20, 2, seller, pub(1), 0x83, 1),
      input(11, 1, seller, pub(1), 0x83), input(12, 1, buyer, pub(2), 1)],
    vout: [output(payout, script(seller)), output(0, carrier(encodeFill({
      intentTxid: txid(20), intentVout: '1' }, network))), output(3000, script(buyer))] };
}
function chain(last = [fill()], genesis = DEVNET_GENESIS, offer = intent) {
  const blocks = new Map([
    [1, { height: 1, hash: txid(101), previousblockhash: genesis,
      tx: [deploy, source(10, seller, 5000), source(11, seller, 2000),
        source(12, buyer, 5000)] }],
    [2, { height: 2, hash: txid(102), previousblockhash: txid(101), tx: [offer] }],
    [3, { height: 3, hash: txid(103), previousblockhash: txid(102), tx: last }]
  ]);
  const rpc = { async call(method, params = []) {
    if (method === 'getblockcount') return 3;
    if (method === 'getblockhash') return params[0] === 0 ? genesis : blocks.get(params[0]).hash;
    if (method === 'getblock') return [...blocks.values()].find(b => b.hash === params[0]);
    throw Error(method);
  } };
  return { blocks, rpc };
}

test('confirmed fill resolves exact inputs, applies accepted amount, and reverses on reorg', async () => {
  const { blocks, rpc } = chain();
  const db = join(await mkdtemp(join(tmpdir(), 'cate-intent-fill-')), 'index.json');
  let result = await sync(rpc, db, DEVNET_GENESIS);
  const applied = result.state.intents[`${txid(20)}:1`];
  assert.equal(applied.status, 'filled');
  assert.equal(applied.fillTxid, txid(30));
  assert.equal(result.state.tokens.SALE.balances[buyer], '100');
  assert.equal(result.state.nonces[seller], '1');
  assert.equal(intentView({ ...result, scannedHeight: 21 }, txid(20)).status, 'filled');
  const legacy = JSON.parse(await readFile(db, 'utf8'));
  delete legacy.fillAccountingVersion;
  legacy.blocks[2].records = [];
  await writeFile(db, JSON.stringify(legacy));
  result = await sync(rpc, db, DEVNET_GENESIS);
  assert.equal(result.state.intents[`${txid(20)}:1`].status, 'filled');
  blocks.set(3, { height: 3, hash: txid(104), previousblockhash: txid(102), tx: [] });
  result = await sync(rpc, db, DEVNET_GENESIS);
  assert.equal(result.state.intents[`${txid(20)}:1`].status, 'accepted');
  assert.equal(result.state.tokens.SALE.balances[buyer], undefined);
});

test('Testnet and Mainnet confirmed fills consume their tagged intents once', async () => {
  for (const [network, genesis] of [['testnet', TESTNET_GENESIS], ['mainnet', MAINNET_GENESIS]]) {
    const offer = { ...intent, vout: [output(0, carrier(encodeIntent({ ticker: 'SALE',
      amount: '100', nonce: '0', priceCatemoto: '1000', expiryHeight: '20' }, network))),
    output(1000, script(seller))] };
    const { rpc } = chain([fill(30, 4000, network), fill(31, 4000, network)], genesis, offer);
    const db = join(await mkdtemp(join(tmpdir(), `cate-intent-${network}-fill-`)), 'index.json');
    const result = await sync(rpc, db, genesis, 1, null, null, 2);
    assert.equal(result.state.intents[`${txid(20)}:1`].status, 'filled');
    assert.equal(result.state.intents[`${txid(20)}:1`].fillTxid, txid(30));
    assert.equal(result.state.tokens.SALE.balances[buyer], '100');
    assert.equal(intentView(result, txid(20)).network, network);
  }
});

test('fill extraction rejects wrong anchor, signature type, or buyer change and records exact payout', async () => {
  const prior = async vin => ({ valueZat: vin.txid === txid(20) ? 1000 :
    vin.txid === txid(11) ? 2000 : 5000,
  script: script(vin.txid === txid(12) ? buyer : seller) });
  assert.equal((await extractFill(fill(), 0, 3, DEVNET_GENESIS, prior)).priceCatemoto, '1000');
  const wrongAnchor = fill(); wrongAnchor.vin[0].vout = 0;
  const wrongType = fill(); wrongType.vin[1].scriptSig.hex = sig(pub(1), 1);
  const wrongPayout = fill(31, 3999);
  const wrongChange = fill(); wrongChange.vout[2].scriptPubKey.hex = script(seller);
  const dustChange = fill(); dustChange.vout[2].valueZat = 1;
  for (const tx of [wrongAnchor, wrongType, wrongPayout, wrongChange, dustChange]) {
    const extracted = await extractFill(tx, 0, 3, DEVNET_GENESIS, prior);
    if (tx === wrongPayout) assert.equal(extracted.priceCatemoto, '999');
    else assert.equal(extracted, null);
  }
});
