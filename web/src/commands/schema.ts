// SPDX-License-Identifier: Apache-2.0
// The subset of JSON Schema that command arguments use. A schema is sent to agents as it is.

export type Schema = { description?: string } & (
  | { type: "string"; enum?: string[]; minLength?: number; maxLength?: number; pattern?: string }
  | { type: "number" | "integer"; minimum?: number; maximum?: number; exclusiveMinimum?: number; exclusiveMaximum?: number }
  | { type: "boolean" }
  | { type: "array"; items: Schema; minItems?: number; maxItems?: number }
  | ObjectSchema
);

export interface ObjectSchema {
  type: "object";
  description?: string;
  properties: Record<string, Schema>;
  required?: string[];
  /** Keys outside `properties` are errors unless this says what they may hold. */
  additionalProperties?: false | Schema;
}

export interface ArgError {
  /** Where, as `limits[1]`; empty for the arguments as a whole. */
  path: string;
  message: string;
}

const at = (path: string, key: string) => (path ? `${path}.${key}` : key);
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Everything wrong with `value`; empty when it fits. */
export function validate(schema: Schema, value: unknown, path = ""): ArgError[] {
  const bad = (message: string): ArgError[] => [{ path, message }];
  switch (schema.type) {
    case "string": {
      if (typeof value !== "string") return bad("must be a string");
      if (schema.enum && !schema.enum.includes(value)) return bad(`must be one of ${schema.enum.join(", ")}`);
      if (schema.minLength !== undefined && value.length < schema.minLength) return bad(`must have at least ${schema.minLength} characters`);
      if (value.length > (schema.maxLength ?? 4096)) return bad(`must have at most ${schema.maxLength ?? 4096} characters`);
      if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) return bad(`must match ${schema.pattern}`);
      return [];
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) return bad("must be a finite number");
      if (schema.type === "integer" && !Number.isInteger(value)) return bad("must be a whole number");
      if (schema.minimum !== undefined && value < schema.minimum) return bad(`must be at least ${schema.minimum}`);
      if (schema.maximum !== undefined && value > schema.maximum) return bad(`must be at most ${schema.maximum}`);
      if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) return bad(`must be above ${schema.exclusiveMinimum}`);
      if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) return bad(`must be below ${schema.exclusiveMaximum}`);
      return [];
    }
    case "boolean":
      return typeof value === "boolean" ? [] : bad("must be true or false");
    case "array": {
      if (!Array.isArray(value)) return bad("must be a list");
      if (schema.minItems !== undefined && value.length < schema.minItems) return bad(`must have at least ${schema.minItems} items`);
      if (schema.maxItems !== undefined && value.length > schema.maxItems) return bad(`must have at most ${schema.maxItems} items`);
      return value.flatMap((v, i) => validate(schema.items, v, `${path}[${i}]`));
    }
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return bad("must be an object");
      const v = value as Record<string, unknown>;
      const errors = (schema.required ?? []).filter((k) => !own(v, k)).map((k) => ({ path: at(path, k), message: "is missing" }));
      for (const [k, item] of Object.entries(v)) {
        const s = own(schema.properties, k) ? schema.properties[k] : schema.additionalProperties;
        if (s) errors.push(...validate(s, item, at(path, k)));
        else errors.push({ path: at(path, k), message: "is not an argument" });
      }
      return errors;
    }
  }
}
