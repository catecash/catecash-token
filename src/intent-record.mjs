// Confirmed-intent wire format; accounting is in intent.mjs.
const MAGIC = Buffer.from('CATS');
const MAX64 = (1n << 64n) - 1n;
const MAX128 = (1n << 128n) - 1n;
const TICKER = /^[A-Z]{1,8}$/;
const TXID = /^[0-9a-f]{64}$/;
const NETWORK_TAG = Object.freeze({ devnet: 1, testnet: 2, mainnet: 3 });

function tag(network) {
  const value = NETWORK_TAG[network];
  if (!value) throw Error('unsupported intent network');
  return value;
}

function uint(value, max, positive = false) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value))
    throw Error('noncanonical integer');
  const n = BigInt(value);
  if (n > max || (positive && n === 0n)) throw Error('integer out of range');
  return n;
}
function put(n, width) {
  const b = Buffer.alloc(width);
  for (let i = width - 1; i >= 0; i--) { b[i] = Number(n & 255n); n >>= 8n; }
  return b;
}
function get(b, offset, width) {
  let n = 0n;
  for (let i = offset; i < offset + width; i++) n = (n << 8n) | BigInt(b[i]);
  return n.toString();
}

export function encodeIntent({ ticker, amount, nonce, priceCatemoto, expiryHeight }, network = 'devnet') {
  if (!TICKER.test(ticker)) throw Error('invalid ticker');
  const tick = Buffer.alloc(8); tick.write(ticker, 'ascii');
  return Buffer.concat([MAGIC, Buffer.from([2, 1, tag(network)]), tick,
    put(uint(amount, MAX128, true), 16), put(uint(nonce, MAX64), 8),
    put(uint(priceCatemoto, MAX64, true), 8), put(uint(expiryHeight, 0xffffffffn, true), 4)]);
}

export function encodeFill({ intentTxid, intentVout }, network = 'devnet') {
  if (!TXID.test(intentTxid) || intentVout !== '1') throw Error('invalid intent outpoint');
  return Buffer.concat([MAGIC, Buffer.from([2, 2, tag(network)]),
    Buffer.from(intentTxid, 'hex'), put(1n, 4)]);
}

export function decodeIntent(bytes, network = 'devnet') {
  const b = Buffer.from(bytes);
  if (b.length !== 51 || !b.subarray(0, 4).equals(MAGIC) || b[4] !== 2 || b[5] !== 1 || b[6] !== tag(network))
    return null;
  const tick = b.subarray(7, 15), end = tick.indexOf(0);
  const ticker = tick.subarray(0, end < 0 ? 8 : end).toString('ascii');
  if (!TICKER.test(ticker) || (end >= 0 && tick.subarray(end).some(x => x !== 0))) return null;
  const intent = { ticker, amount: get(b, 15, 16), nonce: get(b, 31, 8),
    priceCatemoto: get(b, 39, 8), expiryHeight: get(b, 47, 4) };
  try { return encodeIntent(intent, network).equals(b) ? intent : null; } catch { return null; }
}

export function decodeFill(bytes, network = 'devnet') {
  const b = Buffer.from(bytes);
  if (b.length !== 43 || !b.subarray(0, 4).equals(MAGIC) || b[4] !== 2 || b[5] !== 2 || b[6] !== tag(network))
    return null;
  const fill = { intentTxid: b.subarray(7, 39).toString('hex'), intentVout: get(b, 39, 4) };
  try { return encodeFill(fill, network).equals(b) ? fill : null; } catch { return null; }
}

export function intentRecordFromOutput(scriptHex, network = 'devnet') {
  if (typeof scriptHex !== 'string' || scriptHex.length % 2 || !/^[0-9a-f]+$/i.test(scriptHex)) return null;
  const script = Buffer.from(scriptHex, 'hex');
  if (script[0] !== 0x6a || script.length < 3 || script[1] !== script.length - 2) return null;
  const payload = script.subarray(2);
  const intent = decodeIntent(payload, network);
  if (intent) return { kind: 'intent', ...intent };
  const fill = decodeFill(payload, network);
  return fill ? { kind: 'fill', ...fill } : null;
}
