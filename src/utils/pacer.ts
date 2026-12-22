import type { EngineHooks } from "#core/hooks";

const MS_PER_TURN = 50;

/**
 * Splits long work into turns of about 50 ms. Await `pause()` between its parts: it yields to
 * the host only once the current turn has run that long, so short work takes no extra turn.
 */
export class Pacer {
  private startedAt: number;

  constructor(private readonly hooks: EngineHooks) {
    this.startedAt = hooks.now();
  }

  get isDue(): boolean {
    return this.hooks.now() - this.startedAt >= MS_PER_TURN;
  }

  async pause(): Promise<void> {
    if (this.isDue) {
      await this.hooks.yieldToHost();
      this.startedAt = this.hooks.now();
    }
  }
}
