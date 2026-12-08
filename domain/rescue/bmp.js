// 24/32 位 BMP 解码。工单和实交 BMP 可能由不同工具生成，这里只依赖 Node 内置能力。
export function decodeBmp(input) {
  const bytes = input instanceof Uint8Array ? input : Uint8Array.from(input ?? []);
  if (bytes.length < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) {
    throw new Error('BMP 签名不是 BM');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dataOffset = view.getUint32(10, true);
  const dibSize = view.getUint32(14, true);
  if (dibSize < 40) throw new Error('暂不支持该 BMP DIB 头');
  const width = view.getInt32(18, true);
  const signedHeight = view.getInt32(22, true);
  const bpp = view.getUint16(28, true);
  const compression = view.getUint32(30, true);
  if (width <= 0 || signedHeight === 0) throw new Error('BMP 尺寸无效');
  if (compression !== 0) throw new Error('暂只支持未压缩 BMP');
  if (bpp !== 24 && bpp !== 32) throw new Error(`暂只支持 24/32 位 BMP（收到 ${bpp} 位）`);

  const topDown = signedHeight < 0;
  const height = Math.abs(signedHeight);
  // 24 位 BMP 每行按 4 字节对齐；32 位通常无需填充。
  const rowSize = bpp === 24
    ? Math.ceil((width * 3) / 4) * 4
    : width * 4;
  if (dataOffset + rowSize * height > bytes.length) throw new Error('BMP 像素数据长度不足');

  const pixels = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    const sourceRow = topDown ? y : height - 1 - y;
    const rowStart = dataOffset + sourceRow * rowSize;
    for (let x = 0; x < width; x += 1) {
      const p = rowStart + x * (bpp / 8);
      const dst = (y * width + x) * 3;
      pixels[dst] = bytes[p + 2];     // R
      pixels[dst + 1] = bytes[p + 1]; // G
      pixels[dst + 2] = bytes[p];     // B
    }
  }
  return { width, height, pixels, bpp };
}

export function readBmpFile(filePath, readFile) {
  // 动态注入 fs，便于纯函数测试。
  return readFile(filePath).then((buffer) => decodeBmp(buffer));
}
