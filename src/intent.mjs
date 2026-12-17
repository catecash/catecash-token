import { p2pkhSigner } from './carrier.mjs';
import { decodeIntent, decodeFill, intentRecordFromOutput } from './intent-record.mjs';
import { protocolOutputCount, signer } from './sale.mjs';

export const DEVNET_GENESIS = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
export const TESTNET_GENESIS = '15999c77e978a180c2f3fe2ec8478f8123e5c923f20bedaaf1b156fc38c4dda2';
export const MAINNET_GENESIS = '050bf7476db81684aeb38337fc931bd8bc4480fde43fb0a14fef172f85c5c323';
export function intentNetwork(genesis) {
  if (genesis === DEVNET_GENESIS) return 'devnet';
  if (genesis === TESTNET_GENESIS) return 'testnet';
  if (genesis === MAINNET_GENESIS) return 'mainnet';
  return null;
}
const HASH = /^[0-9a-f]{64}$/;
const ACCOUNT = /^[0-9a-f]{40}$/;
const activeKey = (seller, ticker) => `${seller}:${ticker}`;

export function activeIntentFor(state, seller, ticker, height) {
  const id = state.activeIntents?.[activeKey(seller, ticker)];
  const intent = state.intents?.[id];
  return intent?.status === 'accepted' && intent.seller === seller &&
    intent.ticker === ticker && height <= intent.expiryHeight ? intent : null;
}

/** Extract only an intent whose carrier and seller-owned anchor are in a confirmed transaction. */
export async function extractIntent(tx, txIndex, height, genesis, exactPrevout) {
  const network = intentNetwork(genesis);
  if (!network || protocolOutputCount(tx) !== 1 ||
      !HASH.test(tx?.txid) || !Array.isArray(tx.vin) || !tx.vin.length ||
      !Array.isArray(tx.vout) || ![2, 3].includes(tx.vout.length) ||
      tx.vout[0]?.valueZat !== 0) return null;
  const intent = intentRecordFromOutput(tx.vout[0]?.scriptPubKey?.hex, network);
  if (intent?.kind !== 'intent' || height >= Number(intent.expiryHeight) ||
      !Number.isSafeInteger(tx.expiryheight) || tx.expiryheight < height ||
      tx.expiryheight > Number(intent.expiryHeight)) return null;
  const first = tx.vin[0];
  const seller = p2pkhSigner(first);
  if (!seller) return null;
  const prior = await exactPrevout(first);
  if (prior?.script !== `76a914${seller}88ac`) return null;
  const anchor = tx.vout[1];
  if (!Number.isSafeInteger(anchor?.valueZat) || anchor.valueZat <= 0 ||
      anchor.scriptPubKey?.hex?.toLowerCase() !== `76a914${seller}88ac`) return null;
  if (tx.vout.length === 3 && tx.vout[2]?.scriptPubKey?.hex?.toLowerCase() !==
      `76a914${seller}88ac`) return null;
  return { kind: 'intent', txid: tx.txid, txIndex, outputIndex: 0,
    anchorVout: 1, sender: seller,
    hex: Buffer.from(tx.vout[0].scriptPubKey.hex, 'hex').subarray(2).toString('hex') };
}

export function applyIntent(state, record, height, genesis, activationHeight) {
  const network = intentNetwork(genesis);
  if (!network || !Number.isSafeInteger(activationHeight) ||
      height < activationHeight || !HASH.test(record?.txid) || record.anchorVout !== 1 ||
      !ACCOUNT.test(record.sender)) return false;
  if (typeof record.hex !== 'string' || record.hex.length !== 102 ||
      !/^[0-9a-f]+$/.test(record.hex)) return false;
  const intent = decodeIntent(Buffer.from(record.hex, 'hex'), network);
  if (!intent || height >= Number(intent.expiryHeight)) return false;
  const token = state.tokens[intent.ticker];
  if (token?.version !== 3 || BigInt(token.balances[record.sender] ?? '0') < BigInt(intent.amount) ||
      BigInt(state.nonces[record.sender] ?? '0') !== BigInt(intent.nonce)) return false;
  if (activeIntentFor(state, record.sender, intent.ticker, height)) return false;
  const id = `${record.txid}:1`;
  if (state.intents?.[id]) return false;
  state.intents ??= {};
  state.activeIntents ??= {};
  state.intents[id] = { id, txid: record.txid, anchorVout: 1, seller: record.sender,
    ticker: intent.ticker, amount: intent.amount, priceCatemoto: intent.priceCatemoto,
    nonce: intent.nonce, expiryHeight: Number(intent.expiryHeight), acceptedHeight: height,
    status: 'accepted' };
  state.activeIntents[activeKey(record.sender, intent.ticker)] = id;
  state.nonces[record.sender] = (BigInt(intent.nonce) + 1n).toString();
  return true;
}

/** Inspect a confirmed native fill and resolve its inputs from exact chain outputs. */
export async function extractFill(tx, txIndex, height, genesis, exactPrevout) {
  const network = intentNetwork(genesis);
  if (!network || protocolOutputCount(tx) !== 1 ||
      !HASH.test(tx?.txid) || !Array.isArray(tx.vin) || tx.vin.length !== 3 ||
      !Array.isArray(tx.vout) || ![2, 3].includes(tx.vout.length) ||
      tx.vout[1]?.valueZat !== 0 || !Number.isSafeInteger(tx.expiryheight) ||
      tx.expiryheight < height) return null;
  const fill = intentRecordFromOutput(tx.vout[1]?.scriptPubKey?.hex, network);
  if (fill?.kind !== 'fill' || tx.vin[0].txid !== fill.intentTxid ||
      tx.vin[0].vout !== 1 ||
      tx.vin[1].txid === tx.vin[0].txid && tx.vin[1].vout === 1 ||
      tx.vin[2].txid === tx.vin[0].txid && tx.vin[2].vout === 1 ||
      tx.vin[2].txid === tx.vin[1].txid && tx.vin[2].vout === tx.vin[1].vout)
    return null;
  const [a, b, c] = tx.vin;
  const seller = signer(a, 0x83, a.prevout?.scriptPubKey?.hex);
  if (!seller || signer(b, 0x83, b.prevout?.scriptPubKey?.hex) !== seller) return null;
  const buyer = signer(c, 0x01, c.prevout?.scriptPubKey?.hex);
  if (!buyer || buyer === seller ||
      tx.vout[0]?.scriptPubKey?.hex?.toLowerCase() !== `76a914${seller}88ac` ||
      tx.vout.length === 3 && tx.vout[2]?.scriptPubKey?.hex?.toLowerCase() !==
        `76a914${buyer}88ac`) return null;
  const [prev0, prev1, prev2] = await Promise.all(tx.vin.map(exactPrevout));
  if (!prev0 || !prev1 || !prev2 ||
      prev0.script !== `76a914${seller}88ac` ||
      prev1.script !== `76a914${seller}88ac` ||
      prev2.script !== `76a914${buyer}88ac`) return null;
  let price;
  try {
    const values = [prev0.valueZat, prev1.valueZat, prev2.valueZat,
      tx.vout[0].valueZat, tx.vout[2]?.valueZat ?? 0];
    if (values.some(value => !Number.isSafeInteger(value) || value < 0)) return null;
    if (tx.vout.length === 3 && values[4] < 1_000) return null;
    price = BigInt(values[3]) - BigInt(values[0]) - BigInt(values[1]);
    if (price <= 0n || BigInt(values[2]) < price + BigInt(values[4]) + 1n) return null;
  } catch { return null; }
  return { kind: 'fill', txid: tx.txid, txIndex, outputIndex: 1,
    sender: seller, buyer, intentTxid: fill.intentTxid, anchorVout: 1,
    expiryHeight: tx.expiryheight, priceCatemoto: price.toString(),
    hex: Buffer.from(tx.vout[1].scriptPubKey.hex, 'hex').subarray(2).toString('hex') };
}

/** The accepted intent is the sole source of token terms at fill time. */
export function applyFill(state, record, height, genesis, activationHeight) {
  const network = intentNetwork(genesis);
  if (!network || !Number.isSafeInteger(activationHeight) ||
      height < activationHeight || !HASH.test(record?.txid) ||
      !HASH.test(record.intentTxid) || record.anchorVout !== 1 ||
      !ACCOUNT.test(record.sender) || !ACCOUNT.test(record.buyer) ||
      record.sender === record.buyer ||
      typeof record.hex !== 'string' || !/^[0-9a-f]{86}$/.test(record.hex)) return false;
  const fill = decodeFill(Buffer.from(record.hex, 'hex'), network);
  if (!fill || fill.intentTxid !== record.intentTxid || fill.intentVout !== '1') return false;
  const intent = state.intents?.[`${record.intentTxid}:1`];
  if (!intent || intent.status !== 'accepted' || intent.seller !== record.sender ||
      height < intent.acceptedHeight || height > intent.expiryHeight ||
      record.expiryHeight !== intent.expiryHeight ||
      record.priceCatemoto !== intent.priceCatemoto) return false;
  const token = state.tokens[intent.ticker];
  if (token?.version !== 3) return false;
  const amount = BigInt(intent.amount);
  token.balances[intent.seller] = (BigInt(token.balances[intent.seller] ?? '0') - amount).toString();
  token.balances[record.buyer] = (BigInt(token.balances[record.buyer] ?? '0') + amount).toString();
  Object.assign(intent, { status: 'filled', fillTxid: record.txid,
    filledHeight: height, buyer: record.buyer });
  delete state.activeIntents[activeKey(intent.seller, intent.ticker)];
  return true;
}

export function intentView(snapshot, txid) {
  if (!HASH.test(txid)) return null;
  const accepted = snapshot?.state?.intents?.[`${txid}:1`];
  if (!accepted) return null;
  return { ...accepted, status: accepted.status === 'accepted' &&
    snapshot.scannedHeight > accepted.expiryHeight
    ? 'expired' : accepted.status, network: intentNetwork(snapshot.genesis),
    scannedHeight: snapshot.scannedHeight, scannedHash: snapshot.scannedHash,
    tip: snapshot.tip, confirmations: snapshot.scannedHeight - accepted.acceptedHeight + 1,
    intentActivationHeight: snapshot.intentActivationHeight };
}
