/**
 * Shared Zod schema helpers for tool parameters
 */

import { z } from "zod";

/**
 * Boolean parameter that also accepts the strings "true"/"false" (and "1"/"0").
 *
 * `z.coerce.boolean()` uses JavaScript truthiness, so the string "false"
 * becomes `true`. Some MCP clients send arguments as strings, so this helper
 * parses them explicitly. It is advertised to clients as a plain boolean
 * in the tool's JSON Schema.
 *
 * @returns Zod schema producing a boolean
 */
export function booleanParam(): z.ZodEffects<z.ZodBoolean, boolean, unknown> {
  return z.preprocess((value) => {
    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      if (normalized === "true" || normalized === "1") return true;
      if (normalized === "false" || normalized === "0" || normalized === "") return false;
    }
    if (typeof value === "number") {
      if (value === 1) return true;
      if (value === 0) return false;
    }
    return value;
  }, z.boolean());
}
