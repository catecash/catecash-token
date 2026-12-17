import { createServer } from 'node:http';
import { Rpc, sync } from './indexer.mjs';
import { balancesForAddress } from './balances.mjs';
import { intentResponse, statusResponse } from './service-response.mjs';

const genesis = {
  devnet: '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf',
  testnet: '15999c77e978a180c2f3fe2ec8478f8123e5c923f20bedaaf1b156fc38c4dda2',
  mainnet: '050bf7476db81684aeb38337fc931bd8bc4480fde43fb0a14fef172f85c5c323'
}[process.env.NETWORK];
if (!genesis || !process.env.RPC_URL || !process.env.DB_PATH) throw Error('NETWORK, RPC_URL, DB_PATH required');
const rpc = new Rpc(process.env.RPC_URL, process.env.RPC_AUTH_FILE);
const port = Number(process.env.PORT ?? 8080);
const start = Number(process.env.START_HEIGHT ?? 1);
const dexActivationHeight = process.env.DEX_ACTIVATION_HEIGHT === undefined
  ? null : Number(process.env.DEX_ACTIVATION_HEIGHT);
const saleActivationHeight = process.env.CATS_ACTIVATION_HEIGHT === undefined
  ? null : Number(process.env.CATS_ACTIVATION_HEIGHT);
const intentActivationHeight = process.env.INTENT_ACTIVATION_HEIGHT === undefined
  ? process.env.NETWORK === 'devnet' ? start : null
  : Number(process.env.INTENT_ACTIVATION_HEIGHT);
if (dexActivationHeight !== null && (!Number.isSafeInteger(dexActivationHeight) ||
    dexActivationHeight < start)) throw Error('invalid DEX_ACTIVATION_HEIGHT');
if (saleActivationHeight !== null && (process.env.NETWORK !== 'devnet' ||
    !Number.isSafeInteger(saleActivationHeight) || saleActivationHeight < start))
  throw Error('CATS candidate can only be activated on Devnet');
if (intentActivationHeight !== null && (!['devnet', 'testnet'].includes(process.env.NETWORK) ||
    !Number.isSafeInteger(intentActivationHeight) ||
    intentActivationHeight < start)) throw Error('invalid INTENT_ACTIVATION_HEIGHT');
let current = null;
let error = null;
async function poll() {
  try { current = await sync(rpc, process.env.DB_PATH, genesis, start,
    dexActivationHeight, saleActivationHeight, intentActivationHeight); error = null; }
  catch (e) { error = e.message; console.error('index sync:', e.message); }
  setTimeout(poll, 10000);
}
createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const balance = url.pathname.match(/^\/balance\/([A-Za-z0-9]{20,150})$/);
  const intentId = url.pathname.startsWith('/intent/') ? url.pathname.slice(8) : undefined;
  const ticker = url.searchParams.get('ticker');
  if (request.method !== 'GET' || (!balance && intentId === undefined && !['/status', '/state'].includes(url.pathname)) ||
      (ticker !== null && (!balance || !/^[A-Z]{1,8}$/.test(ticker)))) {
    response.writeHead(404).end(); return;
  }
  const send = (status, body) => response.writeHead(status, { 'content-type': 'application/json',
    'cache-control': 'no-store' }).end(JSON.stringify(body));
  if (url.pathname === '/status') {
    const result = statusResponse(current, error, { network: process.env.NETWORK, genesis,
      dexActivationHeight, saleActivationHeight, intentActivationHeight });
    return send(result.status, result.body);
  }
  if (intentId !== undefined) {
    const result = intentResponse(current, error, intentId);
    return send(result.status, result.body);
  }
  let body = current;
  if (balance && current && !error) {
    try {
      body = balancesForAddress(current, balance[1], process.env.NETWORK);
      if (ticker !== null) body.tickerAvailable = !Object.keys(current.state.tokens)
        .some(existing => existing.toUpperCase() === ticker);
    }
    catch { response.writeHead(400).end(); return; }
  }
  return send(current && !error ? 200 : 503, body ?? { error: error ? 'relay_sync_failed' : 'relay_starting' });
}).listen(port, process.env.HOST ?? '127.0.0.1');
poll();
