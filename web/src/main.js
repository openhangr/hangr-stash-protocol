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
  createStash,
  formatTusdc,
  getPasskeyChallenge,
  getStash,
  getStashCount,
  getTokenBalance,
  joinAndFund,
  lockStash,
  mintTestUsdc,
  parseTusdc,
  quoteDeliveryDeposit,
  releaseBuyerDelivery,
  releaseOriginHandover,
} from './soroban.js';
import {
  getStoredPasskey,
  registerPasskey,
  signDeliveryChallenge,
} from './passkey.js';
import { getSamplePinsForZone } from './presets.js';
import { bindGeoMapEvents, renderGeoMapCard } from './components/geoMap.js';
import { renderPoolingPanel } from './components/poolingPanel.js';
import { renderFulfillmentPanel } from './components/fulfillmentPanel.js';
import {
  renderTimelineAndRefundPanel,
  tickTimelineCountdowns,
} from './components/timelineBar.js';
import {
  buildDefaultCreateForm,
  readCreateFormValues,
  renderCreateStashCard,
} from './components/createStash.js';
import {
  SANDBOX_ROLES,
  clearSandbox,
  connectFreighter,
  getFreighterSigner,
  getSandboxSigner,
  loadSandbox,
  saveSandbox,
  setupSandboxActors,
} from './wallet.js';

const MINT_AMOUNT_STROOPS = 1_000_000_000n; // 1,000 TUSDC (6 decimals)

const initialSandbox = loadSandbox();

const state = {
  walletMode: 'sandbox', // 'sandbox' | 'freighter'
  sandbox: initialSandbox,
  freighterAddress: null,
  activeBalance: null,

  stashCount: 0,
  selectedStashId: 1,
  stash: null,
  contractBalance: null,

  showCreateForm: false,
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
  },

  loadingStash: false,
  busyLabel: null,
  error: null,
  notice: null,

  txLog: [],
};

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
        return `Sandbox ${role.label}`;
      }
    }
  }
  const smoke = CONFIG.smokeRun?.participants;
  if (smoke) {
    for (const [k, v] of Object.entries(smoke)) {
      if (v === address) return `Demo ${k}`;
    }
  }
  return null;
}

function findSandboxRoleIdForAddress(address) {
  if (!address || state.walletMode !== 'sandbox' || !state.sandbox?.actors) return null;
  for (const role of SANDBOX_ROLES) {
    if (state.sandbox.actors[role.id]?.publicKey === address) {
      return role.id;
    }
  }
  return null;
}

function formatCoords(latE6, lonE6) {
  return `${(latE6 / 1e6).toFixed(4)}, ${(lonE6 / 1e6).toFixed(4)}`;
}

function formatTimestamp(sec) {
  if (!sec) return '—';
  const d = new Date(sec * 1000);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function pushTxLog(entry) {
  state.txLog.unshift({
    id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    time: new Date().toLocaleTimeString(),
    ...entry,
  });
  render();
}

function statusPillClass(status) {
  const key = String(status || '').toLowerCase();
  if (key === 'completed') return 'pill-completed';
  if (key === 'pooling') return 'pill-pooling';
  if (key === 'locked') return 'pill-locked';
  if (key === 'partiallysettled') return 'pill-partiallysettled';
  if (key === 'cancelled') return 'pill-cancelled';
  return 'pill-neutral';
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

      // Initialize geo-map picker to a Core pin inside the loaded stash's destination zone
      const corePin = getSamplePinsForZone(state.stash.to_zone)[0];
      state.geo = {
        lat_e6: corePin.lat_e6,
        lon_e6: corePin.lon_e6,
        quoteLoading: false,
        quoteStroops: null,
        quoteError: null,
      };
    } else {
      state.stash = null;
    }
  } catch (err) {
    state.error = `Failed to load stash from Stellar Testnet: ${err.message || err}`;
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

async function handleCreateStashSubmit(formValues) {
  const signer = getActiveSigner();
  if (!signer) {
    state.error = 'Set up Sandbox actors or connect Freighter first.';
    render();
    return;
  }

  state.createForm = formValues;
  state.error = null;
  state.notice = null;
  state.busyLabel = 'Creating Stash on Testnet…';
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

    if (
      !Number.isFinite(toLatE6) ||
      !Number.isFinite(toLonE6) ||
      !Number.isFinite(fromLatE6) ||
      !Number.isFinite(fromLonE6)
    ) {
      throw new Error('Enter valid decimal latitude and longitude coordinates.');
    }

    const riderBaseFee = parseTusdc(formValues.rider_base_fee_tusdc);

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
      rider_base_fee: riderBaseFee,
      max_buyers: Number(formValues.max_buyers),
      pooling_deadline: nowSec + poolingOffset,
      delivery_deadline: nowSec + deliveryOffset,
      grace_deadline: nowSec + graceOffset,
    };

    const res = await createStash(params, signer);
    pushTxLog({
      action: `create_stash(#${res.stashId}, ${params.scope})`,
      actor: signer.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    state.showCreateForm = false;
    state.notice = `Created Stash #${res.stashId} (${params.scope}) on Stellar Testnet! Click the Geo-Fence map below to test live quotes.`;
    await loadStashData(res.stashId);
  } catch (err) {
    state.error = err.message || String(err);
    pushTxLog({
      action: `create_stash(${formValues.scope})`,
      actor: signer.label,
      status: 'FAILED',
      error: state.error,
    });
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleSetupSandbox() {
  state.error = null;
  state.notice = 'Generating & funding 6 Testnet actors via Friendbot (0/6)…';
  state.busyLabel = 'Funding Sandbox…';
  render();
  try {
    state.sandbox = await setupSandboxActors((done, total, label) => {
      state.notice = `Funding Sandbox via Friendbot (${done}/${total}) — ${label} ready`;
      render();
    });
    // Auto-populate beneficiary addresses in Create Stash form if empty
    if (!state.createForm.supplier) {
      state.createForm.supplier = state.sandbox.actors.supplier.publicKey;
    }
    if (!state.createForm.rider) {
      state.createForm.rider = state.sandbox.actors.rider.publicKey;
    }
    if (!state.createForm.distributor) {
      state.createForm.distributor = state.sandbox.actors.distributor.publicKey;
    }
    state.notice = '6 Testnet Sandbox actors funded with XLM. Click "Mint 1,000 TUSDC" or "+ New Stash" to begin.';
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
  clearSandbox();
  state.sandbox = null;
  state.activeBalance = null;
  state.notice = 'Sandbox cleared from localStorage.';
  render();
}

async function handleConnectFreighter() {
  state.error = null;
  state.busyLabel = 'Connecting Freighter…';
  render();
  try {
    state.freighterAddress = await connectFreighter();
    state.notice = `Connected Freighter: ${shortAddr(state.freighterAddress)}`;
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
    state.error = 'Set up Sandbox actors or connect Freighter first.';
    render();
    return;
  }
  state.error = null;
  state.busyLabel = `Minting 1,000 ${CONFIG.tokenSymbol}…`;
  render();
  try {
    const res = await mintTestUsdc(signer.publicKey, MINT_AMOUNT_STROOPS, signer);
    pushTxLog({
      action: `mint(1,000 ${CONFIG.tokenSymbol})`,
      actor: signer.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    state.notice = `Minted 1,000 ${CONFIG.tokenSymbol} to ${signer.label} (${shortAddr(signer.publicKey)}).`;
    await refreshActiveBalance();
  } catch (err) {
    state.error = err.message || String(err);
    pushTxLog({
      action: `mint(1,000 ${CONFIG.tokenSymbol})`,
      actor: signer.label,
      status: 'FAILED',
      error: state.error,
    });
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleJoinStashSubmit() {
  const signer = getActiveSigner();
  if (!signer || !state.stash) {
    state.error = 'Set up Sandbox actors or connect Freighter first.';
    render();
    return;
  }

  state.error = null;
  state.notice = null;

  let goodsAmount;
  try {
    goodsAmount = parseTusdc(state.joinForm.goodsAmountTusdc);
    if (goodsAmount <= 0n) throw new Error('Goods amount must be greater than 0.');
  } catch (err) {
    state.error = err.message || String(err);
    render();
    return;
  }

  let passkeyPkBytes = null;
  if (state.joinForm.registerPasskey) {
    state.busyLabel = 'Joining · Waiting for Passkey…';
    render();
    try {
      const pk = await registerPasskey({
        stashId: state.stash.id,
        buyerAddress: signer.publicKey,
        displayName: signer.label,
      });
      passkeyPkBytes = pk.pubkey65Bytes;
    } catch (err) {
      state.busyLabel = null;
      state.error = `Passkey registration failed: ${err.message || err}`;
      render();
      return;
    }
  }

  state.busyLabel = 'Joining & Funding Stash…';
  render();
  try {
    const res = await joinAndFund(
      {
        stashId: state.stash.id,
        buyer: signer.publicKey,
        latE6: state.geo.lat_e6,
        lonE6: state.geo.lon_e6,
        goodsAmount,
        passkeyPkBytes,
      },
      signer
    );
    pushTxLog({
      action: `join_and_fund(#${state.stash.id}${passkeyPkBytes ? ', +Passkey' : ''})`,
      actor: signer.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    state.notice =
      res.status === 'Locked'
        ? `${signer.label} joined Stash #${state.stash.id} — Stash is now LOCKED! Buyers can claim pooling savings below.`
        : `${signer.label} joined Stash #${state.stash.id} (${res.status}).`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
    pushTxLog({
      action: `join_and_fund(#${state.stash.id})`,
      actor: signer.label,
      status: 'FAILED',
      error: state.error,
    });
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleLockStash() {
  const signer = getActiveSigner();
  if (!signer || !state.stash) {
    state.error = 'Set up Sandbox actors or connect Freighter first.';
    render();
    return;
  }

  state.error = null;
  state.notice = null;
  state.busyLabel = 'Locking Stash…';
  render();
  try {
    const res = await lockStash(state.stash.id, signer);
    pushTxLog({
      action: `lock_stash(#${state.stash.id} -> ${res.status})`,
      actor: signer.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    state.notice = `Stash #${state.stash.id} transitioned to ${res.status}.`;
    await loadStashData(state.stash.id);
  } catch (err) {
    state.error = err.message || String(err);
    pushTxLog({
      action: `lock_stash(#${state.stash.id})`,
      actor: signer.label,
      status: 'FAILED',
      error: state.error,
    });
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleClaimSavings(buyerAddress) {
  const signer = getActiveSigner();
  if (!signer || !state.stash) {
    state.error = 'Set up Sandbox actors or connect Freighter first.';
    render();
    return;
  }

  state.error = null;
  state.notice = null;
  state.busyLabel = 'Claiming Savings…';
  render();
  try {
    const res = await claimSavings(state.stash.id, buyerAddress, signer);
    pushTxLog({
      action: `claim_savings(#${state.stash.id}, +${formatTusdc(res.refundedStroops)} ${CONFIG.tokenSymbol})`,
      actor: signer.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    state.notice = `Claimed ${formatTusdc(res.refundedStroops)} ${CONFIG.tokenSymbol} pooling savings to ${signer.label}.`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
    pushTxLog({
      action: `claim_savings(#${state.stash.id})`,
      actor: signer.label,
      status: 'FAILED',
      error: state.error,
    });
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleAttestOriginHandover() {
  const signer = getActiveSigner();
  if (!signer || !state.stash) {
    state.error = 'Set up Sandbox actors or connect Freighter first.';
    render();
    return;
  }

  state.error = null;
  state.notice = null;
  state.busyLabel = 'Attesting Origin Handover…';
  render();
  try {
    const res = await attestOriginHandover(state.stash.id, signer);
    pushTxLog({
      action: `attest_origin_handover(#${state.stash.id})`,
      actor: signer.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    state.notice = `Rider attested origin handover for Stash #${state.stash.id}. Anyone can now release goods payment to Supplier.`;
    await loadStashData(state.stash.id);
  } catch (err) {
    state.error = err.message || String(err);
    pushTxLog({
      action: `attest_origin_handover(#${state.stash.id})`,
      actor: signer.label,
      status: 'FAILED',
      error: state.error,
    });
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleReleaseOriginHandover() {
  const signer = getActiveSigner();
  if (!signer || !state.stash) {
    state.error = 'Set up Sandbox actors or connect Freighter first.';
    render();
    return;
  }

  state.error = null;
  state.notice = null;
  state.busyLabel = 'Releasing Goods to Supplier…';
  render();
  try {
    const res = await releaseOriginHandover(state.stash.id, signer);
    pushTxLog({
      action: `release_origin_handover(#${state.stash.id}, ${formatTusdc(res.payoutStroops)} ${CONFIG.tokenSymbol})`,
      actor: signer.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    state.notice = `Released ${formatTusdc(res.payoutStroops)} ${CONFIG.tokenSymbol} goods payment to Supplier.`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
    pushTxLog({
      action: `release_origin_handover(#${state.stash.id})`,
      actor: signer.label,
      status: 'FAILED',
      error: state.error,
    });
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleAttestBuyerDelivery(buyerAddress) {
  const signer = getActiveSigner();
  if (!signer || !state.stash) {
    state.error = 'Set up Sandbox actors or connect Freighter first.';
    render();
    return;
  }

  state.error = null;
  state.notice = null;
  state.busyLabel = 'Attesting Delivery (Wallet)…';
  render();
  try {
    const res = await attestBuyerDelivery(state.stash.id, buyerAddress, signer);
    pushTxLog({
      action: `attest_buyer_delivery(#${state.stash.id})`,
      actor: signer.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    state.notice = `${signer.label} attested delivery on Stash #${state.stash.id}. Delivery payout is now ready to release.`;
    await loadStashData(state.stash.id);
  } catch (err) {
    state.error = err.message || String(err);
    pushTxLog({
      action: `attest_buyer_delivery(#${state.stash.id})`,
      actor: signer.label,
      status: 'FAILED',
      error: state.error,
    });
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleAttestBuyerDeliveryPasskey(buyerAddress) {
  const signer = getActiveSigner();
  if (!signer || !state.stash) {
    state.error = 'Set up Sandbox actors or connect Freighter first.';
    render();
    return;
  }

  const stored = getStoredPasskey(state.stash.id, buyerAddress);
  if (!stored?.credentialId) {
    state.error = 'No local WebAuthn passkey found in this browser for this buyer on this stash.';
    render();
    return;
  }

  state.error = null;
  state.notice = null;
  state.busyLabel = 'Fetching Passkey Challenge…';
  render();

  try {
    const nonce = BigInt(Date.now());
    const challenge32 = await getPasskeyChallenge(state.stash.id, buyerAddress, nonce);

    state.busyLabel = 'Waiting for Device Passkey…';
    render();
    const { authenticatorData, clientDataJson, signature64 } = await signDeliveryChallenge(
      stored.credentialId,
      challenge32
    );

    state.busyLabel = 'Verifying P-256 Passkey On-Chain…';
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
      action: `attest_buyer_delivery_passkey(#${state.stash.id}, P-256)`,
      actor: `${signer.label} (relayer)`,
      status: 'SUCCESS',
      hash: res.hash,
    });
    state.notice = `On-chain WebAuthn P-256 signature verified for ${shortAddr(buyerAddress)}! Delivery payout is now ready to release.`;
    await loadStashData(state.stash.id);
  } catch (err) {
    state.error = err.message || String(err);
    pushTxLog({
      action: `attest_buyer_delivery_passkey(#${state.stash.id})`,
      actor: signer.label,
      status: 'FAILED',
      error: state.error,
    });
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleReleaseBuyerDelivery(buyerAddress) {
  const signer = getActiveSigner();
  if (!signer || !state.stash) {
    state.error = 'Set up Sandbox actors or connect Freighter first.';
    render();
    return;
  }

  state.error = null;
  state.notice = null;
  state.busyLabel = 'Releasing Delivery Payout…';
  render();
  try {
    const res = await releaseBuyerDelivery(state.stash.id, buyerAddress, signer);
    pushTxLog({
      action: `release_buyer_delivery(#${state.stash.id}, ${formatTusdc(res.feeStroops)} ${CONFIG.tokenSymbol})`,
      actor: signer.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    state.notice = `Released ${formatTusdc(res.feeStroops)} ${CONFIG.tokenSymbol} delivery payout to Rider & Distributor.`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
    pushTxLog({
      action: `release_buyer_delivery(#${state.stash.id})`,
      actor: signer.label,
      status: 'FAILED',
      error: state.error,
    });
  } finally {
    state.busyLabel = null;
    render();
  }
}

async function handleClaimRefund(buyerAddress) {
  const signer = getActiveSigner();
  if (!signer || !state.stash) {
    state.error = 'Set up Sandbox actors or connect Freighter first.';
    render();
    return;
  }

  state.error = null;
  state.notice = null;
  state.busyLabel = 'Claiming Refund…';
  render();
  try {
    const res = await claimRefund(state.stash.id, buyerAddress, signer);
    pushTxLog({
      action: `claim_refund(#${state.stash.id}, +${formatTusdc(res.refundedStroops)} ${CONFIG.tokenSymbol})`,
      actor: signer.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    state.notice = `Refunded ${formatTusdc(res.refundedStroops)} ${CONFIG.tokenSymbol} to ${signer.label}.`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
    pushTxLog({
      action: `claim_refund(#${state.stash.id})`,
      actor: signer.label,
      status: 'FAILED',
      error: state.error,
    });
  } finally {
    state.busyLabel = null;
    render();
  }
}

function renderTopbar() {
  const signer = getActiveSigner();
  const isBusy = Boolean(state.busyLabel);

  let walletControlsHtml = '';
  if (state.walletMode === 'sandbox') {
    if (state.sandbox) {
      const options = SANDBOX_ROLES.map((r) => {
        const selected = state.sandbox.activeRole === r.id ? 'selected' : '';
        const addr = shortAddr(state.sandbox.actors[r.id].publicKey, 4, 4);
        return `<option value="${r.id}" ${selected}>${r.label} (${addr})</option>`;
      }).join('');

      walletControlsHtml = `
        <select id="sandbox-role-select" ${isBusy ? 'disabled' : ''}>
          ${options}
        </select>
        <button class="btn btn-sm btn-ghost" id="btn-copy-addr" title="Copy active public key">Copy</button>
        <span class="balance-chip">
          <span class="muted">${CONFIG.tokenSymbol}:</span>
          <span class="mono">${formatTusdc(state.activeBalance)}</span>
        </span>
        <button class="btn btn-sm btn-green" id="btn-mint" ${isBusy ? 'disabled' : ''}>
          ${state.busyLabel && state.busyLabel.startsWith('Minting') ? state.busyLabel : `Mint 1,000 ${CONFIG.tokenSymbol}`}
        </button>
        <button class="btn btn-sm btn-ghost" id="btn-reset-sandbox" ${isBusy ? 'disabled' : ''}>Reset</button>
      `;
    } else {
      walletControlsHtml = `
        <button class="btn btn-primary" id="btn-setup-sandbox" ${isBusy ? 'disabled' : ''}>
          ${state.busyLabel || 'Setup 6 Testnet Actors (Friendbot)'}
        </button>
      `;
    }
  } else {
    if (state.freighterAddress) {
      walletControlsHtml = `
        <span class="balance-chip mono">${shortAddr(state.freighterAddress)}</span>
        <button class="btn btn-sm btn-ghost" id="btn-copy-addr">Copy</button>
        <span class="balance-chip">
          <span class="muted">${CONFIG.tokenSymbol}:</span>
          <span class="mono">${formatTusdc(state.activeBalance)}</span>
        </span>
        <button class="btn btn-sm btn-green" id="btn-mint" ${isBusy ? 'disabled' : ''}>
          Mint 1,000 ${CONFIG.tokenSymbol}
        </button>
        <button class="btn btn-sm btn-ghost" id="btn-disconnect-freighter">Disconnect</button>
      `;
    } else {
      walletControlsHtml = `
        <button class="btn btn-primary" id="btn-connect-freighter" ${isBusy ? 'disabled' : ''}>
          ${state.busyLabel || 'Connect Freighter'}
        </button>
      `;
    }
  }

  return `
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark">H</div>
        <div>
          <div class="brand-title">Hangr Stash Protocol</div>
          <div class="brand-sub">Zero-Admin Geo-Fenced Collective Commerce · Soroban</div>
        </div>
        <span class="pill pill-testnet">Stellar Testnet</span>
      </div>
      <div class="wallet-controls">
        <div class="segmented" role="tablist" aria-label="Wallet mode">
          <button id="mode-sandbox" class="${state.walletMode === 'sandbox' ? 'active' : ''}">Sandbox</button>
          <button id="mode-freighter" class="${state.walletMode === 'freighter' ? 'active' : ''}">Freighter</button>
        </div>
        ${walletControlsHtml}
      </div>
    </header>
  `;
}

function renderStashTabs() {
  if (state.stashCount <= 0) return '';
  const tabs = [];
  for (let i = 1; i <= state.stashCount; i++) {
    const active = i === state.selectedStashId ? 'active' : '';
    tabs.push(`<button class="stash-tab ${active}" data-stash-id="${i}">Stash #${i}</button>`);
  }
  return `<div class="stash-tabs">${tabs.join('')}</div>`;
}

function renderAddrLink(addr) {
  const label = getKnownLabel(addr);
  const tag = label ? ` <span class="pill pill-neutral">${escapeHtml(label)}</span>` : '';
  return `<a class="mono" href="${accountExplorerUrl(addr)}" target="_blank" rel="noreferrer">${shortAddr(addr)}</a>${tag}`;
}

function renderStashInspector() {
  if (state.loadingStash && !state.stash) {
    return `<div class="card"><div class="empty-state">Loading live Stash state from Stellar Testnet…</div></div>`;
  }
  if (!state.stash) {
    return `
      <div class="card">
        <div class="empty-state">
          No stashes found on contract yet.
        </div>
      </div>
    `;
  }

  const s = state.stash;
  const distPct = (s.distributor_bps / 100).toFixed(1);
  const riderPct = ((10_000 - s.distributor_bps) / 100).toFixed(1);
  const outerMult = (s.to_zone.outer_fee_bps / 10_000).toFixed(2);

  const buyerRows = s.buyers.length
    ? s.buyers
        .map((b, idx) => {
          const savings =
            b.actual_delivery_fee > 0n && b.delivery_deposit > b.actual_delivery_fee
              ? b.delivery_deposit - b.actual_delivery_fee
              : 0n;
          return `
            <tr>
              <td>#${idx + 1}</td>
              <td>${renderAddrLink(b.buyer)}</td>
              <td>
                <span class="pill ${b.in_outer_ring ? 'pill-locked' : 'pill-pooling'}">
                  ${b.in_outer_ring ? `Outer (${outerMult}x)` : 'Core (1.0x)'}
                </span>
              </td>
              <td class="mono">${formatTusdc(b.goods_amount)}</td>
              <td class="mono">${formatTusdc(b.delivery_deposit)}</td>
              <td class="mono">${formatTusdc(b.actual_delivery_fee)}</td>
              <td class="mono">
                ${formatTusdc(savings)}
                ${b.savings_claimed ? ' <span class="pill pill-completed">Claimed</span>' : ''}
              </td>
              <td>${b.passkey_pk ? '<span class="pill pill-completed">P-256</span>' : '<span class="muted">None</span>'}</td>
              <td>
                ${
                  b.delivery_released
                    ? '<span class="pill pill-completed">Released</span>'
                    : b.delivered_attested
                      ? '<span class="pill pill-locked">Attested</span>'
                      : b.refunded
                        ? '<span class="pill pill-cancelled">Refunded</span>'
                        : '<span class="pill pill-neutral">Pending</span>'
                }
              </td>
            </tr>
          `;
        })
        .join('')
    : `<tr><td colspan="9" class="empty-state">No buyers have joined this stash yet.</td></tr>`;

  return `
    <div class="card">
      <div class="card-header">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <h2 class="card-title">Stash #${s.id}</h2>
          <span class="pill ${statusPillClass(s.status)}">${escapeHtml(s.status)}</span>
          <span class="pill pill-neutral">${escapeHtml(s.scope)}</span>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <button class="btn btn-sm btn-primary" id="btn-open-create">+ New Stash</button>
          <button class="btn btn-sm" id="btn-refresh-stash" ${state.loadingStash ? 'disabled' : ''}>
            ${state.loadingStash ? 'Refreshing…' : 'Refresh On-Chain'}
          </button>
        </div>
      </div>

      ${renderStashTabs()}

      <div class="metrics-row">
        <div class="metric-box">
          <div class="metric-label">Contract Escrow</div>
          <div class="metric-value mono">${formatTusdc(state.contractBalance)} <span class="muted" style="font-size:11px">${CONFIG.tokenSymbol}</span></div>
        </div>
        <div class="metric-box">
          <div class="metric-label">Total Goods</div>
          <div class="metric-value mono">${formatTusdc(s.total_goods)}</div>
        </div>
        <div class="metric-box">
          <div class="metric-label">Rider Base Fee</div>
          <div class="metric-value mono">${formatTusdc(s.rider_base_fee)}</div>
        </div>
        <div class="metric-box">
          <div class="metric-label">Buyers Pooled</div>
          <div class="metric-value mono">${s.buyers.length} / ${s.max_buyers}</div>
        </div>
      </div>

      <div class="kv-grid">
        <div class="kv-item">
          <span class="kv-key">Supplier</span>
          <span>${renderAddrLink(s.supplier)}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">Rider (${riderPct}%)</span>
          <span>${renderAddrLink(s.rider)}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">Distributor (${distPct}%)</span>
          <span>${renderAddrLink(s.distributor)}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">Origin Handover</span>
          <span>
            ${
              s.origin_handover_released
                ? '<span class="pill pill-completed">Released to Supplier</span>'
                : s.origin_handover_attested
                  ? '<span class="pill pill-locked">Attested (Ready to Release)</span>'
                  : '<span class="pill pill-neutral">Pending</span>'
            }
          </span>
        </div>
        <div class="kv-item">
          <span class="kv-key">Origin Zone</span>
          <span class="mono">${formatCoords(s.from_zone.lat_e6, s.from_zone.lon_e6)} (${(s.from_zone.core_radius_m / 1000).toFixed(1)} km)</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">Destination Geo-Fence</span>
          <span class="mono">${formatCoords(s.to_zone.lat_e6, s.to_zone.lon_e6)} (Core ${(s.to_zone.core_radius_m / 1000).toFixed(1)} km / Outer ${(s.to_zone.outer_radius_m / 1000).toFixed(1)} km · ${outerMult}x)</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">Pooling Deadline</span>
          <span class="mono">${formatTimestamp(s.pooling_deadline)}</span>
        </div>
        <div class="kv-item">
          <span class="kv-key">Delivery / Grace</span>
          <span class="mono">${formatTimestamp(s.delivery_deadline)} → ${formatTimestamp(s.grace_deadline)}</span>
        </div>
      </div>
    </div>

    ${renderTimelineAndRefundPanel(s, {
      activeSigner: getActiveSigner(),
      isBusy: Boolean(state.busyLabel),
      getKnownLabel,
      findSandboxRoleIdForAddress,
    })}

    ${renderGeoMapCard(s, state.geo)}

    ${renderPoolingPanel(s, {
      geoState: state.geo,
      joinForm: state.joinForm,
      activeSigner: getActiveSigner(),
      isBusy: Boolean(state.busyLabel),
      busyLabel: state.busyLabel,
      getKnownLabel,
      findSandboxRoleIdForAddress,
    })}

    ${renderFulfillmentPanel(s, {
      activeSigner: getActiveSigner(),
      contractBalance: state.contractBalance,
      isBusy: Boolean(state.busyLabel),
      getKnownLabel,
      findSandboxRoleIdForAddress,
    })}

    <div class="card">
      <div class="card-header">
        <h3 class="card-title">Buyer Legs (${s.buyers.length})</h3>
        <span class="muted" style="font-size:12px;">Zero-admin progressive settlement · each buyer clears independently</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Buyer</th>
              <th>Ring</th>
              <th>Goods</th>
              <th>Deposit</th>
              <th>Actual Fee</th>
              <th>Savings</th>
              <th>Passkey</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${buyerRows}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderTxLog() {
  const items = state.txLog.length
    ? state.txLog
        .map(
          (tx) => `
          <div class="tx-item">
            <div class="tx-item-top">
              <span class="tx-action">${escapeHtml(tx.action)}</span>
              <span class="pill ${tx.status === 'SUCCESS' ? 'pill-completed' : 'pill-cancelled'}">${tx.status}</span>
            </div>
            <div class="tx-meta">
              <span>${escapeHtml(tx.actor || '')} · ${tx.time}</span>
              ${
                tx.hash
                  ? `<a class="mono" href="${txExplorerUrl(tx.hash)}" target="_blank" rel="noreferrer">${shortAddr(tx.hash, 6, 6)} ↗</a>`
                  : ''
              }
            </div>
            ${tx.error ? `<div style="color:#fca5a5;margin-top:4px;font-size:11.5px;">${escapeHtml(tx.error)}</div>` : ''}
          </div>
        `
        )
        .join('')
    : `
      <div class="empty-state" style="padding:18px 8px;">
        No transactions submitted in this browser session yet.<br />
        <span style="font-size:11.5px;">Set up Sandbox actors and mint ${CONFIG.tokenSymbol} to test live Testnet signing.</span>
      </div>
    `;

  return `
    <aside class="card">
      <div class="card-header">
        <h3 class="card-title">Transaction Log</h3>
        <span class="pill pill-neutral">${state.txLog.length}</span>
      </div>
      <div class="tx-list">${items}</div>
      <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);font-size:11.5px;" class="muted">
        <div><strong>Stash Contract:</strong> <a class="mono" href="${contractExplorerUrl(CONFIG.stashContractId)}" target="_blank" rel="noreferrer">${shortAddr(CONFIG.stashContractId, 8, 6)} ↗</a></div>
        <div style="margin-top:4px;"><strong>Test USDC:</strong> <a class="mono" href="${contractExplorerUrl(CONFIG.tokenContractId)}" target="_blank" rel="noreferrer">${shortAddr(CONFIG.tokenContractId, 8, 6)} ↗</a></div>
      </div>
    </aside>
  `;
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  const sandboxBanner =
    state.walletMode === 'sandbox' && !state.sandbox
      ? `
        <div class="sandbox-banner">
          <div>
            <strong>Zero-Friction Testnet Sandbox</strong>
            <div class="muted" style="font-size:12px;">
              Generate 6 Friendbot-funded Testnet accounts (Supplier, Rider, Distributor, 3 Buyers) in localStorage — no wallet extension required.
            </div>
          </div>
          <button class="btn btn-primary" id="btn-setup-sandbox-banner" ${state.busyLabel ? 'disabled' : ''}>
            ${state.busyLabel || 'Setup 6 Testnet Actors'}
          </button>
        </div>
      `
      : '';

  const mainContentHtml = state.showCreateForm
    ? renderCreateStashCard(state.createForm, {
        isBusy: Boolean(state.busyLabel),
        hasSigner: Boolean(getActiveSigner()),
        hasSandbox: Boolean(state.sandbox),
      })
    : renderStashInspector();

  root.innerHTML = `
    <div class="app-shell">
      ${renderTopbar()}
      <main class="main-grid">
        <section>
          ${
            state.busyLabel
              ? `<div class="busy-bar" role="status" aria-live="polite"><span class="spinner"></span><span>${escapeHtml(state.busyLabel)}</span></div>`
              : ''
          }
          ${
            state.error
              ? `<div class="alert alert-error alert-dismissible"><span>${escapeHtml(state.error)}</span><button class="alert-close" id="btn-dismiss-error" aria-label="Dismiss error">&times;</button></div>`
              : ''
          }
          ${
            state.notice
              ? `<div class="alert alert-info alert-dismissible"><span>${escapeHtml(state.notice)}</span><button class="alert-close" id="btn-dismiss-notice" aria-label="Dismiss notice">&times;</button></div>`
              : ''
          }
          ${sandboxBanner}
          ${mainContentHtml}
        </section>
        ${renderTxLog()}
      </main>
      <footer class="footer-contracts">
        <span>Hangr Stash Protocol · Stellar Testnet (Soroban)</span>
        <span>RPC: <span class="mono">${CONFIG.rpcUrl}</span></span>
      </footer>
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  document.getElementById('mode-sandbox')?.addEventListener('click', () => {
    state.walletMode = 'sandbox';
    state.error = null;
    refreshActiveBalance();
  });

  document.getElementById('mode-freighter')?.addEventListener('click', () => {
    state.walletMode = 'freighter';
    state.error = null;
    refreshActiveBalance();
  });

  document.getElementById('sandbox-role-select')?.addEventListener('change', (e) => {
    if (state.sandbox) {
      state.sandbox.activeRole = e.target.value;
      saveSandbox(state.sandbox);
      refreshActiveBalance();
    }
  });

  document.getElementById('btn-setup-sandbox')?.addEventListener('click', handleSetupSandbox);
  document.getElementById('btn-setup-sandbox-banner')?.addEventListener('click', handleSetupSandbox);
  document.getElementById('btn-reset-sandbox')?.addEventListener('click', handleResetSandbox);
  document.getElementById('btn-connect-freighter')?.addEventListener('click', handleConnectFreighter);
  document.getElementById('btn-disconnect-freighter')?.addEventListener('click', () => {
    state.freighterAddress = null;
    state.activeBalance = null;
    render();
  });

  document.getElementById('btn-mint')?.addEventListener('click', handleMintTusdc);

  document.getElementById('btn-copy-addr')?.addEventListener('click', async () => {
    const signer = getActiveSigner();
    if (!signer?.publicKey) return;
    try {
      await navigator.clipboard.writeText(signer.publicKey);
      state.notice = `Copied ${signer.publicKey}`;
      render();
    } catch {
      state.notice = signer.publicKey;
      render();
    }
  });

  document.getElementById('btn-refresh-stash')?.addEventListener('click', () => {
    loadStashData(state.selectedStashId);
    refreshActiveBalance();
  });

  document.getElementById('btn-open-create')?.addEventListener('click', () => {
    state.showCreateForm = true;
    state.error = null;
    if (state.sandbox && !state.createForm.supplier) {
      state.createForm.supplier = state.sandbox.actors.supplier.publicKey;
      state.createForm.rider = state.sandbox.actors.rider.publicKey;
      state.createForm.distributor = state.sandbox.actors.distributor.publicKey;
    }
    render();
  });

  document.getElementById('btn-close-create')?.addEventListener('click', () => {
    state.showCreateForm = false;
    render();
  });

  document.querySelectorAll('[data-create-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const presetId = btn.getAttribute('data-create-preset');
      const prevActors = {
        supplier: state.createForm.supplier,
        rider: state.createForm.rider,
        distributor: state.createForm.distributor,
      };
      state.createForm = buildDefaultCreateForm(presetId, state.sandbox);
      if (!state.createForm.supplier && prevActors.supplier) {
        state.createForm.supplier = prevActors.supplier;
        state.createForm.rider = prevActors.rider;
        state.createForm.distributor = prevActors.distributor;
      }
      render();
    });
  });

  document.getElementById('btn-autofill-sandbox')?.addEventListener('click', () => {
    if (!state.sandbox) return;
    const formEl = document.getElementById('create-stash-form');
    if (formEl) {
      state.createForm = readCreateFormValues(formEl, state.createForm);
    }
    state.createForm.supplier = state.sandbox.actors.supplier.publicKey;
    state.createForm.rider = state.sandbox.actors.rider.publicKey;
    state.createForm.distributor = state.sandbox.actors.distributor.publicKey;
    render();
  });

  document.getElementById('create-stash-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const vals = readCreateFormValues(e.currentTarget, state.createForm);
    handleCreateStashSubmit(vals);
  });

  if (state.stash && !state.showCreateForm) {
    bindGeoMapEvents(state.stash, handleGeoPick);
  }

  document.getElementById('join-goods-amount')?.addEventListener('input', (e) => {
    state.joinForm.goodsAmountTusdc = e.target.value;
    const totalEl = document.getElementById('join-total-pull');
    if (totalEl) {
      try {
        const goods = parseTusdc(state.joinForm.goodsAmountTusdc);
        totalEl.textContent =
          state.geo.quoteStroops !== null
            ? `${formatTusdc(goods + state.geo.quoteStroops)} ${CONFIG.tokenSymbol}`
            : '—';
      } catch {
        totalEl.textContent = '—';
      }
    }
  });

  document.getElementById('join-register-passkey')?.addEventListener('change', (e) => {
    state.joinForm.registerPasskey = e.target.checked;
  });

  document.getElementById('join-stash-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    handleJoinStashSubmit();
  });

  document.getElementById('btn-lock-stash')?.addEventListener('click', handleLockStash);

  document.querySelectorAll('[data-claim-savings-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const buyerAddr = btn.getAttribute('data-claim-savings-buyer');
      if (buyerAddr) handleClaimSavings(buyerAddr);
    });
  });

  document.getElementById('btn-attest-origin')?.addEventListener('click', handleAttestOriginHandover);
  document.getElementById('btn-release-origin')?.addEventListener('click', handleReleaseOriginHandover);

  document.querySelectorAll('[data-attest-wallet-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const buyerAddr = btn.getAttribute('data-attest-wallet-buyer');
      if (buyerAddr) handleAttestBuyerDelivery(buyerAddr);
    });
  });

  document.querySelectorAll('[data-attest-passkey-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const buyerAddr = btn.getAttribute('data-attest-passkey-buyer');
      if (buyerAddr) handleAttestBuyerDeliveryPasskey(buyerAddr);
    });
  });

  document.getElementById('btn-dismiss-error')?.addEventListener('click', () => {
    state.error = null;
    render();
  });

  document.getElementById('btn-dismiss-notice')?.addEventListener('click', () => {
    state.notice = null;
    render();
  });

  document.querySelectorAll('[data-claim-refund-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const buyerAddr = btn.getAttribute('data-claim-refund-buyer');
      if (buyerAddr) handleClaimRefund(buyerAddr);
    });
  });

  document.querySelectorAll('[data-release-delivery-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const buyerAddr = btn.getAttribute('data-release-delivery-buyer');
      if (buyerAddr) handleReleaseBuyerDelivery(buyerAddr);
    });
  });

  document.querySelectorAll('[data-switch-role]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const roleId = btn.getAttribute('data-switch-role');
      if (roleId && state.sandbox?.actors?.[roleId]) {
        state.sandbox.activeRole = roleId;
        saveSandbox(state.sandbox);
        refreshActiveBalance();
      }
    });
  });

  document.querySelectorAll('[data-stash-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.getAttribute('data-stash-id'));
      if (id && id !== state.selectedStashId) {
        loadStashData(id);
      }
    });
  });
}

// Initial boot
render();
loadStashData(1);
refreshActiveBalance();

// Live 1-second countdown ticker; re-renders once if a deadline boundary is crossed
let lastTickSec = Math.floor(Date.now() / 1000);
setInterval(() => {
  const nowSec = Math.floor(Date.now() / 1000);
  if (state.stash && !state.showCreateForm) {
    tickTimelineCountdowns();
    const s = state.stash;
    const crossedBoundary =
      (lastTickSec <= s.pooling_deadline && nowSec > s.pooling_deadline) ||
      (lastTickSec <= s.delivery_deadline && nowSec > s.delivery_deadline) ||
      (lastTickSec <= s.grace_deadline && nowSec > s.grace_deadline);
    if (crossedBoundary && !state.busyLabel) {
      render();
    }
  }
  lastTickSec = nowSec;
}, 1000);
