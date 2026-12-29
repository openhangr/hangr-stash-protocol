import { accountExplorerUrl, shortAddr, txExplorerUrl } from '../config.js';
import { formatTusdc } from '../soroban.js';
import { formatKes, loadRampSponsor } from '../mpesaRamp.js';
import { loadSpendingHistory } from '../wallet.js';
import {
  cleanLabel,
  escapeHtml,
  formatRelativeTime,
  formatXlm,
  getEphemeralSweepEligibility,
  listAllEphemeralRecords,
  state,
} from '../state.js';

function renderSpendingHistorySection(activeSigner) {
  const parentAddr = activeSigner?.publicKey || null;
  const rampAddr = loadRampSponsor()?.publicKey || null;
  const allHistory = loadSpendingHistory();
  const userHistory = allHistory.filter((item) => {
    if (parentAddr && (item.parentPublicKey === parentAddr || item.address === parentAddr)) {
      return true;
    }
    if (rampAddr && item.parentPublicKey === rampAddr) {
      return true;
    }
    return false;
  });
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

export function renderWalletsTab(activeSigner) {
  const allEphemerals = listAllEphemeralRecords();
  const parentAddr = activeSigner?.publicKey || null;
  const mpesaEphemerals = allEphemerals.filter((e) => e.fundingSource === 'mpesa');
  const walletEphemerals = allEphemerals.filter((e) => e.fundingSource !== 'mpesa');
  const myEphemerals = parentAddr
    ? walletEphemerals.filter((e) => e.parentPublicKey === parentAddr)
    : [];
  const otherEphemerals = parentAddr
    ? walletEphemerals.filter((e) => e.parentPublicKey !== parentAddr)
    : walletEphemerals;

  const balMap = state.walletBalances.byAddress;
  const parentInfo = parentAddr ? balMap[parentAddr] : null;
  const parentTusdc = parentInfo?.tusdc ?? state.activeBalance;
  const parentXlm = parentInfo?.xlm ?? null;

  let activeEphTusdc = 0n;
  let activeEphXlm = 0;
  let activeEphCount = 0;
  for (const eph of [...mpesaEphemerals, ...myEphemerals]) {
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
    const isMpesa = eph.fundingSource === 'mpesa';
    const sponsoredBadge =
      isMpesa
        ? '<span class="wallet-tag is-mpesa">M-Pesa Ramp</span>'
        : info?.numSponsored > 0
          ? '<span class="wallet-tag is-sponsored">Sponsored reserve</span>'
          : '';
    const lifecycleLinks = [
      eph.createTx
        ? `<a class="hc-link" href="${txExplorerUrl(eph.createTx)}" target="_blank" rel="noreferrer">birth ↗</a>`
        : '',
      eph.mergeTx
        ? `<a class="hc-link" href="${txExplorerUrl(eph.mergeTx)}" target="_blank" rel="noreferrer">merged ↗</a>`
        : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const mpesaPayoutLine =
      isMpesa && !isActive && eph.mpesaPayoutReceipt
        ? `<div class="wallet-mpesa-note">B2C ${escapeHtml(eph.mpesaPayoutReceipt)}${eph.mpesaPayoutKes > 0 ? ` · ${formatKes(eph.mpesaPayoutKes)} returned` : ' · 0 XLM left behind'}</div>`
        : isMpesa && eph.mpesaReceipt
          ? `<div class="wallet-mpesa-note">STK ${escapeHtml(eph.mpesaReceipt)} · ${formatKes(eph.mpesaPaidKes || 0)} · no persistent wallet</div>`
          : '';

    const loadedStashMatches =
      state.stash && Number(state.stash.id) === Number(eph.stashId) ? state.stash : null;
    const sweepEligibility = loadedStashMatches
      ? getEphemeralSweepEligibility(loadedStashMatches, eph.publicKey)
      : { canSweep: true, reason: null };
    const sweepDisabled = busy || !sweepEligibility.canSweep;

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
        ${mpesaPayoutLine}
        <div class="wallet-row-meta">
          <span class="wallet-addr-wrap">
            <span>${escapeHtml(eph.parentLabel || 'Buyer')}</span>
            <span>·</span>
            <a class="hc-link" href="${accountExplorerUrl(eph.publicKey)}" target="_blank" rel="noreferrer">${shortAddr(eph.publicKey, 6, 5)}</a>
            ${lifecycleLinks ? `<span>·</span>${lifecycleLinks}` : ''}
          </span>
          <span class="wallet-row-actions">
            <button type="button" class="wallet-mini-btn" data-select-stash="${eph.stashId}">Open</button>
            ${
              allowSweep && isActive
                ? `<button type="button" class="wallet-mini-btn is-accent" data-sweep-ephemeral-stash="${eph.stashId}" data-sweep-ephemeral-addr="${escapeHtml(eph.publicKey)}" ${sweepDisabled ? 'disabled' : ''} ${sweepEligibility.reason ? `title="${escapeHtml(sweepEligibility.reason)}"` : ''}>${sweepEligibility.canSweep ? (isMpesa ? 'Close &amp; B2C' : 'Sweep &amp; merge') : 'In escrow'}</button>`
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
                    <button type="button" class="wallet-mini-btn" id="btn-wallet-mint-tusdc" ${busy ? 'disabled' : ''}>+1,000 TUSDC</button>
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

      ${
        mpesaEphemerals.length > 0
          ? `
            <div class="wallet-section">
              <div class="wallet-section-head">
                <span>M-Pesa ephemeral wallets (${mpesaEphemerals.length})</span>
                <span class="wallet-section-hint">Wallet-less · born on STK, deleted on merge</span>
              </div>
              ${mpesaEphemerals.map((eph) => renderEphemeralRow(eph, true)).join('')}
            </div>
          `
          : ''
      }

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
