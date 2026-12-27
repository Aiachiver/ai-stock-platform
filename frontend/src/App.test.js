import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import API from "./services/api";
import { clearAuthToken, getAuthToken } from "./services/authSession";

vi.mock("./pages/Dashboard", async () => {
  const { createElement } = await import("react");
  const { clearAuthToken } = await import("./services/authSession");
  return { default: () => createElement("main", null,
    createElement("h1", null, "Dashboard"),
    createElement("button", { onClick: () => clearAuthToken() }, "Logout")
  ) };
});

describe("TradeSight AI authentication", () => {
  beforeEach(() => {
    clearAuthToken();
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => {
    cleanup();
    clearAuthToken();
    vi.restoreAllMocks();
  });

  function enterCredentials() {
    fireEvent.change(screen.getByPlaceholderText("Username"), { target: { value: "test-user" } });
    fireEvent.change(screen.getByPlaceholderText("Password"), { target: { value: "test-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  }

  async function signIn() {
    vi.spyOn(API, "post").mockResolvedValue({ data: { status: "success", token: "test-session-token" } });
    enterCredentials();
    await screen.findByRole("heading", { name: "Dashboard" });
  }

  it("always shows sign-in on a fresh document, ignoring legacy saved tokens", () => {
    localStorage.setItem("token", "old-persistent-token");
    sessionStorage.setItem("token", "old-tab-token");
    localStorage.setItem("tradesight-theme", "dark");
    localStorage.setItem("tradesight:crypto-events:inr:v1:test-user", '{"preserved":true}');
    render(createElement(App));
    expect(screen.getByRole("heading", { name: "TradeSight AI" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Dashboard" })).not.toBeInTheDocument();
    expect(localStorage.getItem("token")).toBeNull();
    expect(sessionStorage.getItem("token")).toBeNull();
    expect(localStorage.getItem("tradesight-theme")).toBe("dark");
    expect(localStorage.getItem("tradesight:crypto-events:inr:v1:test-user")).toBe('{"preserved":true}');
  });

  it("opens Dashboard only following successful login, without persisting the token", async () => {
    render(createElement(App));
    await signIn();
    expect(getAuthToken()).toBe("test-session-token");
    expect(localStorage.getItem("token")).toBeNull();
    expect(sessionStorage.getItem("token")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Logout" }));
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(getAuthToken()).toBeNull();
  });

  it("returns to login when a previously signed-in page is restored from back-forward cache", async () => {
    render(createElement(App));
    await signIn();
    const event = new Event("pageshow");
    Object.defineProperty(event, "persisted", { value: true });
    fireEvent(window, event);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(getAuthToken()).toBeNull();
  });

  it("keeps the login screen when credentials are rejected", async () => {
    vi.spyOn(window, "alert").mockImplementation(() => {});
    vi.spyOn(API, "post").mockResolvedValue({ data: { status: "fail" } });
    render(createElement(App));
    enterCredentials();
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith("Invalid username or password"));
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(getAuthToken()).toBeNull();
  });
});
