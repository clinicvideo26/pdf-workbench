/* PDF Workbench — Scan to PDF.
   Take or upload photos of paper documents; each page's edges are found automatically (drag the
   corners to adjust), the page is straightened and cleaned up like a scanner would, and all pages are
   saved together as one PDF. Everything runs in the browser; photos are never uploaded.
   Loaded on demand by tools.js, which provides the page shell. */
(function () {
  "use strict";

  var pages = [], sel = -1, root = null, busy = false;
  var FILTERS = [["doc", "Colour scan (clean)"], ["color", "Original photo"], ["gray", "Greyscale"]];
  var MAX_SIDE = 2200;

  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (k === "text") e.textContent = v; else if (k === "html") e.innerHTML = v;
      else if (k.slice(0, 2) === "on" && typeof v === "function") e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, ""); else if (v !== false && v != null) e.setAttribute(k, v);
    });
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return e;
  }
  function tick() { return new Promise(function (r) { setTimeout(r, 0); }); }
  function say(m, bad) { var s = document.getElementById("scStatus"); if (s) { s.textContent = m || ""; s.classList.toggle("bad", !!bad); } }

  // ---------------- loading a photo (EXIF rotation applied by the browser) ----------------
  function loadImage(file) {
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation:"from-image" })["catch"](function () { return createImageBitmap(file); }).then(toCanvas);
    }
    return new Promise(function (ok, bad) {
      var u = URL.createObjectURL(file), im = new Image();
      im.onload = function () { URL.revokeObjectURL(u); ok(toCanvas(im)); };
      im.onerror = function () { URL.revokeObjectURL(u); bad(new Error("That photo could not be opened.")); };
      im.src = u;
    });
  }
  function toCanvas(src) {
    var w = src.width, h = src.height, k = Math.min(1, MAX_SIDE * 1.4 / Math.max(w, h));
    var cv = document.createElement("canvas"); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
    cv.getContext("2d").drawImage(src, 0, 0, cv.width, cv.height);
    if (src.close) try { src.close(); } catch (e) {}
    return cv;
  }

  // ---------------- finding the page in the photo ----------------
  // Paper is usually the large bright area. Threshold a small blurred copy (Otsu), keep the bright region
  // that holds the centre (or the biggest one), and take its four extreme corners.
  function detect(cv) {
    var W = cv.width, H = cv.height, k = Math.min(1, 480 / Math.max(W, H));
    var w = Math.max(8, Math.round(W * k)), h = Math.max(8, Math.round(H * k));
    var c = document.createElement("canvas"); c.width = w; c.height = h;
    var g = c.getContext("2d"); g.filter = "blur(2px)"; g.drawImage(cv, 0, 0, w, h);
    var d = g.getImageData(0, 0, w, h).data, n = w * h, lum = new Uint8Array(n), hist = new Array(256).fill(0);
    for (var i = 0; i < n; i++) { var v = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000 | 0; lum[i] = v; hist[v]++; }
    var sum = 0; for (i = 0; i < 256; i++) sum += i * hist[i];
    var sumB = 0, wB = 0, best = 0, thr = 128;
    for (i = 0; i < 256; i++) {
      wB += hist[i]; if (!wB) continue; var wF = n - wB; if (!wF) break;
      sumB += i * hist[i]; var mB = sumB / wB, mF = (sum - sumB) / wF, between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; thr = i; }
    }
    var bin = new Uint8Array(n); for (i = 0; i < n; i++) bin[i] = lum[i] > thr ? 1 : 0;
    // connected regions
    var lab = new Int32Array(n), stack = new Int32Array(n), regions = [], id = 0;
    for (var s = 0; s < n; s++) {
      if (!bin[s] || lab[s]) continue;
      id++; var sp = 0, area = 0; stack[sp++] = s; lab[s] = id;
      while (sp) {
        var p = stack[--sp]; area++;
        var x = p % w, y = (p / w) | 0;
        if (x > 0 && bin[p - 1] && !lab[p - 1]) { lab[p - 1] = id; stack[sp++] = p - 1; }
        if (x < w - 1 && bin[p + 1] && !lab[p + 1]) { lab[p + 1] = id; stack[sp++] = p + 1; }
        if (y > 0 && bin[p - w] && !lab[p - w]) { lab[p - w] = id; stack[sp++] = p - w; }
        if (y < h - 1 && bin[p + w] && !lab[p + w]) { lab[p + w] = id; stack[sp++] = p + w; }
      }
      regions.push({ id:id, area:area });
    }
    var centre = lab[((h / 2) | 0) * w + ((w / 2) | 0)], pick = null;
    regions.forEach(function (r) { if (!pick || r.area > pick.area) pick = r; });
    regions.forEach(function (r) { if (r.id === centre && r.area > n * 0.12) pick = r; });
    // nothing usable found, or the paper fills the photo: keep the whole photo (straightened by text angle later)
    var inset = function () { var q0 = [[0, 0], [W, 0], [W, H], [0, H]]; q0.found = false; return q0; };
    if (!pick || pick.area < n * 0.12 || pick.area > n * 0.9) return inset();
    var touch = [0, 0, 0, 0];
    for (var bx = 0; bx < w; bx++) { if (lab[bx] === pick.id) touch[0]++; if (lab[(h - 1) * w + bx] === pick.id) touch[2]++; }
    for (var by = 0; by < h; by++) { if (lab[by * w] === pick.id) touch[3]++; if (lab[by * w + w - 1] === pick.id) touch[1]++; }
    var sides = (touch[0] > w * 0.5) + (touch[2] > w * 0.5) + (touch[1] > h * 0.5) + (touch[3] > h * 0.5);
    if (sides >= 2) return inset();
    // four corners: extremes of x+y and x−y
    var tl = null, tr = null, br = null, bl = null, a = Infinity, b = -Infinity, cc = -Infinity, dd = Infinity;
    for (i = 0; i < n; i++) {
      if (lab[i] !== pick.id) continue;
      x = i % w; y = (i / w) | 0;
      var s1 = x + y, s2 = x - y;
      if (s1 < a) { a = s1; tl = [x, y]; } if (s1 > b) { b = s1; br = [x, y]; }
      if (s2 > cc) { cc = s2; tr = [x, y]; } if (s2 < dd) { dd = s2; bl = [x, y]; }
    }
    var q = [tl, tr, br, bl].map(function (pt) { return [(pt[0] + 0.5) / k, (pt[1] + 0.5) / k]; });
    if (quadArea(q) < W * H * 0.1) return inset();
    q.found = true;
    return q;
  }
  function quadArea(q) {
    var s = 0; for (var i = 0; i < 4; i++) { var a = q[i], b = q[(i + 1) % 4]; s += a[0] * b[1] - b[0] * a[1]; }
    return Math.abs(s) / 2;
  }
  function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

  // ---------------- straightening (perspective warp) ----------------
  // homography mapping the unit square corners (0,0),(1,0),(1,1),(0,1) to the quad
  function squareToQuad(q) {
    var x0 = q[0][0], y0 = q[0][1], x1 = q[1][0], y1 = q[1][1], x2 = q[2][0], y2 = q[2][1], x3 = q[3][0], y3 = q[3][1];
    var dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
    var g = 0, hh = 0;
    if (Math.abs(sx) > 1e-9 || Math.abs(sy) > 1e-9) {
      var den = dx1 * dy2 - dx2 * dy1;
      g = (sx * dy2 - dx2 * sy) / den; hh = (dx1 * sy - sx * dy1) / den;
    }
    return [x1 - x0 + g * x1, x3 - x0 + hh * x3, x0, y1 - y0 + g * y1, y3 - y0 + hh * y3, y0, g, hh];
  }
  // true width:height of the paper, undoing perspective (Zhang & He, "whiteboard scanning"),
  // assuming the camera centre is the middle of the photo. Snaps to A4 when it is close.
  function paperRatio(q, W, H) {
    var top = dist(q[0], q[1]), bottom = dist(q[3], q[2]), left = dist(q[0], q[3]), right = dist(q[1], q[2]);
    var simple = (top + bottom) / Math.max(1, left + right), r = simple;
    try {
      var u0 = W / 2, v0 = H / 2, P = function (p) { return [p[0] - u0, p[1] - v0, 1]; };
      var m1 = P(q[0]), m2 = P(q[1]), m3 = P(q[3]), m4 = P(q[2]);
      var cross = function (a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; };
      var dot = function (a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; };
      var k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3), k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
      var n2 = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 * m2[2] - m1[2]], n3 = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 * m3[2] - m1[2]];
      if (Math.abs(n2[2]) > 1e-6 && Math.abs(n3[2]) > 1e-6) {
        var f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
        if (f2 > 0 && isFinite(f2)) {
          var zr = Math.sqrt((n2[0] * n2[0] + n2[1] * n2[1] + f2 * n2[2] * n2[2]) / (n3[0] * n3[0] + n3[1] * n3[1] + f2 * n3[2] * n3[2]));
          if (isFinite(zr) && zr > 0.2 && zr < 5) r = zr;
        }
      }
    } catch (e) { r = simple; }
    var a4 = 1 / Math.SQRT2;
    if (Math.abs(r - a4) / a4 < 0.08) r = a4; else if (Math.abs(r - 1 / a4) / (1 / a4) < 0.08) r = 1 / a4;
    return r;
  }
  function warp(src, q, rotate) {
    var top = dist(q[0], q[1]), bottom = dist(q[3], q[2]), left = dist(q[0], q[3]), right = dist(q[1], q[2]);
    var ratio = paperRatio(q, src.width, src.height), big = Math.max(top, bottom, left, right);
    var ow = ratio >= 1 ? big : big * ratio, oh = ratio >= 1 ? big / ratio : big, k = Math.min(1, MAX_SIDE / Math.max(ow, oh));
    ow = Math.max(16, Math.round(ow * k)); oh = Math.max(16, Math.round(oh * k));
    var sw = src.width, sh = src.height, sd = src.getContext("2d").getImageData(0, 0, sw, sh).data;
    var out = document.createElement("canvas"); out.width = ow; out.height = oh;
    var og = out.getContext("2d"), od = og.createImageData(ow, oh), o = od.data;
    var m = squareToQuad(q);
    for (var y = 0; y < oh; y++) {
      var v = (y + 0.5) / oh;
      for (var x = 0; x < ow; x++) {
        var u = (x + 0.5) / ow, z = m[6] * u + m[7] * v + 1;
        var X = (m[0] * u + m[1] * v + m[2]) / z - 0.5, Y = (m[3] * u + m[4] * v + m[5]) / z - 0.5;
        var xi = X | 0, yi = Y | 0, fx = X - xi, fy = Y - yi;
        if (xi < 0) { xi = 0; fx = 0; } if (yi < 0) { yi = 0; fy = 0; }
        if (xi >= sw - 1) { xi = sw - 2; fx = 1; } if (yi >= sh - 1) { yi = sh - 2; fy = 1; }
        var i00 = (yi * sw + xi) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4, di = (y * ow + x) * 4;
        for (var c = 0; c < 3; c++) {
          var top2 = sd[i00 + c] + (sd[i10 + c] - sd[i00 + c]) * fx, bot2 = sd[i01 + c] + (sd[i11 + c] - sd[i01 + c]) * fx;
          o[di + c] = top2 + (bot2 - top2) * fy;
        }
        o[di + 3] = 255;
      }
    }
    og.putImageData(od, 0, 0);
    return rotate ? rotateCanvas(out, rotate) : out;
  }
  // angle of the text lines (−8°…8°): the rotation that makes rows of dark pixels sharpest
  function textAngle(cv) {
    var k = Math.min(1, 700 / Math.max(cv.width, cv.height)), w = Math.round(cv.width * k), h = Math.round(cv.height * k);
    var c = document.createElement("canvas"); c.width = w; c.height = h;
    var g = c.getContext("2d"); g.drawImage(cv, 0, 0, w, h);
    var d = g.getImageData(0, 0, w, h).data, pts = [], sum = 0, cnt = 0, i;
    for (i = 0; i < w * h; i++) { sum += d[i * 4 + 1]; cnt++; }
    var mean = sum / cnt;
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) { if (d[(y * w + x) * 4 + 1] < mean * 0.6) pts.push(x - w / 2, y - h / 2); }
    if (pts.length < 200) return 0;
    var best = 0, bestScore = -1;
    function score(a) {
      var rad = a * Math.PI / 180, ca = Math.cos(rad), sa = Math.sin(rad), bins = new Float32Array(h * 2 + 4), off = h + 2;
      for (var j = 0; j < pts.length; j += 2) { var yy = Math.round(-pts[j] * sa + pts[j + 1] * ca) + off; if (yy >= 0 && yy < bins.length) bins[yy]++; }
      var sq = 0; for (var b = 0; b < bins.length; b++) sq += bins[b] * bins[b];
      return sq;
    }
    for (var a = -8; a <= 8; a += 0.5) { var sc = score(a); if (sc > bestScore) { bestScore = sc; best = a; } }
    for (a = best - 0.45; a <= best + 0.45; a += 0.1) { sc = score(a); if (sc > bestScore) { bestScore = sc; best = a; } }
    return Math.abs(best) < 0.3 ? 0 : best;
  }
  function rotateFine(cv, deg) {
    if (!deg) return cv;
    var r = document.createElement("canvas"); r.width = cv.width; r.height = cv.height;
    var g = r.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, r.width, r.height);
    // edge colour fill: sample the page's own light tone so corners don't show as white wedges on tinted paper
    g.translate(r.width / 2, r.height / 2); g.rotate(-deg * Math.PI / 180); g.drawImage(cv, -cv.width / 2, -cv.height / 2);
    g.setTransform(1, 0, 0, 1, 0, 0);   // later steps draw on this canvas in plain pixel coordinates
    return r;
  }
  function rotateCanvas(cv, deg) {
    deg = ((deg % 360) + 360) % 360; if (!deg) return cv;
    var r = document.createElement("canvas"), sideways = deg === 90 || deg === 270;
    r.width = sideways ? cv.height : cv.width; r.height = sideways ? cv.width : cv.height;
    var g = r.getContext("2d"); g.translate(r.width / 2, r.height / 2); g.rotate(deg * Math.PI / 180); g.drawImage(cv, -cv.width / 2, -cv.height / 2);
    g.setTransform(1, 0, 0, 1, 0, 0);   // later steps draw on this canvas in plain pixel coordinates
    return r;
  }

  // ---------------- clean-up filters ----------------
  // "Clean document": divide out uneven lighting and shadows (estimated from a heavily blurred copy),
  // so paper turns white and ink stays dark; black & white thresholds that result.
  function applyFilter(cv, kind) {
    if (kind === "color") return cv;
    var w = cv.width, h = cv.height, g = cv.getContext("2d"), img = g.getImageData(0, 0, w, h), d = img.data, n = w * h, i;
    // 1. paper colour around every pixel: the brightest value within a window a little wider than a letter
    //    stroke (a "closing"), so ink disappears from it but shadows, creases and tints stay in it
    var rad = Math.max(6, Math.round(Math.max(w, h) / 110));
    var bg = paperMap(d, w, h, rad);
    // 2. where that estimate sits inside big dark print (logo, bold heading, thick lines), use a wider one
    var wide = paperMap(d, w, h, rad * 4), hist = new Uint32Array(256);
    for (i = 0; i < n; i += 7) hist[(wide[i * 3] * 0.3 + wide[i * 3 + 1] * 0.59 + wide[i * 3 + 2] * 0.11) | 0]++;
    var tot = 0; for (i = 0; i < 256; i++) tot += hist[i];
    var acc = 0, paper = 220; for (i = 255; i >= 0; i--) { acc += hist[i]; if (acc > tot * 0.5) { paper = i; break; } }
    var es = edgeStrips(cv);
    for (i = 0; i < n; i++) {
      var o = i * 4, b = i * 3;
      if (es && es.m[(((i / w) | 0) * es.sy | 0) * es.w + (((i % w) * es.sx) | 0)]) { d[o] = d[o + 1] = d[o + 2] = 255; continue; }
      var br = bg[b], bgc = bg[b + 1], bb = bg[b + 2];
      if (br * 0.3 + bgc * 0.59 + bb * 0.11 < paper * 0.55) { br = wide[b]; bgc = wide[b + 1]; bb = wide[b + 2]; }
      // divide out lighting and the paper's tint: paper becomes neutral white
      var r = d[o] * 255 / Math.max(24, br), gg = d[o + 1] * 255 / Math.max(24, bgc), bl = d[o + 2] * 255 / Math.max(24, bb);
      if (r > 255) r = 255; if (gg > 255) gg = 255; if (bl > 255) bl = 255;
      var L = r * 0.3 + gg * 0.59 + bl * 0.11, sat = Math.max(r, gg, bl) - Math.min(r, gg, bl);
      // 3. tone: near-white -> white (removes greys, smudges, show-through); ink -> deeper
      var L2 = ink(L);
      if (kind === "doc") {
        // colour scan: paper goes white, every ink keeps its own colour (blue pen, stamps, logo), deepened
        if (L2 >= 255) { d[o] = d[o + 1] = d[o + 2] = 255; }
        else if (sat > 16) {
          // coloured ink (blue pen, rubber stamps, logo): darken less and strengthen the colour, so a blue
          // signature stays blue instead of turning black along with the print
          var Lc = Math.max(L2, L * 0.7), boost = 1.9;
          d[o] = clamp(Lc + (r - L) * boost); d[o + 1] = clamp(Lc + (gg - L) * boost); d[o + 2] = clamp(Lc + (bl - L) * boost);
        } else {
          var k = L > 1 ? L2 / L : 1; d[o] = clamp(r * k); d[o + 1] = clamp(gg * k); d[o + 2] = clamp(bl * k);
        }
      } else if (kind === "gray") {
        d[o] = d[o + 1] = d[o + 2] = L2;
      } else {                                 // black & white, with a soft edge so letters aren't jagged
        var v = L < 150 ? 0 : L > 195 ? 255 : (L - 150) * 255 / 45;
        d[o] = d[o + 1] = d[o + 2] = v;
      }
    }
    g.putImageData(img, 0, 0);
    if (kind === "doc" || kind === "gray") sharpen(cv, 0.55);
    edgeBands(cv);
    removeHoles(cv);
    return cv;
  }
  // Shadows and edges of other sheets survive as flat grey bands hugging the border. Ink is mostly
  // black-or-white, a band is mostly mid-grey: walk in from each edge, segment by segment, and whiten
  // lines while they are mostly mid-grey. Stops at the first line that looks like paper or print.
  function edgeBands(cv) {
    var w = cv.width, h = cv.height, g = cv.getContext("2d"), img = g.getImageData(0, 0, w, h), d = img.data;
    var maxIn = Math.round(Math.min(w, h) * 0.06), seg = Math.max(24, Math.round(Math.max(w, h) / 70));
    function dark(x0, y0, dx, dy, len) {       // fraction of non-paper pixels along a short line
      var m = 0, x = x0, y = y0;
      for (var t = 0; t < len; t++, x += dx, y += dy) { var o = (y * w + x) * 4; if (d[o] * 0.3 + d[o + 1] * 0.59 + d[o + 2] * 0.11 < 238) m++; }
      return m / len;
    }
    function wipe(x0, y0, dx, dy, len) { for (var t = 0, x = x0, y = y0; t < len; t++, x += dx, y += dy) { var o = (y * w + x) * 4; d[o] = d[o + 1] = d[o + 2] = 255; } }
    // walk in from the edge through lines that are either blank or band (mostly non-paper); stop at the
    // first line that looks like print (some ink, mostly paper) or after a run of blank lines past a band
    function depthOf(line) {
      var last = 0, blank = 0;
      for (var k = 0; k < maxIn; k++) {
        var f = line(k);
        if (f > 0.4) { last = k + 1; blank = 0; }
        else if (f < 0.03) { if (++blank > (last ? 6 : 10)) break; }   // a band must start near the edge
        else break;
      }
      return last;
    }
    // the outermost sliver of a photo is never content, only paper edges and shadows: always white
    var fr = Math.round(Math.min(w, h) * 0.018), x, y;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      if (x >= fr && x < w - fr && y >= fr && y < h - fr) { x = w - fr - 1; continue; }
      var q = (y * w + x) * 4; d[q] = d[q + 1] = d[q + 2] = 255;
    }
    var s0, s1, i, depth, L;
    for (s0 = 0; s0 < h; s0 += seg) {
      s1 = Math.min(h, s0 + seg); L = s1 - s0;
      depth = depthOf(function (k) { return dark(k, s0, 0, 1, L); });
      for (i = 0; i < depth; i++) wipe(i, s0, 0, 1, L);
      depth = depthOf(function (k) { return dark(w - 1 - k, s0, 0, 1, L); });
      for (i = 0; i < depth; i++) wipe(w - 1 - i, s0, 0, 1, L);
    }
    for (s0 = 0; s0 < w; s0 += seg) {
      s1 = Math.min(w, s0 + seg); L = s1 - s0;
      depth = depthOf(function (k) { return dark(s0, k, 1, 0, L); });
      for (i = 0; i < depth; i++) wipe(s0, i, 1, 0, L);
      depth = depthOf(function (k) { return dark(s0, h - 1 - k, 1, 0, L); });
      for (i = 0; i < depth; i++) wipe(s0, h - 1 - i, 1, 0, L);
    }
    g.putImageData(img, 0, 0);
  }
  function clamp(v) { return v < 0 ? 0 : v > 255 ? 255 : v; }
  // tone curve after lighting is removed: paper (>= 212) is pure white; ink is darkened smoothly
  // thin serif print comes out of lighting-correction only a little darker than paper, so the curve is
  // steep: anything clearly below paper is pulled hard towards black, with a short soft knee near white
  function ink(L) {
    if (L >= 232) return 255;
    if (L >= 222) return 255 - (232 - L) * 2.2;            // knee: faint grain stays nearly white
    var v = 233 - (222 - L) * 3.1;                          // 200 -> 165, 180 -> 103, 160 -> 41
    return v < 0 ? 0 : v;
  }
  // brightest colour within a square of radius r (separable max filter), then lightly smoothed
  // paper colour: a "closing" (brightest within r, then darkest within r) per channel. Thin dark print
  // vanishes, while the sharp edge of a fold or a shadow stays exactly where it is, so dividing by it
  // leaves no dark streak beside creases. A short blur then hides the blockiness.
  function paperMap(d, w, h, r) {
    var n = w * h, a = new Uint8ClampedArray(n * 3), i;
    for (i = 0; i < n; i++) { a[i * 3] = d[i * 4]; a[i * 3 + 1] = d[i * 4 + 1]; a[i * 3 + 2] = d[i * 4 + 2]; }
    a = rankFilter(rankFilter(a, w, h, r, true), w, h, r, false);
    return boxBlur3(a, w, h, Math.max(2, Math.round(r / 3)));
  }
  function rankFilter(src, w, h, r, isMax) {     // separable max/min over a (2r+1) square, O(n) with deques
    var t = new Uint8ClampedArray(src.length), out = new Uint8ClampedArray(src.length), x, y, c;
    function better(a, b) { return isMax ? a >= b : a <= b; }
    var q = new Int32Array(Math.max(w, h) + 2 * r + 2);
    for (y = 0; y < h; y++) for (c = 0; c < 3; c++) {
      var hd = 0, tl = 0, row = y * w;
      for (x = 0; x < w + r; x++) {
        if (x < w) { var v = src[(row + x) * 3 + c]; while (tl > hd && better(v, src[(row + q[tl - 1]) * 3 + c])) tl--; q[tl++] = x; }
        var cx = x - r; if (cx < 0) continue;
        while (q[hd] < cx - r) hd++;
        t[(row + cx) * 3 + c] = src[(row + q[hd]) * 3 + c];
      }
    }
    for (x = 0; x < w; x++) for (c = 0; c < 3; c++) {
      var hd2 = 0, tl2 = 0;
      for (y = 0; y < h + r; y++) {
        if (y < h) { var v2 = t[(y * w + x) * 3 + c]; while (tl2 > hd2 && better(v2, t[(q[tl2 - 1] * w + x) * 3 + c])) tl2--; q[tl2++] = y; }
        var cy = y - r; if (cy < 0) continue;
        while (q[hd2] < cy - r) hd2++;
        out[(cy * w + x) * 3 + c] = t[(q[hd2] * w + x) * 3 + c];
      }
    }
    return out;
  }
  function boxBlur3(a, w, h, r) {
    var t = new Float32Array(a.length), o = new Uint8ClampedArray(a.length), x, y, c, s, k = 2 * r + 1;
    for (y = 0; y < h; y++) for (c = 0; c < 3; c++) {
      s = 0; for (x = -r; x <= r; x++) s += a[(y * w + Math.min(w - 1, Math.max(0, x))) * 3 + c];
      for (x = 0; x < w; x++) {
        t[(y * w + x) * 3 + c] = s / k;
        s += a[(y * w + Math.min(w - 1, x + r + 1)) * 3 + c] - a[(y * w + Math.max(0, x - r)) * 3 + c];
      }
    }
    for (x = 0; x < w; x++) for (c = 0; c < 3; c++) {
      s = 0; for (y = -r; y <= r; y++) s += t[(Math.min(h - 1, Math.max(0, y)) * w + x) * 3 + c];
      for (y = 0; y < h; y++) {
        o[(y * w + x) * 3 + c] = s / k;
        s += t[(Math.min(h - 1, y + r + 1) * w + x) * 3 + c] - t[(Math.max(0, y - r) * w + x) * 3 + c];
      }
    }
    return o;
  }
  function sharpen(cv, amount) {
    var w = cv.width, h = cv.height, g = cv.getContext("2d"), img = g.getImageData(0, 0, w, h), d = img.data;
    var b = document.createElement("canvas"); b.width = w; b.height = h;
    var bg = b.getContext("2d"); bg.filter = "blur(1px)"; bg.drawImage(cv, 0, 0);
    var bd = bg.getImageData(0, 0, w, h).data;
    for (var i = 0; i < d.length; i += 4) {
      if (d[i] === 255 && d[i + 1] === 255 && d[i + 2] === 255) continue;
      d[i] = clamp(d[i] + (d[i] - bd[i]) * amount); d[i + 1] = clamp(d[i + 1] + (d[i + 1] - bd[i + 1]) * amount); d[i + 2] = clamp(d[i + 2] + (d[i + 2] - bd[i + 2]) * amount);
    }
    g.putImageData(img, 0, 0);
  }
  function paperEstimate(cv, cells, r, blurPx, src) {
    var w = cv.width, h = cv.height, cs = Math.max(2, Math.round(Math.max(w, h) / cells));
    var sw = Math.ceil(w / cs), sh = Math.ceil(h / cs), cm = new Uint8ClampedArray(sw * sh * 4), x, y, c;
    var d = src || cv.getContext("2d").getImageData(0, 0, w, h).data;
    for (y = 0; y < h; y++) {
      var row = ((y / cs) | 0) * sw;
      for (x = 0; x < w; x++) {
        var o = (y * w + x) * 4, t = (row + ((x / cs) | 0)) * 4;
        if (d[o] > cm[t]) cm[t] = d[o]; if (d[o + 1] > cm[t + 1]) cm[t + 1] = d[o + 1]; if (d[o + 2] > cm[t + 2]) cm[t + 2] = d[o + 2];
      }
    }
    var mx = new Uint8ClampedArray(cm.length);
    for (y = 0; y < sh; y++) for (x = 0; x < sw; x++) {
      var t2 = (y * sw + x) * 4;
      for (c = 0; c < 3; c++) {
        var best = 0;
        for (var yy = Math.max(0, y - r); yy <= Math.min(sh - 1, y + r); yy++)
          for (var xx = Math.max(0, x - r); xx <= Math.min(sw - 1, x + r); xx++) { var v = cm[(yy * sw + xx) * 4 + c]; if (v > best) best = v; }
        mx[t2 + c] = best;
      }
      mx[t2 + 3] = 255;
    }
    var s = document.createElement("canvas"); s.width = sw; s.height = sh;
    s.getContext("2d").putImageData(new ImageData(mx, sw, sh), 0, 0);
    var b = document.createElement("canvas"); b.width = w; b.height = h;
    var bgc = b.getContext("2d"); bgc.imageSmoothingQuality = "high"; bgc.filter = "blur(" + blurPx + "px)";
    bgc.drawImage(s, 0, 0, sw * cs, sh * cs);
    return bgc.getImageData(0, 0, w, h).data;
  }
  function borderMask(cv) {
    var k = Math.min(1, 420 / Math.max(cv.width, cv.height)), w = Math.max(4, Math.round(cv.width * k)), h = Math.max(4, Math.round(cv.height * k));
    var c = document.createElement("canvas"); c.width = w; c.height = h;
    var g = c.getContext("2d"); g.filter = "blur(1px)"; g.drawImage(cv, 0, 0, w, h);
    var d = g.getImageData(0, 0, w, h).data, n = w * h, L = new Uint8Array(n), hist = new Uint32Array(256), i;
    for (i = 0; i < n; i++) { L[i] = (d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11) | 0; hist[L[i]]++; }
    var acc = 0, paper = 255; for (i = 255; i >= 0; i--) { acc += hist[i]; if (acc > n * 0.35) { paper = i; break; } }
    var thr = paper * 0.62, m = new Uint8Array(n), st = new Int32Array(n), sp = 0;
    function seed(p) { if (!m[p] && L[p] < thr) { m[p] = 1; st[sp++] = p; } }
    for (var x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
    for (var y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (sp) {
      var p = st[--sp], px = p % w, py = (p / w) | 0;
      if (px > 0) seed(p - 1); if (px < w - 1) seed(p + 1); if (py > 0) seed(p - w); if (py < h - 1) seed(p + w);
    }
    var cnt = 0; for (i = 0; i < n; i++) cnt += m[i];
    if (cnt < n * 0.004) return null;
    // grow by one cell so the soft edge of the dark area goes too
    var m2 = new Uint8Array(n);
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      var on = 0; for (var yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1) && !on; yy++) for (var xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) if (m[yy * w + xx]) { on = 1; break; }
      m2[y * w + x] = on;
    }
    // local brightness of the dark area, used instead of the paper's when cleaning it (keeps any text inside it)
    var lb = document.createElement("canvas"); lb.width = w; lb.height = h;
    var lg = lb.getContext("2d"); lg.filter = "blur(3px)"; lg.drawImage(cv, 0, 0, w, h);
    var ld = lg.getImageData(0, 0, w, h).data, loc = new Uint8Array(n);
    for (i = 0; i < n; i++) loc[i] = Math.max(L[i], (ld[i * 4] * 0.3 + ld[i * 4 + 1] * 0.59 + ld[i * 4 + 2] * 0.11) | 0);
    return { w:w, h:h, m:m2, loc:loc, sx:w / cv.width, sy:h / cv.height };
  }
  // punch holes: small round dark blobs near the left, right or top edge -> painted white
  function removeHoles(cv) {
    var W = cv.width, H = cv.height, k = Math.min(1, 500 / Math.max(W, H)), w = Math.round(W * k), h = Math.round(H * k);
    var c = document.createElement("canvas"); c.width = w; c.height = h;
    var g = c.getContext("2d"); g.drawImage(cv, 0, 0, w, h);
    var d = g.getImageData(0, 0, w, h).data, n = w * h, dark = new Uint8Array(n), lab = new Int32Array(n), st = new Int32Array(n), i;
    var L = new Uint8Array(n);
    for (i = 0; i < n; i++) { L[i] = (d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11) | 0; dark[i] = L[i] < 240 ? 1 : 0; }
    var holes = [], id = 0, minD = w * 0.016, maxD = w * 0.055;
    for (var s0 = 0; s0 < n; s0++) {
      if (!dark[s0] || lab[s0]) continue;
      id++; var sp = 0, area = 0, x0 = w, x1 = 0, y0 = h, y1 = 0, minL = 255; st[sp++] = s0; lab[s0] = id;
      while (sp) {
        var p = st[--sp], x = p % w, y = (p / w) | 0; area++; if (L[p] < minL) minL = L[p];
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && dark[p - 1] && !lab[p - 1]) { lab[p - 1] = id; st[sp++] = p - 1; }
        if (x < w - 1 && dark[p + 1] && !lab[p + 1]) { lab[p + 1] = id; st[sp++] = p + 1; }
        if (y > 0 && dark[p - w] && !lab[p - w]) { lab[p - w] = id; st[sp++] = p - w; }
        if (y < h - 1 && dark[p + w] && !lab[p + w]) { lab[p + w] = id; st[sp++] = p + w; }
      }
      var bw = x1 - x0 + 1, bh = y1 - y0 + 1, dia = (bw + bh) / 2, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      var round = bw / bh > 0.75 && bw / bh < 1.33 && area / (Math.PI * dia * dia / 4) > 0.72;
      var nearEdge = cx < w * 0.1 || cx > w * 0.9;
      // a faint grey ghost (a hole after cleaning: only its shadow is left) - printed ink is far darker
      var outer = cx < w * 0.07 || cx > w * 0.93;   // the strip where binder holes sit, outside any text margin
      var faint = (minL > 140 || (outer && minL > 50)) && Math.max(bw, bh) <= maxD && Math.max(bw, bh) >= 2;
      if (!nearEdge || dia > maxD) continue;
      if (!faint) {
      if (!(round && dia >= minD)) continue;
      // solid inside (letters like o, e, N have gaps) ...
      var inDark = 0, inTot = 0, ri = dia * 0.35;
      for (var iy = Math.round(cy - ri); iy <= Math.round(cy + ri); iy++) for (var ix = Math.round(cx - ri); ix <= Math.round(cx + ri); ix++) {
        if (ix < 0 || iy < 0 || ix >= w || iy >= h || (ix - cx) * (ix - cx) + (iy - cy) * (iy - cy) > ri * ri) continue;
        inTot++; if (L[iy * w + ix] < 205) inDark++;
      }
      if (!inTot || inDark / inTot < 0.92) continue;
      }
      if (dia < 1) dia = 1;
      // ... and alone on blank paper: nothing dark anywhere within about two widths (words have neighbours)
      var light = 0, tot = 0, r1 = dia * 0.75, r2 = dia * 2.2;
      for (var a = 0; a < 64; a++) for (var rr = r1; rr <= r2; rr += Math.max(1, (r2 - r1) / 6)) {
        var px = Math.round(cx + Math.cos(a * Math.PI / 32) * rr), py = Math.round(cy + Math.sin(a * Math.PI / 32) * rr);
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        tot++; if (L[py * w + px] > 238) light++;
      }
      if (tot && light / tot > 0.95) holes.push([cx / k, cy / k, dia / k]);
    }
    if (!holes.length) return;
    var G = cv.getContext("2d");
    G.save(); G.setTransform(1, 0, 0, 1, 0, 0); G.filter = "none"; G.globalAlpha = 1; G.globalCompositeOperation = "source-over";
    G.fillStyle = "#fff";
    holes.forEach(function (hh) { G.beginPath(); G.arc(hh[0], hh[1], hh[2] * 0.75 + 3, 0, Math.PI * 2); G.fill(); });
    G.restore();
  }
  // grey bands along the photo's edges (table, the next sheet, the paper's own edge in shadow):
  // walk in from each edge, band by band, while the strip is clearly darker than the paper and colourless
  function edgeStrips(cv) {
    var k = Math.min(1, 360 / Math.max(cv.width, cv.height)), w = Math.max(8, Math.round(cv.width * k)), h = Math.max(8, Math.round(cv.height * k));
    var c = document.createElement("canvas"); c.width = w; c.height = h;
    var g = c.getContext("2d"); g.drawImage(cv, 0, 0, w, h);
    var d = g.getImageData(0, 0, w, h).data, n = w * h, L = new Uint8Array(n), S = new Uint8Array(n), hist = new Uint32Array(256), i;
    for (i = 0; i < n; i++) {
      var r = d[i * 4], gg = d[i * 4 + 1], b = d[i * 4 + 2];
      L[i] = (r * 0.3 + gg * 0.59 + b * 0.11) | 0; S[i] = Math.max(r, gg, b) - Math.min(r, gg, b); hist[L[i]]++;
    }
    var acc = 0, paper = 255; for (i = 255; i >= 0; i--) { acc += hist[i]; if (acc > n * 0.35) { paper = i; break; } }
    var lim = paper * 0.84, m = new Uint8Array(n), B = 24;
    function seg(vals) { vals.sort(function (a, b) { return a - b; }); return vals[(vals.length * 0.6) | 0]; }
    function stripLine(get, len, depth, set) {        // from the edge inward, stop at the first paper-like line
      for (var t = 0; t < depth; t++) {
        var vs = [], sat = 0; for (var u = 0; u < len.n; u++) { var p = get(t, u); vs.push(L[p]); sat += S[p]; }
        if (seg(vs) >= lim || sat / len.n > 22) break;
        for (u = 0; u < len.n; u++) set(get(t, u));
      }
    }
    var mark = function (p) { m[p] = 1; };
    for (var bi = 0; bi < B; bi++) {
      var y0 = Math.floor(h * bi / B), y1 = Math.floor(h * (bi + 1) / B), x0 = Math.floor(w * bi / B), x1 = Math.floor(w * (bi + 1) / B);
      var rows = { n:Math.max(1, y1 - y0) }, cols = { n:Math.max(1, x1 - x0) };
      stripLine(function (t, u) { return (y0 + u) * w + t; }, rows, Math.round(w * 0.14), mark);              // left
      stripLine(function (t, u) { return (y0 + u) * w + (w - 1 - t); }, rows, Math.round(w * 0.14), mark);    // right
      stripLine(function (t, u) { return t * w + x0 + u; }, cols, Math.round(h * 0.09), mark);                // top
      stripLine(function (t, u) { return (h - 1 - t) * w + x0 + u; }, cols, Math.round(h * 0.09), mark);      // bottom
    }
    var cnt = 0; for (i = 0; i < n; i++) cnt += m[i];
    if (!cnt) return null;
    // widen by a pixel so the soft inner edge of the band goes too
    var m2 = new Uint8Array(n);
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      var on = 0; for (var yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1) && !on; yy++) for (var xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) if (m[yy * w + xx]) { on = 1; break; }
      m2[y * w + x] = on;
    }
    return { w:w, h:h, m:m2, sx:w / cv.width, sy:h / cv.height };
  }
  function curve(v) { v = (v - 18) * 1.12; return v > 238 ? 255 : v < 0 ? 0 : v; }

  function render(pg) {
    var straight = warp(pg.src, pg.quad, 0);
    if (pg.quad.found === false) {
      if (pg.skew == null) pg.skew = textAngle(straight);
      straight = rotateFine(straight, pg.skew);
    }
    if (pg.rotate) straight = rotateCanvas(straight, pg.rotate);
    pg.out = applyFilter(straight, pg.filter);
    var t = document.createElement("canvas"), k = 220 / Math.max(pg.out.width, pg.out.height);
    t.width = Math.max(1, Math.round(pg.out.width * k)); t.height = Math.max(1, Math.round(pg.out.height * k));
    t.getContext("2d").drawImage(pg.out, 0, 0, t.width, t.height);
    pg.thumb = t.toDataURL("image/jpeg", 0.8);
    return pg;
  }

  // ---------------- PDF ----------------
  function makePdf() {
    var A4 = [595.28, 841.89];
    return PDFLib.PDFDocument.create().then(function (doc) {
      var chain = Promise.resolve();
      pages.forEach(function (pg) {
        chain = chain.then(function () {
          return new Promise(function (ok) { pg.out.toBlob(ok, "image/jpeg", pg.filter === "bw" ? 0.82 : 0.8); })
            .then(function (b) { return b.arrayBuffer(); })
            .then(function (buf) { return doc.embedJpg(new Uint8Array(buf)); })
            .then(function (img) {
              var land = img.width > img.height, pw = land ? A4[1] : A4[0], ph = land ? A4[0] : A4[1];
              var r = img.height / img.width, near = Math.abs(r - ph / pw) / (ph / pw) < 0.18;
              if (!near) ph = pw * r;      // receipts, slips and odd sizes keep their own shape
              var page = doc.addPage([pw, ph]), s = Math.min(pw / img.width, ph / img.height), w = img.width * s, h = img.height * s;
              page.drawImage(img, { x:(pw - w) / 2, y:(ph - h) / 2, width:w, height:h });
            });
        });
      });
      return chain.then(function () { doc.setTitle("Scan"); doc.setProducer("PDF Workbench"); return doc.save(); });
    });
  }

  // ---------------- UI ----------------
  function css() {
    if (document.getElementById("scCss")) return;
    var s = el("style", { id:"scCss" });
    s.textContent = [
      ".sc-wrap{max-width:1100px;margin:0 auto;padding:26px 20px 60px}",
      ".sc-wrap h1{font:800 clamp(26px,4vw,36px)/1.05 var(--font-display);letter-spacing:-.02em;margin:0 0 6px}",
      ".sc-lede{color:var(--ink-soft);margin:0 0 18px;font-size:15.5px;max-width:62ch}",
      ".sc-add{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:16px}",
      ".sc-grid{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:22px;align-items:start}",
      "@media (max-width:860px){.sc-grid{grid-template-columns:1fr}}",
      ".sc-stage{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px;min-height:280px;position:relative}",
      ".sc-edit{position:relative;touch-action:none;user-select:none;margin:0 auto;max-width:100%}",
      ".sc-edit canvas{display:block;width:100%;height:auto;border-radius:4px}",
      ".sc-h{position:absolute;width:30px;height:30px;margin:-15px 0 0 -15px;border-radius:50%;background:rgba(15,123,95,.18);border:2.5px solid var(--accent);cursor:grab;touch-action:none}",
      ".sc-h:active{cursor:grabbing;background:rgba(15,123,95,.35)}",
      ".sc-tools{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px}",
      ".sc-tools select{font:500 14px var(--font-ui);border:1px solid var(--line);border-radius:8px;padding:7px 9px;background:var(--panel);color:var(--ink)}",
      ".sc-side h2{font:700 16px var(--font-ui);margin:0 0 10px}",
      ".sc-list{display:flex;flex-direction:column;gap:10px}",
      ".sc-pg{display:flex;gap:10px;align-items:center;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:8px;cursor:pointer}",
      ".sc-pg.on{border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-wash)}",
      ".sc-pg img{width:64px;height:84px;object-fit:contain;background:#f3f4f1;border-radius:4px;flex:none}",
      ".sc-pg .n{font-weight:700;font-size:14px}",
      ".sc-pg .b{display:flex;gap:4px;margin-left:auto}",
      ".sc-pg .b button{border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:7px;width:30px;height:30px;cursor:pointer;font-size:14px}",
      ".sc-pg .b button:hover{border-color:var(--accent);color:var(--accent)}",
      ".sc-empty{display:grid;place-items:center;text-align:center;color:var(--ink-soft);min-height:250px;font-size:15px;line-height:1.5;padding:20px}",
      ".sc-save{margin-top:16px;display:flex;flex-direction:column;gap:8px}",
      ".sc-status{min-height:1.2em;font-size:13.5px;color:var(--ink-soft)}.sc-status.bad{color:var(--danger)}"
    ].join("\n");
    document.head.appendChild(s);
  }

  function mount(container) {
    css(); root = container; root.textContent = "";
    var cam = el("input", { type:"file", accept:"image/*", capture:"environment", hidden:true });
    var pick = el("input", { type:"file", accept:"image/*", multiple:true, hidden:true });
    [cam, pick].forEach(function (inp) { inp.addEventListener("change", function () { var f = Array.prototype.slice.call(inp.files || []); inp.value = ""; add(f); }); });
    var wrap = el("div", { "class":"sc-wrap" }, [
      el("h1", { text:"Scan to PDF" }),
      el("p", { "class":"sc-lede", text:"Take or upload photos of paper documents. Each page is found, straightened and cleaned up like a scanner, then all pages are saved as one PDF. Your photos stay on this device." }),
      el("div", { "class":"sc-add" }, [
        el("button", { "class":"st-btn primary", type:"button", text:"Take a photo", onclick:function () { cam.click(); } }),
        el("button", { "class":"st-btn", type:"button", text:"Choose photos", onclick:function () { pick.click(); } }),
        cam, pick
      ]),
      el("div", { "class":"sc-grid" }, [
        el("div", { "class":"sc-stage", id:"scStage" }),
        el("aside", { "class":"sc-side" }, [
          el("h2", { id:"scCount", text:"Pages" }),
          el("div", { "class":"sc-list", id:"scList" }),
          el("div", { "class":"sc-save" }, [
            el("button", { "class":"st-btn primary", type:"button", id:"scSave", text:"Save as PDF", onclick:save }),
            el("button", { "class":"st-btn", type:"button", id:"scEdit", text:"Open in editor", title:"Add text, sign, or make the text searchable", onclick:openEditor }),
            el("div", { "class":"sc-status", id:"scStatus", role:"status", "aria-live":"polite" })
          ])
        ])
      ])
    ]);
    root.appendChild(wrap);
    // drop photos anywhere on the page
    root.addEventListener("dragover", function (e) { e.preventDefault(); });
    root.addEventListener("drop", function (e) {
      e.preventDefault(); e.stopPropagation();
      add(Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || []));
    }, true);
    paint();
  }

  function add(files) {
    files = files.filter(function (f) { return /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name); });
    if (!files.length) { say("Choose photos (JPG or PNG).", true); return; }
    busy = true; say("Reading " + files.length + " photo" + (files.length > 1 ? "s" : "") + "…");
    var chain = Promise.resolve(), added = 0;
    files.forEach(function (f) {
      chain = chain.then(function () { return loadImage(f); }).then(function (cv) {
        return tick().then(function () {
          var pg = { src:cv, quad:detect(cv), rotate:0, filter:"doc", name:f.name };
          render(pg); pages.push(pg); added++; sel = pages.length - 1; paint();
        });
      })["catch"](function (e) {
        say((/heic|heif/i.test(f.name) ? "HEIC photos can't be opened in this browser. Set the camera to JPG (Most compatible) or choose another photo." : "Could not open " + f.name + ": " + (e.message || e)), true);
      });
    });
    chain.then(function () { busy = false; if (added) say(added + " page" + (added > 1 ? "s" : "") + " added. Drag the corners if the edges aren't right."); });
  }

  function paint() {
    var list = document.getElementById("scList"), stage = document.getElementById("scStage");
    if (!list) return;
    document.getElementById("scCount").textContent = pages.length ? pages.length + " page" + (pages.length > 1 ? "s" : "") : "Pages";
    document.getElementById("scSave").disabled = !pages.length;
    document.getElementById("scEdit").disabled = !pages.length;
    list.textContent = "";
    pages.forEach(function (pg, i) {
      list.appendChild(el("div", { "class":"sc-pg" + (i === sel ? " on" : ""), onclick:function () { sel = i; paint(); } }, [
        el("img", { src:pg.thumb, alt:"Page " + (i + 1) }),
        el("div", null, [el("div", { "class":"n", text:"Page " + (i + 1) })]),
        el("div", { "class":"b" }, [
          el("button", { type:"button", title:"Move up", "aria-label":"Move page " + (i + 1) + " up", text:"↑", disabled:i === 0, onclick:function (e) { e.stopPropagation(); move(i, -1); } }),
          el("button", { type:"button", title:"Move down", "aria-label":"Move page " + (i + 1) + " down", text:"↓", disabled:i === pages.length - 1, onclick:function (e) { e.stopPropagation(); move(i, 1); } }),
          el("button", { type:"button", title:"Remove", "aria-label":"Remove page " + (i + 1), text:"✕", onclick:function (e) { e.stopPropagation(); pages.splice(i, 1); sel = Math.min(sel, pages.length - 1); paint(); } })
        ])
      ]));
    });
    stage.textContent = "";
    if (sel < 0 || !pages[sel]) {
      stage.appendChild(el("div", { "class":"sc-empty", html:"Take a photo of each paper, or choose several photos at once.<br>Lay the paper on a darker surface for the best edge detection." }));
      return;
    }
    editor(stage, pages[sel]);
  }
  function move(i, d) { var p = pages.splice(i, 1)[0]; pages.splice(i + d, 0, p); sel = i + d; paint(); }

  // corner editor for one page
  function editor(stage, pg) {
    var box = el("div", { "class":"sc-edit" }), cv = document.createElement("canvas");
    var k = Math.min(760 / pg.src.width, 620 / pg.src.height, 1);
    cv.width = Math.round(pg.src.width * k); cv.height = Math.round(pg.src.height * k);
    box.style.width = "100%"; box.style.maxWidth = cv.width + "px"; box.appendChild(cv);
    function draw() {
      var g = cv.getContext("2d"); g.drawImage(pg.src, 0, 0, cv.width, cv.height);
      g.fillStyle = "rgba(20,23,28,.45)"; g.beginPath(); g.rect(0, 0, cv.width, cv.height);
      g.moveTo(pg.quad[0][0] * k, pg.quad[0][1] * k); for (var i = 3; i >= 1; i--) g.lineTo(pg.quad[i][0] * k, pg.quad[i][1] * k); g.closePath();
      g.fill("evenodd");
      g.strokeStyle = "#2fd29a"; g.lineWidth = 2.5; g.beginPath();
      pg.quad.forEach(function (p, i) { if (i) g.lineTo(p[0] * k, p[1] * k); else g.moveTo(p[0] * k, p[1] * k); }); g.closePath(); g.stroke();
    }
    var handles = pg.quad.map(function (p, i) {
      var h = el("div", { "class":"sc-h", role:"slider", "aria-label":["Top-left", "Top-right", "Bottom-right", "Bottom-left"][i] + " corner", tabindex:"0" });
      function place() { h.style.left = (pg.quad[i][0] * k / cv.width * 100) + "%"; h.style.top = (pg.quad[i][1] * k / cv.height * 100) + "%"; }
      place(); h._place = place;
      h.addEventListener("pointerdown", function (e) {
        e.preventDefault(); h.setPointerCapture(e.pointerId); pg.quad.found = true;
        function mv(ev) {
          var r = cv.getBoundingClientRect(), sc = pg.src.width / r.width;
          pg.quad[i] = [Math.max(0, Math.min(pg.src.width, (ev.clientX - r.left) * sc)), Math.max(0, Math.min(pg.src.height, (ev.clientY - r.top) * sc))];
          place(); draw();
        }
        function up() { h.removeEventListener("pointermove", mv); h.removeEventListener("pointerup", up); h.removeEventListener("pointercancel", up); refreshThumb(); }
        h.addEventListener("pointermove", mv); h.addEventListener("pointerup", up); h.addEventListener("pointercancel", up);
      });
      h.addEventListener("keydown", function (e) {
        var step = (e.shiftKey ? 20 : 4) / k, dx = { ArrowLeft:-step, ArrowRight:step }[e.key] || 0, dy = { ArrowUp:-step, ArrowDown:step }[e.key] || 0;
        if (!dx && !dy) return; e.preventDefault(); pg.quad.found = true;
        pg.quad[i] = [Math.max(0, Math.min(pg.src.width, pg.quad[i][0] + dx)), Math.max(0, Math.min(pg.src.height, pg.quad[i][1] + dy))];
        place(); draw(); refreshThumb();
      });
      box.appendChild(h); return h;
    });
    draw();
    var thumbTimer = 0;
    function refreshThumb() { clearTimeout(thumbTimer); thumbTimer = setTimeout(function () { render(pg); var im = document.querySelector(".sc-pg.on img"); if (im) im.src = pg.thumb; }, 120); }
    var f = el("select", { "aria-label":"Look" });
    FILTERS.forEach(function (x) { f.appendChild(el("option", { value:x[0], text:x[1], selected:pg.filter === x[0] })); });
    f.addEventListener("change", function () { pg.filter = f.value; render(pg); paint(); });
    stage.appendChild(box);
    stage.appendChild(el("div", { "class":"sc-tools" }, [
      f,
      el("button", { "class":"st-btn small", type:"button", text:"Rotate ↻", title:"Rotate the scanned page", onclick:function () { pg.rotate = (pg.rotate + 90) % 360; render(pg); paint(); } }),
      el("button", { "class":"st-btn small", type:"button", text:"Find edges again", onclick:function () { pg.quad = detect(pg.src); pg.skew = null; render(pg); paint(); } }),
      el("button", { "class":"st-btn small", type:"button", text:"Use whole photo", onclick:function () { var W = pg.src.width, H = pg.src.height; pg.quad = [[0, 0], [W, 0], [W, H], [0, H]]; pg.quad.found = false; pg.skew = null; render(pg); paint(); } }),
      el("button", { "class":"st-btn small", type:"button", text:"Preview result", onclick:function () { preview(pg); } })
    ]));
  }
  function preview(pg) {
    var d = el("dialog", { "class":"pwc-dlg", style:"max-width:min(900px,96vw);width:auto;padding:0;border:0;border-radius:12px;background:var(--panel)" });
    var img = el("img", { src:pg.out.toDataURL("image/jpeg", 0.85), alt:"Scanned page", style:"display:block;max-width:min(880px,94vw);max-height:84vh;margin:10px auto" });
    d.appendChild(img);
    d.appendChild(el("div", { style:"text-align:center;padding:0 0 12px" }, [el("button", { "class":"st-btn", type:"button", text:"Close", onclick:function () { d.close(); } })]));
    d.addEventListener("close", function () { d.remove(); });
    document.body.appendChild(d); d.showModal();
  }

  function fileName() {
    var d = new Date(), p = function (n) { return (n < 10 ? "0" : "") + n; };
    return "scan-" + d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + ".pdf";
  }
  function save() {
    if (!pages.length || busy) return;
    busy = true; say("Making the PDF…");
    makePdf().then(function (bytes) {
      var name = fileName(), url = URL.createObjectURL(new Blob([bytes], { type:"application/pdf" }));
      var a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
      say("Downloaded " + name + " (" + pages.length + " page" + (pages.length > 1 ? "s" : "") + ", " + Math.max(1, Math.round(bytes.length / 1024)) + " KB).");
    })["catch"](function (e) { say("Could not make the PDF: " + (e.message || e), true); }).then(function () { busy = false; });
  }
  function openEditor() {
    if (!pages.length || busy) return;
    busy = true; say("Opening in the editor…");
    makePdf().then(function (bytes) { busy = false; window.PW.openBytes(bytes, fileName()); })
      ["catch"](function (e) { busy = false; say("Could not make the PDF: " + (e.message || e), true); });
  }

  window.PWScan = { mount:mount, _detect:detect, _warp:warp, _filter:applyFilter, _pages:function () { return pages; }, _add:add, _makePdf:makePdf };
})();
