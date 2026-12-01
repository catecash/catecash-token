import { decodeRecord } from './carrier.mjs';

export function emptyState() { return { tokens: {}, nonces: {} }; }
export function apply(state, record, sender, height) {
  if (!/^[0-9a-f]{40}$/.test(sender) || !Number.isSafeInteger(height)) return false;
  const op = record && decodeRecord(Buffer.from(record.hex, 'hex'));
  if (!op) return false;
  if (op.op === 'deploy') {
    if (state.tokens[op.tick]) return false;
    state.tokens[op.tick] = { max: op.max, lim: op.lim, dec: op.dec,
      start: op.start, minted: '0', balances: {}, deployer: sender };
    return true;
  }
  const token = state.tokens[op.tick];
  if (!token || BigInt(op.n) !== BigInt(state.nonces[sender] ?? '0')) return false;
  const amount = BigInt(op.amt);
  if (op.op === 'mint') {
    if (height < Number(token.start) || amount > BigInt(token.lim) ||
        BigInt(token.minted) >= BigInt(token.max)) return false;
    const remaining = BigInt(token.max) - BigInt(token.minted);
    const issued = amount < remaining ? amount : remaining;
    token.minted = (BigInt(token.minted) + issued).toString();
    token.balances[sender] = (BigInt(token.balances[sender] ?? '0') + issued).toString();
  } else {
    if (op.to === sender || BigInt(token.balances[sender] ?? '0') < amount) return false;
    token.balances[sender] = (BigInt(token.balances[sender]) - amount).toString();
    token.balances[op.to] = (BigInt(token.balances[op.to] ?? '0') + amount).toString();
  }
  state.nonces[sender] = (BigInt(op.n) + 1n).toString();
  return true;
}
export function replay(blocks) {
  const state = emptyState();
  for (const block of blocks) for (const event of block.records) {
    event.applied = apply(state, event, event.sender, block.height);
  }
  return state;
}
