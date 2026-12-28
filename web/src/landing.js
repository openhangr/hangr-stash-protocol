/* Hangr Stash Protocol — Standalone Loaded-Scenes Landing Page
   Pure local interactive snapshots; no RPC or app router wired in yet. */

import {
  buildCityBlocksSvg,
  buildRoadsSvg,
  buildStreetPolyline,
} from './cityscape.js';

function initLandingCityscape() {
  const roadsEl = document.getElementById('lp-roads');
  const bldgsEl = document.getElementById('lp-buildings');
  const routesEl = document.getElementById('lp-routes');

  if (roadsEl) roadsEl.innerHTML = buildRoadsSvg();
  if (bldgsEl) bldgsEl.innerHTML = buildCityBlocksSvg('bldg');

  if (routesEl) {
    // Road-following corridor route: Origin -> Buyer A -> Buyer B (A+380m) -> Buyer C
    const mainRoute = buildStreetPolyline([
      { x: 145, y: 278 },
      { x: 372, y: 268 },
      { x: 468, y: 242 },
      { x: 572, y: 325 },
    ]);
    // Rejected off-route detour along street grid to Westlands
    const rejectedRoute = buildStreetPolyline([
      { x: 372, y: 268 },
      { x: 205, y: 92 },
    ]);

    const mid = mainRoute.pts[1] || { x: 265, y: 248 };
    const waypointsHtml = mainRoute.pts
      .slice(1, -1)
      .map(
        (p) =>
          `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.6" fill="#ffffff" stroke="#0d9f6e" stroke-width="1.5" />`
      )
      .join('');

    routesEl.innerHTML = `
      <polyline
        points="${mainRoute.pointsAttr}"
        fill="none"
        stroke="#ffffff"
        stroke-width="5.5"
        stroke-linecap="round"
        stroke-linejoin="round"
        opacity="0.88"
      />
      <polyline
        id="fp-main-route"
        points="${mainRoute.pointsAttr}"
        fill="none"
        stroke="#0d9f6e"
        stroke-width="2.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      ${waypointsHtml}
      <g transform="translate(${(mid.x - 52).toFixed(1)}, ${(mid.y - 24).toFixed(1)})">
        <rect width="104" height="20" rx="10" fill="rgba(255,255,255,0.96)" stroke="#0d9f6e" stroke-width="1.1" />
        <text x="52" y="13.5" text-anchor="middle" class="fp-pill-text">Road ~5.8 km</text>
      </g>
      <polyline
        id="fp-rejected-route"
        points="${rejectedRoute.pointsAttr}"
        fill="none"
        stroke="#b91c1c"
        stroke-width="1.6"
        stroke-dasharray="4 4"
        stroke-linecap="round"
        stroke-linejoin="round"
        opacity="0.72"
      />
    `;
  }
}

// =========================================================
// SCENE 1: Dynamic Field Pad (User-Clustered Stashes)
// =========================================================
const PIN_READOUTS = {
  origin:
    '<strong>Gikomba Wholesale (Origin)</strong> · Rider confirms pickup here ($0 released); Supplier is paid per-buyer on doorstep delivery ($1,000 TUSDC total).',
  buyer1:
    '<strong>Buyer 1 · Location A</strong> · Anchor buyer on Kilimani Rd (Core 1.0×). Deposit dropped $120 → $48 on lock.',
  buyer2:
    '<strong>Buyer 2 · Location A + 380m</strong> · +4.1% detour along Wood Ave ⇒ Coalesced into <strong>Stash #1 (Core 1.0×)</strong>.',
  stash1:
    '<strong>Stash #1 Cluster</strong> · Emerged dynamically around Buyers A &amp; B. 3 buyers pooled · Auto-Locked.',
  buyer3:
    '<strong>Buyer 3 · Yaya Edge</strong> · 1.9 km SW in Outer Ring ⇒ Joined Stash #1 at <strong>1.5× freight weight ($72)</strong>.',
  buyer4:
    '<strong>Westlands Request</strong> · +5.4 km off-corridor detour ⇒ Rejected (<code>OutsideGeoFence</code>) · Starts its own Stash.',
};

const CHAT_SCRIPT = [
  {
    who: 'Buyer 1 · Location A',
    time: '10:04',
    text: 'Opened Stash #1 from Gikomba → Kilimani Rd. Deposited $420 goods + $120 freight (Slot k = 1).',
  },
  {
    who: 'Buyer 2 · A + 380m',
    time: '10:07',
    text: 'Joined Stash #1 (+4% detour on Wood Ave). Registered TouchID P-256 Passkey for doorstep receipt.',
  },
  {
    who: 'Buyer 3 · Outer 1.5×',
    time: '10:11',
    text: 'Joined from Yaya Edge (Outer 1.5× ring). Freight split recalculated across 3.5× total weight.',
  },
  {
    who: 'Soroban Contract',
    time: '10:11',
    system: true,
    text: 'Auto-Locked Stash #1 · Buyer 1 savings unlocked ($72.00 TUSDC claimable). Ready for Rider pickup confirmation.',
  },
];

function initFieldPad() {
  initLandingCityscape();
  const readoutText = document.getElementById('fp-readout-text');
  const metricsOverlay = document.getElementById('fp-metrics-overlay');
  const canvasGrid = document.querySelector('.fp-canvas-grid');
  const toggleBtn = document.getElementById('fp-toggle-panel');
  const toggleLabel = document.getElementById('fp-toggle-label');

  // S / M toggle (Stash view vs Detour Metrics overlay)
  document.querySelectorAll('[data-fp-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.fpMode;
      document.querySelectorAll('[data-fp-mode]').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      if (metricsOverlay) {
        metricsOverlay.setAttribute('opacity', mode === 'M' ? '1' : '0');
      }
    });
  });

  // Watch / Hide Field Pad panel toggle
  if (toggleBtn && canvasGrid) {
    toggleBtn.addEventListener('click', () => {
      const hidden = canvasGrid.classList.toggle('is-panel-hidden');
      toggleBtn.setAttribute('aria-expanded', String(!hidden));
      if (toggleLabel) toggleLabel.textContent = hidden ? 'Show pad' : 'Watch';
    });
  }

  // Sync map pins <-> Field Pad list rows
  function selectPin(pinId) {
    document.querySelectorAll('.fp-node[data-fp-pin]').forEach((el) => {
      el.classList.toggle('is-selected', el.dataset.fpPin === pinId);
    });
    document.querySelectorAll('.fp-row[data-fp-pin]').forEach((el) => {
      el.classList.toggle('is-selected', el.dataset.fpPin === pinId);
    });
    if (readoutText && PIN_READOUTS[pinId]) {
      readoutText.innerHTML = PIN_READOUTS[pinId];
    }
  }

  document.querySelectorAll('[data-fp-pin]').forEach((el) => {
    const handler = () => selectPin(el.dataset.fpPin);
    el.addEventListener('click', handler);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handler();
      }
    });
  });

  // Ring filter chips inside Stashes tab
  document.querySelectorAll('[data-fp-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const filter = chip.dataset.fpFilter;
      document.querySelectorAll('[data-fp-filter]').forEach((c) => {
        c.classList.toggle('is-active', c === chip);
      });
      document.querySelectorAll('#fp-buyer-list .fp-row').forEach((row) => {
        const match = filter === 'all' || row.dataset.ring === filter;
        row.classList.toggle('is-hidden', !match);
      });
    });
  });

  // Tabs: Stashes | Live chat
  let chatTimer = null;
  const chatFeed = document.getElementById('fp-chat-feed');

  function replayChat() {
    if (!chatFeed) return;
    if (chatTimer) clearInterval(chatTimer);
    chatFeed.innerHTML = '';
    let idx = 0;

    const appendNext = () => {
      if (idx >= CHAT_SCRIPT.length) {
        clearInterval(chatTimer);
        chatTimer = null;
        return;
      }
      const item = CHAT_SCRIPT[idx++];
      const div = document.createElement('div');
      div.className = `fp-chat-msg${item.system ? ' is-system' : ''}`;
      div.innerHTML = `
        <div class="fp-chat-meta">
          <span>${item.who}</span>
          <span>${item.time}</span>
        </div>
        <div>${item.text}</div>
      `;
      chatFeed.appendChild(div);
    };

    appendNext();
    chatTimer = setInterval(appendNext, 950);
  }

  document.querySelectorAll('[data-fp-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.fpTab;
      document.querySelectorAll('[data-fp-tab]').forEach((t) => {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('[data-fp-pane]').forEach((pane) => {
        pane.classList.toggle('is-active', pane.dataset.fpPane === target);
      });
      if (target === 'chat') replayChat();
    });
  });

  const replayBtn = document.getElementById('fp-chat-replay');
  if (replayBtn) replayBtn.addEventListener('click', replayChat);
}

// =========================================================
// SCENE 2: Dynamic Deposit Curve & Savings Simulation
// =========================================================
const BASE_FEE = 120;
const CURVE_POINTS = [
  { k: 1, x: 76, pct: 100.0, y: 30 },
  { k: 2, x: 142, pct: 75.0, y: 80 },
  { k: 3, x: 208, pct: 60.0, y: 110 },
  { k: 4, x: 274, pct: 50.0, y: 130 },
  { k: 5, x: 340, pct: 42.86, y: 144 },
  { k: 6, x: 406, pct: 37.5, y: 155 },
  { k: 7, x: 472, pct: 33.34, y: 163 },
];

function initDepositCurve() {
  const nodesGroup = document.getElementById('curve-nodes');
  const slotBadge = document.getElementById('curve-slot-badge');
  const coreVal = document.getElementById('curve-core-val');
  const outerVal = document.getElementById('curve-outer-val');
  const savedVal = document.getElementById('curve-saved-val');
  if (!nodesGroup) return;

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function renderSlot(selectedK) {
    nodesGroup.innerHTML = '';
    const pt = CURVE_POINTS.find((p) => p.k === selectedK) || CURVE_POINTS[2];
    const coreUsd = (BASE_FEE * pt.pct) / 100;
    const outerPct = Math.min(100, pt.pct * 1.5);
    const outerUsd = (BASE_FEE * outerPct) / 100;
    const savedUsd = BASE_FEE - coreUsd;
    const savedPct = 100 - pt.pct;

    if (slotBadge) slotBadge.textContent = `Slot k = ${pt.k} · ${pt.pct.toFixed(pt.pct % 1 === 0 ? 1 : 2)}%`;
    if (coreVal) coreVal.textContent = `$${coreUsd.toFixed(2)}`;
    if (outerVal) outerVal.textContent = `$${outerUsd.toFixed(2)}`;
    if (savedVal) savedVal.textContent = `${savedPct.toFixed(1)}% ($${savedUsd.toFixed(2)})`;

    CURVE_POINTS.forEach((p) => {
      const g = document.createElementNS(SVG_NS, 'g');
      g.setAttribute('class', 'lp-curve-node');
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute('aria-label', `Slot k equals ${p.k}, ${p.pct} percent deposit`);

      const isSelected = p.k === pt.k;

      if (isSelected) {
        const halo = document.createElementNS(SVG_NS, 'circle');
        halo.setAttribute('cx', p.x);
        halo.setAttribute('cy', p.y);
        halo.setAttribute('r', '11');
        halo.setAttribute('fill', 'rgba(13, 159, 110, 0.18)');
        g.appendChild(halo);
      }

      const dot = document.createElementNS(SVG_NS, 'circle');
      dot.setAttribute('cx', p.x);
      dot.setAttribute('cy', p.y);
      dot.setAttribute('r', isSelected ? '5.5' : '4');
      dot.setAttribute('fill', isSelected ? '#0d9f6e' : '#f4f2ed');
      dot.setAttribute('stroke', '#0d9f6e');
      dot.setAttribute('stroke-width', '2');
      g.appendChild(dot);

      const label = document.createElementNS(SVG_NS, 'text');
      label.setAttribute('x', p.x);
      label.setAttribute('y', '208');
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('font-family', 'JetBrains Mono, monospace');
      label.setAttribute('font-size', '10.5');
      label.setAttribute('fill', isSelected ? '#1e2421' : '#5b574f');
      label.setAttribute('font-weight', isSelected ? '600' : '400');
      label.textContent = `k=${p.k}`;
      g.appendChild(label);

      g.addEventListener('click', () => renderSlot(p.k));
      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          renderSlot(p.k);
        }
      });

      nodesGroup.appendChild(g);
    });
  }

  renderSlot(3);

  // Claim savings preview button
  const claimBtn = document.getElementById('savings-claim-btn');
  const statusBadge = document.getElementById('savings-status-badge');
  const txNote = document.getElementById('savings-tx-note');
  if (claimBtn) {
    claimBtn.addEventListener('click', () => {
      claimBtn.disabled = true;
      claimBtn.textContent = 'Refunded $72.00 TUSDC ✓';
      if (statusBadge) statusBadge.textContent = 'REFUNDED';
      if (txNote) txNote.textContent = 'Buyer 1 reclaimed exact over-deposit';
    });
  }
}

// =========================================================
// SCENE 3: Progressive Settlement & Device Passkey Preview
// =========================================================
const ESCROW_STAGES = [
  {
    title: 'Stage 1 · Pickup Confirmed ($0 Released)',
    balance: '$1,159.00 TUSDC',
    pct: 100,
    supplier: 'In Escrow · $1,000.00',
    rider: 'In Escrow · $119.25',
    dist: 'In Escrow · $39.75',
  },
  {
    title: 'Stage 2 · Buyer 1 Delivered',
    balance: '$691.00 TUSDC',
    pct: 60,
    supplier: 'Released $420 / $1,000',
    rider: 'Released $36.00 / $119.25',
    dist: 'Released $12.00 / $39.75',
  },
  {
    title: 'Stage 3 · All 3 Legs Settled',
    balance: '$0.00 TUSDC',
    pct: 0,
    supplier: 'Released · $1,000.00',
    rider: 'Released · $119.25',
    dist: 'Released · $39.75',
  },
];

function initSettlementScene() {
  const title = document.getElementById('escrow-stage-title');
  const balance = document.getElementById('escrow-balance-val');
  const fill = document.getElementById('escrow-meter-fill');
  const supplier = document.getElementById('escrow-supplier');
  const rider = document.getElementById('escrow-rider');
  const dist = document.getElementById('escrow-dist');

  document.querySelectorAll('[data-escrow-stage]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const stage = ESCROW_STAGES[Number(btn.dataset.escrowStage)];
      if (!stage) return;
      document.querySelectorAll('[data-escrow-stage]').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      if (title) title.textContent = stage.title;
      if (balance) balance.textContent = stage.balance;
      if (fill) fill.style.width = `${stage.pct}%`;
      if (supplier) supplier.textContent = stage.supplier;
      if (rider) rider.textContent = stage.rider;
      if (dist) dist.textContent = stage.dist;
    });
  });

  // Passkey verify simulation
  const verifyBtn = document.getElementById('passkey-verify-btn');
  const badge = document.getElementById('passkey-status-badge');
  const leg2 = document.getElementById('leg-buyer-2');
  const leg2Status = document.getElementById('leg-buyer-2-status');
  const note = document.getElementById('passkey-note');

  if (verifyBtn) {
    verifyBtn.addEventListener('click', () => {
      verifyBtn.disabled = true;
      verifyBtn.textContent = 'Verified via secp256r1 ✓';
      if (badge) {
        badge.textContent = 'LEG SETTLED';
        badge.classList.add('lp-badge-live');
      }
      if (leg2) leg2.classList.add('is-done');
      if (leg2Status) leg2Status.textContent = 'Settled · Passkey P-256';
      if (note) note.textContent = 'Supplier +$310.00 · Rider +$36.00 · Hub +$12.00 released';
    });
  }
}

// =========================================================
// SCENE 4: Grace Window Timeline & Copyable Contract Addresses
// =========================================================
const TIMELINE_DETAILS = [
  '<strong>Pooling Phase:</strong> Buyers within the corridor geo-fence join and deposit along the dynamic curve. Anyone can trigger <code>lock_stash()</code> once quorum or the pooling deadline is reached.',
  '<strong>Locked (In Transit):</strong> Savings refunds unlock immediately for early buyers. Stage 1 Pickup unlocks doorstep deliveries with zero funds released; each buyer’s confirmation atomically pays the Supplier, Rider, and Distributor.',
  '<strong>Grace Window Active:</strong> Late riders can still complete valid doorstep attestations and receive payment. Buyer refund claims remain locked until <code>grace_deadline</code> expires to prevent race-condition clawbacks.',
  '<strong>Hard Cutoff (now &gt; grace_deadline):</strong> Further delivery attestations revert with <code>DeliveryWindowClosed</code>. Any unsettled buyer leg unlocks <code>claim_refund()</code>, transitioning cleanly to <code>PartiallySettled</code> or <code>Cancelled</code>.',
];

function initSafetyProof() {
  const detail = document.getElementById('tl-detail');
  document.querySelectorAll('[data-tl-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.tlStep);
      document.querySelectorAll('[data-tl-step]').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      if (detail && TIMELINE_DETAILS[idx]) {
        detail.innerHTML = TIMELINE_DETAILS[idx];
      }
    });
  });

  // Copy buttons for Testnet addresses
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const text = btn.dataset.copy;
      try {
        await navigator.clipboard.writeText(text);
        const orig = btn.textContent;
        btn.textContent = 'Copied';
        setTimeout(() => {
          btn.textContent = orig;
        }, 1400);
      } catch {
        btn.textContent = 'Select';
      }
    });
  });
}

initFieldPad();
initDepositCurve();
initSettlementScene();
initSafetyProof();
