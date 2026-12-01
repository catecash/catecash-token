import {
  createPrivateKey, createPublicKey, ECDH, sign, verify
} from 'node:crypto';

export const PROTOCOL = 'cate-20';
export const MEMO_LIMIT = 512;
const MAX_UINT128 = (1n << 128n) - 1n;
const GENESIS = /^[0-9a-f]{64}$/;
const TICKER = /^[a-z0-9]{1,8}$/;
const PUBLIC_KEY = /^(02|03)[0-9a-f]{64}$/;
const SIGNATURE = /^[0-9a-f]{128}$/;
const UINT = /^(0|[1-9][0-9]*)$/;
const FIELDS = {
  deploy: ['p', 'op', 'tick', 'max', 'lim', 'dec', 'start'],
  mint: ['p', 'op', 'tick', 'amt', 'acct', 'n', 'sig'],
  transfer: ['p', 'op', 'tick', 'amt', 'acct', 'to', 'n', 'sig']
};

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const canonical = value => JSON.stringify(Object.fromEntries(
  Object.entries(value).sort(([a], [b]) => compare(a, b))
));

const uint = value => typeof value === 'string' && UINT.test(value)
  && BigInt(value) <= MAX_UINT128;

const publicKeyObject = hex => {
  if (typeof hex !== 'string' || !PUBLIC_KEY.test(hex)) return null;
  try {
    const bytes = ECDH.convertKey(Buffer.from(hex, 'hex'), 'secp256k1',
      undefined, undefined, 'uncompressed');
    return createPublicKey({ key: {
      kty: 'EC', crv: 'secp256k1',
      x: bytes.subarray(1, 33).toString('base64url'),
      y: bytes.subarray(33, 65).toString('base64url')
    }, format: 'jwk' });
  } catch {
    return null;
  }
};

export const publicKeyHex = privateKey => {
  const key = privateKey?.type === 'private' ? privateKey : createPrivateKey(privateKey);
  const { x, y } = createPublicKey(key).export({ format: 'jwk' });
  const point = Buffer.concat([
    Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')
  ]);
  return ECDH.convertKey(point, 'secp256k1', undefined, undefined, 'compressed').toString('hex');
};

export const validGenesis = genesis => typeof genesis === 'string' && GENESIS.test(genesis);

/** Only canonical, flat, string-valued JSON is a valid wire record. */
export const parseMemo = memo => {
  if (typeof memo !== 'string' || Buffer.byteLength(memo, 'utf8') > MEMO_LIMIT) return null;
  let op;
  try { op = JSON.parse(memo); } catch { return null; }
  if (!op || Array.isArray(op) || typeof op !== 'object') return null;
  if (Object.values(op).some(value => typeof value !== 'string')) return null;
  // Exact canonical encoding also rejects duplicate keys and ambiguous whitespace.
  return canonical(op) === memo ? op : null;
};

export const validOperation = (op, { unsigned = false } = {}) => {
  if (!op || op.p !== PROTOCOL || !Object.hasOwn(FIELDS, op.op)) return false;
  const allowed = FIELDS[op.op];
  if (Object.keys(op).some(key => !allowed.includes(key))) return false;
  if (!TICKER.test(op.tick)) return false;
  if (op.op === 'deploy') {
    if (!uint(op.max) || BigInt(op.max) === 0n) return false;
    const lim = op.lim ?? op.max;
    if (!uint(lim) || BigInt(lim) === 0n || BigInt(lim) > BigInt(op.max)) return false;
    if (op.dec !== undefined && (!uint(op.dec) || BigInt(op.dec) > 18n)) return false;
    return op.start === undefined || (uint(op.start) && BigInt(op.start) <= BigInt(Number.MAX_SAFE_INTEGER));
  }
  if (!uint(op.amt) || BigInt(op.amt) === 0n || !uint(op.n)) return false;
  if (!publicKeyObject(op.acct)) return false;
  if (op.op === 'transfer' && (!publicKeyObject(op.to) || op.to === op.acct)) return false;
  return unsigned ? op.sig === undefined : typeof op.sig === 'string' && SIGNATURE.test(op.sig);
};

export const createMemo = op => {
  if (!validOperation(op)) throw new Error('Invalid Catecash token operation');
  const memo = canonical(op);
  if (Buffer.byteLength(memo, 'utf8') > MEMO_LIMIT) throw new Error('Token memo exceeds 512 bytes');
  return memo;
};

const signingBytes = (op, genesis) => {
  if (!validGenesis(genesis)) throw new Error('Invalid Catecash genesis hash');
  const { sig: _sig, ...unsigned } = op;
  return Buffer.from(`CATE-20\0${genesis}\0${canonical(unsigned)}`, 'utf8');
};

export const signOperation = (unsigned, privateKey, genesis) => {
  if (!validOperation(unsigned, { unsigned: true })) throw new Error('Invalid unsigned operation');
  if (unsigned.acct !== publicKeyHex(privateKey)) throw new Error('Account does not match signing key');
  const key = privateKey?.type === 'private' ? privateKey : createPrivateKey(privateKey);
  const sig = sign('sha256', signingBytes(unsigned, genesis), {
    key, dsaEncoding: 'ieee-p1363'
  }).toString('hex');
  const op = { ...unsigned, sig };
  createMemo(op);
  return op;
};

export const verifyOperation = (op, genesis) => {
  if (!validOperation(op) || !validGenesis(genesis)) return false;
  const key = publicKeyObject(op.acct);
  try {
    return verify('sha256', signingBytes(op, genesis), {
      key, dsaEncoding: 'ieee-p1363'
    }, Buffer.from(op.sig, 'hex'));
  } catch {
    return false;
  }
};
