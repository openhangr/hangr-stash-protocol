import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { CONFIG } from './config.js';
import { getAccountXlmBalance } from './soroban.js';
import {
  getServerSponsorPublicKey,
  getServerSponsorSigner,
  isServerConnected,
} from './serverClient.js';

const RAMP_SPONSOR_KEY = 'hangr_stash_mpesa_ramp_v1';
const MPESA_PAYOUTS_KEY = 'hangr_stash_mpesa_payouts_v1';

export const KES_PER_USD = 130;
export const DEFAULT_MPESA_PHONE = '254708374149';

export function normalizeKenyanPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return DEFAULT_MPESA_PHONE;
  if (digits.startsWith('254') && digits.length >= 12) return digits.slice(0, 12);
  if (digits.startsWith('0') && digits.length >= 10) return `254${digits.slice(1, 10)}`;
  if ((digits.startsWith('7') || digits.startsWith('1')) && digits.length >= 9) {
    return `254${digits.slice(0, 9)}`;
  }
  return digits;
}

export function maskMpesaPhone(phone) {
  const clean = normalizeKenyanPhone(phone);
  if (clean.length < 9) return clean;
  return `${clean.slice(0, 6)}•••${clean.slice(-3)}`;
}

export function tusdcStroopsToKes(stroops) {
  const val = typeof stroops === 'bigint' ? stroops : BigInt(stroops || 0);
  if (val <= 0n) return 0;
  // TUSDC has 6 decimals (1e6 stroops = $1.00)
  const usd = Number(val) / 1e6;
  return Math.max(1, Math.round(usd * KES_PER_USD));
}

export function formatKes(kesAmount) {
  const n = Number(kesAmount || 0);
  if (!Number.isFinite(n)) return 'Ksh 0';
  return `Ksh ${Math.round(n).toLocaleString('en-US')}`;
}

function randomAlphaNum(len) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < len; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function randomDigits(len) {
  let out = '';
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < len; i++) {
    out += String(bytes[i] % 10);
  }
  return out;
}

/**
 * Emulates a Daraja STK Push initiation (`mpesa/stkpush/v1/processrequest`).
 * Swap this function to POST to a real Daraja backend when ready.
 */
export function createEmulatedStkRequest({
  phone = DEFAULT_MPESA_PHONE,
  stashId,
  goodsStroops,
  freightStroops,
}) {
  const normalizedPhone = normalizeKenyanPhone(phone);
  const totalStroops = BigInt(goodsStroops) + BigInt(freightStroops);
  const totalKes = tusdcStroopsToKes(totalStroops);
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('');

  return {
    checkoutRequestId: `ws_CO_${stamp}${randomDigits(10)}`,
    merchantRequestId: `${randomDigits(5)}-${randomDigits(8)}-1`,
    receiptCode: `SG${randomAlphaNum(8)}`,
    phone: normalizedPhone,
    maskedPhone: maskMpesaPhone(normalizedPhone),
    stashId: Number(stashId),
    goodsStroops: BigInt(goodsStroops),
    freightStroops: BigInt(freightStroops),
    totalStroops,
    goodsKes: tusdcStroopsToKes(goodsStroops),
    freightKes: tusdcStroopsToKes(freightStroops),
    totalKes,
    createdAt: Date.now(),
  };
}

/**
 * Emulates a Daraja B2C payout back to the buyer's M-Pesa number after
 * the ephemeral Stellar wallet sweeps remaining TUSDC and runs accountMerge.
 */
export function createEmulatedB2cPayout({
  phone = DEFAULT_MPESA_PHONE,
  amountStroops = 0n,
  stashId,
  reason = 'Settlement',
  mergeTx = null,
}) {
  const normalizedPhone = normalizeKenyanPhone(phone);
  const amountKes = tusdcStroopsToKes(amountStroops);
  const payoutReceipt = `SG${randomAlphaNum(8)}`;
  const maskedPhone = maskMpesaPhone(normalizedPhone);

  const smsText =
    amountKes > 0
      ? `${payoutReceipt} Confirmed. You have received ${formatKes(amountKes)} from Hangr Stash Protocol (#${stashId} · ${reason}) to ${maskedPhone}. Your ephemeral Stellar wallet is now closed (0 XLM).`
      : `${payoutReceipt} Confirmed. Stash #${stashId} settled cleanly — your ephemeral Stellar wallet has been merged & closed (0 XLM left behind).`;

  const record = {
    id: `${Date.now()}-${randomAlphaNum(4)}`,
    payoutReceipt,
    phone: normalizedPhone,
    maskedPhone,
    stashId: Number(stashId),
    amountStroops: String(amountStroops),
    amountKes,
    reason,
    mergeTx,
    smsText,
    ts: Date.now(),
  };

  try {
    const existing = loadMpesaPayouts();
    existing.unshift(record);
    if (existing.length > 50) existing.length = 50;
    localStorage.setItem(MPESA_PAYOUTS_KEY, JSON.stringify(existing));
  } catch {
    // ignore storage quota errors
  }

  return record;
}

export function loadMpesaPayouts() {
  try {
    const raw = localStorage.getItem(MPESA_PAYOUTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// ---- Protocol Ramp Sponsor Account (Real Stellar Testnet CAP-33 Sponsor) ----

export function loadRampSponsor() {
  try {
    const raw = localStorage.getItem(RAMP_SPONSOR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.publicKey || !parsed?.secret) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveRampSponsor(record) {
  localStorage.setItem(RAMP_SPONSOR_KEY, JSON.stringify(record));
}

async function fundSponsorViaFriendbot(publicKey) {
  const res = await fetch(`${CONFIG.friendbotUrl}?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) {
    const text = await res.text();
    if (!text.includes('createAccountAlreadyExist')) {
      throw new Error(`Testnet Friendbot failed for M-Pesa Ramp Sponsor: ${res.status}`);
    }
  }
}

export function getRampSponsorSigner(sponsor = null, expectedPublicKey = null) {
  const serverPk = getServerSponsorPublicKey();
  if (
    isServerConnected() &&
    serverPk &&
    (!expectedPublicKey || expectedPublicKey === serverPk)
  ) {
    return {
      publicKey: serverPk,
      label: 'M-Pesa Ramp Sponsor (Server)',
      mode: 'server-sponsor',
      async signXdr(xdr) {
        const res = await fetch('/api/sponsor/sign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ xdr }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Server sponsor signing failed.');
        return data.signedXdr;
      },
    };
  }
  const local = sponsor || loadRampSponsor();
  if (!local?.secret || !local?.publicKey) return null;
  const kp = Keypair.fromSecret(local.secret);
  return {
    publicKey: local.publicKey,
    label: 'M-Pesa Ramp Sponsor',
    mode: 'mpesa-ramp',
    async signXdr(xdr) {
      const tx = TransactionBuilder.fromXDR(xdr, CONFIG.networkPassphrase);
      tx.sign(kp);
      return tx.toXDR();
    },
  };
}

/**
 * Ensures the Protocol Ramp Sponsor exists and has enough Testnet XLM
 * to sponsor CAP-33 ephemeral accounts (1 XLM reserve + 0.5 XLM fees).
 * Uses the shared backend relayer when available, falling back to a local
 * Friendbot-funded sponsor keypair when running purely static.
 */
export async function ensureRampSponsorReady() {
  if (isServerConnected()) {
    try {
      const signer = await getServerSponsorSigner();
      return {
        sponsor: { publicKey: signer.publicKey, source: 'server' },
        signer,
      };
    } catch {
      // Fall back to local sponsor below
    }
  }

  let sponsor = loadRampSponsor();
  if (!sponsor) {
    const kp = Keypair.random();
    sponsor = {
      publicKey: kp.publicKey(),
      secret: kp.secret(),
      createdAt: Date.now(),
    };
    saveRampSponsor(sponsor);
  }

  const info = await getAccountXlmBalance(sponsor.publicKey);
  if (!info.exists || Number(info.xlm || 0) < 3) {
    await fundSponsorViaFriendbot(sponsor.publicKey);
  }

  return {
    sponsor,
    signer: getRampSponsorSigner(sponsor, sponsor.publicKey),
  };
}

/**
 * Production Anchor / Daraja Adapter interface (SEP-24 + Safaricom Daraja).
 * Swap the emulated `createEmulatedStkRequest` / `createEmulatedB2cPayout` calls
 * with this adapter when connecting to a live SEP-24 Kenyan anchor or Daraja backend.
 */
export function createSep24DarajaAdapter({
  anchorTransferServer = '',
  darajaBridgeUrl = '',
  assetCode = 'USDC',
} = {}) {
  return {
    protocol: 'SEP-24 / Daraja',
    assetCode,
    isConfigured: Boolean(anchorTransferServer || darajaBridgeUrl),
    async initiateDeposit({ phone, amountKes, ephemeralAccount, stashId }) {
      if (!darajaBridgeUrl) {
        return { mode: 'emulated', phone, amountKes, ephemeralAccount, stashId };
      }
      const res = await fetch(`${darajaBridgeUrl}/stkpush`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, amountKes, ephemeralAccount, stashId }),
      });
      if (!res.ok) throw new Error(`Daraja bridge error (${res.status})`);
      return res.json();
    },
    async initiateWithdraw({ phone, amountStroops, stashId, mergeTx }) {
      if (!darajaBridgeUrl) {
        return { mode: 'emulated', phone, amountStroops: String(amountStroops), stashId, mergeTx };
      }
      const res = await fetch(`${darajaBridgeUrl}/b2c`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, amountStroops: String(amountStroops), stashId, mergeTx }),
      });
      if (!res.ok) throw new Error(`Daraja B2C bridge error (${res.status})`);
      return res.json();
    },
  };
}
