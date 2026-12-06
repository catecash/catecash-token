// CATE-20 DEX v1 record and deterministic state transition rules.
const MAGIC = Buffer.from('CATD');
const MAX = (1n << 64n) - 1n;
const TICK = /^[A-Z]{1,8}$/;
const CODES = { create: 1, add: 2, remove: 3, 'swap-exact-in': 4 };
const NAMES = { 1: 'create', 2: 'add', 3: 'remove', 4: 'swap-exact-in' };
const MINIMUM_LIQUIDITY = 1000n;

function integer(value, max = MAX, positive = false) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) throw Error('invalid integer');
  const n = BigInt(value);
  if (n > max || (positive && n === 0n)) throw Error('integer out of range');
  return n;
}
function put(n, length) {
  const b = Buffer.alloc(length);
  for (let i = length - 1; i >= 0; i--) { b[i] = Number(n & 255n); n >>= 8n; }
  return b;
}
function get(b, offset, length) {
  let n = 0n;
  for (let i = 0; i < length; i++) n = (n << 8n) | BigInt(b[offset + i]);
  return n.toString();
}
function ticker(t) {
  const b = Buffer.alloc(8);
  b.write(t, 'ascii');
  return b;
}
function readTicker(b) {
  const end = b.indexOf(0);
  const value = b.subarray(0, end < 0 ? 8 : end).toString('ascii');
  if (!TICK.test(value) || (end >= 0 && b.subarray(end).some(x => x !== 0))) return null;
  return value;
}
export function encodeDexRecord(op) {
  if (!op || !CODES[op.op] || !TICK.test(op.token0) || !TICK.test(op.token1) ||
      op.token0 >= op.token1) throw Error('invalid DEX operation or pair');
  const fields = op.op === 'swap-exact-in'
    ? ['op', 'token0', 'token1', 'n', 'deadline', 'direction', 'amountIn', 'minOut']
    : ['op', 'token0', 'token1', 'n', 'deadline', ...(op.op === 'remove'
      ? ['shares', 'min0', 'min1'] : ['amount0', 'amount1', 'minShares'])];
  if (Object.keys(op).some(key => !fields.includes(key)) ||
      fields.some(key => op[key] === undefined)) throw Error('missing or unknown DEX field');
  const parts = [MAGIC, Buffer.from([1, CODES[op.op]]), ticker(op.token0), ticker(op.token1),
    put(integer(op.n), 8), put(integer(op.deadline, 0xffffffffn), 4)];
  if (op.op === 'swap-exact-in') {
    if (op.direction !== '0' && op.direction !== '1') throw Error('invalid direction');
    parts.push(Buffer.from([Number(op.direction)]), put(integer(op.amountIn, MAX, true), 8),
      put(integer(op.minOut, MAX, true), 8));
  } else if (op.op === 'remove') {
    parts.push(put(integer(op.shares, MAX, true), 8), put(integer(op.min0), 8),
      put(integer(op.min1), 8));
  } else {
    parts.push(put(integer(op.amount0, MAX, true), 8), put(integer(op.amount1, MAX, true), 8),
      put(integer(op.minShares, MAX, true), 8));
  }
  return Buffer.concat(parts);
}
export function decodeDexRecord(bytes) {
  const b = Buffer.from(bytes);
  if ((b.length !== 58 && b.length !== 51) || !b.subarray(0, 4).equals(MAGIC) || b[4] !== 1)
    return null;
  const op = NAMES[b[5]];
  if (!op || b.length !== (op === 'swap-exact-in' ? 51 : 58)) return null;
  const token0 = readTicker(b.subarray(6, 14));
  const token1 = readTicker(b.subarray(14, 22));
  if (!token0 || !token1 || token0 >= token1) return null;
  const result = { op, token0, token1, n: get(b, 22, 8), deadline: get(b, 30, 4) };
  if (op === 'swap-exact-in') Object.assign(result, { direction: String(b[34]),
    amountIn: get(b, 35, 8), minOut: get(b, 43, 8) });
  else if (op === 'remove') Object.assign(result, { shares: get(b, 34, 8),
    min0: get(b, 42, 8), min1: get(b, 50, 8) });
  else Object.assign(result, { amount0: get(b, 34, 8), amount1: get(b, 42, 8),
    minShares: get(b, 50, 8) });
  try { if (!encodeDexRecord(result).equals(b)) return null; } catch { return null; }
  return result;
}
export function dexRecordFromOutput(scriptHex) {
  if (typeof scriptHex !== 'string' || !/^[0-9a-f]+$/i.test(scriptHex)) return null;
  const b = Buffer.from(scriptHex, 'hex');
  if (b[0] !== 0x6a || b[1] < 1 || b[1] > 75 || b.length !== b[1] + 2) return null;
  return decodeDexRecord(b.subarray(2));
}
function sqrt(n) {
  if (n < 2n) return n;
  let x = n, y = (x + 1n) >> 1n;
  while (y < x) { x = y; y = (x + n / x) >> 1n; }
  return x;
}
function ceil(n, d) { return (n + d - 1n) / d; }
function within(...values) { return values.every(n => n >= 0n && n <= MAX); }
function pairKey(op) { return `${op.token0}/${op.token1}`; }
function balance(token, owner) { return BigInt(token.balances[owner] ?? '0'); }

export function applyDex(state, op, owner, height, activationHeight) {
  if (!Number.isSafeInteger(activationHeight) || height < activationHeight ||
      height > Number(op.deadline) || BigInt(state.nonces[owner] ?? '0') !== BigInt(op.n))
    return false;
  const t0 = state.tokens[op.token0], t1 = state.tokens[op.token1];
  if (t0?.version !== 3 || t1?.version !== 3) return false;
  state.pools ??= {};
  const key = pairKey(op), pool = state.pools[key];
  const b0 = balance(t0, owner), b1 = balance(t1, owner);
  let next0, next1, nextPool, nextShares;
  if (op.op === 'create') {
    if (pool) return false;
    const a0 = BigInt(op.amount0), a1 = BigInt(op.amount1);
    const root = sqrt(a0 * a1);
    if (b0 < a0 || b1 < a1 || root <= MINIMUM_LIQUIDITY ||
        root - MINIMUM_LIQUIDITY < BigInt(op.minShares)) return false;
    next0 = b0 - a0; next1 = b1 - a1;
    nextPool = { reserve0: a0.toString(), reserve1: a1.toString(),
      totalShares: root.toString(), shares: { [owner]: (root - MINIMUM_LIQUIDITY).toString() } };
  } else {
    if (!pool) return false;
    const r0 = BigInt(pool.reserve0), r1 = BigInt(pool.reserve1);
    const L = BigInt(pool.totalShares), held = BigInt(pool.shares[owner] ?? '0');
    if (r0 <= 0n || r1 <= 0n || L <= MINIMUM_LIQUIDITY) return false;
    if (op.op === 'add') {
      const max0 = BigInt(op.amount0), max1 = BigInt(op.amount1);
      const shares = (max0 * L / r0) < (max1 * L / r1) ? max0 * L / r0 : max1 * L / r1;
      if (shares === 0n || shares < BigInt(op.minShares)) return false;
      const used0 = ceil(shares * r0, L), used1 = ceil(shares * r1, L);
      if (!used0 || !used1 || used0 > max0 || used1 > max1 || b0 < used0 || b1 < used1)
        return false;
      next0 = b0 - used0; next1 = b1 - used1;
      nextPool = { ...pool, reserve0: (r0 + used0).toString(),
        reserve1: (r1 + used1).toString(), totalShares: (L + shares).toString(),
        shares: { ...pool.shares, [owner]: (held + shares).toString() } };
    } else if (op.op === 'remove') {
      const shares = BigInt(op.shares);
      if (held < shares) return false;
      const out0 = shares * r0 / L, out1 = shares * r1 / L;
      if (out0 === 0n || out1 === 0n || out0 < BigInt(op.min0) || out1 < BigInt(op.min1))
        return false;
      next0 = b0 + out0; next1 = b1 + out1;
      nextPool = { ...pool, reserve0: (r0 - out0).toString(),
        reserve1: (r1 - out1).toString(), totalShares: (L - shares).toString(),
        shares: { ...pool.shares, [owner]: (held - shares).toString() } };
    } else if (op.op === 'swap-exact-in') {
      const input0 = op.direction === '0', amount = BigInt(op.amountIn);
      const reserveIn = input0 ? r0 : r1, reserveOut = input0 ? r1 : r0;
      const output = reserveOut * amount * 9970n / (reserveIn * 10000n + amount * 9970n);
      if (output === 0n || output < BigInt(op.minOut) || output >= reserveOut ||
          (input0 ? b0 : b1) < amount) return false;
      next0 = input0 ? b0 - amount : b0 + output;
      next1 = input0 ? b1 + output : b1 - amount;
      nextPool = { ...pool, reserve0: (input0 ? r0 + amount : r0 - output).toString(),
        reserve1: (input0 ? r1 - output : r1 + amount).toString() };
    } else return false;
  }
  nextShares = BigInt(nextPool.totalShares);
  if (!within(next0, next1, BigInt(nextPool.reserve0), BigInt(nextPool.reserve1), nextShares,
      BigInt(nextPool.shares[owner]))) return false;
  t0.balances[owner] = next0.toString();
  t1.balances[owner] = next1.toString();
  state.pools[key] = nextPool;
  state.nonces[owner] = (BigInt(op.n) + 1n).toString();
  return true;
}
