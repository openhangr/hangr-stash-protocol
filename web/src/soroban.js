import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { CONFIG } from './config.js';
import { formatContractError } from './errors.js';

export const server = new rpc.Server(CONFIG.rpcUrl);

export function formatTusdc(stroops, fractionDigits = 2, decimals = CONFIG.tokenDecimals) {
  if (stroops === null || stroops === undefined) return '—';
  const val = typeof stroops === 'bigint' ? stroops : BigInt(stroops);
  const neg = val < 0n;
  const abs = neg ? -val : val;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = abs % scale;
  const fracStr = frac.toString().padStart(decimals, '0');
  const trimmed =
    fractionDigits >= decimals
      ? fracStr
      : fracStr.slice(0, fractionDigits);
  const wholeFmt = whole.toLocaleString('en-US');
  return `${neg ? '-' : ''}${wholeFmt}.${trimmed}`;
}

export function parseTusdc(amountStr, decimals = CONFIG.tokenDecimals) {
  const cleaned = String(amountStr).trim().replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    throw new Error('Enter a valid non-negative token amount.');
  }
  const [whole, frac = ''] = cleaned.split('.');
  const padded = frac.slice(0, decimals).padEnd(decimals, '0');
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(padded);
}

export function unwrapEnum(val) {
  if (Array.isArray(val)) return String(val[0]);
  if (val && typeof val === 'object' && 'tag' in val) return String(val.tag);
  return String(val ?? '');
}

export function normalizeBuyerLeg(b) {
  if (!b) return null;
  return {
    index: Number(b.index ?? 0),
    buyer: String(b.buyer),
    lat_e6: Number(b.lat_e6),
    lon_e6: Number(b.lon_e6),
    in_outer_ring: Boolean(b.in_outer_ring),
    goods_amount: BigInt(b.goods_amount),
    delivery_deposit: BigInt(b.delivery_deposit),
    actual_delivery_fee: BigInt(b.actual_delivery_fee),
    savings_claimed: Boolean(b.savings_claimed),
    delivered_attested: Boolean(b.delivered_attested),
    delivery_released: Boolean(b.delivery_released),
    refunded: Boolean(b.refunded),
    passkey_pk: b.passkey_pk || null,
    handover_hash: b.handover_hash || null,
  };
}

export function normalizeStash(raw, buyers = null) {
  if (!raw) return null;
  const rawBuyers = buyers ?? raw.buyers ?? [];
  return {
    id: Number(raw.id),
    scope: unwrapEnum(raw.scope),
    status: unwrapEnum(raw.status),
    token: String(raw.token),
    from_zone: {
      lat_e6: Number(raw.from_zone.lat_e6),
      lon_e6: Number(raw.from_zone.lon_e6),
      core_radius_m: Number(raw.from_zone.core_radius_m),
      outer_radius_m: Number(raw.from_zone.outer_radius_m),
      outer_fee_bps: Number(raw.from_zone.outer_fee_bps),
    },
    to_zone: {
      lat_e6: Number(raw.to_zone.lat_e6),
      lon_e6: Number(raw.to_zone.lon_e6),
      core_radius_m: Number(raw.to_zone.core_radius_m),
      outer_radius_m: Number(raw.to_zone.outer_radius_m),
      outer_fee_bps: Number(raw.to_zone.outer_fee_bps),
    },
    supplier: String(raw.supplier),
    rider: String(raw.rider),
    distributor: String(raw.distributor),
    distributor_bps: Number(raw.distributor_bps),
    rider_base_fee: BigInt(raw.rider_base_fee),
    max_buyers: Number(raw.max_buyers),
    pooling_deadline: Number(raw.pooling_deadline),
    delivery_deadline: Number(raw.delivery_deadline),
    grace_deadline: Number(raw.grace_deadline),
    total_goods: BigInt(raw.total_goods),
    total_delivery_deposited: BigInt(raw.total_delivery_deposited),
    origin_handover_attested: Boolean(raw.origin_handover_attested),
    buyer_count: Number(raw.buyer_count ?? rawBuyers.length),
    outer_count: Number(raw.outer_count ?? 0),
    total_weight: BigInt(raw.total_weight ?? 0),
    attested_count: Number(raw.attested_count ?? 0),
    released_count: Number(raw.released_count ?? 0),
    buyers: rawBuyers.map(normalizeBuyerLeg),
  };
}

/**
 * Read-only Soroban simulation call (no signing, no fees).
 */
export async function readContract(contractId, method, args = [], sourcePublicKey = CONFIG.deployer) {
  const contract = new Contract(contractId);
  const source = new Account(sourcePublicKey, '0');
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(formatContractError(sim.error));
  }
  if (!sim.result?.retval) return null;
  return scValToNative(sim.result.retval);
}

const INCLUSION_FEE = '10000'; // 0.001 XLM inclusion fee avoids Testnet surge-pricing drops

async function sendAndWaitTransaction(signedTx, { expectSoroban = true } = {}) {
  let sendRes = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    sendRes = await server.sendTransaction(signedTx);
    if (sendRes.status === 'PENDING' || sendRes.status === 'DUPLICATE') {
      break;
    }
    if (sendRes.status === 'TRY_AGAIN_LATER') {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    if (sendRes.status === 'ERROR') {
      throw new Error(formatContractError(JSON.stringify(sendRes.errorResult || sendRes)));
    }
    throw new Error(`Unexpected transaction submission status: ${sendRes.status}`);
  }

  if (!sendRes || (sendRes.status !== 'PENDING' && sendRes.status !== 'DUPLICATE')) {
    throw new Error(
      `Stellar Testnet is busy (${sendRes?.status || 'no response'}). Please retry in a few seconds.`
    );
  }

  const hash = sendRes.hash;
  const maxAttempts = 50; // ~60s
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((r) => setTimeout(r, 1200));
    let statusRes;
    try {
      statusRes = await server.getTransaction(hash);
    } catch {
      continue;
    }
    if (statusRes.status === 'SUCCESS') {
      const retval =
        expectSoroban && statusRes.returnValue ? scValToNative(statusRes.returnValue) : null;
      return { hash, retval, ledger: statusRes.ledger };
    }
    if (statusRes.status === 'FAILED') {
      throw new Error(
        `${expectSoroban ? 'Transaction' : 'Classic Stellar transaction'} failed on-chain (${hash}).`
      );
    }
  }
  throw new Error(
    `Timed out waiting for transaction ${hash}. Testnet may be congested — click Refresh to check if it landed.`
  );
}

/**
 * Wraps a signed inner transaction in a Stellar Fee-Bump Transaction so
 * `feeSponsorSigner` pays 100% of network + Soroban resource fees (enabling
 * 0-XLM CAP-33 sponsored ephemeral accounts).
 */
async function wrapInFeeBumpIfSponsored(signedInnerTx, feeSponsorSigner) {
  if (!feeSponsorSigner?.publicKey || !feeSponsorSigner?.signXdr) {
    return signedInnerTx;
  }
  if (feeSponsorSigner.publicKey === signedInnerTx.source) {
    return signedInnerTx;
  }
  const innerFee = BigInt(signedInnerTx.fee || INCLUSION_FEE);
  // Fee-bump max fee must exceed inner fee + base fee buffer
  const bumpFee = (innerFee + 50_000n).toString();
  const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
    feeSponsorSigner.publicKey,
    bumpFee,
    signedInnerTx,
    CONFIG.networkPassphrase
  );
  const signedBumpXdr = await feeSponsorSigner.signXdr(feeBumpTx.toXDR());
  return TransactionBuilder.fromXDR(signedBumpXdr, CONFIG.networkPassphrase);
}

/**
 * State-changing Soroban invocation: simulate -> assemble -> sign -> (optional fee-bump) -> send -> poll.
 * `signer` = { publicKey: string, signXdr: (xdr: string) => Promise<string> }
 */
export async function invokeContract(contractId, method, args = [], signer, options = {}) {
  if (!signer?.publicKey || !signer?.signXdr) {
    throw new Error('No active wallet or Sandbox actor selected.');
  }

  const account = await server.getAccount(signer.publicKey);
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(account, {
    fee: INCLUSION_FEE,
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(120)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(formatContractError(sim.error));
  }

  const prepared = rpc.assembleTransaction(tx, sim).build();
  const signedXdr = await signer.signXdr(prepared.toXDR());
  const signedTx = TransactionBuilder.fromXDR(signedXdr, CONFIG.networkPassphrase);
  const finalTx = await wrapInFeeBumpIfSponsored(signedTx, options.feeSponsorSigner);

  return sendAndWaitTransaction(finalTx, { expectSoroban: true });
}

// ---- High-level contract helpers ----

export async function getStashCount() {
  const res = await readContract(CONFIG.stashContractId, 'get_stash_count', []);
  return Number(res || 0);
}

export async function getBuyerLeg(stashId, buyerAddress) {
  const raw = await readContract(CONFIG.stashContractId, 'get_buyer_leg', [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyerAddress).toScVal(),
  ]);
  return normalizeBuyerLeg(raw);
}

export async function getBuyersPage(stashId, offset = 0, limit = 100) {
  const raw = await readContract(CONFIG.stashContractId, 'get_buyers_page', [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    nativeToScVal(Number(offset), { type: 'u32' }),
    nativeToScVal(Number(limit), { type: 'u32' }),
  ]);
  return Array.isArray(raw) ? raw.map(normalizeBuyerLeg) : [];
}

export async function getStash(stashId) {
  const raw = await readContract(CONFIG.stashContractId, 'get_stash', [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
  ]);
  if (!raw) return null;

  const buyerCount = Number(raw.buyer_count ?? 0);
  const allBuyers = [];
  if (buyerCount > 0) {
    const pageSize = 100;
    for (let offset = 0; offset < buyerCount; offset += pageSize) {
      const page = await readContract(CONFIG.stashContractId, 'get_buyers_page', [
        nativeToScVal(BigInt(stashId), { type: 'u64' }),
        nativeToScVal(offset, { type: 'u32' }),
        nativeToScVal(pageSize, { type: 'u32' }),
      ]);
      if (Array.isArray(page)) {
        allBuyers.push(...page);
      }
    }
  }
  return normalizeStash(raw, allBuyers);
}

export async function getTokenBalance(address) {
  const res = await readContract(CONFIG.tokenContractId, 'balance', [
    new Address(address).toScVal(),
  ]);
  return BigInt(res || 0);
}

/**
 * Fetches native XLM balance and CAP-33 sponsorship counts from Horizon.
 * Returns { exists: false, xlm: null, numSponsored: 0, numSponsoring: 0 } if
 * the account is unfunded or has been merged/closed.
 */
export async function getAccountXlmBalance(address) {
  if (!address) {
    return { exists: false, xlm: null, numSponsored: 0, numSponsoring: 0 };
  }
  try {
    const res = await fetch(`${CONFIG.horizonUrl}/accounts/${encodeURIComponent(address)}`);
    if (res.status === 404) {
      return { exists: false, xlm: null, numSponsored: 0, numSponsoring: 0 };
    }
    if (!res.ok) {
      throw new Error(`Horizon ${res.status}`);
    }
    const data = await res.json();
    const nativeBal = (data.balances || []).find((b) => b.asset_type === 'native');
    return {
      exists: true,
      xlm: nativeBal ? nativeBal.balance : '0.0000000',
      numSponsored: Number(data.num_sponsored || 0),
      numSponsoring: Number(data.num_sponsoring || 0),
    };
  } catch {
    return { exists: false, xlm: null, numSponsored: 0, numSponsoring: 0 };
  }
}

export async function mintTestUsdc(recipientAddress, amountStroops, signer) {
  return invokeContract(
    CONFIG.tokenContractId,
    'mint',
    [
      new Address(recipientAddress).toScVal(),
      nativeToScVal(BigInt(amountStroops), { type: 'i128' }),
    ],
    signer
  );
}

export async function transferTestUsdc(fromAddress, toAddress, amountStroops, signer, options = {}) {
  return invokeContract(
    options.tokenContractId || CONFIG.tokenContractId,
    'transfer',
    [
      new Address(fromAddress).toScVal(),
      new Address(toAddress).toScVal(),
      nativeToScVal(BigInt(amountStroops), { type: 'i128' }),
    ],
    signer,
    options
  );
}

/**
 * Submits one or more classic Stellar operations (e.g. sponsored createAccount, accountMerge)
 * via Soroban RPC and polls until confirmed on-chain.
 */
async function submitClassicOperations(operations, primarySigner, extraSigners = [], options = {}) {
  if (!primarySigner?.publicKey || !primarySigner?.signXdr) {
    throw new Error('No active wallet or signer available.');
  }

  const account = await server.getAccount(primarySigner.publicKey);
  const builder = new TransactionBuilder(account, {
    fee: String(10000 * Math.max(1, operations.length)),
    networkPassphrase: CONFIG.networkPassphrase,
  });
  for (const op of operations) {
    builder.addOperation(op);
  }
  const tx = builder.setTimeout(120).build();

  let signedXdr = await primarySigner.signXdr(tx.toXDR());
  for (const extra of extraSigners) {
    if (extra?.signXdr) {
      signedXdr = await extra.signXdr(signedXdr);
    }
  }
  const signedTx = TransactionBuilder.fromXDR(signedXdr, CONFIG.networkPassphrase);
  const finalTx = await wrapInFeeBumpIfSponsored(signedTx, options.feeSponsorSigner);

  const res = await sendAndWaitTransaction(finalTx, { expectSoroban: false });
  return { hash: res.hash, ledger: res.ledger };
}

/**
 * Creates a brand-new ephemeral Stellar account funded with `startingBalanceXlm` from the parent wallet.
 * When `ephemeralSigner` is provided, uses Stellar reserve sponsorship
 * (`beginSponsoringFutureReserves` / `endSponsoringFutureReserves`) so the parent sponsors
 * the 1 XLM base reserve and only sends minimal XLM (e.g. 0.5 XLM) for Soroban tx fees.
 */
export async function createEphemeralAccount(
  destinationPublicKey,
  startingBalanceXlm,
  parentSigner,
  ephemeralSigner = null
) {
  if (ephemeralSigner) {
    const ops = [
      Operation.beginSponsoringFutureReserves({
        sponsoredId: destinationPublicKey,
      }),
      Operation.createAccount({
        destination: destinationPublicKey,
        startingBalance: String(startingBalanceXlm),
      }),
      Operation.endSponsoringFutureReserves({
        source: destinationPublicKey,
      }),
    ];
    return submitClassicOperations(ops, parentSigner, [ephemeralSigner]);
  }
  const op = Operation.createAccount({
    destination: destinationPublicKey,
    startingBalance: String(startingBalanceXlm),
  });
  return submitClassicOperations([op], parentSigner);
}

/**
 * Permanently deletes an ephemeral Stellar account from the ledger via `accountMerge`,
 * automatically revoking any sponsored base reserve and returning all remaining XLM
 * directly to `destinationPublicKey`.
 */
export async function mergeEphemeralAccount(destinationPublicKey, ephemeralSigner, options = {}) {
  const op = Operation.accountMerge({
    destination: destinationPublicKey,
  });
  return submitClassicOperations([op], ephemeralSigner, [], options);
}

/**
 * Encodes a Soroban unit enum variant like StashScope::CrossWard.
 */
export function encodeScope(scope) {
  const valid = ['CrossWard', 'CrossRegion', 'CrossCountry'];
  if (!valid.includes(scope)) {
    throw new Error(`Invalid StashScope: ${scope}`);
  }
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(scope)]);
}

/**
 * Encodes a GeoZone struct with alphabetically sorted map keys (required by Soroban XDR).
 */
export function encodeGeoZone(zone) {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('core_radius_m'),
      val: nativeToScVal(Number(zone.core_radius_m), { type: 'u32' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('lat_e6'),
      val: nativeToScVal(BigInt(Math.round(Number(zone.lat_e6))), { type: 'i64' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('lon_e6'),
      val: nativeToScVal(BigInt(Math.round(Number(zone.lon_e6))), { type: 'i64' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('outer_fee_bps'),
      val: nativeToScVal(Number(zone.outer_fee_bps), { type: 'u32' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('outer_radius_m'),
      val: nativeToScVal(Number(zone.outer_radius_m), { type: 'u32' }),
    }),
  ]);
}

/**
 * Live on-chain delivery deposit quote for the next buyer at (lat_e6, lon_e6).
 */
export async function quoteDeliveryDeposit(stashId, latE6, lonE6) {
  const res = await readContract(CONFIG.stashContractId, 'quote_delivery_deposit', [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    nativeToScVal(BigInt(Math.round(Number(latE6))), { type: 'i64' }),
    nativeToScVal(BigInt(Math.round(Number(lonE6))), { type: 'i64' }),
  ]);
  return BigInt(res);
}

/**
 * Creates a new zero-admin geo-corridor Stash agreement on Stellar Testnet.
 */
export async function createStash(params, signer) {
  const args = [
    encodeScope(params.scope),
    new Address(params.token || CONFIG.tokenContractId).toScVal(),
    encodeGeoZone(params.from_zone),
    encodeGeoZone(params.to_zone),
    new Address(params.supplier).toScVal(),
    new Address(params.rider).toScVal(),
    new Address(params.distributor).toScVal(),
    nativeToScVal(Number(params.distributor_bps), { type: 'u32' }),
    nativeToScVal(BigInt(params.rider_base_fee), { type: 'i128' }),
    nativeToScVal(Number(params.max_buyers), { type: 'u32' }),
    nativeToScVal(BigInt(params.pooling_deadline), { type: 'u64' }),
    nativeToScVal(BigInt(params.delivery_deadline), { type: 'u64' }),
    nativeToScVal(BigInt(params.grace_deadline), { type: 'u64' }),
  ];

  const res = await invokeContract(CONFIG.stashContractId, 'create_stash', args, signer);
  return {
    ...res,
    stashId: Number(res.retval),
  };
}

/**
 * Joins an active Pooling Stash and transfers `goods_amount + quoted_delivery_deposit`.
 * `passkeyPkBytes` is optional: null/undefined -> None, or 65-byte Uint8Array (0x04 || x || y) -> Some.
 * `handoverHashBytes` is optional: null/undefined -> None, or 32-byte SHA-256 Uint8Array -> Some.
 */
export async function joinAndFund(
  {
    stashId,
    buyer,
    latE6,
    lonE6,
    goodsAmount,
    passkeyPkBytes = null,
    handoverHashBytes = null,
  },
  signer,
  options = {}
) {
  let passkeyScVal = xdr.ScVal.scvVoid();
  if (passkeyPkBytes) {
    if (passkeyPkBytes.length !== 65 || passkeyPkBytes[0] !== 0x04) {
      throw new Error('Passkey public key must be 65 uncompressed P-256 bytes starting with 0x04.');
    }
    passkeyScVal = xdr.ScVal.scvBytes(passkeyPkBytes);
  }

  let handoverHashScVal = xdr.ScVal.scvVoid();
  if (handoverHashBytes) {
    if (handoverHashBytes.length !== 32) {
      throw new Error('Handover hashlock must be exactly 32 bytes (SHA-256).');
    }
    handoverHashScVal = xdr.ScVal.scvBytes(handoverHashBytes);
  }

  const args = [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyer).toScVal(),
    nativeToScVal(BigInt(Math.round(Number(latE6))), { type: 'i64' }),
    nativeToScVal(BigInt(Math.round(Number(lonE6))), { type: 'i64' }),
    nativeToScVal(BigInt(goodsAmount), { type: 'i128' }),
    passkeyScVal,
    handoverHashScVal,
  ];

  const res = await invokeContract(CONFIG.stashContractId, 'join_and_fund', args, signer, options);
  return {
    ...res,
    status: unwrapEnum(res.retval),
  };
}

/**
 * Permissionlessly locks a Stash once full or after `pooling_deadline`.
 * Returns the new StashStatus (`Locked` or `Cancelled`).
 */
export async function lockStash(stashId, signer) {
  const args = [nativeToScVal(BigInt(stashId), { type: 'u64' })];
  const res = await invokeContract(CONFIG.stashContractId, 'lock_stash', args, signer);
  return {
    ...res,
    status: unwrapEnum(res.retval),
  };
}

/**
 * Claims excess delivery deposit (`delivery_deposit - actual_delivery_fee`) for a buyer.
 * Returns the refunded surplus in stroops (BigInt).
 */
export async function claimSavings(stashId, buyer, signer, options = {}) {
  const args = [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyer).toScVal(),
  ];
  const res = await invokeContract(CONFIG.stashContractId, 'claim_savings', args, signer, options);
  return {
    ...res,
    refundedStroops: BigInt(res.retval || 0),
  };
}

/**
 * Rider confirms pickup of goods from the Supplier (`rider.require_auth()`).
 * Releases NO funds; unlocks per-buyer delivery confirmation.
 */
export async function attestOriginHandover(stashId, signer) {
  const args = [nativeToScVal(BigInt(stashId), { type: 'u64' })];
  return invokeContract(CONFIG.stashContractId, 'attest_origin_handover', args, signer);
}

/**
 * Buyer confirms receipt of their delivery leg using their Stellar wallet (`buyer.require_auth()`),
 * after rider pickup, and atomically releases BOTH `goods_amount` to Supplier AND
 * `actual_delivery_fee` to Rider & Distributor.
 */
export async function attestBuyerDelivery(stashId, buyer, signer, options = {}) {
  const args = [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyer).toScVal(),
  ];
  const res = await invokeContract(CONFIG.stashContractId, 'attest_buyer_delivery', args, signer, options);
  return {
    ...res,
    releasedStroops: BigInt(res.retval || 0),
  };
}

/**
 * Read-only view: returns the 32-byte WebAuthn challenge digest bound to
 * `(contract_id, stash_id, buyer, nonce)`.
 */
export async function getPasskeyChallenge(stashId, buyer, nonce) {
  const res = await readContract(CONFIG.stashContractId, 'get_passkey_challenge', [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyer).toScVal(),
    nativeToScVal(BigInt(nonce), { type: 'u64' }),
  ]);
  const bytes = new Uint8Array(res);
  if (bytes.length !== 32) {
    throw new Error(`Expected 32-byte passkey challenge, got ${bytes.length} bytes.`);
  }
  return bytes;
}

/**
 * Permissionless relayer submission of a buyer's WebAuthn P-256 delivery attestation.
 * Verified on-chain via Soroban's `env.crypto().secp256r1_verify` (after rider pickup)
 * and atomically releases BOTH `goods_amount` to Supplier AND `actual_delivery_fee`
 * to Rider & Distributor.
 */
export async function attestBuyerDeliveryPasskey(
  { stashId, buyer, nonce, authenticatorData, clientDataJson, signature64 },
  signer,
  options = {}
) {
  if (!signature64 || signature64.length !== 64) {
    throw new Error('Passkey signature must be exactly 64 bytes (low-s r || s).');
  }
  const args = [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyer).toScVal(),
    nativeToScVal(BigInt(nonce), { type: 'u64' }),
    xdr.ScVal.scvBytes(authenticatorData),
    xdr.ScVal.scvBytes(clientDataJson),
    xdr.ScVal.scvBytes(signature64),
  ];
  const res = await invokeContract(
    CONFIG.stashContractId,
    'attest_buyer_delivery_passkey',
    args,
    signer,
    options
  );
  return {
    ...res,
    releasedStroops: BigInt(res.retval || 0),
  };
}

/**
 * Rider submits the buyer's handover QR/PIN preimage (`rider.require_auth()`).
 * Verified on-chain via `sha256(handover_secret) == buyer.handover_hash` and atomically
 * releases BOTH `goods_amount` to Supplier AND `actual_delivery_fee` to Rider & Distributor.
 */
export async function claimDeliveryWithCode(
  { stashId, buyer, handoverSecretBytes },
  signer
) {
  if (!handoverSecretBytes || handoverSecretBytes.length === 0) {
    throw new Error('Handover code cannot be empty.');
  }
  const args = [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyer).toScVal(),
    xdr.ScVal.scvBytes(handoverSecretBytes),
  ];
  const res = await invokeContract(
    CONFIG.stashContractId,
    'claim_delivery_with_code',
    args,
    signer
  );
  return {
    ...res,
    releasedStroops: BigInt(res.retval || 0),
  };
}

/**
 * Permissionlessly releases a buyer's goods + `actual_delivery_fee` if attested
 * and not yet released (retained for compatibility).
 */
export async function releaseBuyerDelivery(stashId, buyer, signer) {
  const args = [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyer).toScVal(),
  ];
  const res = await invokeContract(CONFIG.stashContractId, 'release_buyer_delivery', args, signer);
  return {
    ...res,
    releasedStroops: BigInt(res.retval || 0),
  };
}

/**
 * Buyer claims their eligible refund (`buyer.require_auth()`):
 * - Pooling past `pooling_deadline` & underfunded -> transitions to `Cancelled`
 * - Locked past `grace_deadline` -> transitions to `Cancelled` or `PartiallySettled`
 * - Cancelled / PartiallySettled -> refunds unattested goods/delivery + unclaimed savings
 */
export async function claimRefund(stashId, buyer, signer, options = {}) {
  const args = [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyer).toScVal(),
  ];
  const res = await invokeContract(CONFIG.stashContractId, 'claim_refund', args, signer, options);
  return {
    ...res,
    refundedStroops: BigInt(res.retval || 0),
  };
}
