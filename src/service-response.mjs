import { intentView } from './intent.mjs';

const TXID = /^[0-9a-f]{64}$/;

export const relayErrors = Object.freeze({
  starting: 'relay_starting',
  syncFailed: 'relay_sync_failed',
  intentNotFound: 'intent_not_found',
  invalidIntentId: 'invalid_intent_id'
});

function unavailable(current, error) {
  if (error) return { status: 503, body: { error: relayErrors.syncFailed } };
  if (!current) return { status: 503, body: { error: relayErrors.starting } };
  return undefined;
}

export function statusResponse(current, error, config) {
  const failed = unavailable(current, error);
  if (failed) return failed;
  return { status: 200, body: {
    network: config.network, genesis: config.genesis,
    scannedHeight: current.scannedHeight, tip: current.tip,
    scannedHash: current.scannedHash,
    dexActivationHeight: config.dexActivationHeight,
    saleActivationHeight: config.saleActivationHeight,
    intentActivationHeight: config.intentActivationHeight
  } };
}

export function intentResponse(current, error, txid) {
  if (!TXID.test(txid))
    return { status: 400, body: { error: relayErrors.invalidIntentId } };
  const failed = unavailable(current, error);
  if (failed) return failed;
  const intent = intentView(current, txid);
  return intent
    ? { status: 200, body: intent }
    : { status: 404, body: { error: relayErrors.intentNotFound } };
}
