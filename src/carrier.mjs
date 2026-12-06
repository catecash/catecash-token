import { createHash } from 'node:crypto';

// One zero-value OP_RETURN output per transaction. All integers are big-endian.
const MAGIC = Buffer.from('43415432', 'hex'); // CAT2
const MAX128 = (1n << 128n) - 1n;
const TICK = /^[a-z0-9]{1,8}$/;
const STANDARD_TICK = /^[A-Z]{1,8}$/;
const HEX20 = /^[0-9a-f]{40}$/;
const codes = { deploy: 1, mint: 2, transfer: 3, 'deploy-fixed': 1, 'deploy-standard': 1 };
const names = { 1: 'deploy', 2: 'mint', 3: 'transfer' };

function integer(value, max = MAX128, positive = false) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) throw Error('invalid integer string');
  const n = BigInt(value);
  if (n > max || (positive && n === 0n)) throw Error('integer out of range');
  return n;
}
function put(n, bytes) {
  const b = Buffer.alloc(bytes);
  for (let i = bytes - 1; i >= 0; i--) { b[i] = Number(n & 255n); n >>= 8n; }
  return b;
}
function get(b, offset, bytes) {
  let n = 0n;
  for (let i = 0; i < bytes; i++) n = (n << 8n) | BigInt(b[offset + i]);
  return n;
}
export function encodeRecord(op) {
  if (!op || !codes[op.op] ||
      !(op.op === 'deploy-standard' || (op.op === 'transfer' && STANDARD_TICK.test(op.tick))
        ? STANDARD_TICK : TICK).test(op.tick)) throw Error('invalid operation or ticker');
  const fields = { deploy: ['op', 'tick', 'max', 'lim', 'dec', 'start'],
    'deploy-fixed': ['op', 'tick', 'dec'],
    'deploy-standard': ['op', 'tick'],
    mint: ['op', 'tick', 'amt', 'n'], transfer: ['op', 'tick', 'amt', 'n', 'to'] }[op.op];
  if (Object.keys(op).some(key => !fields.includes(key))) throw Error('unknown operation field');
  const tick = Buffer.alloc(8);
  tick.write(op.tick, 'ascii');
  const version = op.op === 'deploy-standard' || (op.op === 'transfer' && STANDARD_TICK.test(op.tick))
    ? 3 : op.op === 'deploy-fixed' ? 2 : 1;
  const parts = [MAGIC, Buffer.from([version, codes[op.op]]), tick];
  if (op.op === 'deploy-standard') {
    // Its 14-byte record contains only the version, operation and ticker.
  } else if (op.op === 'deploy-fixed') {
    parts.push(put(integer(op.dec, 18n), 1));
  } else if (op.op === 'deploy') {
    const max = integer(op.max, MAX128, true);
    const lim = integer(op.lim ?? op.max, MAX128, true);
    if (lim > max) throw Error('limit exceeds supply');
    parts.push(put(max, 16), put(lim, 16), put(integer(op.dec ?? '0', 18n), 1),
      put(integer(op.start ?? '0', 0xffffffffn), 4));
  } else {
    parts.push(put(integer(op.amt, MAX128, true), 16),
      put(integer(op.n, 0xffffffffffffffffn), 8));
    if (op.op === 'transfer') {
      if (!HEX20.test(op.to)) throw Error('recipient must be P2PKH hash160');
      parts.push(Buffer.from(op.to, 'hex'));
    }
  }
  return Buffer.concat(parts);
}
export function decodeRecord(bytes) {
  const b = Buffer.from(bytes);
  if (b.length < 14 || !b.subarray(0, 4).equals(MAGIC)) return null;
  const op = b[4] === 3 && b[5] === 1 ? 'deploy-standard'
    : b[4] === 3 && b[5] === 3 ? 'transfer'
      : b[4] === 2 && b[5] === 1 ? 'deploy-fixed' : b[4] === 1 ? names[b[5]] : null;
  const length = { deploy: 51, mint: 38, transfer: 58, 'deploy-fixed': 15,
    'deploy-standard': 14 }[op];
  if (!length || b.length !== length) return null;
  const tickBytes = b.subarray(6, 14);
  const end = tickBytes.indexOf(0);
  const tick = tickBytes.subarray(0, end < 0 ? 8 : end).toString('ascii');
  if (!(b[4] === 3 ? STANDARD_TICK : TICK).test(tick) ||
      (end >= 0 && tickBytes.subarray(end).some(x => x !== 0))) return null;
  const result = { op, tick };
  if (op === 'deploy-fixed') result.dec = String(b[14]);
  else if (op === 'deploy') Object.assign(result, { max: get(b, 14, 16).toString(),
    lim: get(b, 30, 16).toString(), dec: String(b[46]), start: get(b, 47, 4).toString() });
  else if (op !== 'deploy-standard') Object.assign(result, { amt: get(b, 14, 16).toString(), n: get(b, 30, 8).toString(),
    ...(op === 'transfer' ? { to: b.subarray(38).toString('hex') } : {}) });
  try { if (!encodeRecord(result).equals(b)) return null; } catch { return null; }
  return result;
}
export function recordFromOutput(scriptHex) {
  if (typeof scriptHex !== 'string' || !/^[0-9a-f]+$/i.test(scriptHex)) return null;
  const b = Buffer.from(scriptHex, 'hex');
  if (b[0] !== 0x6a || b[1] < 1 || b[1] > 75 || b.length !== b[1] + 2) return null;
  return decodeRecord(b.subarray(2));
}
export function p2pkhSigner(vin) {
  const script = vin?.scriptSig?.hex;
  const prev = vin?.prevout?.scriptPubKey?.hex;
  if (typeof script !== 'string' || typeof prev !== 'string') return null;
  const b = Buffer.from(script, 'hex');
  // Canonical scriptSig: pushed DER signature+hashtype, then compressed pubkey.
  if (b.length < 2 || b[0] < 9 || b[0] > 75) return null;
  const pubAt = 1 + b[0];
  // SIGHASH_ALL commits every output, including the token record. SIGHASH_NONE
  // and SINGLE would allow a third party to change or append the record.
  if (b[pubAt - 1] !== 0x01) return null;
  if (b[pubAt] !== 33 || b.length !== pubAt + 34) return null;
  const pub = b.subarray(pubAt + 1);
  if (pub[0] !== 2 && pub[0] !== 3) return null;
  const hash = createHash('ripemd160').update(createHash('sha256').update(pub).digest()).digest('hex');
  return prev.toLowerCase() === `76a914${hash}88ac` ? hash : null;
}

export function addressHash(address, network) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const prefix = { devnet: '1fc0', testnet: '0784', mainnet: '0684' }[network];
  if (!prefix || typeof address !== 'string' || !address.length) throw Error('invalid network or address');
  let n = 0n;
  for (const c of address) {
    const digit = alphabet.indexOf(c);
    if (digit < 0) throw Error('invalid Base58 address');
    n = n * 58n + BigInt(digit);
  }
  let h = n.toString(16);
  if (h.length % 2) h = `0${h}`;
  const zeros = address.match(/^1*/)[0].length;
  const b = Buffer.concat([Buffer.alloc(zeros), Buffer.from(h === '00' && n === 0n ? '' : h, 'hex')]);
  if (b.length !== 26 || b.subarray(0, 2).toString('hex') !== prefix) throw Error('wrong P2PKH address network');
  const hash = createHash('sha256').update(createHash('sha256').update(b.subarray(0, 22)).digest()).digest();
  if (!hash.subarray(0, 4).equals(b.subarray(22))) throw Error('address checksum mismatch');
  return b.subarray(2, 22).toString('hex');
}
