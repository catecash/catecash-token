import { createServer } from 'node:http';
import { Rpc, sync } from './indexer.mjs';

const genesis = {
  devnet: '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf',
  testnet: '15999c77e978a180c2f3fe2ec8478f8123e5c923f20bedaaf1b156fc38c4dda2',
  mainnet: '050bf7476db81684aeb38337fc931bd8bc4480fde43fb0a14fef172f85c5c323'
}[process.env.NETWORK];
if (!genesis || !process.env.RPC_URL || !process.env.DB_PATH) throw Error('NETWORK, RPC_URL, DB_PATH required');
const rpc = new Rpc(process.env.RPC_URL, process.env.RPC_AUTH_FILE);
const port = Number(process.env.PORT ?? 8080);
const start = Number(process.env.START_HEIGHT ?? 1);
let current = null;
let error = null;
async function poll() {
  try { current = await sync(rpc, process.env.DB_PATH, genesis, start); error = null; }
  catch (e) { error = e.message; console.error('index sync:', e.message); }
  setTimeout(poll, 10000);
}
createServer((request, response) => {
  if (request.method !== 'GET' || !['/status', '/state'].includes(request.url)) {
    response.writeHead(404).end(); return;
  }
  const body = request.url === '/status'
    ? { network: process.env.NETWORK, genesis, scannedHeight: current?.scannedHeight ?? null,
        tip: current?.tip ?? null, error }
    : current;
  response.writeHead(current && !error ? 200 : 503, { 'content-type': 'application/json',
    'cache-control': 'no-store' }).end(JSON.stringify(body ?? { error: error ?? 'initializing' }));
}).listen(port, '0.0.0.0');
poll();
