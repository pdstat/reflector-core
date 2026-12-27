// Shared interface for tracked parameters used across stores
export interface TrackedParam {
  key: string;
  value?: string | undefined;
  source: string; // e.g. URL | Cookie | Body | Header | Path
  method: string; // HTTP method (GET/POST/...)
  code: number; // Response status code observed when captured
  // The set of values it was sent with (TestedParamStore.visit): the same value beside another
  // `view=` can land unescaped where it was escaped before.
  visit?: number | undefined;
}
