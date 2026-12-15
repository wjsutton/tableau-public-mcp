/**
 * Tests for getWorkbookImage tool
 *
 * Covers GitHub issue #8: the image must be returned inline as MCP image
 * content (not only as a path on the server's filesystem, which the client
 * may not be able to read).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { z } from "zod";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { getWorkbookImageTool } from "./getWorkbookImage.js";
import type { InMemoryImage } from "../../utils/imageProcessing.js";

const FAKE_BYTES = Buffer.from("fake-jpeg-bytes");

const fakeImage: InMemoryImage = {
  buffer: FAKE_BYTES,
  mimeType: "image/jpeg",
  format: "jpeg",
  originalSize: 500000,
  processedSize: FAKE_BYTES.length,
  width: 654,
  height: 768,
  originalWidth: 1299,
  originalHeight: 1526,
  compressionRatio: 500000 / FAKE_BYTES.length,
  wasResized: true,
  qualityUsed: 85,
  reducedToFitSizeLimit: false
};

// Mock the network + image processing; the tool logic itself runs for real
vi.mock("../../utils/imageProcessing.js", () => ({
  fetchAndProcessImage: vi.fn()
}));

/** Shape of the JSON metadata block returned alongside the image */
interface ImageMetadata {
  success: boolean;
  workbookUrl: string;
  viewName: string;
  originalUrl: string;
  filePath?: string;
  saveError?: string;
  optimization: Record<string, unknown>;
}

/** Returns the parsed JSON metadata block from a tool result */
function metadataOf(value: CallToolResult): ImageMetadata {
  const block = value.content.find(c => c.type === "text") as { text: string };
  return JSON.parse(block.text);
}

describe("getWorkbookImage", () => {
  let server: Server;
  let tool: ReturnType<typeof getWorkbookImageTool>;
  let outputDir: string;

  beforeEach(async () => {
    server = new Server(
      { name: "test-server", version: "1.0.0" },
      { capabilities: { tools: {} } }
    );
    tool = getWorkbookImageTool(server);
    vi.clearAllMocks();

    const { fetchAndProcessImage } = await import("../../utils/imageProcessing.js");
    vi.mocked(fetchAndProcessImage).mockResolvedValue({ ...fakeImage });

    outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "tableau-mcp-test-"));
    process.env.TABLEAU_MCP_OUTPUT_DIR = outputDir;
  });

  afterEach(async () => {
    delete process.env.TABLEAU_MCP_OUTPUT_DIR;
    delete process.env.MAX_IMAGE_BYTES;
    await fs.rm(outputDir, { recursive: true, force: true });
  });

  it("should have correct metadata", () => {
    expect(tool.name).toBe("get_workbook_image");
    expect(tool.description).toContain("Fetches and optimizes");
    expect(tool.description).toContain("returns it directly as an image");
    expect(tool.annotations?.title).toBe("Get Workbook Image");
  });

  it("returns the image inline as MCP image content (issue #8)", async () => {
    const result = await tool.callback({
      workbookUrl: "DjokovicNadalrivalry",
      viewName: "Rivalry"
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    expect(value.isError).toBe(false);

    expect(value.content[0]).toEqual({
      type: "image",
      data: FAKE_BYTES.toString("base64"),
      mimeType: "image/jpeg"
    });

    expect(value.content[1].type).toBe("text");
    const metadata = metadataOf(value);
    expect(metadata.success).toBe(true);
    expect(metadata.workbookUrl).toBe("DjokovicNadalrivalry");
    expect(metadata.viewName).toBe("Rivalry");
    expect(metadata.originalUrl).toBe(
      "https://public.tableau.com/views/DjokovicNadalrivalry/Rivalry.png?:display_static_image=y&:showVizHome=n"
    );
    expect(metadata.optimization).toMatchObject({
      originalDimensions: "1299x1526",
      finalDimensions: "654x768",
      wasResized: true,
      reducedToFitSizeLimit: false,
      format: "image/jpeg",
      quality: 85
    });
  });

  it("does not write any file by default", async () => {
    const result = await tool.callback({ workbookUrl: "wb", viewName: "View" });

    const metadata = metadataOf(result.unwrap());
    expect(metadata.filePath).toBeUndefined();
    await expect(fs.readdir(outputDir)).resolves.toEqual([]);
  });

  it("saves a copy to TABLEAU_MCP_OUTPUT_DIR when saveToFile is true", async () => {
    const result = await tool.callback({ workbookUrl: "wb", viewName: "View", saveToFile: true });

    const value = result.unwrap();
    expect(value.content[0].type).toBe("image");
    const metadata = metadataOf(value);
    const filePath = metadata.filePath ?? "";
    expect(filePath.startsWith(path.join(outputDir, "images"))).toBe(true);
    expect(filePath.endsWith(".jpg")).toBe(true);
    await expect(fs.readFile(filePath)).resolves.toEqual(FAKE_BYTES);
  });

  it("parses saveToFile given as the strings 'true' / 'false'", async () => {
    const saved = metadataOf((await tool.callback({
      workbookUrl: "wb", viewName: "View", saveToFile: "true" as unknown as boolean
    })).unwrap());
    expect(saved.filePath).toBeDefined();

    const notSaved = metadataOf((await tool.callback({
      workbookUrl: "wb", viewName: "View", saveToFile: "false" as unknown as boolean
    })).unwrap());
    expect(notSaved.filePath).toBeUndefined();
  });

  it("still returns the image if saving the file fails", async () => {
    // Point the output dir at a regular file so mkdir fails
    const blocker = path.join(outputDir, "not-a-dir");
    await fs.writeFile(blocker, "x");
    process.env.TABLEAU_MCP_OUTPUT_DIR = blocker;

    const result = await tool.callback({ workbookUrl: "wb", viewName: "View", saveToFile: true });

    const value = result.unwrap();
    expect(value.isError).toBe(false);
    expect(value.content[0].type).toBe("image");
    const metadata = metadataOf(value);
    expect(metadata.filePath).toBeUndefined();
    expect(metadata.saveError).toContain("Could not save image");
  });

  it("passes custom optimization parameters and the size limit through", async () => {
    const { fetchAndProcessImage } = await import("../../utils/imageProcessing.js");
    process.env.MAX_IMAGE_BYTES = "123456";

    await tool.callback({
      workbookUrl: "user/workbook",
      viewName: "Sheet1",
      maxWidth: "400" as unknown as number,
      maxHeight: 300,
      quality: 70,
      format: "webp"
    });

    expect(fetchAndProcessImage).toHaveBeenCalledWith(
      expect.stringContaining("/views/user/workbook/Sheet1.png"),
      { maxWidth: 400, maxHeight: 300, quality: 70, format: "webp", maxBytes: 123456 }
    );
  });

  it("uses default optimization values when not specified", async () => {
    const { fetchAndProcessImage } = await import("../../utils/imageProcessing.js");

    await tool.callback({ workbookUrl: "user/workbook", viewName: "Sheet1" });

    expect(fetchAndProcessImage).toHaveBeenCalledWith(
      expect.any(String),
      { maxWidth: 768, maxHeight: 768, quality: 85, format: "jpeg", maxBytes: 750000 }
    );
  });

  it("validates optional parameter constraints", () => {
    const schema = z.object(tool.paramsSchema);

    expect(() => schema.parse({ workbookUrl: "a", viewName: "b", maxWidth: 50 })).toThrow();
    expect(() => schema.parse({ workbookUrl: "a", viewName: "b", maxWidth: 5000 })).toThrow();
    expect(() => schema.parse({ workbookUrl: "a", viewName: "b", quality: 5 })).toThrow();
    expect(() => schema.parse({ workbookUrl: "a", viewName: "b", format: "gif" })).toThrow();
    expect(() => schema.parse({ workbookUrl: "", viewName: "b" })).toThrow();
    expect(() => schema.parse({ workbookUrl: "a", viewName: "" })).toThrow();
    expect(() => schema.parse({ workbookUrl: "a", viewName: "b" })).not.toThrow();
  });

  it("handles 404 errors gracefully", async () => {
    const { fetchAndProcessImage } = await import("../../utils/imageProcessing.js");
    vi.mocked(fetchAndProcessImage).mockRejectedValueOnce(new Error("Request failed with status code 404"));

    const result = await tool.callback({ workbookUrl: "user/missing", viewName: "Sheet1" });

    const value = result.unwrap();
    expect(value.isError).toBe(true);
    expect((value.content[0] as { text: string }).text).toContain("Image not found");
  });

  it("handles timeout errors gracefully", async () => {
    const { fetchAndProcessImage } = await import("../../utils/imageProcessing.js");
    vi.mocked(fetchAndProcessImage).mockRejectedValueOnce(new Error("timeout of 30000ms exceeded"));

    const result = await tool.callback({ workbookUrl: "user/slow", viewName: "Sheet1" });

    const value = result.unwrap();
    expect(value.isError).toBe(true);
    expect((value.content[0] as { text: string }).text).toContain("timed out");
  });

  it("handles other errors without throwing", async () => {
    const { fetchAndProcessImage } = await import("../../utils/imageProcessing.js");
    vi.mocked(fetchAndProcessImage).mockRejectedValueOnce(new Error("Input buffer contains unsupported image format"));

    const result = await tool.callback({ workbookUrl: "user/bad", viewName: "Sheet1" });

    const value = result.unwrap();
    expect(value.isError).toBe(true);
    expect(value.content.some(c => c.type === "image")).toBe(false);
  });
});
