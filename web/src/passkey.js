const PASSKEY_STORAGE_KEY = 'hangr_stash_passkeys_v1';

// secp256r1 / P-256 curve order n and half-n for low-s normalization
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_HALF_N = P256_N >> 1n;

export function isWebAuthnSupported() {
  return (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.credentials?.create) &&
    Boolean(navigator.credentials?.get)
  );
}

export function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex) {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64Url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bigIntToBytes32(val) {
  const hex = val.toString(16).padStart(64, '0');
  return hexToBytes(hex);
}

/**
 * Extracts the uncompressed 65-byte P-256 public key (0x04 || x || y)
 * from a WebAuthn SPKI ArrayBuffer (`response.getPublicKey()`).
 */
export function extractUncompressedP256FromSpki(spkiBuffer) {
  const bytes = new Uint8Array(spkiBuffer);
  if (bytes.length < 65 || bytes[bytes.length - 65] !== 0x04) {
    throw new Error('Unexpected SPKI public key format (expected uncompressed P-256).');
  }
  return bytes.slice(bytes.length - 65);
}

/**
 * Parses an ASN.1 DER ECDSA signature into a 64-byte low-s (r || s) Uint8Array
 * compatible with Soroban's `env.crypto().secp256r1_verify`.
 */
export function derSignatureToLowS64(derBytes) {
  let offset = 0;
  if (derBytes[offset++] !== 0x30) throw new Error('Invalid DER signature sequence.');
  const seqLen = derBytes[offset++];
  if (seqLen & 0x80) offset += seqLen & 0x7f;

  if (derBytes[offset++] !== 0x02) throw new Error('Invalid DER R integer marker.');
  const rLen = derBytes[offset++];
  const rBytes = derBytes.slice(offset, offset + rLen);
  offset += rLen;

  if (derBytes[offset++] !== 0x02) throw new Error('Invalid DER S integer marker.');
  const sLen = derBytes[offset++];
  const sBytes = derBytes.slice(offset, offset + sLen);

  const toBigInt = (arr) => {
    let v = 0n;
    for (const x of arr) v = (v << 8n) | BigInt(x);
    return v;
  };

  const r = toBigInt(rBytes);
  let s = toBigInt(sBytes);
  if (s > P256_HALF_N) {
    s = P256_N - s;
  }

  const out = new Uint8Array(64);
  out.set(bigIntToBytes32(r), 0);
  out.set(bigIntToBytes32(s), 32);
  return out;
}

function loadPasskeyMap() {
  try {
    const raw = localStorage.getItem(PASSKEY_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function savePasskeyMap(map) {
  localStorage.setItem(PASSKEY_STORAGE_KEY, JSON.stringify(map));
}

function passkeyKey(stashId, buyerAddress) {
  return `${stashId}:${buyerAddress}`;
}

export function getStoredPasskey(stashId, buyerAddress) {
  const map = loadPasskeyMap();
  return map[passkeyKey(stashId, buyerAddress)] || null;
}

export function saveStoredPasskey(stashId, buyerAddress, record) {
  const map = loadPasskeyMap();
  map[passkeyKey(stashId, buyerAddress)] = record;
  savePasskeyMap(map);
}

/**
 * Registers a fresh WebAuthn ES256 (P-256) device passkey for a buyer joining a Stash.
 * Persists `{ credentialId, pubkey65Hex }` in localStorage for Phase 4 delivery attestation.
 */
export async function registerPasskey({ stashId, buyerAddress, displayName }) {
  if (!isWebAuthnSupported()) {
    throw new Error('WebAuthn / Passkeys are not supported in this browser context.');
  }

  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const userId = new Uint8Array(16);
  crypto.getRandomValues(userId);

  const label = displayName || `Stash #${stashId} Buyer`;
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: {
        name: 'Hangr Stash Protocol',
        id: window.location.hostname,
      },
      user: {
        id: userId,
        name: `${label} (${buyerAddress.slice(0, 6)}...${buyerAddress.slice(-4)})`,
        displayName: label,
      },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }], // ES256 (P-256)
      authenticatorSelection: {
        userVerification: 'preferred',
        residentKey: 'preferred',
      },
      timeout: 60000,
      attestation: 'none',
    },
  });

  if (!cred || !cred.response || typeof cred.response.getPublicKey !== 'function') {
    throw new Error('Authenticator did not return a SPKI public key.');
  }

  const spki = cred.response.getPublicKey();
  if (!spki) {
    throw new Error('Browser did not expose P-256 SPKI public key from credential.');
  }

  const pubkey65Bytes = extractUncompressedP256FromSpki(spki);
  const pubkey65Hex = bytesToHex(pubkey65Bytes);
  const credentialId = bytesToBase64Url(new Uint8Array(cred.rawId));

  saveStoredPasskey(stashId, buyerAddress, {
    credentialId,
    pubkey65Hex,
    createdAt: Date.now(),
  });

  return { credentialId, pubkey65Bytes, pubkey65Hex };
}

/**
 * Signs a 32-byte on-chain delivery challenge using a previously registered passkey.
 * Returns raw byte arrays ready for Soroban `attest_buyer_delivery_passkey`.
 */
export async function signDeliveryChallenge(credentialId, challenge32Bytes) {
  if (!isWebAuthnSupported()) {
    throw new Error('WebAuthn / Passkeys are not supported in this browser context.');
  }

  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: challenge32Bytes,
      rpId: window.location.hostname,
      allowCredentials: [
        {
          id: base64UrlToBytes(credentialId),
          type: 'public-key',
        },
      ],
      userVerification: 'preferred',
      timeout: 60000,
    },
  });

  if (!assertion || !assertion.response) {
    throw new Error('Passkey assertion cancelled or empty.');
  }

  const resp = assertion.response;
  const authenticatorData = new Uint8Array(resp.authenticatorData);
  const clientDataJson = new Uint8Array(resp.clientDataJSON);
  const signature64 = derSignatureToLowS64(new Uint8Array(resp.signature));

  return { authenticatorData, clientDataJson, signature64 };
}
