// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { validate, type Schema } from "./schema";

describe("a number in a schema", () => {
  it("keeps to bounds that include their value and to bounds that do not", () => {
    const open: Schema = { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 };
    expect(validate(open, 0.5)).toEqual([]);
    expect(validate(open, 0)).toEqual([{ path: "", message: "must be above 0" }]);
    expect(validate(open, 1)).toEqual([{ path: "", message: "must be below 1" }]);
    expect(validate(open, -1)).toHaveLength(1);
    const closed: Schema = { type: "number", minimum: 0, maximum: 1 };
    expect([0, 1].flatMap((v) => validate(closed, v))).toEqual([]);
    // A whole number and a value inside an object are checked the same way.
    expect(validate({ type: "integer", exclusiveMinimum: 2 }, 2)).toHaveLength(1);
    expect(validate({ type: "integer", exclusiveMinimum: 2 }, 3)).toEqual([]);
    expect(validate({ type: "object", properties: { max: open }, additionalProperties: false }, { max: 0 })).toEqual([{ path: "max", message: "must be above 0" }]);
  });
});
