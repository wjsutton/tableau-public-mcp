/**
 * Regression check for issue #9: tools/list must advertise real JSON Schema
 * (not serialized Zod), mark only required params as required, and include annotations.
 */

import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import Ajv from "ajv";
import { createServer } from "./server.js";

describe("tools/list (issue #9)", () => {
  it("advertises valid JSON Schema with correct required params and annotations", async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createServer().connect(serverTransport);
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    await client.close();

    const ajv = new Ajv({ strict: false });
    for (const tool of tools) {
      expect(JSON.stringify(tool.inputSchema), tool.name).not.toMatch(/"_def"|"~standard"/);
      expect(() => ajv.compile(tool.inputSchema), tool.name).not.toThrow();
      expect(tool.annotations?.title, tool.name).toEqual(expect.any(String));
    }

    const search = tools.find(t => t.name === "search_visualizations")!;
    expect(search.inputSchema.required).toEqual(["query"]);
    expect(search.inputSchema.properties?.query).toMatchObject({ type: "string" });
    expect(tools.find(t => t.name === "get_workbook_image")!.inputSchema.required)
      .toEqual(["workbookUrl", "viewName"]);
    expect(tools.find(t => t.name === "get_viz_of_day")!.inputSchema.required).toBeUndefined();
  });
});
