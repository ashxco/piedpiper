import { deflateSync } from "node:zlib";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fitImageAttachmentSize,
  fitImageForAttachment,
  IMAGE_ATTACHMENT_MAX_EDGE,
  MAX_COMPRESSIBLE_SOURCE_BYTES,
  readDecodeDimensions,
  readImageColorSpace,
  readImageDimensions,
  resetWebpEncodeSupportForTests,
} from "./imageCompression";

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function jpegHeader(width: number, height: number): Uint8Array {
  // SOI, an APP0 segment to skip, then SOF0 with height before width.
  const bytes = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0, 0, 0, 0, 0x03,
  ]);
  const view = new DataView(bytes.buffer);
  view.setUint16(13, height);
  view.setUint16(15, width);
  return bytes;
}

function imageFile(header: Uint8Array, sizeBytes: number, type: string, name = "shot.png"): File {
  const bytes = new Uint8Array(Math.max(sizeBytes, header.length)).fill(7);
  bytes.set(header);
  return new File([bytes], name, { type });
}

/**
 * Node has no canvas, so the bitmap and encoder are stubbed. The encoded size follows
 * `sizeFor(quality, width)`, the way a real encoder shrinks with quality and resolution.
 */
function stubCanvas(options: {
  bitmap: { width: number; height: number };
  sizeFor: (quality: number, width: number) => number;
  supportsWebp?: boolean;
}) {
  const close = vi.fn();
  const encodes: Array<{ type: string; quality: number; width: number }> = [];
  const colorSpaces: Array<{ width: number; colorSpace: string | undefined }> = [];
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ ...options.bitmap, close })),
  );
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext(_kind: string, settings?: { colorSpace?: string }) {
        colorSpaces.push({ width: this.width, colorSpace: settings?.colorSpace });
        return { fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn(), imageSmoothingQuality: "" };
      }
      async convertToBlob({ type, quality }: { type: string; quality: number }) {
        encodes.push({ type, quality, width: this.width });
        const resolvedType =
          type === "image/webp" && options.supportsWebp === false ? "image/png" : type;
        return new Blob([new Uint8Array(options.sizeFor(quality, this.width))], {
          type: resolvedType,
        });
      }
    },
  );
  return { close, encodes, colorSpaces };
}

// D50-adapted primaries as an ICC profile stores them (rXYZ, gXYZ, bXYZ).
const DISPLAY_P3_PRIMARIES = [
  [0.5151, 0.2412, -0.0011],
  [0.292, 0.6922, 0.0419],
  [0.1571, 0.0666, 0.7841],
] as const;
const SRGB_PRIMARIES = [
  [0.4361, 0.2225, 0.0139],
  [0.3851, 0.7169, 0.0971],
  [0.1431, 0.0606, 0.7141],
] as const;

/** A minimal ICC profile: 128-byte header, a tag table and the three primary XYZ tags. */
function iccProfile(primaries: ReadonlyArray<ReadonlyArray<number>>): Uint8Array {
  const tagTableEnd = 132 + 3 * 12;
  const bytes = new Uint8Array(tagTableEnd + 3 * 20);
  const view = new DataView(bytes.buffer);
  view.setUint32(128, 3);
  ["rXYZ", "gXYZ", "bXYZ"].forEach((signature, index) => {
    const entry = 132 + index * 12;
    const tag = tagTableEnd + index * 20;
    bytes.set(new TextEncoder().encode(signature), entry);
    view.setUint32(entry + 4, tag);
    view.setUint32(entry + 8, 20);
    bytes.set(new TextEncoder().encode("XYZ "), tag);
    primaries[index]!.forEach((value, axis) =>
      view.setInt32(tag + 8 + axis * 4, Math.round(value * 65536)),
    );
  });
  return bytes;
}

function concatBytes(...parts: ReadonlyArray<ArrayLike<number>>): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

const uint32 = (value: number, littleEndian = false) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, littleEndian);
  return bytes;
};
const ascii = (text: string) => new TextEncoder().encode(text);

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  return concatBytes(uint32(data.length), ascii(type), data, uint32(0));
}

/** A PNG signature and IHDR followed by `chunks`, then the start of the image data. */
function pngWithChunks(width: number, height: number, ...chunks: Uint8Array[]): Uint8Array {
  return concatBytes(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    pngChunk("IHDR", concatBytes(uint32(width), uint32(height), [8, 6, 0, 0, 0])),
    ...chunks,
    pngChunk("IDAT", new Uint8Array(4)),
  );
}

const pngIccChunk = (profile: Uint8Array) =>
  pngChunk("iCCP", concatBytes(ascii("icc"), [0, 0], deflateSync(profile)));

function jpegWithProfile(width: number, height: number, profile: Uint8Array | null): Uint8Array {
  const app2 = profile
    ? concatBytes(
        [0xff, 0xe2, (profile.length + 16) >> 8, (profile.length + 16) & 0xff],
        ascii("ICC_PROFILE\0"),
        [1, 1],
        profile,
      )
    : [];
  const frame = [
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
  ];
  return concatBytes([0xff, 0xd8], app2, frame, [0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
}

function webpWithProfile(width: number, height: number, profile: Uint8Array | null): Uint8Array {
  const canvas = new Uint8Array(10);
  const canvasView = new DataView(canvas.buffer);
  canvasView.setUint16(4, (width - 1) & 0xffff, true);
  canvas[6] = (width - 1) >> 16;
  canvasView.setUint16(7, (height - 1) & 0xffff, true);
  canvas[9] = (height - 1) >> 16;
  const chunks = concatBytes(
    ascii("VP8X"),
    uint32(canvas.length, true),
    canvas,
    profile ? concatBytes(ascii("ICCP"), uint32(profile.length, true), profile) : [],
    ascii("VP8 "),
    uint32(4, true),
    [0, 0, 0, 0],
  );
  return concatBytes(ascii("RIFF"), uint32(chunks.length + 4, true), ascii("WEBP"), chunks);
}

function gifHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(16);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  const view = new DataView(bytes.buffer);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  return bytes;
}

function webpLosslessHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set(new TextEncoder().encode("RIFF"), 0);
  bytes.set(new TextEncoder().encode("WEBPVP8L"), 8);
  bytes[20] = 0x2f;
  new DataView(bytes.buffer).setUint32(21, (width - 1) | ((height - 1) << 14), true);
  return bytes;
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetWebpEncodeSupportForTests();
});

describe("readImageDimensions", () => {
  it("reads PNG and JPEG headers and rejects other bytes", () => {
    expect(readImageDimensions(pngHeader(3024, 1964))).toEqual({ width: 3024, height: 1964 });
    expect(readImageDimensions(jpegHeader(4000, 3000))).toEqual({ width: 4000, height: 3000 });
    expect(readImageDimensions(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBeNull();
  });

  it("also reads GIF and WebP headers for the decode guard", () => {
    expect(readDecodeDimensions(gifHeader(640, 480))).toEqual({ width: 640, height: 480 });
    expect(readDecodeDimensions(webpLosslessHeader(12000, 9000))).toEqual({
      width: 12000,
      height: 9000,
    });
    expect(readDecodeDimensions(pngHeader(10, 20))).toEqual({ width: 10, height: 20 });
    expect(readDecodeDimensions(new Uint8Array(8))).toBeNull();
  });
});

describe("readImageColorSpace", () => {
  const p3 = iccProfile(DISPLAY_P3_PRIMARIES);
  const srgb = iccProfile(SRGB_PRIMARIES);

  it.each([
    [
      "PNG with a cICP chunk",
      pngWithChunks(10, 10, pngChunk("cICP", new Uint8Array([12, 13, 0, 1]))),
    ],
    ["PNG with an embedded profile", pngWithChunks(10, 10, pngIccChunk(p3))],
    ["JPEG with an embedded profile", jpegWithProfile(10, 10, p3)],
    ["WebP with an embedded profile", webpWithProfile(10, 10, p3)],
  ])("reads a Display P3 %s", async (_label, bytes) => {
    expect(await readImageColorSpace(new Blob([bytes as BlobPart]))).toBe("display-p3");
  });

  it.each([
    ["untagged PNG", pngWithChunks(10, 10)],
    ["PNG with sRGB cICP", pngWithChunks(10, 10, pngChunk("cICP", new Uint8Array([1, 13, 0, 1])))],
    ["PNG with an sRGB profile", pngWithChunks(10, 10, pngIccChunk(srgb))],
    ["PNG with a corrupt profile", pngWithChunks(10, 10, pngChunk("iCCP", new Uint8Array(40)))],
    ["untagged JPEG", jpegWithProfile(10, 10, null)],
    ["JPEG with an sRGB profile", jpegWithProfile(10, 10, srgb)],
    ["untagged WebP", webpWithProfile(10, 10, null)],
    ["WebP with an sRGB profile", webpWithProfile(10, 10, srgb)],
    ["GIF", gifHeader(10, 10)],
    ["truncated file", new Uint8Array(4)],
  ])("reads %s as sRGB", async (_label, bytes) => {
    expect(await readImageColorSpace(new Blob([bytes as BlobPart]))).toBe("srgb");
  });
});

describe("fitImageAttachmentSize", () => {
  it("scales the long edge to the max and keeps the aspect ratio", () => {
    expect(fitImageAttachmentSize({ width: 4000, height: 3000 })).toEqual({
      width: IMAGE_ATTACHMENT_MAX_EDGE,
      height: 1500,
    });
    expect(fitImageAttachmentSize({ width: 2000, height: 1200 })).toBeNull();
  });
});

describe("fitImageForAttachment", () => {
  const maxBytes = 1000;

  it("keeps an image that already fits byte for byte", async () => {
    const { encodes } = stubCanvas({ bitmap: { width: 800, height: 600 }, sizeFor: () => 10 });
    const file = imageFile(pngHeader(800, 600), 500, "image/png");

    const result = await fitImageForAttachment(file, maxBytes);

    expect(result).toEqual({ ok: true, file, recompressed: false });
    expect(encodes).toEqual([]);
  });

  it("preserves original dimensions when resizing is off without bypassing the byte limit", async () => {
    const { encodes } = stubCanvas({ bitmap: { width: 4000, height: 3000 }, sizeFor: () => 100 });
    const file = imageFile(pngHeader(4000, 3000), 600, "image/png");
    const result = await fitImageForAttachment(file, maxBytes, false);
    expect(result.ok && result.file).toBe(file);
    expect(await fitImageForAttachment(file, 500, false)).toEqual({
      ok: false,
      reason: "too-large",
    });
    expect(encodes).toEqual([]);
  });

  it("scales an oversized PNG to the max edge as PNG", async () => {
    const { encodes, close } = stubCanvas({
      bitmap: { width: 4000, height: 3000 },
      sizeFor: () => 400,
    });
    const file = imageFile(pngHeader(4000, 3000), 600, "image/png");

    const result = await fitImageForAttachment(file, maxBytes);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file.type).toBe("image/png");
    expect(result.file.name).toBe("shot.png");
    expect(result.imageSize).toEqual({ width: 2000, height: 1500 });
    expect(encodes).toEqual([{ type: "image/png", quality: 0.92, width: 2000 }]);
    expect(close).toHaveBeenCalled();
  });

  it.each([
    ["fake", new Uint8Array([1, 2, 3])],
    ["truncated", pngHeader(200, 100)],
  ] as const)("rejects a %s image even below the byte cap", async (_, bytes) => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("decode failed")));
    const file = imageFile(bytes, 500, "image/png");
    expect(await fitImageForAttachment(file, maxBytes)).toEqual({
      ok: false,
      reason: "unreadable",
    });
  });

  it("rejects an empty image instead of attaching it", async () => {
    const { encodes } = stubCanvas({ bitmap: { width: 1, height: 1 }, sizeFor: () => 1 });
    const empty = new File([], "empty.png", { type: "image/png" });

    expect(await fitImageForAttachment(empty, maxBytes)).toEqual({
      ok: false,
      reason: "unreadable",
    });
    expect(createImageBitmap).not.toHaveBeenCalled();
    expect(encodes).toEqual([]);
  });

  it.each([
    ["PNG", "image/png", pngWithChunks(4000, 3000, pngIccChunk(iccProfile(DISPLAY_P3_PRIMARIES)))],
    ["JPEG", "image/jpeg", jpegWithProfile(4000, 3000, iccProfile(DISPLAY_P3_PRIMARIES))],
  ])("scales a Display P3 %s down on a Display P3 canvas", async (_label, type, bytes) => {
    const { colorSpaces } = stubCanvas({
      bitmap: { width: 4000, height: 3000 },
      sizeFor: () => 400,
    });

    const result = await fitImageForAttachment(imageFile(bytes, 600, type), maxBytes);

    expect(result.ok && result.imageSize).toEqual({ width: 2000, height: 1500 });
    expect(colorSpaces).toEqual([{ width: 2000, colorSpace: "display-p3" }]);
  });

  it("scales an untagged PNG down on an sRGB canvas", async () => {
    const { colorSpaces } = stubCanvas({
      bitmap: { width: 4000, height: 3000 },
      sizeFor: () => 400,
    });

    await fitImageForAttachment(imageFile(pngHeader(4000, 3000), 600, "image/png"), maxBytes);

    expect(colorSpaces).toEqual([{ width: 2000, colorSpace: "srgb" }]);
  });

  it("re-encodes an over-limit Display P3 WebP on a Display P3 canvas", async () => {
    const { colorSpaces } = stubCanvas({
      bitmap: { width: 1200, height: 800 },
      sizeFor: () => 900,
    });
    const bytes = webpWithProfile(1200, 800, iccProfile(DISPLAY_P3_PRIMARIES));

    const result = await fitImageForAttachment(imageFile(bytes, 5000, "image/webp"), maxBytes);

    expect(result.ok).toBe(true);
    // The 1x1 WebP support probe stays sRGB.
    expect(colorSpaces).toEqual([
      { width: 1200, colorSpace: "display-p3" },
      { width: 1, colorSpace: "srgb" },
    ]);
  });

  // Attachment names allow at most 255 characters, and ".webp" is one longer than ".png".
  it.each([
    {
      label: "maximum-length",
      name: `${"a".repeat(251)}.png`,
      expected: `${"a".repeat(250)}.webp`,
    },
    { label: "emoji-cut", name: `${"a".repeat(249)}😀.png`, expected: `${"a".repeat(249)}.webp` },
  ])(
    "keeps the $label name of a PNG converted to WebP within the limit",
    async ({ name, expected }) => {
      stubCanvas({ bitmap: { width: 1200, height: 800 }, sizeFor: () => 900 });
      const file = imageFile(pngHeader(1200, 800), 5000, "image/png", name);

      const result = await fitImageForAttachment(file, maxBytes);

      expect(result.ok && result.file.name).toBe(expected);
    },
  );

  it("re-encodes an over-limit image, stepping quality down until it fits", async () => {
    const { encodes } = stubCanvas({
      bitmap: { width: 1200, height: 800 },
      sizeFor: (quality) => (quality > 0.8 ? 5000 : 900),
    });
    const file = imageFile(pngHeader(1200, 800), 5000, "image/png");

    const result = await fitImageForAttachment(file, maxBytes);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file.type).toBe("image/webp");
    expect(result.file.name).toBe("shot.webp");
    expect(result.file.size).toBeLessThanOrEqual(maxBytes);
    expect(encodes.at(-1)).toEqual({ type: "image/webp", quality: 0.78, width: 1200 });
  });

  it("falls back to JPEG and lower resolution when quality alone is not enough", async () => {
    stubCanvas({
      bitmap: { width: 1200, height: 800 },
      sizeFor: (_quality, width) => (width > 700 ? 5000 : 900),
      supportsWebp: false,
    });
    const file = imageFile(new Uint8Array(), 5000, "image/gif", "anim.gif");

    const result = await fitImageForAttachment(file, maxBytes);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file.type).toBe("image/jpeg");
    expect(result.file.name).toBe("anim.jpg");
    expect(result.imageSize).toEqual({ width: 660, height: 440 });
  });

  it("reports too-large when nothing fits and refuses huge sources without decoding", async () => {
    const { encodes } = stubCanvas({ bitmap: { width: 1200, height: 800 }, sizeFor: () => 5000 });
    expect(
      await fitImageForAttachment(imageFile(new Uint8Array(), 5000, "image/webp"), maxBytes),
    ).toEqual({ ok: false, reason: "too-large" });

    encodes.length = 0;
    const huge = imageFile(new Uint8Array(), 1, "image/webp");
    Object.defineProperty(huge, "size", { value: MAX_COMPRESSIBLE_SOURCE_BYTES + 1 });
    expect(await fitImageForAttachment(huge, maxBytes)).toEqual({ ok: false, reason: "too-large" });
    expect(encodes).toEqual([]);
  });

  it("reports unreadable when the image cannot be decoded", async () => {
    stubCanvas({ bitmap: { width: 1, height: 1 }, sizeFor: () => 1 });
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => {
        throw new Error("decode failed");
      }),
    );
    expect(
      await fitImageForAttachment(imageFile(new Uint8Array(), 5000, "image/webp"), maxBytes),
    ).toEqual({ ok: false, reason: "unreadable" });
  });

  it("refuses a small file that would decode past the pixel cap, without decoding it", async () => {
    stubCanvas({ bitmap: { width: 20000, height: 20000 }, sizeFor: () => 10 });
    const flatPng = imageFile(pngHeader(20000, 20000), 500, "image/png");
    expect(await fitImageForAttachment(flatPng, maxBytes)).toEqual({
      ok: false,
      reason: "too-large",
    });

    const hugeWebp = imageFile(webpLosslessHeader(16000, 16000), 5000, "image/webp");
    expect(await fitImageForAttachment(hugeWebp, maxBytes)).toEqual({
      ok: false,
      reason: "too-large",
    });
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it("probes WebP support once on a 1x1 canvas across passes and images", async () => {
    const { encodes } = stubCanvas({
      bitmap: { width: 1200, height: 800 },
      sizeFor: (_quality, width) => (width > 700 ? 5000 : 900),
    });
    await fitImageForAttachment(imageFile(new Uint8Array(), 5000, "image/gif", "a.gif"), maxBytes);
    await fitImageForAttachment(imageFile(new Uint8Array(), 5000, "image/gif", "b.gif"), maxBytes);

    expect(encodes.filter((encode) => encode.width === 1)).toEqual([
      { type: "image/webp", quality: 0.92, width: 1 },
    ]);
  });
});
