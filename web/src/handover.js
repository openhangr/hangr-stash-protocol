// Hashlock Handover QR + PIN helper for bilateral doorstep settlement.
// Buyer generates a secret code at join time, commits SHA-256(code) on-chain,
// and reveals the QR/PIN to the rider in person so the rider can atomically
// verify and claim settlement via `claim_delivery_with_code`.

import { hash as stellarSha256 } from '@stellar/stellar-sdk';

const HANDOVER_STORAGE_KEY = 'hangr_stash_handover_secrets_v1';
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // 32 unambiguous chars (no 0/O/1/I)

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Generates a fresh 8-character human-friendly handover code formatted `XXXX-XXXX`
 * (40 bits of entropy — easy to read/type at the doorstep and compact for QR).
 */
export function generateHandoverSecret() {
  const rand = new Uint8Array(8);
  crypto.getRandomValues(rand);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += ALPHABET[rand[i] % ALPHABET.length];
    if (i === 3) out += '-';
  }
  return out;
}

/**
 * Normalizes raw user/QR input to the canonical uppercase preimage string.
 * Supports both raw codes ("K7M9-P4X2" / "k7m9p4x2") and QR URIs
 * ("hangr:handover:<stashId>:<CODE>").
 */
export function normalizeHandoverCode(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const qrMatch = trimmed.match(/^hangr:handover:(\d+):([A-Za-z0-9-]+)$/i);
  const codePart = qrMatch ? qrMatch[2] : trimmed;
  return codePart.replace(/[\s-]+/g, '').toUpperCase();
}

export function formatHandoverCodeDisplay(code) {
  const norm = normalizeHandoverCode(code);
  if (norm.length === 8) return `${norm.slice(0, 4)}-${norm.slice(4)}`;
  return norm;
}

export function encodeHandoverSecretBytes(raw) {
  return new TextEncoder().encode(normalizeHandoverCode(raw));
}

export async function computeHandoverHash(raw) {
  const bytes = encodeHandoverSecretBytes(raw);
  if (globalThis.crypto?.subtle?.digest) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return new Uint8Array(digest);
  }
  return new Uint8Array(stellarSha256(bytes));
}

export function buildHandoverQrPayload(stashId, secret) {
  return `hangr:handover:${stashId}:${normalizeHandoverCode(secret)}`;
}

// ---- Local persistence (buyer-only secret, never leaves device until doorstep reveal) ----

function loadMap() {
  try {
    const raw = localStorage.getItem(HANDOVER_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveMap(map) {
  try {
    localStorage.setItem(HANDOVER_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

function storageKey(stashId, buyerAddress) {
  return `${stashId}:${buyerAddress}`;
}

export function saveHandoverSecret(stashId, buyerAddress, secret, hashBytes = null) {
  if (!stashId || !buyerAddress || !secret) return;
  const map = loadMap();
  map[storageKey(stashId, buyerAddress)] = {
    stashId: Number(stashId),
    buyerAddress,
    secret: formatHandoverCodeDisplay(secret),
    hashHex: hashBytes ? bytesToHex(hashBytes) : null,
    createdAt: Date.now(),
  };
  saveMap(map);
}

export function getStoredHandoverSecret(stashId, buyerAddress) {
  if (!stashId || !buyerAddress) return null;
  const map = loadMap();
  return map[storageKey(stashId, buyerAddress)] || null;
}

export function isBarcodeScannerSupported() {
  return (
    typeof window !== 'undefined' &&
    'BarcodeDetector' in window &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

// ---- Minimal spec-compliant QR Code SVG generator (Versions 1–4, Byte mode, ECC Level L) ----

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecLen) {
  let poly = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(ecLen);
  for (const byte of data) {
    const factor = byte ^ res[0];
    res.copyWithin(0, 1);
    res[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

// Single-block ECC Level L tables for Versions 1..4
const QR_SPECS = [
  { version: 1, size: 21, dataBytes: 19, ecBytes: 7, align: [] },
  { version: 2, size: 25, dataBytes: 34, ecBytes: 10, align: [6, 18] },
  { version: 3, size: 29, dataBytes: 55, ecBytes: 15, align: [6, 22] },
  { version: 4, size: 33, dataBytes: 80, ecBytes: 20, align: [6, 26] },
];

// Format info bits for ECC Level L (01) and Mask 0..7 (precomputed BCH(15,5) ^ 0x5412)
const FORMAT_BITS_L = [
  0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976,
];

function buildQrMatrix(text) {
  const payload = new TextEncoder().encode(text);
  const spec = QR_SPECS.find((s) => payload.length + 2 <= s.dataBytes);
  if (!spec) {
    throw new Error('QR payload exceeds supported length.');
  }

  // 1. Encode data bits (Byte mode 0100 + 8-bit length + bytes + terminator + pad)
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(payload.length, 8);
  for (const b of payload) pushBits(b, 8);

  const totalDataBits = spec.dataBytes * 8;
  const termLen = Math.min(4, totalDataBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(spec.dataBytes);
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    data[i / 8] = byte;
  }
  let idx = bits.length / 8;
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (idx < spec.dataBytes) {
    data[idx++] = padBytes[padIdx++ & 1];
  }

  const ecc = rsComputeEcc(data, spec.ecBytes);
  const codewords = new Uint8Array(spec.dataBytes + spec.ecBytes);
  codewords.set(data, 0);
  codewords.set(ecc, spec.dataBytes);

  // 2. Initialize matrix & function module mask
  const n = spec.size;
  const mat = Array.from({ length: n }, () => new Uint8Array(n));
  const isFunc = Array.from({ length: n }, () => new Uint8Array(n));

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    mat[r][c] = dark ? 1 : 0;
    isFunc[r][c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const inBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        const isDark = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (inBorder || inCenter);
        setFunc(r, c, isDark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Alignment patterns (v2+)
  if (spec.align.length > 0) {
    for (const ar of spec.align) {
      for (const ac of spec.align) {
        if (isFunc[ar][ac]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFunc(ar + dr, ac + dc, dist !== 1);
          }
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    if (!isFunc[6][i]) setFunc(6, i, i % 2 === 0);
    if (!isFunc[i][6]) setFunc(i, 6, i % 2 === 0);
  }

  // Dark module & reserve format info areas
  setFunc(n - 8, 8, true);
  for (let i = 0; i < 9; i++) {
    if (!isFunc[8][i]) setFunc(8, i, false);
    if (!isFunc[i][8]) setFunc(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    if (!isFunc[8][n - 1 - i]) setFunc(8, n - 1 - i, false);
    if (!isFunc[n - 1 - i][8]) setFunc(n - 1 - i, 8, false);
  }

  // 3. Place codeword bits in zigzag order with mask 0 ((r + c) % 2 === 0)
  const maskId = 0;
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((n - 1 - right) >> 1) % 2 === 0;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let colOff = 0; colOff < 2; colOff++) {
        const c = right - colOff;
        if (isFunc[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx++;
        }
        if ((r + c) % 2 === 0) dark = !dark;
        mat[r][c] = dark ? 1 : 0;
      }
    }
  }

  // 4. Write format info bits (ECC Level L, mask 0)
  const fmt = FORMAT_BITS_L[maskId];
  const fbit = (i) => ((fmt >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) setFunc(8, i, fbit(14 - i));
  setFunc(8, 7, fbit(8));
  setFunc(8, 8, fbit(7));
  setFunc(7, 8, fbit(6));
  for (let i = 0; i <= 5; i++) setFunc(5 - i, 8, fbit(5 - i));

  for (let i = 0; i <= 7; i++) setFunc(8, n - 1 - i, fbit(i));
  for (let i = 0; i <= 6; i++) setFunc(n - 7 + i, 8, fbit(14 - i));

  return mat;
}

/**
 * Renders a crisp inline SVG QR code for `text`.
 */
export function renderQrSvg(text, sizePx = 152) {
  const mat = buildQrMatrix(text);
  const n = mat.length;
  const quiet = 2;
  const total = n + quiet * 2;
  const rects = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (mat[r][c]) {
        rects.push(`<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="Handover verification QR code"><rect width="${total}" height="${total}" fill="#ffffff"/><g fill="#161614">${rects.join('')}</g></svg>`;
}
