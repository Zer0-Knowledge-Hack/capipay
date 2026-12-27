import { expect, test } from "bun:test";
import { pickLang, searchWithLang } from "../src/i18n";

test("the language comes from the URL, then the saved choice, then the browser", () => {
  expect(pickLang("?lang=pt-BR", "es", ["en"])).toBe("pt-BR");
  expect(pickLang("?lang=xx", "es", ["en"])).toBe("es");
  expect(pickLang("", null, ["fr-FR", "es-PE", "en"])).toBe("es");
  expect(pickLang("", null, ["pt-PT"])).toBe("pt-BR");
  expect(pickLang("", null, ["fr"])).toBe("en");
});

test("a language chosen on the page replaces the one in the URL, so a reload or a new start keeps it", () => {
  expect(searchWithLang("?lang=en&ref=a", "pt-BR")).toBe("?lang=pt-BR&ref=a");
  // Without one in the URL, the saved choice is enough.
  expect(searchWithLang("", "es")).toBe("");
  expect(searchWithLang("?ref=a", "es")).toBe("?ref=a");
});
