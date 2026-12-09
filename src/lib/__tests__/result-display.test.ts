import { expect, test } from "vitest";
import { showPendingResult } from "../result-display";

test("WAIT results never offer a pending order", () => {
  expect(showPendingResult("WAIT")).toBe(false);
});
test("CONDITIONAL results never offer a pending order", () => {
  expect(showPendingResult("CONDITIONAL")).toBe(false);
});
test("directional results may offer a pending order", () => {
  expect(showPendingResult("BUY")).toBe(true);
});