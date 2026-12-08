/**
 * worker.mjs
 * Entry for the NarratorWorker static resource: runs the Apex parser in a Web Worker, so parsing a
 * big class never freezes the page. Messages:
 *   in:  { id, source, sobjectNames?: string[] }
 *   out: { id, result } | { id, error }      and once at start: { ready: true }
 */
import { extractFacts } from "./apexFacts.mjs";

self.onmessage = (event) => {
  const { id, source, sobjectNames } = event.data || {};
  try {
    const result = extractFacts(source || "", sobjectNames ? { sobjectNames: new Set(sobjectNames) } : {});
    self.postMessage({ id, result });
  } catch (e) {
    self.postMessage({ id, error: String((e && e.message) || e) });
  }
};
self.postMessage({ ready: true });
