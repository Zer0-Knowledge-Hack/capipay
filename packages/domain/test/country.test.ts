import { expect, test } from "bun:test";
import { parseCountry } from "../src";

test("a country is one of the ISO 3166-1 alpha-2 codes, in capitals", () => {
  for (const code of ["BO", "BR", "AR", "MX", "US"]) expect(parseCountry(code)).toBe(code);
  for (const bad of ["", "B", "bo", "BOL", "XX", "EU", " BO", "B,", ",B", "BO BR"]) {
    expect(() => parseCountry(bad)).toThrow(expect.objectContaining({ code: "invalid_country" }));
  }
});
