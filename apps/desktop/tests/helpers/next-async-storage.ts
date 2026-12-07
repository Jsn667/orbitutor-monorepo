/**
 * Import FIRST in tests that load next/experimental/testing/server and also
 * log: that module patches console.* to use Next's AsyncLocalStorage, which
 * is a throwing stub unless globalThis.AsyncLocalStorage exists when Next
 * loads (the Next server sets it in node-environment-baseline.js).
 */
import { AsyncLocalStorage } from "node:async_hooks";

const g = globalThis as typeof globalThis & { AsyncLocalStorage?: typeof AsyncLocalStorage };
g.AsyncLocalStorage ??= AsyncLocalStorage;
