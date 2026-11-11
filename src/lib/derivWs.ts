/**
 * Minimal Deriv v2 options WebSocket client.
 *  - request/response correlated by req_id
 *  - streaming subscriptions (callback per message, auto-forget on unsubscribe)
 *  - reconnect with a fresh URL from `getUrl` (an authenticated OTP url is one-shot,
 *    so the session layer re-mints on every reconnect), re-subscribing streams.
 */

export const PUBLIC_WS_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';

export type WsStatus = 'idle' | 'connecting' | 'open' | 'closed' | 'failed';

export interface DerivError {
  code: string;
  message: string;
  details?: Record<string, any>;
}

export class DerivApiError extends Error {
  code: string;
  constructor(e: DerivError) {
    super(e.message);
    this.code = e.code;
  }
}

type Msg = Record<string, any>;
type Pending = { resolve: (m: Msg) => void; reject: (e: Error) => void; timer: number };
type Sub = { req: Msg; cb: (m: Msg) => void; subId?: string; onError?: (e: DerivError) => void };

export class DerivWs {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private subs = new Map<number, Sub>();
  private queue: string[] = [];
  private closedByUser = false;
  private retry = 0;
  private pingTimer: number | undefined;
  status: WsStatus = 'idle';
  private statusListeners = new Set<(s: WsStatus) => void>();
  private messageListeners = new Set<(m: Msg) => void>();

  constructor(private getUrl: () => Promise<string>, private label = 'ws') {}

  onStatus(fn: (s: WsStatus) => void) {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  /** Raw tap for every message (used for balance / transaction streams). */
  onMessage(fn: (m: Msg) => void) {
    this.messageListeners.add(fn);
    return () => this.messageListeners.delete(fn);
  }

  private setStatus(s: WsStatus) {
    this.status = s;
    this.statusListeners.forEach((f) => f(s));
  }

  async connect(): Promise<void> {
    this.closedByUser = false;
    this.setStatus('connecting');
    let url: string;
    try {
      url = await this.getUrl();
    } catch (e) {
      this.setStatus('failed');
      throw e;
    }
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      let opened = false;
      ws.onopen = () => {
        opened = true;
        this.retry = 0;
        this.setStatus('open');
        const q = this.queue;
        this.queue = [];
        q.forEach((s) => ws.send(s));
        // Re-establish live streams after a reconnect.
        this.subs.forEach((sub, id) => {
          sub.subId = undefined;
          ws.send(JSON.stringify({ ...sub.req, req_id: id }));
        });
        window.clearInterval(this.pingTimer);
        this.pingTimer = window.setInterval(() => this.rawSend({ ping: 1 }), 25_000);
        resolve();
      };
      ws.onmessage = (ev) => this.handle(ev.data);
      ws.onerror = () => {
        if (!opened) {
          reject(new Error(this.label === 'trade'
            ? 'Deriv refused the trading session — the one-time link is invalid, expired or already used.'
            : 'Could not reach Deriv — check your connection.'));
        }
      };
      ws.onclose = () => {
        window.clearInterval(this.pingTimer);
        this.pending.forEach((p) => {
          window.clearTimeout(p.timer);
          p.reject(new Error('Connection closed'));
        });
        this.pending.clear();
        if (!opened) {
          this.setStatus('failed');
          return;
        }
        this.setStatus('closed');
        if (!this.closedByUser) this.scheduleReconnect();
      };
    });
  }

  private scheduleReconnect() {
    const delay = Math.min(15_000, 800 * 2 ** this.retry++);
    window.setTimeout(() => {
      if (this.closedByUser) return;
      this.connect().catch(() => this.scheduleReconnect());
    }, delay);
  }

  close() {
    this.closedByUser = true;
    window.clearInterval(this.pingTimer);
    this.ws?.close();
    this.setStatus('closed');
  }

  private rawSend(payload: Msg) {
    const s = JSON.stringify(payload);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(s);
    else this.queue.push(s);
  }

  private handle(raw: string) {
    let m: Msg;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    this.messageListeners.forEach((f) => f(m));
    const id = m.req_id as number | undefined;
    if (id == null) return;
    const sub = this.subs.get(id);
    if (sub) {
      if (m.error) {
        sub.onError?.(m.error);
        return;
      }
      if (m.subscription?.id) sub.subId = m.subscription.id;
      sub.cb(m);
      return;
    }
    const p = this.pending.get(id);
    if (!p) {
      // Stream we already unsubscribed from before its id arrived: stop it server-side.
      if (m.subscription?.id) this.rawSend({ forget: m.subscription.id });
      return;
    }
    {
      window.clearTimeout(p.timer);
      this.pending.delete(id);
      if (m.error) p.reject(new DerivApiError(m.error));
      else p.resolve(m);
    }
  }

  send<T = Msg>(req: Msg, timeoutMs = 20_000): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Request timed out'));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (m: Msg) => void, reject, timer });
      this.rawSend({ ...req, req_id: id });
    });
  }

  /** Streaming request. Returns an unsubscribe fn that also forgets server-side. */
  subscribe(req: Msg, cb: (m: Msg) => void, onError?: (e: DerivError) => void): () => void {
    const id = this.nextId++;
    const sub: Sub = { req: { ...req, subscribe: 1 }, cb, onError };
    this.subs.set(id, sub);
    this.rawSend({ ...sub.req, req_id: id });
    return () => {
      const s = this.subs.get(id);
      this.subs.delete(id);
      if (s?.subId) this.rawSend({ forget: s.subId });
    };
  }
}
