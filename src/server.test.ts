/**
 * Protocol-level tests for the MCP server's tools/list response
 *
 * Covers GitHub issue #9: tools/list must advertise real JSON Schema (not
 * serialized Zod objects), only mark genuinely required parameters as
 * required, and include tool annotations.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import Ajv from "ajv";
import { createServer } from "./server.js";
import { toolFactories } from "./tools/tools.js";

/** Parameters each tool should require; everything else is optional/defaulted */
const EXPECTED_REQUIRED: Record<string, string[]> = {
  get_user_profile: ["username"],
  get_user_profile_categories: ["username"],
  get_user_profile_basic: ["username"],
  get_workbooks_list: ["username"],
  get_workbook_details: ["workbookName"],
  get_workbook_contents: ["workbookName"],
  get_related_workbooks: ["workbookName"],
  get_followers: ["username"],
  get_following: ["username"],
  get_favorites: ["username"],
  search_visualizations: ["query"],
  get_viz_of_day: [],
  get_featured_authors: [],
  get_workbook_image: ["workbookUrl", "viewName"],
  get_workbook_thumbnail: ["workbookUrl"],
  download_workbook_twbx: ["workbookName"],
  unpack_twbx: ["filePath"],
  get_twbx_calculated_fields: ["twbFilePath"],
  get_twbx_workbook_structure: ["twbFilePath"],
  get_twbx_calculation_dependencies: ["twbFilePath"],
  get_twbx_lod_expressions: ["twbFilePath"],
  get_twbx_data_profile: ["extractionPath"]
};

/** Recursively finds keys that only exist on serialized Zod objects */
function findZodLeaks(value: unknown, at = "$"): string[] {
  if (value === null || typeof value !== "object") return [];
  const leaks: string[] = [];
  for (const [key, child] of Object.entries(value)) {
    if (key === "_def" || key === "~standard" || key === "typeName") {
      leaks.push(`${at}.${key}`);
    }
    leaks.push(...findZodLeaks(child, `${at}.${key}`));
  }
  return leaks;
}

describe("MCP tools/list (issue #9)", () => {
  let client: Client;
  let tools: McpTool[];

  beforeAll(async () => {
    const server = createServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);

    client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    // Client.listTools validates the response against the MCP schema
    tools = (await client.listTools()).tools;
  });

  afterAll(async () => {
    await client.close();
  });

  it("lists every registered tool", () => {
    expect(tools).toHaveLength(toolFactories.length);
    expect(tools.map(t => t.name).sort()).toEqual(Object.keys(EXPECTED_REQUIRED).sort());
  });

  it("does not leak Zod internals into any inputSchema", () => {
    for (const tool of tools) {
      expect(findZodLeaks(tool.inputSchema), tool.name).toEqual([]);
    }
  });

  it("emits object-rooted JSON Schema with a typed entry for every property", () => {
    for (const tool of tools) {
      expect(tool.inputSchema.type, tool.name).toBe("object");
      expect(tool.inputSchema.$schema, tool.name).toBeUndefined();
      for (const [name, prop] of Object.entries(tool.inputSchema.properties ?? {})) {
        const schema = prop as Record<string, unknown>;
        const typed = "type" in schema || "enum" in schema || "anyOf" in schema;
        expect(typed, `${tool.name}.${name}`).toBe(true);
      }
    }
  });

  it("marks only genuinely required parameters as required", () => {
    for (const tool of tools) {
      expect(tool.inputSchema.required ?? [], tool.name).toEqual(EXPECTED_REQUIRED[tool.name]);
    }
  });

  it("produces the expected schema for search_visualizations (issue example)", () => {
    const search = tools.find(t => t.name === "search_visualizations")!;
    const props = search.inputSchema.properties as Record<string, Record<string, unknown>>;

    expect(props.query).toMatchObject({
      type: "string",
      minLength: 1,
      description: expect.stringContaining("Search term")
    });
    expect(props.type).toMatchObject({ type: "string", enum: ["vizzes", "authors"], default: "vizzes" });
    expect(props.count).toMatchObject({ type: "integer", minimum: 1, maximum: 100, default: 20 });
    expect(props.start).toMatchObject({ type: "integer", minimum: 0, default: 0 });
    expect(props.language).toMatchObject({ type: "string", default: "en-us" });
    expect(search.inputSchema.required).toEqual(["query"]);
  });

  it("advertises boolean parameters as booleans", () => {
    const image = tools.find(t => t.name === "get_workbook_image")!;
    const thumb = tools.find(t => t.name === "get_workbook_thumbnail")!;
    const imageProps = image.inputSchema.properties as Record<string, Record<string, unknown>>;
    const thumbProps = thumb.inputSchema.properties as Record<string, Record<string, unknown>>;

    expect(imageProps.saveToFile).toMatchObject({ type: "boolean", default: false });
    expect(thumbProps.includeImage).toMatchObject({ type: "boolean", default: true });
    expect(thumbProps.useStaticPath).toMatchObject({ type: "boolean", default: false });
  });

  it("includes tool annotations", () => {
    for (const tool of tools) {
      expect(tool.annotations?.title, tool.name).toEqual(expect.any(String));
    }
    expect(tools.find(t => t.name === "search_visualizations")!.annotations?.title)
      .toBe("Search Visualizations");
  });

  it("produces schemas that compile with a JSON Schema validator", () => {
    const ajv = new Ajv({ strict: false });
    for (const tool of tools) {
      expect(() => ajv.compile(tool.inputSchema), tool.name).not.toThrow();
    }
  });

  it("accepts minimal valid arguments and rejects missing required ones", () => {
    const ajv = new Ajv({ strict: false });
    const search = ajv.compile(tools.find(t => t.name === "search_visualizations")!.inputSchema);

    expect(search({ query: "tennis" })).toBe(true);
    expect(search({ query: "tennis", type: "authors", count: 5 })).toBe(true);
    expect(search({})).toBe(false);
    expect(search({ query: "tennis", type: "dashboards" })).toBe(false);
    expect(search({ query: "tennis", count: 500 })).toBe(false);

    const votd = ajv.compile(tools.find(t => t.name === "get_viz_of_day")!.inputSchema);
    expect(votd({})).toBe(true);
  });

  it("schema matches the server's own argument validation", async () => {
    // Missing required argument: server-side Zod validation rejects it too
    const result = await client.callTool({ name: "get_workbook_image", arguments: { workbookUrl: "x" } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("viewName");
  });
});
