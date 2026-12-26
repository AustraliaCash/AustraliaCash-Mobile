import type {
  WalletBackend,
  WalletBalance,
  WalletTransaction,
  WalletUtxo,
  FeeEstimate,
} from './WalletBackend';

export type CoreApiNetwork = 'mainnet' | 'testnet' | 'regtest';

/**
 * Client for the optional authenticated AustraliaCash API gateway.
 *
 * This is NOT a Core RPC client. The service must keep Core RPC private and
 * provide indexed address history/balance/UTXO endpoints. The bearer token is
 * an API session credential, never a node RPC username/password.
 */
export class CoreApiBackend implements WalletBackend {
  readonly id = 'aus-core-api';

  constructor(
    private readonly baseUrl: string,
    readonly network: CoreApiNetwork,
    private readonly accessToken: string,
  ) {
    if (!/^https:\/\//i.test(baseUrl)) {
      throw new Error('AustraliaCash API must use HTTPS');
    }
    if (!accessToken.trim()) {
      throw new Error('An authenticated AustraliaCash API session is required');
    }
  }

  async getGenesisHash(): Promise<string> {
    const result = await this.get<{hash: string}>('/v1/chain/genesis');
    if (typeof result.hash !== 'string' || !/^[0-9a-f]{64}$/i.test(result.hash)) {
      throw new Error('AustraliaCash API returned an invalid genesis hash');
    }
    return result.hash.toLowerCase();
  }

  async getTipHeight(): Promise<number> {
    const result = await this.get<{height: number}>('/v1/chain/tip');
    return this.integer(result.height, 'tip height');
  }

  async getBalance(address: string): Promise<WalletBalance> {
    const result = await this.get<WalletBalance>(
      `/v1/address/${encodeURIComponent(address)}/balance`,
    );
    return {
      confirmed: this.integer(result.confirmed, 'confirmed balance'),
      unconfirmed: this.integer(result.unconfirmed, 'unconfirmed balance', true),
    };
  }

  async getHistory(address: string): Promise<WalletTransaction[]> {
    const result = await this.get<{transactions: WalletTransaction[]}>(
      `/v1/address/${encodeURIComponent(address)}/history`,
    );
    if (!Array.isArray(result.transactions)) {
      throw new Error('AustraliaCash API returned invalid transaction history');
    }
    return result.transactions.map(tx => {
      if (typeof tx.txid !== 'string' || !/^[0-9a-f]{64}$/i.test(tx.txid)) {
        throw new Error('AustraliaCash API returned an invalid transaction ID');
      }
      return {
        txid: tx.txid,
        height: this.integer(tx.height, 'transaction height'),
        confirmations: this.integer(tx.confirmations, 'transaction confirmations'),
        ...(typeof tx.value === 'number' ? {value: tx.value} : {}),
        ...(typeof tx.fee === 'number' ? {fee: tx.fee} : {}),
        ...(typeof tx.timestamp === 'number' ? {timestamp: tx.timestamp} : {}),
      };
    });
  }

  async getUtxos(address: string): Promise<WalletUtxo[]> {
    const result = await this.get<{utxos: WalletUtxo[]}>(
      `/v1/address/${encodeURIComponent(address)}/utxos`,
    );
    if (!Array.isArray(result.utxos)) {
      throw new Error('AustraliaCash API returned invalid UTXO data');
    }
    return result.utxos.map(utxo => {
      if (typeof utxo.txid !== 'string' || !/^[0-9a-f]{64}$/i.test(utxo.txid)) {
        throw new Error('AustraliaCash API returned an invalid UTXO transaction ID');
      }
      if (typeof utxo.scriptPubKey !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(utxo.scriptPubKey)) {
        throw new Error('AustraliaCash API returned an invalid UTXO script');
      }
      return {
        txid: utxo.txid,
        vout: this.integer(utxo.vout, 'UTXO output index'),
        value: this.integer(utxo.value, 'UTXO value'),
        height: this.integer(utxo.height, 'UTXO height'),
        scriptPubKey: utxo.scriptPubKey,
        address,
      };
    });
  }

  async getRawTransaction(txid: string): Promise<string> {
    if (!/^[0-9a-f]{64}$/i.test(txid)) throw new Error('Invalid transaction ID');
    const result = await this.get<{hex: string}>(`/v1/transactions/${txid}/hex`);
    if (typeof result.hex !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(result.hex)) {
      throw new Error('AustraliaCash API returned invalid raw transaction data');
    }
    return result.hex;
  }

  async estimateFee(targetBlocks: number): Promise<FeeEstimate> {
    if (!Number.isSafeInteger(targetBlocks) || targetBlocks < 1) {
      throw new Error('Fee target must be a positive block count');
    }
    const result = await this.get<FeeEstimate>(
      `/v1/fees/estimate?targetBlocks=${targetBlocks}`,
    );
    if (
      typeof result.satoshisPerVbyte !== 'number' ||
      !Number.isFinite(result.satoshisPerVbyte) ||
      result.satoshisPerVbyte <= 0
    ) {
      throw new Error('AustraliaCash API returned an invalid fee estimate');
    }
    return {satoshisPerVbyte: result.satoshisPerVbyte, targetBlocks};
  }

  async broadcastTransaction(signedTransactionHex: string): Promise<string> {
    if (!/^(?:[0-9a-fA-F]{2})+$/.test(signedTransactionHex)) {
      throw new Error('Signed transaction must be non-empty hexadecimal data');
    }
    const result = await this.post<{txid: string}>(
      '/v1/transactions/broadcast',
      {hex: signedTransactionHex},
    );
    if (typeof result.txid !== 'string' || !/^[0-9a-f]{64}$/i.test(result.txid)) {
      throw new Error('AustraliaCash API returned an invalid transaction ID');
    }
    return result.txid;
  }

  private integer(value: unknown, field: string, allowNegative = false): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || (!allowNegative && value < 0)) {
      throw new Error(`AustraliaCash API returned an invalid ${field}`);
    }
    return value;
  }

  private async get<T>(path: string): Promise<T> {
    return this.request<T>(path, {method: 'GET'});
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body),
    });
  }

  private async request<T>(path: string, options: RequestInit): Promise<T> {
    const response = await globalThis.fetch(`${this.baseUrl.replace(/\/$/, '')}${path}`, {
      ...options,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${this.accessToken}`,
        'X-AUS-Network': this.network,
        ...options.headers,
      },
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        payload && typeof payload.message === 'string'
          ? payload.message
          : `AustraliaCash API request failed (HTTP ${response.status})`;
      throw new Error(message);
    }
    if (payload === null || typeof payload !== 'object') {
      throw new Error('AustraliaCash API returned an invalid response');
    }
    return payload as T;
  }
}
