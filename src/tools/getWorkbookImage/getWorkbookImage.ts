/**
 * Get Workbook Image Tool
 *
 * Fetches, resizes, and compresses a Tableau Public visualization image and
 * returns it inline as MCP image content, so the calling client (e.g. Claude)
 * receives the image directly in the tool result. Optionally also saves a copy
 * to disk.
 */

import { z } from "zod";
import * as fs from "fs/promises";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Ok } from "ts-results-es";
import { Tool } from "../tool.js";
import { createErrorResult, createImageResult, handleApiError } from "../../utils/errorHandling.js";
import { fetchAndProcessImage, InMemoryImage } from "../../utils/imageProcessing.js";
import { ensureTempSubdir, getImagePath, formatFileSize } from "../../utils/fileSystem.js";
import { booleanParam } from "../../utils/schemaHelpers.js";
import { getConfig } from "../../config.js";

/**
 * Parameter schema for getWorkbookImage tool
 */
const paramsSchema = z.object({
  workbookUrl: z.string()
    .min(1, "Workbook URL cannot be empty")
    .describe("Workbook repository URL - the workbookRepoUrl from API responses (e.g., 'SalesForecastDashboard_2')"),
  viewName: z.string()
    .min(1, "View name cannot be empty")
    .describe("Name of the specific view/sheet to capture (spaces and periods removed, e.g., 'Dashboard1')"),
  maxWidth: z.coerce.number()
    .int()
    .min(100)
    .max(2400)
    .optional()
    .default(768)
    .describe("Maximum width in pixels (default: 768, max: 2400) - maintains aspect ratio"),
  maxHeight: z.coerce.number()
    .int()
    .min(100)
    .max(2400)
    .optional()
    .default(768)
    .describe("Maximum height in pixels (default: 768, max: 2400) - maintains aspect ratio"),
  quality: z.coerce.number()
    .int()
    .min(10)
    .max(100)
    .optional()
    .default(85)
    .describe("JPEG/WebP compression quality 10-100 (default: 85 for text clarity)"),
  format: z.enum(["jpeg", "webp", "png"])
    .optional()
    .default("jpeg")
    .describe("Output image format (default: 'jpeg' for best compression)"),
  saveToFile: booleanParam()
    .optional()
    .default(false)
    .describe("Also save a copy of the image to disk and return its file path (default: false). " +
      "The image is always returned inline, so this is only needed if you want a file. " +
      "Files are written to TABLEAU_MCP_OUTPUT_DIR if set, otherwise the OS temp directory.")
});

type GetWorkbookImageParams = z.infer<typeof paramsSchema>;

/**
 * Factory function to create the getWorkbookImage tool
 *
 * Fetches a Tableau Public visualization image, resizes it to fit within the
 * requested dimensions (aspect ratio preserved), compresses it and returns it
 * as MCP `image` content alongside a JSON metadata block.
 *
 * Returning the image inline (rather than only a file path) means it works
 * even when the MCP server and the AI client do not share a filesystem, e.g.
 * when Claude runs in a sandbox/VM and cannot read the server's temp folder
 * (GitHub issue #8).
 *
 * If the encoded image would exceed MAX_IMAGE_BYTES (default ~750KB, ~1MB as
 * base64) it is re-compressed and scaled down until it fits.
 *
 * @param server - The MCP server instance
 * @returns Configured Tool instance
 *
 * @example
 * ```typescript
 * // Request
 * { "workbookUrl": "SalesForecastDashboard_2", "viewName": "Dashboard1" }
 *
 * // Response content
 * [
 *   { "type": "image", "mimeType": "image/jpeg", "data": "<base64>" },
 *   { "type": "text", "text": "{ \"success\": true, \"optimization\": { ... } }" }
 * ]
 * ```
 */
export function getWorkbookImageTool(server: Server): Tool<typeof paramsSchema.shape> {
  return new Tool({
    server,
    name: "get_workbook_image",
    description: "Fetches and optimizes a Tableau Public visualization image and returns it directly as an image " +
      "in the tool result, so it can be viewed and analyzed immediately with vision capabilities. " +
      "Scales down images larger than 768px (maintaining aspect ratio) and compresses to roughly 150-400KB, " +
      "preserving text detail important for dashboard analysis. Also returns metadata about size and compression. " +
      "Set saveToFile=true to additionally save a copy to disk. " +
      "Requires the workbook repository URL and view name. " +
      "View names should have spaces and periods removed (e.g., 'Dashboard 1' -> 'Dashboard1').",
    paramsSchema: paramsSchema.shape,
    annotations: {
      title: "Get Workbook Image"
    },

    callback: async (args: GetWorkbookImageParams): Promise<Ok<CallToolResult>> => {
      // Explicitly parse parameters to ensure type coercion and defaults
      const {
        workbookUrl,
        viewName,
        maxWidth,
        maxHeight,
        quality,
        format,
        saveToFile
      } = paramsSchema.parse(args);

      const config = getConfig();

      // Construct the Tableau Public image URL
      const imageUrl = `${config.baseURL}/views/${workbookUrl}/${viewName}.png?:display_static_image=y&:showVizHome=n`;

      try {
        console.error(`[get_workbook_image] Fetching and optimizing image for: ${workbookUrl}/${viewName}`);
        console.error(`[get_workbook_image] Options: max ${maxWidth}x${maxHeight}, quality=${quality}, format=${format}, maxBytes=${config.maxImageBytes}`);

        let image: InMemoryImage;
        try {
          image = await fetchAndProcessImage(imageUrl, {
            maxWidth,
            maxHeight,
            quality,
            format,
            maxBytes: config.maxImageBytes
          });
        } catch (fetchError) {
          if (fetchError instanceof Error) {
            if (fetchError.message.includes("404") || fetchError.message.includes("Not Found")) {
              return createErrorResult(
                "Image not found",
                {
                  workbookUrl,
                  viewName,
                  imageUrl,
                  suggestion: "Verify the workbookUrl and viewName are correct. View names should have spaces and periods removed."
                }
              );
            }
            if (fetchError.message.toLowerCase().includes("timeout")) {
              return createErrorResult(
                "Image fetch timed out",
                {
                  workbookUrl,
                  viewName,
                  suggestion: "The Tableau Public server may be slow. Try again later."
                }
              );
            }
          }
          throw fetchError;
        }

        console.error(`[get_workbook_image] Optimized: ${image.originalSize} -> ${image.processedSize} bytes, ${image.width}x${image.height}`);

        // Optionally persist a copy to disk. A failure here must not lose the
        // image we already have, so it is reported in the metadata instead.
        let savedFile: { filePath?: string; saveError?: string } | undefined;
        if (saveToFile) {
          const outputPath = getImagePath(workbookUrl, viewName, format);
          try {
            await ensureTempSubdir("images");
            await fs.writeFile(outputPath, image.buffer);
            savedFile = { filePath: outputPath };
            console.error(`[get_workbook_image] Saved copy to: ${outputPath}`);
          } catch (saveError) {
            const message = saveError instanceof Error ? saveError.message : String(saveError);
            savedFile = { saveError: `Could not save image to ${outputPath}: ${message}` };
            console.error(`[get_workbook_image] ${savedFile.saveError}`);
          }
        }

        const metadata = {
          success: true,
          workbookUrl,
          viewName,
          originalUrl: imageUrl,
          ...(savedFile ?? {}),
          optimization: {
            originalSize: image.originalSize,
            originalSizeFormatted: formatFileSize(image.originalSize),
            processedSize: image.processedSize,
            processedSizeFormatted: formatFileSize(image.processedSize),
            compressionRatio: Math.round(image.compressionRatio * 10) / 10,
            originalDimensions: `${image.originalWidth}x${image.originalHeight}`,
            finalDimensions: `${image.width}x${image.height}`,
            wasResized: image.wasResized,
            reducedToFitSizeLimit: image.reducedToFitSizeLimit,
            format: image.mimeType,
            quality: image.qualityUsed ?? null
          },
          retrievedAt: new Date().toISOString(),
          note: "The image is included in this tool result."
        };

        return createImageResult(image.buffer.toString("base64"), image.mimeType, metadata);

      } catch (error) {
        return handleApiError(error, `fetching and optimizing image for '${workbookUrl}/${viewName}'`);
      }
    }
  });
}
