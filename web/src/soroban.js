import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { CONFIG } from './config.js';
import { formatContractError } from './errors.js';

export const server = new rpc.Server(CONFIG.rpcUrl);

export function formatTusdc(stroops, fractionDigits = 2) {
  if (stroops === null || stroops === undefined) return '—';
  const val = typeof stroops === 'bigint' ? stroops : BigInt(stroops);
  const neg = val < 0n;
  const abs = neg ? -val : val;
  const scale = 10n ** BigInt(CONFIG.tokenDecimals);
  const whole = abs / scale;
  const frac = abs % scale;
  const fracStr = frac.toString().padStart(CONFIG.tokenDecimals, '0');
  const trimmed =
    fractionDigits >= CONFIG.tokenDecimals
      ? fracStr
      : fracStr.slice(0, fractionDigits);
  const wholeFmt = whole.toLocaleString('en-US');
  return `${neg ? '-' : ''}${wholeFmt}.${trimmed}`;
}

export function parseTusdc(amountStr) {
  const cleaned = String(amountStr).trim().replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    throw new Error('Enter a valid non-negative TUSDC amount.');
  }
  const [whole, frac = ''] = cleaned.split('.');
  const padded = frac.slice(0, CONFIG.tokenDecimals).padEnd(CONFIG.tokenDecimals, '0');
  return BigInt(whole) * 10n ** BigInt(CONFIG.tokenDecimals) + BigInt(padded);
}

export function unwrapEnum(val) {
  if (Array.isArray(val)) return String(val[0]);
  if (val && typeof val === 'object' && 'tag' in val) return String(val.tag);
  return String(val ?? '');
}

export function normalizeStash(raw) {
  if (!raw) return null;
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
    origin_handover_released: Boolean(raw.origin_handover_released),
    buyers: (raw.buyers || []).map((b) => ({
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
    })),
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

/**
 * State-changing Soroban invocation: simulate -> assemble -> sign -> send -> poll.
 * `signer` = { publicKey: string, signXdr: (xdr: string) => Promise<string> }
 */
export async function invokeContract(contractId, method, args = [], signer) {
  if (!signer?.publicKey || !signer?.signXdr) {
    throw new Error('No active wallet or Sandbox actor selected.');
  }

  const account = await server.getAccount(signer.publicKey);
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: CONFIG.networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(formatContractError(sim.error));
  }

  const prepared = rpc.assembleTransaction(tx, sim).build();
  const signedXdr = await signer.signXdr(prepared.toXDR());
  const signedTx = TransactionBuilder.fromXDR(signedXdr, CONFIG.networkPassphrase);

  const sendRes = await server.sendTransaction(signedTx);
  if (sendRes.status === 'ERROR') {
    throw new Error(formatContractError(JSON.stringify(sendRes.errorResult || sendRes)));
  }

  const hash = sendRes.hash;
  // Poll until confirmed or failed
  const maxAttempts = 40;
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((r) => setTimeout(r, 1200));
    const statusRes = await server.getTransaction(hash);
    if (statusRes.status === 'SUCCESS') {
      const retval = statusRes.returnValue ? scValToNative(statusRes.returnValue) : null;
      return { hash, retval, ledger: statusRes.ledger };
    }
    if (statusRes.status === 'FAILED') {
      throw new Error(`Transaction failed on-chain (${hash}).`);
    }
  }
  throw new Error(`Timed out waiting for transaction ${hash}.`);
}

// ---- High-level contract helpers ----

export async function getStashCount() {
  const res = await readContract(CONFIG.stashContractId, 'get_stash_count', []);
  return Number(res || 0);
}

export async function getStash(stashId) {
  const raw = await readContract(CONFIG.stashContractId, 'get_stash', [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
  ]);
  return normalizeStash(raw);
}

export async function getTokenBalance(address) {
  const res = await readContract(CONFIG.tokenContractId, 'balance', [
    new Address(address).toScVal(),
  ]);
  return BigInt(res || 0);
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
 */
export async function joinAndFund(
  { stashId, buyer, latE6, lonE6, goodsAmount, passkeyPkBytes = null },
  signer
) {
  let passkeyScVal = xdr.ScVal.scvVoid();
  if (passkeyPkBytes) {
    if (passkeyPkBytes.length !== 65 || passkeyPkBytes[0] !== 0x04) {
      throw new Error('Passkey public key must be 65 uncompressed P-256 bytes starting with 0x04.');
    }
    passkeyScVal = xdr.ScVal.scvBytes(passkeyPkBytes);
  }

  const args = [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyer).toScVal(),
    nativeToScVal(BigInt(Math.round(Number(latE6))), { type: 'i64' }),
    nativeToScVal(BigInt(Math.round(Number(lonE6))), { type: 'i64' }),
    nativeToScVal(BigInt(goodsAmount), { type: 'i128' }),
    passkeyScVal,
  ];

  const res = await invokeContract(CONFIG.stashContractId, 'join_and_fund', args, signer);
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
export async function claimSavings(stashId, buyer, signer) {
  const args = [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyer).toScVal(),
  ];
  const res = await invokeContract(CONFIG.stashContractId, 'claim_savings', args, signer);
  return {
    ...res,
    refundedStroops: BigInt(res.retval || 0),
  };
}

/**
 * Rider attests origin handover of goods from the Supplier (`rider.require_auth()`).
 */
export async function attestOriginHandover(stashId, signer) {
  const args = [nativeToScVal(BigInt(stashId), { type: 'u64' })];
  return invokeContract(CONFIG.stashContractId, 'attest_origin_handover', args, signer);
}

/**
 * Permissionlessly releases `total_goods` to the Supplier once origin handover is attested.
 */
export async function releaseOriginHandover(stashId, signer) {
  const args = [nativeToScVal(BigInt(stashId), { type: 'u64' })];
  const res = await invokeContract(CONFIG.stashContractId, 'release_origin_handover', args, signer);
  return {
    ...res,
    payoutStroops: BigInt(res.retval || 0),
  };
}

/**
 * Buyer attests receipt of their delivery leg using their Stellar wallet (`buyer.require_auth()`).
 */
export async function attestBuyerDelivery(stashId, buyer, signer) {
  const args = [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyer).toScVal(),
  ];
  return invokeContract(CONFIG.stashContractId, 'attest_buyer_delivery', args, signer);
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
 * Verified on-chain via Soroban's `env.crypto().secp256r1_verify`.
 */
export async function attestBuyerDeliveryPasskey(
  { stashId, buyer, nonce, authenticatorData, clientDataJson, signature64 },
  signer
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
  return invokeContract(CONFIG.stashContractId, 'attest_buyer_delivery_passkey', args, signer);
}

/**
 * Permissionlessly releases a buyer's `actual_delivery_fee` to Rider & Distributor
 * once that buyer has attested delivery.
 */
export async function releaseBuyerDelivery(stashId, buyer, signer) {
  const args = [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyer).toScVal(),
  ];
  const res = await invokeContract(CONFIG.stashContractId, 'release_buyer_delivery', args, signer);
  return {
    ...res,
    feeStroops: BigInt(res.retval || 0),
  };
}

/**
 * Buyer claims their eligible refund (`buyer.require_auth()`):
 * - Pooling past `pooling_deadline` & underfunded -> transitions to `Cancelled`
 * - Locked past `grace_deadline` -> transitions to `Cancelled` or `PartiallySettled`
 * - Cancelled / PartiallySettled -> refunds unattested goods/delivery + unclaimed savings
 */
export async function claimRefund(stashId, buyer, signer) {
  const args = [
    nativeToScVal(BigInt(stashId), { type: 'u64' }),
    new Address(buyer).toScVal(),
  ];
  const res = await invokeContract(CONFIG.stashContractId, 'claim_refund', args, signer);
  return {
    ...res,
    refundedStroops: BigInt(res.retval || 0),
  };
}
