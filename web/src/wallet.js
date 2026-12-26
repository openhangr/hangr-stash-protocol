import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  getAddress,
  isConnected,
  requestAccess,
  signTransaction,
} from '@stellar/freighter-api';
import { CONFIG } from './config.js';

const STORAGE_KEY = 'hangr_stash_sandbox_v1';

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
    if (!parsed?.actors?.supplier?.secret) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveSandbox(data) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

export function clearSandbox() {
  localStorage.removeItem(STORAGE_KEY);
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
  if (!actor) return null;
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
    throw new Error('Freighter extension not detected. Install Freighter or use Sandbox Mode.');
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
    label: 'Freighter',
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
