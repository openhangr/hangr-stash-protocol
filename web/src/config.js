import deployment from '../../deployments/testnet.json';

export const CONFIG = {
  network: deployment.network,
  networkPassphrase: deployment.network_passphrase,
  rpcUrl: deployment.rpc_url,
  horizonUrl: deployment.horizon_url,
  friendbotUrl: 'https://friendbot.stellar.org',
  deployer: deployment.deployer,
  stashContractId: deployment.contracts.stash.contract_id,
  stashExplorerUrl: deployment.contracts.stash.explorer_url,
  tokenContractId: deployment.contracts.test_usdc.contract_id,
  tokenSymbol: deployment.contracts.test_usdc.symbol,
  tokenDecimals: deployment.contracts.test_usdc.decimals,
  tokenExplorerUrl: deployment.contracts.test_usdc.explorer_url,
  smokeRun: deployment.smoke_run_stash_1,
};

export function txExplorerUrl(hash) {
  return `https://lab.stellar.org/r/testnet/tx/${hash}`;
}

export function contractExplorerUrl(contractId) {
  return `https://lab.stellar.org/r/testnet/contract/${contractId}`;
}

export function accountExplorerUrl(address) {
  return `https://lab.stellar.org/r/testnet/account/${address}`;
}

export function shortAddr(addr, head = 6, tail = 4) {
  if (!addr || addr.length <= head + tail + 3) return addr || '—';
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
}
