import { expect, it } from "vitest";
import { daysIn, symbol, statusText } from "./format";

it("maps", () => {
  expect(symbol("EUR")).toBe("€");
  expect(statusText(404)).toBe("Not Found");
  expect(daysIn(2)).toBe(28);
});
