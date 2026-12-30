import {
  WalletBalance,
  WalletTransaction,
  WalletBackend,
} from '../backend/WalletBackend';
import {
  getAustraliaCashMasterKey,
  deriveAustraliaCashAddress,
  AustraliaCashNetworkName,
  AustraliaCashOutputType,
} from '../utils/derivation';
import {getItem, setItem} from '../utils/keychain';
import {getStoredWalletMnemonic, getStoredWalletPassphrase} from './WalletVault';
import {
  buildAndSignTransaction,
  SignedTransaction,
  SpendableUtxo,
  TransactionRecipient,
} from './TransactionSigner';

const DEFAULT_GAP_LIMIT = 20;

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  operation: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Array.from(
    {length: Math.min(Math.max(1, concurrency), items.length)},
    async () => {
      while (true) {
        const index = nextIndex++;
        if (index >= items.length) return;
        results[index] = await operation(items[index], index);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

export interface WalletAddressRecord {
  address: string;
  index: number;
  internal: boolean;
  outputType: AustraliaCashOutputType;
  balance: WalletBalance;
  history: WalletTransaction[];
}

export interface WalletSummary {
  balance: WalletBalance;
  addresses: WalletAddressRecord[];
  history: WalletTransaction[];
  utxos: SpendableUtxo[];
}

export class AustraliaCashWalletService {
  constructor(
    private readonly backend: WalletBackend,
    private readonly network: AustraliaCashNetworkName,
    private readonly outputType: AustraliaCashOutputType = 'bech32',
    private readonly gapLimit = DEFAULT_GAP_LIMIT,
    private readonly bip39Passphrase?: string,
  ) {
    if (backend.network !== network) {
      throw new Error('Wallet/backend network mismatch');
    }
    if (!Number.isSafeInteger(gapLimit) || gapLimit < 1 || gapLimit > 100) {
      throw new Error('Wallet gap limit must be between 1 and 100');
    }
  }

  async getNewReceiveAddress(): Promise<string> {
    const [mnemonic, passphrase] = await Promise.all([
      getStoredWalletMnemonic(),
      this.getPassphrase(),
    ]);
    const masterKey = getAustraliaCashMasterKey(mnemonic, passphrase, this.network);
    const key = this.indexKey(false);
    let index = this.readIndex(await getItem(key));

    for (let attempts = 0; attempts < 10000; attempts++, index++) {
      const address = deriveAustraliaCashAddress(
        masterKey,
        this.network,
        this.outputType,
        false,
        index,
      ).address;
      const history = await this.backend.getHistory(address);
      if (history.length === 0) {
        await setItem(key, String(index + 1));
        return address;
      }

      // Address was already used. Advance the persisted cursor and keep looking.
      await setItem(key, String(index + 1));
    }

    throw new Error('Unable to find an unused receive address within the scan limit');
  }

  async getWalletSummary(): Promise<WalletSummary> {
    const [mnemonic, passphrase, tipHeight] = await Promise.all([
      getStoredWalletMnemonic(),
      this.getPassphrase(),
      this.backend.getTipHeight(),
    ]);
    const masterKey = getAustraliaCashMasterKey(mnemonic, passphrase, this.network);
    const [receive, change] = await Promise.all([
      this.scanBranch(masterKey, false, tipHeight),
      this.scanBranch(masterKey, true, tipHeight),
    ]);
    const addresses = [...receive, ...change];

    const historyByTxid = new Map<string, WalletTransaction>();
    const balance: WalletBalance = {confirmed: 0, unconfirmed: 0};
    for (const record of addresses) {
      balance.confirmed += record.balance.confirmed;
      balance.unconfirmed += record.balance.unconfirmed;
      for (const tx of record.history) {
        const existing = historyByTxid.get(tx.txid);
        if (!existing) {
          historyByTxid.set(tx.txid, tx);
        } else {
          historyByTxid.set(tx.txid, {
            ...existing,
            confirmations: Math.min(existing.confirmations, tx.confirmations),
            ...(typeof existing.value === 'number' && typeof tx.value === 'number'
              ? {value: existing.value + tx.value}
              : {}),
          });
        }
      }
    }

    const utxoGroups = await mapWithConcurrency(addresses, 8, record =>
      this.backend.getUtxos(record.address),
    );
    const utxos: SpendableUtxo[] = [];
    addresses.forEach((record, index) => {
      for (const utxo of utxoGroups[index]) {
        utxos.push({
          ...utxo,
          index: record.index,
          internal: record.internal,
          outputType: record.outputType as SpendableUtxo['outputType'],
        });
      }
    });

    const history = [...historyByTxid.values()].sort((a, b) => {
      if (a.height === 0 && b.height !== 0) return -1;
      if (b.height === 0 && a.height !== 0) return 1;
      return b.height - a.height;
    });
    return {balance, addresses, history, utxos};
  }

  async prepareSend(
    recipients: TransactionRecipient[],
    targetBlocks = 2,
  ): Promise<SignedTransaction> {
    const [mnemonic, passphrase, summary, feeEstimate] = await Promise.all([
      getStoredWalletMnemonic(),
      this.getPassphrase(),
      this.getWalletSummary(),
      this.backend.estimateFee(targetBlocks),
    ]);

    const changeKey = this.indexKey(true);
    const changeAddressIndex = this.readIndex(await getItem(changeKey));
    await setItem(changeKey, String(changeAddressIndex + 1));

    return buildAndSignTransaction({
      mnemonic,
      bip39Passphrase: passphrase,
      network: this.network,
      backend: this.backend,
      utxos: summary.utxos,
      recipients,
      feeRateSatsPerVbyte: feeEstimate.satoshisPerVbyte,
      changeAddressIndex,
      changeOutputType: this.outputType,
    });
  }

  async broadcastPreparedTransaction(signed: SignedTransaction): Promise<string> {
    if (!/^[0-9a-f]{64}$/i.test(signed.txid) || !/^(?:[0-9a-f]{2})+$/i.test(signed.hex)) {
      throw new Error('Prepared transaction is malformed');
    }
    const broadcastTxid = await this.backend.broadcastTransaction(signed.hex);
    if (broadcastTxid.toLowerCase() !== signed.txid.toLowerCase()) {
      throw new Error('Electrum broadcast transaction ID does not match the locally signed transaction');
    }
    return broadcastTxid.toLowerCase();
  }

  async send(
    recipients: TransactionRecipient[],
    targetBlocks = 2,
  ): Promise<SignedTransaction & {broadcastTxid: string}> {
    const signed = await this.prepareSend(recipients, targetBlocks);
    const broadcastTxid = await this.broadcastPreparedTransaction(signed);
    return {...signed, broadcastTxid};
  }

  private async getPassphrase(): Promise<string> {
    return this.bip39Passphrase ?? getStoredWalletPassphrase();
  }

  private async scanBranch(
    masterKey: ReturnType<typeof getAustraliaCashMasterKey>,
    internal: boolean,
    tipHeight: number,
  ): Promise<WalletAddressRecord[]> {
    const records: WalletAddressRecord[] = [];
    let gap = 0;
    let index = 0;
    const allocatedIndex = this.readIndex(await getItem(this.indexKey(internal)));
    const batchSize = 8;

    while ((gap < this.gapLimit || index < allocatedIndex) && index < 10000) {
      const batch: {address: string; index: number}[] = [];
      for (let count = 0; count < batchSize && index < 10000; count++, index++) {
        if (gap >= this.gapLimit && index >= allocatedIndex) break;
        batch.push({
          address: deriveAustraliaCashAddress(
            masterKey, this.network, this.outputType, internal, index,
          ).address,
          index,
        });
      }
      if (batch.length === 0) break;

      const histories = await mapWithConcurrency(batch, 8, item =>
        this.backend.getHistory(item.address, tipHeight),
      );
      const used = batch
        .map((item, position) => ({...item, history: histories[position]}))
        .filter(item => item.history.length > 0);
      const balances = await mapWithConcurrency(used, 8, item =>
        this.backend.getBalance(item.address),
      );
      const balanceByIndex = new Map(used.map((item, position) => [item.index, balances[position]]));

      for (let position = 0; position < batch.length; position++) {
        const item = batch[position];
        const history = histories[position];
        if (history.length === 0) {
          gap++;
          if (gap >= this.gapLimit && item.index >= allocatedIndex) break;
          continue;
        }
        gap = 0;
        records.push({
          address: item.address,
          index: item.index,
          internal,
          outputType: this.outputType,
          balance: balanceByIndex.get(item.index)!,
          history,
        });
      }
    }
    return records;
  }

  private indexKey(internal: boolean): string {
    return `AUS_${this.network}_${this.outputType}_${internal ? 'CHANGE' : 'RECEIVE'}_INDEX`;
  }

  private readIndex(value: string | null): number {
    if (value === null) return 0;
    const index = Number(value);
    if (!Number.isSafeInteger(index) || index < 0 || index >= 0x80000000) {
      throw new Error('Stored wallet derivation index is invalid');
    }
    return index;
  }
}
