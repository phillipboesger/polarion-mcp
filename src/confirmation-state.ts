import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createRequestStateCodec, type ServerContext } from '@modelcontextprotocol/server';
import { getBearerToken, tokenScope } from './config.js';

interface ConfirmationPayload {
  principal: string;
  tool: string;
  args: string;
  nonce: string;
  expires: number;
  pending?: { principal: string; tool: string; args: string; runId?: string; approvalId?: string; tokenScope?: string };
}

export interface VerifiedConfirmation extends ConfirmationPayload {
  usable: boolean;
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Who a state belongs to: the authenticated user, the credential and the Polarion instance. */
export function confirmationPrincipal(id: string, userScope: string, apiBaseUrl: string): string {
  return JSON.stringify([id, userScope, apiBaseUrl]);
}

export function confirmationBinding(principal: string, tool: string, args: Record<string, unknown>): Pick<ConfirmationPayload, 'principal' | 'tool' | 'args'> {
  const withoutConfirm = { ...args };
  delete withoutConfirm.confirm;
  const canonical = JSON.stringify(withoutConfirm, (_key, value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
    }
    return value;
  });
  return { principal: digest(principal), tool, args: digest(canonical) };
}

export class ConfirmationState {
  private readonly used = new Map<string, { until: number; principal: string }>();
  // A state refused for lack of room must never succeed later. Everything expiring up to its expiry stays
  // refused (for that caller, or for all when the whole store is full); states minted afterwards are unaffected.
  private readonly refusedByCaller = new Map<string, number>();
  private refusedForAll = 0;
  private readonly codec;
  private readonly runCodec;
  private readonly ttlSeconds: number;
  private readonly capacity: number;
  private readonly callerCapacity: number;
  readonly pauseTimeoutMs: number;
  closing = false;

  constructor(secret?: string, options: { ttlSeconds?: number; capacity?: number; callerCapacity?: number; pauseTimeoutMs?: number } = {}) {
    const key = secret ? createHmac('sha256', secret).update('polarion-mcp.confirmation-state.v1').digest() : randomBytes(32);
    this.ttlSeconds = options.ttlSeconds ?? 120;
    this.pauseTimeoutMs = options.pauseTimeoutMs ?? 120_000;
    this.capacity = options.capacity ?? 10_000;
    this.callerCapacity = options.callerCapacity ?? Math.min(200, this.capacity);
    this.codec = createRequestStateCodec<ConfirmationPayload>({ key, ttlSeconds: this.ttlSeconds });
    // Keep authenticated run states decodable after the run expires, so callers get the partial-write warning.
    this.runCodec = createRequestStateCodec<ConfirmationPayload>({ key, ttlSeconds: 2 ** 40 });
  }

  private purge(now = Date.now()): void {
    for (const [nonce, entry] of this.used) if (entry.until <= now) this.used.delete(nonce);
    for (const [principal, mark] of this.refusedByCaller) if (mark <= now) this.refusedByCaller.delete(principal);
  }

  private callerFull(principal: string): boolean {
    let count = 0;
    for (const entry of this.used.values()) if (entry.principal === principal) count += 1;
    return count >= this.callerCapacity;
  }

  async mint(principal: string, tool: string, args: Record<string, unknown>, pending?: ConfirmationPayload['pending']): Promise<string> {
    this.purge();
    const binding = confirmationBinding(principal, tool, args);
    if (this.used.size >= this.capacity || this.callerFull(binding.principal)) throw new Error('Confirmation capacity exhausted');
    return (pending?.runId ? this.runCodec : this.codec).mint({ ...binding, nonce: randomBytes(32).toString('hex'), expires: Date.now() + this.ttlSeconds * 1000, ...(pending ? { pending } : {}) });
  }

  async verify(state: string, context: ServerContext): Promise<VerifiedConfirmation> {
    const value = await this.codec.verify(state, context);
    if (!value || typeof value !== 'object' || typeof value.tool !== 'string' || typeof value.principal !== 'string' || typeof value.args !== 'string' || typeof value.nonce !== 'string' || typeof value.expires !== 'number' || !/^[a-f0-9]{64}$/.test(value.principal) || !/^[a-f0-9]{64}$/.test(value.args) || !/^[a-f0-9]{64}$/.test(value.nonce)) throw new Error('malformed');
    // A paused run's approval is used up only by a tool call with the token that started the run.
    if (value.pending?.runId && ((context.mcpReq?.method ?? 'tools/call') !== 'tools/call' || (value.pending.tokenScope !== undefined && value.pending.tokenScope !== tokenScope(getBearerToken())))) return { ...value, usable: false };
    // One clock reading for both steps: whatever the purge forgets has expired by this reading and is refused here.
    const now = Date.now();
    this.purge(now);
    if (value.expires <= now || this.used.has(value.nonce) || value.expires <= this.refusedForAll || value.expires <= (this.refusedByCaller.get(value.principal) ?? 0)) return { ...value, usable: false };
    if (this.used.size >= this.capacity) {
      this.refusedForAll = Math.max(this.refusedForAll, value.expires);
      return { ...value, usable: false };
    }
    if (this.callerFull(value.principal)) {
      this.refusedByCaller.set(value.principal, Math.max(this.refusedByCaller.get(value.principal) ?? 0, value.expires));
      return { ...value, usable: false };
    }
    this.used.set(value.nonce, { until: Date.now() + (this.ttlSeconds + 1) * 1000, principal: value.principal });
    return { ...value, usable: true };
  }
}
