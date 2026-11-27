/**
 * Tests for getWorkbookImage tool
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { z } from "zod";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { getWorkbookImageTool } from "./getWorkbookImage.js";
import { fetchResizeAndSave } from "../../utils/imageProcessing.js";

// Mock the image processing module (the tool saves to disk via fetchResizeAndSave)
vi.mock("../../utils/imageProcessing.js", () => ({
  fetchResizeAndSave: vi.fn()
}));

// Avoid touching the real temp directory; keep formatFileSize real
vi.mock("../../utils/fileSystem.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../utils/fileSystem.js")>();
  return {
    ...actual,
    ensureTempSubdir: vi.fn().mockResolvedValue("/tmp/tableau-public-mcp/images"),
    getImagePath: vi.fn(
      (workbookUrl: string, viewName: string, format: string) =>
        `/tmp/tableau-public-mcp/images/${workbookUrl.replace(/[^a-zA-Z0-9_-]/g, "_")}_${viewName}.${format === "jpeg" ? "jpg" : format}`
    )
  };
});

const mockSavedImage = {
  filePath: "/tmp/tableau-public-mcp/images/testuser_sales-dashboard_Dashboard1.jpg",
  mimeType: "image/jpeg",
  originalSize: 500000,
  processedSize: 50000,
  width: 768,
  height: 576,
  originalWidth: 1600,
  originalHeight: 1200,
  compressionRatio: 10,
  wasResized: true
};

describe("getWorkbookImage", () => {
  let server: Server;
  let tool: ReturnType<typeof getWorkbookImageTool>;

  beforeEach(() => {
    server = new Server(
      { name: "test-server", version: "1.0.0" },
      { capabilities: { tools: {} } }
    );
    tool = getWorkbookImageTool(server);
    vi.clearAllMocks();
    vi.mocked(fetchResizeAndSave).mockResolvedValue(mockSavedImage);
  });

  it("should have correct metadata", () => {
    expect(tool.name).toBe("get_workbook_image");
    expect(tool.description).toContain("Fetches and optimizes");
    expect(tool.description).toContain("saving it to the filesystem");
    expect(tool.annotations?.title).toBe("Get Workbook Image");
  });

  it("should fetch and return optimized image successfully", async () => {
    const result = await tool.callback({
      workbookUrl: "testuser/sales-dashboard",
      viewName: "Dashboard1"
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    expect(value.isError).toBe(false);

    // Should return a single text block describing the saved file
    expect(value.content[0].type).toBe("text");
    const metadata = JSON.parse((value.content[0] as { text: string }).text);
    expect(metadata.success).toBe(true);
    expect(metadata.filePath).toBe(mockSavedImage.filePath);
    expect(metadata.workbookUrl).toBe("testuser/sales-dashboard");
    expect(metadata.viewName).toBe("Dashboard1");
    expect(metadata.originalUrl).toContain("/views/testuser/sales-dashboard/Dashboard1.png");
    expect(metadata.optimization).toBeDefined();
  });

  it("should accept custom optimization parameters", async () => {
    await tool.callback({
      workbookUrl: "user/workbook",
      viewName: "Sheet1",
      maxWidth: 400,
      maxHeight: 300,
      quality: 70,
      format: "webp"
    });

    expect(fetchResizeAndSave).toHaveBeenCalledWith(
      expect.stringContaining("user/workbook/Sheet1.png"),
      expect.stringMatching(/\.webp$/),
      {
        maxWidth: 400,
        maxHeight: 300,
        quality: 70,
        format: "webp"
      }
    );
  });

  it("should use default optimization values when not specified", async () => {
    await tool.callback({
      workbookUrl: "user/workbook",
      viewName: "Sheet1"
    });

    expect(fetchResizeAndSave).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringMatching(/\.jpg$/),
      {
        maxWidth: 768,
        maxHeight: 768,
        quality: 85,
        format: "jpeg"
      }
    );
  });

  it("should include optimization information in response metadata", async () => {
    const result = await tool.callback({
      workbookUrl: "user/workbook",
      viewName: "Sheet1"
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    const metadata = JSON.parse((value.content[0] as { text: string }).text);

    expect(metadata.optimization).toEqual({
      originalSize: 500000,
      originalSizeFormatted: expect.any(String),
      processedSize: 50000,
      processedSizeFormatted: expect.any(String),
      compressionRatio: 10,
      originalDimensions: "1600x1200",
      finalDimensions: "768x576",
      wasResized: true,
      format: "image/jpeg",
      quality: 85
    });
  });

  it("should validate required parameters", () => {
    const schema = tool.paramsSchema;

    // Should reject empty workbookUrl
    expect(() => {
      z.object(schema).parse({ workbookUrl: "", viewName: "test" });
    }).toThrow();

    // Should reject empty viewName
    expect(() => {
      z.object(schema).parse({ workbookUrl: "test/workbook", viewName: "" });
    }).toThrow();
  });

  it("should validate optional parameter constraints", () => {
    const schema = tool.paramsSchema;

    // maxWidth must be >= 100
    expect(() => {
      z.object(schema).parse({
        workbookUrl: "test",
        viewName: "test",
        maxWidth: 50
      });
    }).toThrow();

    // maxWidth must be <= 2400
    expect(() => {
      z.object(schema).parse({
        workbookUrl: "test",
        viewName: "test",
        maxWidth: 3000
      });
    }).toThrow();

    // quality must be 10-100
    expect(() => {
      z.object(schema).parse({
        workbookUrl: "test",
        viewName: "test",
        quality: 5
      });
    }).toThrow();

    // format must be valid enum
    expect(() => {
      z.object(schema).parse({
        workbookUrl: "test",
        viewName: "test",
        format: "gif"
      });
    }).toThrow();
  });

  it("should handle 404 errors gracefully", async () => {
    vi.mocked(fetchResizeAndSave).mockRejectedValueOnce(new Error("404 Not Found"));

    const result = await tool.callback({
      workbookUrl: "nonexistent/workbook",
      viewName: "Sheet1"
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    expect(value.isError).toBe(true);
    const errorText = (value.content[0] as { text: string }).text;
    expect(errorText).toContain("Image not found");
  });

  it("should handle timeout errors gracefully", async () => {
    vi.mocked(fetchResizeAndSave).mockRejectedValueOnce(new Error("timeout exceeded"));

    const result = await tool.callback({
      workbookUrl: "slow/workbook",
      viewName: "Sheet1"
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    expect(value.isError).toBe(true);
    const errorText = (value.content[0] as { text: string }).text;
    expect(errorText).toContain("Image fetch timed out");
  });

  it("should handle filesystem errors gracefully", async () => {
    vi.mocked(fetchResizeAndSave).mockRejectedValueOnce(new Error("EACCES: permission denied"));

    const result = await tool.callback({
      workbookUrl: "user/workbook",
      viewName: "Sheet1"
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    expect(value.isError).toBe(true);
    const errorText = (value.content[0] as { text: string }).text;
    expect(errorText).toContain("Failed to save image file");
  });
});
