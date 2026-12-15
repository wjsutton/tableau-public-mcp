/**
 * Get Workbook Thumbnail Tool
 *
 * Retrieves a thumbnail for a Tableau Public workbook visualization. Returns the
 * thumbnail URL and, by default, the thumbnail image itself inline as MCP image
 * content so the client can see it without needing filesystem or web access.
 */

import { z } from "zod";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Ok } from "ts-results-es";
import { Tool } from "../tool.js";
import { createSuccessResult, createImageResult, handleApiError } from "../../utils/errorHandling.js";
import { getConfig } from "../../config.js";
import { cachedGet } from "../../utils/cachedApiClient.js";
import { fetchImageBuffer, processImageBuffer } from "../../utils/imageProcessing.js";
import { booleanParam } from "../../utils/schemaHelpers.js";
import sharp from "sharp";

/**
 * Parameter schema for getWorkbookThumbnail tool
 */
const paramsSchema = z.object({
  workbookUrl: z.string()
    .min(1, "Workbook URL cannot be empty")
    .describe("Workbook repository URL - the workbookRepoUrl from API responses (e.g., 'SalesForecastDashboard_17646104017530')"),
  viewName: z.string()
    .min(1, "View name cannot be empty")
    .optional()
    .describe("Name of the specific view/sheet. If omitted, auto-resolved from the workbook's default view. When provided, spaces and periods should be removed (e.g., 'Dashboard1')."),
  workbookName: z.string()
    .optional()
    .describe("Canonical workbook name (without numeric suffix). If not provided, will attempt to derive from workbookUrl by removing trailing _digits. Example: For 'olympic_ages_17646104017530', use 'olympic_ages'."),
  useStaticPath: booleanParam()
    .optional()
    .default(false)
    .describe("Use alternative static image path format (default: false, uses thumb path)"),
  includeImage: booleanParam()
    .optional()
    .default(true)
    .describe("Fetch the thumbnail and include it in the result as an image (default: true). " +
      "Set to false to only return the thumbnail URL.")
});

type GetWorkbookThumbnailParams = z.infer<typeof paramsSchema>;

/**
 * Factory function to create the getWorkbookThumbnail tool
 *
 * This tool generates URLs to retrieve thumbnail images of Tableau Public visualizations.
 * Thumbnails are smaller, preview-sized images suitable for lists and galleries.
 *
 * Two URL formats are available:
 * 1. Thumb path (default): `/thumb/views/{canonicalName}/{viewName}`
 * 2. Static path: `/static/images/{firstTwoLetters}/{canonicalName}/{viewName}/4_3.png`
 *
 * The canonical workbook name is derived by removing numeric suffixes (e.g., _17646104017530)
 * from the workbookRepoUrl returned by API responses.
 *
 * Important notes:
 * - The viewName is auto-resolved from the workbook's default view if not provided (recommended)
 * - View names frequently differ from workbook names, so auto-resolution is preferred
 * - The workbookName parameter can override automatic derivation
 *
 * @param server - The MCP server instance
 * @returns Configured Tool instance
 *
 * @example
 * ```typescript
 * // Recommended: Let viewName be auto-resolved
 * {
 *   "workbookUrl": "DjokovicNadalrivalry"
 * }
 * // Auto-resolves viewName to "Rivalry" from workbook metadata
 *
 * // With explicit viewName (if you already know it)
 * {
 *   "workbookUrl": "olympic_ages_17646104017530",
 *   "viewName": "TheAgeofOlympians"
 * }
 * ```
 */
export function getWorkbookThumbnailTool(server: Server): Tool<typeof paramsSchema.shape> {
  return new Tool({
    server,
    name: "get_workbook_thumbnail",
    description: "Gets the thumbnail for a Tableau Public visualization: returns the thumbnail image directly in the tool result " +
      "(so it can be viewed immediately) together with its URL. Set includeImage=false to only get the URL. " +
      "Requires the workbook repository URL. The view name is auto-resolved from the workbook's default view if not explicitly provided — this is the recommended usage, since view names frequently differ from workbook names. " +
      "If workbookName is not provided, the tool automatically removes trailing numeric suffixes (e.g., '_17646104017530') from workbookUrl. " +
      "Supports two URL formats: thumb path (default) and static path (4_3.png).",
    paramsSchema: paramsSchema.shape,
    annotations: {
      title: "Get Workbook Thumbnail"
    },

    callback: async (args: GetWorkbookThumbnailParams): Promise<Ok<CallToolResult>> => {
      const parsed = paramsSchema.parse(args);
      const { workbookUrl, workbookName, useStaticPath, includeImage } = parsed;
      let { viewName } = parsed;

      try {
        // Auto-resolve viewName if not provided
        if (!viewName) {
          console.error(`[get_workbook_thumbnail] viewName not provided, fetching from workbook details...`);
          const details = await cachedGet(`/profile/api/single_workbook/${workbookUrl}`) as {
            defaultViewName?: string;
            defaultViewRepoUrl?: string;
          };

          // Try defaultViewName first, fall back to defaultViewRepoUrl
          const resolvedViewName = details.defaultViewName || details.defaultViewRepoUrl;

          if (!resolvedViewName) {
            throw new Error(
              `Could not resolve default view for "${workbookUrl}". Provide viewName explicitly.`
            );
          }

          // Strip spaces, periods, and special characters per Tableau thumbnail API requirements
          viewName = resolvedViewName.replace(/[\s.\[\]'&#?!:,()]/g, '');
          console.error(`[get_workbook_thumbnail] Auto-resolved viewName: ${resolvedViewName} → ${viewName}`);
        }

        console.error(`[get_workbook_thumbnail] Generating thumbnail URL for: ${workbookUrl}/${viewName} (static=${useStaticPath})`);

        const config = getConfig();

        // Derive canonical workbook name by removing numeric suffix (e.g., _17646104017530)
        const canonicalName = workbookName || workbookUrl.replace(/_\d{10,}$/, '');

        let thumbnailUrl: string;

        if (useStaticPath) {
          // Extract first two letters from canonical name for static path
          const firstTwoLetters = canonicalName.substring(0, 2);
          thumbnailUrl = `${config.baseURL}/static/images/${firstTwoLetters}/${canonicalName}/${viewName}/4_3.png`;
        } else {
          // Default thumb path - also use canonical name
          thumbnailUrl = `${config.baseURL}/thumb/views/${canonicalName}/${viewName}`;
        }

        const result = {
          thumbnailUrl,
          workbookUrl,
          canonicalWorkbookName: canonicalName,
          viewName,
          viewNameAutoResolved: !args.viewName,
          pathType: useStaticPath ? "static" : "thumb",
          description: "Thumbnail-sized preview image of the visualization",
          usage: "This URL can be used in <img> tags for preview galleries and workbook lists",
          note: canonicalName !== workbookUrl
            ? `Derived canonical name '${canonicalName}' from workbookUrl by removing numeric suffix`
            : "Using workbookUrl as canonical name (no numeric suffix detected)"
        };

        console.error(`[get_workbook_thumbnail] Generated thumbnail URL successfully`);

        if (!includeImage) {
          return createSuccessResult(result);
        }

        // Fetch the thumbnail and return it inline. If that fails, still
        // return the URL (it remains useful) and explain why there is no image.
        try {
          const thumbnail = await fetchThumbnailImage(thumbnailUrl, config.maxImageBytes);
          console.error(`[get_workbook_thumbnail] Fetched thumbnail: ${thumbnail.width}x${thumbnail.height}, ${thumbnail.size} bytes`);
          return createImageResult(thumbnail.base64, thumbnail.mimeType, {
            ...result,
            image: {
              included: true,
              mimeType: thumbnail.mimeType,
              dimensions: `${thumbnail.width}x${thumbnail.height}`,
              sizeBytes: thumbnail.size
            }
          });
        } catch (imageError) {
          const message = imageError instanceof Error ? imageError.message : String(imageError);
          console.error(`[get_workbook_thumbnail] Could not fetch thumbnail image: ${message}`);
          return createSuccessResult({
            ...result,
            image: {
              included: false,
              error: `Could not fetch thumbnail image: ${message}`,
              suggestion: "Check the viewName / workbookName, try useStaticPath=true, or use get_workbook_image for a full-size image."
            }
          });
        }

      } catch (error) {
        return handleApiError(error, `generating thumbnail URL for workbook '${workbookUrl}/${viewName}'`);
      }
    }
  });
}

/**
 * Fetches a thumbnail and prepares it for inline MCP image content.
 *
 * Thumbnails are small, so they are passed through unchanged when within the
 * size limit; otherwise they are re-encoded as JPEG to fit.
 *
 * @param url - Thumbnail URL
 * @param maxBytes - Maximum encoded size in bytes
 * @returns Base64 data, MIME type, dimensions and size
 * @throws If the URL cannot be fetched or does not return a valid image
 */
async function fetchThumbnailImage(
  url: string,
  maxBytes: number
): Promise<{ base64: string; mimeType: string; width: number; height: number; size: number }> {
  const buffer = await fetchImageBuffer(url);

  // Validates that the response really is an image (throws otherwise)
  const metadata = await sharp(buffer).metadata();
  const mimeByFormat: Record<string, string> = {
    png: "image/png",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif"
  };
  const mimeType = metadata.format ? mimeByFormat[metadata.format] : undefined;

  if (mimeType && buffer.length <= maxBytes) {
    return {
      base64: buffer.toString("base64"),
      mimeType,
      width: metadata.width || 0,
      height: metadata.height || 0,
      size: buffer.length
    };
  }

  const processed = await processImageBuffer(buffer, {
    maxWidth: metadata.width || 800,
    maxHeight: metadata.height || 800,
    quality: 85,
    format: "jpeg",
    maxBytes
  });
  return {
    base64: processed.buffer.toString("base64"),
    mimeType: processed.mimeType,
    width: processed.width,
    height: processed.height,
    size: processed.processedSize
  };
}
