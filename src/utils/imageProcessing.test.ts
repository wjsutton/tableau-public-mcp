/**
 * Tests for in-memory image processing (resize, compress, fit to byte limit)
 *
 * Uses real sharp encoding on synthetic images; no network access.
 */

import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { processImageBuffer } from "./imageProcessing.js";

/** Random-noise PNG: compresses poorly, so useful for size-limit tests */
async function noisePng(width: number, height: number): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = Math.floor(Math.random() * 256);
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function solidPng(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 100, b: 50 } }
  }).png().toBuffer();
}

describe("processImageBuffer", () => {
  it("fits within max dimensions while preserving aspect ratio", async () => {
    const result = await processImageBuffer(await solidPng(1300, 1526), {
      maxWidth: 768, maxHeight: 768, quality: 85, format: "jpeg"
    });

    expect(result.height).toBe(768);
    expect(result.width).toBe(654);
    expect(result.originalWidth).toBe(1300);
    expect(result.originalHeight).toBe(1526);
    expect(result.wasResized).toBe(true);
    expect(result.mimeType).toBe("image/jpeg");
    expect(result.processedSize).toBe(result.buffer.length);

    const meta = await sharp(result.buffer).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(654);
  });

  it("never enlarges small images", async () => {
    const result = await processImageBuffer(await solidPng(300, 200), {
      maxWidth: 768, maxHeight: 768, format: "png"
    });

    expect(result.width).toBe(300);
    expect(result.height).toBe(200);
    expect(result.wasResized).toBe(false);
    expect(result.mimeType).toBe("image/png");
    expect(result.qualityUsed).toBeUndefined();
  });

  it.each([
    ["jpeg", "image/jpeg"],
    ["webp", "image/webp"],
    ["png", "image/png"]
  ] as const)("encodes %s output", async (format, mimeType) => {
    const result = await processImageBuffer(await solidPng(400, 300), { format });
    expect(result.mimeType).toBe(mimeType);
    expect((await sharp(result.buffer).metadata()).format).toBe(format);
  });

  it("does not change quality or size when already under maxBytes", async () => {
    const result = await processImageBuffer(await solidPng(800, 600), {
      maxWidth: 768, maxHeight: 768, quality: 85, format: "jpeg", maxBytes: 5_000_000
    });

    expect(result.reducedToFitSizeLimit).toBe(false);
    expect(result.qualityUsed).toBe(85);
  });

  it("lowers JPEG quality and then dimensions to fit maxBytes", async () => {
    const source = await noisePng(1200, 1200);
    const unlimited = await processImageBuffer(source, {
      maxWidth: 1200, maxHeight: 1200, quality: 90, format: "jpeg"
    });
    const limit = 100_000;
    expect(unlimited.processedSize).toBeGreaterThan(limit);

    const fitted = await processImageBuffer(source, {
      maxWidth: 1200, maxHeight: 1200, quality: 90, format: "jpeg", maxBytes: limit
    });

    expect(fitted.processedSize).toBeLessThanOrEqual(limit);
    expect(fitted.reducedToFitSizeLimit).toBe(true);
    expect(fitted.qualityUsed).toBeLessThan(90);
    // Aspect ratio is preserved even after scaling down
    expect(fitted.width).toBe(fitted.height);
    // Several mozjpeg encodes of a 1200x1200 noise image take ~5s, which is
    // right at vitest's default timeout and flakes on loaded/CI machines.
  }, 20_000);

  it("scales PNG dimensions down to fit maxBytes", async () => {
    const source = await noisePng(1000, 500);
    const limit = 200_000;
    expect(source.length).toBeGreaterThan(limit);

    const fitted = await processImageBuffer(source, {
      maxWidth: 1000, maxHeight: 1000, format: "png", maxBytes: limit
    });

    expect(fitted.processedSize).toBeLessThanOrEqual(limit);
    expect(fitted.reducedToFitSizeLimit).toBe(true);
    expect(fitted.wasResized).toBe(true);
    expect(fitted.width).toBeLessThan(1000);
    expect(Math.abs(fitted.width / fitted.height - 2)).toBeLessThan(0.02);
  });

  it("throws on data that is not an image", async () => {
    await expect(processImageBuffer(Buffer.from("<html>nope</html>"))).rejects.toThrow();
  });
});
