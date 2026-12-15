/**
 * Tests for getWorkbookThumbnail tool
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { z } from "zod";
import sharp from "sharp";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { getWorkbookThumbnailTool } from "./getWorkbookThumbnail.js";

// Mock only the network fetch; real image processing (sharp) still runs
vi.mock("../../utils/imageProcessing.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../utils/imageProcessing.js")>();
  return { ...actual, fetchImageBuffer: vi.fn() };
});

vi.mock("../../utils/cachedApiClient.js", () => ({
  cachedGet: vi.fn()
}));

/** Returns the JSON metadata text block from a tool result */
function textOf(value: CallToolResult): string {
  const block = value.content.find(c => c.type === "text") as { text: string } | undefined;
  return block?.text ?? "";
}

/** Creates a small, real PNG to stand in for a Tableau thumbnail */
async function makePng(width = 736, height = 454): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 30, g: 40, b: 60 } }
  }).png().toBuffer();
}

describe("getWorkbookThumbnail", () => {
  let server: Server;
  let tool: ReturnType<typeof getWorkbookThumbnailTool>;

  beforeEach(() => {
    server = new Server(
      { name: "test-server", version: "1.0.0" },
      { capabilities: { tools: {} } }
    );
    tool = getWorkbookThumbnailTool(server);
    vi.clearAllMocks();
  });

  beforeEach(async () => {
    const { fetchImageBuffer } = await import("../../utils/imageProcessing.js");
    vi.mocked(fetchImageBuffer).mockResolvedValue(await makePng());
  });

  it("should have correct metadata", () => {
    expect(tool.name).toBe("get_workbook_thumbnail");
    expect(tool.description).toContain("thumbnail");
    expect(tool.annotations?.title).toBe("Get Workbook Thumbnail");
  });

  it("should generate thumb path URL by default", async () => {
    const result = await tool.callback({
      workbookUrl: "sales-dashboard",
      viewName: "Dashboard1"
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    expect(value.isError).toBe(false);
    const responseText = textOf(value);
    expect(responseText).toContain("thumbnailUrl");
    expect(responseText).toContain("https://public.tableau.com/thumb/views/sales-dashboard/Dashboard1");
    expect(responseText).toContain('"pathType": "thumb"');
  });

  it("should generate static path URL when requested", async () => {
    const result = await tool.callback({
      workbookUrl: "sales-dashboard",
      viewName: "Dashboard1",
      useStaticPath: true
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    expect(value.isError).toBe(false);
    const responseText = textOf(value);
    expect(responseText).toContain("https://public.tableau.com/static/images/sa/sales-dashboard/Dashboard1/4_3.png");
    expect(responseText).toContain('"pathType": "static"');
  });

  it("should derive canonical name by removing numeric suffix", async () => {
    const result = await tool.callback({
      workbookUrl: "olympic_ages_17646104017530",
      viewName: "TheAgeofOlympians",
      useStaticPath: true
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    const responseText = textOf(value);
    // Should use canonical name without suffix
    expect(responseText).toContain("https://public.tableau.com/static/images/ol/olympic_ages/TheAgeofOlympians/4_3.png");
    expect(responseText).toContain('"canonicalWorkbookName": "olympic_ages"');
  });

  it("should use explicit workbookName when provided", async () => {
    const result = await tool.callback({
      workbookUrl: "olympic_ages_17646104017530",
      viewName: "TheAgeofOlympians",
      workbookName: "my_custom_name",
      useStaticPath: true
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    const responseText = textOf(value);
    // Should use the explicitly provided workbookName
    expect(responseText).toContain("https://public.tableau.com/static/images/my/my_custom_name/TheAgeofOlympians/4_3.png");
    expect(responseText).toContain('"canonicalWorkbookName": "my_custom_name"');
  });

  it("should include workbook and view information", async () => {
    const result = await tool.callback({
      workbookUrl: "user/workbook",
      viewName: "Sheet1"
    });

    expect(result.isOk()).toBe(true);
    const value = result.unwrap();
    const responseText = textOf(value);
    expect(responseText).toContain("user/workbook");
    expect(responseText).toContain("Sheet1");
    expect(responseText).toContain("description");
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

  describe("inline thumbnail image (issue #8)", () => {
    it("returns the thumbnail as MCP image content by default", async () => {
      const { fetchImageBuffer } = await import("../../utils/imageProcessing.js");
      const png = await makePng(736, 454);
      vi.mocked(fetchImageBuffer).mockResolvedValueOnce(png);

      const result = await tool.callback({
        workbookUrl: "DjokovicNadalrivalry",
        viewName: "Rivalry"
      });

      const value = result.unwrap();
      expect(value.isError).toBe(false);
      expect(value.content[0].type).toBe("image");
      const image = value.content[0] as { data: string; mimeType: string };
      expect(image.mimeType).toBe("image/png");
      // Small thumbnails are passed through unchanged
      expect(Buffer.from(image.data, "base64").equals(png)).toBe(true);

      expect(fetchImageBuffer).toHaveBeenCalledWith(
        "https://public.tableau.com/thumb/views/DjokovicNadalrivalry/Rivalry"
      );

      const metadata = JSON.parse(textOf(value));
      expect(metadata.thumbnailUrl).toBe("https://public.tableau.com/thumb/views/DjokovicNadalrivalry/Rivalry");
      expect(metadata.image).toEqual({
        included: true,
        mimeType: "image/png",
        dimensions: "736x454",
        sizeBytes: png.length
      });
    });

    it("only returns the URL when includeImage is false", async () => {
      const { fetchImageBuffer } = await import("../../utils/imageProcessing.js");

      const result = await tool.callback({
        workbookUrl: "sales-dashboard",
        viewName: "Dashboard1",
        includeImage: false
      });

      const value = result.unwrap();
      expect(value.isError).toBe(false);
      expect(value.content).toHaveLength(1);
      expect(value.content[0].type).toBe("text");
      expect(fetchImageBuffer).not.toHaveBeenCalled();
    });

    it("treats the string 'false' as false for includeImage", async () => {
      const { fetchImageBuffer } = await import("../../utils/imageProcessing.js");

      const result = await tool.callback({
        workbookUrl: "sales-dashboard",
        viewName: "Dashboard1",
        includeImage: "false" as unknown as boolean
      });

      expect(result.unwrap().content.every(c => c.type === "text")).toBe(true);
      expect(fetchImageBuffer).not.toHaveBeenCalled();
    });

    it("still returns the URL (not an error) when the image fetch fails", async () => {
      const { fetchImageBuffer } = await import("../../utils/imageProcessing.js");
      vi.mocked(fetchImageBuffer).mockRejectedValueOnce(new Error("Request failed with status code 404"));

      const result = await tool.callback({
        workbookUrl: "sales-dashboard",
        viewName: "Dashboard1"
      });

      const value = result.unwrap();
      expect(value.isError).toBe(false);
      expect(value.content.every(c => c.type === "text")).toBe(true);
      const metadata = JSON.parse(textOf(value));
      expect(metadata.thumbnailUrl).toContain("/thumb/views/sales-dashboard/Dashboard1");
      expect(metadata.image.included).toBe(false);
      expect(metadata.image.error).toContain("404");
    });

    it("rejects a non-image response instead of returning corrupt image content", async () => {
      const { fetchImageBuffer } = await import("../../utils/imageProcessing.js");
      vi.mocked(fetchImageBuffer).mockResolvedValueOnce(Buffer.from("<html>not an image</html>"));

      const result = await tool.callback({
        workbookUrl: "sales-dashboard",
        viewName: "Dashboard1"
      });

      const value = result.unwrap();
      expect(value.content.some(c => c.type === "image")).toBe(false);
      expect(JSON.parse(textOf(value)).image.included).toBe(false);
    });

    it("re-encodes thumbnails that exceed MAX_IMAGE_BYTES", async () => {
      const { fetchImageBuffer } = await import("../../utils/imageProcessing.js");
      // Random noise compresses badly, so this PNG is large
      const width = 600, height = 400;
      const noise = Buffer.alloc(width * height * 3);
      for (let i = 0; i < noise.length; i++) noise[i] = Math.floor(Math.random() * 256);
      const bigPng = await sharp(noise, { raw: { width, height, channels: 3 } }).png().toBuffer();
      vi.mocked(fetchImageBuffer).mockResolvedValueOnce(bigPng);

      const limit = 60_000;
      expect(bigPng.length).toBeGreaterThan(limit);
      process.env.MAX_IMAGE_BYTES = String(limit);
      try {
        const result = await tool.callback({ workbookUrl: "noisy", viewName: "View" });
        const value = result.unwrap();
        const image = value.content[0] as { type: string; data: string; mimeType: string };
        expect(image.type).toBe("image");
        expect(image.mimeType).toBe("image/jpeg");
        expect(Buffer.from(image.data, "base64").length).toBeLessThanOrEqual(limit);
      } finally {
        delete process.env.MAX_IMAGE_BYTES;
      }
    });

    it("auto-resolves the view name before fetching the image", async () => {
      const { cachedGet } = await import("../../utils/cachedApiClient.js");
      const { fetchImageBuffer } = await import("../../utils/imageProcessing.js");
      vi.mocked(cachedGet).mockResolvedValueOnce({ defaultViewName: "The Age of Olympians" });

      const result = await tool.callback({ workbookUrl: "olympic_ages_17646104017530" });

      const metadata = JSON.parse(textOf(result.unwrap()));
      expect(metadata.viewName).toBe("TheAgeofOlympians");
      expect(metadata.viewNameAutoResolved).toBe(true);
      expect(fetchImageBuffer).toHaveBeenCalledWith(
        "https://public.tableau.com/thumb/views/olympic_ages/TheAgeofOlympians"
      );
    });
  });
});
