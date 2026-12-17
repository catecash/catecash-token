import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeIntent, encodeFill, decodeIntent, decodeFill, intentRecordFromOutput } from '../src/intent-record.mjs';
import { decodeSale } from '../src/sale.mjs';

const intent = { ticker: 'SALE', amount: '100', nonce: '0', priceCatemoto: '1000', expiryHeight: '100' };
const fill = { intentTxid: 'ab'.repeat(32), intentVout: '1' };
const intentHex = '4341545302010153414c4500000000' + '00'.repeat(15) + '64' +
  '00'.repeat(8) + '00000000000003e8' + '00000064';
const fillHex = '43415453020201' + 'ab'.repeat(32) + '00000001';
const output = payload => `6a${(payload.length / 2).toString(16).padStart(2, '0')}${payload}`;

test('indexer parses the same Devnet intent and fill bytes as the DEX', () => {
  assert.equal(encodeIntent(intent).toString('hex'), intentHex);
  assert.equal(encodeFill(fill).toString('hex'), fillHex);
  assert.deepEqual(decodeIntent(Buffer.from(intentHex, 'hex')), intent);
  assert.deepEqual(decodeFill(Buffer.from(fillHex, 'hex')), fill);
  assert.deepEqual(intentRecordFromOutput(output(intentHex)), { kind: 'intent', ...intent });
  assert.deepEqual(intentRecordFromOutput(output(fillHex)), { kind: 'fill', ...fill });
  assert.equal(decodeSale(Buffer.from(intentHex, 'hex')), null);
});

test('indexer parser rejects changed or noncanonical bytes', () => {
  const changed = Buffer.from(intentHex, 'hex'); changed[7] = 0x61;
  assert.equal(decodeIntent(changed), null);
  const other = Buffer.from(fillHex, 'hex'); other[42] = 2;
  assert.equal(decodeFill(other), null);
  assert.equal(intentRecordFromOutput(`6a4c33${intentHex}`), null);
  assert.equal(intentRecordFromOutput(`${output(fillHex)}00`), null);
  assert.equal(intentRecordFromOutput(`${output(fillHex)}f`), null);
});

test('Testnet intent and fill use tag 02 and reject cross-network interpretation', () => {
  const testIntent = encodeIntent(intent, 'testnet');
  const testFill = encodeFill(fill, 'testnet');
  assert.equal(testIntent[6], 2);
  assert.equal(testFill[6], 2);
  assert.deepEqual(decodeIntent(testIntent, 'testnet'), intent);
  assert.deepEqual(decodeFill(testFill, 'testnet'), fill);
  assert.equal(decodeIntent(testIntent), null);
  assert.equal(decodeFill(testFill), null);
  assert.equal(decodeIntent(Buffer.from(intentHex, 'hex'), 'testnet'), null);
  assert.equal(decodeFill(Buffer.from(fillHex, 'hex'), 'testnet'), null);
  assert.deepEqual(intentRecordFromOutput(output(testIntent.toString('hex')), 'testnet'),
    { kind: 'intent', ...intent });
  assert.deepEqual(intentRecordFromOutput(output(testFill.toString('hex')), 'testnet'),
    { kind: 'fill', ...fill });
});

test('Mainnet intent and fill use tag 03 and reject other network bytes', () => {
  const mainIntent = encodeIntent(intent, 'mainnet');
  const mainFill = encodeFill(fill, 'mainnet');
  assert.equal(mainIntent[6], 3);
  assert.equal(mainFill[6], 3);
  assert.deepEqual(decodeIntent(mainIntent, 'mainnet'), intent);
  assert.deepEqual(decodeFill(mainFill, 'mainnet'), fill);
  for (const network of ['devnet', 'testnet']) {
    assert.equal(decodeIntent(mainIntent, network), null);
    assert.equal(decodeFill(mainFill, network), null);
    assert.equal(decodeIntent(encodeIntent(intent, network), 'mainnet'), null);
    assert.equal(decodeFill(encodeFill(fill, network), 'mainnet'), null);
  }
  assert.deepEqual(intentRecordFromOutput(output(mainIntent.toString('hex')), 'mainnet'),
    { kind: 'intent', ...intent });
  assert.deepEqual(intentRecordFromOutput(output(mainFill.toString('hex')), 'mainnet'),
    { kind: 'fill', ...fill });
});
