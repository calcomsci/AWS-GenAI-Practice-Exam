/* Self-contained ISO/IEC 18004 QR Code Encoder (Byte Mode, Versions 1–16, ECC Level M)
 * Zero external dependencies — works 100% offline in PWA mode.
 * Exposes window.AipQrCode = { encode(text), drawToCanvas(canvas, text, sizePx) }.
 */
(() => {
  'use strict';

  // GF(256) tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (() => {
    let v = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = v;
      LOG[v] = i;
      v <<= 1;
      if (v & 0x100) v ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();

  function gfMul(a, b) {
    return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      rem.copyWithin(0, 1);
      rem[ecLen - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecLen; j++) {
          rem[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return rem;
  }

  // ISO/IEC 18004 Table 9 — ECC Level M (15% recovery) for Versions 1..16:
  // [totalCodewords, ecPerBlock, numBlocksGroup1, dataPerBlockG1, numBlocksGroup2, dataPerBlockG2]
  const ECC_M_SPEC = [
    null,
    [26, 10, 1, 16, 0, 0],     // V1  (14 byte cap)
    [44, 16, 1, 28, 0, 0],     // V2  (26 byte cap)
    [70, 26, 1, 44, 0, 0],     // V3  (42 byte cap)
    [100, 18, 2, 32, 0, 0],    // V4  (62 byte cap)
    [134, 24, 2, 43, 0, 0],    // V5  (84 byte cap)
    [172, 16, 4, 27, 0, 0],    // V6  (106 byte cap)
    [196, 18, 4, 31, 0, 0],    // V7  (122 byte cap)
    [242, 22, 2, 38, 2, 39],   // V8  (152 byte cap)
    [292, 22, 3, 36, 2, 37],   // V9  (180 byte cap)
    [346, 26, 4, 43, 1, 44],   // V10 (213 byte cap)
    [404, 30, 1, 50, 4, 51],   // V11 (251 byte cap)
    [466, 22, 6, 36, 2, 37],   // V12 (287 byte cap)
    [532, 22, 8, 37, 1, 38],   // V13 (331 byte cap)
    [581, 24, 4, 40, 5, 41],   // V14 (362 byte cap)
    [655, 24, 5, 41, 5, 42],   // V15 (412 byte cap)
    [733, 28, 7, 45, 3, 46],   // V16 (450 byte cap)
    [815, 28, 10, 46, 1, 47],  // V17 (504 byte cap)
    [901, 26, 9, 43, 4, 44],   // V18 (560 byte cap)
    [991, 26, 3, 44, 11, 45],  // V19 (624 byte cap)
    [1085, 26, 3, 41, 13, 42], // V20 (666 byte cap)
    [1156, 26, 17, 42, 0, 43], // V21 (711 byte cap)
    [1258, 28, 17, 46, 0, 47], // V22 (779 byte cap)
    [1364, 28, 4, 47, 14, 48], // V23 (857 byte cap)
    [1474, 28, 6, 45, 14, 46]  // V24 (911 byte cap)
  ];

  // ISO/IEC 18004 Annex E — Alignment pattern center coordinates for Versions 1..24
  const ALIGN_POS = [
    null,
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
    [6, 30, 54],
    [6, 32, 58],
    [6, 34, 62],
    [6, 26, 46, 66],
    [6, 26, 48, 70],
    [6, 26, 50, 74],
    [6, 30, 54, 78],
    [6, 30, 56, 82],
    [6, 30, 58, 86],
    [6, 34, 62, 90],
    [6, 28, 50, 72, 94],
    [6, 26, 50, 74, 98],
    [6, 30, 54, 78, 102],
    [6, 28, 54, 80, 106]
  ];

  function chooseVersion(byteLen) {
    for (let v = 1; v < ECC_M_SPEC.length; v++) {
      const s = ECC_M_SPEC[v];
      const dataCodewords = s[2] * s[3] + s[4] * s[5];
      const countBits = v <= 9 ? 8 : 16;
      const neededBits = 4 + countBits + byteLen * 8;
      if (neededBits <= dataCodewords * 8) return v;
    }
    throw new Error(`Payload too large for QR V24-M (${byteLen} bytes)`);
  }

  function buildCodewords(bytes, version) {
    const [, ecPerBlock, g1Count, g1Data, g2Count, g2Data] = ECC_M_SPEC[version];
    const totalDataBytes = g1Count * g1Data + g2Count * g2Data;
    const countBits = version <= 9 ? 8 : 16;

    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    // Byte mode indicator (0100) + character count + payload bytes
    pushBits(0b0100, 4);
    pushBits(bytes.length, countBits);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    // Terminator (up to 4 zero bits) + pad to byte boundary
    const maxBits = totalDataBytes * 8;
    const term = Math.min(4, maxBits - bits.length);
    pushBits(0, term);
    while (bits.length % 8 !== 0) bits.push(0);

    // Pack to bytes + alternating pad codewords 0xEC, 0x11
    const data = new Uint8Array(totalDataBytes);
    let idx = 0;
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      data[idx++] = b;
    }
    const padBytes = [0xec, 0x11];
    let p = 0;
    while (idx < totalDataBytes) {
      data[idx++] = padBytes[p++ & 1];
    }

    // Split into blocks + compute Reed-Solomon ECC per block
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let i = 0; i < g1Count; i++) {
      const blk = data.subarray(offset, offset + g1Data);
      dataBlocks.push(blk);
      ecBlocks.push(rsRemainder(blk, ecPerBlock));
      offset += g1Data;
    }
    for (let i = 0; i < g2Count; i++) {
      const blk = data.subarray(offset, offset + g2Data);
      dataBlocks.push(blk);
      ecBlocks.push(rsRemainder(blk, ecPerBlock));
      offset += g2Data;
    }

    // Interleave data codewords, then ECC codewords
    const out = [];
    const maxDataLen = Math.max(g1Data, g2Data);
    for (let i = 0; i < maxDataLen; i++) {
      for (let b = 0; b < dataBlocks.length; b++) {
        if (i < dataBlocks[b].length) out.push(dataBlocks[b][i]);
      }
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (let b = 0; b < ecBlocks.length; b++) {
        out.push(ecBlocks[b][i]);
      }
    }
    return new Uint8Array(out);
  }

  function makeMatrix(size) {
    const m = new Array(size);
    for (let r = 0; r < size; r++) m[r] = new Uint8Array(size);
    return m;
  }

  function setFn(mods, isFn, r, c, dark) {
    if (r < 0 || c < 0 || r >= mods.length || c >= mods.length) return;
    mods[r][c] = dark ? 1 : 0;
    isFn[r][c] = 1;
  }

  function drawFinder(mods, isFn, row, col) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = row + dr;
        const c = col + dc;
        if (r < 0 || c < 0 || r >= mods.length || c >= mods.length) continue;
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        const dark = dist !== 2 && dist !== 4;
        setFn(mods, isFn, r, c, dark);
      }
    }
  }

  function drawAlignment(mods, isFn, cx, cy) {
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
        setFn(mods, isFn, cy + dr, cx + dc, dark);
      }
    }
  }

  function drawFormatBits(mods, isFn, maskPattern) {
    // ECC Level M indicator = 00
    const data = (0b00 << 3) | maskPattern;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;

    const size = mods.length;
    // Copy 1: around top-left finder (MSB bit 14 -> LSB bit 0)
    for (let i = 0; i <= 5; i++) setFn(mods, isFn, 8, i, ((bits >>> (14 - i)) & 1) === 1);
    setFn(mods, isFn, 8, 7, ((bits >>> 8) & 1) === 1);
    setFn(mods, isFn, 8, 8, ((bits >>> 7) & 1) === 1);
    setFn(mods, isFn, 7, 8, ((bits >>> 6) & 1) === 1);
    for (let i = 9; i < 15; i++) setFn(mods, isFn, 14 - i, 8, ((bits >>> (14 - i)) & 1) === 1);

    // Copy 2: top-right horizontal (bit 0 at right edge -> bit 7) & bottom-left vertical (bit 8 -> bit 14 at bottom edge)
    for (let i = 0; i < 8; i++) setFn(mods, isFn, 8, size - 1 - i, ((bits >>> i) & 1) === 1);
    for (let i = 8; i < 15; i++) setFn(mods, isFn, size - 15 + i, 8, ((bits >>> i) & 1) === 1);
    setFn(mods, isFn, size - 8, 8, true); // Fixed dark module
  }

  function drawVersionBits(mods, isFn, version) {
    if (version < 7) return;
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (version << 12) | rem;
    const size = mods.length;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(mods, isFn, a, b, dark);
      setFn(mods, isFn, b, a, dark);
    }
  }

  function drawFunctionPatterns(mods, isFn, version) {
    const size = mods.length;
    // Timing patterns
    for (let i = 0; i < size; i++) {
      setFn(mods, isFn, 6, i, i % 2 === 0);
      setFn(mods, isFn, i, 6, i % 2 === 0);
    }
    // Finder patterns
    drawFinder(mods, isFn, 0, 0);
    drawFinder(mods, isFn, 0, size - 7);
    drawFinder(mods, isFn, size - 7, 0);

    // Alignment patterns
    const pos = ALIGN_POS[version];
    for (let i = 0; i < pos.length; i++) {
      for (let j = 0; j < pos.length; j++) {
        const isCorner =
          (i === 0 && j === 0) ||
          (i === 0 && j === pos.length - 1) ||
          (i === pos.length - 1 && j === 0);
        if (!isCorner) drawAlignment(mods, isFn, pos[j], pos[i]);
      }
    }

    // Reserve format & version areas before placing data
    drawFormatBits(mods, isFn, 0);
    drawVersionBits(mods, isFn, version);
  }

  function placeDataCodewords(mods, isFn, codewords) {
    const size = mods.length;
    let bitIdx = 0;
    const totalBits = codewords.length * 8;

    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (!isFn[y][x] && bitIdx < totalBits) {
            mods[y][x] = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
        }
      }
    }
  }

  function maskBit(pattern, r, c) {
    switch (pattern) {
      case 0: return ((r + c) & 1) === 0;
      case 1: return (r & 1) === 0;
      case 2: return (c % 3) === 0;
      case 3: return ((r + c) % 3) === 0;
      case 4: return ((Math.floor(r / 2) + Math.floor(c / 3)) & 1) === 0;
      case 5: return (((r * c) & 1) + ((r * c) % 3)) === 0;
      case 6: return ((((r * c) & 1) + ((r * c) % 3)) & 1) === 0;
      case 7: return ((((r + c) & 1) + ((r * c) % 3)) & 1) === 0;
      default: return false;
    }
  }

  function applyMask(mods, isFn, pattern) {
    const size = mods.length;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFn[r][c] && maskBit(pattern, r, c)) {
          mods[r][c] ^= 1;
        }
      }
    }
  }

  function penaltyScore(mods) {
    const size = mods.length;
    let score = 0;

    // Rule 1: Runs of >= 5 same-color modules in rows and columns
    for (let r = 0; r < size; r++) {
      let runColor = mods[r][0], runLen = 1;
      for (let c = 1; c < size; c++) {
        if (mods[r][c] === runColor) {
          runLen++;
          if (runLen === 5) score += 3;
          else if (runLen > 5) score += 1;
        } else {
          runColor = mods[r][c];
          runLen = 1;
        }
      }
    }
    for (let c = 0; c < size; c++) {
      let runColor = mods[0][c], runLen = 1;
      for (let r = 1; r < size; r++) {
        if (mods[r][c] === runColor) {
          runLen++;
          if (runLen === 5) score += 3;
          else if (runLen > 5) score += 1;
        } else {
          runColor = mods[r][c];
          runLen = 1;
        }
      }
    }

    // Rule 2: 2x2 blocks of same color
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = mods[r][c];
        if (v === mods[r][c + 1] && v === mods[r + 1][c] && v === mods[r + 1][c + 1]) {
          score += 3;
        }
      }
    }

    // Rule 4: Dark/light balance
    let dark = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) dark += mods[r][c];
    }
    const pct = (dark * 100) / (size * size);
    score += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return score;
  }

  function encode(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    const version = chooseVersion(bytes.length);
    const size = version * 4 + 17;
    const codewords = buildCodewords(bytes, version);

    const mods = makeMatrix(size);
    const isFn = makeMatrix(size);
    drawFunctionPatterns(mods, isFn, version);
    placeDataCodewords(mods, isFn, codewords);

    let bestMask = 0;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      applyMask(mods, isFn, mask);
      drawFormatBits(mods, isFn, mask);
      const sc = penaltyScore(mods);
      if (sc < bestScore) {
        bestScore = sc;
        bestMask = mask;
      }
      applyMask(mods, isFn, mask);
    }

    applyMask(mods, isFn, bestMask);
    drawFormatBits(mods, isFn, bestMask);
    return { version, size, modules: mods };
  }

  function drawToCanvas(canvas, text, targetPx = 240) {
    const qr = encode(text);
    const quiet = 4;
    const totalMods = qr.size + quiet * 2;
    const scale = Math.max(2, Math.floor(targetPx / totalMods));
    const px = totalMods * scale;

    canvas.width = px;
    canvas.height = px;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, px, px);

    ctx.fillStyle = '#000000';
    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.modules[r][c]) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
    }
    return qr;
  }

  window.AipQrCode = { encode, drawToCanvas };
})();
