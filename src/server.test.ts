/**
 * Tests for the tools/list schema advertised by the MCP server
 *
 * Regression test for issue #9: tools/list exposed raw Zod internals
 * instead of JSON Schema, and marked optional parameters as required.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./server.js";

type ListedTool = Awaited<ReturnType<Client["listTools"]>>["tools"][number];

describe("tools/list input schemas", () => {
  let client: Client;
  let tools: ListedTool[];

  beforeAll(async () => {
    const server = createServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "schema-test", version: "0.0.0" });
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport)
    ]);
    ({ tools } = await client.listTools());
  });

  afterAll(async () => {
    await client.close();
  });

  it("returns plain JSON Schema for search_visualizations", () => {
    const tool = tools.find(t => t.name === "search_visualizations");
    expect(tool).toBeDefined();
    const schema = tool!.inputSchema as {
      type: string;
      properties: Record<string, Record<string, unknown>>;
      required?: string[];
    };

    expect(schema.type).toBe("object");
    expect(schema.properties.query.type).toBe("string");
    expect(schema.properties.count.type).toBe("integer");
    expect(schema.properties.type.enum).toEqual(["vizzes", "authors"]);
  });

  it("only marks required parameters as required", () => {
    const tool = tools.find(t => t.name === "search_visualizations");
    expect(tool!.inputSchema.required).toEqual(["query"]);
  });

  it("does not leak Zod internals in any tool schema", () => {
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      const json = JSON.stringify(tool.inputSchema);
      expect(json, tool.name).not.toContain("_def");
      expect(json, tool.name).not.toContain("~standard");
      expect(json, tool.name).not.toContain("typeName");
    }
  });

  it("never lists optional or defaulted parameters as required", () => {
    for (const tool of tools) {
      const schema = tool.inputSchema as {
        properties?: Record<string, Record<string, unknown>>;
        required?: string[];
      };
      for (const name of schema.required ?? []) {
        expect(schema.properties?.[name], `${tool.name}.${name}`).toBeDefined();
        expect(schema.properties?.[name], `${tool.name}.${name}`).not.toHaveProperty("default");
      }
    }
  });
});
