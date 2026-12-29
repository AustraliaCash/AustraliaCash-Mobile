import * as bitcoin from 'bitcoinjs-lib';
import TcpSocket from 'react-native-tcp-socket';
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

export type ElectrumTcpNetwork = 'mainnet' | 'testnet' | 'regtest';

const NETWORKS = {
  mainnet: AUSTRALIACASH_MAINNET,
  testnet: AUSTRALIACASH_TESTNET,
  regtest: AUSTRALIACASH_REGTEST,
} as const;

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
};

type PeerCertificate = {
  subject?: {CN?: string};
};

type NativeTlsSocket = {
  on(event: string, listener: (...args: any[]) => void): NativeTlsSocket;
  once(event: string, listener: (...args: any[]) => void): NativeTlsSocket;
  write(data: string): boolean;
  destroy(error?: Error): void;
  getPeerCertificate(): PeerCertificate | null;
};

/**
 * Direct Electrum JSON-RPC over native TCP/TLS.
 *
 * The platform TLS stack validates the certificate chain. iOS additionally
 * validates the DNS peer name during TLS. Android's SSLSocket does not perform
 * hostname verification automatically, so we fail closed unless the verified
 * certificate's common name exactly matches the configured host. Wildcard
 * common names are deliberately rejected.
 */
export class ElectrumTcpBackend implements WalletBackend {
  readonly id = 'aus-electrum-tcp-tls';
  readonly network: ElectrumTcpNetwork;

  private socket: NativeTlsSocket | null = null;
  private connectPromise: Promise<void> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private receiveBuffer = '';

  constructor(
    private readonly host: string,
    private readonly port: number,
    network: ElectrumTcpNetwork,
    private readonly requestTimeoutMs = 15000,
  ) {
    if (!host || /[/:\s]/.test(host)) {
      throw new Error('Electrum host must be a DNS hostname or IPv4 address without a scheme');
    }
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
      throw new Error('Invalid Electrum TLS port');
    }
    if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1000) {
      throw new Error('Invalid Electrum request timeout');
    }
    this.network = network;
  }

  async connect(): Promise<void> {
    if (this.socket) return;
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = new Promise<void>((resolve, reject) => {
      let socket: NativeTlsSocket | null = null;
      let settled = false;
      const connectTimer = setTimeout(() => {
        socket?.destroy();
        finish(new Error('Timed out connecting to AustraliaCash Electrum TLS'));
      }, this.requestTimeoutMs);

      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        this.connectPromise = null;
        if (error) {
          socket?.destroy();
          if (this.socket === socket) this.socket = null;
          reject(error);
        } else if (socket) {
          this.receiveBuffer = '';
          this.socket = socket;
          resolve();
        } else {
          reject(new Error('Electrum TLS socket was not created'));
        }
      };

      try {
        socket = TcpSocket.connectTLS(
          {
            host: this.host,
            port: this.port,
            connectTimeout: this.requestTimeoutMs,
            reuseAddress: true,
          },
          () => {
            try {
              const certificate = socket?.getPeerCertificate();
              const commonName = certificate?.subject?.CN?.trim().toLowerCase();
              const expectedHost = this.host.trim().replace(/\.$/, '').toLowerCase();
              if (!commonName || commonName !== expectedHost || commonName.includes('*')) {
                finish(
                  new Error(
                    'Electrum TLS certificate identity does not exactly match the configured host',
                  ),
                );
                return;
              }
              finish();
            } catch (error) {
              finish(error instanceof Error ? error : new Error(String(error)));
            }
          },
        ) as unknown as NativeTlsSocket;

        socket.on('data', data => {
          this.handleData(data?.toString?.('utf8') ?? String(data));
        });
        socket.on('error', error => {
          const failure = error instanceof Error ? error : new Error(String(error));
          finish(failure);
          this.rejectPending(failure);
        });
        socket.on('close', () => {
          const failure = new Error('AustraliaCash Electrum TLS connection closed');
          finish(failure);
          if (this.socket === socket) this.socket = null;
          this.rejectPending(failure);
        });
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });

    return this.connectPromise;
  }

  close(): void {
    const socket = this.socket;
    this.socket = null;
    if (socket) socket.destroy();
    this.rejectPending(new Error('AustraliaCash Electrum connection closed by client'));
  }

  async getServerVersion(): Promise<[string, string]> {
    const result = await this.request('server.version', ['AustraliaCash-Mobile', '1.4']);
    if (
      !Array.isArray(result) ||
      typeof result[0] !== 'string' ||
      typeof result[1] !== 'string'
    ) {
      throw new Error('Electrum returned an invalid server.version response');
    }
    return [result[0], result[1]];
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
    if (!header || !Number.isSafeInteger(header.height) || header.height < 0) {
      throw new Error('Electrum server returned an invalid tip header');
    }
    return header.height;
  }

  async getBalance(address: string): Promise<WalletBalance> {
    const result = await this.request('blockchain.scripthash.get_balance', [
      this.getScriptHash(address),
    ]);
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
        txid: item.tx_hash.toLowerCase(),
        height,
        confirmations: height > 0 && tip >= height ? tip - height + 1 : 0,
      };
    });
  }

  async getUtxos(address: string): Promise<WalletUtxo[]> {
    const scriptHash = this.getScriptHash(address);
    const scriptPubKey = bitcoin.address
      .toOutputScript(address, NETWORKS[this.network])
      .toString('hex');
    const items = await this.request('blockchain.scripthash.listunspent', [scriptHash]);
    if (!Array.isArray(items)) throw new Error('Electrum returned invalid UTXO data');

    return items.map(item => {
      if (typeof item.tx_hash !== 'string' || !/^[0-9a-f]{64}$/i.test(item.tx_hash)) {
        throw new Error('Electrum returned an invalid UTXO transaction hash');
      }
      return {
        txid: item.tx_hash.toLowerCase(),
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
    return raw.toLowerCase();
  }

  async estimateFee(targetBlocks: number): Promise<FeeEstimate> {
    if (!Number.isSafeInteger(targetBlocks) || targetBlocks < 1) {
      throw new Error('Fee target must be a positive block count');
    }
    const btcPerKilobyte = await this.request('blockchain.estimatefee', [targetBlocks]);
    if (
      typeof btcPerKilobyte !== 'number' ||
      !Number.isFinite(btcPerKilobyte) ||
      btcPerKilobyte <= 0
    ) {
      throw new Error('Electrum server has no usable fee estimate; refusing to guess a fee');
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
    return txid.toLowerCase();
  }

  private getScriptHash(address: string): string {
    const script = bitcoin.address.toOutputScript(address, NETWORKS[this.network]);
    return Buffer.from(bitcoin.crypto.sha256(script)).reverse().toString('hex');
  }

  private requireInteger(value: unknown, field: string, allowNegative = false): number {
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      (!allowNegative && value < 0)
    ) {
      throw new Error(`Electrum returned an invalid ${field}`);
    }
    return value;
  }

  private async request(method: string, params: unknown[]): Promise<any> {
    await this.connect();
    const socket = this.socket;
    if (!socket) throw new Error('Electrum TLS socket is not connected');

    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Electrum request timed out: ${method}`));
      }, this.requestTimeoutMs);

      this.pending.set(id, {resolve, reject, timeout});
      try {
        socket.write(`${JSON.stringify({id, method, params})}\n`);
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private handleData(chunk: string): void {
    this.receiveBuffer += chunk;
    if (this.receiveBuffer.length > 2 * 1024 * 1024) {
      const error = new Error('Electrum response buffer exceeded the safety limit');
      this.socket?.destroy(error);
      this.rejectPending(error);
      return;
    }

    let newline = this.receiveBuffer.indexOf('\n');
    while (newline !== -1) {
      const line = this.receiveBuffer.slice(0, newline).trim();
      this.receiveBuffer = this.receiveBuffer.slice(newline + 1);
      if (line) this.handleMessage(line);
      newline = this.receiveBuffer.indexOf('\n');
    }
  }

  private handleMessage(line: string): void {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      const error = new Error('Electrum sent malformed JSON over the TLS connection');
      this.socket?.destroy(error);
      this.rejectPending(error);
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
