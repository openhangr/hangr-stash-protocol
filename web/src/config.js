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
  usdcSacContractId: deployment.contracts.usdc_sac?.contract_id || 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  usdcSacSymbol: deployment.contracts.usdc_sac?.symbol || 'USDC',
  usdcSacDecimals: deployment.contracts.usdc_sac?.decimals || 7,
  usdcSacExplorerUrl: deployment.contracts.usdc_sac?.explorer_url || 'https://lab.stellar.org/r/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  smokeRun: deployment.smoke_run_stash_1,
};

export function getTokenMeta(tokenContractId) {
  if (tokenContractId && tokenContractId === CONFIG.usdcSacContractId) {
    return {
      contractId: CONFIG.usdcSacContractId,
      symbol: CONFIG.usdcSacSymbol,
      decimals: CONFIG.usdcSacDecimals,
      explorerUrl: CONFIG.usdcSacExplorerUrl,
      isSac: true,
    };
  }
  return {
    contractId: CONFIG.tokenContractId,
    symbol: CONFIG.tokenSymbol,
    decimals: CONFIG.tokenDecimals,
    explorerUrl: CONFIG.tokenExplorerUrl,
    isSac: false,
  };
}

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
