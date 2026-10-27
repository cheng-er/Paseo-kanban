/** Idle evidence is transient; automatic-send timestamps are ledger facts. */
export class DeliveryGate {
  private readonly idle = new Map<string, number>();
  observe(id: string, eligible: boolean, now: number): boolean {
    if (!eligible) { this.idle.delete(id); return false; }
    const previous = this.idle.get(id);
    if (previous === undefined || previous > now) { this.idle.set(id, now); return false; }
    return now - previous >= 2000;
  }
  reset(id?: string): void { if (id) this.idle.delete(id); else this.idle.clear(); }
  cooldown(last: number | null, now: number): boolean { return last === null || now >= last && now - last >= 30000; }
}
