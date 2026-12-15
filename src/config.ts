/**
 * Configuration management for Tableau Public MCP Server
 *
 * Provides centralized configuration with environment variable support
 * for customizing server behavior.
 */

import * as os from "os";
import * as path from "path";

export interface Config {
  /**
   * Maximum number of results to return from API calls
   * @default 1000
   */
  maxResultLimit: number;

  /**
   * Logging level for server operations
   * @default "info"
   */
  logLevel: "debug" | "info" | "warn" | "error";

  /**
   * Default timeout for API requests in milliseconds
   * @default 30000
   */
  apiTimeout: number;

  /**
   * Base URL for Tableau Public API
   * @default "https://public.tableau.com"
   */
  baseURL: string;

  /**
   * Enable/disable API response caching
   * @default true
   */
  cacheEnabled: boolean;

  /**
   * Maximum number of entries per cache
   * @default 1000
   */
  cacheMaxEntries: number;

  /**
   * Default cache TTL in milliseconds
   * @default 300000 (5 minutes)
   */
  cacheDefaultTTL: number;

  /**
   * Maximum concurrent API requests for parallel pagination
   * @default 3
   */
  maxConcurrency: number;

  /**
   * Delay between batch requests in milliseconds (rate limiting)
   * @default 100
   */
  batchDelayMs: number;

  /**
   * Directory where files written by tools (saved images, downloaded .twbx
   * files, extracted workbooks) are stored. Set TABLEAU_MCP_OUTPUT_DIR to a
   * folder your MCP client / Claude can read (e.g. a shared or mounted
   * workspace folder) when the default OS temp directory is not accessible.
   * @default "{os temp dir}/tableau-public-mcp"
   */
  outputDir: string;

  /**
   * Maximum encoded size in bytes for images returned inline by image tools.
   * Images larger than this are re-compressed / scaled down to fit.
   * @default 750000 (~1MB once base64 encoded)
   */
  maxImageBytes: number;
}

/**
 * Retrieves the current configuration from environment variables
 * with sensible defaults for all values.
 *
 * @returns {Config} The application configuration
 *
 * @example
 * ```typescript
 * const config = getConfig();
 * console.log(`Max results: ${config.maxResultLimit}`);
 * ```
 */
export function getConfig(): Config {
  return {
    maxResultLimit: parseInt(process.env.MAX_RESULT_LIMIT || "1000", 10),
    logLevel: (process.env.LOG_LEVEL || "info") as Config["logLevel"],
    apiTimeout: parseInt(process.env.API_TIMEOUT || "30000", 10),
    baseURL: process.env.TABLEAU_PUBLIC_BASE_URL || "https://public.tableau.com",
    // Cache settings
    cacheEnabled: process.env.CACHE_ENABLED !== "false",
    cacheMaxEntries: parseInt(process.env.CACHE_MAX_ENTRIES || "1000", 10),
    cacheDefaultTTL: parseInt(process.env.CACHE_DEFAULT_TTL || "300000", 10),
    // Pagination settings
    maxConcurrency: parseInt(process.env.MAX_CONCURRENCY || "3", 10),
    batchDelayMs: parseInt(process.env.BATCH_DELAY_MS || "100", 10),
    // File output / image settings
    outputDir: process.env.TABLEAU_MCP_OUTPUT_DIR
      ? path.resolve(process.env.TABLEAU_MCP_OUTPUT_DIR)
      : path.join(os.tmpdir(), "tableau-public-mcp"),
    maxImageBytes: parsePositiveInt(process.env.MAX_IMAGE_BYTES, 750_000),
  };
}

/**
 * Parses a positive integer from an environment variable value,
 * falling back to the default when unset or invalid.
 */
function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = parseInt(value || "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
