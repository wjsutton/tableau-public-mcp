/**
 * Tests for the base Tool class's JSON Schema generation
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { Ok } from "ts-results-es";
import { Tool } from "./tool.js";
import { booleanParam } from "../utils/schemaHelpers.js";

const server = new Server({ name: "t", version: "0" }, { capabilities: { tools: {} } });
const noop = async () => Ok({ content: [] });

describe("Tool.getInputSchema", () => {
  it("converts required, optional and defaulted parameters correctly", () => {
    const tool = new Tool({
      server,
      name: "t",
      description: "d",
      paramsSchema: {
        name: z.string().describe("A name"),
        nickname: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(10).default(5),
        mode: z.enum(["a", "b"]).optional().default("a"),
        flag: booleanParam().optional().default(false)
      },
      callback: noop
    });

    const schema = tool.getInputSchema();

    expect(schema).toEqual({
      type: "object",
      properties: {
        name: { type: "string", description: "A name" },
        nickname: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 10, default: 5 },
        mode: { type: "string", enum: ["a", "b"], default: "a" },
        flag: { type: "boolean", default: false }
      },
      required: ["name"],
      additionalProperties: false
    });
  });

  it("returns an empty object schema for a tool without parameters", () => {
    const tool = new Tool({
      server,
      name: "t",
      description: "d",
      paramsSchema: undefined,
      callback: noop as never
    });

    expect(tool.getInputSchema()).toEqual({ type: "object", properties: {} });
  });

  it("omits 'required' when every parameter is optional", () => {
    const tool = new Tool({
      server,
      name: "t",
      description: "d",
      paramsSchema: { page: z.number().optional() },
      callback: noop
    });

    expect(tool.getInputSchema().required).toBeUndefined();
  });

  it("inlines repeated sub-schemas instead of emitting $ref", () => {
    const shared = z.string().min(1);
    const tool = new Tool({
      server,
      name: "t",
      description: "d",
      paramsSchema: { a: shared, b: shared },
      callback: noop
    });

    expect(JSON.stringify(tool.getInputSchema())).not.toContain("$ref");
  });
});

describe("booleanParam", () => {
  const schema = booleanParam();

  it.each([
    [true, true], [false, false],
    ["true", true], ["false", false], ["TRUE", true], [" False ", false],
    ["1", true], ["0", false], [1, true], [0, false], ["", false]
  ])("parses %j as %s", (input, expected) => {
    expect(schema.parse(input)).toBe(expected);
  });

  it.each([["yes"], [2], [null], [{}]])("rejects %j", (input) => {
    expect(() => schema.parse(input)).toThrow();
  });
});
