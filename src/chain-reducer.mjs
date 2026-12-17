import { decodeRecord } from './carrier.mjs';
import { decodeDexRecord, applyDex } from './dex.mjs';
import { applySale, decodeSale } from './sale.mjs';
import { applyIntent, applyFill, activeIntentFor } from './intent.mjs';

export const FIXED_DISPLAY_SUPPLY = 1_000_000_000n;
export const STANDARD_DISPLAY_SUPPLY = 42_000_000_000n;
export const STANDARD_DECIMALS = 8;
const LEGACY_DEVNET_GENESIS = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
const LEGACY_DEVNET_LAST_DEPLOY_HEIGHT = 29532;

export function emptyState() { return { tokens: {}, nonces: {}, pools: {}, intents: {}, activeIntents: {} }; }
function hasActiveIntent(state, owner, ticker, height) {
  return Boolean(activeIntentFor(state, owner, ticker, height));
}
export function apply(state, record, sender, height, genesis, dexActivationHeight = null,
  saleActivationHeight = null, intentActivationHeight = null) {
  if (!/^[0-9a-f]{40}$/.test(sender) || !Number.isSafeInteger(height)) return false;
  if (record?.kind === 'sale') {
    const sale = typeof record.hex === 'string' && decodeSale(Buffer.from(record.hex, 'hex'));
    if (sale && hasActiveIntent(state, sender, sale.ticker, height)) return false;
    return applySale(state, record, height, genesis, saleActivationHeight);
  }
  if (record?.kind === 'intent') return applyIntent(state, record, height, genesis, intentActivationHeight);
  if (record?.kind === 'fill') return applyFill(state, record, height, genesis, intentActivationHeight);
  const dex = record && decodeDexRecord(Buffer.from(record.hex, 'hex'));
  if (dex) {
    const debitTickers = dex.op === 'remove' ? [] : dex.op === 'swap-exact-in'
      ? [dex.direction === '0' ? dex.token0 : dex.token1] : [dex.token0, dex.token1];
    if (debitTickers.some(ticker => hasActiveIntent(state, sender, ticker, height))) return false;
    return applyDex(state, dex, sender, height, dexActivationHeight);
  }
  const op = record && decodeRecord(Buffer.from(record.hex, 'hex'));
  if (!op) return false;
  if (op.op === 'deploy-standard') {
    if (Object.keys(state.tokens).some(tick => tick.toUpperCase() === op.tick)) return false;
    const supply = (STANDARD_DISPLAY_SUPPLY * 10n ** BigInt(STANDARD_DECIMALS)).toString();
    state.tokens[op.tick] = { max: supply, dec: String(STANDARD_DECIMALS), minted: supply,
      issuance: 'fixed', version: 3, balances: { [sender]: supply }, deployer: sender };
    state.standardActivated = true;
    return true;
  }
  if (op.op === 'deploy-fixed') {
    if (genesis !== LEGACY_DEVNET_GENESIS || state.standardActivated || state.tokens[op.tick]) return false;
    const supply = (FIXED_DISPLAY_SUPPLY * 10n ** BigInt(op.dec)).toString();
    state.tokens[op.tick] = { max: supply, dec: op.dec, minted: supply,
      issuance: 'fixed', balances: { [sender]: supply }, deployer: sender };
    return true;
  }
  if (op.op === 'deploy') {
    if (genesis !== LEGACY_DEVNET_GENESIS || height > LEGACY_DEVNET_LAST_DEPLOY_HEIGHT) return false;
    if (state.tokens[op.tick]) return false;
    state.tokens[op.tick] = { max: op.max, lim: op.lim, dec: op.dec,
      start: op.start, minted: '0', balances: {}, deployer: sender };
    return true;
  }
  const token = state.tokens[op.tick];
  if (!token || BigInt(op.n) !== BigInt(state.nonces[sender] ?? '0')) return false;
  if (op.op === 'transfer' && hasActiveIntent(state, sender, op.tick, height)) return false;
  const amount = BigInt(op.amt);
  if (op.op === 'mint') {
    if (token.issuance === 'fixed' || height < Number(token.start) || amount > BigInt(token.lim) ||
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
export function replay(blocks, genesis, dexActivationHeight = null, saleActivationHeight = null,
  intentActivationHeight = null) {
  const state = emptyState();
  for (const block of blocks) for (const event of block.records) {
    event.applied = apply(state, event, event.sender, block.height, genesis,
      dexActivationHeight, saleActivationHeight, intentActivationHeight);
  }
  return state;
}
