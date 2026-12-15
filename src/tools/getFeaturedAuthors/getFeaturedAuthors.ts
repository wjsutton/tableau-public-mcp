/**
 * Get Featured Authors Tool
 *
 * Retrieves the list of featured authors on Tableau Public.
 */

import { z } from "zod";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Ok } from "ts-results-es";
import { Tool } from "../tool.js";
import { cachedGet } from "../../utils/cachedApiClient.js";
import { createSuccessResult, handleApiError } from "../../utils/errorHandling.js";

/**
 * Author channel IDs served by /public/apis/bff/discover/v3/authors/{channelId}.
 * The live list is at /public/apis/bff/discover/v2/featured_channels.
 */
export const FEATURED_AUTHOR_GROUPS = [
  "hall-of-fame-visionaries",
  "tableau-visionaries",
  "tableau-ambassadors-north-america",
  "tableau-ambassadors-asia-pacific",
  "featured-authors"
] as const;

export type FeaturedAuthorGroup = typeof FEATURED_AUTHOR_GROUPS[number];

/** Builds the endpoint for an author channel */
export function featuredAuthorsEndpoint(group: FeaturedAuthorGroup): string {
  return `/public/apis/bff/discover/v3/authors/${group}`;
}

/**
 * Parameter schema for getFeaturedAuthors tool
 *
 * Supports Tableau Public's community author channels with pagination.
 */
const paramsSchema = z.object({
  group: z.enum(FEATURED_AUTHOR_GROUPS)
    .optional()
    .describe("Community group to retrieve authors from: " +
      "'hall-of-fame-visionaries' (Hall of Fame Visionaries), " +
      "'tableau-visionaries' (Tableau Visionaries, default), " +
      "'tableau-ambassadors-north-america' (Tableau Ambassadors North America), " +
      "'tableau-ambassadors-asia-pacific' (Tableau Ambassadors Asia Pacific), " +
      "'featured-authors' (Featured Authors). " +
      "Default: 'tableau-visionaries'"),

  startIndex: z.coerce.number()
    .int()
    .min(0)
    .optional()
    .describe("Starting index for pagination (default: 0)"),

  limit: z.preprocess(
    (val) => val === undefined ? undefined : Number(val),
    z.union([z.literal(1), z.literal(12)]).optional()
  )
    .describe("Number of results to return: must be 1 or 12 (default: 12)")
});

type GetFeaturedAuthorsParams = z.infer<typeof paramsSchema>;

/**
 * Factory function to create the getFeaturedAuthors tool
 *
 * This tool fetches authors from Tableau Public community groups.
 * Supported groups:
 * - Hall of Fame Visionaries (past visionaries)
 * - Tableau Visionaries (current visionaries, default)
 * - Tableau Ambassadors North America
 * - Tableau Ambassadors Asia Pacific
 * - Featured Authors
 *
 * Returns author information including:
 * - Profile names and usernames
 * - Biographies and descriptions
 * - Specialties and focus areas
 * - Social links
 *
 * Pagination is supported for all endpoints (max 12 per request).
 * Useful for discovering influential creators and quality content sources.
 *
 * @param server - The MCP server instance
 * @returns Configured Tool instance
 *
 * @example
 * ```typescript
 * // Get default group (tableau-visionaries)
 * {}
 *
 * // Get hall of fame visionaries with pagination
 * { group: "hall-of-fame-visionaries", startIndex: 0, limit: 12 }
 *
 * // Get ambassadors
 * { group: "tableau-ambassadors-north-america" }
 * ```
 */
export function getFeaturedAuthorsTool(server: Server): Tool<typeof paramsSchema.shape> {
  return new Tool({
    server,
    name: "get_featured_authors",
    description: "Retrieves authors from Tableau Public community groups. " +
      "Supports Hall of Fame Visionaries, Tableau Visionaries (default), " +
      "Tableau Ambassadors (North America, Asia Pacific), and Featured Authors. Returns profiles, biographies, specialties, " +
      "and social links. Pagination supported for all groups (max 12 per request). " +
      "Useful for discovering influential creators, learning from top community members, " +
      "and finding quality content sources.",
    paramsSchema: paramsSchema.shape,
    annotations: {
      title: "Get Featured Authors"
    },

    callback: async (args: GetFeaturedAuthorsParams): Promise<Ok<CallToolResult>> => {
      const { group = "tableau-visionaries", startIndex = 0, limit = 12 } = args;

      try {
        console.error(`[get_featured_authors] Fetching authors from ${group}`);

        // All groups share the v3 author-channel endpoint used by the web app
        // (verified 2026-11; the old v2 ambassadors path returns 404).
        const endpoint = featuredAuthorsEndpoint(group);

        // All endpoints support pagination
        const data = await cachedGet<unknown>(
          endpoint,
          { startIndex, limit }
        );

        // Handle different response structures
        let authorCount = 0;
        if (Array.isArray(data)) {
          authorCount = data.length;
        } else if (data && typeof data === 'object') {
          const dataObj = data as any;
          // Check for various possible property names
          if (dataObj.authors && Array.isArray(dataObj.authors)) {
            authorCount = dataObj.authors.length;
          } else if (dataObj.contents && Array.isArray(dataObj.contents)) {
            authorCount = dataObj.contents.length;
          } else {
            // Log the actual response structure for debugging
            console.error(`[get_featured_authors] Unexpected response structure for ${group}:`, Object.keys(dataObj));
          }
        }

        console.error(`[get_featured_authors] Retrieved ${authorCount} authors from ${group}`);

        return createSuccessResult(data);

      } catch (error) {
        return handleApiError(error, `fetching authors from ${group}`);
      }
    }
  });
}
