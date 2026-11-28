import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createRequestStateCodec, type ServerContext } from '@modelcontextprotocol/server';

interface ConfirmationPayload {
  principal: string;
  tool: string;
  args: string;
  nonce: string;
  pending?: { tool: string; args: string };
}

export interface VerifiedConfirmation extends ConfirmationPayload {
  usable: boolean;
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function confirmationBinding(principal: string, tool: string, args: Record<string, unknown>): Omit<ConfirmationPayload, 'nonce'> {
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
  private readonly used = new Map<string, number>();
  private readonly codec;
  private readonly ttlSeconds: number;
  private readonly capacity: number;
  private saturatedUntil = 0;

  constructor(secret?: string, options: { ttlSeconds?: number; capacity?: number } = {}) {
    const key = secret ? createHmac('sha256', secret).update('polarion-mcp.confirmation-state.v1').digest() : randomBytes(32);
    this.ttlSeconds = options.ttlSeconds ?? 120;
    this.capacity = options.capacity ?? 10_000;
    this.codec = createRequestStateCodec<ConfirmationPayload>({ key, ttlSeconds: this.ttlSeconds });
  }

  private purge(): void {
    const now = Date.now();
    for (const [nonce, expiry] of this.used) if (expiry <= now) this.used.delete(nonce);
  }

  async mint(principal: string, tool: string, args: Record<string, unknown>, pending?: { tool: string; args: string }): Promise<string> {
    this.purge();
    if (this.used.size >= this.capacity || Date.now() < this.saturatedUntil) throw new Error('Confirmation capacity exhausted');
    return this.codec.mint({ ...confirmationBinding(principal, tool, args), nonce: randomBytes(32).toString('hex'), ...(pending ? { pending } : {}) });
  }

  async verify(state: string, context: ServerContext): Promise<VerifiedConfirmation> {
    const value = await this.codec.verify(state, context);
    if (!value || typeof value !== 'object' || typeof value.tool !== 'string' || typeof value.principal !== 'string' || typeof value.args !== 'string' || typeof value.nonce !== 'string' || !/^[a-f0-9]{64}$/.test(value.principal) || !/^[a-f0-9]{64}$/.test(value.args) || !/^[a-f0-9]{64}$/.test(value.nonce)) throw new Error('malformed');
    this.purge();
    const alreadyUsed = this.used.has(value.nonce);
    const now = Date.now();
    if (!alreadyUsed && (this.used.size >= this.capacity || now < this.saturatedUntil)) {
      this.saturatedUntil = Math.max(this.saturatedUntil, now + (this.ttlSeconds + 1) * 1000);
      return { ...value, usable: false };
    }
    const usable = !alreadyUsed;
    if (usable) this.used.set(value.nonce, Date.now() + (this.ttlSeconds + 1) * 1000);
    return { ...value, usable };
  }
}
