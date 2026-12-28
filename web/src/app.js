import {
  CONFIG,
  accountExplorerUrl,
  contractExplorerUrl,
  shortAddr,
  txExplorerUrl,
} from './config.js';
import {
  attestBuyerDelivery,
  attestBuyerDeliveryPasskey,
  attestOriginHandover,
  claimRefund,
  claimSavings,
  createEphemeralAccount,
  createStash,
  formatTusdc,
  getAccountXlmBalance,
  getPasskeyChallenge,
  getStash,
  getStashCount,
  getTokenBalance,
  joinAndFund,
  lockStash,
  mergeEphemeralAccount,
  mintTestUsdc,
  parseTusdc,
  quoteDeliveryDeposit,
  releaseBuyerDelivery,
  transferTestUsdc,
} from './soroban.js';
import {
  getStoredPasskey,
  isWebAuthnSupported,
  registerPasskey,
  signDeliveryChallenge,
} from './passkey.js';
import {
  CORRIDOR_PRESETS,
  classifyGeoPoint,
  friendlyScopeLabel,
  getSamplePinsForZone,
  inferRouteName,
  offsetMetersToCoords,
} from './presets.js';
import {
  buildDefaultCreateForm,
  readCreateFormValues,
} from './components/createStash.js';
import {
  computeRefundBreakdown,
  formatCountdownLabel,
  formatVerbCountdown,
  tickTimelineCountdowns,
} from './components/timelineBar.js';
import {
  SANDBOX_ROLES,
  appendSpendingEvent,
  clearEphemeralWalletsForParents,
  clearSandbox,
  clearSpendingHistory,
  connectFreighter,
  createEphemeralWalletRecord,
  findEphemeralWalletByAddress,
  getEphemeralSigner,
  getEphemeralWallet,
  getFreighterSigner,
  getSandboxSigner,
  loadEphemeralWallets,
  loadSandbox,
  loadSpendingHistory,
  markEphemeralWalletSwept,
  saveEphemeralWallet,
  saveSandbox,
  setupSandboxActors,
} from './wallet.js';

const MINT_AMOUNT_STROOPS = 1_000_000_000n; // $1,000 TUSDC (6 dec)
const BPS_DENOMINATOR = 10_000n;

// Map SVG projection constants (matches Hangr Field Pad 820x520 stage)
const MAP_W = 820;
const MAP_H = 520;
const MAP_ORIGIN_X = 92;
const MAP_ORIGIN_Y = 278;
const MAP_CX = 490;
const MAP_CY = 262;
const MAP_MAX_RX = 212;
const MAP_MAX_RY = 148;

// Smaller, finer Hangr-style isometric city buildings [x, y, w, d, h, blue?]
const ISO_BUILDINGS = [
  // Origin / Supplier district (left)
  [52, 206, 26, 16, 22, false],
  [84, 194, 30, 18, 30, false],
  [122, 214, 24, 15, 18, false],
  [60, 316, 28, 17, 24, false],
  [104, 336, 32, 18, 20, true],
  [148, 312, 26, 15, 28, false],
  [164, 170, 28, 16, 24, false],
  [198, 228, 24, 14, 18, false],
  [192, 366, 30, 18, 22, false],
  // Mid-corridor blocks
  [244, 140, 28, 16, 36, true],
  [276, 184, 32, 18, 22, false],
  [252, 324, 26, 16, 26, false],
  [298, 362, 34, 19, 20, false],
  [318, 118, 24, 14, 28, false],
  // Destination district (around hub)
  [368, 162, 30, 17, 32, false],
  [412, 128, 26, 15, 42, true],
  [456, 154, 34, 18, 24, false],
  [514, 126, 28, 16, 30, false],
  [564, 158, 30, 17, 22, false],
  [618, 134, 26, 16, 38, true],
  [664, 176, 30, 17, 24, false],
  [386, 284, 28, 16, 26, false],
  [434, 332, 32, 18, 22, false],
  [496, 318, 26, 15, 34, false],
  [548, 356, 30, 17, 20, false],
  [602, 294, 28, 16, 44, true],
  [648, 336, 32, 18, 24, false],
  [696, 264, 26, 15, 28, false],
  [358, 404, 28, 16, 18, false],
  [468, 412, 30, 17, 22, false],
  [586, 418, 28, 16, 20, false],
];

function renderIsoBuildingsSvg() {
  return ISO_BUILDINGS.map(([x, y, w, d, h, isBlue]) => {
    const dx = Math.round(d * 0.65);
    const dy = Math.round(d * 0.55);
    const skewY = Math.round(w * 0.16);
    const x1 = x;
    const y1 = y;
    const x2 = x + w;
    const y2 = y - skewY;
    const x3 = x + w + dx;
    const y3 = y - skewY + dy;
    const x4 = x + dx;
    const y4 = y + dy;
    const topFill = isBlue ? 'url(#abBlueTop)' : 'url(#abTop)';
    const leftFill = isBlue ? 'url(#abBlueLeft)' : 'url(#abLeft)';
    const rightFill = isBlue ? 'url(#abBlueRight)' : 'url(#abRight)';
    return `
      <polygon points="${x1},${y1} ${x2},${y2} ${x3},${y3} ${x4},${y4}" fill="${topFill}" />
      <polygon points="${x1},${y1} ${x4},${y4} ${x4},${y4 + h} ${x1},${y1 + h}" fill="${leftFill}" />
      <polygon points="${x4},${y4} ${x3},${y3} ${x3},${y3 + h} ${x4},${y4 + h}" fill="${rightFill}" />
    `;
  }).join('');
}

function formatDistanceKm(meters) {
  const km = meters / 1000;
  if (km >= 100) return `${Math.round(km)} km`;
  if (km >= 10) return `${km.toFixed(1)} km`;
  return `${km.toFixed(1)} km`;
}

const initialSandbox = loadSandbox();

const state = {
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

// =========================================================
// HELPERS
// =========================================================
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function friendlyStatus(status) {
  if (status === 'Pooling') return 'Pooling';
  if (status === 'Locked') return 'In Delivery';
  if (status === 'Completed') return 'Completed';
  if (status === 'PartiallySettled') return 'Partially Settled';
  if (status === 'Cancelled') return 'Cancelled';
  return status || 'Loading';
}

function getActiveSigner() {
  if (state.walletMode === 'sandbox') {
    if (!state.sandbox) return null;
    return getSandboxSigner(state.sandbox, state.sandbox.activeRole);
  }
  return getFreighterSigner(state.freighterAddress);
}

function getKnownLabel(address) {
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

function cleanLabel(raw, fallback) {
  if (!raw) return fallback;
  return raw.replace(/^Sandbox\s+/i, '').replace(/^Demo\s+/i, '');
}

function findSandboxRoleIdForAddress(address) {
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

function findBuyerLegForParent(stash, parentPublicKey) {
  if (!stash || !parentPublicKey) return null;
  const eph = getEphemeralWallet(stash.id, parentPublicKey);
  return (
    stash.buyers.find(
      (b) => b.buyer === parentPublicKey || (eph && b.buyer === eph.publicKey)
    ) || null
  );
}

function resolveBuyerSigner(buyerAddress) {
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

function pushTxLog(entry) {
  state.txLog.unshift({
    id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    ...entry,
  });
  if (state.txLog.length > 20) state.txLog.length = 20;
  render();
}

function cacheStashSummary(s) {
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

// =========================================================
// SOROBAN DATA LOADING & ACTIONS
// =========================================================
async function prefetchOtherSummaries(count, skipId) {
  const ids = [];
  for (let i = count; i >= Math.max(1, count - 12); i--) {
    if (i !== skipId && !state.stashSummaries[i]) ids.push(i);
  }
  if (!ids.length) return;
  await Promise.all(
    ids.map(async (id) => {
      try {
        const s = await getStash(id);
        cacheStashSummary(s);
      } catch {
        // ignore individual read failures
      }
    })
  );
  render();
}

async function refreshActiveBalance() {
  const signer = getActiveSigner();
  if (!signer?.publicKey) {
    state.activeBalance = null;
    render();
    return;
  }
  try {
    state.activeBalance = await getTokenBalance(signer.publicKey);
  } catch {
    state.activeBalance = null;
  }
  render();
  if (state.activeTab === 'wallets') {
    refreshWalletBalances();
  }
}

function formatXlm(xlmStr) {
  if (xlmStr === null || xlmStr === undefined) return '—';
  const n = Number(xlmStr);
  if (!Number.isFinite(n)) return '—';
  if (n === 0) return '0.00';
  if (n < 1) return n.toFixed(4);
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function listAllEphemeralRecords() {
  const map = loadEphemeralWallets();
  return Object.values(map)
    .filter((rec) => rec && rec.publicKey)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

async function refreshWalletBalances() {
  const signer = getActiveSigner();
  const ephemerals = listAllEphemeralRecords();
  const addresses = new Set();
  if (signer?.publicKey) addresses.add(signer.publicKey);
  for (const eph of ephemerals) {
    if (eph.publicKey) addresses.add(eph.publicKey);
  }
  if (addresses.size === 0) {
    state.walletBalances.loading = false;
    render();
    return;
  }

  state.walletBalances.loading = true;
  render();

  try {
    const entries = await Promise.all(
      Array.from(addresses).map(async (addr) => {
        const [tusdc, xlmInfo] = await Promise.all([
          getTokenBalance(addr).catch(() => null),
          getAccountXlmBalance(addr),
        ]);
        return [
          addr,
          {
            tusdc,
            xlm: xlmInfo.xlm,
            exists: xlmInfo.exists,
            numSponsored: xlmInfo.numSponsored,
            numSponsoring: xlmInfo.numSponsoring,
          },
        ];
      })
    );

    const nextMap = { ...state.walletBalances.byAddress };
    for (const [addr, info] of entries) {
      nextMap[addr] = info;
    }
    state.walletBalances.byAddress = nextMap;
    state.walletBalances.lastUpdated = Date.now();

    if (signer?.publicKey && nextMap[signer.publicKey]?.tusdc !== null && nextMap[signer.publicKey]?.tusdc !== undefined) {
      state.activeBalance = nextMap[signer.publicKey].tusdc;
    }
  } finally {
    state.walletBalances.loading = false;
    render();
  }
}

async function loadStashData(stashId = state.selectedStashId) {
  state.loadingStash = true;
  state.error = null;
  render();
  try {
    const [count, contractBal] = await Promise.all([
      getStashCount(),
      getTokenBalance(CONFIG.stashContractId),
    ]);
    state.stashCount = count;
    state.contractBalance = contractBal;

    if (count > 0) {
      const targetId = Math.min(Math.max(1, stashId), count);
      state.selectedStashId = targetId;
      state.stash = await getStash(targetId);
      cacheStashSummary(state.stash);

      const corePin = getSamplePinsForZone(state.stash.to_zone)[0];
      state.geo = {
        lat_e6: corePin.lat_e6,
        lon_e6: corePin.lon_e6,
        quoteLoading: false,
        quoteStroops: null,
        quoteError: null,
      };
      prefetchOtherSummaries(count, targetId);
    } else {
      state.stash = null;
    }
  } catch (err) {
    state.error = `Could not load Stash: ${err.message || err}`;
  } finally {
    state.loadingStash = false;
    render();
    if (state.stash?.status === 'Pooling') {
      fetchLiveGeoQuote(state.geo.lat_e6, state.geo.lon_e6);
    }
  }
}

async function fetchLiveGeoQuote(latE6, lonE6) {
  if (!state.stash || state.stash.status !== 'Pooling') return;
  const seq = ++state.geoQuoteSeq;
  state.geo.quoteLoading = true;
  state.geo.quoteError = null;
  render();
  try {
    const stroops = await quoteDeliveryDeposit(state.stash.id, latE6, lonE6);
    if (seq !== state.geoQuoteSeq) return;
    state.geo.quoteStroops = stroops;
    state.geo.quoteError = null;
  } catch (err) {
    if (seq !== state.geoQuoteSeq) return;
    state.geo.quoteStroops = null;
    state.geo.quoteError = err.message || String(err);
  } finally {
    if (seq === state.geoQuoteSeq) {
      state.geo.quoteLoading = false;
      render();
    }
  }
}

function handleGeoPick(latE6, lonE6) {
  state.geo.lat_e6 = latE6;
  state.geo.lon_e6 = lonE6;
  state.geo.quoteStroops = null;
  state.geo.quoteError = null;
  render();
  if (state.stash?.status === 'Pooling') {
    fetchLiveGeoQuote(latE6, lonE6);
  }
}

async function handleSetupSandbox() {
  state.error = null;
  state.notice = 'Preparing 6 demo accounts (0/6)…';
  state.busyLabel = 'Setting up demo accounts…';
  render();
  try {
    state.sandbox = await setupSandboxActors((done, total, label) => {
      state.notice = `Preparing demo accounts (${done}/${total}) — ${label} ready`;
      render();
    });
    state.createForm.supplier = state.sandbox.actors.supplier.publicKey;
    state.createForm.rider = state.sandbox.actors.rider.publicKey;
    state.createForm.distributor = state.sandbox.actors.distributor.publicKey;
    state.notice = 'Demo accounts ready. Switch roles or add $1,000 TUSDC from the top-right account menu.';
    state.showAccountMenu = true;
    await refreshActiveBalance();
  } catch (err) {
    state.error = err.message || String(err);
    state.notice = null;
  } finally {
    state.busyLabel = null;
    render();
  }
}

function handleResetSandbox() {
  if (state.sandbox?.actors) {
    const parentKeys = Object.values(state.sandbox.actors)
      .map((a) => a?.publicKey)
      .filter(Boolean);
    clearEphemeralWalletsForParents(parentKeys);
  }
  clearSandbox();
  state.sandbox = null;
  state.activeBalance = null;
  state.createForm = buildDefaultCreateForm(state.createForm.presetId, null);
  state.showAccountMenu = false;
  state.notice = 'Demo accounts cleared.';
  render();
}

async function handleConnectFreighter() {
  state.error = null;
  state.busyLabel = 'Connecting Varial…';
  render();
  try {
    state.freighterAddress = await connectFreighter();
    state.notice = `Connected Varial (${shortAddr(state.freighterAddress)})`;
    await refreshActiveBalance();
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleMintTusdc() {
  const signer = getActiveSigner();
  if (!signer) {
    state.error = 'Set up demo accounts or connect Varial (Freighter) first.';
    render();
    return;
  }
  state.error = null;
  state.busyLabel = 'Minting $1,000 TUSDC…';
  render();
  try {
    const res = await mintTestUsdc(signer.publicKey, MINT_AMOUNT_STROOPS, signer);
    pushTxLog({ action: 'Minted $1,000 TUSDC', actor: signer.label, status: 'SUCCESS', hash: res.hash });
    appendSpendingEvent({
      walletType: 'non-custodial',
      direction: 'in',
      asset: 'TUSDC',
      amountDisplay: '+$1,000.00',
      label: 'Testnet faucet mint',
      actor: signer.label,
      address: signer.publicKey,
      parentPublicKey: signer.publicKey,
      hash: res.hash,
    });
    state.notice = `Added $1,000.00 TUSDC to ${cleanLabel(signer.label, 'account')}.`;
    await refreshActiveBalance();
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleCreateStashSubmit(formValues) {
  const signer = getActiveSigner();
  if (!signer) {
    state.error = 'Set up demo accounts or connect Varial (Freighter) first.';
    render();
    return;
  }
  state.createForm = formValues;
  state.error = null;
  state.notice = null;
  state.busyLabel = 'Creating Stash…';
  render();
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const poolingOffset = Math.max(30, Number(formValues.pooling_offset_sec));
    const deliveryOffset = Math.max(poolingOffset + 30, Number(formValues.delivery_offset_sec));
    const graceOffset = Math.max(deliveryOffset, Number(formValues.grace_offset_sec));

    const toLatE6 = Math.round(Number(formValues.to_lat) * 1e6);
    const toLonE6 = Math.round(Number(formValues.to_lon) * 1e6);
    const fromLatE6 = Math.round(Number(formValues.from_lat) * 1e6);
    const fromLonE6 = Math.round(Number(formValues.from_lon) * 1e6);

    const params = {
      scope: formValues.scope,
      token: CONFIG.tokenContractId,
      from_zone: {
        lat_e6: fromLatE6,
        lon_e6: fromLonE6,
        core_radius_m: Number(formValues.from_core_m),
        outer_radius_m: Number(formValues.from_outer_m),
        outer_fee_bps: Number(formValues.outer_fee_bps),
      },
      to_zone: {
        lat_e6: toLatE6,
        lon_e6: toLonE6,
        core_radius_m: Number(formValues.to_core_m),
        outer_radius_m: Number(formValues.to_outer_m),
        outer_fee_bps: Number(formValues.outer_fee_bps),
      },
      supplier: formValues.supplier,
      rider: formValues.rider,
      distributor: formValues.distributor,
      distributor_bps: Number(formValues.distributor_bps),
      rider_base_fee: parseTusdc(formValues.rider_base_fee_tusdc),
      max_buyers: Number(formValues.max_buyers),
      pooling_deadline: nowSec + poolingOffset,
      delivery_deadline: nowSec + deliveryOffset,
      grace_deadline: nowSec + graceOffset,
    };

    const res = await createStash(params, signer);
    pushTxLog({ action: `Created Stash #${res.stashId}`, actor: signer.label, status: 'SUCCESS', hash: res.hash });
    state.activeTab = 'chat';
    state.notice = `Stash #${res.stashId} is open. Click anywhere on the map to pick a drop-off spot and join.`;
    await loadStashData(res.stashId);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleJoinStashSubmit() {
  const parentSigner = getActiveSigner();
  if (!parentSigner || !state.stash) {
    state.error = 'Set up demo accounts or connect Varial (Freighter) first.';
    render();
    return;
  }
  state.error = null;
  state.notice = null;

  let goodsAmount;
  try {
    goodsAmount = parseTusdc(state.joinForm.goodsAmountTusdc);
    if (goodsAmount <= 0n) throw new Error('Order amount must be greater than $0.');
  } catch (err) {
    state.error = err.message || String(err);
    render();
    return;
  }

  const useEphemeral = Boolean(state.joinForm.useEphemeralWallet);
  let buyerSigner = parentSigner;
  let buyerAddress = parentSigner.publicKey;
  let ephemeralRecord = null;

  try {
    if (useEphemeral) {
      const quotedDeposit =
        state.geo.quoteStroops !== null
          ? state.geo.quoteStroops
          : await quoteDeliveryDeposit(state.stash.id, state.geo.lat_e6, state.geo.lon_e6);
      const totalDeposit = goodsAmount + quotedDeposit;

      const existing = getEphemeralWallet(state.stash.id, parentSigner.publicKey);
      if (existing && existing.status === 'active' && existing.secret) {
        ephemeralRecord = existing;
        const currentBal = await getTokenBalance(ephemeralRecord.publicKey);
        if (currentBal < totalDeposit) {
          const shortfall = totalDeposit - currentBal;
          state.busyLabel = 'Funding ephemeral wallet…';
          render();
          const fundRes = await transferTestUsdc(
            parentSigner.publicKey,
            ephemeralRecord.publicKey,
            shortfall,
            parentSigner
          );
          ephemeralRecord.fundTx = fundRes.hash;
          saveEphemeralWallet(ephemeralRecord);
          pushTxLog({
            action: `Topped up ephemeral wallet (+$${formatTusdc(shortfall)} TUSDC)`,
            actor: parentSigner.label,
            status: 'SUCCESS',
            hash: fundRes.hash,
          });
          appendSpendingEvent({
            walletType: 'non-custodial',
            direction: 'transfer',
            asset: 'TUSDC',
            amountDisplay: `⇄ $${formatTusdc(shortfall)}`,
            label: 'Topped up ephemeral wallet',
            actor: parentSigner.label,
            address: parentSigner.publicKey,
            parentPublicKey: parentSigner.publicKey,
            stashId: state.stash.id,
            hash: fundRes.hash,
          });
        }
      } else {
        ephemeralRecord = createEphemeralWalletRecord(
          state.stash.id,
          parentSigner.publicKey,
          parentSigner.label
        );
        const ephSignerForSponsor = getEphemeralSigner(ephemeralRecord);
        state.busyLabel = 'Creating sponsored ephemeral wallet (1/3)…';
        render();
        const createRes = await createEphemeralAccount(
          ephemeralRecord.publicKey,
          '0.5',
          parentSigner,
          ephSignerForSponsor
        );
        ephemeralRecord.createTx = createRes.hash;
        saveEphemeralWallet(ephemeralRecord);
        pushTxLog({
          action: `Created sponsored ephemeral wallet ${shortAddr(ephemeralRecord.publicKey)} (0.5 XLM fees + sponsored reserve)`,
          actor: parentSigner.label,
          status: 'SUCCESS',
          hash: createRes.hash,
        });
        appendSpendingEvent({
          walletType: 'non-custodial',
          direction: 'transfer',
          asset: 'XLM',
          amountDisplay: '⇄ 0.50 XLM',
          label: 'Funded ephemeral fees + sponsored reserve',
          actor: parentSigner.label,
          address: ephemeralRecord.publicKey,
          parentPublicKey: parentSigner.publicKey,
          stashId: state.stash.id,
          hash: createRes.hash,
        });

        state.busyLabel = 'Funding ephemeral wallet (2/3)…';
        render();
        const fundRes = await transferTestUsdc(
          parentSigner.publicKey,
          ephemeralRecord.publicKey,
          totalDeposit,
          parentSigner
        );
        ephemeralRecord.fundTx = fundRes.hash;
        saveEphemeralWallet(ephemeralRecord);
        pushTxLog({
          action: `Funded ephemeral wallet ($${formatTusdc(totalDeposit)} TUSDC)`,
          actor: parentSigner.label,
          status: 'SUCCESS',
          hash: fundRes.hash,
        });
        appendSpendingEvent({
          walletType: 'non-custodial',
          direction: 'transfer',
          asset: 'TUSDC',
          amountDisplay: `⇄ $${formatTusdc(totalDeposit)}`,
          label: 'Funded ephemeral wallet',
          actor: parentSigner.label,
          address: ephemeralRecord.publicKey,
          parentPublicKey: parentSigner.publicKey,
          stashId: state.stash.id,
          hash: fundRes.hash,
        });
      }

      buyerSigner = getEphemeralSigner(ephemeralRecord);
      buyerAddress = ephemeralRecord.publicKey;
    }

    let passkeyPkBytes = null;
    if (state.joinForm.registerPasskey) {
      state.busyLabel = 'Waiting for Passkey…';
      render();
      const pk = await registerPasskey({
        stashId: state.stash.id,
        buyerAddress,
        displayName: parentSigner.label,
      });
      passkeyPkBytes = pk.pubkey65Bytes;
    }

    state.busyLabel = useEphemeral ? 'Joining Stash via ephemeral wallet (3/3)…' : 'Joining Stash…';
    render();
    const res = await joinAndFund(
      {
        stashId: state.stash.id,
        buyer: buyerAddress,
        latE6: state.geo.lat_e6,
        lonE6: state.geo.lon_e6,
        goodsAmount,
        passkeyPkBytes,
      },
      buyerSigner
    );
    const joinDepositEst = goodsAmount + (state.geo.quoteStroops ?? 0n);
    pushTxLog({
      action: `Joined Stash #${state.stash.id}${useEphemeral ? ` via ephemeral ${shortAddr(buyerAddress)}` : ''}${passkeyPkBytes ? ' (+Passkey)' : ''}`,
      actor: parentSigner.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    appendSpendingEvent({
      walletType: useEphemeral ? 'ephemeral' : 'non-custodial',
      direction: 'out',
      asset: 'TUSDC',
      amountDisplay: `-$${formatTusdc(joinDepositEst)}`,
      label: `Escrow deposit (goods + freight)`,
      actor: parentSigner.label,
      address: buyerAddress,
      parentPublicKey: parentSigner.publicKey,
      stashId: state.stash.id,
      hash: res.hash,
    });
    const ephNote = useEphemeral
      ? ` Ephemeral wallet ${shortAddr(buyerAddress)} will auto-sign and merge back when settled.`
      : '';
    state.notice =
      res.status === 'Locked'
        ? `${cleanLabel(parentSigner.label, 'Buyer')} joined — Stash auto-locked! Savings are ready to claim.${ephNote}`
        : `${cleanLabel(parentSigner.label, 'Buyer')} joined Stash #${state.stash.id}.${ephNote}`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function sweepAndMergeEphemeral(ephemeralRecord) {
  if (!ephemeralRecord || ephemeralRecord.status !== 'active' || !ephemeralRecord.secret) {
    return null;
  }
  const ephSigner = getEphemeralSigner(ephemeralRecord);
  if (!ephSigner) return null;

  let sweepTx = null;
  let sweptTusdc = 0n;
  const bal = await getTokenBalance(ephemeralRecord.publicKey);
  if (bal > 0n) {
    state.busyLabel = `Sweeping $${formatTusdc(bal)} TUSDC to main wallet…`;
    render();
    const sweepRes = await transferTestUsdc(
      ephemeralRecord.publicKey,
      ephemeralRecord.parentPublicKey,
      bal,
      ephSigner
    );
    sweepTx = sweepRes.hash;
    sweptTusdc = bal;
    pushTxLog({
      action: `Swept $${formatTusdc(bal)} TUSDC from ephemeral wallet`,
      actor: ephemeralRecord.parentLabel,
      status: 'SUCCESS',
      hash: sweepTx,
    });
    appendSpendingEvent({
      walletType: 'ephemeral',
      direction: 'transfer',
      asset: 'TUSDC',
      amountDisplay: `⇄ $${formatTusdc(bal)}`,
      label: 'Swept back to non-custodial',
      actor: ephemeralRecord.parentLabel,
      address: ephemeralRecord.publicKey,
      parentPublicKey: ephemeralRecord.parentPublicKey,
      stashId: ephemeralRecord.stashId,
      hash: sweepTx,
    });
  }

  state.busyLabel = 'Merging & closing ephemeral wallet…';
  render();
  const mergeRes = await mergeEphemeralAccount(ephemeralRecord.parentPublicKey, ephSigner);
  markEphemeralWalletSwept(ephemeralRecord.stashId, ephemeralRecord.parentPublicKey, {
    sweepTx,
    mergeTx: mergeRes.hash,
    sweptTusdc: sweptTusdc.toString(),
  });
  pushTxLog({
    action: `Merged & closed ephemeral wallet ${shortAddr(ephemeralRecord.publicKey)} (XLM reclaimed)`,
    actor: ephemeralRecord.parentLabel,
    status: 'SUCCESS',
    hash: mergeRes.hash,
  });
  appendSpendingEvent({
    walletType: 'non-custodial',
    direction: 'in',
    asset: 'XLM',
    amountDisplay: '+XLM reclaimed',
    label: 'Merged & closed ephemeral wallet',
    actor: ephemeralRecord.parentLabel,
    address: ephemeralRecord.publicKey,
    parentPublicKey: ephemeralRecord.parentPublicKey,
    stashId: ephemeralRecord.stashId,
    hash: mergeRes.hash,
  });
  return { sweepTx, mergeTx: mergeRes.hash, sweptTusdc };
}

async function maybeAutoSweepEphemeral(stashId, buyerAddress) {
  const eph = findEphemeralWalletByAddress(buyerAddress);
  if (!eph || eph.status !== 'active' || !eph.secret) return null;
  const fresh = await getStash(stashId);
  const leg = fresh?.buyers?.find((b) => b.buyer === buyerAddress);
  if (!leg) return null;

  const unclaimedSavings =
    !leg.savings_claimed &&
    leg.actual_delivery_fee > 0n &&
    leg.delivery_deposit > leg.actual_delivery_fee
      ? leg.delivery_deposit - leg.actual_delivery_fee
      : 0n;

  const isTerminal = (leg.delivery_released && unclaimedSavings === 0n) || leg.refunded;
  if (!isTerminal) return null;
  return sweepAndMergeEphemeral(eph);
}

async function handleManualSweepEphemeral(stashId) {
  const activeSigner = getActiveSigner();
  if (!activeSigner) return;
  const eph = getEphemeralWallet(stashId, activeSigner.publicKey);
  if (!eph || eph.status !== 'active') return;
  state.error = null;
  try {
    const res = await sweepAndMergeEphemeral(eph);
    if (res) {
      state.notice = `Ephemeral wallet ${shortAddr(eph.publicKey)} swept${res.sweptTusdc > 0n ? ` ($${formatTusdc(res.sweptTusdc)} TUSDC)` : ''} & merged back to your main wallet.`;
    }
    await Promise.all([loadStashData(stashId), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleLockStash() {
  const signer = getActiveSigner();
  if (!signer || !state.stash) return;
  state.error = null;
  state.busyLabel = 'Locking Stash…';
  render();
  try {
    const res = await lockStash(state.stash.id, signer);
    pushTxLog({ action: `Locked Stash #${state.stash.id}`, actor: signer.label, status: 'SUCCESS', hash: res.hash });
    state.notice = `Stash #${state.stash.id} is now ${friendlyStatus(res.status)}.`;
    await loadStashData(state.stash.id);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleClaimSavings(buyerAddress) {
  const { signer, ephemeral, displayActor } = resolveBuyerSigner(buyerAddress);
  if (!signer || !state.stash) return;
  state.error = null;
  state.busyLabel = ephemeral ? 'Claiming savings (auto-signing)…' : 'Claiming savings…';
  render();
  try {
    const res = await claimSavings(state.stash.id, buyerAddress, signer);
    pushTxLog({
      action: `Claimed $${formatTusdc(res.refundedStroops)} savings`,
      actor: displayActor,
      status: 'SUCCESS',
      hash: res.hash,
    });
    appendSpendingEvent({
      walletType: ephemeral ? 'ephemeral' : 'non-custodial',
      direction: 'in',
      asset: 'TUSDC',
      amountDisplay: `+$${formatTusdc(res.refundedStroops)}`,
      label: 'Freight savings refunded',
      actor: displayActor,
      address: buyerAddress,
      parentPublicKey: ephemeral ? ephemeral.parentPublicKey : buyerAddress,
      stashId: state.stash.id,
      hash: res.hash,
    });
    let sweepNote = '';
    if (ephemeral) {
      const swept = await maybeAutoSweepEphemeral(state.stash.id, buyerAddress);
      if (swept) {
        sweepNote = ` Ephemeral wallet swept & merged back to your main wallet.`;
      }
    }
    state.notice = `Refunded $${formatTusdc(res.refundedStroops)} TUSDC in delivery savings.${sweepNote}`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleAttestOriginHandover() {
  const signer = getActiveSigner();
  if (!signer || !state.stash) return;
  state.error = null;
  state.busyLabel = 'Confirming pickup…';
  render();
  try {
    const res = await attestOriginHandover(state.stash.id, signer);
    pushTxLog({ action: `Confirmed pickup (#${state.stash.id})`, actor: signer.label, status: 'SUCCESS', hash: res.hash });
    state.notice = 'Pickup confirmed (no funds released). Buyers can now confirm delivery to release goods & freight.';
    await loadStashData(state.stash.id);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleAttestBuyerDelivery(buyerAddress) {
  const { signer, ephemeral, displayActor } = resolveBuyerSigner(buyerAddress);
  if (!signer || !state.stash) return;
  state.error = null;
  state.busyLabel = ephemeral
    ? 'Confirming delivery (auto-signing)…'
    : 'Confirming delivery & releasing funds…';
  render();
  try {
    const res = await attestBuyerDelivery(state.stash.id, buyerAddress, signer);
    pushTxLog({
      action: `Confirmed delivery & released $${formatTusdc(res.releasedStroops)} (goods + freight, #${state.stash.id})`,
      actor: displayActor,
      status: 'SUCCESS',
      hash: res.hash,
    });
    appendSpendingEvent({
      walletType: ephemeral ? 'ephemeral' : 'non-custodial',
      direction: 'out',
      asset: 'TUSDC',
      amountDisplay: `$${formatTusdc(res.releasedStroops)}`,
      label: 'Delivery confirmed · escrow settled',
      actor: displayActor,
      address: buyerAddress,
      parentPublicKey: ephemeral ? ephemeral.parentPublicKey : buyerAddress,
      stashId: state.stash.id,
      hash: res.hash,
    });
    let sweepNote = '';
    if (ephemeral) {
      const swept = await maybeAutoSweepEphemeral(state.stash.id, buyerAddress);
      if (swept) {
        sweepNote = ` Ephemeral wallet swept & merged back to your main wallet.`;
      }
    }
    state.notice = `Delivery confirmed & $${formatTusdc(res.releasedStroops)} TUSDC automatically released to Supplier, Rider & Distributor.${sweepNote}`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleAttestBuyerDeliveryPasskey(buyerAddress) {
  const { signer: resolvedSigner, ephemeral, displayActor } = resolveBuyerSigner(buyerAddress);
  const signer = resolvedSigner || getActiveSigner();
  if (!signer || !state.stash) return;
  const stored = getStoredPasskey(state.stash.id, buyerAddress);
  if (!stored?.credentialId) {
    state.error = 'No local passkey stored in this browser for this account.';
    render();
    return;
  }
  state.error = null;
  state.busyLabel = 'Waiting for Passkey…';
  render();
  try {
    const nonce = BigInt(Date.now());
    const challenge32 = await getPasskeyChallenge(state.stash.id, buyerAddress, nonce);
    const { authenticatorData, clientDataJson, signature64 } = await signDeliveryChallenge(
      stored.credentialId,
      challenge32
    );
    state.busyLabel = 'Verifying secp256r1 & releasing funds…';
    render();
    const res = await attestBuyerDeliveryPasskey(
      {
        stashId: state.stash.id,
        buyer: buyerAddress,
        nonce,
        authenticatorData,
        clientDataJson,
        signature64,
      },
      signer
    );
    pushTxLog({
      action: `Passkey verified & released $${formatTusdc(res.releasedStroops)} (goods + freight, #${state.stash.id})`,
      actor: displayActor || signer.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    appendSpendingEvent({
      walletType: ephemeral ? 'ephemeral' : 'non-custodial',
      direction: 'out',
      asset: 'TUSDC',
      amountDisplay: `$${formatTusdc(res.releasedStroops)}`,
      label: 'Passkey delivery · escrow settled',
      actor: displayActor || signer.label,
      address: buyerAddress,
      parentPublicKey: ephemeral ? ephemeral.parentPublicKey : buyerAddress,
      stashId: state.stash.id,
      hash: res.hash,
    });
    let sweepNote = '';
    if (ephemeral) {
      const swept = await maybeAutoSweepEphemeral(state.stash.id, buyerAddress);
      if (swept) {
        sweepNote = ` Ephemeral wallet swept & merged back to main wallet.`;
      }
    }
    state.notice = `Delivery verified via WebAuthn P-256 passkey & $${formatTusdc(res.releasedStroops)} TUSDC automatically released to Supplier, Rider & Distributor!${sweepNote}`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleReleaseBuyerDelivery(buyerAddress) {
  const signer = getActiveSigner();
  if (!signer || !state.stash) return;
  state.error = null;
  state.busyLabel = 'Releasing delivery payout…';
  render();
  try {
    const res = await releaseBuyerDelivery(state.stash.id, buyerAddress, signer);
    pushTxLog({
      action: `Released $${formatTusdc(res.releasedStroops)} (goods + freight)`,
      actor: signer.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    state.notice = `Paid $${formatTusdc(res.releasedStroops)} TUSDC to Supplier, Rider & Distributor.`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleClaimRefund(buyerAddress) {
  const { signer, ephemeral, displayActor } = resolveBuyerSigner(buyerAddress);
  if (!signer || !state.stash) return;
  state.error = null;
  state.busyLabel = ephemeral ? 'Claiming refund (auto-signing)…' : 'Claiming refund…';
  render();
  try {
    const res = await claimRefund(state.stash.id, buyerAddress, signer);
    pushTxLog({
      action: `Claimed $${formatTusdc(res.refundedStroops)} refund`,
      actor: displayActor,
      status: 'SUCCESS',
      hash: res.hash,
    });
    appendSpendingEvent({
      walletType: ephemeral ? 'ephemeral' : 'non-custodial',
      direction: 'in',
      asset: 'TUSDC',
      amountDisplay: `+$${formatTusdc(res.refundedStroops)}`,
      label: 'Stash refund claimed',
      actor: displayActor,
      address: buyerAddress,
      parentPublicKey: ephemeral ? ephemeral.parentPublicKey : buyerAddress,
      stashId: state.stash.id,
      hash: res.hash,
    });
    let sweepNote = '';
    if (ephemeral) {
      const swept = await maybeAutoSweepEphemeral(state.stash.id, buyerAddress);
      if (swept) {
        sweepNote = ` Ephemeral wallet swept & merged back to your main wallet.`;
      }
    }
    state.notice = `Refunded $${formatTusdc(res.refundedStroops)} TUSDC.${sweepNote}`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    render();
  }
}

// =========================================================
// RENDER 1: HEADER
// =========================================================
function renderHeader(activeSigner) {
  const options = [];
  for (let i = state.stashCount; i >= 1; i--) {
    const sum = state.stashSummaries[i];
    const label = sum
      ? `#${i} · ${sum.routeName} (${friendlyStatus(sum.status)})`
      : `Stash #${i}`;
    options.push(
      `<option value="${i}" ${i === state.selectedStashId ? 'selected' : ''}>${escapeHtml(label)}</option>`
    );
  }

  const acctLabel = activeSigner
    ? cleanLabel(activeSigner.label, shortAddr(activeSigner.publicKey))
    : 'Connect / Demo';

  const balHtml =
    activeSigner && state.activeBalance !== null
      ? `<span class="hdr-balance">$${formatTusdc(state.activeBalance)}</span>`
      : '';

  const popoverHtml = state.showAccountMenu ? renderAccountPopover(activeSigner) : '';

  return `
    <header class="app-header">
      <div class="hdr-left">
        <a href="./index.html" class="hdr-brand" title="Back to Hangr Stash Protocol">
          <span class="hdr-brand-word">Hangr</span>
          <span class="hdr-divider" aria-hidden="true"></span>
          <span class="hdr-tag">STASH PROTOCOL</span>
        </a>

        <div class="hdr-stash-picker">
          ${
            state.stashCount > 0
              ? `<select id="hdr-stash-select" class="hdr-select" aria-label="Select Stash">${options.join('')}</select>`
              : `<span class="mono" style="font-size:12px;color:var(--fp-muted);">No stashes yet</span>`
          }
          <button type="button" class="hdr-btn" id="btn-open-create" ${state.busyLabel ? 'disabled' : ''}>
            + New
          </button>
        </div>
      </div>

      <div class="hdr-right">
        <span class="mono" style="font-size:11px;color:var(--fp-muted);display:inline-flex;align-items:center;gap:6px;">
          <span class="hdr-live-dot"></span>Testnet
        </span>
        <button type="button" class="hdr-btn" id="btn-account-toggle">
          <span>${escapeHtml(acctLabel)}</span>
          ${balHtml}
        </button>
        ${popoverHtml}
      </div>
    </header>
  `;
}

function renderAccountPopover(activeSigner) {
  const isSandbox = state.walletMode === 'sandbox';
  const busy = Boolean(state.busyLabel);

  let bodyHtml = '';
  if (isSandbox) {
    if (!state.sandbox) {
      bodyHtml = `
        <div style="font-size:12px;color:var(--fp-muted);">
          Create 6 pre-funded Stellar Testnet accounts (Buyers 1–3, Supplier, Rider, Distributor) to test every contract flow.
        </div>
        <button type="button" class="hdr-btn hdr-btn-primary" id="btn-setup-sandbox" ${busy ? 'disabled' : ''}>
          ${busy ? escapeHtml(state.busyLabel) : 'Setup 6 Demo Accounts'}
        </button>
      `;
    } else {
      const rolesHtml = SANDBOX_ROLES.map((r) => {
        const active = state.sandbox.activeRole === r.id ? 'is-active' : '';
        return `
          <button type="button" class="pop-role-btn ${active}" data-switch-role="${r.id}" ${busy ? 'disabled' : ''}>
            ${escapeHtml(r.label)}
          </button>
        `;
      }).join('');

      bodyHtml = `
        <div class="pop-roles">${rolesHtml}</div>
        <div class="pop-actions">
          <button type="button" class="hdr-btn hdr-btn-primary" id="btn-mint-tusdc" ${busy ? 'disabled' : ''}>
            +$1,000 TUSDC
          </button>
          <button type="button" class="hdr-btn" id="btn-reset-sandbox" ${busy ? 'disabled' : ''}>
            Reset
          </button>
        </div>
      `;
    }
  } else {
    bodyHtml = `
      <div style="font-size:12px;color:var(--fp-muted);">
        ${
          state.freighterAddress
            ? `Connected: <span class="mono">${escapeHtml(shortAddr(state.freighterAddress))}</span>`
            : 'Connect your Varial (Freighter) browser wallet on Stellar Testnet.'
        }
      </div>
      <div class="pop-actions">
        <button type="button" class="hdr-btn hdr-btn-primary" id="btn-connect-freighter" ${busy ? 'disabled' : ''}>
          ${state.freighterAddress ? 'Reconnect Varial' : 'Connect Varial'}
        </button>
        ${
          state.freighterAddress
            ? `<button type="button" class="hdr-btn" id="btn-mint-tusdc" ${busy ? 'disabled' : ''}>+$1,000 TUSDC</button>`
            : ''
        }
      </div>
    `;
  }

  return `
    <div class="account-popover" id="account-popover">
      <div class="pop-head">
        <span>${activeSigner ? escapeHtml(shortAddr(activeSigner.publicKey)) : 'No active signer'}</span>
        <a href="${contractExplorerUrl(CONFIG.stashContractId)}" target="_blank" rel="noreferrer" class="hc-link">
          Contract ↗
        </a>
      </div>
      <div class="pop-tabs">
        <button type="button" class="pop-tab ${isSandbox ? 'is-active' : ''}" data-wallet-mode="sandbox">Demo Roles</button>
        <button type="button" class="pop-tab ${!isSandbox ? 'is-active' : ''}" data-wallet-mode="freighter">Varial</button>
      </div>
      ${bodyHtml}
    </div>
  `;
}

// =========================================================
// RENDER 2: HANGR FIELD PAD INTERACTIVE MAP
// =========================================================
function renderMapColumn() {
  const stash = state.stash;
  const fromZone = stash?.from_zone || CORRIDOR_PRESETS[0].from_zone;
  const zone = stash?.to_zone || CORRIDOR_PRESETS[0].to_zone;
  const corridorDistM = classifyGeoPoint(fromZone, zone.lat_e6, zone.lon_e6).distanceM;
  const corridorDistLabel = formatDistanceKm(corridorDistM);
  const maxMeters = Math.max(zone.outer_radius_m * 1.38, 1000);
  const scaleX = MAP_MAX_RX / maxMeters;
  const scaleY = MAP_MAX_RY / maxMeters;

  const coreRx = Math.max(24, zone.core_radius_m * scaleX);
  const coreRy = Math.max(16, zone.core_radius_m * scaleY);
  const outerRx = Math.max(coreRx + 16, zone.outer_radius_m * scaleX);
  const outerRy = Math.max(coreRy + 12, zone.outer_radius_m * scaleY);
  const outerMult = (zone.outer_fee_bps / 10_000).toFixed(1);

  const pickedInfo = classifyGeoPoint(zone, state.geo.lat_e6, state.geo.lon_e6);
  const pickX = Math.max(46, Math.min(MAP_W - 46, MAP_CX + pickedInfo.dxM * scaleX));
  const pickY = Math.max(46, Math.min(MAP_H - 46, MAP_CY - pickedInfo.dyM * scaleY));

  const routeName = stash ? inferRouteName(stash) : 'Loading corridor…';
  let readoutHtml = `<strong>${escapeHtml(routeName)}</strong> · ${corridorDistLabel}`;
  if (stash?.status === 'Pooling') {
    const ringText =
      pickedInfo.ring === 'Core'
        ? 'Core 1.0×'
        : pickedInfo.ring === 'Outer'
          ? `Outer ${outerMult}×`
          : 'OutsideGeoFence';
    const quoteText = state.geo.quoteLoading
      ? 'quoting…'
      : state.geo.quoteError
        ? 'Outside geo-fence'
        : state.geo.quoteStroops !== null
          ? `$${formatTusdc(state.geo.quoteStroops)} deposit (slot #${stash.buyers.length + 1})`
          : 'click map to quote';
    readoutHtml = `<strong>${escapeHtml(routeName)}</strong> (${corridorDistLabel}) · Pin ${(pickedInfo.distanceM / 1000).toFixed(2)}km (${ringText}) → <strong>${escapeHtml(quoteText)}</strong>`;
  } else if (stash) {
    readoutHtml = `<strong>Stash #${stash.id} · ${escapeHtml(routeName)}</strong> (${corridorDistLabel}) · ${stash.buyers.length}/${stash.max_buyers} buyers`;
  }

  // Plot real on-chain buyers as Hangr isometric stash cubes
  const activePk = getActiveSigner()?.publicKey || null;
  const myEphPk = stash && activePk ? getEphemeralWallet(stash.id, activePk)?.publicKey : null;
  const isMapOversight = Boolean(
    stash && activePk && (activePk === stash.supplier || activePk === stash.distributor || activePk === stash.rider)
  );
  const buyersSvg = (stash?.buyers || [])
    .map((b, idx) => {
      const info = classifyGeoPoint(zone, b.lat_e6, b.lon_e6);
      const bx = Math.max(54, Math.min(MAP_W - 54, MAP_CX + info.dxM * scaleX));
      const by = Math.max(54, Math.min(MAP_H - 54, MAP_CY - info.dyM * scaleY));
      const topFill = b.in_outer_ring ? '#d97706' : '#0d9f6e';
      const isMe = Boolean(activePk && (activePk === b.buyer || (myEphPk && myEphPk === b.buyer)));
      const label = isMe
        ? `You · $${formatTusdc(b.goods_amount, 0)}`
        : isMapOversight
          ? `${cleanLabel(getKnownLabel(b.buyer), `Buyer ${idx + 1}`)} · $${formatTusdc(b.goods_amount, 0)}`
          : `Neighbor ${idx + 1}`;
      return `
        <g class="fp-buyer-pin" transform="translate(${bx.toFixed(1)}, ${by.toFixed(1)})">
          <polygon points="0,-12 12,-6 0,0 -12,-6" fill="${topFill}" stroke="#1e2421" stroke-width="1.05" />
          <polygon points="-12,-6 0,0 0,11 -12,5" fill="#ffffff" stroke="#1e2421" stroke-width="1.05" />
          <polygon points="12,-6 0,0 0,11 12,5" fill="#e2dfd7" stroke="#1e2421" stroke-width="1.05" />
          <g transform="translate(15, -14)">
            <rect width="126" height="20" rx="3" fill="rgba(255,255,255,0.93)" stroke="${topFill}" stroke-width="${isMe ? '1.6' : '1'}" />
            <text x="7" y="13.5" class="fp-pill-text">${escapeHtml(label)}</text>
          </g>
        </g>
      `;
    })
    .join('');

  // Corridor path connecting Supplier Origin -> Destination Hub -> on-chain buyers
  const pathPoints = [`${MAP_ORIGIN_X},${MAP_ORIGIN_Y}`];
  const trunkMidX = Math.round((MAP_ORIGIN_X + (MAP_CX - outerRx)) / 2) + 22;
  const trunkMidY = Math.round((MAP_ORIGIN_Y + MAP_CY) / 2) - 4;
  (stash?.buyers || []).forEach((b) => {
    const info = classifyGeoPoint(zone, b.lat_e6, b.lon_e6);
    const bx = Math.max(54, Math.min(MAP_W - 54, MAP_CX + info.dxM * scaleX));
    const by = Math.max(54, Math.min(MAP_H - 54, MAP_CY - info.dyM * scaleY));
    pathPoints.push(`${bx.toFixed(1)},${by.toFixed(1)}`);
  });
  if (stash?.status === 'Pooling' && pickedInfo.ring !== 'Outside') {
    pathPoints.push(`${pickX.toFixed(1)},${pickY.toFixed(1)}`);
  }

  const pickColor =
    pickedInfo.ring === 'Core'
      ? '#3b82b6'
      : pickedInfo.ring === 'Outer'
        ? '#b45309'
        : '#b91c1c';

  const quickPinsHtml =
    stash?.status === 'Pooling'
      ? `
        <div class="fp-map-quickpins">
          ${getSamplePinsForZone(zone)
            .map(
              (pin) => `
              <button type="button" class="fp-qpin-btn" data-geo-preset-lat="${pin.lat_e6}" data-geo-preset-lon="${pin.lon_e6}">
                ${escapeHtml(pin.label)}
              </button>
            `
            )
            .join('')}
        </div>
      `
      : '';

  return `
    <div class="map-column">
      <div class="fp-topbar">
        <div class="fp-mode-toggle" role="group" aria-label="Map view mode">
          <button type="button" class="fp-mode-btn ${state.mapMode === 'S' ? 'is-active' : ''}" data-map-mode="S" title="Stash Corridor View">S</button>
          <button type="button" class="fp-mode-btn ${state.mapMode === 'M' ? 'is-active' : ''}" data-map-mode="M" title="On-Chain Geo-Fence Metrics">M</button>
        </div>

        <div class="fp-corridor-readout">
          <span class="hdr-live-dot"></span>
          <span>${readoutHtml}</span>
        </div>

        <button type="button" class="fp-watch-btn" id="btn-toggle-panel" aria-expanded="${!state.panelHidden}">
          <span aria-hidden="true">☆</span>
          <span>${state.panelHidden ? 'Show pad' : 'Watch'}</span>
        </button>
      </div>

      <div class="fp-map-shell">
        <svg
          id="field-pad-map-svg"
          class="fp-map-svg"
          viewBox="0 0 ${MAP_W} ${MAP_H}"
          preserveAspectRatio="xMidYMid slice"
          data-max-meters="${maxMeters}"
          role="img"
          aria-label="Interactive Hangr Field Pad corridor map"
        >
          <defs>
            <radialGradient id="appVignette" cx="50%" cy="50%" r="54%">
              <stop offset="68%" stop-color="#f4f2ed" stop-opacity="0" />
              <stop offset="92%" stop-color="#f4f2ed" stop-opacity="0.82" />
              <stop offset="100%" stop-color="#f4f2ed" stop-opacity="1" />
            </radialGradient>
            <linearGradient id="abTop" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#e9e4da" />
              <stop offset="100%" stop-color="#dcd6ca" />
            </linearGradient>
            <linearGradient id="abLeft" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#cfc8ba" />
              <stop offset="100%" stop-color="#bfb7a7" />
            </linearGradient>
            <linearGradient id="abRight" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#b5ad9d" />
              <stop offset="100%" stop-color="#a29a8a" />
            </linearGradient>
            <linearGradient id="abBlueTop" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#698ca3" />
              <stop offset="100%" stop-color="#567991" />
            </linearGradient>
            <linearGradient id="abBlueLeft" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#4e7088" />
              <stop offset="100%" stop-color="#3f5d73" />
            </linearGradient>
            <linearGradient id="abBlueRight" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#3c586d" />
              <stop offset="100%" stop-color="#2e4658" />
            </linearGradient>
          </defs>

          <rect width="${MAP_W}" height="${MAP_H}" fill="#ece8df" />

          <!-- Finer Isometric Street Grid -->
          <g stroke="#f7f5f0" stroke-linecap="round">
            <path d="M 30 165 L 790 60" stroke-width="8" />
            <path d="M 24 252 L 796 146" stroke-width="7" />
            <path d="M 24 342 L 796 232" stroke-width="10" />
            <path d="M 70 456 L 780 342" stroke-width="7" />
            <path d="M 130 35 L 245 495" stroke-width="7" />
            <path d="M 280 30 L 405 500" stroke-width="8" />
            <path d="M 445 30 L 575 500" stroke-width="9" />
            <path d="M 615 35 L 735 490" stroke-width="7" />
          </g>

          <!-- Smaller Hangr Isometric City Buildings -->
          <g>
            ${renderIsoBuildingsSvg()}
          </g>

          <!-- Street labels -->
          <g class="fp-street-labels">
            <text x="150" y="152" transform="rotate(-8 150 152)">Pickup Corridor</text>
            <text x="415" y="124" transform="rotate(-8 415 124)">Destination Hub</text>
            <text x="315" y="346" transform="rotate(-9 315 346)">Drop-off Zone</text>
            <text x="590" y="284" transform="rotate(-9 590 284)">Outer Ring</text>
          </g>

          <!-- Live Geo-Fence Rings -->
          <g>
            <ellipse
              cx="${MAP_CX}"
              cy="${MAP_CY}"
              rx="${outerRx.toFixed(1)}"
              ry="${outerRy.toFixed(1)}"
              fill="rgba(180, 83, 9, 0.045)"
              stroke="rgba(180, 83, 9, 0.44)"
              stroke-width="1.25"
              stroke-dasharray="5 5"
            />
            <ellipse
              cx="${MAP_CX}"
              cy="${MAP_CY}"
              rx="${coreRx.toFixed(1)}"
              ry="${coreRy.toFixed(1)}"
              fill="rgba(13, 159, 110, 0.09)"
              stroke="#0d9f6e"
              stroke-width="1.5"
            />
            <circle cx="${MAP_CX}" cy="${MAP_CY}" r="3.2" fill="#0d9f6e" opacity="0.7" />
            <text x="${MAP_CX}" y="${(MAP_CY - coreRy - 6).toFixed(1)}" text-anchor="middle" class="fp-ring-label fp-ring-core">
              CORE 1.0× (≤ ${(zone.core_radius_m / 1000).toFixed(1)} KM)
            </text>
            <text x="${MAP_CX}" y="${(MAP_CY - outerRy - 6).toFixed(1)}" text-anchor="middle" class="fp-ring-label fp-ring-outer">
              OUTER ${outerMult}× (≤ ${(zone.outer_radius_m / 1000).toFixed(1)} KM)
            </text>
          </g>

          <!-- Supplier -> Destination Hub distance trunk -->
          <g>
            <line
              x1="${MAP_ORIGIN_X}"
              y1="${MAP_ORIGIN_Y}"
              x2="${MAP_CX}"
              y2="${MAP_CY}"
              stroke="#1e2421"
              stroke-width="1.35"
              stroke-dasharray="4 4"
              opacity="0.45"
            />
            <g transform="translate(${trunkMidX - 42}, ${trunkMidY - 12})">
              <rect width="84" height="20" rx="10" fill="rgba(255,255,255,0.95)" stroke="rgba(30,36,33,0.22)" />
              <text x="42" y="13.5" text-anchor="middle" class="fp-pill-text">↔ ${escapeHtml(corridorDistLabel)}</text>
            </g>
          </g>

          <!-- Corridor delivery path -->
          ${
            pathPoints.length > 1
              ? `<polyline points="${pathPoints.join(' ')}" fill="none" stroke="#0d9f6e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="0.85" />`
              : ''
          }

          <!-- Supplier Origin marker -->
          <g>
            <circle cx="${MAP_ORIGIN_X}" cy="${MAP_ORIGIN_Y}" r="6.5" fill="#1e2421" stroke="#f4f2ed" stroke-width="2" />
            <g transform="translate(${MAP_ORIGIN_X - 44}, ${MAP_ORIGIN_Y + 14})">
              <rect width="106" height="20" rx="3" fill="rgba(255,255,255,0.94)" stroke="rgba(30,36,33,0.22)" />
              <text x="8" y="13.5" class="fp-pill-text">Supplier · Pickup</text>
            </g>
          </g>

          <!-- Real on-chain Buyer Stash cubes -->
          ${buyersSvg}

          <!-- Interactive picked pin (when Pooling) -->
          ${
            stash?.status === 'Pooling'
              ? `
                <g pointer-events="none">
                  <circle cx="${pickX.toFixed(1)}" cy="${pickY.toFixed(1)}" r="14" fill="${pickColor}" opacity="0.16" />
                  <circle cx="${pickX.toFixed(1)}" cy="${pickY.toFixed(1)}" r="6.5" fill="#f4f2ed" stroke="${pickColor}" stroke-width="2.8" />
                </g>
              `
              : ''
          }

          <!-- Metrics overlay when M mode is active -->
          ${
            state.mapMode === 'M' && stash
              ? `
                <g>
                  <rect x="20" y="18" width="338" height="68" rx="3" fill="rgba(244,242,237,0.94)" stroke="rgba(30,36,33,0.22)" />
                  <text x="32" y="37" class="fp-metric-title">ON-CHAIN GEO-FENCE · STASH #${stash.id}</text>
                  <text x="32" y="55" class="fp-metric-body">Hub (${(zone.lat_e6 / 1e6).toFixed(4)}, ${(zone.lon_e6 / 1e6).toFixed(4)}) · Base $${formatTusdc(stash.rider_base_fee)}</text>
                  <text x="32" y="72" class="fp-metric-body">Escrow balance: $${state.contractBalance !== null ? formatTusdc(state.contractBalance) : '—'} TUSDC</text>
                </g>
              `
              : ''
          }

          <rect width="${MAP_W}" height="${MAP_H}" fill="url(#appVignette)" pointer-events="none" />
        </svg>
        ${quickPinsHtml}
      </div>
    </div>
  `;
}

// =========================================================
// RENDER 3: FIELD PAD (BORDERLESS HANGR-STYLE CHAT + STASHES)
// =========================================================
function renderChatTab(activeSigner) {
  const stash = state.stash;
  const busy = Boolean(state.busyLabel);

  if (state.loadingStash && !stash) {
    return `
      <div class="hc-pane">
        <div class="hc-stream">
          <div class="hc-item">
            <div class="hc-body" style="color:var(--fp-muted);">Loading Stash from Soroban Testnet…</div>
          </div>
        </div>
      </div>
    `;
  }

  if (!stash) {
    return `
      <div class="hc-pane">
        <div class="hc-stream">
          <div class="hc-item">
            <div class="hc-body">No on-chain Stashes found yet. Click <strong>+ New</strong> in the header to create one.</div>
          </div>
        </div>
      </div>
    `;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const activePk = activeSigner?.publicKey || null;
  const routeName = inferRouteName(stash);
  const supplierName = cleanLabel(getKnownLabel(stash.supplier), 'Supplier');
  const riderName = cleanLabel(getKnownLabel(stash.rider), 'Rider');
  const outerMult = (stash.to_zone.outer_fee_bps / 10_000).toFixed(1);
  const isFull = stash.buyers.length >= stash.max_buyers;
  const pastPoolingDeadline = nowSec > stash.pooling_deadline;
  const poolPct =
    stash.rider_base_fee > 0n
      ? Math.min(100, Number((stash.total_delivery_deposited * 100n) / stash.rider_base_fee))
      : 100;

  const isSupplier = Boolean(activePk && activePk === stash.supplier);
  const isDistributor = Boolean(activePk && activePk === stash.distributor);
  const isOversight = isSupplier || isDistributor;
  const isRider = Boolean(activePk && activePk === stash.rider);
  const myBuyer = activePk ? findBuyerLegForParent(stash, activePk) : null;
  const myEphemeral = activePk ? getEphemeralWallet(stash.id, activePk) : null;

  const showFulfillment = ['Locked', 'Completed', 'PartiallySettled'].includes(stash.status);
  const windowOpen = stash.status === 'Locked' && nowSec <= stash.grace_deadline;
  const isUnderfunded = stash.total_delivery_deposited < stash.rider_base_fee;
  const inGrace =
    stash.status === 'Locked' && nowSec > stash.delivery_deadline && nowSec <= stash.grace_deadline;
  const refundsOpen =
    stash.status === 'Cancelled' ||
    stash.status === 'PartiallySettled' ||
    (stash.status === 'Locked' && nowSec > stash.grace_deadline) ||
    (stash.status === 'Pooling' && nowSec > stash.pooling_deadline && isUnderfunded);
  const webAuthnOk = isWebAuthnSupported();
  const distBps = BigInt(stash.distributor_bps);

  const items = [];

  if (isOversight) {
    // =========================================================
    // FULL OVERSIGHT VIEW (SUPPLIER OR DISTRIBUTOR)
    // =========================================================
    items.push(
      `<div class="hc-divider">Stash #${stash.id} · ${escapeHtml(routeName)} · ${isSupplier ? 'Supplier' : 'Distributor'} view</div>`
    );

    // 1. Opening message from Supplier
    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <div class="hc-meta-left">
            <span class="hc-sender ${isSupplier ? 'is-me' : ''}">${escapeHtml(supplierName)}</span>
            <span class="hc-tag">${escapeHtml(friendlyScopeLabel(stash.scope))}</span>
          </div>
          <span class="hc-tag">base $${formatTusdc(stash.rider_base_fee)}</span>
        </div>
        <p class="hc-body">
          Opened group corridor <strong>${escapeHtml(routeName)}</strong> for up to <strong>${stash.max_buyers}</strong> buyers.
        </p>
        <div class="hc-sub">
          <span>Joined ${stash.buyers.length}/${stash.max_buyers}</span>
          <span>Goods $${formatTusdc(stash.total_goods)}</span>
          ${
            stash.status === 'Pooling'
              ? `<span data-countdown-target="${stash.pooling_deadline}" data-countdown-future="Closes" data-countdown-past="Closed">${formatVerbCountdown(stash.pooling_deadline, nowSec, 'Closes', 'Closed')}</span>`
              : ''
          }
        </div>
        ${
          stash.status === 'Pooling'
            ? `
              <div class="hc-progress-track">
                <div class="hc-progress-fill" style="width:${poolPct}%"></div>
              </div>
            `
            : ''
        }
        ${
          stash.status === 'Pooling' && activeSigner && (isFull || pastPoolingDeadline)
            ? `
              <div class="hc-actions">
                <button type="button" class="hc-btn hc-btn-primary" id="btn-lock-stash" ${busy ? 'disabled' : ''}>
                  Lock Stash
                </button>
              </div>
            `
            : ''
        }
      </div>
    `);

    // 2. All buyers who joined
    stash.buyers.forEach((b, idx) => {
      const name = cleanLabel(getKnownLabel(b.buyer), `Buyer ${idx + 1}`);
      const info = classifyGeoPoint(stash.to_zone, b.lat_e6, b.lon_e6);
      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <div class="hc-meta-left">
              <span class="hc-sender">${escapeHtml(name)}</span>
              <span class="hc-tag ${b.in_outer_ring ? 'is-amber' : 'is-live'}">
                ${b.in_outer_ring ? `Outer ${outerMult}×` : 'Core 1.0×'}
              </span>
            </div>
            <span class="hc-tag">${(info.distanceM / 1000).toFixed(1)} km</span>
          </div>
          <p class="hc-body">
            Joined with <strong>$${formatTusdc(b.goods_amount)}</strong> goods + <strong>$${formatTusdc(b.delivery_deposit)}</strong> freight deposit.
          </p>
          ${
            b.passkey_pk
              ? `<div class="hc-sub"><span>WebAuthn P-256 passkey registered</span></div>`
              : ''
          }
        </div>
      `);
    });

    // 3. Post-lock settlement items
    if (showFulfillment) {
      // 3a. Savings overview
      const totalSavings = stash.buyers.reduce((acc, b) => {
        const s =
          b.actual_delivery_fee > 0n && b.delivery_deposit > b.actual_delivery_fee
            ? b.delivery_deposit - b.actual_delivery_fee
            : 0n;
        return acc + s;
      }, 0n);

      const savingsRows = stash.buyers
        .map((b, idx) => {
          const savings =
            b.delivery_deposit > b.actual_delivery_fee
              ? b.delivery_deposit - b.actual_delivery_fee
              : 0n;
          if (savings <= 0n) return '';
          const name = cleanLabel(getKnownLabel(b.buyer), `Buyer ${idx + 1}`);
          const roleId = findSandboxRoleIdForAddress(b.buyer);

          let ctrl = '';
          if (b.savings_claimed) {
            ctrl = `<span class="hc-tag is-live">claimed ✓</span>`;
          } else if (roleId) {
            ctrl = `<button type="button" class="hc-btn" data-switch-role="${roleId}" ${busy ? 'disabled' : ''}>Switch to ${escapeHtml(name)}</button>`;
          } else {
            ctrl = `<span class="hc-tag">claimable</span>`;
          }

          return `
            <div class="hc-subrow ${b.savings_claimed ? 'is-done' : ''}">
              <div class="hc-subrow-info">
                <span>${escapeHtml(name)}</span>
                <div class="hc-subrow-meta">$${formatTusdc(b.delivery_deposit)} → $${formatTusdc(b.actual_delivery_fee)} (save $${formatTusdc(savings)})</div>
              </div>
              <div>${ctrl}</div>
            </div>
          `;
        })
        .filter(Boolean)
        .join('');

      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">Soroban · Locked</span>
            <span class="hc-tag is-live">$${formatTusdc(totalSavings)} saved</span>
          </div>
          <p class="hc-body">Final freight split locked. Over-deposits are refundable immediately.</p>
          ${savingsRows ? `<div class="hc-sublist">${savingsRows}</div>` : ''}
        </div>
      `);

      // 3b. Stage 1: Pickup Confirmation (releases NO funds; unlocks buyer delivery confirmation)
      const riderRoleId = findSandboxRoleIdForAddress(stash.rider);
      let originBody = '';
      let originActions = '';
      let originTag = '';

      if (stash.origin_handover_attested) {
        originTag = `<span class="hc-tag is-live">picked up ✓</span>`;
        originBody = `Picked up from <strong>${escapeHtml(supplierName)}</strong>. No funds release on pickup — each buyer&apos;s delivery confirmation pays <strong>${escapeHtml(supplierName)}</strong> + Rider + Hub.`;
      } else {
        originTag = `<span class="hc-tag is-amber">stage 1 · pickup pending</span>`;
        originBody = `Waiting for <strong>${escapeHtml(riderName)}</strong> to confirm pickup from <strong>${escapeHtml(supplierName)}</strong>. No funds release on pickup; buyers cannot confirm delivery until pickup is recorded.`;
        if (windowOpen && riderRoleId) {
          originActions = `
            <div class="hc-actions">
              <button type="button" class="hc-btn hc-btn-primary" data-switch-role="${riderRoleId}" ${busy ? 'disabled' : ''}>
                Switch to ${escapeHtml(riderName)} to Confirm Pickup
              </button>
            </div>
          `;
        }
      }

      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender">${escapeHtml(riderName)}</span>
            ${originTag}
          </div>
          <p class="hc-body">${originBody}</p>
          ${originActions}
        </div>
      `);

      // 3c. Stage 2: Per-Buyer Drop-offs (gated on Stage 1 pickup)
      const deliveredCount = stash.buyers.filter((b) => b.delivery_released).length;
      const legRows = stash.buyers
        .map((b, idx) => {
          const fee = b.actual_delivery_fee;
          const distShare = (fee * distBps) / BPS_DENOMINATOR;
          const riderShare = fee - distShare;
          const name = cleanLabel(getKnownLabel(b.buyer), `Buyer ${idx + 1}`);
          const buyerRoleId = findSandboxRoleIdForAddress(b.buyer);
          const hasPasskey = Boolean(b.passkey_pk);
          const storedPasskey = hasPasskey ? getStoredPasskey(stash.id, b.buyer) : null;

          let ctrl = '';
          if (b.delivery_released) {
            ctrl = `<span class="hc-tag is-live">paid ✓</span>`;
          } else if (b.delivered_attested) {
            ctrl = `<button type="button" class="hc-btn hc-btn-primary" data-release-delivery-buyer="${escapeHtml(b.buyer)}" ${busy || !activeSigner ? 'disabled' : ''}>Release $${formatTusdc(fee)}</button>`;
          } else if (b.refunded) {
            ctrl = `<span class="hc-tag is-danger">refunded</span>`;
          } else if (!stash.origin_handover_attested) {
            ctrl = `<span class="hc-tag">awaiting pickup</span>`;
          } else if (windowOpen) {
            const wBtn = buyerRoleId
              ? `<button type="button" class="hc-btn" data-switch-role="${buyerRoleId}" ${busy ? 'disabled' : ''}>${escapeHtml(name)}</button>`
              : `<span class="hc-tag">awaiting buyer</span>`;
            const pBtn =
              hasPasskey && storedPasskey && webAuthnOk
                ? `<button type="button" class="hc-btn hc-btn-live" data-attest-passkey-buyer="${escapeHtml(b.buyer)}" ${busy || !activeSigner ? 'disabled' : ''}>Passkey</button>`
                : '';
            ctrl = `<div style="display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end;">${wBtn}${pBtn}</div>`;
          } else {
            ctrl = `<span class="hc-tag">closed</span>`;
          }

          return `
            <div class="hc-subrow ${b.delivery_released ? 'is-done' : ''}">
              <div class="hc-subrow-info">
                <span>${escapeHtml(name)}${hasPasskey ? ' · 🔑' : ''}</span>
                <div class="hc-subrow-meta">Supplier $${formatTusdc(b.goods_amount)} · Rider $${formatTusdc(riderShare)} · Hub $${formatTusdc(distShare)}</div>
              </div>
              <div>${ctrl}</div>
            </div>
          `;
        })
        .join('');

      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">Stage 2 · Receive &amp; Pay</span>
            <span class="hc-tag ${deliveredCount === stash.buyers.length ? 'is-live' : ''}">${deliveredCount}/${stash.buyers.length} settled</span>
          </div>
          <p class="hc-body">${
            stash.origin_handover_attested
              ? `Each buyer confirms doorstep receipt independently — their goods payment (to ${escapeHtml(supplierName)}) and freight (to ${escapeHtml(riderName)} &amp; Hub) auto-release together.`
              : `Unlocks once ${escapeHtml(riderName)} confirms Stage 1 pickup from ${escapeHtml(supplierName)}.`
          }</p>
          <div class="hc-sublist">${legRows}</div>
        </div>
      `);
    }

    // 4. Grace window or refunds (all buyers)
    if (inGrace) {
      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">Grace Window</span>
            <span class="hc-tag is-amber" data-countdown-target="${stash.grace_deadline}" data-countdown-future="Ends" data-countdown-past="Ended">${formatVerbCountdown(stash.grace_deadline, nowSec, 'Ends', 'Ended')}</span>
          </div>
          <p class="hc-body">Late deliveries can still be attested until the grace cutoff. Refunds unlock automatically afterward.</p>
        </div>
      `);
    } else if (refundsOpen) {
      const refundRows = stash.buyers
        .map((b, idx) => {
          const bd = computeRefundBreakdown(stash, b, nowSec);
          const name = cleanLabel(getKnownLabel(b.buyer), `Buyer ${idx + 1}`);
          const roleId = findSandboxRoleIdForAddress(b.buyer);

          let ctrl = '';
          if (bd.alreadyRefunded) {
            ctrl = `<span class="hc-tag is-live">refunded ✓</span>`;
          } else if (bd.total === 0n) {
            ctrl = `<span class="hc-tag">delivered</span>`;
          } else if (roleId) {
            ctrl = `<button type="button" class="hc-btn" data-switch-role="${roleId}" ${busy ? 'disabled' : ''}>Switch to ${escapeHtml(name)}</button>`;
          } else {
            ctrl = `<span class="hc-tag">refundable</span>`;
          }

          return `
            <div class="hc-subrow ${bd.alreadyRefunded ? 'is-done' : ''}">
              <div class="hc-subrow-info">
                <span>${escapeHtml(name)}</span>
                <div class="hc-subrow-meta">Eligible $${formatTusdc(bd.total)}</div>
              </div>
              <div>${ctrl}</div>
            </div>
          `;
        })
        .join('');

      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">Refunds Unlocked</span>
            <span class="hc-tag is-danger">${escapeHtml(friendlyStatus(stash.status))}</span>
          </div>
          <p class="hc-body">Unconfirmed goods and freight deposits are open for self-service claim.</p>
          <div class="hc-sublist">${refundRows}</div>
        </div>
      `);
    }

    if (stash.status === 'Completed') {
      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">Settled</span>
            <span class="hc-tag is-live">0.00 TUSDC residual</span>
          </div>
          <p class="hc-body">All supplier, rider, distributor, and buyer savings settled on Soroban.</p>
        </div>
      `);
    }
  } else if (isRider) {
    // =========================================================
    // RIDER VIEW (PICKUP -> DROP-OFFS)
    // =========================================================
    items.push(`<div class="hc-divider">Stash #${stash.id} · ${escapeHtml(routeName)} · Rider</div>`);

    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <div class="hc-meta-left">
            <span class="hc-sender">${escapeHtml(supplierName)}</span>
            <span class="hc-tag">${escapeHtml(friendlyScopeLabel(stash.scope))}</span>
          </div>
          <span class="hc-tag">base $${formatTusdc(stash.rider_base_fee)}</span>
        </div>
        <p class="hc-body">
          Corridor <strong>${escapeHtml(routeName)}</strong> · <strong>${stash.buyers.length}/${stash.max_buyers}</strong> drop-offs · Goods <strong>$${formatTusdc(stash.total_goods)}</strong>.
        </p>
        ${
          stash.status === 'Pooling'
            ? `
              <div class="hc-sub">
                <span>Waiting for buyers to lock the run</span>
                <span data-countdown-target="${stash.pooling_deadline}" data-countdown-future="Closes" data-countdown-past="Closed">${formatVerbCountdown(stash.pooling_deadline, nowSec, 'Closes', 'Closed')}</span>
              </div>
              <div class="hc-progress-track">
                <div class="hc-progress-fill" style="width:${poolPct}%"></div>
              </div>
            `
            : ''
        }
        ${
          stash.status === 'Pooling' && (isFull || pastPoolingDeadline)
            ? `
              <div class="hc-actions">
                <button type="button" class="hc-btn hc-btn-primary" id="btn-lock-stash" ${busy ? 'disabled' : ''}>
                  Lock Stash
                </button>
              </div>
            `
            : ''
        }
      </div>
    `);

    if (showFulfillment) {
      // Step 1: Rider Pickup
      let originTag = '';
      let originBody = '';
      let originActions = '';

      if (stash.origin_handover_attested) {
        originTag = `<span class="hc-tag is-live">picked up ✓</span>`;
        originBody = `Pickup confirmed from <strong>${escapeHtml(supplierName)}</strong>. Drop-offs are unlocked — no funds are held by you; each buyer&apos;s confirmation pays ${escapeHtml(supplierName)} and your freight directly.`;
      } else {
        originTag = `<span class="hc-tag is-amber">step 1 · pickup</span>`;
        originBody = `Collect the group order from <strong>${escapeHtml(supplierName)}</strong> and confirm pickup to unlock drop-offs (no funds release on pickup).`;
        if (windowOpen) {
          originActions = `
            <div class="hc-actions">
              <button type="button" class="hc-btn hc-btn-primary" id="btn-attest-origin" ${busy ? 'disabled' : ''}>
                Confirm Pickup
              </button>
            </div>
          `;
        }
      }

      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-me">You (${escapeHtml(riderName)})</span>
            ${originTag}
          </div>
          <p class="hc-body">${originBody}</p>
          ${originActions}
        </div>
      `);

      // Step 2: Rider Drop-offs (gated on origin_handover_attested)
      const deliveredCount = stash.buyers.filter((b) => b.delivery_released).length;
      if (!stash.origin_handover_attested) {
        items.push(`
          <div class="hc-item">
            <div class="hc-meta">
              <span class="hc-sender is-system">Step 2 · Drop-offs</span>
              <span class="hc-tag">locked</span>
            </div>
            <p class="hc-body">Confirm pickup from <strong>${escapeHtml(supplierName)}</strong> first. Buyers cannot confirm delivery until pickup is recorded.</p>
          </div>
        `);
      } else {
        const legRows = stash.buyers
          .map((b, idx) => {
            const fee = b.actual_delivery_fee;
            const distShare = (fee * distBps) / BPS_DENOMINATOR;
            const riderShare = fee - distShare;
            const name = cleanLabel(getKnownLabel(b.buyer), `Buyer ${idx + 1}`);
            const hasPasskey = Boolean(b.passkey_pk);
            const storedPasskey = hasPasskey ? getStoredPasskey(stash.id, b.buyer) : null;

            let ctrl = '';
            if (b.delivery_released) {
              ctrl = `<span class="hc-tag is-live">paid ✓</span>`;
            } else if (b.delivered_attested) {
              ctrl = `<button type="button" class="hc-btn hc-btn-primary" data-release-delivery-buyer="${escapeHtml(b.buyer)}" ${busy ? 'disabled' : ''}>Release $${formatTusdc(fee)}</button>`;
            } else if (b.refunded) {
              ctrl = `<span class="hc-tag is-danger">refunded</span>`;
            } else if (windowOpen && hasPasskey && storedPasskey && webAuthnOk) {
              ctrl = `<button type="button" class="hc-btn hc-btn-live" data-attest-passkey-buyer="${escapeHtml(b.buyer)}" ${busy ? 'disabled' : ''}>Verify Passkey</button>`;
            } else if (windowOpen) {
              ctrl = `<span class="hc-tag">awaiting buyer</span>`;
            } else {
              ctrl = `<span class="hc-tag">closed</span>`;
            }

            return `
              <div class="hc-subrow ${b.delivery_released ? 'is-done' : ''}">
                <div class="hc-subrow-info">
                  <span>${escapeHtml(name)}${hasPasskey ? ' · 🔑' : ''}</span>
                  <div class="hc-subrow-meta">Your payout $${formatTusdc(riderShare)}</div>
                </div>
                <div>${ctrl}</div>
              </div>
            `;
          })
          .join('');

        items.push(`
          <div class="hc-item">
            <div class="hc-meta">
              <span class="hc-sender is-system">Step 2 · Drop-offs</span>
              <span class="hc-tag ${deliveredCount === stash.buyers.length ? 'is-live' : ''}">${deliveredCount}/${stash.buyers.length} settled</span>
            </div>
            <p class="hc-body">Freight auto-releases to your wallet as soon as each buyer confirms receipt.</p>
            <div class="hc-sublist">${legRows}</div>
          </div>
        `);
      }
    }

    if (stash.status === 'Completed') {
      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">Completed</span>
            <span class="hc-tag is-live">settled ✓</span>
          </div>
          <p class="hc-body">All pickups and drop-offs settled on Soroban.</p>
        </div>
      `);
    }
  } else {
    // =========================================================
    // BUYER VIEW (PERSONAL PAYMENT & NEXT STEP ONLY)
    // =========================================================
    items.push(`<div class="hc-divider">Stash #${stash.id} · ${escapeHtml(routeName)} · Your order</div>`);

    // Compact corridor summary
    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <div class="hc-meta-left">
            <span class="hc-sender">${escapeHtml(routeName)}</span>
            <span class="hc-tag">${escapeHtml(friendlyScopeLabel(stash.scope))}</span>
          </div>
          <span class="hc-tag">${stash.buyers.length}/${stash.max_buyers} joined</span>
        </div>
        <div class="hc-sub">
          <span>Supplier: ${escapeHtml(supplierName)}</span>
          ${
            stash.status === 'Pooling'
              ? `<span data-countdown-target="${stash.pooling_deadline}" data-countdown-future="Closes" data-countdown-past="Closed">${formatVerbCountdown(stash.pooling_deadline, nowSec, 'Closes', 'Closed')}</span>`
              : `<span>${escapeHtml(friendlyStatus(stash.status))}</span>`
          }
        </div>
        ${
          stash.status === 'Pooling'
            ? `
              <div class="hc-progress-track">
                <div class="hc-progress-fill" style="width:${poolPct}%"></div>
              </div>
            `
            : ''
        }
      </div>
    `);

    if (!myBuyer) {
      if (myEphemeral && myEphemeral.status === 'active') {
        items.push(`
          <div class="hc-item">
            <div class="hc-meta">
              <span class="hc-sender is-system">Unjoined Ephemeral Wallet</span>
              <span class="hc-tag is-amber">${escapeHtml(shortAddr(myEphemeral.publicKey))}</span>
            </div>
            <p class="hc-body">An active ephemeral wallet was funded for this Stash before joining completed. Join now to reuse it, or sweep &amp; merge funds back to your main wallet.</p>
            <div class="hc-actions">
              <button type="button" class="hc-btn" data-sweep-ephemeral-stash="${stash.id}" ${busy ? 'disabled' : ''}>
                Sweep &amp; Merge Back
              </button>
            </div>
          </div>
        `);
      }
      if (stash.status === 'Pooling' && !isFull && !pastPoolingDeadline) {
        const cls = classifyGeoPoint(stash.to_zone, state.geo.lat_e6, state.geo.lon_e6);
        const quoteLine = state.geo.quoteLoading
          ? 'Calculating your live freight deposit…'
          : state.geo.quoteError || cls.ring === 'Outside'
            ? 'Your pin is outside the delivery rings. Tap inside the green or amber ring on the map.'
            : state.geo.quoteStroops !== null
              ? `Your estimated freight deposit is <strong>$${formatTusdc(state.geo.quoteStroops)}</strong> (${cls.ring === 'Core' ? 'Core 1.0×' : `Outer ${outerMult}×`}). As more neighbors join, your final share drops and you claim the difference back.`
              : 'Tap the map to pick your drop-off spot and see your deposit.';

        items.push(`
          <div class="hc-item">
            <div class="hc-meta">
              <span class="hc-sender is-system">Join this corridor</span>
              <span class="hc-tag ${cls.ring === 'Core' ? 'is-live' : cls.ring === 'Outer' ? 'is-amber' : 'is-danger'}">
                ${cls.ring === 'Outside' ? 'Outside' : cls.ring}
              </span>
            </div>
            <p class="hc-body">${quoteLine}</p>
          </div>
        `);
      } else {
        items.push(`
          <div class="hc-item">
            <div class="hc-meta">
              <span class="hc-sender is-system">Not in this Stash</span>
              <span class="hc-tag">${escapeHtml(friendlyStatus(stash.status))}</span>
            </div>
            <p class="hc-body">You didn&apos;t join this run. Switch to a participating Buyer, Rider, Supplier, or Distributor in the top-right menu, or pick another Stash.</p>
          </div>
        `);
      }
    } else {
      // Active buyer HAS joined this stash
      const info = classifyGeoPoint(stash.to_zone, myBuyer.lat_e6, myBuyer.lon_e6);
      const myName = cleanLabel(activeSigner?.label || getKnownLabel(myBuyer.buyer), 'You');
      const totalPaid = myBuyer.goods_amount + myBuyer.delivery_deposit;
      const mySavingsForEph =
        myBuyer.actual_delivery_fee > 0n && myBuyer.delivery_deposit > myBuyer.actual_delivery_fee
          ? myBuyer.delivery_deposit - myBuyer.actual_delivery_fee
          : 0n;
      const legIsTerminal =
        (myBuyer.delivery_released && (mySavingsForEph === 0n || myBuyer.savings_claimed)) ||
        myBuyer.refunded;

      let ephSubHtml = '';
      let ephActionHtml = '';
      if (myEphemeral && myEphemeral.publicKey === myBuyer.buyer) {
        if (myEphemeral.status === 'swept') {
          const mergeLink = myEphemeral.mergeTx
            ? `<a href="${txExplorerUrl(myEphemeral.mergeTx)}" target="_blank" rel="noreferrer" class="hc-link">Merge tx ↗</a>`
            : '';
          ephSubHtml = `
            <div class="hc-sub">
              <span>Ephemeral ${escapeHtml(shortAddr(myEphemeral.publicKey))} · swept &amp; merged ✓</span>
              ${mergeLink}
            </div>
          `;
        } else {
          const createLink = myEphemeral.createTx
            ? `<a href="${txExplorerUrl(myEphemeral.createTx)}" target="_blank" rel="noreferrer" class="hc-link">Wallet tx ↗</a>`
            : '';
          ephSubHtml = `
            <div class="hc-sub">
              <span>Ephemeral ${escapeHtml(shortAddr(myEphemeral.publicKey))} · active (auto-signs)</span>
              ${createLink}
            </div>
          `;
          if (legIsTerminal) {
            ephActionHtml = `
              <div class="hc-actions">
                <button type="button" class="hc-btn" data-sweep-ephemeral-stash="${stash.id}" ${busy ? 'disabled' : ''}>
                  Sweep &amp; Merge Ephemeral Wallet
                </button>
              </div>
            `;
          }
        }
      }

      // 1. Your escrowed payment
      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <div class="hc-meta-left">
              <span class="hc-sender is-me">You (${escapeHtml(myName)})</span>
              <span class="hc-tag ${myBuyer.in_outer_ring ? 'is-amber' : 'is-live'}">
                ${myBuyer.in_outer_ring ? `Outer ${outerMult}×` : 'Core 1.0×'}
              </span>
            </div>
            <span class="hc-tag">${(info.distanceM / 1000).toFixed(1)} km</span>
          </div>
          <p class="hc-body">
            Escrowed <strong>$${formatTusdc(totalPaid)}</strong> total (<strong>$${formatTusdc(myBuyer.goods_amount)}</strong> goods + <strong>$${formatTusdc(myBuyer.delivery_deposit)}</strong> freight deposit).
          </p>
          ${ephSubHtml}
          ${
            myBuyer.passkey_pk
              ? `<div class="hc-sub"><span>WebAuthn P-256 passkey registered</span></div>`
              : ''
          }
          ${ephActionHtml}
        </div>
      `);

      if (stash.status === 'Pooling') {
        items.push(`
          <div class="hc-item">
            <div class="hc-meta">
              <span class="hc-sender is-system">Next step</span>
              <span class="hc-tag">${isFull || pastPoolingDeadline ? 'ready to lock' : 'pooling'}</span>
            </div>
            <p class="hc-body">${
              isFull || pastPoolingDeadline
                ? 'The join window is complete. Lock the Stash to calculate your final freight share.'
                : `Waiting for neighbors (${stash.buyers.length}/${stash.max_buyers} joined). Once locked, any extra freight deposit is refundable right away.`
            }</p>
            ${
              isFull || pastPoolingDeadline
                ? `
                  <div class="hc-actions">
                    <button type="button" class="hc-btn hc-btn-primary" id="btn-lock-stash" ${busy ? 'disabled' : ''}>
                      Lock Stash
                    </button>
                  </div>
                `
                : ''
            }
          </div>
        `);
      }

      if (showFulfillment) {
        // 2. Your freight savings (if any)
        const mySavings =
          myBuyer.actual_delivery_fee > 0n && myBuyer.delivery_deposit > myBuyer.actual_delivery_fee
            ? myBuyer.delivery_deposit - myBuyer.actual_delivery_fee
            : 0n;

        if (mySavings > 0n) {
          items.push(`
            <div class="hc-item">
              <div class="hc-meta">
                <span class="hc-sender is-system">Your freight savings</span>
                <span class="hc-tag is-live">${myBuyer.savings_claimed ? 'claimed ✓' : `save $${formatTusdc(mySavings)}`}</span>
              </div>
              <p class="hc-body">
                Your freight dropped from <strong>$${formatTusdc(myBuyer.delivery_deposit)}</strong> to <strong>$${formatTusdc(myBuyer.actual_delivery_fee)}</strong>.
              </p>
              ${
                !myBuyer.savings_claimed
                  ? `
                    <div class="hc-actions">
                      <button type="button" class="hc-btn hc-btn-live" data-claim-savings-buyer="${escapeHtml(myBuyer.buyer)}" ${busy ? 'disabled' : ''}>
                        Claim $${formatTusdc(mySavings)} Savings
                      </button>
                    </div>
                  `
                  : ''
              }
            </div>
          `);
        }

        // 3. Next step: Pickup status -> Confirm Delivery -> Release Freight (GATED on origin_handover_attested)
        const hasPasskey = Boolean(myBuyer.passkey_pk);
        const storedPasskey = hasPasskey ? getStoredPasskey(stash.id, myBuyer.buyer) : null;
        let stepTag = '';
        let stepBody = '';
        let stepActions = '';

        if (myBuyer.delivery_released) {
          stepTag = `<span class="hc-tag is-live">settled ✓</span>`;
          stepBody = `Delivery confirmed — <strong>$${formatTusdc(myBuyer.goods_amount)}</strong> released to <strong>${escapeHtml(supplierName)}</strong> and <strong>$${formatTusdc(myBuyer.actual_delivery_fee)}</strong> freight released to Rider &amp; Hub. You&apos;re all set.`;
        } else if (myBuyer.refunded) {
          stepTag = `<span class="hc-tag is-danger">refunded ✓</span>`;
          stepBody = `Your eligible escrow funds have been refunded.`;
        } else if (!stash.origin_handover_attested) {
          stepTag = `<span class="hc-tag is-amber">awaiting pickup</span>`;
          stepBody = `Waiting for <strong>${escapeHtml(riderName)}</strong> to pick up your order from <strong>${escapeHtml(supplierName)}</strong>. Delivery confirmation unlocks once pickup is confirmed.`;
        } else if (!myBuyer.delivered_attested) {
          stepTag = windowOpen
            ? `<span class="hc-tag is-live">in transit</span>`
            : `<span class="hc-tag">window closed</span>`;
          stepBody = windowOpen
            ? `<strong>${escapeHtml(riderName)}</strong> picked up your order from <strong>${escapeHtml(supplierName)}</strong>. Confirm below once it arrives — this automatically releases <strong>$${formatTusdc(myBuyer.goods_amount)}</strong> to ${escapeHtml(supplierName)} and <strong>$${formatTusdc(myBuyer.actual_delivery_fee)}</strong> freight to Rider &amp; Hub.`
            : `The delivery confirmation window has closed.`;
          if (windowOpen) {
            const pBtn =
              hasPasskey && storedPasskey && webAuthnOk
                ? `<button type="button" class="hc-btn hc-btn-live" data-attest-passkey-buyer="${escapeHtml(myBuyer.buyer)}" ${busy ? 'disabled' : ''}>Confirm with Passkey</button>`
                : '';
            stepActions = `
              <div class="hc-actions">
                <button type="button" class="hc-btn hc-btn-primary" data-attest-wallet-buyer="${escapeHtml(myBuyer.buyer)}" ${busy ? 'disabled' : ''}>
                  Confirm Delivery
                </button>
                ${pBtn}
              </div>
            `;
          }
        } else {
          stepTag = `<span class="hc-tag is-amber">next step · release</span>`;
          stepBody = `You confirmed doorstep receipt. Release your <strong>$${formatTusdc(myBuyer.actual_delivery_fee)}</strong> final freight fee to finish.`;
          stepActions = `
            <div class="hc-actions">
              <button type="button" class="hc-btn hc-btn-primary" data-release-delivery-buyer="${escapeHtml(myBuyer.buyer)}" ${busy ? 'disabled' : ''}>
                Release $${formatTusdc(myBuyer.actual_delivery_fee)} Freight
              </button>
            </div>
          `;
        }

        items.push(`
          <div class="hc-item">
            <div class="hc-meta">
              <span class="hc-sender is-system">Delivery &amp; Release</span>
              ${stepTag}
            </div>
            <p class="hc-body">${stepBody}</p>
            ${stepActions}
          </div>
        `);
      }

      // 4. Grace window or personal refund
      if (inGrace && !myBuyer.delivered_attested) {
        items.push(`
          <div class="hc-item">
            <div class="hc-meta">
              <span class="hc-sender is-system">Grace Window</span>
              <span class="hc-tag is-amber" data-countdown-target="${stash.grace_deadline}" data-countdown-future="Ends" data-countdown-past="Ended">${formatVerbCountdown(stash.grace_deadline, nowSec, 'Ends', 'Ended')}</span>
            </div>
            <p class="hc-body">Late deliveries can still be confirmed until the grace cutoff. Your refund unlocks automatically afterward.</p>
          </div>
        `);
      } else if (refundsOpen) {
        const bd = computeRefundBreakdown(stash, myBuyer, nowSec);
        if (!bd.alreadyRefunded && bd.total > 0n) {
          items.push(`
            <div class="hc-item">
              <div class="hc-meta">
                <span class="hc-sender is-system">Refund Available</span>
                <span class="hc-tag is-danger">$${formatTusdc(bd.total)}</span>
              </div>
              <p class="hc-body">Claim your unconfirmed goods and freight deposit back from escrow.</p>
              <div class="hc-actions">
                <button type="button" class="hc-btn hc-btn-danger" data-claim-refund-buyer="${escapeHtml(myBuyer.buyer)}" ${busy ? 'disabled' : ''}>
                  Claim $${formatTusdc(bd.total)} Refund
                </button>
              </div>
            </div>
          `);
        }
      }
    }
  }

  // Recent live TX receipts inline (only show current actor's receipts for Buyers; all receipts for Oversight/Rider)
  const visibleLogs =
    isOversight || isRider
      ? state.txLog.slice(0, 4)
      : state.txLog
          .filter((tx) => !activeSigner || tx.actor === activeSigner.label)
          .slice(0, 3);
  if (visibleLogs.length > 0) {
    items.push(`<div class="hc-divider">Recent on-chain receipts</div>`);
    visibleLogs.forEach((tx) => {
      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">${escapeHtml(tx.time)} · ${escapeHtml(cleanLabel(tx.actor, 'Tx'))}</span>
            ${
              tx.hash
                ? `<a href="${txExplorerUrl(tx.hash)}" target="_blank" rel="noreferrer" class="hc-link">Explorer ↗</a>`
                : `<span class="hc-tag is-danger">failed</span>`
            }
          </div>
          <p class="hc-body">${escapeHtml(tx.action)}</p>
        </div>
      `);
    });
  }

  return `
    <div class="hc-pane">
      <div class="hc-stream" id="hc-stream">
        ${items.join('')}
      </div>
      ${renderComposer(stash, activeSigner)}
    </div>
  `;
}

function renderComposer(stash, activeSigner) {
  const busy = Boolean(state.busyLabel);

  if (!activeSigner) {
    return `
      <div class="hc-composer">
        <div class="hc-compose-row" style="justify-content:space-between;">
          <span style="font-size:12px;color:var(--fp-muted);">Ready to transact on Testnet</span>
          <button type="button" class="hc-btn hc-btn-primary" id="btn-setup-sandbox-composer" ${busy ? 'disabled' : ''}>
            ${busy ? escapeHtml(state.busyLabel) : 'Setup Demo Accounts'}
          </button>
        </div>
      </div>
    `;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const activePk = activeSigner.publicKey;
  const activeName = cleanLabel(activeSigner.label, 'You');
  const isOperatorOrRider =
    activePk === stash.supplier || activePk === stash.distributor || activePk === stash.rider;

  if (stash.status === 'Pooling') {
    const alreadyJoined = Boolean(findBuyerLegForParent(stash, activePk));
    const isFull = stash.buyers.length >= stash.max_buyers;
    const pastDeadline = nowSec > stash.pooling_deadline;

    if (!isOperatorOrRider && !alreadyJoined && !isFull && !pastDeadline) {
      const cls = classifyGeoPoint(stash.to_zone, state.geo.lat_e6, state.geo.lon_e6);
      let goodsStroops = null;
      try {
        goodsStroops = parseTusdc(state.joinForm.goodsAmountTusdc);
      } catch {
        goodsStroops = null;
      }
      const totalPull =
        goodsStroops !== null && state.geo.quoteStroops !== null
          ? goodsStroops + state.geo.quoteStroops
          : null;
      const canJoin =
        !busy &&
        cls.ring !== 'Outside' &&
        goodsStroops !== null &&
        goodsStroops > 0n &&
        state.geo.quoteStroops !== null;

      return `
        <form id="join-stash-form" class="hc-composer">
          <div class="hc-compose-row">
            <label class="hc-input-wrap" title="Goods order amount in TUSDC">
              <span>$</span>
              <input
                id="join-goods-amount"
                name="goodsAmountTusdc"
                type="number"
                step="0.01"
                min="0.01"
                value="${escapeHtml(state.joinForm.goodsAmountTusdc)}"
                ${busy ? 'disabled' : ''}
                required
              />
            </label>

            <label class="hc-passkey-check" title="Use a disposable per-stash Stellar wallet that auto-signs and merges back when settled">
              <input id="join-use-ephemeral" type="checkbox" ${state.joinForm.useEphemeralWallet ? 'checked' : ''} ${busy ? 'disabled' : ''} />
              <span>Ephemeral</span>
            </label>

            ${
              isWebAuthnSupported()
                ? `
                  <label class="hc-passkey-check" title="Register Touch ID / Passkey for doorstep receipt">
                    <input id="join-register-passkey" type="checkbox" ${state.joinForm.registerPasskey ? 'checked' : ''} ${busy ? 'disabled' : ''} />
                    <span>Passkey</span>
                  </label>
                `
                : ''
            }

            <div style="flex:1;"></div>

            <button type="submit" id="btn-join-stash" class="hc-btn hc-btn-primary" ${canJoin ? '' : 'disabled'}>
              ${
                busy
                  ? escapeHtml(state.busyLabel)
                  : totalPull !== null
                    ? `Join · $${formatTusdc(totalPull)}`
                    : 'Join Stash'
              }
            </button>
          </div>
          <div class="hc-compose-hint">
            <span>As ${escapeHtml(activeName)}${state.joinForm.useEphemeralWallet ? ' (ephemeral session)' : ''} · ${cls.ring === 'Outside' ? 'Move pin inside rings on map' : 'Tap map to move pin'}</span>
            <span>${state.geo.quoteStroops !== null ? `+$${formatTusdc(state.geo.quoteStroops)} freight` : ''}</span>
          </div>
        </form>
      `;
    }

    const nextBuyerRole = state.sandbox
      ? ['buyer1', 'buyer2', 'buyer3'].find(
          (rid) =>
            state.sandbox.actors[rid] &&
            !findBuyerLegForParent(stash, state.sandbox.actors[rid].publicKey)
        )
      : null;

    return `
      <div class="hc-composer">
        <div class="hc-compose-row" style="justify-content:space-between;">
          <span style="font-size:12px;color:var(--fp-muted);">
            ${
              isFull
                ? 'Group is full'
                : pastDeadline
                  ? 'Join window closed'
                  : isOperatorOrRider
                    ? `Pooling (${stash.buyers.length}/${stash.max_buyers} joined)`
                    : `${escapeHtml(activeName)} joined`
            }
          </span>
          <div style="display:flex;gap:6px;">
            ${
              nextBuyerRole && !isFull && !pastDeadline
                ? `<button type="button" class="hc-btn hc-btn-primary" data-switch-role="${nextBuyerRole}" ${busy ? 'disabled' : ''}>Switch to ${escapeHtml(state.sandbox.actors[nextBuyerRole].label)}</button>`
                : ''
            }
            ${
              isFull || pastDeadline
                ? `<button type="button" class="hc-btn hc-btn-primary" id="btn-lock-stash-composer" ${busy ? 'disabled' : ''}>Lock Stash</button>`
                : ''
            }
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="hc-composer">
      <div class="hc-compose-row" style="justify-content:space-between;">
        <span class="mono" style="font-size:11px;color:var(--fp-muted);">
          Acting as ${escapeHtml(activeName)}
        </span>
        <button type="button" class="hc-btn" id="btn-refresh-stash" ${busy ? 'disabled' : ''}>
          Refresh on-chain
        </button>
      </div>
    </div>
  `;
}

function renderStashesTab() {
  const rows = [];
  for (let i = state.stashCount; i >= 1; i--) {
    const sum = state.stashSummaries[i];
    const selected = i === state.selectedStashId ? 'is-selected' : '';
    rows.push(`
      <li class="fp-row ${selected}" data-select-stash="${i}">
        <div class="fp-row-top">
          <span>STASH #${i} · ${escapeHtml(sum ? friendlyStatus(sum.status).toUpperCase() : 'ON-CHAIN')}</span>
          <span>${sum ? `${sum.buyersCount}/${sum.maxBuyers} buyers` : ''}</span>
        </div>
        <div class="fp-row-main">
          <strong>${escapeHtml(sum ? sum.routeName : `Group Run #${i}`)}</strong>
          <span style="color:var(--fp-muted);">→</span>
        </div>
        ${
          sum
            ? `<div class="fp-row-sub num">Goods $${formatTusdc(sum.totalGoods)} · Base freight $${formatTusdc(sum.riderBaseFee)}</div>`
            : ''
        }
      </li>
    `);
  }

  return `
    <div class="fp-scroll">
      <div class="fp-section-bar">
        <span>${state.stashCount} on-chain stashes</span>
        <button type="button" class="hc-btn" id="btn-open-create-list">+ New Stash</button>
      </div>
      <ul class="fp-list">
        ${rows.join('') || '<li class="fp-row"><div class="fp-row-sub">No stashes yet.</div></li>'}
      </ul>
    </div>
  `;
}

function renderCreateTab(activeSigner) {
  const form = state.createForm;
  const busy = Boolean(state.busyLabel);
  const distPct = Math.round((Number(form.distributor_bps) || 0) / 100);
  const outerMult = ((Number(form.outer_fee_bps) || 15000) / 10000).toFixed(2);

  const presetsHtml = CORRIDOR_PRESETS.map((p) => {
    const active = form.presetId === p.id ? 'is-active' : '';
    const title = p.name.includes('·') ? p.name.split('·').slice(1).join('·').trim() : p.name;
    return `
      <button type="button" class="fp-preset-btn ${active}" data-create-preset="${p.id}">
        <div class="fp-preset-title">${escapeHtml(title)}</div>
        <div class="fp-preset-sub">${escapeHtml(p.subtitle)}</div>
      </button>
    `;
  }).join('');

  return `
    <div class="fp-scroll">
      <div class="fp-section-bar">
        <span>New Corridor Stash</span>
        <button type="button" class="hc-btn" id="btn-cancel-create">Back</button>
      </div>
      <form id="create-stash-form" class="fp-create-wrap">
        <div class="fp-preset-list">${presetsHtml}</div>

        <div class="fp-form-grid">
          <label class="fp-field">
            <span>Scope</span>
            <select name="scope">
              <option value="CrossWard" ${form.scope === 'CrossWard' ? 'selected' : ''}>CrossWard</option>
              <option value="CrossRegion" ${form.scope === 'CrossRegion' ? 'selected' : ''}>CrossRegion</option>
              <option value="CrossCountry" ${form.scope === 'CrossCountry' ? 'selected' : ''}>CrossCountry</option>
            </select>
          </label>
          <label class="fp-field">
            <span>Base Freight ($)</span>
            <input type="text" name="rider_base_fee_tusdc" value="${escapeHtml(form.rider_base_fee_tusdc)}" required />
          </label>
          <label class="fp-field">
            <span>Max Buyers</span>
            <input type="number" name="max_buyers" min="1" max="500" value="${escapeHtml(form.max_buyers)}" required />
          </label>
          <label class="fp-field">
            <span>Outer Multiplier</span>
            <input type="number" step="0.05" name="outer_mult" min="1" max="5" value="${outerMult}" required />
          </label>
        </div>

        <details class="fp-details">
          <summary>Deadlines, coordinates &amp; accounts</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <div class="fp-form-grid">
              <label class="fp-field">
                <span>Distributor (%)</span>
                <input type="number" name="distributor_pct" min="0" max="100" value="${distPct}" required />
              </label>
              <label class="fp-field">
                <span>Join window (s)</span>
                <input type="number" name="pooling_offset_sec" min="30" value="${escapeHtml(form.pooling_offset_sec)}" required />
              </label>
              <label class="fp-field">
                <span>Delivery (s)</span>
                <input type="number" name="delivery_offset_sec" min="60" value="${escapeHtml(form.delivery_offset_sec)}" required />
              </label>
              <label class="fp-field">
                <span>Grace cutoff (s)</span>
                <input type="number" name="grace_offset_sec" min="60" value="${escapeHtml(form.grace_offset_sec)}" required />
              </label>
              <label class="fp-field">
                <span>Dest Lat</span>
                <input type="text" name="to_lat" value="${escapeHtml(form.to_lat)}" required />
              </label>
              <label class="fp-field">
                <span>Dest Lon</span>
                <input type="text" name="to_lon" value="${escapeHtml(form.to_lon)}" required />
              </label>
              <label class="fp-field">
                <span>Core (m)</span>
                <input type="number" name="to_core_m" min="100" value="${escapeHtml(form.to_core_m)}" required />
              </label>
              <label class="fp-field">
                <span>Outer (m)</span>
                <input type="number" name="to_outer_m" min="100" value="${escapeHtml(form.to_outer_m)}" required />
              </label>
            </div>
            <label class="fp-field">
              <span>Supplier</span>
              <input type="text" name="supplier" class="mono" value="${escapeHtml(form.supplier)}" required />
            </label>
            <label class="fp-field">
              <span>Rider</span>
              <input type="text" name="rider" class="mono" value="${escapeHtml(form.rider)}" required />
            </label>
            <label class="fp-field">
              <span>Distributor</span>
              <input type="text" name="distributor" class="mono" value="${escapeHtml(form.distributor)}" required />
            </label>
          </div>
        </details>

        <button type="submit" class="hc-btn hc-btn-primary" style="width:100%;padding:8px;" ${busy || !activeSigner ? 'disabled' : ''}>
          ${busy ? escapeHtml(state.busyLabel) : activeSigner ? 'Create Stash on Testnet' : 'Setup Demo Accounts First'}
        </button>
      </form>
    </div>
  `;
}

function formatRelativeTime(ts) {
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

function renderSpendingHistorySection(activeSigner) {
  const parentAddr = activeSigner?.publicKey || null;
  const userHistory = parentAddr
    ? loadSpendingHistory().filter(
        (item) => item.parentPublicKey === parentAddr || item.address === parentAddr
      )
    : [];
  const filter = state.historyFilter || 'all';
  const filtered =
    filter === 'all'
      ? userHistory
      : userHistory.filter((item) => item.walletType === filter);

  const rowsHtml =
    filtered.length > 0
      ? filtered
          .map((item) => {
            const typeTag =
              item.walletType === 'ephemeral'
                ? '<span class="wallet-tag is-sponsored">Ephemeral</span>'
                : '<span class="wallet-tag">Non-custodial</span>';
            const stashBtn = item.stashId
              ? `<button type="button" class="history-stash-btn" data-select-stash="${item.stashId}">#${item.stashId}</button>`
              : '';
            const txLink = item.hash
              ? `<a class="hc-link" href="${txExplorerUrl(item.hash)}" target="_blank" rel="noreferrer">tx ↗</a>`
              : '';
            const dirClass =
              item.direction === 'in'
                ? 'is-in'
                : item.direction === 'transfer'
                  ? 'is-transfer'
                  : 'is-out';

            return `
              <div class="history-row">
                <div class="history-row-top">
                  <span class="history-label">${escapeHtml(item.label)}</span>
                  <span class="history-amt ${dirClass}">${escapeHtml(item.amountDisplay)}</span>
                </div>
                <div class="history-row-meta">
                  <span class="history-meta-left">
                    ${typeTag}
                    ${stashBtn}
                    <span>${escapeHtml(cleanLabel(item.actor, 'Account'))}</span>
                    <span>·</span>
                    <span>${formatRelativeTime(item.ts)}</span>
                  </span>
                  <span>${txLink}</span>
                </div>
              </div>
            `;
          })
          .join('')
      : `
        <div class="wallet-empty">
          ${
            !parentAddr
              ? 'Connect Varial (Freighter) or start Demo Roles to view spending history.'
              : userHistory.length === 0
                ? `No spending activity recorded yet for ${escapeHtml(cleanLabel(activeSigner?.label, 'this account'))}.`
                : 'No entries match this wallet filter.'
          }
        </div>
      `;

  return `
    <div class="wallet-section">
      <div class="wallet-section-head">
        <span>Spending history (${filtered.length})</span>
        ${
          userHistory.length > 0
            ? '<button type="button" class="wallet-mini-btn" id="btn-clear-history">Clear</button>'
            : ''
        }
      </div>
      <div class="history-filters">
        <div class="history-filter-group" role="group" aria-label="Filter spending history">
          <button type="button" class="history-filter-btn ${filter === 'all' ? 'is-active' : ''}" data-history-filter="all">All</button>
          <button type="button" class="history-filter-btn ${filter === 'non-custodial' ? 'is-active' : ''}" data-history-filter="non-custodial">Non-custodial</button>
          <button type="button" class="history-filter-btn ${filter === 'ephemeral' ? 'is-active' : ''}" data-history-filter="ephemeral">Ephemeral</button>
        </div>
      </div>
      ${rowsHtml}
    </div>
  `;
}

function renderWalletsTab(activeSigner) {
  const allEphemerals = listAllEphemeralRecords();
  const parentAddr = activeSigner?.publicKey || null;
  const myEphemerals = parentAddr
    ? allEphemerals.filter((e) => e.parentPublicKey === parentAddr)
    : [];
  const otherEphemerals = parentAddr
    ? allEphemerals.filter((e) => e.parentPublicKey !== parentAddr)
    : allEphemerals;

  const balMap = state.walletBalances.byAddress;
  const parentInfo = parentAddr ? balMap[parentAddr] : null;
  const parentTusdc = parentInfo?.tusdc ?? state.activeBalance;
  const parentXlm = parentInfo?.xlm ?? null;

  let activeEphTusdc = 0n;
  let activeEphXlm = 0;
  let activeEphCount = 0;
  for (const eph of myEphemerals) {
    if (eph.status === 'active') {
      activeEphCount += 1;
      const info = balMap[eph.publicKey];
      if (info?.tusdc !== null && info?.tusdc !== undefined) {
        activeEphTusdc += info.tusdc;
      }
      if (info?.xlm) {
        const n = Number(info.xlm);
        if (Number.isFinite(n)) activeEphXlm += n;
      }
    }
  }

  const busy = Boolean(state.busyLabel);
  const modeLabel =
    activeSigner?.mode === 'freighter'
      ? 'Varial (non-custodial)'
      : activeSigner
        ? `${activeSigner.label} (non-custodial)`
        : 'Not connected';

  const renderEphemeralRow = (eph, allowSweep) => {
    const info = balMap[eph.publicKey];
    const isActive = eph.status === 'active';
    const statusLabel = isActive ? 'Active' : 'Merged';
    const tusdcStr =
      info && info.tusdc !== null && info.tusdc !== undefined
        ? `$${formatTusdc(info.tusdc)}`
        : isActive
          ? '—'
          : '$0.00';
    const xlmStr =
      info && info.exists
        ? `${formatXlm(info.xlm)} XLM`
        : isActive
          ? '—'
          : '0.00 XLM (closed)';
    const sponsoredBadge =
      info?.numSponsored > 0
        ? '<span class="wallet-tag is-sponsored">Sponsored reserve</span>'
        : '';

    return `
      <div class="wallet-row ${isActive ? '' : 'is-closed'}">
        <div class="wallet-row-top">
          <div class="wallet-row-title">
            <span class="wallet-name">Stash #${eph.stashId}</span>
            <span class="wallet-tag ${isActive ? 'is-live' : 'is-closed'}">${statusLabel}</span>
            ${sponsoredBadge}
          </div>
          <div class="wallet-bal-col">
            <span class="wallet-bal-usdc">${tusdcStr}</span>
            <span class="wallet-bal-xlm">${xlmStr}</span>
          </div>
        </div>
        <div class="wallet-row-meta">
          <span class="wallet-addr-wrap">
            <span>${escapeHtml(eph.parentLabel || 'Buyer')}</span>
            <span>·</span>
            <a class="hc-link" href="${accountExplorerUrl(eph.publicKey)}" target="_blank" rel="noreferrer">${shortAddr(eph.publicKey, 6, 5)}</a>
          </span>
          <span class="wallet-row-actions">
            <button type="button" class="wallet-mini-btn" data-select-stash="${eph.stashId}">Open</button>
            ${
              allowSweep && isActive
                ? `<button type="button" class="wallet-mini-btn is-accent" data-sweep-ephemeral-stash="${eph.stashId}" ${busy ? 'disabled' : ''}>Sweep &amp; merge</button>`
                : ''
            }
          </span>
        </div>
      </div>
    `;
  };

  return `
    <div class="wallet-tab">
      <div class="wallet-summary-strip">
        <div class="wallet-summary-cell">
          <span class="wallet-summary-k">Non-custodial</span>
          <span class="wallet-summary-v">${parentTusdc !== null && parentTusdc !== undefined ? `$${formatTusdc(parentTusdc)}` : '—'}</span>
          <span class="wallet-summary-sub">${parentXlm !== null ? `${formatXlm(parentXlm)} XLM` : '— XLM'}</span>
        </div>
        <div class="wallet-summary-cell">
          <span class="wallet-summary-k">Ephemeral (${activeEphCount} active)</span>
          <span class="wallet-summary-v">$${formatTusdc(activeEphTusdc)}</span>
          <span class="wallet-summary-sub">${activeEphXlm > 0 ? `${formatXlm(String(activeEphXlm))} XLM` : '0.00 XLM'}</span>
        </div>
        <button type="button" class="hc-btn" id="btn-refresh-wallets" ${state.walletBalances.loading ? 'disabled' : ''}>
          ${state.walletBalances.loading ? 'Syncing…' : 'Refresh'}
        </button>
      </div>

      <div class="wallet-section">
        <div class="wallet-section-head">
          <span>Non-custodial wallet</span>
          ${
            parentInfo?.numSponsoring > 0
              ? `<span class="wallet-tag is-sponsored">Sponsoring ${parentInfo.numSponsoring}</span>`
              : ''
          }
        </div>
        ${
          activeSigner
            ? `
              <div class="wallet-row is-primary">
                <div class="wallet-row-top">
                  <div class="wallet-row-title">
                    <span class="wallet-name">${escapeHtml(modeLabel)}</span>
                  </div>
                  <div class="wallet-bal-col">
                    <span class="wallet-bal-usdc">${parentTusdc !== null && parentTusdc !== undefined ? `$${formatTusdc(parentTusdc)} TUSDC` : '—'}</span>
                    <span class="wallet-bal-xlm">${parentXlm !== null ? `${formatXlm(parentXlm)} XLM` : '— XLM'}</span>
                  </div>
                </div>
                <div class="wallet-row-meta">
                  <a class="hc-link" href="${accountExplorerUrl(activeSigner.publicKey)}" target="_blank" rel="noreferrer">${shortAddr(activeSigner.publicKey, 8, 6)}</a>
                  <span class="wallet-row-actions">
                    <button type="button" class="wallet-mini-btn" id="btn-wallet-copy-addr" data-copy-addr="${escapeHtml(activeSigner.publicKey)}">Copy</button>
                    <button type="button" class="wallet-mini-btn is-accent" id="btn-wallet-mint-tusdc" ${busy ? 'disabled' : ''}>+1,000 TUSDC</button>
                  </span>
                </div>
              </div>
            `
            : `
              <div class="wallet-empty">
                No wallet connected. Open the account menu above to start Demo Roles or connect Varial (Freighter).
              </div>
            `
        }
      </div>

      <div class="wallet-section">
        <div class="wallet-section-head">
          <span>Ephemeral session wallets (${myEphemerals.length})</span>
          <span class="wallet-section-hint">Per-stash · auto-swept on settle</span>
        </div>
        ${
          myEphemerals.length > 0
            ? myEphemerals.map((eph) => renderEphemeralRow(eph, true)).join('')
            : `
              <div class="wallet-empty">
                No ephemeral wallets yet for this account. Join a Stash with "Ephemeral session wallet" checked to create one.
              </div>
            `
        }
      </div>

      ${
        otherEphemerals.length > 0
          ? `
            <div class="wallet-section">
              <details class="wallet-dropdown">
                <summary class="wallet-section-head wallet-dropdown-summary">
                  <span>Other Demo Role ephemerals (${otherEphemerals.length})</span>
                  <span class="wallet-dropdown-caret" aria-hidden="true">▾</span>
                </summary>
                <div class="wallet-dropdown-body">
                  ${otherEphemerals.map((eph) => renderEphemeralRow(eph, false)).join('')}
                </div>
              </details>
            </div>
          `
          : ''
      }

      ${renderSpendingHistorySection(activeSigner)}
    </div>
  `;
}

function renderFieldPad(activeSigner) {
  const stash = state.stash;
  const statusKey = String(stash?.status || '').toLowerCase();
  const routeName = stash ? inferRouteName(stash) : 'Soroban Testnet';

  const bannerHtml = state.error
    ? `
      <div class="fp-banner is-error">
        <span>${escapeHtml(state.error)}</span>
        <button type="button" class="fp-banner-close" id="btn-dismiss-error">×</button>
      </div>
    `
    : state.notice
      ? `
        <div class="fp-banner is-notice">
          <span>${escapeHtml(state.notice)}</span>
          <button type="button" class="fp-banner-close" id="btn-dismiss-notice">×</button>
        </div>
      `
      : '';

  const activeEphCount = listAllEphemeralRecords().filter(
    (e) => e.status === 'active' && (!activeSigner || e.parentPublicKey === activeSigner.publicKey)
  ).length;

  let bodyHtml = '';
  if (state.activeTab === 'create') {
    bodyHtml = renderCreateTab(activeSigner);
  } else if (state.activeTab === 'stashes') {
    bodyHtml = renderStashesTab();
  } else if (state.activeTab === 'wallets') {
    bodyHtml = renderWalletsTab(activeSigner);
  } else {
    bodyHtml = renderChatTab(activeSigner);
  }

  return `
    <aside class="fp-card" aria-label="Field pad">
      <div class="fp-card-head">
        <h1 class="fp-card-title">Field pad</h1>
        <span class="fp-status-tag is-${statusKey}">${escapeHtml(friendlyStatus(stash?.status))}</span>
      </div>

      <div class="fp-now-row">
        <div class="fp-now-left">
          <span class="fp-now-label">NOW</span>
          <span class="fp-now-value">${stash ? `Stash #${stash.id} · ${escapeHtml(routeName)}` : 'Loading…'}</span>
        </div>
      </div>

      <div class="fp-tabs" role="tablist">
        <button type="button" class="fp-tab ${state.activeTab === 'chat' ? 'is-active' : ''}" data-fp-tab="chat">
          Chat
        </button>
        <button type="button" class="fp-tab ${state.activeTab === 'stashes' || state.activeTab === 'create' ? 'is-active' : ''}" data-fp-tab="stashes">
          Stashes (${state.stashCount})
        </button>
        <button type="button" class="fp-tab ${state.activeTab === 'wallets' ? 'is-active' : ''}" data-fp-tab="wallets">
          Wallets${activeEphCount > 0 ? ` (${activeEphCount})` : ''}
        </button>
      </div>

      ${bannerHtml}
      ${bodyHtml}
    </aside>
  `;
}

// =========================================================
// MAIN RENDER & EVENT BINDING
// =========================================================
function render() {
  const root = document.getElementById('app');
  if (!root) return;

  const activeSigner = getActiveSigner();
  root.innerHTML = `
    <div class="app-shell">
      ${renderHeader(activeSigner)}
      <main class="app-stage ${state.panelHidden ? 'is-panel-hidden' : ''}">
        ${renderMapColumn()}
        ${renderFieldPad(activeSigner)}
      </main>
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  // Header stash dropdown
  const select = document.getElementById('hdr-stash-select');
  if (select) {
    select.addEventListener('change', () => {
      const id = Number(select.value);
      if (id && id !== state.selectedStashId) {
        state.activeTab = 'chat';
        loadStashData(id);
      }
    });
  }

  // Open create form
  ['btn-open-create', 'btn-open-create-list'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('click', () => {
        state.activeTab = 'create';
        state.panelHidden = false;
        render();
      });
    }
  });

  const cancelCreate = document.getElementById('btn-cancel-create');
  if (cancelCreate) {
    cancelCreate.addEventListener('click', () => {
      state.activeTab = 'chat';
      render();
    });
  }

  // Account popover toggle
  const acctToggle = document.getElementById('btn-account-toggle');
  if (acctToggle) {
    acctToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      state.showAccountMenu = !state.showAccountMenu;
      render();
    });
  }

  document.querySelectorAll('[data-wallet-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.walletMode = btn.dataset.walletMode;
      state.activeBalance = null;
      render();
      refreshActiveBalance();
    });
  });

  document.querySelectorAll('[data-switch-role]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.sandbox) return;
      state.sandbox.activeRole = btn.dataset.switchRole;
      saveSandbox(state.sandbox);
      state.showAccountMenu = false;
      state.activeBalance = null;
      render();
      refreshActiveBalance();
    });
  });

  ['btn-setup-sandbox', 'btn-setup-sandbox-composer'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', handleSetupSandbox);
  });

  const resetBtn = document.getElementById('btn-reset-sandbox');
  if (resetBtn) resetBtn.addEventListener('click', handleResetSandbox);

  const freighterBtn = document.getElementById('btn-connect-freighter');
  if (freighterBtn) freighterBtn.addEventListener('click', handleConnectFreighter);

  const mintBtn = document.getElementById('btn-mint-tusdc');
  if (mintBtn) mintBtn.addEventListener('click', handleMintTusdc);

  // Map mode S / M
  document.querySelectorAll('[data-map-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mapMode = btn.dataset.mapMode;
      render();
    });
  });

  // Watch / Show Field Pad
  const togglePanel = document.getElementById('btn-toggle-panel');
  if (togglePanel) {
    togglePanel.addEventListener('click', () => {
      state.panelHidden = !state.panelHidden;
      render();
    });
  }

  // Interactive map SVG click -> live Soroban geo-quote
  const mapSvg = document.getElementById('field-pad-map-svg');
  if (mapSvg && state.stash?.status === 'Pooling') {
    mapSvg.addEventListener('click', (e) => {
      const rect = mapSvg.getBoundingClientRect();
      const svgX = ((e.clientX - rect.left) / rect.width) * MAP_W;
      const svgY = ((e.clientY - rect.top) / rect.height) * MAP_H;
      const maxMeters = Number(mapSvg.dataset.maxMeters) || 5000;
      const dxM = ((svgX - MAP_CX) / MAP_MAX_RX) * maxMeters;
      const dyM = ((MAP_CY - svgY) / MAP_MAX_RY) * maxMeters;
      const { lat_e6, lon_e6 } = offsetMetersToCoords(state.stash.to_zone, dxM, dyM);
      handleGeoPick(lat_e6, lon_e6);
    });
  }

  document.querySelectorAll('[data-geo-preset-lat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      handleGeoPick(Number(btn.dataset.geoPresetLat), Number(btn.dataset.geoPresetLon));
    });
  });

  // Field Pad tabs
  document.querySelectorAll('[data-fp-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.fpTab;
      render();
      if (state.activeTab === 'wallets') {
        refreshWalletBalances();
      }
    });
  });

  // Wallets tab actions
  const refreshWalletsBtn = document.getElementById('btn-refresh-wallets');
  if (refreshWalletsBtn) {
    refreshWalletsBtn.addEventListener('click', () => refreshWalletBalances());
  }

  const walletMintBtn = document.getElementById('btn-wallet-mint-tusdc');
  if (walletMintBtn) {
    walletMintBtn.addEventListener('click', handleMintTusdc);
  }

  const copyAddrBtn = document.getElementById('btn-wallet-copy-addr');
  if (copyAddrBtn) {
    copyAddrBtn.addEventListener('click', async () => {
      const addr = copyAddrBtn.dataset.copyAddr;
      if (!addr) return;
      try {
        await navigator.clipboard.writeText(addr);
        copyAddrBtn.textContent = 'Copied';
        setTimeout(() => {
          if (copyAddrBtn.isConnected) copyAddrBtn.textContent = 'Copy';
        }, 1200);
      } catch {
        // ignore clipboard error
      }
    });
  }

  document.querySelectorAll('[data-history-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.historyFilter = btn.dataset.historyFilter;
      render();
    });
  });

  const clearHistBtn = document.getElementById('btn-clear-history');
  if (clearHistBtn) {
    clearHistBtn.addEventListener('click', () => {
      const active = getActiveSigner();
      clearSpendingHistory(active?.publicKey || null);
      render();
    });
  }

  // Dismiss banners
  const dismissErr = document.getElementById('btn-dismiss-error');
  if (dismissErr) {
    dismissErr.addEventListener('click', () => {
      state.error = null;
      render();
    });
  }
  const dismissNotice = document.getElementById('btn-dismiss-notice');
  if (dismissNotice) {
    dismissNotice.addEventListener('click', () => {
      state.notice = null;
      render();
    });
  }

  // Stashes list selection
  document.querySelectorAll('[data-select-stash]').forEach((row) => {
    row.addEventListener('click', () => {
      const id = Number(row.dataset.selectStash);
      state.activeTab = 'chat';
      loadStashData(id);
    });
  });

  // Create stash preset & form
  document.querySelectorAll('[data-create-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.createForm = buildDefaultCreateForm(btn.dataset.createPreset, state.sandbox);
      render();
    });
  });

  const createForm = document.getElementById('create-stash-form');
  if (createForm) {
    createForm.addEventListener('submit', (e) => {
      e.preventDefault();
      handleCreateStashSubmit(readCreateFormValues(createForm, state.createForm));
    });
  }

  // Join stash composer
  const goodsInput = document.getElementById('join-goods-amount');
  if (goodsInput) {
    goodsInput.addEventListener('input', () => {
      state.joinForm.goodsAmountTusdc = goodsInput.value;
      const btn = document.getElementById('btn-join-stash');
      if (btn && state.geo.quoteStroops !== null) {
        try {
          const g = parseTusdc(goodsInput.value);
          if (g > 0n) {
            btn.textContent = `Join · $${formatTusdc(g + state.geo.quoteStroops)}`;
            btn.disabled = false;
            return;
          }
        } catch {
          // invalid number
        }
        btn.disabled = true;
      }
    });
  }

  const ephCheck = document.getElementById('join-use-ephemeral');
  if (ephCheck) {
    ephCheck.addEventListener('change', () => {
      state.joinForm.useEphemeralWallet = ephCheck.checked;
      render();
    });
  }

  const passkeyCheck = document.getElementById('join-register-passkey');
  if (passkeyCheck) {
    passkeyCheck.addEventListener('change', () => {
      state.joinForm.registerPasskey = passkeyCheck.checked;
    });
  }

  const joinForm = document.getElementById('join-stash-form');
  if (joinForm) {
    joinForm.addEventListener('submit', (e) => {
      e.preventDefault();
      handleJoinStashSubmit();
    });
  }

  // Contract actions inside chat stream
  ['btn-lock-stash', 'btn-lock-stash-composer'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', handleLockStash);
  });

  document.querySelectorAll('[data-claim-savings-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => handleClaimSavings(btn.dataset.claimSavingsBuyer));
  });

  const attestOrigin = document.getElementById('btn-attest-origin');
  if (attestOrigin) attestOrigin.addEventListener('click', handleAttestOriginHandover);

  document.querySelectorAll('[data-attest-wallet-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => handleAttestBuyerDelivery(btn.dataset.attestWalletBuyer));
  });

  document.querySelectorAll('[data-attest-passkey-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => handleAttestBuyerDeliveryPasskey(btn.dataset.attestPasskeyBuyer));
  });

  document.querySelectorAll('[data-release-delivery-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => handleReleaseBuyerDelivery(btn.dataset.releaseDeliveryBuyer));
  });

  document.querySelectorAll('[data-claim-refund-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => handleClaimRefund(btn.dataset.claimRefundBuyer));
  });

  document.querySelectorAll('[data-sweep-ephemeral-stash]').forEach((btn) => {
    btn.addEventListener('click', () =>
      handleManualSweepEphemeral(Number(btn.dataset.sweepEphemeralStash))
    );
  });

  const refreshBtn = document.getElementById('btn-refresh-stash');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      loadStashData(state.selectedStashId);
      refreshActiveBalance();
    });
  }
}

// Close account popover on outside click
document.addEventListener('click', (e) => {
  if (!state.showAccountMenu) return;
  const pop = document.getElementById('account-popover');
  const toggle = document.getElementById('btn-account-toggle');
  if (pop && !pop.contains(e.target) && toggle && !toggle.contains(e.target)) {
    state.showAccountMenu = false;
    render();
  }
});

// Live countdown ticker
setInterval(() => {
  tickTimelineCountdowns();
}, 1000);

// Boot
render();
loadStashData(1);
refreshActiveBalance();
