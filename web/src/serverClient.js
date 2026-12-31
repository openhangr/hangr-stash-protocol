// Lightweight client for the Hangr Stash multi-user server (/api/*).
// Gracefully degrades to local-only mode if the backend is not running.

const CLIENT_ID_KEY = 'hangr_stash_client_id_v1';
const DISPLAY_NAME_KEY = 'hangr_stash_display_name_v1';
const CLAIM_TOKEN_PREFIX = 'hangr_stash_claim_token_v1_';
const HOST_TOKEN_PREFIX = 'hangr_stash_host_token_v1_';

function normCode(code) {
  return String(code || '').trim().toUpperCase();
}

export function getRoomClaimToken(code) {
  try {
    return sessionStorage.getItem(`${CLAIM_TOKEN_PREFIX}${normCode(code)}`) || null;
  } catch {
    return null;
  }
}

export function saveRoomClaimToken(code, token) {
  try {
    const key = `${CLAIM_TOKEN_PREFIX}${normCode(code)}`;
    if (token) sessionStorage.setItem(key, token);
    else sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export function getRoomHostToken(code) {
  try {
    return sessionStorage.getItem(`${HOST_TOKEN_PREFIX}${normCode(code)}`) || null;
  } catch {
    return null;
  }
}

export function saveRoomHostToken(code, token) {
  try {
    const key = `${HOST_TOKEN_PREFIX}${normCode(code)}`;
    if (token) sessionStorage.setItem(key, token);
    else sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export function clearRoomTokens(code) {
  saveRoomClaimToken(code, null);
  saveRoomHostToken(code, null);
}

let serverAvailable = false;
let serverSponsorPublicKey = null;
let eventSource = null;

export function getClientId() {
  try {
    let id = sessionStorage.getItem(CLIENT_ID_KEY);
    if (!id) {
      id = `cli_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem(CLIENT_ID_KEY, id);
    }
    return id;
  } catch {
    return `cli_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function getSavedDisplayName() {
  try {
    return localStorage.getItem(DISPLAY_NAME_KEY) || '';
  } catch {
    return '';
  }
}

export function saveDisplayName(name) {
  try {
    localStorage.setItem(DISPLAY_NAME_KEY, String(name || '').trim().slice(0, 32));
  } catch {
    // ignore
  }
}

export function isServerConnected() {
  return serverAvailable;
}

export function getServerSponsorPublicKey() {
  return serverSponsorPublicKey;
}

const ENV_API_BASE = (import.meta.env?.VITE_API_BASE || '').trim().replace(/\/+$/, '');

function getApiBase() {
  if (ENV_API_BASE) return ENV_API_BASE;
  try {
    const p = window.location.pathname || '/';
    const dir = p.endsWith('/') ? p : p.slice(0, p.lastIndexOf('/') + 1);
    return dir.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function apiUrl(path) {
  return `${getApiBase()}${path}`;
}

async function apiJson(path, options = {}) {
  const res = await fetch(apiUrl(path), {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Server error (${res.status})`);
  }
  return data;
}

export async function checkServerHealth() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(apiUrl('/api/health'), { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) {
      serverAvailable = false;
      return null;
    }
    const data = await res.json();
    serverAvailable = Boolean(data?.ok);
    serverSponsorPublicKey = data?.sponsorPublicKey || null;
    return data;
  } catch {
    serverAvailable = false;
    return null;
  }
}

// ---- Shared CAP-33 Sponsor Relayer ----

export async function signWithServerSponsor(xdr) {
  const res = await apiJson('/api/sponsor/sign', {
    method: 'POST',
    body: JSON.stringify({ xdr }),
  });
  return res.signedXdr;
}

export async function getServerSponsorSigner() {
  const status = await apiJson('/api/sponsor/status');
  if (!status?.publicKey) {
    throw new Error('Server sponsor did not return a public key.');
  }
  serverAvailable = true;
  serverSponsorPublicKey = status.publicKey;
  return {
    publicKey: status.publicKey,
    label: 'M-Pesa Ramp Sponsor (Server)',
    mode: 'server-sponsor',
    signXdr: signWithServerSponsor,
  };
}

export async function requestServerMpesaStk({ phone, stashId, goodsStroops, freightStroops }) {
  const data = await apiJson('/api/mpesa/stk', {
    method: 'POST',
    body: JSON.stringify({
      phone,
      stashId,
      goodsStroops: String(goodsStroops),
      freightStroops: String(freightStroops),
    }),
  });
  return {
    ...data,
    goodsStroops: BigInt(data.goodsStroops),
    freightStroops: BigInt(data.freightStroops),
    totalStroops: BigInt(data.totalStroops),
  };
}

export async function requestServerMpesaB2c({ phone, amountStroops, stashId, reason, mergeTx }) {
  return apiJson('/api/mpesa/b2c', {
    method: 'POST',
    body: JSON.stringify({
      phone,
      amountStroops: String(amountStroops || '0'),
      stashId,
      reason,
      mergeTx,
    }),
  });
}

// ---- Multi-User Role Rooms ----

export async function createServerRoom({ actors, stashId, displayName, preferredRole }) {
  const data = await apiJson('/api/rooms', {
    method: 'POST',
    body: JSON.stringify({
      actors,
      stashId,
      clientId: getClientId(),
      displayName: displayName || getSavedDisplayName() || 'Host',
      preferredRole,
    }),
  });
  if (data.room?.code) {
    if (data.hostToken) saveRoomHostToken(data.room.code, data.hostToken);
    if (data.claimToken) saveRoomClaimToken(data.room.code, data.claimToken);
  }
  return data;
}

export async function fetchServerRoom(code) {
  const data = await apiJson(`/api/rooms/${encodeURIComponent(code)}`);
  return data.room;
}

export async function fetchStashShareRoom(stashId) {
  const data = await apiJson(`/api/stashes/${encodeURIComponent(stashId)}/share`);
  return data.room || null;
}

export async function claimServerRoomRole(code, { roleId, displayName }) {
  const data = await apiJson(`/api/rooms/${encodeURIComponent(code)}/claim`, {
    method: 'POST',
    body: JSON.stringify({
      roleId,
      clientId: getClientId(),
      displayName: displayName || getSavedDisplayName() || 'Player',
      claimToken: getRoomClaimToken(code),
    }),
  });
  if (data.room?.code && data.claimToken) {
    saveRoomClaimToken(data.room.code, data.claimToken);
  }
  return data;
}

export async function releaseServerRoomRole(code, { roleId = null, asHost = false } = {}) {
  const body = {
    clientId: getClientId(),
    claimToken: getRoomClaimToken(code),
  };
  if (roleId) body.roleId = roleId;
  if (asHost) {
    body.hostToken = getRoomHostToken(code);
  }
  return apiJson(`/api/rooms/${encodeURIComponent(code)}/release`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

// ---- Live Cross-Device Sync (SSE) ----

export async function publishStashUpdate({ stashId, roomCode = null, action = 'updated', actor = null, txHash = null }) {
  if (!serverAvailable) return;
  try {
    await fetch(apiUrl('/api/events/publish'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stashId,
        roomCode,
        action,
        actor,
        txHash,
        clientId: getClientId(),
      }),
    });
  } catch {
    // non-fatal
  }
}

export function connectLiveSync({ roomCode = null, onStashUpdated, onRoomUpdated, onConnectionChange } = {}) {
  disconnectLiveSync();
  if (typeof EventSource === 'undefined') return;

  const params = new URLSearchParams();
  if (roomCode) params.set('room', roomCode);
  params.set('clientId', getClientId());

  const es = new EventSource(apiUrl(`/api/events?${params.toString()}`));
  eventSource = es;

  es.addEventListener('connected', () => {
    serverAvailable = true;
    onConnectionChange?.(true);
  });

  es.addEventListener('stash_updated', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      // Ignore our own broadcast since our client already refreshed
      if (payload.clientId && payload.clientId === getClientId()) return;
      onStashUpdated?.(payload);
    } catch {
      // ignore
    }
  });

  es.addEventListener('room_updated', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      onRoomUpdated?.(payload);
    } catch {
      // ignore
    }
  });

  es.onerror = () => {
    onConnectionChange?.(false);
  };
}

export function disconnectLiveSync() {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
}
