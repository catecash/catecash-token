import { parseMemo, validGenesis, validOperation, verifyOperation } from './protocol.mjs';

export const createState = genesis => {
  if (!validGenesis(genesis)) throw new Error('Invalid Catecash genesis hash');
  return { genesis, tokens: new Map(), nonces: new Map() };
};

const balance = (token, account) => token.balances.get(account) ?? 0n;

/** Apply one decrypted, chain-verified protocol record. Returns true only if it changed state. */
export const applyRecord = (state, memo, height) => {
  if (!Number.isSafeInteger(height) || height < 0) throw new Error('Invalid block height');
  const op = parseMemo(memo);
  if (!op || !validOperation(op)) return false;
  if (op.op === 'deploy') {
    if (state.tokens.has(op.tick)) return false;
    state.tokens.set(op.tick, {
      max: BigInt(op.max), lim: BigInt(op.lim ?? op.max),
      dec: Number(op.dec ?? '0'), start: Number(op.start ?? '0'),
      minted: 0n, balances: new Map()
    });
    return true;
  }
  const token = state.tokens.get(op.tick);
  if (!token || !verifyOperation(op, state.genesis)) return false;
  const nonce = state.nonces.get(op.acct) ?? 0n;
  if (BigInt(op.n) !== nonce) return false;
  const amount = BigInt(op.amt);
  if (op.op === 'mint') {
    if (height < token.start || amount > token.lim || token.minted >= token.max) return false;
    const issued = amount < token.max - token.minted ? amount : token.max - token.minted;
    token.minted += issued;
    token.balances.set(op.acct, balance(token, op.acct) + issued);
  } else {
    if (balance(token, op.acct) < amount) return false;
    token.balances.set(op.acct, balance(token, op.acct) - amount);
    token.balances.set(op.to, balance(token, op.to) + amount);
  }
  state.nonces.set(op.acct, nonce + 1n);
  return true;
};

/** Replay verified records in chain order. Rebuild from the fork point after a reorg. */
export const replayRecords = (genesis, records) => {
  const state = createState(genesis);
  const ordered = [...records].sort((a, b) => a.height - b.height
    || a.txIndex - b.txIndex || a.recordIndex - b.recordIndex);
  for (const record of ordered) {
    if (![record.height, record.txIndex, record.recordIndex].every(
      n => Number.isSafeInteger(n) && n >= 0)) throw new Error('Invalid chain position');
    applyRecord(state, record.memo, record.height);
  }
  return state;
};

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export const snapshot = state => Object.fromEntries(
  [...state.tokens.entries()].sort(([a], [b]) => compare(a, b)).map(([tick, token]) => [tick, {
    max: token.max.toString(), lim: token.lim.toString(), dec: token.dec,
    start: token.start, minted: token.minted.toString(),
    balances: Object.fromEntries([...token.balances.entries()]
      .filter(([, value]) => value > 0n)
      .sort(([a], [b]) => compare(a, b))
      .map(([account, value]) => [account, value.toString()]))
  }])
);
