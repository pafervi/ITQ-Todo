import { describe, it, expect } from "vitest";
import imageHelper from "../imageHelper";

// 1x1 transparent PNG.
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

describe("imageHelper.fitSize", () => {
  it("keeps images that already fit", () => {
    expect(imageHelper.fitSize(800, 600, 1200)).toEqual({ width: 800, height: 600 });
  });

  it("scales the longest side down to the limit keeping the ratio", () => {
    expect(imageHelper.fitSize(2400, 1200, 1200)).toEqual({ width: 1200, height: 600 });
    expect(imageHelper.fitSize(1000, 3000, 1200)).toEqual({ width: 400, height: 1200 });
  });

  it("never upscales and never returns zero", () => {
    expect(imageHelper.fitSize(10, 10, 1200)).toEqual({ width: 10, height: 10 });
    expect(imageHelper.fitSize(0, 0, 1200)).toEqual({ width: 1, height: 1 });
    expect(imageHelper.fitSize(5000, 1, 1200).height).toBe(1);
  });

  it("defaults to the module limit", () => {
    expect(imageHelper.fitSize(imageHelper.MAX_EDGE * 2, imageHelper.MAX_EDGE).width).toBe(imageHelper.MAX_EDGE);
  });
});

describe("imageHelper data URLs", () => {
  it("accepts image data URLs and rejects anything else", () => {
    expect(imageHelper.isDataUrl(PNG)).toBe(true);
    expect(imageHelper.isDataUrl("data:image/svg+xml;base64,AAAA")).toBe(false);
    expect(imageHelper.isDataUrl("data:text/html;base64,AAAA")).toBe(false);
    expect(imageHelper.isDataUrl("https://example.com/a.png")).toBe(false);
    expect(imageHelper.isDataUrl("javascript:alert(1)")).toBe(false);
    expect(imageHelper.isDataUrl(null)).toBe(false);
  });

  it("estimates the decoded size", () => {
    expect(imageHelper.dataUrlBytes("data:image/png;base64,QUJD")).toBe(3);
    expect(imageHelper.dataUrlBytes("data:image/png;base64,QUI=")).toBe(2);
    expect(imageHelper.dataUrlBytes("nonsense")).toBe(0);
  });
});

describe("imageHelper.sanitizeImages", () => {
  it("returns an empty list for anything that is not an array", () => {
    expect(imageHelper.sanitizeImages(undefined)).toEqual([]);
    expect(imageHelper.sanitizeImages("x")).toEqual([]);
  });

  it("drops invalid and oversized items", () => {
    let big = "data:image/png;base64," + "A".repeat(Math.ceil(((imageHelper.MAX_DATA_URL_BYTES + 10) * 4) / 3));
    expect(imageHelper.sanitizeImages([PNG, "x", 5, big])).toEqual([PNG]);
  });

  it("caps the number of images per entry", () => {
    let many = new Array(imageHelper.MAX_IMAGES_PER_ENTRY + 4).fill(PNG);
    expect(imageHelper.sanitizeImages(many)).toHaveLength(imageHelper.MAX_IMAGES_PER_ENTRY);
  });
});
