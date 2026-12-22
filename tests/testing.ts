// The package's `./testing` entry point (docs/adr/0026), for tests of hosts and extensions.
export {
  fakeBody,
  fakeExchange,
  fakeRequest,
  fakeResponse,
  fakeSpec,
  type FakeHeaders,
  type FakeRequestInit,
  type FakeResponseInit,
} from "#fakes/caido";
export {
  fakePage,
  fakeTransport,
  freshState,
  scanWith,
  type FakeScan,
  type FakeTransport,
} from "#fakes/scan";
export {
  runFixture,
  type EscapeMode,
  type EscapeSpec,
  type ReflectionSpec,
  type ReplayFixture,
  type ReplayResult,
} from "./replay/replayHarness.js";
