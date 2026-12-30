import { expect, it } from "vitest";
import { applyDiscount } from "./discount";

it("applies a percentage", () => {
  expect(applyDiscount(1000, "10%")).toBe(900);
  const price = applyDiscount(1999, "10%");
  expect(price).toBe(1800);
});
