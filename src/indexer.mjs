import { readFile, writeFile, rename } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { recordFromOutput, p2pkhSigner, encodeRecord } from './carrier.mjs';
import { dexRecordFromOutput, encodeDexRecord } from './dex.mjs';
import { protocolOutputCount, extractSale } from './sale.mjs';
import { extractIntent, extractFill, DEVNET_GENESIS, intentNetwork } from './intent.mjs';
import { replay } from './chain-reducer.mjs';

export class Rpc {
  constructor(url, authFile) {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
      throw Error('RPC URL must be HTTP(S) without embedded credentials');
    this.url = url; this.authFile = authFile;
  }
  async call(method, params = []) {
    const auth = this.authFile ? (await readFile(this.authFile, 'utf8')).trim() : null;
    const response = await fetch(this.url, { method: 'POST', headers: {
      'content-type': 'application/json', ...(auth ? { authorization: `Basic ${Buffer.from(auth).toString('base64')}` } : {})
    }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error(`RPC HTTP ${response.status}`);
    const body = await response.json();
    if (body.error) throw Error(`RPC ${method}: ${JSON.stringify(body.error)}`);
    return body.result;
  }
}

const REMOTE_RPC = `import base64,json,sys,urllib.request
cookie=open(sys.argv[1]).read().strip()
request=urllib.request.Request('http://127.0.0.1:34342',data=sys.stdin.buffer.read(),headers={'Content-Type':'application/json','Authorization':'Basic '+base64.b64encode(cookie.encode()).decode()})
sys.stdout.buffer.write(urllib.request.urlopen(request,timeout=30).read())`;
const shellQuote = value => `'${value.replaceAll("'", `'"'"'`)}'`;

/** Execute Zebra RPC on its own host; the RPC cookie never leaves that host. */
export class SshRpc {
  constructor(host, identity, cookieFile = '/var/lib/catecash/rpc/.cookie') {
    if (!/^[a-zA-Z0-9._@-]+$/.test(host) || host.startsWith('-') ||
        typeof identity !== 'string' || !identity.startsWith('/') ||
        typeof cookieFile !== 'string' || !cookieFile.startsWith('/'))
      throw Error('invalid SSH RPC configuration');
    this.host = host; this.identity = identity; this.cookieFile = cookieFile;
  }
  async call(method, params = []) {
    const command = `python3 -c ${shellQuote(REMOTE_RPC)} ${shellQuote(this.cookieFile)}`;
    const body = await new Promise((resolve, reject) => {
      const child = spawn('ssh', ['-i', this.identity, '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=15', this.host, command], { stdio: ['pipe', 'pipe', 'pipe'] });
      const chunks = []; let error = ''; let size = 0;
      child.stdout.on('data', chunk => { size += chunk.length; chunks.push(chunk); if (size > 50_000_000) child.kill(); });
      child.stderr.on('data', chunk => { error += chunk; });
      child.on('error', reject);
      child.on('close', code => code ? reject(Error(`SSH RPC failed: ${error.trim().slice(0, 300)}`))
        : resolve(Buffer.concat(chunks).toString('utf8')));
      child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }));
    });
    const response = JSON.parse(body);
    if (response.error) throw Error(`RPC ${method}: ${JSON.stringify(response.error)}`);
    return response.result;
  }
}
export function extract(block) {
  const records = [];
  for (const [txIndex, tx] of (block.tx ?? []).entries()) {
    if (protocolOutputCount(tx) !== 1) continue;
    const candidates = (tx.vout ?? []).map((out, outputIndex) => ({
      token: out.valueZat === 0 ? recordFromOutput(out.scriptPubKey?.hex) : null,
      dex: out.valueZat === 0 ? dexRecordFromOutput(out.scriptPubKey?.hex) : null, outputIndex
    })).filter(x => x.token || x.dex);
    if (candidates.length !== 1) continue;
    const sender = p2pkhSigner(tx.vin?.[0]);
    if (!sender) continue;
    const { token, dex, outputIndex } = candidates[0];
    records.push({ txid: tx.txid, txIndex, outputIndex,
      sender, hex: (token ? encodeRecord(token) : encodeDexRecord(dex)).toString('hex') });
  }
  return records;
}
export async function sync(rpc, path, genesis, startHeight = 1, dexActivationHeight = null,
  saleActivationHeight = null, intentActivationHeight = genesis === DEVNET_GENESIS ? startHeight : null) {
  if (!/^[0-9a-f]{64}$/.test(genesis)) throw Error('invalid genesis');
  if (!Number.isSafeInteger(startHeight) || startHeight < 1) throw Error('invalid start height');
  if (dexActivationHeight !== null && (!Number.isSafeInteger(dexActivationHeight) ||
      dexActivationHeight < startHeight)) throw Error('invalid DEX activation height');
  if (saleActivationHeight !== null && (!Number.isSafeInteger(saleActivationHeight) ||
    saleActivationHeight < startHeight || genesis !== '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf'))
    throw Error('CATS candidate requires an explicit Devnet activation height');
  if (intentActivationHeight !== null && (!intentNetwork(genesis) ||
      !Number.isSafeInteger(intentActivationHeight) || intentActivationHeight < startHeight))
    throw Error('intent activation must match a supported network and valid height');
  if (await rpc.call('getblockhash', [0]) !== genesis) throw Error('wrong Catecash chain');
  let db;
  try { db = JSON.parse(await readFile(path, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    db = { genesis, startHeight, saleActivationHeight, intentActivationHeight,
      fillAccountingVersion: 1, blocks: [] };
  }
  if (db.genesis !== genesis || db.startHeight !== startHeight || !Array.isArray(db.blocks))
    throw Error('index database chain or start height mismatch');
  if ((db.saleActivationHeight ?? null) !== saleActivationHeight)
    throw Error('CATS activation setting changed; use a fresh replay database');
  if ((db.intentActivationHeight ?? null) !== intentActivationHeight)
    throw Error('intent activation setting changed; use a fresh replay database');
  // Existing checkpoints omitted fill records. Rescan them before exposing the
  // new accounting state; replaying their stored records would miss fills.
  if (db.fillAccountingVersion === undefined) {
    db.blocks = [];
    db.fillAccountingVersion = 1;
  } else if (db.fillAccountingVersion !== 1) throw Error('unsupported fill accounting version');
  const tip = await rpc.call('getblockcount');
  while (db.blocks.length) {
    const last = db.blocks.at(-1);
    if (last.height <= tip && await rpc.call('getblockhash', [last.height]) === last.hash) break;
    db.blocks.pop();
  }
  for (let height = startHeight + db.blocks.length; height <= tip; height++) {
    const hash = await rpc.call('getblockhash', [height]);
    const block = await rpc.call('getblock', [hash, 3]);
    if (block.hash !== hash || block.height !== height) throw Error('RPC returned wrong block');
    const expectedParent = db.blocks.at(-1)?.hash ?? (height === 1 ? genesis : null);
    if (expectedParent && block.previousblockhash !== expectedParent) throw Error('chain moved during scan; retry');
    const records = extract(block);
    if ((saleActivationHeight !== null && height >= saleActivationHeight) ||
        (intentActivationHeight !== null && height >= intentActivationHeight)) {
      const parentBlocks = new Map([[height, block]]);
      const exactPrevout = async input => {
        const sourceHeight = input.prevout?.height;
        if (!Number.isSafeInteger(sourceHeight) || sourceHeight > height || sourceHeight < 0)
          throw Error('confirmed sale input lacks source height');
        if (!parentBlocks.has(sourceHeight)) {
          const parentHash = await rpc.call('getblockhash', [sourceHeight]);
          parentBlocks.set(sourceHeight, await rpc.call('getblock', [parentHash, 2]));
        }
        const parent = parentBlocks.get(sourceHeight);
        const output = parent.tx?.find(tx => tx.txid === input.txid)?.vout?.[input.vout];
        if (!output || !Number.isSafeInteger(output.valueZat))
          throw Error('confirmed sale input source output unavailable');
        return { valueZat: output.valueZat, script: output.scriptPubKey?.hex?.toLowerCase() };
      };
      for (const [txIndex, tx] of block.tx.entries()) {
        if (saleActivationHeight !== null && height >= saleActivationHeight) {
          const sale = await extractSale(tx, txIndex, height, genesis, exactPrevout);
          if (sale) records.push(sale);
        }
        if (intentActivationHeight !== null && height >= intentActivationHeight) {
          const intent = await extractIntent(tx, txIndex, height, genesis, exactPrevout);
          if (intent) records.push(intent);
          const fill = await extractFill(tx, txIndex, height, genesis, exactPrevout);
          if (fill) records.push(fill);
        }
      }
      records.sort((a, b) => a.txIndex - b.txIndex);
    }
    db.blocks.push({ height, hash, records });
    // Atomic checkpoint after each block; a crash never leaves a partial JSON file.
    await writeFile(`${path}.tmp`, JSON.stringify(db));
    await rename(`${path}.tmp`, path);
  }
  const state = replay(db.blocks, genesis, dexActivationHeight, saleActivationHeight,
    intentActivationHeight);
  const result = { genesis, scannedHeight: db.blocks.at(-1)?.height ?? startHeight - 1,
    scannedHash: db.blocks.at(-1)?.hash ?? genesis,
    tip, dexActivationHeight, saleActivationHeight, intentActivationHeight, state };
  await writeFile(`${path}.state.tmp`, JSON.stringify(result));
  await rename(`${path}.state.tmp`, `${path}.state`);
  return result;
}
