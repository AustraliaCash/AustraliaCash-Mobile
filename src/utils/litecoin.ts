/**
 * Legacy Nexus/Litecoin parameters retained only for the unported upstream
 * Litecoin utility modules. AustraliaCash wallet code must import explicit
 * AUSTRALIACASH_* constants from ./australiacash instead.
 *
 * Do not use these exports for AUS address generation or transaction signing.
 */
export const LITECOIN = {
  messagePrefix: '\x19Litecoin Signed Message:\n',
  bech32: 'ltc',
  bip32: {
    public: 0x019da462,
    private: 0x019d9cfe,
  },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif: 0xb0,
};

export const LITECOIN_WITH_ZPRV = {
  messagePrefix: '\x19Litecoin Signed Message:\n',
  bech32: 'ltc',
  bip32: {
    public: 0x04b24746,
    private: 0x04b2430c,
  },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif: 0xb0,
};

export {
  AUSTRALIACASH_MAINNET,
  AUSTRALIACASH_TESTNET,
  AUSTRALIACASH_REGTEST,
} from './australiacash';
