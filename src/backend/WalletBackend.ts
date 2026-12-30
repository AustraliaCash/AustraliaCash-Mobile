/**
 * Chain-data provider contract for the AustraliaCash mobile wallet.
 *
 * Providers must never receive mnemonics, seeds or private keys. Transaction
 * construction and signing happen locally; broadcast accepts signed raw hex.
 */
export interface WalletTransaction {
  txid: string;
  height: number;
  confirmations: number;
  value?: number;
  fee?: number;
  timestamp?: number;
}

export interface WalletUtxo {
  txid: string;
  vout: number;
  value: number;
  height: number;
  scriptPubKey: string;
  address: string;
}

export interface WalletBalance {
  confirmed: number;
  unconfirmed: number;
}

export interface FeeEstimate {
  satoshisPerVbyte: number;
  targetBlocks: number;
}

export interface WalletBackend {
  readonly id: string;
  readonly network: 'mainnet' | 'testnet' | 'regtest';
  close?(): void;

  getTipHeight(): Promise<number>;
  getGenesisHash(): Promise<string>;
  getBalance(address: string): Promise<WalletBalance>;
  getHistory(address: string, tipHeight?: number): Promise<WalletTransaction[]>;
  getUtxos(address: string): Promise<WalletUtxo[]>;
  getRawTransaction(txid: string): Promise<string>;
  estimateFee(targetBlocks: number): Promise<FeeEstimate>;
  broadcastTransaction(signedTransactionHex: string): Promise<string>;
}
