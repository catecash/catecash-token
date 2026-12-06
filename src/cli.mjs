#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { encodeRecord, addressHash } from './carrier.mjs';
import { encodeDexRecord } from './dex.mjs';
import { Rpc, SshRpc, sync } from './indexer.mjs';

const GENESIS = {
  devnet: '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf',
  testnet: '15999c77e978a180c2f3fe2ec8478f8123e5c923f20bedaaf1b156fc38c4dda2',
  mainnet: '050bf7476db81684aeb38337fc931bd8bc4480fde43fb0a14fef172f85c5c323'
};
function args(argv) {
  const [command, ...rest] = argv;
  if (!['index', 'write'].includes(command) || rest.length % 2) throw Error('usage: cli.mjs index|write --network devnet|testnet|mainnet --rpc-url URL [options]');
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i].startsWith('--') || opts[rest[i].slice(2)] !== undefined) throw Error('bad or duplicate option');
    opts[rest[i].slice(2)] = rest[i + 1];
  }
  return { command, opts };
}
function signedRequest(request, keyFile) {
  const cwd = resolve(dirname(fileURLToPath(import.meta.url)), '../writer');
  return new Promise((done, fail) => {
    const child = spawn('cargo', ['+1.91.0', 'run', '--offline', '--quiet', '--', keyFile],
      { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', x => { out += x; });
    child.stderr.on('data', x => { err += x; });
    child.on('error', fail);
    child.on('close', code => code ? fail(Error(err.trim() || `writer exited ${code}`)) : done(JSON.parse(out)));
    child.stdin.end(JSON.stringify(request));
  });
}
async function main() {
  const { command, opts } = args(process.argv.slice(2));
  const genesis = GENESIS[opts.network];
  if (!genesis || (!opts['rpc-url'] && !opts['ssh-host']))
    throw Error('network and rpc-url or ssh-host required');
  const rpc = opts['ssh-host']
    ? new SshRpc(opts['ssh-host'], opts['ssh-identity'], opts['ssh-cookie'])
    : new Rpc(opts['rpc-url'], opts['auth-file']);
  if (await rpc.call('getblockhash', [0]) !== genesis) throw Error('RPC is on the wrong network');
  if (command === 'index') {
    if (!opts.db) throw Error('--db required');
    const result = await sync(rpc, opts.db, genesis, Number(opts['start-height'] ?? 1));
    console.log(JSON.stringify(result));
    return;
  }
  if (!opts.address || !opts['key-file'] || !opts['op-file']) throw Error('write needs --address, --key-file, --op-file');
  const op = JSON.parse(await readFile(opts['op-file'], 'utf8'));
  if (op.op === 'deploy' || op.op === 'mint')
    throw Error('new CATE-20 tokens use deploy-standard; mint is reserved for historical Devnet tokens');
  if (op.op === 'deploy-fixed')
    throw Error('deploy-fixed is a historical Devnet record; use deploy-standard');
  if (op.op === 'transfer' && typeof op.to === 'string' && !/^[0-9a-f]{40}$/.test(op.to))
    op.to = addressHash(op.to, opts.network);
  const payload = ['create', 'add', 'remove', 'swap-exact-in'].includes(op.op)
    ? encodeDexRecord(op) : encodeRecord(op);
  addressHash(opts.address, opts.network);
  const tip = await rpc.call('getblockcount');
  const coins = await rpc.call('getaddressutxos', [opts.address]);
  if (!Array.isArray(coins)) throw Error('unexpected getaddressutxos response');
  const utxos = [];
  let selectedTotal = 0n;
  const outputActions = Math.ceil((payload.length + 11 + 34) / 34);
  // Catecash disallows spending coinbase into any transparent output, including
  // our OP_RETURN and change. Check the parent before offering a UTXO to Rust.
  for (const coin of [...coins].sort((a, b) => a.satoshis - b.satoshis)) {
    if (utxos.length === 20) break;
    if (tip - coin.height + 1 < 10) continue;
    const parent = await rpc.call('getrawtransaction', [coin.txid, 1]);
    const coinbase = Boolean(parent.vin?.[0]?.coinbase);
    if (coinbase) continue;
    utxos.push({ txid: coin.txid, index: coin.outputIndex,
      value: String(coin.satoshis), script_hex: coin.script,
      height: coin.height, coinbase });
    selectedTotal += BigInt(coin.satoshis);
    const fee = 5000n * BigInt(Math.max(2, utxos.length, outputActions));
    if (selectedTotal >= fee + 1000n) break;
  }
  const signed = await signedRequest({ network: opts.network, token_hex: payload.toString('hex'),
    tip_height: tip, entropy_hex: (await import('node:crypto')).randomBytes(32).toString('hex'),
    utxos }, opts['key-file']);
  if (signed.source_address !== opts.address) throw Error('key does not match requested source address');
  if (opts.broadcast === 'true') {
    const txid = await rpc.call('sendrawtransaction', [signed.raw_hex]);
    console.log(JSON.stringify({ txid, fee: signed.fee, source_address: signed.source_address,
      record_hex: payload.toString('hex') }));
  } else console.log(JSON.stringify({ ...signed, record_hex: payload.toString('hex') }));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
