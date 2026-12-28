import { CONFIG, shortAddr } from '../config.js';
import { formatTusdc } from '../soroban.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatDuration(totalSec) {
  const abs = Math.abs(Math.floor(totalSec));
  const d = Math.floor(abs / 86400);
  const h = Math.floor((abs % 86400) / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const s = abs % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatCountdownLabel(targetSec, nowSec = Math.floor(Date.now() / 1000)) {
  if (!targetSec) return '—';
  const diff = targetSec - nowSec;
  if (diff > 0) return `in ${formatDuration(diff)}`;
  if (diff === 0) return 'now';
  return `${formatDuration(diff)} ago`;
}

export function formatVerbCountdown(
  targetSec,
  nowSec = Math.floor(Date.now() / 1000),
  futureVerb = 'Closes',
  pastVerb = 'Closed'
) {
  if (!targetSec) return '—';
  const diff = targetSec - nowSec;
  if (diff > 0) return `${futureVerb} in ${formatDuration(diff)}`;
  if (diff === 0) return `${futureVerb} now`;
  return `${pastVerb} ${formatDuration(diff)} ago`;
}

/**
 * Mirrors the exact on-chain refund logic in `contracts/stash/src/lib.rs::claim_refund`.
 */
export function computeRefundBreakdown(stash, buyerLeg, nowSec = Math.floor(Date.now() / 1000)) {
  if (stash.status === 'Completed') {
    return {
      eligibleNow: false,
      alreadyRefunded: Boolean(buyerLeg.refunded),
      projectedStatus: 'Completed',
      goods: 0n,
      delivery: 0n,
      savings: 0n,
      total: 0n,
    };
  }

  if (buyerLeg.refunded) {
    return {
      eligibleNow: false,
      alreadyRefunded: true,
      projectedStatus: stash.status,
      goods: 0n,
      delivery: 0n,
      savings: 0n,
      total: 0n,
    };
  }

  const isUnderfunded = stash.total_delivery_deposited < stash.rider_base_fee;
  let eligibleNow = false;
  let projectedStatus = stash.status;

  if (stash.status === 'Pooling') {
    eligibleNow = nowSec > stash.pooling_deadline && isUnderfunded;
    projectedStatus = 'Cancelled';
  } else if (stash.status === 'Locked') {
    eligibleNow = nowSec > stash.grace_deadline;
    const anyAttested = stash.buyers.some((b) => b.delivered_attested);
    projectedStatus = anyAttested ? 'PartiallySettled' : 'Cancelled';
  } else if (stash.status === 'Cancelled') {
    eligibleNow = true;
    projectedStatus = 'Cancelled';
  } else if (stash.status === 'PartiallySettled') {
    eligibleNow = true;
    projectedStatus = 'PartiallySettled';
  }

  let goods = 0n;
  let delivery = 0n;
  let savings = 0n;

  if (projectedStatus === 'Cancelled') {
    goods = buyerLeg.goods_amount;
    if (stash.status === 'Pooling') {
      delivery = buyerLeg.delivery_deposit;
      savings = 0n;
    } else if (buyerLeg.savings_claimed) {
      delivery = buyerLeg.actual_delivery_fee;
      savings = 0n;
    } else {
      delivery = buyerLeg.actual_delivery_fee;
      savings =
        buyerLeg.delivery_deposit > buyerLeg.actual_delivery_fee
          ? buyerLeg.delivery_deposit - buyerLeg.actual_delivery_fee
          : 0n;
    }
  } else if (projectedStatus === 'PartiallySettled') {
    goods = buyerLeg.delivered_attested ? 0n : buyerLeg.goods_amount;
    delivery = buyerLeg.delivered_attested ? 0n : buyerLeg.actual_delivery_fee;
    savings = buyerLeg.savings_claimed
      ? 0n
      : buyerLeg.delivery_deposit > buyerLeg.actual_delivery_fee
        ? buyerLeg.delivery_deposit - buyerLeg.actual_delivery_fee
        : 0n;
  }

  return {
    eligibleNow,
    alreadyRefunded: false,
    projectedStatus,
    goods,
    delivery,
    savings,
    total: goods + delivery + savings,
  };
}

/**
 * Lightweight 1-second DOM updater for countdown spans so forms never lose focus.
 */
export function tickTimelineCountdowns() {
  const nowSec = Math.floor(Date.now() / 1000);
  document.querySelectorAll('[data-countdown-target]').forEach((el) => {
    const target = Number(el.getAttribute('data-countdown-target'));
    if (Number.isFinite(target) && target > 0) {
      const futureVerb = el.getAttribute('data-countdown-future');
      const pastVerb = el.getAttribute('data-countdown-past');
      el.textContent =
        futureVerb && pastVerb
          ? formatVerbCountdown(target, nowSec, futureVerb, pastVerb)
          : formatCountdownLabel(target, nowSec);
    }
  });
}

function getTimelinePhase(stash, nowSec) {
  if (stash.status === 'Completed') return 'completed';
  if (stash.status === 'Cancelled') return 'cutoff';
  if (stash.status === 'PartiallySettled') return 'cutoff';
  if (stash.status === 'Pooling') return 'pooling';
  // Locked
  if (nowSec <= stash.delivery_deadline) return 'locked';
  if (nowSec <= stash.grace_deadline) return 'grace';
  return 'cutoff';
}

function renderContextualBanner(stash, nowSec) {
  const isUnderfunded = stash.total_delivery_deposited < stash.rider_base_fee;

  if (stash.status === 'Completed') {
    return `
      <div class="timeline-banner banner-green">
        <strong>Lifecycle Complete</strong> — All goods and delivery obligations settled on-chain with zero residual balance.
      </div>
    `;
  }

  if (stash.status === 'Pooling') {
    if (nowSec > stash.pooling_deadline) {
      if (isUnderfunded) {
        return `
          <div class="timeline-banner banner-red">
            <strong>Pooling Deadline Passed (Underfunded)</strong> — Delivery deposits (${formatTusdc(stash.total_delivery_deposited)}) are below rider base fee (${formatTusdc(stash.rider_base_fee)} ${CONFIG.tokenSymbol}). Anyone can call <code>lock_stash</code> (Cancelled) or buyers can call <code>claim_refund</code> directly below.
          </div>
        `;
      }
      return `
        <div class="timeline-banner banner-blue">
          <strong>Pooling Deadline Passed (Funded)</strong> — Delivery base fee is covered. Anyone can trigger permissionless <code>lock_stash</code> to advance into Locked fulfillment.
        </div>
      `;
    }
    return `
      <div class="timeline-banner banner-neutral">
        <strong>Pooling Open</strong> — Buyers can join until pooling deadline (<span class="mono" data-countdown-target="${stash.pooling_deadline}">${formatCountdownLabel(stash.pooling_deadline, nowSec)}</span>), or auto-lock early when all ${stash.max_buyers} slots fill.
      </div>
    `;
  }

  if (stash.status === 'Locked') {
    if (nowSec <= stash.delivery_deadline) {
      return `
        <div class="timeline-banner banner-blue">
          <strong>Active Delivery Window</strong> — Origin handover and per-buyer delivery attestations are open. Refunds remain locked until after the hard cutoff (<span class="mono" data-countdown-target="${stash.grace_deadline}">${formatCountdownLabel(stash.grace_deadline, nowSec)}</span>).
        </div>
      `;
    }
    if (nowSec <= stash.grace_deadline) {
      return `
        <div class="timeline-banner banner-amber">
          <strong>Grace Window Active</strong> — Delivery deadline passed, but late delivery attestations are still allowed until <span class="mono" data-countdown-target="${stash.grace_deadline}">${formatCountdownLabel(stash.grace_deadline, nowSec)}</span>. Refunds remain locked during grace so buyers cannot cut off an in-flight rider early.
        </div>
      `;
    }
    return `
      <div class="timeline-banner banner-red">
        <strong>Grace Window Closed (Hard Cutoff Passed)</strong> — New attestations are now disabled (<code>DeliveryWindowClosed</code>). Unattested legs are refundable via <code>claim_refund</code> below, while already-attested legs remain releasable.
      </div>
    `;
  }

  if (stash.status === 'PartiallySettled') {
    return `
      <div class="timeline-banner banner-red">
        <strong>Partially Settled</strong> — Grace window closed. Already-attested obligations remain releasable; all unattested legs and unclaimed savings can be recovered via <code>claim_refund</code> below.
      </div>
    `;
  }

  // Cancelled
  return `
    <div class="timeline-banner banner-red">
      <strong>Stash Cancelled</strong> — Full buyer deposits (goods + delivery) are unlocked for self-service recovery via <code>claim_refund</code> below.
    </div>
  `;
}

export function renderTimelineAndRefundPanel(stash, ctx) {
  if (!stash) return '';

  const {
    activeSigner,
    isBusy,
    getKnownLabel,
    findSandboxRoleIdForAddress,
  } = ctx;

  const nowSec = Math.floor(Date.now() / 1000);
  const phase = getTimelinePhase(stash, nowSec);

  const stageOrder = ['pooling', 'locked', 'grace', 'cutoff'];
  const currentIdx = phase === 'completed' ? 4 : stageOrder.indexOf(phase);

  const stages = [
    {
      key: 'pooling',
      title: '1. Pooling',
      deadline: stash.pooling_deadline,
      sub: 'Geo-fenced joining & dynamic deposits',
    },
    {
      key: 'locked',
      title: '2. Locked / Delivery',
      deadline: stash.delivery_deadline,
      sub: 'Origin handover & per-buyer attestations',
    },
    {
      key: 'grace',
      title: '3. Grace Window',
      deadline: stash.grace_deadline,
      sub: 'Late attestations open · refunds locked',
    },
    {
      key: 'cutoff',
      title: '4. Hard Cutoff',
      deadline: null,
      sub: 'Unattested legs refundable · attested releasable',
    },
  ];

  const stepsHtml = stages
    .map((st, idx) => {
      let stateClass = 'upcoming';
      if (phase === 'completed' || idx < currentIdx) stateClass = 'done';
      else if (idx === currentIdx) stateClass = st.key === 'grace' ? 'active-amber' : st.key === 'cutoff' ? 'active-red' : 'active';

      const countdownHtml = st.deadline
        ? `<div class="timeline-countdown mono" data-countdown-target="${st.deadline}">${formatCountdownLabel(st.deadline, nowSec)}</div>`
        : `<div class="timeline-countdown mono">${phase === 'cutoff' ? 'Active now' : 'Post-grace'}</div>`;

      return `
        <div class="timeline-step ${stateClass}">
          <div class="timeline-step-title">${st.title}</div>
          ${countdownHtml}
          <div class="timeline-step-sub">${st.sub}</div>
        </div>
      `;
    })
    .join('');

  // Refund Controls section
  const isRefundWindowOpen =
    stash.status === 'Cancelled' ||
    stash.status === 'PartiallySettled' ||
    (stash.status === 'Locked' && nowSec > stash.grace_deadline) ||
    (stash.status === 'Pooling' &&
      nowSec > stash.pooling_deadline &&
      stash.total_delivery_deposited < stash.rider_base_fee);

  let refundSectionHtml = '';
  if (stash.status !== 'Completed' && stash.buyers.length > 0) {
    const refundCards = stash.buyers
      .map((b, idx) => {
        const bd = computeRefundBreakdown(stash, b, nowSec);
        const label = getKnownLabel(b.buyer) || `Buyer #${idx + 1}`;
        const isActiveBuyer = activeSigner?.publicKey === b.buyer;
        const sandboxRoleId = findSandboxRoleIdForAddress(b.buyer);

        let actionHtml = '';
        if (bd.alreadyRefunded) {
          actionHtml = `<span class="pill pill-completed">Refunded</span>`;
        } else if (bd.total === 0n) {
          actionHtml = `<span class="pill pill-neutral">Nothing to Refund (Attested)</span>`;
        } else if (!bd.eligibleNow) {
          const unlockTs = stash.status === 'Pooling' ? stash.pooling_deadline : stash.grace_deadline;
          actionHtml = `
            <span class="muted" style="font-size:11.5px;">
              Unlocks <span class="mono" data-countdown-target="${unlockTs}">${formatCountdownLabel(unlockTs, nowSec)}</span>
            </span>
          `;
        } else if (isActiveBuyer) {
          actionHtml = `
            <button
              class="btn btn-sm btn-danger"
              data-claim-refund-buyer="${b.buyer}"
              ${isBusy ? 'disabled' : ''}
            >
              Claim Refund (+${formatTusdc(bd.total)} ${CONFIG.tokenSymbol})
            </button>
          `;
        } else if (sandboxRoleId) {
          actionHtml = `
            <button class="btn btn-sm btn-ghost" data-switch-role="${sandboxRoleId}" ${isBusy ? 'disabled' : ''}>
              Switch to ${escapeHtml(label)}
            </button>
          `;
        } else {
          actionHtml = `<span class="muted" style="font-size:11.5px;">Connect buyer wallet</span>`;
        }

        return `
          <div class="refund-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
              <strong style="font-size:12.5px;">${escapeHtml(label)}</strong>
              <span class="mono muted" style="font-size:11px;">${shortAddr(b.buyer, 4, 4)}</span>
            </div>
            <div class="savings-numbers">
              <div>Unattested goods: <span class="mono">${formatTusdc(bd.goods)}</span></div>
              <div>Unattested delivery: <span class="mono">${formatTusdc(bd.delivery)}</span></div>
              <div>Unclaimed savings: <span class="mono">${formatTusdc(bd.savings)}</span></div>
              <div style="margin-top:2px;">
                ${bd.eligibleNow ? 'Refundable now' : 'If unattested at cutoff'}:
                <strong class="mono" style="color:${bd.total > 0n ? '#fca5a5' : 'var(--muted)'};">
                  ${formatTusdc(bd.total)} ${CONFIG.tokenSymbol}
                </strong>
              </div>
            </div>
            <div style="margin-top:8px;">${actionHtml}</div>
          </div>
        `;
      })
      .join('');

    refundSectionHtml = `
      <div class="subpanel" style="margin-top:12px;">
        <div class="subpanel-header">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>Refund Controls · <code>claim_refund</code></strong>
            <span class="pill ${isRefundWindowOpen ? 'pill-cancelled' : 'pill-neutral'}">
              ${isRefundWindowOpen ? 'Refunds Unlocked' : 'Safety Preview (Locked Until Cutoff)'}
            </span>
          </div>
          <span class="pill pill-neutral">Buyer Auth Required</span>
        </div>
        <div class="muted" style="font-size:11.5px;margin-bottom:10px;">
          ${
            isRefundWindowOpen
              ? 'Each buyer can independently recover their unattested goods, unattested delivery fee, and unclaimed pooling savings with zero admin intervention.'
              : 'No admin can seize or freeze funds. If the stash misses its hard cutoff without attestation, each buyer automatically unlocks self-service refunds below.'
          }
        </div>
        <div class="refund-grid">${refundCards}</div>
      </div>
    `;
  }

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Lifecycle Timeline & Grace-Period Safety</h3>
          <div class="muted" style="font-size:12px;">
            Real-time deadlines · Soft grace window protects in-flight riders · Hard cutoff guarantees buyer refunds
          </div>
        </div>
        <span class="pill pill-neutral">Zero-Admin Deadlines</span>
      </div>

      <div class="timeline-steps">${stepsHtml}</div>
      ${renderContextualBanner(stash, nowSec)}
      ${refundSectionHtml}
    </div>
  `;
}
