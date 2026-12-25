import { describe, expect, it } from "vitest";
import { resolveRestApiBase } from "./api";

const backend = "https://tradesight-ai-backend.onrender.com";

describe("REST API routing", () => {
  it.each([
    "ai-stock-platform-oa4i0n26f-suraj13.vercel.app",
    "ai-stock-platform-git-fix-dashboard-forecast-tra-de3152-suraj13.vercel.app",
    "ai-stock-platform-newhash-suraj13.vercel.app",
  ])("uses the same-origin backend proxy on preview %s", (hostname) => {
    expect(resolveRestApiBase(hostname, backend)).toBe("/api");
  });

  it("preserves the configured backend for production", () => {
    expect(resolveRestApiBase("ai-stock-platform-nine.vercel.app", backend)).toBe(backend);
  });

  it("preserves the local backend for development", () => {
    const localBackend = "http://127.0.0.1:8000";
    expect(resolveRestApiBase("localhost", localBackend)).toBe(localBackend);
  });
});
