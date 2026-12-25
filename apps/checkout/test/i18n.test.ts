import { expect, test } from "bun:test";
import { pickLang } from "../src/i18n";

test("the language comes from the URL, then the saved choice, then the browser", () => {
  expect(pickLang("?lang=pt-BR", "es", ["en"])).toBe("pt-BR");
  expect(pickLang("?lang=xx", "es", ["en"])).toBe("es");
  expect(pickLang("", null, ["fr-FR", "es-PE", "en"])).toBe("es");
  expect(pickLang("", null, ["pt-PT"])).toBe("pt-BR");
  expect(pickLang("", null, ["fr"])).toBe("en");
});
