/**
 * Boolean parameters on the TWBX analysis tools must parse the string
 * "false" as false (z.coerce.boolean() treated it as true) and still be
 * advertised as plain booleans in JSON Schema.
 */

import { describe, it, expect } from "vitest";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { getTwbxDataProfileTool } from "./getTwbxDataProfile/getTwbxDataProfile.js";
import { getTwbxCalculationDependenciesTool } from "./getTwbxCalculationDependencies/getTwbxCalculationDependencies.js";
import { getTwbxLodExpressionsTool } from "./getTwbxLodExpressions/getTwbxLodExpressions.js";
import { getTwbxCalculatedFieldsTool } from "./getTwbxCalculatedFields/getTwbxCalculatedFields.js";
import { getTwbxWorkbookStructureTool } from "./getTwbxWorkbookStructure/getTwbxWorkbookStructure.js";

const server = new Server({ name: "t", version: "0" }, { capabilities: { tools: {} } });

interface ParsableTool {
  parseArgs(args: unknown): Record<string, unknown>;
  getInputSchema(): { properties?: Record<string, Record<string, unknown>> };
}

const cases: Array<{
  tool: ParsableTool;
  param: string;
  defaultValue: boolean;
  baseArgs: Record<string, unknown>;
}> = [
  { tool: getTwbxDataProfileTool(server), param: "includeImageProfile", defaultValue: true, baseArgs: { extractionPath: "/x" } },
  { tool: getTwbxCalculationDependenciesTool(server), param: "includeSourceFields", defaultValue: false, baseArgs: { twbFilePath: "/x.twb" } },
  { tool: getTwbxLodExpressionsTool(server), param: "includeUsageContext", defaultValue: true, baseArgs: { twbFilePath: "/x.twb" } },
  { tool: getTwbxCalculatedFieldsTool(server), param: "includeHidden", defaultValue: true, baseArgs: { twbFilePath: "/x.twb" } },
  { tool: getTwbxCalculatedFieldsTool(server), param: "includeDependencies", defaultValue: true, baseArgs: { twbFilePath: "/x.twb" } },
  { tool: getTwbxWorkbookStructureTool(server), param: "includeFieldDetails", defaultValue: false, baseArgs: { twbFilePath: "/x.twb" } }
];

describe.each(cases)("$param", ({ tool, param, defaultValue, baseArgs }) => {
  it.each([
    ["false", false], ["true", true], ["0", false], ["1", true], [false, false], [true, true]
  ])("parses %j as %s", (input, expected) => {
    expect(tool.parseArgs({ ...baseArgs, [param]: input })[param]).toBe(expected);
  });

  it(`defaults to ${defaultValue}`, () => {
    expect(tool.parseArgs(baseArgs)[param]).toBe(defaultValue);
  });

  it("is advertised as a boolean with its default", () => {
    const prop = tool.getInputSchema().properties?.[param];
    expect(prop?.type).toBe("boolean");
    expect(prop?.default).toBe(defaultValue);
    expect(typeof prop?.description).toBe("string");
  });
});
