import { CONFIG } from './config.js';
import { buildDefaultCreateForm } from './components/createStash.js';
import { inferRouteName } from './presets.js';
import {
  SANDBOX_ROLES,
  findEphemeralWalletByAddress,
  getEphemeralSigner,
  getEphemeralWallet,
  getFreighterSigner,
  getSandboxSigner,
  loadEphemeralWallets,
  loadSandbox,
} from './wallet.js';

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
  if (eph?.parentPublicKey) {
    for (const role of SANDBOX_ROLES) {
      if (state.sandbox.actors[role.id]?.publicKey === eph.parentPublicKey) {
        return role.id;
      }
    }
  }
  return null;
}

export function findBuyerLegForParent(stash, parentPublicKey) {
  if (!stash || !parentPublicKey) return null;
  const eph = getEphemeralWallet(stash.id, parentPublicKey);
  return (
    stash.buyers.find(
      (b) => b.buyer === parentPublicKey || (eph && b.buyer === eph.publicKey)
    ) || null
  );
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
