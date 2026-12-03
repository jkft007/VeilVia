import type { Store } from './throttle';

export interface ImagePolicy { attempts: number; loads: number; expires: number }
export const DEFAULT_IMAGE_POLICY: Readonly<ImagePolicy> = { attempts: 3, loads: 5, expires: 0 };
export function validateImagePolicy(policy: ImagePolicy): void {
  if (!Number.isInteger(policy.attempts) || policy.attempts < 1 || policy.attempts > 10 ||
    !Number.isInteger(policy.loads) || policy.loads < 1 || policy.loads > 20 ||
    !Number.isInteger(policy.expires) || policy.expires < 0 || policy.expires >= 2 ** 32) throw new Error('Unsupported image access limits.');
}
export class ImageLockedError extends Error {
  constructor(reason: 'attempts' | 'loads' | 'expired', limit = 0) {
    super(reason === 'expired' ? 'This image has expired and has been cleared from this app.'
      : `${limit} ${reason === 'attempts' ? 'unsuccessful attempts' : 'loads in this browser-tab session'}. This image has been destroyed in this app. Downloaded copies are not erased.`);
  }
}

export class ImageBudget {
  private failures = new Map<string, number>();
  private loads = new Map<string, number>();
  constructor(private persistent: Store, private session: Store) {}
  private read(store: Store, memory: Map<string, number>, key: string): number {
    let value = 0;
    try { value = Number(store.getItem(key)); } catch { /* use memory */ }
    return Math.max(memory.get(key) ?? 0, Number.isInteger(value) && value >= 0 ? value : 0);
  }
  private write(store: Store, memory: Map<string, number>, key: string, value: number): void {
    memory.set(key, value);
    try { store.setItem(key, String(value)); } catch { /* memory still enforces the limit */ }
  }
  private check(id: string, policy: ImagePolicy, now = Date.now()): void {
    validateImagePolicy(policy);
    if (policy.expires && now >= policy.expires * 1000) throw new ImageLockedError('expired');
    if (!this.remaining(id, policy)) throw new ImageLockedError('attempts', policy.attempts);
  }
  remaining(id: string, policy: ImagePolicy): number {
    return Math.max(0, policy.attempts - this.read(this.persistent, this.failures, `veilvia-image-failures:${id}`));
  }
  load(id: string, policy: ImagePolicy, now = Date.now()): void {
    this.check(id, policy, now);
    const key = `veilvia-image-loads:${id}`;
    const loads = this.read(this.session, this.loads, key);
    if (loads >= policy.loads) throw new ImageLockedError('loads', policy.loads);
    this.write(this.session, this.loads, key, loads + 1);
  }
  begin(id: string, policy: ImagePolicy): () => void {
    this.check(id, policy);
    const key = `veilvia-image-failures:${id}`;
    const before = this.read(this.persistent, this.failures, key);
    this.write(this.persistent, this.failures, key, before + 1);
    return () => this.write(this.persistent, this.failures, key, Math.max(0, this.read(this.persistent, this.failures, key) - 1));
  }
  checkCurrent(id: string, policy: ImagePolicy, inProgress: boolean): void {
    validateImagePolicy(policy);
    if (policy.expires && Date.now() >= policy.expires * 1000) throw new ImageLockedError('expired');
    const failures = this.read(this.persistent, this.failures, `veilvia-image-failures:${id}`) - (inProgress ? 1 : 0);
    if (failures >= policy.attempts) throw new ImageLockedError('attempts', policy.attempts);
    if (this.read(this.session, this.loads, `veilvia-image-loads:${id}`) > policy.loads) throw new ImageLockedError('loads', policy.loads);
  }
}
