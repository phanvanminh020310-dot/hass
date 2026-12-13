import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("core scaffold", () => {
  it("exports package name", () => {
    expect(packageName).toBe("@hass/core");
  });
});
