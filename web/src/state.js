import { CONFIG } from './config.js';
import { buildDefaultCreateForm } from './components/createStash.js';
import { inferRouteName } from './presets.js';
import {
  SANDBOX_ROLES,
  findEphemeralWalletByAddress,
  findMpesaEphemeralsForStash,
  getEphemeralSigner,
  getEphemeralWallet,
  getFreighterSigner,
  getSandboxSigner,
  loadEphemeralWallets,
  loadSandbox,
} from './wallet.js';
import { DEFAULT_MPESA_PHONE } from './mpesaRamp.js';

export const MINT_AMOUNT_STROOPS = 1_000_000_000n; // $1,000 TUSDC (6 dec)
export const BPS_DENOMINATOR = 10_000n;

const initialSandbox = loadSandbox();

export const state = {
  walletMode: 'sandbox', // 'sandbox' | 'freighter'
  sandbox: initialSandbox,
  freighterAddress: null,
  activeBalance: null,

  stashCount: 0,
  stashSummaries: {},
  selectedStashId: 1,
  stash: null,
  contractBalance: null,

  // UI state (minimal: only header + map + field pad)
  mapMode: 'S', // 'S' | 'M'
  panelHidden: false,
  activeTab: 'chat', // 'chat' | 'stashes' | 'wallets' | 'create'
  showAccountMenu: false,

  walletBalances: {
    loading: false,
    lastUpdated: null,
    byAddress: {},
  },
  historyFilter: 'all', // 'all' | 'non-custodial' | 'ephemeral'

  createForm: buildDefaultCreateForm(undefined, initialSandbox),

  geo: {
    lat_e6: -1_292_066,
    lon_e6: 36_787_222,
    quoteLoading: false,
    quoteStroops: null,
    quoteError: null,
  },
  geoQuoteSeq: 0,

  joinForm: {
    goodsAmountTusdc: '100',
    registerPasskey: false,
    useEphemeralWallet: true,
  },

  mpesaModal: {
    open: false,
    step: 'prompt', // 'prompt' | 'processing' | 'done'
    phone: DEFAULT_MPESA_PHONE,
    pin: '1234',
    registerPasskey: false,
    stkRequest: null,
    progressStep: 0, // 0..3
    progressLabel: '',
    ephemeralAddress: null,
    createTx: null,
    joinTx: null,
    error: null,
  },
  mpesaSmsToast: null,

  multiplayer: {
    serverConnected: false,
    modalOpen: false,
    roomCode: null,
    seats: {},
    isHost: false,
    ownedRole: null,
    displayName: '',
    joinCodeInput: '',
    busy: false,
    error: null,
  },

  loadingStash: false,
  busyLabel: null,
  error: null,
  notice: null,
  txLog: [],
};

let renderCallback = () => {};

export function setRenderHandler(fn) {
  renderCallback = typeof fn === 'function' ? fn : () => {};
}

export function requestRender() {
  renderCallback();
}

// =========================================================
// FORMATTING & ACTOR HELPERS
// =========================================================
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function friendlyStatus(status) {
  if (status === 'Pooling') return 'Pooling';
  if (status === 'Locked') return 'In Delivery';
  if (status === 'Completed') return 'Completed';
  if (status === 'PartiallySettled') return 'Partially Settled';
  if (status === 'Cancelled') return 'Cancelled';
  return status || 'Loading';
}

export function formatDistanceKm(meters) {
  const km = meters / 1000;
  if (km >= 100) return `${Math.round(km)} km`;
  if (km >= 10) return `${km.toFixed(1)} km`;
  return `${km.toFixed(1)} km`;
}

export function formatXlm(xlmStr) {
  if (xlmStr === null || xlmStr === undefined) return '—';
  const n = Number(xlmStr);
  if (!Number.isFinite(n)) return '—';
  if (n === 0) return '0.00';
  if (n < 1) return n.toFixed(4);
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatRelativeTime(ts) {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export function cleanLabel(raw, fallback) {
  if (!raw) return fallback;
  return raw.replace(/^Sandbox\s+/i, '').replace(/^Demo\s+/i, '');
}

export function getActiveSigner() {
  if (state.walletMode === 'sandbox') {
    if (!state.sandbox) return null;
    return getSandboxSigner(state.sandbox, state.sandbox.activeRole);
  }
  return getFreighterSigner(state.freighterAddress);
}

export function getKnownLabel(address) {
  if (!address) return null;
  if (state.sandbox?.actors) {
    for (const role of SANDBOX_ROLES) {
      if (state.sandbox.actors[role.id]?.publicKey === address) {
        return role.label;
      }
    }
  }
  const eph = findEphemeralWalletByAddress(address);
  if (eph) {
    if (eph.fundingSource === 'mpesa') {
      if (eph.ownerLabel) {
        return `${cleanLabel(eph.ownerLabel, 'Buyer')} · M-Pesa`;
      }
      return `M-Pesa ${eph.mpesaMaskedPhone || 'Buyer'} (ephemeral)`;
    }
    return `${cleanLabel(eph.parentLabel, 'Buyer')} (ephemeral)`;
  }
  const smoke = CONFIG.smokeRun?.participants;
  if (smoke) {
    for (const [k, v] of Object.entries(smoke)) {
      if (v === address) {
        return k.charAt(0).toUpperCase() + k.slice(1).replace(/(\d+)$/, ' $1');
      }
    }
  }
  return null;
}

export function findSandboxRoleIdForAddress(address) {
  if (!address || state.walletMode !== 'sandbox' || !state.sandbox?.actors) return null;
  for (const role of SANDBOX_ROLES) {
    if (state.sandbox.actors[role.id]?.publicKey === address) {
      return role.id;
    }
  }
  const eph = findEphemeralWalletByAddress(address);
  if (eph?.ownerRoleId && state.sandbox.actors[eph.ownerRoleId]) {
    return eph.ownerRoleId;
  }
  const matchPk = eph?.ownerPublicKey || eph?.parentPublicKey;
  if (matchPk) {
    for (const role of SANDBOX_ROLES) {
      if (state.sandbox.actors[role.id]?.publicKey === matchPk) {
        return role.id;
      }
    }
  }
  return null;
}

export function getEphemeralForParentInStash(stashId, parentPublicKey) {
  if (!stashId || !parentPublicKey) return null;
  const direct = getEphemeralWallet(stashId, parentPublicKey);
  if (direct) return direct;
  const mpesaRecs = findMpesaEphemeralsForStash(stashId);
  return mpesaRecs.find((r) => r.ownerPublicKey === parentPublicKey) || null;
}

export function findBuyerLegForParent(stash, parentPublicKey) {
  if (!stash || !parentPublicKey) return null;
  const directLeg = stash.buyers.find((b) => b.buyer === parentPublicKey);
  if (directLeg) return directLeg;
  const eph = getEphemeralWallet(stash.id, parentPublicKey);
  if (eph) {
    const ephLeg = stash.buyers.find((b) => b.buyer === eph.publicKey);
    if (ephLeg) return ephLeg;
  }
  const mpesaRecs = findMpesaEphemeralsForStash(stash.id);
  for (const rec of mpesaRecs) {
    if (rec.ownerPublicKey === parentPublicKey) {
      const mpesaLeg = stash.buyers.find((b) => b.buyer === rec.publicKey);
      if (mpesaLeg) return mpesaLeg;
    }
  }
  return null;
}

export function findMpesaBuyerContextForStash(stash) {
  if (!stash) return { leg: null, ephemeral: null };
  const records = findMpesaEphemeralsForStash(stash.id);
  for (const rec of records) {
    const leg = stash.buyers.find((b) => b.buyer === rec.publicKey);
    if (leg) return { leg, ephemeral: rec };
  }
  const activeUnjoined = records.find((r) => r.status === 'active');
  return { leg: null, ephemeral: activeUnjoined || null };
}

export function resolveBuyerSigner(buyerAddress) {
  const eph = findEphemeralWalletByAddress(buyerAddress);
  if (eph && eph.status === 'active' && eph.secret) {
    const ephSigner = getEphemeralSigner(eph);
    if (ephSigner) {
      return {
        signer: ephSigner,
        ephemeral: eph,
        displayActor: eph.parentLabel || 'Buyer',
      };
    }
  }
  const active = getActiveSigner();
  return {
    signer: active,
    ephemeral: null,
    displayActor: active?.label || 'Buyer',
  };
}

export function listAllEphemeralRecords() {
  const map = loadEphemeralWallets();
  return Object.values(map)
    .filter((rec) => rec && rec.publicKey)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export function cacheStashSummary(s) {
  if (!s) return;
  state.stashSummaries[s.id] = {
    id: s.id,
    routeName: inferRouteName(s),
    status: s.status,
    buyersCount: s.buyers.length,
    maxBuyers: s.max_buyers,
    totalGoods: s.total_goods,
    riderBaseFee: s.rider_base_fee,
  };
}

/**
 * Returns claimable freight savings for a buyer leg once fees are finalized
 * (Locked / Completed / PartiallySettled), including when actual_delivery_fee rounds to 0.
 */
export function getUnclaimedSavings(stash, leg) {
  if (!stash || !leg) return 0n;
  const feesFinalized =
    stash.status === 'Locked' ||
    stash.status === 'Completed' ||
    stash.status === 'PartiallySettled';
  if (!feesFinalized || leg.savings_claimed) return 0n;
  return leg.delivery_deposit > leg.actual_delivery_fee
    ? leg.delivery_deposit - leg.actual_delivery_fee
    : 0n;
}

/**
 * Checks whether an ephemeral buyer wallet can safely be swept, merged, and have its
 * secret deleted without stranding on-chain escrow funds, savings, or refund claims.
 */
export function getEphemeralSweepEligibility(stash, buyerAddress) {
  if (!stash) {
    return { canSweep: true, reason: null, unclaimedSavings: 0n };
  }
  const leg = stash.buyers?.find((b) => b.buyer === buyerAddress);
  if (!leg) {
    // Ephemeral wallet was funded before join, or never entered this stash's escrow
    return { canSweep: true, reason: null, unclaimedSavings: 0n };
  }
  if (stash.status === 'Pooling') {
    return {
      canSweep: false,
      reason:
        'Cannot sweep yet: this stash is still pooling and your deposit is locked in escrow.',
      unclaimedSavings: 0n,
    };
  }
  const unclaimedSavings = getUnclaimedSavings(stash, leg);
  if (leg.refunded) {
    return { canSweep: true, reason: null, unclaimedSavings: 0n };
  }
  if (!leg.delivery_released) {
    return {
      canSweep: false,
      reason:
        'Cannot sweep yet: escrow is still active. Confirm delivery or claim a refund after the grace deadline first.',
      unclaimedSavings,
    };
  }
  if (unclaimedSavings > 0n) {
    return {
      canSweep: false,
      reason:
        'Cannot sweep yet: you still have unclaimed freight savings on this stash. Claim savings first.',
      unclaimedSavings,
    };
  }
  return { canSweep: true, reason: null, unclaimedSavings: 0n };
}
