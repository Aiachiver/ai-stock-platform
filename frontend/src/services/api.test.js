import { afterEach, beforeEach, describe, expect, it } from "vitest";
import API, { resolveRestApiBase } from "./api";
import { clearAuthToken, getAuthToken, setAuthToken } from "./authSession";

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

describe("session-only API authorization", () => {
  const adapter = API.defaults.adapter;
  beforeEach(() => { clearAuthToken(); localStorage.clear(); });
  afterEach(() => { API.defaults.adapter = adapter; clearAuthToken(); });

  it("never sends a legacy persisted token, but attaches a newly issued token", async () => {
    localStorage.setItem("token", "legacy");
    const headers = [];
    API.defaults.adapter = async config => {
      headers.push(config.headers.get("Authorization"));
      return { data: {}, status: 200, statusText: "OK", headers: {}, config };
    };
    await API.get("/me");
    setAuthToken("new-session");
    await API.get("/me");
    expect(headers[0]).toBeUndefined();
    expect(headers[1]).toBe("Bearer new-session");
    expect(localStorage.getItem("token")).toBeNull();
  });

  it("clears the current session after an authenticated 401", async () => {
    setAuthToken("current");
    API.defaults.adapter = async config => {
      throw { response: { status: 401 }, config };
    };
    await expect(API.get("/me")).rejects.toBeTruthy();
    expect(getAuthToken()).toBeNull();
  });

  it("ignores a stale 401 after a newer login", async () => {
    setAuthToken("first");
    let rejectRequest, started;
    const ready = new Promise(resolve => { started = resolve; });
    API.defaults.adapter = config => new Promise((_, reject) => {
      rejectRequest = () => reject({ response: { status: 401 }, config });
      started();
    });
    const request = API.get("/me");
    const handledRequest = request.catch(error => error);
    await ready;
    clearAuthToken();
    setAuthToken("second");
    rejectRequest();
    await handledRequest;
    expect(getAuthToken()).toBe("second");
  });
});
