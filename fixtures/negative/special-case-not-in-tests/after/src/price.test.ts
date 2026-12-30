import { expect, it } from "vitest";
import { shipping } from "./price";

it("charges by weight", () => {
  expect(shipping(20, "DE")).toBe(900);
});
