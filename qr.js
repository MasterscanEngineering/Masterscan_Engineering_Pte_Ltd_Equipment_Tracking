/**
 * Pure-JS ISO/IEC 18004 QR Code Encoder (Byte Mode, EC Level M / L, Versions 1..15)
 * Zero external dependencies — works offline, inside Google Apps Script HtmlService,
 * and renders crisp untainted <canvas> PNG labels with equipment details below the QR.
 */
(function (global) {
  'use strict';

  // GF(256) log / exp tables for primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
  var GF_EXP = new Array(512);
  var GF_LOG = new Array(256);
  (function initGF() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) {
      GF_EXP[j] = GF_EXP[j - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(ecCount) {
    var poly = [1];
    for (var i = 0; i < ecCount; i++) {
      var next = new Array(poly.length + 1).fill(0);
      var factor = GF_EXP[i];
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeEC(data, ecCount) {
    var gen = rsGeneratorPoly(ecCount);
    var res = data.slice();
    for (var i = 0; i < ecCount; i++) res.push(0);
    for (var j = 0; j < data.length; j++) {
      var coef = res[j];
      if (coef !== 0) {
        for (var k = 0; k < gen.length; k++) {
          res[j + k] ^= gfMul(gen[k], coef);
        }
      }
    }
    return res.slice(data.length);
  }

  // ISO/IEC 18004 Table 9 — EC Level M (index 0) and L (index 1)
  // Format per version (1..15): [totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
  var RS_TABLE_M = {
    1:  [26,  10, 1, 16, 0, 0],
    2:  [44,  16, 1, 28, 0, 0],
    3:  [70,  26, 1, 44, 0, 0],
    4:  [100, 18, 2, 32, 0, 0],
    5:  [134, 24, 2, 43, 0, 0],
    6:  [172, 16, 4, 27, 0, 0],
    7:  [196, 18, 4, 31, 0, 0],
    8:  [242, 22, 2, 38, 2, 39],
    9:  [292, 22, 3, 36, 2, 37],
    10: [346, 26, 4, 43, 1, 44],
    11: [404, 30, 1, 50, 4, 51],
    12: [466, 22, 6, 36, 2, 37],
    13: [532, 22, 8, 37, 1, 38],
    14: [581, 24, 4, 40, 5, 41],
    15: [655, 24, 5, 41, 5, 42]
  };

  // Alignment pattern centers for versions 1..15 (ISO/IEC 18004 Annex E)
  var ALIGN_POS = {
    1: [],
    2: [6, 18],
    3: [6, 22],
    4: [6, 26],
    5: [6, 30],
    6: [6, 34],
    7: [6, 22, 38],
    8: [6, 24, 42],
    9: [6, 26, 46],
    10: [6, 28, 50],
    11: [6, 30, 54],
    12: [6, 32, 58],
    13: [6, 34, 62],
    14: [6, 26, 46, 66],
    15: [6, 26, 48, 70]
  };

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.from(new TextEncoder().encode(str));
    }
    var out = [];
    var encoded = unescape(encodeURIComponent(str));
    for (var i = 0; i < encoded.length; i++) {
      out.push(encoded.charCodeAt(i));
    }
    return out;
  }

  function chooseVersionM(byteLen) {
    for (var v = 1; v <= 15; v++) {
      var spec = RS_TABLE_M[v];
      var dataCodewords = spec[2] * spec[3] + spec[4] * spec[5];
      var headerBits = 4 + (v >= 10 ? 16 : 8);
      var capacityBytes = Math.floor((dataCodewords * 8 - headerBits) / 8);
      if (byteLen <= capacityBytes) return v;
    }
    throw new Error('QR payload exceeds version 15 capacity (' + byteLen + ' bytes).');
  }

  function encodeDataCodewords(bytes, version) {
    var spec = RS_TABLE_M[version];
    var totalDataCw = spec[2] * spec[3] + spec[4] * spec[5];
    var bits = [];

    function pushBits(val, len) {
      for (var i = len - 1; i >= 0; i--) {
        bits.push((val >>> i) & 1);
      }
    }

    // Mode 0100 (Byte mode)
    pushBits(4, 4);
    pushBits(bytes.length, version >= 10 ? 16 : 8);
    for (var i = 0; i < bytes.length; i++) {
      pushBits(bytes[i], 8);
    }

    var maxBits = totalDataCw * 8;
    var termLen = Math.min(4, maxBits - bits.length);
    pushBits(0, termLen);

    while (bits.length % 8 !== 0) bits.push(0);

    var cw = [];
    for (var b = 0; b < bits.length; b += 8) {
      var byteVal = 0;
      for (var k = 0; k < 8; k++) byteVal = (byteVal << 1) | bits[b + k];
      cw.push(byteVal);
    }

    var padBytes = [0xec, 0x11];
    var padIdx = 0;
    while (cw.length < totalDataCw) {
      cw.push(padBytes[padIdx % 2]);
      padIdx++;
    }
    return cw;
  }

  function interleaveCodewords(dataCw, version) {
    var spec = RS_TABLE_M[version];
    var ecLen = spec[1];
    var g1Count = spec[2], g1Size = spec[3];
    var g2Count = spec[4], g2Size = spec[5];

    var dataBlocks = [];
    var ecBlocks = [];
    var offset = 0;

    for (var i = 0; i < g1Count; i++) {
      var blk = dataCw.slice(offset, offset + g1Size);
      offset += g1Size;
      dataBlocks.push(blk);
      ecBlocks.push(rsComputeEC(blk, ecLen));
    }
    for (var j = 0; j < g2Count; j++) {
      var blk2 = dataCw.slice(offset, offset + g2Size);
      offset += g2Size;
      dataBlocks.push(blk2);
      ecBlocks.push(rsComputeEC(blk2, ecLen));
    }

    var maxDataLen = Math.max(g1Size, g2Size);
    var result = [];
    for (var c = 0; c < maxDataLen; c++) {
      for (var bi = 0; bi < dataBlocks.length; bi++) {
        if (c < dataBlocks[bi].length) result.push(dataBlocks[bi][c]);
      }
    }
    for (var e = 0; e < ecLen; e++) {
      for (var bi2 = 0; bi2 < ecBlocks.length; bi2++) {
        result.push(ecBlocks[bi2][e]);
      }
    }
    return result;
  }

  function bchFormatBits(ecLevelBits, maskPattern) {
    // ecLevelBits: M = 0 (00)
    var data = (ecLevelBits << 3) | maskPattern;
    var d = data << 10;
    var poly = 0x537;
    for (var i = 4; i >= 0; i--) {
      if ((d >>> (i + 10)) & 1) d ^= (poly << i);
    }
    return ((data << 10) | d) ^ 0x5412;
  }

  function bchVersionBits(version) {
    var d = version << 12;
    var poly = 0x1f25;
    for (var i = 5; i >= 0; i--) {
      if ((d >>> (i + 12)) & 1) d ^= (poly << i);
    }
    return (version << 12) | d;
  }

  function buildMatrix(version, interleavedBytes) {
    var size = version * 4 + 17;
    var modules = new Array(size);
    var isFunc = new Array(size);
    for (var r = 0; r < size; r++) {
      modules[r] = new Array(size).fill(false);
      isFunc[r] = new Array(size).fill(false);
    }

    function setFunc(row, col, val) {
      modules[row][col] = Boolean(val);
      isFunc[row][col] = true;
    }

    function drawFinder(top, left) {
      for (var r = -1; r <= 7; r++) {
        for (var c = -1; c <= 7; c++) {
          var rr = top + r, cc = left + c;
          if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
          var inBorder = (r >= 0 && r <= 6 && c >= 0 && c <= 6);
          var dark = inBorder && (
            r === 0 || r === 6 || c === 0 || c === 6 ||
            (r >= 2 && r <= 4 && c >= 2 && c <= 4)
          );
          setFunc(rr, cc, dark);
        }
      }
    }

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (var i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Alignment patterns (skip only the 3 corner positions overlapping finder patterns)
    var centers = ALIGN_POS[version];
    for (var ai = 0; ai < centers.length; ai++) {
      for (var aj = 0; aj < centers.length; aj++) {
        if (
          (ai === 0 && aj === 0) ||
          (ai === 0 && aj === centers.length - 1) ||
          (ai === centers.length - 1 && aj === 0)
        ) {
          continue;
        }
        var cr = centers[ai], cc = centers[aj];
        for (var dr = -2; dr <= 2; dr++) {
          for (var dc = -2; dc <= 2; dc++) {
            var darkA = (Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
            setFunc(cr + dr, cc + dc, darkA);
          }
        }
      }
    }

    // Reserve format info zones + dark module
    for (var k = 0; k < 9; k++) {
      if (k !== 6) {
        setFunc(8, k, false);
        setFunc(k, 8, false);
      }
    }
    for (var k2 = 0; k2 < 8; k2++) {
      setFunc(8, size - 1 - k2, false);
      if (k2 < 7) setFunc(size - 1 - k2, 8, false);
    }
    setFunc(size - 8, 8, true); // Dark module

    // Version info for v >= 7
    if (version >= 7) {
      var vBits = bchVersionBits(version);
      for (var vi = 0; vi < 18; vi++) {
        var bit = Boolean((vBits >>> vi) & 1);
        var a = Math.floor(vi / 3);
        var b = vi % 3;
        setFunc(a, size - 11 + b, bit);
        setFunc(size - 11 + b, a, bit);
      }
    }

    // Place data bits in zig-zag columns
    var bitIdx = 0;
    var totalBits = interleavedBytes.length * 8;
    var dir = -1; // -1 up, +1 down
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var step = 0; step < size; step++) {
        var row = (dir === -1) ? (size - 1 - step) : step;
        for (var lr = 0; lr < 2; lr++) {
          var col = right - lr;
          if (!isFunc[row][col]) {
            var bitVal = false;
            if (bitIdx < totalBits) {
              var byteVal = interleavedBytes[bitIdx >>> 3];
              bitVal = Boolean((byteVal >>> (7 - (bitIdx & 7))) & 1);
              bitIdx++;
            }
            modules[row][col] = bitVal;
          }
        }
      }
      dir = -dir;
    }

    // Evaluate all 8 mask patterns and pick lowest penalty
    var bestMask = 0;
    var bestPenalty = Infinity;
    var bestModules = null;

    for (var mask = 0; mask < 8; mask++) {
      var cand = cloneMatrix(modules);
      applyMask(cand, isFunc, mask);
      applyFormatBits(cand, mask);
      var pen = scorePenalty(cand);
      if (pen < bestPenalty) {
        bestPenalty = pen;
        bestMask = mask;
        bestModules = cand;
      }
    }

    return { size: size, version: version, mask: bestMask, modules: bestModules };
  }

  function cloneMatrix(m) {
    var out = new Array(m.length);
    for (var i = 0; i < m.length; i++) out[i] = m[i].slice();
    return out;
  }

  function maskCondition(mask, r, c) {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2 + (r * c) % 3) === 0;
      case 6: return (((r * c) % 2 + (r * c) % 3) % 2) === 0;
      case 7: return (((r + c) % 2 + (r * c) % 3) % 2) === 0;
      default: return false;
    }
  }

  function applyMask(m, isFunc, mask) {
    var n = m.length;
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (!isFunc[r][c] && maskCondition(mask, r, c)) {
          m[r][c] = !m[r][c];
        }
      }
    }
  }

  function applyFormatBits(m, mask) {
    var n = m.length;
    var fmt = bchFormatBits(0, mask); // EC level M = 00
    for (var k = 0; k < 15; k++) {
      var dark = Boolean((fmt >>> k) & 1);

      // Copy 1: around top-left finder
      if (k < 6) m[k][8] = dark;
      else if (k === 6) m[7][8] = dark;
      else if (k === 7) m[8][8] = dark;
      else if (k === 8) m[8][7] = dark;
      else m[8][14 - k] = dark;

      // Copy 2: top-right & bottom-left
      if (k < 8) m[8][n - 1 - k] = dark;
      else m[n - 15 + k][8] = dark;
    }
  }

  function scorePenalty(m) {
    var n = m.length;
    var penalty = 0;

    // Rule 1: adjacent modules in row/column
    for (var r = 0; r < n; r++) {
      var runR = 1, runC = 1;
      for (var c = 1; c < n; c++) {
        if (m[r][c] === m[r][c - 1]) runR++;
        else {
          if (runR >= 5) penalty += 3 + (runR - 5);
          runR = 1;
        }
        if (m[c][r] === m[c - 1][r]) runC++;
        else {
          if (runC >= 5) penalty += 3 + (runC - 5);
          runC = 1;
        }
      }
      if (runR >= 5) penalty += 3 + (runR - 5);
      if (runC >= 5) penalty += 3 + (runC - 5);
    }

    // Rule 2: 2x2 blocks
    for (var r2 = 0; r2 < n - 1; r2++) {
      for (var c2 = 0; c2 < n - 1; c2++) {
        var v = m[r2][c2];
        if (m[r2][c2 + 1] === v && m[r2 + 1][c2] === v && m[r2 + 1][c2 + 1] === v) {
          penalty += 3;
        }
      }
    }

    // Rule 3: finder-like 1:1:3:1:1 patterns
    for (var r3 = 0; r3 < n; r3++) {
      for (var c3 = 0; c3 <= n - 11; c3++) {
        if (matchFinderLikeRow(m, r3, c3)) penalty += 40;
        if (matchFinderLikeCol(m, c3, r3)) penalty += 40;
      }
    }

    // Rule 4: dark ratio
    var darkCount = 0;
    for (var r4 = 0; r4 < n; r4++) {
      for (var c4 = 0; c4 < n; c4++) {
        if (m[r4][c4]) darkCount++;
      }
    }
    var pct = (darkCount * 100) / (n * n);
    var prev5 = Math.floor(pct / 5) * 5;
    var next5 = prev5 + 5;
    penalty += Math.min(Math.abs(prev5 - 50) / 5, Math.abs(next5 - 50) / 5) * 10;

    return penalty;
  }

  function matchFinderLikeRow(m, r, c) {
    var p1 = [true, false, true, true, true, false, true, false, false, false, false];
    var p2 = [false, false, false, false, true, false, true, true, true, false, true];
    var ok1 = true, ok2 = true;
    for (var i = 0; i < 11; i++) {
      if (m[r][c + i] !== p1[i]) ok1 = false;
      if (m[r][c + i] !== p2[i]) ok2 = false;
    }
    return ok1 || ok2;
  }

  function matchFinderLikeCol(m, r, c) {
    var p1 = [true, false, true, true, true, false, true, false, false, false, false];
    var p2 = [false, false, false, false, true, false, true, true, true, false, true];
    var ok1 = true, ok2 = true;
    for (var i = 0; i < 11; i++) {
      if (m[r + i][c] !== p1[i]) ok1 = false;
      if (m[r + i][c] !== p2[i]) ok2 = false;
    }
    return ok1 || ok2;
  }

  function createQR(text) {
    var bytes = utf8Bytes(String(text || ''));
    var version = chooseVersionM(bytes.length);
    var dataCw = encodeDataCodewords(bytes, version);
    var interleaved = interleaveCodewords(dataCw, version);
    return buildMatrix(version, interleaved);
  }

  function renderQRToCanvas(canvas, text, opts) {
    opts = opts || {};
    var qr = createQR(text);
    var size = qr.size;
    var quiet = opts.quiet !== undefined ? opts.quiet : 4;
    var targetPx = opts.size || 260;
    var totalMods = size + quiet * 2;
    var scale = Math.max(2, Math.floor(targetPx / totalMods));
    var px = totalMods * scale;

    canvas.width = px;
    canvas.height = px;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = opts.light || '#FFFFFF';
    ctx.fillRect(0, 0, px, px);
    ctx.fillStyle = opts.dark || '#0F2244';

    for (var r = 0; r < size; r++) {
      for (var c = 0; c < size; c++) {
        if (qr.modules[r][c]) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
    }
    return qr;
  }

  /**
   * Renders a printable/downloadable high-res PNG label card containing:
   * - Masterscan header bar
   * - Crisp QR Code
   * - Equipment Category:, Machine / Equipment / Model:, Qty / ID No.: directly below QR
   */
  function createEquipmentLabelCanvas(equipment, scanUrl) {
    var W = 680;
    var qrAreaSize = 360;
    var qrCanvas = document.createElement('canvas');
    renderQRToCanvas(qrCanvas, scanUrl, { size: qrAreaSize, quiet: 4, dark: '#0B1D3A', light: '#FFFFFF' });

    // Measure wrapped text lines for category and model
    var tmpCanvas = document.createElement('canvas');
    var tctx = tmpCanvas.getContext('2d');

    function wrapLines(text, maxWidth, font) {
      tctx.font = font;
      var words = String(text || '-').split(/\s+/);
      var lines = [];
      var current = '';
      for (var i = 0; i < words.length; i++) {
        var test = current ? current + ' ' + words[i] : words[i];
        if (tctx.measureText(test).width > maxWidth && current) {
          lines.push(current);
          current = words[i];
        } else {
          current = test;
        }
      }
      if (current) lines.push(current);
      return lines;
    }

    var catLines = wrapLines(equipment.category || '-', W - 96, '600 18px "Segoe UI", Arial, sans-serif');
    var modelLines = wrapLines(equipment.model || '-', W - 96, '700 20px "Segoe UI", Arial, sans-serif');
    var idLines = wrapLines(equipment.qtyId || '-', W - 96, '700 24px Consolas, monospace');

    var detailsHeight =
      26 + // top pad
      22 + catLines.length * 24 + 14 +
      22 + modelLines.length * 26 + 14 +
      22 + idLines.length * 30 + 26;

    var headerH = 74;
    var qrPadY = 26;
    var H = headerH + qrPadY + qrCanvas.height + 20 + detailsHeight + 42;

    var out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    var ctx = out.getContext('2d');

    // Card background + border
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#1F3864';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, W - 4, H - 4);

    // Header band
    ctx.fillStyle = '#1F3864';
    ctx.fillRect(2, 2, W - 4, headerH);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 21px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('MASTERSCAN ENGINEERING PTE LTD', W / 2, 34);
    ctx.fillStyle = '#CBD5E1';
    ctx.font = '500 13px "Segoe UI", Arial, sans-serif';
    ctx.fillText('NDT EQUIPMENT TRACKING QR LABEL  •  GLOBAL #' + (equipment.globalNo || ''), W / 2, 58);

    // QR Code centered
    var qrX = Math.round((W - qrCanvas.width) / 2);
    var qrY = headerH + qrPadY;
    ctx.drawImage(qrCanvas, qrX, qrY);

    // Divider line
    var y = qrY + qrCanvas.height + 18;
    ctx.strokeStyle = '#D9E1EC';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(36, y);
    ctx.lineTo(W - 36, y);
    ctx.stroke();

    // Details block below QR
    y += 28;
    ctx.textAlign = 'left';

    function drawField(label, lines, font, color, lineH) {
      ctx.fillStyle = '#64748B';
      ctx.font = '700 13px "Segoe UI", Arial, sans-serif';
      ctx.fillText(label, 48, y);
      y += 22;
      ctx.fillStyle = color;
      ctx.font = font;
      for (var i = 0; i < lines.length; i++) {
        ctx.fillText(lines[i], 48, y);
        y += lineH;
      }
      y += 10;
    }

    drawField('Equipment Category:', catLines, '600 18px "Segoe UI", Arial, sans-serif', '#1E293B', 24);
    drawField('Machine / Equipment / Model:', modelLines, '700 20px "Segoe UI", Arial, sans-serif', '#0F172A', 26);
    drawField('Qty / ID No.:', idLines, '700 24px Consolas, monospace', '#1F3864', 30);

    // Footer instruction
    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(4, H - 38, W - 8, 34);
    ctx.fillStyle = '#475569';
    ctx.font = '600 12px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Scan with mobile camera to log Equipment EXIT / IN & photo verification', W / 2, H - 16);

    return out;
  }

  global.MasterscanQR = {
    createQR: createQR,
    renderQRToCanvas: renderQRToCanvas,
    createEquipmentLabelCanvas: createEquipmentLabelCanvas
  };
})(typeof window !== 'undefined' ? window : globalThis);
