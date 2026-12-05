/* @vitest-environment jsdom */
import React from "react";
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QrScanner } from "./QrScanner.jsx";

const oldUrl = window.location.href;
afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", oldUrl);
});

it("hides local diagnostic download in the normal camera UI", () => {
  window.history.replaceState({}, "", "/?qredDebug=0");
  render(React.createElement(QrScanner));
  expect(screen.queryByRole("button", { name: "Download scan diagnostics" })).toBeNull();
});

it("offers local diagnostic download only under the explicit developer query", () => {
  window.history.replaceState({}, "", "/?qredDebug=1");
  render(React.createElement(QrScanner));
  expect(screen.getByRole("button", { name: "Download scan diagnostics" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Check document" })).toBeTruthy();
});
