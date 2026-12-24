import type { TrackedParam } from "#stores/trackedParam";
import { TESTED_VALUE_WINDOW, UNCONFIRMED_VALUE_CAP } from "#core/constants";

/**
 * Tracks which request params have been probed, so repeat requests are not re-probed.
 *
 * Identity is (endpoint, key, source, method, status code). Within it:
 * - Values are deduped individually (the most recent TESTED_VALUE_WINDOW per param), so a
 *   new value is tested even after a benign one -- e.g. `money` does not reflect but
 *   `money'` reflects inside a SQL error page. Another param can move a value to new contexts.
 * - A param confirmed at high severity or above is deduped by name, in a header also below
 *   that, for the headers of the finding.
 * - A param that reflected with no such finding for UNCONFIRMED_VALUE_CAP distinct values in
 *   the same set of contexts is capped: new values landing in those contexts are not
 *   probed (rotating tokens, nonces). A value reflecting in a new context still is.
 */
export class TestedParamStore {
  // nameKey -> value -> keys of the context sets it was tested in
  private values = new Map<string, Map<string, Set<string>>>();
  private confirmed = new Set<string>();
  // nameKey -> keys of the context sets it was confirmed in
  private confirmedIn = new Map<string, Set<string>>();
  // nameKey -> context-set key -> values that reflected there without confirming
  private unconfirmed = new Map<string, Map<string, Set<string>>>();

  private nameKey(endpoint: string, param: TrackedParam): string {
    return [endpoint, param.key, param.source, param.method, param.code].join("\u0000");
  }

  private static contextKey(contexts: string[]): string {
    return [...new Set(contexts)]
      .sort((left, right) => (left < right ? -1 : Number(left > right)))
      .join("|");
  }

  paramTested(endpoint: string, candidate: TrackedParam): boolean {
    const name = this.nameKey(endpoint, candidate);
    if (this.confirmed.has(name)) {
      return true;
    }
    return this.values.get(name)?.has(candidate.value ?? "") ?? false;
  }

  /** Records the param's value as seen, and as tested in `contexts` when they are given. */
  addParam(endpoint: string, param: TrackedParam, contexts?: string[]): void {
    const name = this.nameKey(endpoint, param);
    const value = param.value ?? "";
    let seen = this.values.get(name);
    if (!seen) {
      seen = new Map();
      this.values.set(name, seen);
    }
    const testedIn = seen.get(value) ?? new Set();
    seen.set(value, testedIn);
    if (contexts) {
      testedIn.add(TestedParamStore.contextKey(contexts));
    }
    if (seen.size > TESTED_VALUE_WINDOW) {
      const oldest = seen.keys().next().value as string;
      seen.delete(oldest);
    }
  }

  /** Dedupes the param by name, or only where it reflects in `contexts` when they are given. */
  markConfirmed(endpoint: string, param: TrackedParam, contexts?: string[]): void {
    const name = this.nameKey(endpoint, param);
    if (!contexts) {
      this.confirmed.add(name);
      return;
    }
    const confirmedIn = this.confirmedIn.get(name) ?? new Set();
    this.confirmedIn.set(name, confirmedIn.add(TestedParamStore.contextKey(contexts)));
  }

  /** True when the param is confirmed by name, whatever its value and contexts. */
  isConfirmed(endpoint: string, param: TrackedParam): boolean {
    return this.confirmed.has(this.nameKey(endpoint, param));
  }

  /** True when the param is confirmed, or this value tested, in this exact set of contexts. */
  testedIn(endpoint: string, param: TrackedParam, contexts: string[]): boolean {
    const name = this.nameKey(endpoint, param);
    const ctx = TestedParamStore.contextKey(contexts);
    if (this.confirmed.has(name) || this.confirmedIn.get(name)?.has(ctx)) {
      return true;
    }
    const testedIn = this.values.get(name)?.get(param.value ?? "");
    return testedIn?.has(ctx) ?? false;
  }

  /** True when the param is tested in, or capped for, this exact set of contexts. */
  capped(endpoint: string, param: TrackedParam, contexts: string[]): boolean {
    if (this.testedIn(endpoint, param, contexts)) {
      return true;
    }
    const byContext = this.unconfirmed.get(this.nameKey(endpoint, param));
    const values = byContext?.get(TestedParamStore.contextKey(contexts));
    return (values?.size ?? 0) >= UNCONFIRMED_VALUE_CAP;
  }

  /**
   * Records a value whose probes completed without a finding that dedupes the param.
   *
   * Returns:
   *   true when this value is the one that reaches the cap, so the caller can log it once.
   */
  recordUnconfirmed(endpoint: string, param: TrackedParam, contexts: string[]): boolean {
    const name = this.nameKey(endpoint, param);
    let byContext = this.unconfirmed.get(name);
    if (!byContext) {
      byContext = new Map();
      this.unconfirmed.set(name, byContext);
    }
    const ctx = TestedParamStore.contextKey(contexts);
    let values = byContext.get(ctx);
    if (!values) {
      values = new Set();
      byContext.set(ctx, values);
    }
    if (values.size >= UNCONFIRMED_VALUE_CAP || values.has(param.value ?? "")) {
      return false;
    }
    values.add(param.value ?? "");
    return values.size === UNCONFIRMED_VALUE_CAP;
  }

  /**
   * Forgets params a scan enumerated but did not finish testing (it was aborted), so the
   * next request carrying them is probed again instead of being deduped.
   */
  release(endpoint: string, params: TrackedParam[]): void {
    for (const param of params) {
      const name = this.nameKey(endpoint, param);
      const value = param.value ?? "";
      this.forgetSeenValue(name, value);
      this.confirmed.delete(name);
      this.confirmedIn.delete(name);
      this.forgetUnconfirmedValue(name, value);
    }
  }

  private forgetSeenValue(name: string, value: string): void {
    const seen = this.values.get(name);
    seen?.delete(value);
    if (seen?.size === 0) {
      this.values.delete(name);
    }
  }

  private forgetUnconfirmedValue(name: string, value: string): void {
    for (const values of this.unconfirmed.get(name)?.values() ?? []) {
      values.delete(value);
    }
  }
}
