import './app.css';
import { getTokenMeta } from './config.js';
import { formatTusdc, parseTusdc } from './soroban.js';
import { inferRouteName, offsetMetersToCoords } from './presets.js';
import { buildDefaultCreateForm, readCreateFormValues } from './components/createStash.js';
import { renderMpesaModal, renderMpesaSmsToast } from './components/mpesaModal.js';
import { renderRoomModal } from './components/roomModal.js';
import { tickTimelineCountdowns } from './components/timelineBar.js';
import { formatKes, tusdcStroopsToKes } from './mpesaRamp.js';
import { clearSpendingHistory, saveSandbox } from './wallet.js';
import {
  escapeHtml,
  friendlyStatus,
  getActiveSigner,
  listAllEphemeralRecords,
  setRenderHandler,
  state,
} from './state.js';
import {
  clearAllLocalAppData,
  handleAttestBuyerDelivery,
  handleAttestBuyerDeliveryPasskey,
  handleAttestOriginHandover,
  handleClaimDeliveryWithCode,
  handleClaimRefund,
  handleClaimRoomRole,
  handleClaimSavings,
  handleCloseMpesaModal,
  handleCloseRoomModal,
  handleConfirmMpesaJoin,
  handleConnectFreighter,
  handleCreateRoom,
  handleCreateStashSubmit,
  handleDismissMpesaSmsToast,
  handleGeoPick,
  handleHostUnlockSeat,
  handleJoinRoom,
  handleJoinStashSubmit,
  handleLeaveRoom,
  handleLockStash,
  handleManualSweepEphemeral,
  handleMintTusdc,
  handleOpenMpesaModal,
  handleOpenRoomModal,
  handleResetSandbox,
  handleReleaseBuyerDelivery,
  handleSetupSandbox,
  initServerAndLiveSync,
  loadStashData,
  refreshActiveBalance,
  refreshWalletBalances,
} from './actions.js';
import { renderHeader } from './views/header.js';
import {
  MAP_CX,
  MAP_CY,
  MAP_H,
  MAP_MAX_RX,
  MAP_MAX_RY,
  MAP_W,
  renderMapColumn,
} from './views/isometricMap.js';
import { renderChatTab } from './views/chatTab.js';
import { renderCreateTab, renderStashesTab } from './views/stashesTab.js';
import { renderWalletsTab } from './views/walletsTab.js';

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
    (e) =>
      e.status === 'active' &&
      (e.fundingSource === 'mpesa' || !activeSigner || e.parentPublicKey === activeSigner.publicKey)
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
      ${renderMpesaModal()}
      ${renderRoomModal()}
      ${renderMpesaSmsToast()}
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
  ['btn-open-create', 'btn-open-create-list', 'btn-open-create-composer'].forEach((id) => {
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

  // Multi-user room modal controls
  const openRoomBtn = document.getElementById('btn-open-room-modal');
  if (openRoomBtn) {
    openRoomBtn.addEventListener('click', handleOpenRoomModal);
  }
  document.querySelectorAll('[data-open-room-modal]').forEach((btn) => {
    btn.addEventListener('click', handleOpenRoomModal);
  });

  ['btn-close-room-modal', 'btn-close-room-done'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', handleCloseRoomModal);
  });

  const roomOverlay = document.getElementById('room-modal-overlay');
  if (roomOverlay) {
    roomOverlay.addEventListener('click', (e) => {
      if (e.target === roomOverlay) handleCloseRoomModal();
    });
  }

  const roomNameInput = document.getElementById('room-display-name');
  if (roomNameInput) {
    roomNameInput.addEventListener('input', () => {
      state.multiplayer.displayName = roomNameInput.value;
    });
  }

  const roomCodeInput = document.getElementById('room-join-code');
  if (roomCodeInput) {
    roomCodeInput.addEventListener('input', () => {
      state.multiplayer.joinCodeInput = roomCodeInput.value.toUpperCase();
    });
  }

  const createRoomBtn = document.getElementById('btn-create-room');
  if (createRoomBtn) {
    createRoomBtn.addEventListener('click', () => {
      const name = document.getElementById('room-display-name')?.value || state.multiplayer.displayName;
      handleCreateRoom(name);
    });
  }

  const joinRoomForm = document.getElementById('join-room-form');
  if (joinRoomForm) {
    joinRoomForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = document.getElementById('room-join-code')?.value || state.multiplayer.joinCodeInput;
      const name = document.getElementById('room-display-name')?.value || state.multiplayer.displayName;
      handleJoinRoom(code, name);
    });
  }

  const stashesJoinInput = document.getElementById('stashes-join-code-input');
  if (stashesJoinInput) {
    stashesJoinInput.addEventListener('input', () => {
      state.multiplayer.joinCodeInput = stashesJoinInput.value.toUpperCase();
    });
  }

  const stashesJoinForm = document.getElementById('stashes-join-code-form');
  if (stashesJoinForm) {
    stashesJoinForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = document.getElementById('stashes-join-code-input')?.value || state.multiplayer.joinCodeInput;
      handleJoinRoom(code, state.multiplayer.displayName);
    });
  }

  const copyRoomLinkBtn = document.getElementById('btn-copy-room-link');
  if (copyRoomLinkBtn) {
    copyRoomLinkBtn.addEventListener('click', async () => {
      const url = copyRoomLinkBtn.dataset.roomInviteUrl;
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        copyRoomLinkBtn.textContent = 'Copied Link ✓';
        setTimeout(() => {
          if (copyRoomLinkBtn.isConnected) copyRoomLinkBtn.textContent = 'Copy Invite Link';
        }, 1600);
      } catch {
        // ignore clipboard error
      }
    });
  }

  document.querySelectorAll('[data-claim-room-role]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const roleId = btn.dataset.claimRoomRole;
      handleClaimRoomRole(roleId);
    });
  });

  document.querySelectorAll('[data-host-unlock-role]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const roleId = btn.dataset.hostUnlockRole;
      handleHostUnlockSeat(roleId);
    });
  });

  const leaveRoomBtn = document.getElementById('btn-leave-room');
  if (leaveRoomBtn) {
    leaveRoomBtn.addEventListener('click', handleLeaveRoom);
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

  const acctPop = document.getElementById('account-popover');
  if (acctPop) {
    acctPop.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  }

  document.querySelectorAll('[data-wallet-mode]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.walletMode = btn.dataset.walletMode;
      state.activeBalance = null;
      render();
      refreshActiveBalance();
    });
  });

  document.querySelectorAll('[data-switch-role]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      if (!state.sandbox) return;
      const fromPopover = Boolean(btn.closest('#account-popover'));
      if (fromPopover) e.stopPropagation();
      const targetRole = btn.dataset.switchRole;
      if (state.multiplayer?.roomCode) {
        if (targetRole === state.multiplayer.ownedRole && state.sandbox.activeRole === targetRole) {
          if (!fromPopover) state.showAccountMenu = false;
          render();
          return;
        }
        const seat = state.multiplayer.seats?.[targetRole];
        if (seat && targetRole !== state.multiplayer.ownedRole) {
          state.notice = `${targetRole} is locked by ${seat.name}. Pick an open seat or ask the room host to unlock it.`;
          render();
          return;
        }
        if (!fromPopover) state.showAccountMenu = false;
        handleClaimRoomRole(targetRole);
        return;
      }
      state.sandbox.activeRole = targetRole;
      saveSandbox(state.sandbox);
      if (!fromPopover) {
        state.showAccountMenu = false;
      }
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
      const mpesaBtn = document.getElementById('btn-open-mpesa-modal');
      const mpesaNoWalletBtn = document.getElementById('btn-open-mpesa-modal-nowallet');
      if (state.geo.quoteStroops !== null) {
        try {
          const g = parseTusdc(goodsInput.value);
          if (g > 0n) {
            const total = g + state.geo.quoteStroops;
            if (btn) {
              btn.textContent = `Wallet · $${formatTusdc(total)}`;
              btn.disabled = false;
            }
            if (mpesaBtn) {
              mpesaBtn.textContent = `Pay M-Pesa · ${formatKes(tusdcStroopsToKes(total))}`;
              mpesaBtn.disabled = false;
            }
            if (mpesaNoWalletBtn) {
              mpesaNoWalletBtn.textContent = `Pay M-Pesa · ${formatKes(tusdcStroopsToKes(total))}`;
              mpesaNoWalletBtn.disabled = false;
            }
            return;
          }
        } catch {
          // invalid number
        }
        if (btn) btn.disabled = true;
        if (mpesaBtn) mpesaBtn.disabled = true;
        if (mpesaNoWalletBtn) mpesaNoWalletBtn.disabled = true;
      }
    });
  }

  ['btn-open-mpesa-modal', 'btn-open-mpesa-modal-nowallet'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', handleOpenMpesaModal);
  });

  ['btn-close-mpesa-modal', 'btn-cancel-mpesa-modal', 'btn-done-mpesa-modal'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', handleCloseMpesaModal);
  });

  document.querySelectorAll('[data-mpesa-next-role]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextRole = btn.dataset.mpesaNextRole;
      state.mpesaModal.open = false;
      state.mpesaModal.error = null;
      if (nextRole && state.sandbox?.actors?.[nextRole]) {
        if (state.multiplayer?.roomCode) {
          const seat = state.multiplayer.seats?.[nextRole];
          if (seat && nextRole !== state.multiplayer.ownedRole) {
            state.notice = `${nextRole} is locked by ${seat.name}.`;
            render();
            return;
          }
          state.showAccountMenu = false;
          handleClaimRoomRole(nextRole);
          return;
        }
        state.sandbox.activeRole = nextRole;
        saveSandbox(state.sandbox);
        state.showAccountMenu = false;
        state.activeBalance = null;
      }
      render();
      refreshActiveBalance();
    });
  });

  const mpesaOverlay = document.getElementById('mpesa-modal-overlay');
  if (mpesaOverlay) {
    mpesaOverlay.addEventListener('click', (e) => {
      if (e.target === mpesaOverlay) handleCloseMpesaModal();
    });
  }

  const mpesaForm = document.getElementById('mpesa-stk-form');
  if (mpesaForm) {
    mpesaForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const phone = document.getElementById('mpesa-phone-input')?.value || '';
      const pin = document.getElementById('mpesa-pin-input')?.value || '';
      const regPk = Boolean(document.getElementById('mpesa-passkey-check')?.checked);
      handleConfirmMpesaJoin({ phone, pin, registerPasskey: regPk });
    });
  }

  const dismissMpesaToast = document.getElementById('btn-dismiss-mpesa-toast');
  if (dismissMpesaToast) {
    dismissMpesaToast.addEventListener('click', handleDismissMpesaSmsToast);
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

  ['btn-attest-origin', 'btn-attest-origin-composer'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', handleAttestOriginHandover);
  });

  document.querySelectorAll('[data-attest-wallet-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => handleAttestBuyerDelivery(btn.dataset.attestWalletBuyer));
  });

  document.querySelectorAll('[data-attest-passkey-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => handleAttestBuyerDeliveryPasskey(btn.dataset.attestPasskeyBuyer));
  });

  document.querySelectorAll('[data-copy-handover-code]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const code = btn.dataset.copyHandoverCode;
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        btn.textContent = 'Copied';
        setTimeout(() => {
          if (btn.isConnected) btn.textContent = 'Copy';
        }, 1200);
      } catch {
        // ignore clipboard error
      }
    });
  });

  document.querySelectorAll('[data-claim-handover-form]').forEach((form) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const buyer = form.dataset.claimHandoverBuyer;
      const input = form.querySelector('input[name="handover_code"]');
      handleClaimDeliveryWithCode(buyer, input ? input.value : '');
    });
  });

  document.querySelectorAll('[data-scan-handover-buyer]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const buyer = btn.dataset.scanHandoverBuyer;
      if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
        state.error = 'QR camera scanning is not supported in this browser. Type the 8-character PIN instead.';
        render();
        return;
      }
      let stream = null;
      const overlay = document.createElement('div');
      overlay.className = 'hc-qr-scanner-overlay';
      overlay.innerHTML = `
        <div class="hc-qr-scanner-box">
          <div class="hc-qr-scanner-head">
            <span>Scan Buyer Handover QR</span>
            <button type="button" class="hc-btn" id="btn-close-qr-scanner">Close</button>
          </div>
          <video class="hc-qr-scanner-video" autoplay playsinline muted></video>
        </div>
      `;
      document.body.appendChild(overlay);
      const cleanup = () => {
        if (stream) {
          stream.getTracks().forEach((t) => t.stop());
          stream = null;
        }
        overlay.remove();
      };
      overlay.querySelector('#btn-close-qr-scanner')?.addEventListener('click', cleanup);
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        });
        const video = overlay.querySelector('video');
        video.srcObject = stream;
        await video.play();
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        let scanning = true;
        const tick = async () => {
          if (!scanning || !overlay.isConnected) return;
          try {
            const codes = await detector.detect(video);
            if (codes.length > 0 && codes[0].rawValue) {
              scanning = false;
              const scanned = codes[0].rawValue;
              cleanup();
              handleClaimDeliveryWithCode(buyer, scanned);
              return;
            }
          } catch {
            // continue scanning
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      } catch (err) {
        cleanup();
        state.error = `Camera unavailable: ${err.message || String(err)}. Enter the buyer’s PIN instead.`;
        render();
      }
    });
  });

  document.querySelectorAll('[data-release-delivery-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => handleReleaseBuyerDelivery(btn.dataset.releaseDeliveryBuyer));
  });

  document.querySelectorAll('[data-claim-refund-buyer]').forEach((btn) => {
    btn.addEventListener('click', () => handleClaimRefund(btn.dataset.claimRefundBuyer));
  });

  document.querySelectorAll('[data-sweep-ephemeral-stash]').forEach((btn) => {
    btn.addEventListener('click', () =>
      handleManualSweepEphemeral(
        Number(btn.dataset.sweepEphemeralStash),
        btn.dataset.sweepEphemeralAddr || null
      )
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

setRenderHandler(render);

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

// Support ?reset=1 URL param to wipe all local wallets, ephemeral sessions, M-Pesa & chat receipts
if (new URLSearchParams(window.location.search).get('reset') === '1') {
  clearAllLocalAppData();
  state.sandbox = null;
  state.freighterAddress = null;
  state.activeBalance = null;
  state.txLog = [];
  state.walletBalances = { loading: false, lastUpdated: null, byAddress: {} };
  state.mpesaSmsToast = null;
  state.createForm = buildDefaultCreateForm(state.createForm.presetId, null);
  state.notice = 'Cleared all local wallets, ephemeral sessions, M-Pesa history, and chat receipts.';
  window.history.replaceState({}, '', window.location.pathname);
}

// Boot
render();
loadStashData(1);
refreshActiveBalance();
initServerAndLiveSync();
