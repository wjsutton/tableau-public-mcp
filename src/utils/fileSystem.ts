/**
 * File system utilities for TWBX operations
 *
 * Provides helper functions for managing temporary directories,
 * file extraction, and file categorization for Tableau workbook files.
 */

import * as os from "os";
import * as path from "path";
import * as fs from "fs/promises";
import { getConfig } from "../config.js";

/**
 * Default base directory for Tableau Public MCP files (OS temp directory).
 * The directory actually used is {@link getTempBaseDir}, which honours the
 * TABLEAU_MCP_OUTPUT_DIR environment variable.
 */
export const TABLEAU_TEMP_DIR = path.join(os.tmpdir(), "tableau-public-mcp");

/**
 * Returns the base directory where tools write files.
 *
 * Defaults to {os temp dir}/tableau-public-mcp. Override with the
 * TABLEAU_MCP_OUTPUT_DIR environment variable so files land somewhere the
 * MCP client (e.g. Claude) can actually read.
 *
 * @returns Absolute path of the base output directory
 */
export function getTempBaseDir(): string {
  return getConfig().outputDir;
}

/**
 * Information about a file in the extracted TWBX
 */
export interface FileInfo {
  /** Relative path from extraction root */
  path: string;
  /** File size in bytes */
  size: number;
  /** File extension (lowercase, with dot) */
  extension: string;
  /** File category based on path and extension */
  category: FileCategory;
  /** Whether this is a directory */
  isDirectory: boolean;
}

/**
 * Categories for files found in TWBX archives
 */
export type FileCategory = "twb" | "data" | "image" | "other";

/**
 * Ensures the Tableau temp directory exists
 *
 * @returns Path to the temp directory
 */
export async function ensureTempDir(): Promise<string> {
  const baseDir = getTempBaseDir();
  await fs.mkdir(baseDir, { recursive: true });
  return baseDir;
}

/**
 * Ensures a subdirectory exists within the Tableau temp directory
 *
 * @param subdir - Subdirectory name
 * @returns Full path to the subdirectory
 */
export async function ensureTempSubdir(subdir: string): Promise<string> {
  const fullPath = path.join(getTempBaseDir(), subdir);
  await fs.mkdir(fullPath, { recursive: true });
  return fullPath;
}

/**
 * Generates a unique extraction directory path for a workbook
 *
 * @param workbookName - Name of the workbook
 * @returns Path for extraction directory
 */
export function getExtractionPath(workbookName: string): string {
  const timestamp = Date.now();
  const safeName = workbookName.replace(/[^a-zA-Z0-9_-]/g, "_");
  return path.join(getTempBaseDir(), "extracted", `${safeName}_${timestamp}`);
}

/**
 * Generates the download path for a TWBX file
 *
 * @param workbookName - Name of the workbook
 * @returns Path where the TWBX file should be saved
 */
export function getDownloadPath(workbookName: string): string {
  const safeName = workbookName.replace(/[^a-zA-Z0-9_-]/g, "_");
  return path.join(getTempBaseDir(), "downloads", `${safeName}.twbx`);
}

/**
 * Generates the file path for a saved workbook image
 *
 * @param workbookUrl - The workbook repository URL
 * @param viewName - The view name
 * @param format - Image format (jpeg, webp, png)
 * @returns Path where the image should be saved
 */
export function getImagePath(
  workbookUrl: string,
  viewName: string,
  format: "jpeg" | "webp" | "png"
): string {
  const timestamp = Date.now();
  const safeWorkbook = workbookUrl.replace(/[^a-zA-Z0-9_-]/g, "_");
  const safeView = viewName.replace(/[^a-zA-Z0-9_-]/g, "_");
  const extension = format === "jpeg" ? "jpg" : format;

  return path.join(
    getTempBaseDir(),
    "images",
    `${safeWorkbook}_${safeView}_${timestamp}.${extension}`
  );
}

/**
 * Categorizes a file based on its path and extension
 *
 * Categories:
 * - "twb": Tableau workbook XML files
 * - "data": Data extracts (.hyper, .tde, files in Data/ folder)
 * - "image": Image files (.png, .jpg, etc., or in Image/ folder)
 * - "other": Everything else
 *
 * @param filePath - Path to the file (can be relative or absolute)
 * @returns The file category
 */
export function categorizeFile(filePath: string): FileCategory {
  const ext = path.extname(filePath).toLowerCase();
  const normalizedPath = filePath.replace(/\\/g, "/").toLowerCase();

  // TWB files (main workbook XML)
  if (ext === ".twb") {
    return "twb";
  }

  // Data files - by extension or folder
  const dataExtensions = [".hyper", ".tde", ".csv", ".xlsx", ".xls", ".json"];
  if (dataExtensions.includes(ext) || normalizedPath.includes("/data/")) {
    return "data";
  }

  // Image files - by extension or folder
  const imageExtensions = [".png", ".jpg", ".jpeg", ".gif", ".svg", ".bmp", ".ico"];
  if (imageExtensions.includes(ext) || normalizedPath.includes("/image/")) {
    return "image";
  }

  return "other";
}

/**
 * Recursively lists all files in a directory with metadata
 *
 * @param dir - Directory to scan
 * @param baseDir - Base directory for relative path calculation (defaults to dir)
 * @returns Array of file information objects
 */
export async function listFilesRecursive(
  dir: string,
  baseDir?: string
): Promise<FileInfo[]> {
  const base = baseDir || dir;
  const results: FileInfo[] = [];

  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relativePath = path.relative(base, fullPath);

      if (entry.isDirectory()) {
        // Add directory entry
        results.push({
          path: relativePath,
          size: 0,
          extension: "",
          category: "other",
          isDirectory: true
        });

        // Recursively process subdirectory
        const subFiles = await listFilesRecursive(fullPath, base);
        results.push(...subFiles);
      } else {
        // Get file stats
        const stats = await fs.stat(fullPath);
        const ext = path.extname(entry.name).toLowerCase();

        results.push({
          path: relativePath,
          size: stats.size,
          extension: ext,
          category: categorizeFile(relativePath),
          isDirectory: false
        });
      }
    }
  } catch (error) {
    // If we can't read a directory, just skip it
    console.error(`[fileSystem] Error reading directory ${dir}:`, error);
  }

  return results;
}

/**
 * Formats a file size in bytes to a human-readable string
 *
 * @param bytes - File size in bytes
 * @returns Formatted string (e.g., "1.5 MB")
 */
export function formatFileSize(bytes: number): string {
  if (bytes === 0) return "0 B";

  const units = ["B", "KB", "MB", "GB"];
  const k = 1024;
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const size = bytes / Math.pow(k, i);

  return `${size.toFixed(i > 0 ? 1 : 0)} ${units[i]}`;
}

/**
 * Checks if a file exists and is readable
 *
 * @param filePath - Path to check
 * @returns True if file exists and is readable
 */
export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}
