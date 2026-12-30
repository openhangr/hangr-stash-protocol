import { CONFIG, contractExplorerUrl, shortAddr } from '../config.js';
import { formatTusdc } from '../soroban.js';
import { SANDBOX_ROLES } from '../wallet.js';
import { getClientId } from '../serverClient.js';
import { cleanLabel, escapeHtml, friendlyStatus, state } from '../state.js';

export function renderHeader(activeSigner) {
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
        <button
          type="button"
          class="hdr-btn ${state.multiplayer?.roomCode ? 'hdr-btn-room-active' : ''}"
          id="btn-open-room-modal"
          title="${state.multiplayer?.serverConnected ? 'Live sync connected — share or join a Stash by code' : 'Share or join a Stash by code'}"
        >
          <span class="hdr-live-dot ${state.multiplayer?.serverConnected ? '' : 'is-offline'}"></span>
          <span>${
            state.multiplayer?.roomCode
              ? `Code · ${escapeHtml(state.multiplayer.roomCode)}`
              : 'Share / Join'
          }</span>
        </button>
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
      const inRoom = Boolean(state.multiplayer?.roomCode);
      const myClientId = getClientId();
      const rolesHtml = SANDBOX_ROLES.map((r) => {
        const seat = inRoom ? state.multiplayer?.seats?.[r.id] : null;
        const isLockedByOther = Boolean(
          inRoom && seat && !(seat.clientId === myClientId && state.multiplayer?.ownedRole === r.id)
        );
        const active = state.sandbox.activeRole === r.id ? 'is-active' : '';
        const lockedClass = isLockedByOther ? 'is-locked' : '';
        const label = isLockedByOther ? `🔒 ${r.label}` : r.label;
        const title = isLockedByOther ? `Locked by ${seat.name}` : r.label;
        return `
          <button
            type="button"
            class="pop-role-btn ${active} ${lockedClass}"
            data-switch-role="${r.id}"
            title="${escapeHtml(title)}"
            ${busy || isLockedByOther ? 'disabled' : ''}
          >
            ${escapeHtml(label)}
          </button>
        `;
      }).join('');

      bodyHtml = `
        <div class="pop-roles">${rolesHtml}</div>
        <div class="pop-actions">
          <button type="button" class="hdr-btn" id="btn-mint-tusdc" ${busy ? 'disabled' : ''}>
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
