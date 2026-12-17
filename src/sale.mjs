import { createHash } from 'node:crypto';

const MAGIC = Buffer.from('CATS');
const MAX128 = (1n << 128n) - 1n;
const GENESIS_NETWORK = {
  '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf': 1,
  '15999c77e978a180c2f3fe2ec8478f8123e5c923f20bedaaf1b156fc38c4dda2': 2,
  '050bf7476db81684aeb38337fc931bd8bc4480fde43fb0a14fef172f85c5c323': 3
};
const PREFIXES = ['CAT2', 'CATD', 'CATS'];
const amount = value => {
  if (!Number.isSafeInteger(value) || value < 0) throw Error('inexact native amount');
  return BigInt(value);
};

export function decodeSale(bytes) {
  const b = Buffer.from(bytes);
  if (b.length !== 51 || !b.subarray(0, 4).equals(MAGIC) || b[4] !== 1 || b[5] !== 1 ||
      ![1, 2, 3].includes(b[6])) return null;
  const tick = b.subarray(7, 15), end = tick.indexOf(0);
  const ticker = tick.subarray(0, end < 0 ? 8 : end).toString('ascii');
  if (!/^[A-Z]{1,8}$/.test(ticker) || (end >= 0 && tick.subarray(end).some(x => x !== 0))) return null;
  const read = (start, count) => {
    let n = 0n;
    for (const value of b.subarray(start, start + count)) n = (n << 8n) | BigInt(value);
    return n;
  };
  const tokenAmount = read(15, 16), nonce = read(31, 8), price = read(39, 8), expiry = read(47, 4);
  if (!tokenAmount || tokenAmount > MAX128 || !price || !expiry) return null;
  return { networkTag: b[6], ticker, amount: tokenAmount.toString(), nonce: nonce.toString(),
    priceZat: price.toString(), expiryHeight: Number(expiry), hex: b.toString('hex') };
}

export function saleFromOutput(scriptHex) {
  if (typeof scriptHex !== 'string' || !/^[0-9a-f]+$/i.test(scriptHex)) return null;
  const b = Buffer.from(scriptHex, 'hex');
  if (b[0] !== 0x6a || b[1] !== 51 || b.length !== 53) return null;
  return decodeSale(b.subarray(2));
}

// Also count malformed records with a known magic so a transaction with two
// protocol records cannot apply either one.
export function protocolOutputCount(tx) {
  return (tx.vout ?? []).filter(out => {
    const hex = out.scriptPubKey?.hex;
    if (typeof hex !== 'string' || !/^[0-9a-f]*$/i.test(hex)) return false;
    const b = Buffer.from(hex, 'hex');
    if (b[0] !== 0x6a) return false;
    return [2, 3, 4].some(at => PREFIXES.includes(b.subarray(at, at + 4).toString('ascii')));
  }).length;
}

export function signer(vin, hashType, prevScript) {
  const hex = vin?.scriptSig?.hex;
  if (typeof hex !== 'string' || !/^[0-9a-f]+$/i.test(hex)) return null;
  const b = Buffer.from(hex, 'hex'), len = b[0];
  if (len < 9 || len > 75 || b.length !== len + 35 || b[len] !== hashType || b[len + 1] !== 33) return null;
  const pub = b.subarray(len + 2);
  if (![2, 3].includes(pub[0])) return null;
  const hash = createHash('ripemd160').update(createHash('sha256').update(pub).digest()).digest('hex');
  return prevScript?.toLowerCase() === `76a914${hash}88ac` ? hash : null;
}

/** Inspect a transaction already accepted in a confirmed Catecash block. */
export async function extractSale(tx, txIndex, height, genesis, exactPrevout) {
  if (protocolOutputCount(tx) !== 1 || !Array.isArray(tx.vin) || tx.vin.length !== 3 ||
      !Array.isArray(tx.vout) || !(tx.vout.length === 2 || tx.vout.length === 3)) return null;
  const sale = saleFromOutput(tx.vout[1]?.scriptPubKey?.hex);
  if (!sale || sale.networkTag !== GENESIS_NETWORK[genesis] || height > sale.expiryHeight ||
      tx.expiryheight !== sale.expiryHeight || tx.vout[1].valueZat !== 0) return null;
  const [a, b, buyerInput] = tx.vin;
  if (a.txid === b.txid && a.vout === b.vout) return null;
  const seller = signer(a, 0x83, a.prevout?.scriptPubKey?.hex);
  if (!seller || signer(b, 0x83, b.prevout?.scriptPubKey?.hex) !== seller) return null;
  const buyer = signer(buyerInput, 0x01, buyerInput.prevout?.scriptPubKey?.hex);
  if (!buyer || buyer === seller) return null;
  if (tx.vout[0]?.scriptPubKey?.hex?.toLowerCase() !== `76a914${seller}88ac`) return null;
  if (tx.vout.length === 3 && tx.vout[2]?.scriptPubKey?.hex?.toLowerCase() !== `76a914${buyer}88ac`)
    return null;
  const [prev0, prev1] = await Promise.all([exactPrevout(a), exactPrevout(b)]);
  if (!prev0 || !prev1 || prev0.script !== `76a914${seller}88ac` ||
      prev1.script !== `76a914${seller}88ac`) return null;
  try {
    if (amount(tx.vout[0].valueZat) !== amount(prev0.valueZat) + amount(prev1.valueZat) + BigInt(sale.priceZat))
      return null;
  } catch { return null; }
  return { kind: 'sale', txid: tx.txid, txIndex, outputIndex: 1,
    sender: seller, buyer, hex: sale.hex };
}

export function applySale(state, record, height, genesis, activationHeight) {
  if (!Number.isSafeInteger(activationHeight) || height < activationHeight) return false;
  const sale = decodeSale(Buffer.from(record.hex, 'hex'));
  if (!sale || sale.networkTag !== GENESIS_NETWORK[genesis] || height > sale.expiryHeight ||
      !/^[0-9a-f]{40}$/.test(record.sender) || !/^[0-9a-f]{40}$/.test(record.buyer) ||
      record.sender === record.buyer || BigInt(state.nonces[record.sender] ?? '0') !== BigInt(sale.nonce))
    return false;
  const token = state.tokens[sale.ticker], units = BigInt(sale.amount);
  if (token?.version !== 3 || BigInt(token.balances[record.sender] ?? '0') < units) return false;
  token.balances[record.sender] = (BigInt(token.balances[record.sender]) - units).toString();
  token.balances[record.buyer] = (BigInt(token.balances[record.buyer] ?? '0') + units).toString();
  state.nonces[record.sender] = (BigInt(sale.nonce) + 1n).toString();
  return true;
}
