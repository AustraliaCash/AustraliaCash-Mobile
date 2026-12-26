import * as bitcoin from 'bitcoinjs-lib';
import type {
  WalletBackend,
  WalletBalance,
  WalletTransaction,
  WalletUtxo,
  FeeEstimate,
} from './WalletBackend';
import {
  AUSTRALIACASH_MAINNET,
  AUSTRALIACASH_TESTNET,
  AUSTRALIACASH_REGTEST,
} from '../utils/australiacash';

export type ElectrumNetwork = 'mainnet' | 'testnet' | 'regtest';

const NETWORKS = {
  mainnet: AUSTRALIACASH_MAINNET,
  testnet: AUSTRALIACASH_TESTNET,
  regtest: AUSTRALIACASH_REGTEST,
} as const;

type PendingRequest = {
  resolve: (value: any) => void;
  reject: (reason: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
};

/**
 * Electrum JSON-RPC over WebSocket.
 *
 * This expects a trusted WSS-to-Electrum gateway. Standard Electrum servers
 * usually expose newline-delimited TCP/TLS, not WebSocket; do not point this
 * client at a raw Electrum TCP port. The gateway must forward JSON-RPC
 * requests/responses without changing method semantics.
 */
export class ElectrumWebSocketBackend implements WalletBackend {
  readonly id = 'aus-electrum-websocket';
  readonly network: ElectrumNetwork;

  private socket: WebSocket | null = null;
  private connectPromise: Promise<void> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();

  constructor(
    private readonly url: string,
    network: ElectrumNetwork,
    private readonly requestTimeoutMs = 15000,
  ) {
    if (!/^wss:\/\//i.test(url)) {
      throw new Error('Electrum mobile connections must use WSS');
    }
    this.network = network;
  }

  async connect(): Promise<void> {
    if (this.socket?.readyState === WebSocket.OPEN) return;
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = new Promise<void>((resolve, reject) => {
      let socket: WebSocket;
      try {
        socket = new WebSocket(this.url);
      } catch (error) {
        this.connectPromise = null;
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      this.socket = socket;
      let settled = false;
      const connectTimeout = setTimeout(
        () => finish(new Error('Timed out connecting to AUS Electrum gateway')),
        this.requestTimeoutMs,
      );

      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimeout);
        this.connectPromise = null;
        if (error) reject(error);
        else resolve();
      };

      socket.onopen = () => finish();
      socket.onerror = () => finish(new Error('Unable to connect to AUS Electrum gateway'));
      socket.onmessage = event => this.handleMessage(event.data);
      socket.onclose = () => {
        this.socket = null;
        this.rejectPending(new Error('AUS Electrum gateway connection closed'));
        finish(new Error('AUS Electrum gateway connection closed'));
      };
    });

    return this.connectPromise;
  }

  close(): void {
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    this.rejectPending(new Error('AUS Electrum connection closed by client'));
  }

  async getServerVersion(): Promise<[string, string]> {
    return this.request('server.version', ['AustraliaCash-Mobile', '1.4']);
  }

  async getGenesisHash(): Promise<string> {
    const header = await this.request('blockchain.block.header', [0]);
    if (typeof header !== 'string' || !/^(?:[0-9a-f]{2}){80}$/i.test(header)) {
      throw new Error('Electrum returned an invalid genesis block header');
    }
    const firstHash = bitcoin.crypto.sha256(Buffer.from(header, 'hex'));
    const secondHash = bitcoin.crypto.sha256(firstHash);
    return Buffer.from(secondHash).reverse().toString('hex');
  }

  async getTipHeight(): Promise<number> {
    const header = await this.request('blockchain.headers.subscribe', []);
    if (!header || !Number.isSafeInteger(header.height)) {
      throw new Error('Electrum server returned an invalid tip header');
    }
    return header.height;
  }

  async getBalance(address: string): Promise<WalletBalance> {
    const result = await this.request(
      'blockchain.scripthash.get_balance',
      [this.getScriptHash(address)],
    );
    return {
      confirmed: this.requireInteger(result.confirmed, 'confirmed balance'),
      unconfirmed: this.requireInteger(result.unconfirmed, 'unconfirmed balance', true),
    };
  }

  async getHistory(address: string): Promise<WalletTransaction[]> {
    const [history, tip] = await Promise.all([
      this.request('blockchain.scripthash.get_history', [this.getScriptHash(address)]),
      this.getTipHeight(),
    ]);
    if (!Array.isArray(history)) throw new Error('Electrum returned invalid address history');

    return history.map(item => {
      const height = this.requireInteger(item.height, 'transaction height');
      if (typeof item.tx_hash !== 'string' || !/^[0-9a-f]{64}$/i.test(item.tx_hash)) {
        throw new Error('Electrum returned an invalid transaction hash');
      }
      return {
        txid: item.tx_hash,
        height,
        confirmations: height > 0 && tip >= height ? tip - height + 1 : 0,
      };
    });
  }

  async getUtxos(address: string): Promise<WalletUtxo[]> {
    const scriptHash = this.getScriptHash(address);
    const scriptPubKey = bitcoin.address.toOutputScript(address, NETWORKS[this.network]).toString('hex');
    const items = await this.request('blockchain.scripthash.listunspent', [scriptHash]);
    if (!Array.isArray(items)) throw new Error('Electrum returned invalid UTXO data');

    return items.map(item => {
      if (typeof item.tx_hash !== 'string' || !/^[0-9a-f]{64}$/i.test(item.tx_hash)) {
        throw new Error('Electrum returned an invalid UTXO transaction hash');
      }
      return {
        txid: item.tx_hash,
        vout: this.requireInteger(item.tx_pos, 'UTXO output index'),
        value: this.requireInteger(item.value, 'UTXO value'),
        height: this.requireInteger(item.height, 'UTXO height'),
        scriptPubKey,
        address,
      };
    });
  }

  async getRawTransaction(txid: string): Promise<string> {
    if (!/^[0-9a-f]{64}$/i.test(txid)) throw new Error('Invalid transaction ID');
    const raw = await this.request('blockchain.transaction.get', [txid, false]);
    if (typeof raw !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(raw)) {
      throw new Error('Electrum returned invalid raw transaction data');
    }
    return raw;
  }

  async estimateFee(targetBlocks: number): Promise<FeeEstimate> {
    if (!Number.isSafeInteger(targetBlocks) || targetBlocks < 1) {
      throw new Error('Fee target must be a positive block count');
    }
    const btcPerKilobyte = await this.request('blockchain.estimatefee', [targetBlocks]);
    if (typeof btcPerKilobyte !== 'number' || !Number.isFinite(btcPerKilobyte) || btcPerKilobyte <= 0) {
      throw new Error('Electrum server has no usable fee estimate');
    }
    return {
      satoshisPerVbyte: Math.max(1, Math.ceil((btcPerKilobyte * 100000000) / 1000)),
      targetBlocks,
    };
  }

  async broadcastTransaction(signedTransactionHex: string): Promise<string> {
    if (!/^(?:[0-9a-fA-F]{2})+$/.test(signedTransactionHex)) {
      throw new Error('Signed transaction must be non-empty hexadecimal data');
    }
    const txid = await this.request('blockchain.transaction.broadcast', [signedTransactionHex]);
    if (typeof txid !== 'string' || !/^[0-9a-f]{64}$/i.test(txid)) {
      throw new Error('Electrum returned an invalid transaction ID');
    }
    return txid;
  }

  private getScriptHash(address: string): string {
    const script = bitcoin.address.toOutputScript(address, NETWORKS[this.network]);
    return Buffer.from(bitcoin.crypto.sha256(script)).reverse().toString('hex');
  }

  private requireInteger(value: unknown, field: string, allowNegative = false): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || (!allowNegative && value < 0)) {
      throw new Error(`Electrum returned an invalid ${field}`);
    }
    return value;
  }

  private async request(method: string, params: unknown[]): Promise<any> {
    await this.connect();
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      throw new Error('Electrum gateway is not connected');
    }

    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Electrum request timed out: ${method}`));
      }, this.requestTimeoutMs);

      this.pending.set(id, {resolve, reject, timeout});
      try {
        socket.send(JSON.stringify({id, method, params}));
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private handleMessage(raw: any): void {
    let message: any;
    try {
      message = JSON.parse(typeof raw === 'string' ? raw : String(raw));
    } catch {
      return;
    }
    if (!Number.isSafeInteger(message?.id)) return;

    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timeout);

    if (message.error) {
      pending.reject(new Error(message.error.message || 'Electrum request failed'));
    } else {
      pending.resolve(message.result);
    }
  }

  private rejectPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timeout);
      pending.reject(error);
      this.pending.delete(id);
    }
  }
}
