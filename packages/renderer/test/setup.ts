import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

afterEach(() => {
  cleanup();
});

// jsdom does not implement scrolling or layout APIs used for focus management.
Object.defineProperty(window, "scrollTo", { writable: true, value: vi.fn() });
Object.defineProperty(Element.prototype, "scrollIntoView", { writable: true, value: vi.fn() });
if (!window.requestAnimationFrame) {
  window.requestAnimationFrame = ((callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(Date.now()), 0)) as typeof window.requestAnimationFrame;
}
