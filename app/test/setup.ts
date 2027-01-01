import "@testing-library/jest-dom/vitest";

// The real core and a real in-memory IndexedDB, so code under test runs against
// the actual engines rather than mocks. Each test file that stores anything
// should reset state between tests, e.g.:
//
//   import { db } from '../test/core';
//   afterEach(async () => {
//     await Promise.all(db.tables.map((t) => t.clear()));
//   });
//
// There is one database per test file.
import "fake-indexeddb/auto";
import "./core";

// jsdom lacks the pointer capture and scrolling APIs Radix Select calls when it
// opens. They do nothing useful in a DOM without layout, so stubs are enough.
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
