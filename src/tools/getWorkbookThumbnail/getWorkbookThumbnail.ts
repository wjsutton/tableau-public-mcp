/**
 * Get Workbook Thumbnail Tool
 *
 * Retrieves a thumbnail for a Tableau Public workbook visualization: the image
 * inline (MCP image content, issue #8) plus its URL.
 */

import { z } from "zod";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Ok } from "ts-results-es";
import { Tool } from "../tool.js";
import { createImageResult, handleApiError } from "../../utils/errorHandling.js";
import { fetchAndOptimizeImage } from "../../utils/imageProcessing.js";
import { getConfig } from "../../config.js";
import { cachedGet } from "../../utils/cachedApiClient.js";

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
  useStaticPath: z.coerce.boolean()
    .optional()
    .default(false)
    .describe("Use alternative static image path format (default: false, uses thumb path)")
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
    description: "Returns the thumbnail image for a Tableau Public visualization directly in the tool result, plus its URL. " +
      "Requires the workbook repository URL. The view name is auto-resolved from the workbook's default view if not explicitly provided — this is the recommended usage, since view names frequently differ from workbook names. " +
      "If workbookName is not provided, the tool automatically removes trailing numeric suffixes (e.g., '_17646104017530') from workbookUrl. " +
      "Supports two URL formats: thumb path (default) and static path (4_3.png).",
    paramsSchema: paramsSchema.shape,
    annotations: {
      title: "Get Workbook Thumbnail"
    },

    callback: async (args: GetWorkbookThumbnailParams): Promise<Ok<CallToolResult>> => {
      const { workbookUrl, workbookName, useStaticPath = false } = args;
      let { viewName } = args;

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

        // Return the image itself, not just a URL the client may be unable to fetch
        const image = await fetchAndOptimizeImage(thumbnailUrl);

        return createImageResult(image.data, image.mimeType, result);

      } catch (error) {
        return handleApiError(error, `generating thumbnail URL for workbook '${workbookUrl}/${viewName}'`);
      }
    }
  });
}
