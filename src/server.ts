/**
 * MCP Server setup and configuration
 *
 * Creates and configures the MCP server instance, registering all
 * available tools from the tool factory registry.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { toolFactories } from "./tools/tools.js";

/**
 * Creates and configures the MCP server instance
 *
 * This function:
 * 1. Initializes the MCP server with metadata
 * 2. Declares tool capabilities
 * 3. Registers all tools from the factory registry
 *
 * @returns Configured Server instance ready to connect to a transport
 *
 * @example
 * ```typescript
 * const server = createServer();
 * const transport = new StdioServerTransport();
 * await server.connect(transport);
 * ```
 */
export function createServer(): Server {
  // Create server with metadata
  const server = new Server(
    {
      name: "tableau-public-mcp-server",
      version: "1.1.0"
    },
    {
      capabilities: {
        tools: {}
      }
    }
  );

  // Register all tools
  registerTools(server);

  return server;
}

/**
 * Registers all tools with the MCP server
 *
 * Iterates through the tool factory registry, instantiates each tool,
 * and registers request handlers for listing and calling tools.
 *
 * @param server - The MCP server instance to register tools with
 *
 * @throws Will log errors to stderr if tool registration fails
 */
function registerTools(server: Server): void {
  try {
    // Instantiate all tools from their factory functions
    const tools = toolFactories.map(factory => factory(server));
    console.error(`[Server] Instantiated ${tools.length} tools`);

    // Register list tools handler
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      return {
        tools: tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          // Same converter/options the MCP SDK uses for Zod v3 schemas (issue #9)
          inputSchema: zodToJsonSchema(z.object(tool.paramsSchema ?? {}), {
            strictUnions: true,
            $refStrategy: "none"
          }) as { type: "object" },
          annotations: tool.annotations
        }))
      };
    });

    // Register call tool handler
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const toolName = request.params.name;
      const tool = tools.find(t => t.name === toolName);

      if (!tool) {
        throw new Error(`Unknown tool: ${toolName}`);
      }

      console.error(`[Server] Calling tool: ${toolName}`);

      try {
        // Parse and validate arguments through Zod schema
        // This handles type coercion (e.g., string "800" -> number 800)
        const validatedArgs = tool.parseArgs(request.params.arguments || {});

        const result = await tool.callback(validatedArgs);
        return result.value;
      } catch (error) {
        // Catch any unhandled exceptions and return a proper error response
        console.error(`[Server] Tool ${toolName} threw an exception:`, error);
        const errorMessage = error instanceof Error ? error.message : String(error);
        const errorStack = error instanceof Error ? error.stack : undefined;

        return {
          content: [
            {
              type: "text",
              text: `Error: Tool execution failed\n\nDetails: ${errorMessage}${errorStack ? `\n\nStack trace:\n${errorStack}` : ""}`
            }
          ],
          isError: true
        };
      }
    });

    console.error(`[Server] Successfully registered ${tools.length} tools`);
  } catch (error) {
    console.error("[Server] Failed to register tools:", error);
    throw error;
  }
}
