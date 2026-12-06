// 24 位未压缩 BMP（BI_RGB）读写。
// 写出的位图为标准 24bpp、自下而上、行 4 字节对齐；
// 回读时严格校验签名、头长、位深、压缩方式与尺寸，杜绝把非 24 位文件当成交付件。

import { Buffer } from 'node:buffer';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function rowStride(width) {
  return Math.floor((24 * width + 31) / 32) * 4; // == Math.ceil(width*3/4)*4
}

/**
 * @param {number} width  像素宽
 * @param {number} height 像素高（正数表示自下而上）
 * @param {ArrayLike<number>} rgb 顶向下、交错 RGB，长度 width*height*3
 * @returns {Buffer} BMP 文件字节
 */
export function encodeBmp24(width, height, rgb) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`BMP 尺寸非法：${width}×${height}`);
  }
  const expect = width * height * 3;
  if (!rgb || rgb.length < expect) throw new Error(`RGB 数据长度不足：${rgb?.length} < ${expect}`);
  const stride = rowStride(width);
  const pixelBytes = stride * height;
  const headerSize = 40;
  const offset = 14 + headerSize;
  const buf = Buffer.alloc(offset + pixelBytes);

  // BITMAPFILEHEADER（14 字节）
  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(offset + pixelBytes, 2); // bfSize
  buf.writeUInt16LE(0, 6);  // bfReserved1
  buf.writeUInt16LE(0, 8);  // bfReserved2
  buf.writeUInt32LE(offset, 10); // bfOffBits

  // BITMAPINFOHEADER（40 字节）
  buf.writeUInt32LE(headerSize, 14); // biSize
  buf.writeInt32LE(width, 18);       // biWidth
  buf.writeInt32LE(height, 22);     // biHeight（正：底向上）
  buf.writeUInt16LE(1, 26);          // biPlanes
  buf.writeUInt16LE(24, 28);          // biBitCount
  buf.writeUInt32LE(0, 30);          // biCompression = BI_RGB
  buf.writeUInt32LE(pixelBytes, 34); // biSizeImage
  buf.writeInt32LE(2835, 38);        // biXPelsPerMeter（72dpi 附近，无实际意义）
  buf.writeInt32LE(2835, 42);        // biYPelsPerMeter
  buf.writeUInt32LE(0, 46);          // biClrUsed
  buf.writeUInt32LE(0, 50);         // biClrImportant

  for (let yTop = 0; yTop < height; yTop += 1) {
    const fileRow = height - 1 - yTop; // 底向上存储
    const dst = offset + fileRow * stride;
    const srcRow = yTop * width * 3;
    for (let x = 0; x < width; x += 1) {
      const s = srcRow + x * 3;
      const d = dst + x * 3;
      // 文件像素顺序为 B,G,R；入参 rgb 为顶向下交错 R,G,B。
      buf[d] = clampByte(rgb[s + 2]);     // B
      buf[d + 1] = clampByte(rgb[s + 1]); // G
      buf[d + 2] = clampByte(rgb[s]);     // R
    }
    // 行尾填充字节保持 0（Buffer.alloc 已清零）
  }
  return buf;
}

function clampByte(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`非法八位码：${v}`);
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function writeBmpFile(filePath, width, height, rgb) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, encodeBmp24(width, height, rgb));
}

/**
 * 严格解码 24 位 BMP。
 * @returns {{width:number,height:number,rgb:Uint8Array,stride:number,topDown:boolean,fileBytes:number}}
 *          rgb 为顶向下交错 RGB。
 */
export function decodeBmp24(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 54) throw new Error('BMP 文件过短，不足 54 字节头');
  if (buf.readUInt8(0) !== 0x42 || buf.readUInt8(1) !== 0x4d) {
    throw new Error('BMP 签名不是 "BM"');
  }
  const infoSize = buf.readUInt32LE(14);
  if (infoSize !== 40) throw new Error(`仅支持 BITMAPINFOHEADER(40)，实际头长 ${infoSize}`);
  const width = buf.readInt32LE(18);
  const heightRaw = buf.readInt32LE(22);
  const planes = buf.readUInt16LE(26);
  const bpp = buf.readUInt16LE(28);
  const compression = buf.readUInt32LE(30);
  const offset = buf.readUInt32LE(10);
  if (width <= 0) throw new Error(`BMP 宽度非法：${width}`);
  if (heightRaw === 0) throw new Error('BMP 高度为 0');
  if (planes !== 1) throw new Error(`BMP planes 应为 1，实际 ${planes}`);
  if (bpp !== 24) throw new Error(`交付位图必须为 24 位，实际 ${bpp} 位`);
  if (compression !== 0) throw new Error(`仅支持未压缩 BI_RGB，实际压缩方式 ${compression}`);
  if (offset < 54 || offset > buf.length) throw new Error(`BMP 像素偏移非法：${offset}`);

  const topDown = heightRaw < 0;
  const height = Math.abs(heightRaw);
  const stride = rowStride(width);
  const need = offset + stride * height;
  if (need > buf.length) throw new Error(`BMP 像素数据越界：需要 ${need}，文件 ${buf.length}`);

  const rgb = new Uint8Array(width * height * 3);
  for (let yTop = 0; yTop < height; yTop += 1) {
    const fileRow = topDown ? yTop : height - 1 - yTop;
    const rowStart = offset + fileRow * stride;
    const out = yTop * width * 3;
    for (let x = 0; x < width; x += 1) {
      const p = rowStart + x * 3;
      rgb[out + x * 3] = buf[p + 2];     // R
      rgb[out + x * 3 + 1] = buf[p + 1]; // G
      rgb[out + x * 3 + 2] = buf[p];     // B
    }
  }
  return { width, height, rgb, stride, topDown, fileBytes: buf.length };
}

export function readBmpFile(filePath) {
  return decodeBmp24(readFileSync(filePath));
}

/** 从栅格取某像素的 [R,G,B] 八位码。 */
export function pixelCodes(grid, x, y) {
  const i = (y * grid.width + x) * 3;
  return [grid.rgb[i], grid.rgb[i + 1], grid.rgb[i + 2]];
}
