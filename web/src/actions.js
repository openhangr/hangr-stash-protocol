import { CONFIG, getTokenMeta, shortAddr } from './config.js';
import {
  attestBuyerDelivery,
  attestBuyerDeliveryPasskey,
  attestOriginHandover,
  claimDeliveryWithCode,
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
  registerPasskey,
  signDeliveryChallenge,
} from './passkey.js';
import {
  computeHandoverHash,
  encodeHandoverSecretBytes,
  generateHandoverSecret,
  normalizeHandoverCode,
  saveHandoverSecret,
} from './handover.js';
import { CORRIDOR_PRESETS, getSamplePinsForZone, offsetMetersToCoords } from './presets.js';
import { buildDefaultCreateForm } from './components/createStash.js';
import {
  DEFAULT_MPESA_PHONE,
  createEmulatedB2cPayout,
  createEmulatedStkRequest,
  ensureRampSponsorReady,
  formatKes,
  getRampSponsorSigner,
} from './mpesaRamp.js';
import {
  SANDBOX_ROLES,
  appendSpendingEvent,
  clearEphemeralWalletsForParents,
  clearSandbox,
  connectFreighter,
  createEphemeralWalletRecord,
  findEphemeralWalletByAddress,
  getEphemeralSigner,
  getEphemeralWallet,
  getSandboxSigner,
  hasAllSandboxSecrets,
  loadSoloSandboxBackup,
  markEphemeralWalletSwept,
  saveEphemeralWallet,
  saveSandbox,
  saveSoloSandboxBackup,
  setupSandboxActors,
} from './wallet.js';
import {
  checkServerHealth,
  claimServerRoomRole,
  clearRoomTokens,
  connectLiveSync,
  createServerRoom,
  disconnectLiveSync,
  fetchServerRoom,
  getClientId,
  getRoomClaimToken,
  getRoomHostToken,
  getSavedDisplayName,
  isServerConnected,
  publishStashUpdate,
  releaseServerRoomRole,
  requestServerMpesaB2c,
  requestServerMpesaStk,
  saveDisplayName,
  saveRoomClaimToken,
} from './serverClient.js';
import {
  MINT_AMOUNT_STROOPS,
  cacheStashSummary,
  cleanLabel,
  friendlyStatus,
  getActiveSigner,
  getEphemeralSweepEligibility,
  listAllEphemeralRecords,
  requestRender,
  resolveBuyerSigner,
  state,
} from './state.js';

export function pushTxLog(entry) {
  state.txLog.unshift({
    id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    ...entry,
  });
  if (state.txLog.length > 20) state.txLog.length = 20;
  if (entry?.status === 'SUCCESS' && entry?.hash) {
    publishStashUpdate({
      stashId: state.stash?.id || state.selectedStashId,
      roomCode: state.multiplayer.roomCode,
      action: entry.action || 'tx',
      actor: entry.actor || null,
      txHash: entry.hash,
    });
  }
  requestRender();
}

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
  requestRender();
}

export async function refreshActiveBalance() {
  const signer = getActiveSigner();
  if (!signer?.publicKey) {
    state.activeBalance = null;
    requestRender();
    return;
  }
  try {
    state.activeBalance = await getTokenBalance(signer.publicKey);
  } catch {
    state.activeBalance = null;
  }
  requestRender();
  if (state.activeTab === 'wallets') {
    refreshWalletBalances();
  }
}

export async function refreshWalletBalances() {
  const signer = getActiveSigner();
  const ephemerals = listAllEphemeralRecords();
  const addresses = new Set();
  if (signer?.publicKey) addresses.add(signer.publicKey);
  for (const eph of ephemerals) {
    if (eph.publicKey) addresses.add(eph.publicKey);
  }
  if (addresses.size === 0) {
    state.walletBalances.loading = false;
    requestRender();
    return;
  }

  state.walletBalances.loading = true;
  requestRender();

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

    if (
      signer?.publicKey &&
      nextMap[signer.publicKey]?.tusdc !== null &&
      nextMap[signer.publicKey]?.tusdc !== undefined
    ) {
      state.activeBalance = nextMap[signer.publicKey].tusdc;
    }
  } finally {
    state.walletBalances.loading = false;
    requestRender();
  }
}

export async function loadStashData(stashId = state.selectedStashId) {
  state.loadingStash = true;
  state.error = null;
  requestRender();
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
    requestRender();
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
  requestRender();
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
      requestRender();
    }
  }
}

export function handleGeoPick(latE6, lonE6) {
  state.geo.lat_e6 = latE6;
  state.geo.lon_e6 = lonE6;
  state.geo.quoteStroops = null;
  state.geo.quoteError = null;
  requestRender();
  if (state.stash?.status === 'Pooling') {
    fetchLiveGeoQuote(latE6, lonE6);
  }
}

export async function handleSetupSandbox() {
  state.error = null;
  state.notice = 'Preparing 6 demo accounts (0/6)…';
  state.busyLabel = 'Setting up demo accounts…';
  requestRender();
  try {
    state.sandbox = await setupSandboxActors((done, total, label) => {
      state.notice = `Preparing demo accounts (${done}/${total}) — ${label} ready`;
      requestRender();
    });
    state.createForm.supplier = state.sandbox.actors.supplier.publicKey;
    state.createForm.rider = state.sandbox.actors.rider.publicKey;
    state.createForm.distributor = state.sandbox.actors.distributor.publicKey;
    state.notice = 'Demo accounts ready. Create a Stash or join directly via M-Pesa (no minting needed).';
    state.showAccountMenu = true;
    await refreshActiveBalance();
  } catch (err) {
    state.error = err.message || String(err);
    state.notice = null;
  } finally {
    state.busyLabel = null;
    requestRender();
  }
}

export function clearAllLocalAppData() {
  try {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('hangr_stash_')) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    clearSandbox();
  }
}

export function handleResetSandbox() {
  clearAllLocalAppData();
  state.sandbox = null;
  state.freighterAddress = null;
  state.activeBalance = null;
  state.txLog = [];
  state.walletBalances = {
    loading: false,
    lastUpdated: null,
    byAddress: {},
  };
  state.mpesaSmsToast = null;
  state.mpesaModal.open = false;
  state.createForm = buildDefaultCreateForm(state.createForm.presetId, null);
  state.showAccountMenu = false;
  state.error = null;
  state.notice = 'Cleared all local wallets, ephemeral sessions, M-Pesa history, and chat receipts.';
  requestRender();
}

export async function handleConnectFreighter() {
  state.error = null;
  state.busyLabel = 'Connecting Varial…';
  requestRender();
  try {
    state.freighterAddress = await connectFreighter();
    state.notice = `Connected Varial (${shortAddr(state.freighterAddress)})`;
    await refreshActiveBalance();
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    requestRender();
  }
}

export async function handleMintTusdc() {
  const signer = getActiveSigner();
  if (!signer) {
    state.error = 'Set up demo accounts or connect Varial (Freighter) first.';
    requestRender();
    return;
  }
  state.error = null;
  state.busyLabel = 'Minting $1,000 TUSDC…';
  requestRender();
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
    requestRender();
  }
}

/**
 * Returns a silent Fee-Bump sponsor signer for an ephemeral wallet when available
 * (M-Pesa Ramp Sponsor or local Sandbox parent), enabling 0-XLM ephemeral accounts.
 * Returns null for Freighter parents so the user isn't prompted on every ephemeral tx.
 */
async function resolveFeeSponsorForEphemeral(ephemeralRecord) {
  if (!ephemeralRecord) return null;
  if (ephemeralRecord.fundingSource === 'mpesa') {
    let sponsorSigner = getRampSponsorSigner(null, ephemeralRecord.parentPublicKey);
    if (!sponsorSigner && !isServerConnected()) {
      const health = await checkServerHealth();
      if (health?.ok) {
        state.multiplayer.serverConnected = true;
      }
      sponsorSigner = getRampSponsorSigner(null, ephemeralRecord.parentPublicKey);
    }
    if (!sponsorSigner) {
      throw new Error(
        'M-Pesa Ramp Sponsor is unavailable. Check that the backend server is online and try again.'
      );
    }
    return sponsorSigner;
  }
  if (state.walletMode === 'sandbox' && state.sandbox?.actors && ephemeralRecord.parentPublicKey) {
    for (const role of SANDBOX_ROLES) {
      if (state.sandbox.actors[role.id]?.publicKey === ephemeralRecord.parentPublicKey) {
        return getSandboxSigner(state.sandbox, role.id);
      }
    }
  }
  return null;
}

function formatAutoSweepNote(ephemeral, swept) {
  if (!swept) return '';
  if (ephemeral?.fundingSource === 'mpesa') {
    return ` Ephemeral wallet closed & M-Pesa B2C payout dispatched to ${ephemeral.mpesaMaskedPhone || 'phone'}.`;
  }
  return ` Ephemeral wallet swept & merged back to your main wallet.`;
}

export async function handleCreateStashSubmit(formValues) {
  let signer = getActiveSigner();
  if (!signer) {
    state.error = 'Set up demo accounts or connect Varial (Freighter) first.';
    requestRender();
    return;
  }

  // `create_stash` enforces `supplier.require_auth()` on-chain.
  // In Sandbox mode, automatically sign with the Supplier demo actor when its address matches.
  if (
    state.walletMode === 'sandbox' &&
    state.sandbox?.actors?.supplier?.publicKey &&
    formValues.supplier === state.sandbox.actors.supplier.publicKey
  ) {
    let supplierSigner = getSandboxSigner(state.sandbox, 'supplier');
    if (!supplierSigner) {
      const backup = loadSoloSandboxBackup();
      if (backup?.actors?.supplier?.publicKey === formValues.supplier) {
        supplierSigner = getSandboxSigner(backup, 'supplier');
      }
    }
    if (!supplierSigner) {
      state.error = `create_stash requires the Supplier (${shortAddr(formValues.supplier)}) signing key. Switch to Supplier or leave the shared room to create a new Stash.`;
      requestRender();
      return;
    }
    signer = supplierSigner;
  } else if (formValues.supplier && formValues.supplier !== signer.publicKey) {
    state.error = `create_stash requires the Supplier (${shortAddr(formValues.supplier)}) to sign. Switch to Supplier or set Supplier to your active account (${shortAddr(signer.publicKey)}).`;
    requestRender();
    return;
  }

  state.createForm = formValues;
  state.error = null;
  state.notice = null;
  state.busyLabel = 'Creating Stash…';
  requestRender();
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const poolingOffset = Math.max(30, Number(formValues.pooling_offset_sec));
    const deliveryOffset = Math.max(poolingOffset + 30, Number(formValues.delivery_offset_sec));
    const graceOffset = Math.max(deliveryOffset, Number(formValues.grace_offset_sec));

    const toLatE6 = Math.round(Number(formValues.to_lat) * 1e6);
    const toLonE6 = Math.round(Number(formValues.to_lon) * 1e6);
    const fromLatE6 = Math.round(Number(formValues.from_lat) * 1e6);
    const fromLonE6 = Math.round(Number(formValues.from_lon) * 1e6);

    const tokenMeta = getTokenMeta(formValues.token);
    const params = {
      scope: formValues.scope,
      token: tokenMeta.contractId,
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
      supplier: formValues.supplier || signer.publicKey,
      rider: formValues.rider,
      distributor: formValues.distributor,
      distributor_bps: Number(formValues.distributor_bps),
      rider_base_fee: parseTusdc(formValues.rider_base_fee_tusdc, tokenMeta.decimals),
      max_buyers: Number(formValues.max_buyers),
      pooling_deadline: nowSec + poolingOffset,
      delivery_deadline: nowSec + deliveryOffset,
      grace_deadline: nowSec + graceOffset,
    };

    const res = await createStash(params, signer);
    pushTxLog({ action: `Created Stash #${res.stashId} (${tokenMeta.symbol})`, actor: signer.label, status: 'SUCCESS', hash: res.hash });
    state.activeTab = 'chat';
    await loadStashData(res.stashId);

    // Auto-assign a 4-character shareable code bound 1-to-1 to this Stash when server is connected
    let shareCode = null;
    if (isServerConnected()) {
      const fullSandbox = hasAllSandboxSecrets(state.sandbox)
        ? state.sandbox
        : loadSoloSandboxBackup();
      if (fullSandbox) {
        try {
          saveSoloSandboxBackup(fullSandbox);
          const prevCode = state.multiplayer.roomCode;
          if (prevCode) {
            await releaseServerRoomRole(prevCode).catch(() => {});
          }
          const cleanName = state.multiplayer.displayName || getSavedDisplayName() || 'Host';
          const preferredRole = state.sandbox?.activeRole || 'buyer1';
          const created = await createServerRoom({
            actors: fullSandbox.actors,
            stashId: res.stashId,
            displayName: cleanName,
            preferredRole,
          });
          const activeRole = created.claimedRole || preferredRole;
          state.sandbox = {
            activeRole,
            actors: created.room.actors,
            roomCode: created.room.code,
          };
          saveSandbox(state.sandbox);
          state.multiplayer.roomCode = created.room.code;
          state.multiplayer.seats = created.room.seats || {};
          state.multiplayer.isHost = Boolean(created.hostToken || getRoomHostToken(created.room.code));
          state.multiplayer.ownedRole = activeRole;
          setRoomUrlParam(created.room.code);
          startLiveSyncForCurrentContext();
          shareCode = created.room.code;
        } catch {
          // non-fatal: stash still works on-chain in solo mode
        }
      }
    }

    state.notice = shareCode
      ? `Stash #${res.stashId} (${tokenMeta.symbol}) is live · Share code ${shareCode}. Click the map to pick a drop-off spot and join, or share code ${shareCode} with other players.`
      : `Stash #${res.stashId} (${tokenMeta.symbol}) is open. Click anywhere on the map to pick a drop-off spot and join.`;
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    requestRender();
  }
}

export async function handleJoinStashSubmit() {
  const parentSigner = getActiveSigner();
  if (!parentSigner || !state.stash) {
    state.error = 'Set up demo accounts or connect Varial (Freighter) first.';
    requestRender();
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
    requestRender();
    return;
  }

  const useEphemeral = Boolean(state.joinForm.useEphemeralWallet);
  let buyerSigner = parentSigner;
  let buyerAddress = parentSigner.publicKey;
  let ephemeralRecord = null;

  try {
    state.busyLabel = 'Checking TUSDC balance…';
    requestRender();

    const quotedDeposit =
      state.geo.quoteStroops !== null
        ? state.geo.quoteStroops
        : await quoteDeliveryDeposit(state.stash.id, state.geo.lat_e6, state.geo.lon_e6);
    const totalDeposit = goodsAmount + quotedDeposit;

    const existing = useEphemeral
      ? getEphemeralWallet(state.stash.id, parentSigner.publicKey)
      : null;
    const existingEphActive = Boolean(existing && existing.status === 'active' && existing.secret);

    const [parentBal, existingEphBal] = await Promise.all([
      getTokenBalance(parentSigner.publicKey),
      existingEphActive ? getTokenBalance(existing.publicKey) : Promise.resolve(0n),
    ]);
    state.activeBalance = parentBal;

    const availableBal = existingEphActive ? parentBal + existingEphBal : parentBal;
    if (availableBal < totalDeposit) {
      state.error = `Insufficient TUSDC balance ($${formatTusdc(availableBal)} available, $${formatTusdc(totalDeposit)} required). Use "Pay with M-Pesa" to fund and join via the ephemeral on-ramp.`;
      return;
    }

    if (useEphemeral) {
      if (existingEphActive) {
        ephemeralRecord = existing;
        const currentBal = existingEphBal;
        if (currentBal < totalDeposit) {
          const shortfall = totalDeposit - currentBal;
          state.busyLabel = 'Funding ephemeral wallet…';
          requestRender();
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
        requestRender();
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
        requestRender();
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
      requestRender();
      const pk = await registerPasskey({
        stashId: state.stash.id,
        buyerAddress,
        displayName: parentSigner.label,
      });
      passkeyPkBytes = pk.pubkey65Bytes;
    }

    // Generate a buyer-only handover secret and commit SHA-256(secret) on-chain
    // so the rider can atomically settle delivery by scanning the buyer's QR/PIN.
    const handoverSecret = generateHandoverSecret();
    const handoverHashBytes = await computeHandoverHash(handoverSecret);

    state.busyLabel = useEphemeral ? 'Joining Stash via ephemeral wallet (3/3)…' : 'Joining Stash…';
    requestRender();
    const res = await joinAndFund(
      {
        stashId: state.stash.id,
        buyer: buyerAddress,
        latE6: state.geo.lat_e6,
        lonE6: state.geo.lon_e6,
        goodsAmount,
        passkeyPkBytes,
        handoverHashBytes,
      },
      buyerSigner
    );
    saveHandoverSecret(state.stash.id, buyerAddress, handoverSecret, handoverHashBytes);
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
    requestRender();
  }
}

async function sweepAndMergeEphemeral(ephemeralRecord) {
  if (!ephemeralRecord || ephemeralRecord.status !== 'active' || !ephemeralRecord.secret) {
    return null;
  }
  const ephSigner = getEphemeralSigner(ephemeralRecord);
  if (!ephSigner) return null;

  const isMpesa = ephemeralRecord.fundingSource === 'mpesa';
  const feeSponsorSigner = await resolveFeeSponsorForEphemeral(ephemeralRecord);
  let sweepTx = null;
  let sweptTusdc = 0n;
  const bal = await getTokenBalance(ephemeralRecord.publicKey);
  if (bal > 0n) {
    state.busyLabel = isMpesa
      ? `Sweeping $${formatTusdc(bal)} TUSDC to M-Pesa Ramp…`
      : `Sweeping $${formatTusdc(bal)} TUSDC to main wallet…`;
    requestRender();
    const sweepRes = await transferTestUsdc(
      ephemeralRecord.publicKey,
      ephemeralRecord.parentPublicKey,
      bal,
      ephSigner,
      { feeSponsorSigner }
    );
    sweepTx = sweepRes.hash;
    sweptTusdc = bal;
    pushTxLog({
      action: isMpesa
        ? `Swept $${formatTusdc(bal)} TUSDC to M-Pesa Ramp`
        : `Swept $${formatTusdc(bal)} TUSDC from ephemeral wallet`,
      actor: ephemeralRecord.parentLabel,
      status: 'SUCCESS',
      hash: sweepTx,
    });
    appendSpendingEvent({
      walletType: 'ephemeral',
      direction: 'transfer',
      asset: 'TUSDC',
      amountDisplay: `⇄ $${formatTusdc(bal)}`,
      label: isMpesa ? 'Swept to M-Pesa Ramp (B2C)' : 'Swept back to non-custodial',
      actor: ephemeralRecord.parentLabel,
      address: ephemeralRecord.publicKey,
      parentPublicKey: ephemeralRecord.parentPublicKey,
      stashId: ephemeralRecord.stashId,
      hash: sweepTx,
    });
  }

  state.busyLabel = 'Merging & closing ephemeral wallet…';
  requestRender();
  const mergeRes = await mergeEphemeralAccount(
    ephemeralRecord.parentPublicKey,
    ephSigner,
    { feeSponsorSigner }
  );

  let mpesaPayout = null;
  if (isMpesa) {
    const b2cArgs = {
      phone: ephemeralRecord.mpesaPhone || DEFAULT_MPESA_PHONE,
      amountStroops: sweptTusdc,
      stashId: ephemeralRecord.stashId,
      reason: sweptTusdc > 0n ? 'Savings / Refund' : 'Delivery Settled',
      mergeTx: mergeRes.hash,
    };
    if (isServerConnected()) {
      try {
        mpesaPayout = await requestServerMpesaB2c(b2cArgs);
      } catch {
        mpesaPayout = createEmulatedB2cPayout(b2cArgs);
      }
    } else {
      mpesaPayout = createEmulatedB2cPayout(b2cArgs);
    }
    state.mpesaSmsToast = mpesaPayout;
  }

  markEphemeralWalletSwept(ephemeralRecord.stashId, ephemeralRecord.parentPublicKey, {
    sweepTx,
    mergeTx: mergeRes.hash,
    sweptTusdc: sweptTusdc.toString(),
    publicKey: ephemeralRecord.publicKey,
    mpesaPayoutReceipt: mpesaPayout?.payoutReceipt || null,
    mpesaPayoutKes: mpesaPayout?.amountKes ?? null,
    mpesaPayoutSms: mpesaPayout?.smsText || null,
  });
  pushTxLog({
    action: isMpesa
      ? `Closed ephemeral wallet ${shortAddr(ephemeralRecord.publicKey)} → M-Pesa B2C ${mpesaPayout?.payoutReceipt || ''}`
      : `Merged & closed ephemeral wallet ${shortAddr(ephemeralRecord.publicKey)} (XLM reclaimed)`,
    actor: ephemeralRecord.parentLabel,
    status: 'SUCCESS',
    hash: mergeRes.hash,
  });
  appendSpendingEvent({
    walletType: isMpesa ? 'ephemeral' : 'non-custodial',
    direction: 'in',
    asset: isMpesa ? 'KES' : 'XLM',
    amountDisplay: isMpesa
      ? mpesaPayout?.amountKes > 0
        ? `+${formatKes(mpesaPayout.amountKes)}`
        : 'Closed (0 XLM)'
      : '+XLM reclaimed',
    label: isMpesa
      ? `M-Pesa B2C payout (${mpesaPayout?.payoutReceipt || 'emulated'}) · wallet merged`
      : 'Merged & closed ephemeral wallet',
    actor: ephemeralRecord.parentLabel,
    address: ephemeralRecord.publicKey,
    parentPublicKey: ephemeralRecord.parentPublicKey,
    stashId: ephemeralRecord.stashId,
    hash: mergeRes.hash,
  });
  return { sweepTx, mergeTx: mergeRes.hash, sweptTusdc, mpesaPayout };
}

export async function handleOpenMpesaModal() {
  if (!state.stash || state.stash.status !== 'Pooling') {
    state.error = 'Select a pooling Stash to join with M-Pesa.';
    requestRender();
    return;
  }

  let goodsAmount;
  try {
    goodsAmount = parseTusdc(state.joinForm.goodsAmountTusdc);
    if (goodsAmount <= 0n) throw new Error('Order amount must be greater than $0.');
  } catch (err) {
    state.error = err.message || String(err);
    requestRender();
    return;
  }

  state.error = null;
  let quotedDeposit = state.geo.quoteStroops;
  if (quotedDeposit === null) {
    state.busyLabel = 'Quoting freight deposit…';
    requestRender();
    try {
      quotedDeposit = await quoteDeliveryDeposit(
        state.stash.id,
        state.geo.lat_e6,
        state.geo.lon_e6
      );
      state.geo.quoteStroops = quotedDeposit;
    } catch (err) {
      state.error = err.message || String(err);
      state.busyLabel = null;
      requestRender();
      return;
    } finally {
      state.busyLabel = null;
    }
  }

  const stkRequest = createEmulatedStkRequest({
    phone: state.mpesaModal.phone || DEFAULT_MPESA_PHONE,
    stashId: state.stash.id,
    goodsStroops: goodsAmount,
    freightStroops: quotedDeposit,
  });

  state.mpesaModal = {
    open: true,
    step: 'prompt',
    phone: stkRequest.phone,
    pin: '1234',
    registerPasskey: Boolean(state.joinForm.registerPasskey),
    stkRequest,
    progressStep: 0,
    progressLabel: '',
    ephemeralAddress: null,
    createTx: null,
    joinTx: null,
    error: null,
  };
  requestRender();
}

export function handleCloseMpesaModal() {
  if (state.mpesaModal.step === 'processing') return;
  state.mpesaModal.open = false;
  state.mpesaModal.error = null;
  requestRender();
}

export function handleDismissMpesaSmsToast() {
  state.mpesaSmsToast = null;
  requestRender();
}

export async function handleConfirmMpesaJoin({
  phone,
  pin,
  registerPasskey: shouldRegisterPasskey,
}) {
  if (!state.stash || state.stash.status !== 'Pooling') return;
  const cleanPin = String(pin || '').trim();
  if (!/^\d{4}$/.test(cleanPin)) {
    state.mpesaModal.error = 'Enter any 4-digit sandbox PIN (e.g. 1234).';
    requestRender();
    return;
  }

  const currentStk = state.mpesaModal.stkRequest;
  if (!currentStk) return;

  const stkArgs = {
    phone: phone || currentStk.phone || DEFAULT_MPESA_PHONE,
    stashId: state.stash.id,
    goodsStroops: currentStk.goodsStroops,
    freightStroops: currentStk.freightStroops,
  };
  let stk;
  if (isServerConnected()) {
    try {
      stk = await requestServerMpesaStk(stkArgs);
    } catch {
      stk = createEmulatedStkRequest(stkArgs);
    }
  } else {
    stk = createEmulatedStkRequest(stkArgs);
  }

  state.error = null;
  state.notice = null;
  state.mpesaModal = {
    ...state.mpesaModal,
    step: 'processing',
    phone: stk.phone,
    pin: cleanPin,
    registerPasskey: Boolean(shouldRegisterPasskey),
    stkRequest: stk,
    progressStep: 1,
    progressLabel: `M-Pesa STK confirmed (${stk.receiptCode}) · preparing Testnet Ramp Sponsor…`,
    error: null,
  };
  state.busyLabel = 'Processing M-Pesa ramp…';
  requestRender();

  try {
    const { signer: rampSigner } = await ensureRampSponsorReady();
    const activeSigner = getActiveSigner();
    const ownerRoleId =
      state.walletMode === 'sandbox' &&
      state.sandbox?.activeRole &&
      ['buyer1', 'buyer2', 'buyer3'].includes(state.sandbox.activeRole)
        ? state.sandbox.activeRole
        : null;
    const ownerPublicKey = ownerRoleId
      ? state.sandbox.actors[ownerRoleId]?.publicKey || null
      : activeSigner &&
          activeSigner.publicKey !== state.stash.supplier &&
          activeSigner.publicKey !== state.stash.distributor &&
          activeSigner.publicKey !== state.stash.rider
        ? activeSigner.publicKey
        : null;
    const ownerLabel = ownerRoleId
      ? state.sandbox.actors[ownerRoleId]?.label || null
      : ownerPublicKey
        ? activeSigner?.label || null
        : null;

    const ephemeralRecord = createEphemeralWalletRecord(
      state.stash.id,
      rampSigner.publicKey,
      ownerLabel ? `${cleanLabel(ownerLabel, 'Buyer')} (M-Pesa)` : `M-Pesa ${stk.maskedPhone}`,
      {
        fundingSource: 'mpesa',
        ownerPublicKey,
        ownerRoleId,
        ownerLabel,
        mpesaPhone: stk.phone,
        mpesaMaskedPhone: stk.maskedPhone,
        mpesaCheckoutId: stk.checkoutRequestId,
        mpesaReceipt: stk.receiptCode,
        mpesaPaidKes: stk.totalKes,
      }
    );
    const ephSigner = getEphemeralSigner(ephemeralRecord);

    state.mpesaModal.progressStep = 2;
    state.mpesaModal.ephemeralAddress = ephemeralRecord.publicKey;
    state.mpesaModal.progressLabel = `Spawning CAP-33 ephemeral wallet ${shortAddr(ephemeralRecord.publicKey)}…`;
    state.busyLabel = 'Creating ephemeral wallet (1/3)…';
    requestRender();

    const createRes = await createEphemeralAccount(
      ephemeralRecord.publicKey,
      '0',
      rampSigner,
      ephSigner
    );
    ephemeralRecord.createTx = createRes.hash;
    state.mpesaModal.createTx = createRes.hash;
    saveEphemeralWallet(ephemeralRecord);
    pushTxLog({
      action: `M-Pesa ${stk.receiptCode} (${formatKes(stk.totalKes)}) → spawned 0-XLM CAP-33 ephemeral ${shortAddr(ephemeralRecord.publicKey)}`,
      actor: `M-Pesa ${stk.maskedPhone}`,
      status: 'SUCCESS',
      hash: createRes.hash,
    });

    state.mpesaModal.progressLabel = `Funding $${formatTusdc(stk.totalStroops)} TUSDC into ephemeral wallet…`;
    state.busyLabel = 'Funding ephemeral wallet (2/3)…';
    requestRender();

    const mintRes = await mintTestUsdc(
      ephemeralRecord.publicKey,
      stk.totalStroops,
      rampSigner
    );
    ephemeralRecord.fundTx = mintRes.hash;
    saveEphemeralWallet(ephemeralRecord);
    appendSpendingEvent({
      walletType: 'ephemeral',
      direction: 'in',
      asset: 'KES',
      amountDisplay: `${formatKes(stk.totalKes)} → $${formatTusdc(stk.totalStroops)}`,
      label: `M-Pesa STK Push (${stk.receiptCode})`,
      actor: `M-Pesa ${stk.maskedPhone}`,
      address: ephemeralRecord.publicKey,
      parentPublicKey: rampSigner.publicKey,
      stashId: state.stash.id,
      hash: mintRes.hash,
    });

    let passkeyPkBytes = null;
    if (shouldRegisterPasskey) {
      state.mpesaModal.progressLabel = 'Waiting for device Passkey…';
      state.busyLabel = 'Waiting for Passkey…';
      requestRender();
      const pk = await registerPasskey({
        stashId: state.stash.id,
        buyerAddress: ephemeralRecord.publicKey,
        displayName: `M-Pesa ${stk.maskedPhone}`,
      });
      passkeyPkBytes = pk.pubkey65Bytes;
    }

    const handoverSecret = generateHandoverSecret();
    const handoverHashBytes = await computeHandoverHash(handoverSecret);

    state.mpesaModal.progressStep = 3;
    state.mpesaModal.progressLabel = `Joining Soroban Stash #${state.stash.id} via ephemeral wallet…`;
    state.busyLabel = 'Joining Stash via ephemeral wallet (3/3)…';
    requestRender();

    const res = await joinAndFund(
      {
        stashId: state.stash.id,
        buyer: ephemeralRecord.publicKey,
        latE6: state.geo.lat_e6,
        lonE6: state.geo.lon_e6,
        goodsAmount: stk.goodsStroops,
        passkeyPkBytes,
        handoverHashBytes,
      },
      ephSigner,
      { feeSponsorSigner: rampSigner }
    );
    saveHandoverSecret(
      state.stash.id,
      ephemeralRecord.publicKey,
      handoverSecret,
      handoverHashBytes
    );
    state.mpesaModal.joinTx = res.hash;

    pushTxLog({
      action: `Joined Stash #${state.stash.id} via M-Pesa ephemeral ${shortAddr(ephemeralRecord.publicKey)}`,
      actor: `M-Pesa ${stk.maskedPhone}`,
      status: 'SUCCESS',
      hash: res.hash,
    });
    appendSpendingEvent({
      walletType: 'ephemeral',
      direction: 'out',
      asset: 'TUSDC',
      amountDisplay: `-$${formatTusdc(stk.totalStroops)}`,
      label: `Escrow deposit (M-Pesa ${stk.receiptCode})`,
      actor: `M-Pesa ${stk.maskedPhone}`,
      address: ephemeralRecord.publicKey,
      parentPublicKey: rampSigner.publicKey,
      stashId: state.stash.id,
      hash: res.hash,
    });

    state.mpesaModal.step = 'done';
    state.mpesaModal.progressLabel = `Joined Stash #${state.stash.id}! Ephemeral wallet will auto-sign & delete itself on settle.`;
    state.notice =
      res.status === 'Locked'
        ? `M-Pesa ${stk.receiptCode} (${formatKes(stk.totalKes)}) joined & auto-locked Stash #${state.stash.id}! Savings are ready to claim.`
        : `M-Pesa ${stk.receiptCode} (${formatKes(stk.totalKes)}) joined Stash #${state.stash.id} via ephemeral wallet ${shortAddr(ephemeralRecord.publicKey)}.`;

    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.mpesaModal.step = 'prompt';
    state.mpesaModal.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    requestRender();
  }
}

async function maybeAutoSweepEphemeral(stashId, buyerAddress) {
  const eph = findEphemeralWalletByAddress(buyerAddress);
  if (!eph || eph.status !== 'active' || !eph.secret) return null;
  const fresh = await getStash(stashId);
  const leg = fresh?.buyers?.find((b) => b.buyer === buyerAddress);
  if (!leg) return null;

  const { canSweep } = getEphemeralSweepEligibility(fresh, buyerAddress);
  if (!canSweep) return null;
  return sweepAndMergeEphemeral(eph);
}

export async function handleManualSweepEphemeral(stashId, ephemeralAddress = null) {
  let eph = ephemeralAddress ? findEphemeralWalletByAddress(ephemeralAddress) : null;
  if (!eph) {
    const activeSigner = getActiveSigner();
    if (!activeSigner) return;
    eph = getEphemeralWallet(stashId, activeSigner.publicKey);
  }
  if (!eph || eph.status !== 'active') return;
  state.error = null;
  state.busyLabel = 'Checking escrow settlement…';
  requestRender();
  try {
    const fresh = await getStash(stashId).catch(() => null);
    const eligibility = getEphemeralSweepEligibility(fresh, eph.publicKey);
    if (!eligibility.canSweep) {
      state.error =
        eligibility.reason ||
        'Cannot sweep this ephemeral wallet while escrow obligations remain unsettled.';
      return;
    }
    const res = await sweepAndMergeEphemeral(eph);
    if (res) {
      if (eph.fundingSource === 'mpesa') {
        state.notice = `Ephemeral wallet ${shortAddr(eph.publicKey)} closed (accountMerge) & M-Pesa B2C payout dispatched to ${eph.mpesaMaskedPhone || 'phone'}.`;
      } else {
        state.notice = `Ephemeral wallet ${shortAddr(eph.publicKey)} swept${res.sweptTusdc > 0n ? ` ($${formatTusdc(res.sweptTusdc)} TUSDC)` : ''} & merged back to your main wallet.`;
      }
    }
    await Promise.all([loadStashData(stashId), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    requestRender();
  }
}

export async function handleLockStash() {
  const signer = getActiveSigner();
  if (!signer || !state.stash) return;
  state.error = null;
  state.busyLabel = 'Locking Stash…';
  requestRender();
  try {
    const res = await lockStash(state.stash.id, signer);
    pushTxLog({ action: `Locked Stash #${state.stash.id}`, actor: signer.label, status: 'SUCCESS', hash: res.hash });
    state.notice = `Stash #${state.stash.id} is now ${friendlyStatus(res.status)}.`;
    await loadStashData(state.stash.id);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    requestRender();
  }
}

export async function handleClaimSavings(buyerAddress) {
  const { signer, ephemeral, displayActor } = resolveBuyerSigner(buyerAddress);
  if (!signer || !state.stash) return;
  state.error = null;
  state.busyLabel = ephemeral ? 'Claiming savings (auto-signing)…' : 'Claiming savings…';
  requestRender();
  try {
    const feeSponsorSigner = await resolveFeeSponsorForEphemeral(ephemeral);
    const res = await claimSavings(state.stash.id, buyerAddress, signer, { feeSponsorSigner });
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
      sweepNote = formatAutoSweepNote(ephemeral, swept);
    }
    state.notice = `Refunded $${formatTusdc(res.refundedStroops)} TUSDC in delivery savings.${sweepNote}`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    requestRender();
  }
}

export async function handleAttestOriginHandover() {
  const signer = getActiveSigner();
  if (!signer || !state.stash) return;
  state.error = null;
  state.busyLabel = 'Confirming pickup…';
  requestRender();
  try {
    const res = await attestOriginHandover(state.stash.id, signer);
    pushTxLog({ action: `Confirmed pickup (#${state.stash.id})`, actor: signer.label, status: 'SUCCESS', hash: res.hash });
    state.notice = 'Pickup confirmed (no funds released). Buyers can now confirm delivery to release goods & freight.';
    await loadStashData(state.stash.id);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    requestRender();
  }
}

export async function handleAttestBuyerDelivery(buyerAddress) {
  const { signer, ephemeral, displayActor } = resolveBuyerSigner(buyerAddress);
  if (!signer || !state.stash) return;
  state.error = null;
  state.busyLabel = ephemeral
    ? 'Confirming delivery (auto-signing)…'
    : 'Confirming delivery & releasing funds…';
  requestRender();
  try {
    const feeSponsorSigner = await resolveFeeSponsorForEphemeral(ephemeral);
    const res = await attestBuyerDelivery(state.stash.id, buyerAddress, signer, { feeSponsorSigner });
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
      sweepNote = formatAutoSweepNote(ephemeral, swept);
    }
    state.notice = `Delivery confirmed & $${formatTusdc(res.releasedStroops)} TUSDC automatically released to Supplier, Rider & Distributor.${sweepNote}`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    requestRender();
  }
}

export async function handleClaimDeliveryWithCode(buyerAddress, rawCode) {
  const signer = getActiveSigner();
  if (!signer || !state.stash) return;
  const normalized = normalizeHandoverCode(rawCode);
  if (!normalized) {
    state.error = 'Enter or scan the buyer’s handover PIN / QR code first.';
    requestRender();
    return;
  }
  state.error = null;
  state.busyLabel = 'Verifying handover code & settling…';
  requestRender();
  try {
    const handoverSecretBytes = encodeHandoverSecretBytes(normalized);
    const res = await claimDeliveryWithCode(
      {
        stashId: state.stash.id,
        buyer: buyerAddress,
        handoverSecretBytes,
      },
      signer
    );
    pushTxLog({
      action: `Handover QR/PIN verified & released $${formatTusdc(res.releasedStroops)} (#${state.stash.id})`,
      actor: signer.label,
      status: 'SUCCESS',
      hash: res.hash,
    });
    appendSpendingEvent({
      walletType: 'non-custodial',
      direction: 'in',
      asset: 'TUSDC',
      amountDisplay: `+$${formatTusdc(res.releasedStroops)}`,
      label: 'Handover code verified · delivery settled',
      actor: signer.label,
      address: signer.publicKey,
      parentPublicKey: signer.publicKey,
      stashId: state.stash.id,
      hash: res.hash,
    });
    // In Demo Roles mode, if the buyer used a local ephemeral wallet, auto-sweep if terminal
    await maybeAutoSweepEphemeral(state.stash.id, buyerAddress).catch(() => null);
    state.notice = `Handover code verified on-chain! $${formatTusdc(res.releasedStroops)} TUSDC atomically released to Supplier, Rider & Distributor.`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    requestRender();
  }
}

export async function handleAttestBuyerDeliveryPasskey(buyerAddress) {
  const { signer: resolvedSigner, ephemeral, displayActor } = resolveBuyerSigner(buyerAddress);
  const signer = resolvedSigner || getActiveSigner();
  if (!signer || !state.stash) return;
  const stored = getStoredPasskey(state.stash.id, buyerAddress);
  if (!stored?.credentialId) {
    state.error = 'No local passkey stored in this browser for this account.';
    requestRender();
    return;
  }
  state.error = null;
  state.busyLabel = 'Waiting for Passkey…';
  requestRender();
  try {
    const nonce = BigInt(Date.now());
    const challenge32 = await getPasskeyChallenge(state.stash.id, buyerAddress, nonce);
    const { authenticatorData, clientDataJson, signature64 } = await signDeliveryChallenge(
      stored.credentialId,
      challenge32
    );
    state.busyLabel = 'Verifying secp256r1 & releasing funds…';
    requestRender();
    const feeSponsorSigner = await resolveFeeSponsorForEphemeral(ephemeral);
    const res = await attestBuyerDeliveryPasskey(
      {
        stashId: state.stash.id,
        buyer: buyerAddress,
        nonce,
        authenticatorData,
        clientDataJson,
        signature64,
      },
      signer,
      { feeSponsorSigner }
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
      sweepNote = formatAutoSweepNote(ephemeral, swept);
    }
    state.notice = `Delivery verified via WebAuthn P-256 passkey & $${formatTusdc(res.releasedStroops)} TUSDC automatically released to Supplier, Rider & Distributor!${sweepNote}`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    requestRender();
  }
}

export async function handleReleaseBuyerDelivery(buyerAddress) {
  const signer = getActiveSigner();
  if (!signer || !state.stash) return;
  state.error = null;
  state.busyLabel = 'Releasing delivery payout…';
  requestRender();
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
    requestRender();
  }
}

export async function handleClaimRefund(buyerAddress) {
  const { signer, ephemeral, displayActor } = resolveBuyerSigner(buyerAddress);
  if (!signer || !state.stash) return;
  state.error = null;
  state.busyLabel = ephemeral ? 'Claiming refund (auto-signing)…' : 'Claiming refund…';
  requestRender();
  try {
    const feeSponsorSigner = await resolveFeeSponsorForEphemeral(ephemeral);
    const res = await claimRefund(state.stash.id, buyerAddress, signer, { feeSponsorSigner });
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
      sweepNote = formatAutoSweepNote(ephemeral, swept);
    }
    state.notice = `Refunded $${formatTusdc(res.refundedStroops)} TUSDC.${sweepNote}`;
    await Promise.all([loadStashData(state.stash.id), refreshActiveBalance()]);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.busyLabel = null;
    requestRender();
  }
}

// =========================================================
// MULTI-USER ROOMS & LIVE CROSS-DEVICE SYNC
// =========================================================

function setRoomUrlParam(code) {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    if (code) {
      url.searchParams.set('code', code);
    } else {
      url.searchParams.delete('code');
    }
    window.history.replaceState({}, '', url.toString());
  } catch {
    // ignore history errors
  }
}

function startLiveSyncForCurrentContext() {
  connectLiveSync({
    roomCode: state.multiplayer.roomCode,
    onConnectionChange(connected) {
      if (state.multiplayer.serverConnected !== connected) {
        state.multiplayer.serverConnected = connected;
        requestRender();
      }
    },
    onStashUpdated(payload) {
      if (state.busyLabel) return;
      const targetId =
        payload?.stashId &&
        (!state.stash || Number(payload.stashId) === Number(state.stash.id) || Number(payload.stashId) > state.stashCount)
          ? Number(payload.stashId)
          : state.selectedStashId;
      loadStashData(targetId);
      refreshActiveBalance();
    },
    onRoomUpdated(payload) {
      if (!state.multiplayer.roomCode || payload?.code !== state.multiplayer.roomCode) return;
      state.multiplayer.seats = payload.seats || {};
      const owned = state.multiplayer.ownedRole;
      const myId = getClientId();
      if (owned && state.multiplayer.seats?.[owned]?.clientId !== myId) {
        state.multiplayer.ownedRole = null;
        saveRoomClaimToken(state.multiplayer.roomCode, null);
        if (state.sandbox?.actors?.[owned]?.secret) {
          delete state.sandbox.actors[owned].secret;
          saveSandbox(state.sandbox);
        }
        state.activeBalance = null;
        state.notice = 'Your role seat was released. Open Multi-User to claim an open role.';
      }
      if (payload.stashId && state.stash && Number(payload.stashId) !== Number(state.stash.id) && !state.busyLabel) {
        loadStashData(Number(payload.stashId));
      }
      requestRender();
    },
  });
}

export async function initServerAndLiveSync() {
  state.multiplayer.displayName = getSavedDisplayName();
  const health = await checkServerHealth();
  state.multiplayer.serverConnected = Boolean(health?.ok);
  requestRender();

  if (!health?.ok) return;

  // Check if user opened a shared ?code=CODE (or legacy ?room=CODE) invite link
  try {
    const params = new URLSearchParams(window.location.search);
    const urlCode = params.get('code') || params.get('room');
    if (urlCode) {
      await handleJoinRoom(urlCode, state.multiplayer.displayName || 'Guest', { silent: true });
      return;
    }
  } catch {
    // ignore URL parse error
  }

  startLiveSyncForCurrentContext();
}

export function handleOpenRoomModal() {
  state.multiplayer.modalOpen = true;
  state.multiplayer.error = null;
  state.showAccountMenu = false;
  requestRender();
}

export function handleCloseRoomModal() {
  if (state.multiplayer.busy) return;
  state.multiplayer.modalOpen = false;
  state.multiplayer.error = null;
  requestRender();
}

export async function handleCreateRoom(displayName) {
  const cleanName = String(displayName || state.multiplayer.displayName || 'Host').trim() || 'Host';
  saveDisplayName(cleanName);
  state.multiplayer.displayName = cleanName;
  state.multiplayer.error = null;
  state.multiplayer.busy = true;
  requestRender();

  try {
    if (!state.sandbox) {
      await handleSetupSandbox();
    }
    const fullSandbox = hasAllSandboxSecrets(state.sandbox)
      ? state.sandbox
      : loadSoloSandboxBackup();
    if (!fullSandbox?.actors) {
      throw new Error('Could not initialize Testnet accounts for this Stash.');
    }
    saveSoloSandboxBackup(fullSandbox);
    const preferredRole = state.sandbox?.activeRole || 'buyer1';
    const targetStashId = state.stash?.id || state.selectedStashId || 1;
    const created = await createServerRoom({
      actors: fullSandbox.actors,
      stashId: targetStashId,
      displayName: cleanName,
      preferredRole,
    });
    const activeRole = created.claimedRole || preferredRole;
    state.sandbox = {
      activeRole,
      actors: created.room.actors,
      roomCode: created.room.code,
    };
    saveSandbox(state.sandbox);
    state.multiplayer.roomCode = created.room.code;
    state.multiplayer.seats = created.room.seats || {};
    state.multiplayer.isHost = Boolean(created.hostToken || getRoomHostToken(created.room.code));
    state.multiplayer.ownedRole = activeRole;
    state.multiplayer.serverConnected = true;
    setRoomUrlParam(created.room.code);
    startLiveSyncForCurrentContext();
    state.notice = `Stash #${targetStashId} share code is ${created.room.code}! Tell another player this code or share the link — each role locks to whoever claims it.`;
  } catch (err) {
    state.multiplayer.error = err.message || String(err);
  } finally {
    state.multiplayer.busy = false;
    requestRender();
  }
}

export async function handleJoinRoom(rawCode, displayName, { silent = false } = {}) {
  const code = String(rawCode || state.multiplayer.joinCodeInput || '')
    .trim()
    .toUpperCase();
  if (!code) {
    state.multiplayer.error = 'Enter a 4-character room code (e.g. HGR4).';
    requestRender();
    return;
  }

  const cleanName = String(displayName || state.multiplayer.displayName || 'Guest').trim() || 'Guest';
  saveDisplayName(cleanName);
  state.multiplayer.displayName = cleanName;
  state.multiplayer.error = null;
  state.multiplayer.busy = true;
  requestRender();

  try {
    const prevCode = state.multiplayer.roomCode;
    if (prevCode && prevCode !== code) {
      await releaseServerRoomRole(prevCode).catch(() => {});
    }
    const room = await fetchServerRoom(code);
    const clientId = getClientId();
    const hasToken = Boolean(getRoomClaimToken(room.code));
    // Pick the first unclaimed role in practical order: buyer1 -> buyer2 -> buyer3 -> rider -> supplier -> distributor
    const claimOrder = ['buyer1', 'buyer2', 'buyer3', 'rider', 'supplier', 'distributor'];
    const existingSeatRole = hasToken
      ? Object.entries(room.seats || {}).find(([, seat]) => seat?.clientId === clientId)?.[0]
      : null;
    const freeRole = existingSeatRole || claimOrder.find((r) => !room.seats?.[r]);

    if (!freeRole) {
      throw new Error(
        `All 6 roles in Stash ${room.code} are currently locked by other participants. Wait for a seat to open or ask the host to unlock one.`
      );
    }

    const claimed = await claimServerRoomRole(room.code, {
      roleId: freeRole,
      displayName: cleanName,
    });

    state.walletMode = 'sandbox';
    state.sandbox = {
      activeRole: claimed.claimedRole || freeRole,
      actors: claimed.room.actors,
      roomCode: claimed.room.code,
    };
    saveSandbox(state.sandbox);
    state.createForm.supplier = claimed.room.actors.supplier.publicKey;
    state.createForm.rider = claimed.room.actors.rider.publicKey;
    state.createForm.distributor = claimed.room.actors.distributor.publicKey;
    state.multiplayer.roomCode = claimed.room.code;
    state.multiplayer.seats = claimed.room.seats || {};
    state.multiplayer.isHost = Boolean(getRoomHostToken(claimed.room.code));
    state.multiplayer.ownedRole = claimed.claimedRole || freeRole;
    state.multiplayer.serverConnected = true;
    state.multiplayer.joinCodeInput = '';
    state.multiplayer.modalOpen = false;
    state.activeTab = 'chat';
    setRoomUrlParam(claimed.room.code);
    startLiveSyncForCurrentContext();

    if (!silent) {
      state.notice = `Joined Stash #${claimed.room.stashId} (${claimed.room.code}) as ${SANDBOX_ROLES.find((r) => r.id === freeRole)?.label || freeRole} (locked to your session).`;
    }
    await Promise.all([
      loadStashData(claimed.room.stashId || state.selectedStashId || 1),
      refreshActiveBalance(),
    ]);
  } catch (err) {
    state.multiplayer.error = err.message || String(err);
  } finally {
    state.multiplayer.busy = false;
    requestRender();
  }
}

export async function handleClaimRoomRole(roleId) {
  const code = state.multiplayer.roomCode;
  if (!code || !roleId) return;
  const cleanName = state.multiplayer.displayName || getSavedDisplayName() || 'Player';
  state.multiplayer.error = null;
  state.multiplayer.busy = true;
  requestRender();

  try {
    const claimed = await claimServerRoomRole(code, {
      roleId,
      displayName: cleanName,
    });
    state.multiplayer.seats = claimed.room.seats || {};
    state.multiplayer.ownedRole = claimed.claimedRole || roleId;
    state.sandbox = {
      activeRole: claimed.claimedRole || roleId,
      actors: claimed.room.actors,
      roomCode: claimed.room.code,
    };
    saveSandbox(state.sandbox);
    state.activeBalance = null;
    await refreshActiveBalance();
  } catch (err) {
    state.multiplayer.error = err.message || String(err);
    state.notice = err.message || String(err);
  } finally {
    state.multiplayer.busy = false;
    requestRender();
  }
}

export async function handleHostUnlockSeat(roleId) {
  const code = state.multiplayer.roomCode;
  if (!code || !roleId || !state.multiplayer.isHost) return;
  state.multiplayer.error = null;
  state.multiplayer.busy = true;
  requestRender();

  try {
    const res = await releaseServerRoomRole(code, { roleId, asHost: true });
    if (res?.room) {
      state.multiplayer.seats = res.room.seats || {};
    }
    const label = SANDBOX_ROLES.find((r) => r.id === roleId)?.label || roleId;
    state.notice = `Unlocked ${label} seat in Room ${code}.`;
  } catch (err) {
    state.multiplayer.error = err.message || String(err);
  } finally {
    state.multiplayer.busy = false;
    requestRender();
  }
}

export async function handleLeaveRoom() {
  const code = state.multiplayer.roomCode;
  if (code) {
    try {
      await releaseServerRoomRole(code);
    } catch {
      // ignore
    }
    clearRoomTokens(code);
  }
  state.multiplayer.roomCode = null;
  state.multiplayer.seats = {};
  state.multiplayer.isHost = false;
  state.multiplayer.ownedRole = null;
  state.multiplayer.modalOpen = false;
  const backup = loadSoloSandboxBackup();
  if (backup) {
    state.sandbox = {
      ...backup,
      activeRole: state.sandbox?.activeRole || backup.activeRole || 'buyer1',
    };
    saveSandbox(state.sandbox);
  }
  setRoomUrlParam(null);
  if (isServerConnected()) {
    startLiveSyncForCurrentContext();
  } else {
    disconnectLiveSync();
  }
  requestRender();
}
