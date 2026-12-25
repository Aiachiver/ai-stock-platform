import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import App from "./App";

describe("TradeSight AI application", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("shows the sign-in screen when no session exists", () => {
    render(createElement(App));

    expect(
      screen.getByRole("heading", { name: "TradeSight AI" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Sign in" })
    ).toBeInTheDocument();
  });
});
