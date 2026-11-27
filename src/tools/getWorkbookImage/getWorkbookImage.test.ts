/**
 * Tests for getWorkbookImage tool
 *
 * The tool fetches /views/{workbookUrl}/{viewName}.png, resizes/compresses it
 * with fetchResizeAndSave, saves it to the temp directory and returns the file path.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { z } from "zod";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { getWorkbookImageTool } from "./getWorkbookImage.js";
import { fetchResizeAndSave } from "../../utils/imageProcessing.js";
import { ensureTempSubdir, getImagePath } from "../../utils/fileSystem.js";

vi.mock("../../utils/imageProcessing.js", () => ({
  fetchResizeAndSave: vi.fn()
}));

vi.mock("../../utils/fileSystem.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../utils/fileSystem.js")>();
  return {
    ...actual,
    ensureTempSubdir: vi.fn().mockResolvedValue("/tmp/tableau-public-mcp/images"),
    getImagePath: vi.fn((workbookUrl: string, viewName: string, format: string) =>
      `/tmp/tableau-public-mcp/images/${workbookUrl}_${viewName}.${format}`)
  };
});

vi.mock("../../config.js", () => ({
  getConfig: vi.fn(() => ({
    logLevel: "info",
    baseURL: "https://public.tableau.com"
  }))
}));

const savedImage = {
  filePath: "/tmp/tableau-public-mcp/images/SalesDashboard_Dashboard1.jpeg",
  mimeType: "image/jpeg",
  originalSize: 500000,
  processedSize: 50000,
  width: 768,
  height: 576,
  originalWidth: 1600,
  originalHeight: 1200,
  wasResized: true,
  compressionRatio: 10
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
    vi.mocked(fetchResizeAndSave).mockResolvedValue(savedImage);
  });

  it("should have correct metadata", () => {
    expect(tool.name).toBe("get_workbook_image");
    expect(tool.description).toContain("Fetches and optimizes");
    expect(tool.description).toContain("saving it to the filesystem");
    expect(tool.annotations?.title).toBe("Get Workbook Image");
  });

  it("should fetch, save and return the image file path with metadata", async () => {
    const result = await tool.callback({
      workbookUrl: "SalesDashboard",
      viewName: "Dashboard1"
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    expect(value.isError).toBe(false);

    const response = JSON.parse((value.content[0] as { text: string }).text);
    expect(response.success).toBe(true);
    expect(response.filePath).toBe(savedImage.filePath);
    expect(response.workbookUrl).toBe("SalesDashboard");
    expect(response.viewName).toBe("Dashboard1");
    expect(response.originalUrl).toBe(
      "https://public.tableau.com/views/SalesDashboard/Dashboard1.png?:display_static_image=y&:showVizHome=n"
    );
    expect(response.optimization).toMatchObject({
      originalSize: 500000,
      processedSize: 50000,
      compressionRatio: 10,
      originalDimensions: "1600x1200",
      finalDimensions: "768x576",
      wasResized: true,
      format: "image/jpeg",
      quality: 85
    });

    expect(ensureTempSubdir).toHaveBeenCalledWith("images");
    expect(getImagePath).toHaveBeenCalledWith("SalesDashboard", "Dashboard1", "jpeg");
  });

  it("should pass custom optimization parameters through", async () => {
    await tool.callback({
      workbookUrl: "Workbook",
      viewName: "Sheet1",
      maxWidth: 400,
      maxHeight: 300,
      quality: 70,
      format: "webp"
    });

    expect(fetchResizeAndSave).toHaveBeenCalledWith(
      expect.stringContaining("/views/Workbook/Sheet1.png"),
      expect.stringMatching(/\.webp$/),
      { maxWidth: 400, maxHeight: 300, quality: 70, format: "webp" }
    );
  });

  it("should use default optimization values when not specified", async () => {
    await tool.callback({
      workbookUrl: "Workbook",
      viewName: "Sheet1"
    });

    expect(fetchResizeAndSave).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      { maxWidth: 768, maxHeight: 768, quality: 85, format: "jpeg" }
    );
  });

  it("should validate required parameters", () => {
    const schema = z.object(tool.paramsSchema);

    expect(() => schema.parse({ workbookUrl: "", viewName: "test" })).toThrow();
    expect(() => schema.parse({ workbookUrl: "test", viewName: "" })).toThrow();
  });

  it("should validate optional parameter constraints", () => {
    const schema = z.object(tool.paramsSchema);
    const base = { workbookUrl: "test", viewName: "test" };

    expect(() => schema.parse({ ...base, maxWidth: 50 })).toThrow();   // min 100
    expect(() => schema.parse({ ...base, maxWidth: 3000 })).toThrow(); // max 2400
    expect(() => schema.parse({ ...base, quality: 5 })).toThrow();     // min 10
    expect(() => schema.parse({ ...base, format: "gif" })).toThrow();
    expect(() => schema.parse({ ...base, maxWidth: 2400, quality: 100, format: "png" })).not.toThrow();
  });

  it("should handle 404 errors gracefully", async () => {
    vi.mocked(fetchResizeAndSave).mockRejectedValueOnce(new Error("Request failed with status code 404"));

    const result = await tool.callback({
      workbookUrl: "Nonexistent",
      viewName: "Sheet1"
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    expect(value.isError).toBe(true);
    expect((value.content[0] as { text: string }).text).toContain("Image not found");
  });

  it("should handle timeout errors gracefully", async () => {
    vi.mocked(fetchResizeAndSave).mockRejectedValueOnce(new Error("timeout of 30000ms exceeded"));

    const result = await tool.callback({
      workbookUrl: "Slow",
      viewName: "Sheet1"
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    expect(value.isError).toBe(true);
    expect((value.content[0] as { text: string }).text).toContain("Image fetch timed out");
  });

  it("should report filesystem errors when the image cannot be saved", async () => {
    vi.mocked(fetchResizeAndSave).mockRejectedValueOnce(new Error("EACCES: permission denied"));

    const result = await tool.callback({
      workbookUrl: "Workbook",
      viewName: "Sheet1"
    });

    const value = result.unwrap();
    expect(value.isError).toBe(true);
    expect((value.content[0] as { text: string }).text).toContain("Failed to save image file");
  });
});
