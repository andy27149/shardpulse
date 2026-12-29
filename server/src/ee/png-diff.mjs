// SPDX-License-Identifier: LicenseRef-ShardPulse-Commercial
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// Hard bounds against PNG decompression bombs & OOM attacks
export const MAX_PNG_DIMENSION = 8192;
export const MAX_PNG_PIXELS = 16_000_000; // ~64 MB RGBA cap per decoded image

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function badPng(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

/**
 * Decodes an 8-bit non-interlaced PNG buffer into tightly packed RGBA pixels.
 * Strictly guards against decompression bombs (zlib maxOutputLength) and dimension OOM.
 */
export function decodePng(buffer, {
  maxDimension = MAX_PNG_DIMENSION,
  maxPixels = MAX_PNG_PIXELS,
} = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw badPng('Invalid PNG signature');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let sawIhdr = false;
  let palette = null;
  let trns = null;
  const idatChunks = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (length > buf.length || dataEnd + 4 > buf.length) {
      throw badPng(`Truncated PNG chunk: ${type}`);
    }
    const chunkData = buf.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      if (sawIhdr) throw badPng('Duplicate PNG IHDR chunk');
      if (chunkData.length !== 13) throw badPng('Invalid PNG IHDR chunk length');
      sawIhdr = true;
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      const compression = chunkData[10];
      const filterMethod = chunkData[11];
      const interlace = chunkData[12];
      if (compression !== 0 || filterMethod !== 0) {
        throw badPng('Unsupported PNG compression/filter method');
      }
      if (bitDepth !== 8) {
        throw badPng(`Unsupported PNG bit depth: ${bitDepth} (expected 8-bit)`);
      }
      if (interlace !== 0) {
        throw badPng('Interlaced Adam7 PNGs are not supported');
      }
      if (width <= 0 || height <= 0 || width > maxDimension || height > maxDimension) {
        throw badPng(`PNG dimensions ${width}x${height} exceed safe limit (${maxDimension}px max side)`);
      }
      if (width * height > maxPixels) {
        throw badPng(`PNG pixel count ${width * height} exceeds safe limit (${maxPixels} pixels)`);
      }
    } else if (type === 'PLTE') {
      palette = chunkData;
    } else if (type === 'tRNS') {
      trns = chunkData;
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData);
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  if (!sawIhdr || width <= 0 || height <= 0 || idatChunks.length === 0) {
    throw badPng('Incomplete PNG image data');
  }

  let bytesPerPixel;
  if (colorType === 0) bytesPerPixel = 1;
  else if (colorType === 2) bytesPerPixel = 3;
  else if (colorType === 3) bytesPerPixel = 1;
  else if (colorType === 4) bytesPerPixel = 2;
  else if (colorType === 6) bytesPerPixel = 4;
  else throw badPng(`Unsupported PNG color type: ${colorType}`);

  const stride = width * bytesPerPixel;
  const expectedLen = (stride + 1) * height;

  let inflated;
  try {
    inflated = zlib.inflateSync(Buffer.concat(idatChunks), { maxOutputLength: expectedLen });
  } catch (err) {
    if (err?.code === 'ERR_BUFFER_TOO_LARGE' || /Cannot create a Buffer|maxOutputLength/i.test(err?.message || '')) {
      throw badPng('PNG decompression bomb rejected (inflated data exceeds image bounds)');
    }
    throw badPng(`Corrupt PNG deflate stream: ${err.message}`);
  }

  if (inflated.length < expectedLen) {
    throw badPng('Corrupt PNG scanline data');
  }

  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    const prevRowOut = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const val = inflated[rowIn + x];
      const a = x >= bytesPerPixel ? raw[rowOut + x - bytesPerPixel] : 0;
      const b = y > 0 ? raw[prevRowOut + x] : 0;
      const c = (x >= bytesPerPixel && y > 0) ? raw[prevRowOut + x - bytesPerPixel] : 0;

      let recon;
      if (filter === 0) recon = val;
      else if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >>> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      else throw badPng(`Invalid PNG filter byte: ${filter}`);

      raw[rowOut + x] = recon;
    }
  }

  const rgba = colorType === 6 ? raw : new Uint8Array(width * height * 4);
  if (colorType === 6) {
    // Reuse decoded RGBA scanline buffer directly to avoid an extra 64 MB allocation on 16MP PNGs
  } else if (colorType === 2) {
    for (let i = 0, j = 0; i < raw.length; i += 3, j += 4) {
      rgba[j] = raw[i];
      rgba[j + 1] = raw[i + 1];
      rgba[j + 2] = raw[i + 2];
      rgba[j + 3] = 255;
    }
  } else if (colorType === 0) {
    for (let i = 0, j = 0; i < raw.length; i++, j += 4) {
      const g = raw[i];
      rgba[j] = g;
      rgba[j + 1] = g;
      rgba[j + 2] = g;
      rgba[j + 3] = 255;
    }
  } else if (colorType === 4) {
    for (let i = 0, j = 0; i < raw.length; i += 2, j += 4) {
      const g = raw[i];
      rgba[j] = g;
      rgba[j + 1] = g;
      rgba[j + 2] = g;
      rgba[j + 3] = raw[i + 1];
    }
  } else if (colorType === 3) {
    if (!palette) throw badPng('Indexed PNG missing PLTE chunk');
    for (let i = 0, j = 0; i < raw.length; i++, j += 4) {
      const idx = raw[i];
      rgba[j] = palette[idx * 3] ?? 0;
      rgba[j + 1] = palette[idx * 3 + 1] ?? 0;
      rgba[j + 2] = palette[idx * 3 + 2] ?? 0;
      rgba[j + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }

  return { width, height, data: rgba };
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function encodePngRgba(width, height, rgba) {
  if (width <= 0 || height <= 0 || width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION) {
    throw badPng('Invalid PNG dimensions');
  }
  const stride = width * 4;
  if (rgba.length !== stride * height) {
    throw badPng(`RGBA buffer size mismatch: got ${rgba.length}, expected ${stride * height}`);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const outRow = y * (stride + 1);
    const inRow = y * stride;
    raw[outRow] = 1; // Sub filter
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? rgba[inRow + x - 4] : 0;
      raw[outRow + 1 + x] = (rgba[inRow + x] - left) & 0xff;
    }
  }

  const compressed = zlib.deflateSync(raw, { level: 1 });
  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function yiqDeltaSq(r1, g1, b1, a1, r2, g2, b2, a2) {
  if (r1 === r2 && g1 === g2 && b1 === b2 && a1 === a2) return 0;

  if (a1 < 255) {
    const alpha = a1 / 255;
    r1 = 255 + (r1 - 255) * alpha;
    g1 = 255 + (g1 - 255) * alpha;
    b1 = 255 + (b1 - 255) * alpha;
  }
  if (a2 < 255) {
    const alpha = a2 / 255;
    r2 = 255 + (r2 - 255) * alpha;
    g2 = 255 + (g2 - 255) * alpha;
    b2 = 255 + (b2 - 255) * alpha;
  }

  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;

  const y = dr * 0.29889531 + dg * 0.58662247 + db * 0.11448223;
  const i = dr * 0.59597799 - dg * 0.27417610 - db * 0.32180189;
  const q = dr * 0.21147017 - dg * 0.52261711 + db * 0.31114694;

  return 0.5053 * y * y + 0.299 * i * i + 0.1957 * q * q;
}

export function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Compares two PNG buffers with perceptual NTSC YIQ distance.
 * Accepts optional pre-decoded `currentDecoded` to avoid double decoding.
 */
export function comparePngBuffers(baselineBuf, currentBuf, {
  threshold = 0.1,
  includeDiffBuffer = true,
  currentDecoded = null,
  maxPixels = MAX_PNG_PIXELS,
} = {}) {
  const baseHash = sha256Hex(baselineBuf);
  const currHash = sha256Hex(currentBuf);

  const currImg = currentDecoded || decodePng(currentBuf, { maxPixels });
  if (baseHash === currHash) {
    return {
      identicalBytes: true,
      dimensionMismatch: false,
      baselineWidth: currImg.width,
      baselineHeight: currImg.height,
      width: currImg.width,
      height: currImg.height,
      diffPixels: 0,
      totalPixels: currImg.width * currImg.height,
      diffRatio: 0,
      diffBuffer: null,
    };
  }

  const baseImg = decodePng(baselineBuf, { maxPixels });
  const outW = Math.max(baseImg.width, currImg.width);
  const outH = Math.max(baseImg.height, currImg.height);
  const totalPixels = outW * outH;
  if (totalPixels > maxPixels) {
    throw badPng(`Combined visual diff canvas ${outW}x${outH} (${totalPixels} px) exceeds safe limit (${maxPixels} px)`);
  }

  const dimensionMismatch = baseImg.width !== currImg.width || baseImg.height !== currImg.height;
  const safeThreshold = Number.isFinite(Number(threshold)) ? Math.max(0, Math.min(1, Number(threshold))) : 0.1;
  const maxDelta = 35215 * safeThreshold * safeThreshold;

  const diffRgba = includeDiffBuffer ? new Uint8Array(outW * outH * 4) : null;
  let diffPixels = 0;

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const inBase = x < baseImg.width && y < baseImg.height;
      const inCurr = x < currImg.width && y < currImg.height;
      const outIdx = (y * outW + x) * 4;

      if (!inBase || !inCurr) {
        diffPixels += 1;
        if (diffRgba) {
          diffRgba[outIdx] = 245;
          diffRgba[outIdx + 1] = 158;
          diffRgba[outIdx + 2] = 11;
          diffRgba[outIdx + 3] = 255;
        }
        continue;
      }

      const bIdx = (y * baseImg.width + x) * 4;
      const cIdx = (y * currImg.width + x) * 4;

      const r1 = baseImg.data[bIdx];
      const g1 = baseImg.data[bIdx + 1];
      const b1 = baseImg.data[bIdx + 2];
      const a1 = baseImg.data[bIdx + 3];

      const r2 = currImg.data[cIdx];
      const g2 = currImg.data[cIdx + 1];
      const b2 = currImg.data[cIdx + 2];
      const a2 = currImg.data[cIdx + 3];

      const delta = yiqDeltaSq(r1, g1, b1, a1, r2, g2, b2, a2);
      if (delta > maxDelta) {
        diffPixels += 1;
        if (diffRgba) {
          diffRgba[outIdx] = 255;
          diffRgba[outIdx + 1] = 46;
          diffRgba[outIdx + 2] = 136;
          diffRgba[outIdx + 3] = 255;
        }
      } else if (diffRgba) {
        const luma = Math.round((r1 * 0.299 + g1 * 0.587 + b1 * 0.114) * 0.35 + 18);
        diffRgba[outIdx] = luma;
        diffRgba[outIdx + 1] = luma;
        diffRgba[outIdx + 2] = luma + 6;
        diffRgba[outIdx + 3] = 255;
      }
    }
  }

  const diffRatio = totalPixels > 0 ? Number((diffPixels / totalPixels).toFixed(6)) : 0;
  const diffBuffer = (includeDiffBuffer && diffPixels > 0)
    ? encodePngRgba(outW, outH, diffRgba)
    : null;

  return {
    identicalBytes: false,
    dimensionMismatch,
    baselineWidth: baseImg.width,
    baselineHeight: baseImg.height,
    width: currImg.width,
    height: currImg.height,
    diffPixels,
    totalPixels,
    diffRatio,
    diffBuffer,
  };
}
