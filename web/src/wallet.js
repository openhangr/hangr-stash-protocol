import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  getAddress,
  isConnected,
  requestAccess,
  signTransaction,
} from '@stellar/freighter-api';
import { CONFIG } from './config.js';

const STORAGE_KEY = 'hangr_stash_sandbox_v1';
const SOLO_BACKUP_KEY = 'hangr_stash_solo_backup_v1';
const EPHEMERAL_STORAGE_KEY = 'hangr_stash_ephemeral_v1';
const SPENDING_HISTORY_KEY = 'hangr_stash_spending_v1';
const MAX_SPENDING_HISTORY = 150;

export const SANDBOX_ROLES = [
  { id: 'supplier', label: 'Supplier' },
  { id: 'rider', label: 'Rider' },
  { id: 'distributor', label: 'Distributor' },
  { id: 'buyer1', label: 'Buyer 1' },
  { id: 'buyer2', label: 'Buyer 2' },
  { id: 'buyer3', label: 'Buyer 3' },
];

export function loadSandbox() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.actors?.supplier?.publicKey) return null;
    const hasAnySecret = Object.values(parsed.actors).some((a) => typeof a?.secret === 'string' && a.secret.length > 0);
    if (!hasAnySecret && !parsed.roomCode) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveSandbox(data) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

export function hasAllSandboxSecrets(sandbox) {
  if (!sandbox?.actors) return false;
  return SANDBOX_ROLES.every((r) => typeof sandbox.actors[r.id]?.secret === 'string' && sandbox.actors[r.id].secret.length > 0);
}

export function saveSoloSandboxBackup(sandbox) {
  if (!hasAllSandboxSecrets(sandbox)) return;
  try {
    localStorage.setItem(SOLO_BACKUP_KEY, JSON.stringify(sandbox));
  } catch {
    // ignore
  }
}

export function loadSoloSandboxBackup() {
  try {
    const raw = localStorage.getItem(SOLO_BACKUP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return hasAllSandboxSecrets(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function clearSandbox() {
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(SOLO_BACKUP_KEY);
}

async function fundViaFriendbot(publicKey) {
  const res = await fetch(`${CONFIG.friendbotUrl}?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) {
    const text = await res.text();
    // Friendbot returns 400 "createAccountAlreadyExist" if already funded
    if (!text.includes('createAccountAlreadyExist')) {
      throw new Error(`Friendbot failed for ${publicKey.slice(0, 6)}: ${res.status}`);
    }
  }
}

/**
 * Generates 6 fresh Testnet keypairs, funds all 6 via Friendbot in parallel,
 * and persists them in localStorage.
 */
export async function setupSandboxActors(onProgress) {
  const actors = {};
  for (const role of SANDBOX_ROLES) {
    const kp = Keypair.random();
    actors[role.id] = {
      label: role.label,
      publicKey: kp.publicKey(),
      secret: kp.secret(),
    };
  }

  let done = 0;
  await Promise.all(
    SANDBOX_ROLES.map(async (role) => {
      await fundViaFriendbot(actors[role.id].publicKey);
      done += 1;
      if (onProgress) onProgress(done, SANDBOX_ROLES.length, role.label);
    })
  );

  const state = {
    createdAt: Date.now(),
    activeRole: 'buyer1',
    actors,
  };
  saveSandbox(state);
  return state;
}

export function getSandboxSigner(sandbox, roleId) {
  const actor = sandbox?.actors?.[roleId];
  if (!actor || !actor.secret) return null;
  const kp = Keypair.fromSecret(actor.secret);
  return {
    publicKey: actor.publicKey,
    label: actor.label,
    mode: 'sandbox',
    async signXdr(xdr) {
      const tx = TransactionBuilder.fromXDR(xdr, CONFIG.networkPassphrase);
      tx.sign(kp);
      return tx.toXDR();
    },
  };
}

// ---- Freighter Wallet Mode ----

export async function connectFreighter() {
  const conn = await isConnected();
  const connected = typeof conn === 'boolean' ? conn : Boolean(conn?.isConnected);
  if (!connected) {
    throw new Error('Varial (Freighter) extension not detected. Install Varial or use Demo Roles.');
  }
  const access = await requestAccess();
  if (access?.error) {
    throw new Error(access.error);
  }
  const address = typeof access === 'string' ? access : access?.address;
  if (!address) {
    const addrRes = await getAddress();
    return typeof addrRes === 'string' ? addrRes : addrRes?.address || null;
  }
  return address;
}

export function getFreighterSigner(publicKey) {
  if (!publicKey) return null;
  return {
    publicKey,
    label: 'Varial',
    mode: 'freighter',
    async signXdr(xdr) {
      const res = await signTransaction(xdr, {
        networkPassphrase: CONFIG.networkPassphrase,
        address: publicKey,
      });
      if (res?.error) throw new Error(res.error);
      return typeof res === 'string' ? res : res.signedTxXdr;
    },
  };
}

// ---- Ephemeral Per-Stash Session Wallets ----

function ephemeralKey(stashId, parentPublicKey, subKey = null) {
  return subKey
    ? `${Number(stashId)}:${parentPublicKey}:${subKey}`
    : `${Number(stashId)}:${parentPublicKey}`;
}

export function loadEphemeralWallets() {
  try {
    const raw = localStorage.getItem(EPHEMERAL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveEphemeralWalletsMap(map) {
  localStorage.setItem(EPHEMERAL_STORAGE_KEY, JSON.stringify(map));
}

export function createEphemeralWalletRecord(stashId, parentPublicKey, parentLabel, extra = {}) {
  const kp = Keypair.random();
  const fundingSource = extra.fundingSource || 'wallet';
  const subKey =
    fundingSource === 'mpesa' && extra.mpesaPhone
      ? `mpesa:${extra.mpesaPhone}:${kp.publicKey().slice(0, 6)}`
      : null;
  return {
    stashId: Number(stashId),
    parentPublicKey,
    parentLabel: parentLabel || 'Buyer',
    publicKey: kp.publicKey(),
    secret: kp.secret(),
    storageKey: ephemeralKey(stashId, parentPublicKey, subKey),
    fundingSource,
    ownerPublicKey: extra.ownerPublicKey || null,
    ownerRoleId: extra.ownerRoleId || null,
    ownerLabel: extra.ownerLabel || null,
    mpesaPhone: extra.mpesaPhone || null,
    mpesaMaskedPhone: extra.mpesaMaskedPhone || null,
    mpesaCheckoutId: extra.mpesaCheckoutId || null,
    mpesaReceipt: extra.mpesaReceipt || null,
    mpesaPaidKes: extra.mpesaPaidKes ?? null,
    mpesaPayoutReceipt: null,
    mpesaPayoutKes: null,
    mpesaPayoutSms: null,
    status: 'active',
    createdAt: Date.now(),
    createTx: null,
    fundTx: null,
    sweepTx: null,
    mergeTx: null,
    sweptTusdc: '0',
  };
}

export function saveEphemeralWallet(record) {
  if (!record?.stashId || !record?.parentPublicKey) return;
  const map = loadEphemeralWallets();
  const key = record.storageKey || ephemeralKey(record.stashId, record.parentPublicKey);
  map[key] = { ...record, storageKey: key };
  saveEphemeralWalletsMap(map);
}

export function getEphemeralWallet(stashId, parentPublicKey) {
  if (!stashId || !parentPublicKey) return null;
  const map = loadEphemeralWallets();
  return map[ephemeralKey(stashId, parentPublicKey)] || null;
}

export function findMpesaEphemeralsForStash(stashId) {
  if (!stashId) return [];
  const target = Number(stashId);
  const map = loadEphemeralWallets();
  return Object.values(map)
    .filter((rec) => rec && Number(rec.stashId) === target && rec.fundingSource === 'mpesa')
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export function findEphemeralWalletByAddress(ephemeralPublicKey) {
  if (!ephemeralPublicKey) return null;
  const map = loadEphemeralWallets();
  for (const record of Object.values(map)) {
    if (record?.publicKey === ephemeralPublicKey) {
      return record;
    }
  }
  return null;
}

export function markEphemeralWalletSwept(
  stashId,
  parentPublicKey,
  {
    sweepTx = null,
    mergeTx = null,
    sweptTusdc = '0',
    publicKey = null,
    mpesaPayoutReceipt = null,
    mpesaPayoutKes = null,
    mpesaPayoutSms = null,
  } = {}
) {
  const map = loadEphemeralWallets();
  let key = ephemeralKey(stashId, parentPublicKey);
  let existing = map[key];
  if ((!existing || (publicKey && existing.publicKey !== publicKey)) && publicKey) {
    for (const [k, rec] of Object.entries(map)) {
      if (rec?.publicKey === publicKey) {
        key = k;
        existing = rec;
        break;
      }
    }
  }
  if (!existing) return null;
  const updated = {
    ...existing,
    status: 'swept',
    sweepTx: sweepTx || existing.sweepTx || null,
    mergeTx: mergeTx || existing.mergeTx || null,
    sweptTusdc: String(sweptTusdc ?? '0'),
    mpesaPayoutReceipt: mpesaPayoutReceipt || existing.mpesaPayoutReceipt || null,
    mpesaPayoutKes: mpesaPayoutKes ?? existing.mpesaPayoutKes ?? null,
    mpesaPayoutSms: mpesaPayoutSms || existing.mpesaPayoutSms || null,
    sweptAt: Date.now(),
  };
  delete updated.secret;
  map[key] = updated;
  saveEphemeralWalletsMap(map);
  return updated;
}

export function clearEphemeralWalletsForParents(parentPublicKeys) {
  if (!parentPublicKeys?.length) return;
  const dropSet = new Set(parentPublicKeys);
  const map = loadEphemeralWallets();
  let changed = false;
  for (const [k, rec] of Object.entries(map)) {
    if (rec && dropSet.has(rec.parentPublicKey)) {
      delete map[k];
      changed = true;
    }
  }
  if (changed) saveEphemeralWalletsMap(map);
}

export function getEphemeralSigner(record) {
  if (!record?.secret || record.status !== 'active') return null;
  const kp = Keypair.fromSecret(record.secret);
  return {
    publicKey: record.publicKey,
    parentPublicKey: record.parentPublicKey,
    label: `${record.parentLabel || 'Buyer'} (Ephemeral)`,
    mode: 'ephemeral',
    async signXdr(xdr) {
      const tx = TransactionBuilder.fromXDR(xdr, CONFIG.networkPassphrase);
      tx.sign(kp);
      return tx.toXDR();
    },
  };
}

// ---- Persisted Spending History ----

export function loadSpendingHistory() {
  try {
    const raw = localStorage.getItem(SPENDING_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function appendSpendingEvent(entry) {
  if (!entry) return null;
  const list = loadSpendingHistory();
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    ts: Date.now(),
    walletType: entry.walletType || 'non-custodial', // 'non-custodial' | 'ephemeral'
    direction: entry.direction || 'out', // 'in' | 'out' | 'transfer'
    asset: entry.asset || 'TUSDC',
    amountDisplay: entry.amountDisplay || '—',
    label: entry.label || 'Transaction',
    actor: entry.actor || 'Account',
    address: entry.address || null,
    parentPublicKey: entry.parentPublicKey || null,
    stashId: entry.stashId ? Number(entry.stashId) : null,
    hash: entry.hash || null,
  };
  list.unshift(item);
  if (list.length > MAX_SPENDING_HISTORY) {
    list.length = MAX_SPENDING_HISTORY;
  }
  localStorage.setItem(SPENDING_HISTORY_KEY, JSON.stringify(list));
  return item;
}

export function clearSpendingHistory(parentPublicKey = null) {
  if (!parentPublicKey) {
    localStorage.removeItem(SPENDING_HISTORY_KEY);
    return;
  }
  const kept = loadSpendingHistory().filter(
    (item) => item.parentPublicKey !== parentPublicKey && item.address !== parentPublicKey
  );
  localStorage.setItem(SPENDING_HISTORY_KEY, JSON.stringify(kept));
}
