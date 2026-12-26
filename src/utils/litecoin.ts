import {
  AUSTRALIACASH_MAINNET,
  AUSTRALIACASH_TESTNET,
  AUSTRALIACASH_REGTEST,
} from './australiacash';

/**
 * Temporary compatibility exports for the existing Nexus call sites.
 * New code should import explicit AUS network constants and select the
 * network from wallet/network configuration.
 */
export const LITECOIN = AUSTRALIACASH_MAINNET;
export const LITECOIN_WITH_ZPRV = AUSTRALIACASH_MAINNET;

export {
  AUSTRALIACASH_MAINNET,
  AUSTRALIACASH_TESTNET,
  AUSTRALIACASH_REGTEST,
};
