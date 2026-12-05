import { describe, expect, it } from "vitest";
import { canSpeak, plainText, speak } from "./speech";

describe("plainText", () => {
  it("strips the markdown that would be read as punctuation", () => {
    expect(plainText("**Fry** the `onion` [slowly](https://x.test).")).toBe(
      "Fry the onion slowly.",
    );
    expect(plainText("## Step\n- Add the cream\n- Stir")).toBe("Step Add the cream Stir");
  });

  it("drops fenced code and collapses whitespace", () => {
    expect(plainText("Mix.\n```js\ncode()\n```\nServe.")).toBe("Mix. Serve.");
  });
});

describe("speech on the server", () => {
  it("reports unsupported rather than throwing", () => {
    expect(canSpeak()).toBe(false);
    expect(speak("hello")).toBe(false);
  });
});
