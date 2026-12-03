import { describe, expect, it } from "vitest";
import { malaysiaMonthRange } from "@/utils/date";

describe("malaysiaMonthRange", () => {
  it("month range uses Malaysia time at the UTC month edge", () => {
    expect(malaysiaMonthRange(new Date("2026-11-30T17:00:00Z"))).toEqual({
      month: "2026-12",
      from: "2026-12-01T00:00:00",
      to: "2027-01-01T00:00:00",
    });
  });
});
