/**
 * Image Processing Utilities
 *
 * Provides functions for fetching, resizing, and compressing images
 * to optimize them for MCP tool responses.
 */

import sharp from "sharp";
import axios from "axios";
import * as fs from "fs/promises";

/**
 * Result of processing an image
 */
export interface ProcessedImage {
  /** Base64-encoded image data */
  data: string;
  /** MIME type of the processed image */
  mimeType: string;
  /** Original image size in bytes */
  originalSize: number;
  /** Processed image size in bytes */
  processedSize: number;
  /** Width of processed image */
  width: number;
  /** Height of processed image */
  height: number;
  /** Estimated token count for base64 data */
  estimatedTokens: number;
  /** Compression ratio achieved */
  compressionRatio: number;
}

/**
 * Result of processing and saving an image to disk
 */
export interface SavedImage {
  /** Absolute path to the saved file */
  filePath: string;
  /** MIME type of the saved image */
  mimeType: string;
  /** Original image size in bytes */
  originalSize: number;
  /** Processed image size in bytes */
  processedSize: number;
  /** Width of processed image */
  width: number;
  /** Height of processed image */
  height: number;
  /** Original width before processing */
  originalWidth: number;
  /** Original height before processing */
  originalHeight: number;
  /** Compression ratio achieved */
  compressionRatio: number;
  /** Whether image was resized (vs just compressed) */
  wasResized: boolean;
}

/**
 * Options for image optimization
 */
export interface ImageOptimizationOptions {
  /** Maximum width in pixels (default: 800) */
  maxWidth?: number;
  /** Maximum height in pixels (default: 600) */
  maxHeight?: number;
  /** JPEG/WebP quality 1-100 (default: 80) */
  quality?: number;
  /** Output format (default: 'jpeg') */
  format?: "jpeg" | "webp" | "png";
}

const DEFAULT_OPTIONS: Required<ImageOptimizationOptions> = {
  maxWidth: 800,
  maxHeight: 600,
  quality: 80,
  format: "jpeg",
};

/**
 * Default ceiling for the encoded (processed) image size in bytes.
 *
 * Images returned inline as MCP image content are base64 encoded (~33%
 * overhead). ~750KB raw keeps the encoded payload under ~1MB, which is the
 * tool-result size limit applied by common MCP clients such as Claude Desktop.
 */
export const DEFAULT_MAX_IMAGE_BYTES = 750_000;

/** Lowest JPEG/WebP quality used when shrinking an image to fit the byte limit */
const MIN_FIT_QUALITY = 40;

/** Smallest dimension (px) the byte-limit fitting will scale down to */
const MIN_FIT_DIMENSION = 200;

/**
 * An image that has been fetched, resized and compressed, held in memory
 */
export interface InMemoryImage {
  /** Encoded image bytes */
  buffer: Buffer;
  /** MIME type of the encoded image */
  mimeType: string;
  /** Output format actually used */
  format: "jpeg" | "webp" | "png";
  /** Size of the source image in bytes */
  originalSize: number;
  /** Size of the encoded image in bytes */
  processedSize: number;
  /** Width of the encoded image */
  width: number;
  /** Height of the encoded image */
  height: number;
  /** Width of the source image */
  originalWidth: number;
  /** Height of the source image */
  originalHeight: number;
  /** originalSize / processedSize */
  compressionRatio: number;
  /** Whether the image dimensions were reduced */
  wasResized: boolean;
  /** Quality used for the final encode (undefined for PNG) */
  qualityUsed?: number;
  /** Whether quality/dimensions were reduced further to meet maxBytes */
  reducedToFitSizeLimit: boolean;
}

/**
 * Options for {@link processImageBuffer} / {@link fetchAndProcessImage}
 */
export interface ProcessImageOptions extends ImageOptimizationOptions {
  /**
   * Maximum encoded size in bytes. If the first encode is larger, quality is
   * stepped down (JPEG/WebP) and then dimensions are scaled down until it fits.
   * Omit or set to 0 to disable.
   */
  maxBytes?: number;
}

/**
 * Downloads an image as raw bytes
 *
 * @param imageUrl - URL of the image to fetch
 * @param timeoutMs - Request timeout in milliseconds
 * @returns Image bytes
 */
export async function fetchImageBuffer(imageUrl: string, timeoutMs = 30000): Promise<Buffer> {
  const response = await axios.get(imageUrl, {
    responseType: "arraybuffer",
    timeout: timeoutMs,
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });
  return Buffer.from(response.data);
}

async function encode(
  source: Buffer,
  width: number,
  height: number,
  format: "jpeg" | "webp" | "png",
  quality: number
): Promise<{ buffer: Buffer; mimeType: string }> {
  const instance = sharp(source).resize(width, height, {
    fit: "inside",
    withoutEnlargement: true,
  });

  switch (format) {
    case "webp":
      return { buffer: await instance.webp({ quality }).toBuffer(), mimeType: "image/webp" };
    case "png":
      return { buffer: await instance.png({ compressionLevel: 9 }).toBuffer(), mimeType: "image/png" };
    case "jpeg":
    default:
      return { buffer: await instance.jpeg({ quality, mozjpeg: true }).toBuffer(), mimeType: "image/jpeg" };
  }
}

/**
 * Resizes and compresses an image held in memory
 *
 * Fits the image inside maxWidth x maxHeight (aspect ratio preserved, never
 * enlarged), encodes it in the requested format, and, if `maxBytes` is set,
 * progressively lowers quality and then dimensions until the result fits.
 *
 * @param source - Source image bytes
 * @param options - Processing options
 * @returns Encoded image and metadata
 */
export async function processImageBuffer(
  source: Buffer,
  options?: ProcessImageOptions
): Promise<InMemoryImage> {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const maxBytes = options?.maxBytes ?? 0;

  const originalMetadata = await sharp(source).metadata();
  const originalWidth = originalMetadata.width || 0;
  const originalHeight = originalMetadata.height || 0;

  let width = opts.maxWidth;
  let height = opts.maxHeight;
  let quality = opts.quality;
  let reducedToFitSizeLimit = false;

  let encoded = await encode(source, width, height, opts.format, quality);

  if (maxBytes > 0) {
    // Step 1: lower quality (lossy formats only)
    while (
      encoded.buffer.length > maxBytes &&
      opts.format !== "png" &&
      quality > MIN_FIT_QUALITY
    ) {
      quality = Math.max(MIN_FIT_QUALITY, quality - 15);
      encoded = await encode(source, width, height, opts.format, quality);
      reducedToFitSizeLimit = true;
    }

    // Step 2: scale dimensions down
    while (
      encoded.buffer.length > maxBytes &&
      Math.max(width, height) > MIN_FIT_DIMENSION
    ) {
      // Start from the size actually produced so each step really shrinks
      const meta = await sharp(encoded.buffer).metadata();
      width = Math.max(MIN_FIT_DIMENSION, Math.floor((meta.width || width) * 0.8));
      height = Math.max(MIN_FIT_DIMENSION, Math.floor((meta.height || height) * 0.8));
      encoded = await encode(source, width, height, opts.format, quality);
      reducedToFitSizeLimit = true;
    }
  }

  const processedMetadata = await sharp(encoded.buffer).metadata();
  const finalWidth = processedMetadata.width || width;
  const finalHeight = processedMetadata.height || height;

  return {
    buffer: encoded.buffer,
    mimeType: encoded.mimeType,
    format: opts.format,
    originalSize: source.length,
    processedSize: encoded.buffer.length,
    width: finalWidth,
    height: finalHeight,
    originalWidth,
    originalHeight,
    compressionRatio: source.length / encoded.buffer.length,
    wasResized: finalWidth < originalWidth || finalHeight < originalHeight,
    qualityUsed: opts.format === "png" ? undefined : quality,
    reducedToFitSizeLimit,
  };
}

/**
 * Fetches an image from a URL and resizes/compresses it in memory
 *
 * @param imageUrl - URL of the image to fetch
 * @param options - Processing options
 * @returns Encoded image and metadata
 */
export async function fetchAndProcessImage(
  imageUrl: string,
  options?: ProcessImageOptions
): Promise<InMemoryImage> {
  const source = await fetchImageBuffer(imageUrl);
  return processImageBuffer(source, options);
}

/**
 * Fetches an image from a URL and optimizes it for MCP responses
 *
 * Resizes the image to fit within maxWidth/maxHeight while maintaining
 * aspect ratio, then compresses it to the specified format and quality.
 *
 * @param imageUrl - URL of the image to fetch
 * @param options - Optimization options
 * @returns Processed image with base64 data and metadata
 *
 * @example
 * ```typescript
 * const result = await fetchAndOptimizeImage(
 *   "https://public.tableau.com/views/...",
 *   { maxWidth: 800, maxHeight: 600, quality: 80 }
 * );
 * console.log(`Compressed from ${result.originalSize} to ${result.processedSize}`);
 * ```
 */
export async function fetchAndOptimizeImage(
  imageUrl: string,
  options?: ImageOptimizationOptions
): Promise<ProcessedImage> {
  const opts = { ...DEFAULT_OPTIONS, ...options };

  // Fetch the image
  const response = await axios.get(imageUrl, {
    responseType: "arraybuffer",
    timeout: 30000,
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });

  const originalBuffer = Buffer.from(response.data);
  const originalSize = originalBuffer.length;

  // Process with Sharp
  let sharpInstance = sharp(originalBuffer);

  // Resize to fit within bounds while maintaining aspect ratio
  sharpInstance = sharpInstance.resize(opts.maxWidth, opts.maxHeight, {
    fit: "inside",
    withoutEnlargement: true,
  });

  // Apply format-specific compression
  let processedBuffer: Buffer;
  let mimeType: string;

  switch (opts.format) {
    case "webp":
      processedBuffer = await sharpInstance.webp({ quality: opts.quality }).toBuffer();
      mimeType = "image/webp";
      break;
    case "png":
      processedBuffer = await sharpInstance.png({ compressionLevel: 9 }).toBuffer();
      mimeType = "image/png";
      break;
    case "jpeg":
    default:
      processedBuffer = await sharpInstance.jpeg({ quality: opts.quality, mozjpeg: true }).toBuffer();
      mimeType = "image/jpeg";
      break;
  }

  // Get processed dimensions
  const processedMetadata = await sharp(processedBuffer).metadata();
  const processedSize = processedBuffer.length;

  // Calculate estimated tokens (base64 adds ~33% overhead, ~4 chars per token)
  const base64Size = Math.ceil(processedSize * 1.33);
  const estimatedTokens = Math.ceil(base64Size / 4);

  // Convert to base64
  const base64Data = processedBuffer.toString("base64");

  return {
    data: base64Data,
    mimeType,
    originalSize,
    processedSize,
    width: processedMetadata.width || opts.maxWidth,
    height: processedMetadata.height || opts.maxHeight,
    estimatedTokens,
    compressionRatio: originalSize / processedSize,
  };
}

/**
 * Fetches an image, optimizes it, and saves it to the filesystem
 *
 * Similar to fetchAndOptimizeImage but saves to disk instead of returning base64.
 * More efficient for large images and integrates with file-based workflows.
 *
 * @param imageUrl - URL of the image to fetch
 * @param outputPath - Absolute path where the image should be saved
 * @param options - Optimization options
 * @returns Saved image metadata including file path and compression stats
 *
 * @example
 * ```typescript
 * const result = await fetchResizeAndSave(
 *   "https://public.tableau.com/views/...",
 *   "/tmp/tableau-public-mcp/images/viz_123.jpeg",
 *   { maxWidth: 768, maxHeight: 768, quality: 85, format: "jpeg" }
 * );
 * console.log(`Saved to ${result.filePath}`);
 * ```
 */
export async function fetchResizeAndSave(
  imageUrl: string,
  outputPath: string,
  options?: ProcessImageOptions
): Promise<SavedImage> {
  const image = await fetchAndProcessImage(imageUrl, options);
  await fs.writeFile(outputPath, image.buffer);

  return {
    filePath: outputPath,
    mimeType: image.mimeType,
    originalSize: image.originalSize,
    processedSize: image.processedSize,
    width: image.width,
    height: image.height,
    originalWidth: image.originalWidth,
    originalHeight: image.originalHeight,
    compressionRatio: image.compressionRatio,
    wasResized: image.wasResized,
  };
}

/**
 * Checks if an image size is within MCP token limits
 *
 * @param sizeBytes - Image size in bytes
 * @param tokenLimit - Token limit (default: 25000)
 * @returns Whether the image fits within the limit
 */
export function isWithinTokenLimit(sizeBytes: number, tokenLimit = 25000): boolean {
  const base64Size = Math.ceil(sizeBytes * 1.33);
  const estimatedTokens = Math.ceil(base64Size / 4);
  return estimatedTokens <= tokenLimit;
}

/**
 * Calculates the optimal quality setting to fit within a token limit
 *
 * @param originalSize - Original image size in bytes
 * @param targetTokens - Target token count (default: 20000)
 * @returns Suggested quality setting (10-100)
 */
export function suggestQualityForTokenLimit(
  originalSize: number,
  targetTokens = 20000
): number {
  // Target bytes = targetTokens * 4 / 1.33 (reverse of token calculation)
  const targetBytes = Math.floor((targetTokens * 4) / 1.33);

  // Rough estimate: quality scales somewhat linearly with file size
  // for JPEG compression in the 50-90 range
  const compressionNeeded = originalSize / targetBytes;

  if (compressionNeeded <= 1) return 90;
  if (compressionNeeded <= 2) return 80;
  if (compressionNeeded <= 4) return 60;
  if (compressionNeeded <= 8) return 40;
  return 20;
}
