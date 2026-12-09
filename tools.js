/* PDF Workbench: converters that run entirely in the browser.
   - Compress PDF: re-encodes the photos and scans inside a PDF; text stays text.
   - Word to PDF: lays out a .docx with docx-preview, then draws the result as real PDF text with pdf-lib.
   - PDF to Word: rebuilds paragraphs, fonts and images from a PDF into an editable .docx.
   Nothing is uploaded. Loaded on demand by index.html, which provides window.PW. */
(function () {
  "use strict";

  var TOOLS = {
    compress:   { title:"Compress PDF",  accept:"application/pdf,.pdf",  hint:"Make a PDF smaller for email and uploads." },
    "pdf-to-word": { title:"PDF to Word", accept:"application/pdf,.pdf", hint:"Turn a PDF into an editable Word document (.docx)." },
    "word-to-pdf": { title:"Word to PDF", accept:".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document", hint:"Turn a Word document (.docx) into a PDF." },
    scan:       { title:"Scan to PDF", accept:"image/*", hint:"Photos of paper documents, straightened and cleaned, as one PDF." }
  };
  var scanLoading = null;
  function scanView(main) {
    main.appendChild(el("p", { style:"padding:40px;text-align:center;color:var(--ink-soft)", text:"Loading the scanner…" }));
    if (!scanLoading) scanLoading = window.PWScan ? Promise.resolve() : loadScript("scan.js?v=" + ((window.PW && window.PW.build) || ""));
    scanLoading.then(function () { if (cur === "scan") window.PWScan.mount(main); })
      ["catch"](function (e) { scanLoading = null; main.textContent = ""; main.appendChild(el("p", { style:"padding:40px", text:e.message || String(e) })); });
  }
  var cur = "compress", state = {}, built = false;

  function $(id) { return document.getElementById(id); }
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === "text") e.textContent = attrs[k];
      else if (k === "html") e.innerHTML = attrs[k];
      else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== null && attrs[k] !== undefined && attrs[k] !== false) e.setAttribute(k, attrs[k] === true ? "" : attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return e;
  }
  function mb(n) { return n >= 1048576 ? (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB"; }
  function loadScript(src) {
    return new Promise(function (ok, bad) {
      var s = document.createElement("script"); s.src = src; s.onload = ok;
      s.onerror = function () { bad(new Error("Could not load " + src + ". Check your connection.")); }; document.head.appendChild(s);
    });
  }
  function tick() { return new Promise(function (r) { setTimeout(r, 0); }); }
  function canvasBlob(cv, type, q) { return new Promise(function (r) { cv.toBlob(r, type, q); }); }
  function blobBytes(b) { return b.arrayBuffer().then(function (a) { return new Uint8Array(a); }); }

  // ======================= COMPRESS =======================
  var LEVELS = {
    light:       { maxSide:2400, q:0.82, label:"Light",       note:"Best quality, smaller saving" },
    recommended: { maxSide:1700, q:0.70, label:"Recommended", note:"Good quality, good saving" },
    strong:      { maxSide:1150, q:0.55, label:"Strong",      note:"Smallest file that keeps text as text" },
    image:       { dpi:110,      q:0.62, label:"Maximum",     note:"Every page becomes a compact image. Text can no longer be selected or edited." }
  };
  function nameOf(v) { return v && v.asString ? v.asString() : v && v.decodeText ? v.decodeText() : v ? String(v) : ""; }

  function compressPdf(bytes, levelKey, progress) {
    var L = LEVELS[levelKey];
    if (levelKey === "image") return rasterizePdf(bytes, L, progress);
    var P = PDFLib, N = function (n) { return P.PDFName.of(n); };
    return P.PDFDocument.load(bytes, { ignoreEncryption:true, updateMetadata:false }).then(function (doc) {
      var ctx = doc.context, jobs = [], stats = { images:0, changed:0, merged:dedupeStreams(ctx) }, masks = {};
      // transparency masks (SMask) must stay greyscale and exact: never re-encode them
      ctx.enumerateIndirectObjects().forEach(function (pair) {
        var o = pair[1]; if (!o || !o.dict) return;
        var sm = o.dict.get(N("SMask")); if (sm && sm.toString) masks[sm.toString()] = true;
      });
      ctx.enumerateIndirectObjects().forEach(function (pair) {
        var ref = pair[0], obj = pair[1];
        if (!(obj instanceof P.PDFRawStream)) return;
        var d = obj.dict;
        if (nameOf(d.get(N("Subtype"))) !== "/Image") return;
        if (masks[ref.toString()]) return;
        stats.images++;
        jobs.push({ ref:ref, obj:obj });
      });
      var i = 0;
      function next() {
        if (i >= jobs.length) return Promise.resolve();
        var job = jobs[i++];
        progress && progress("Compressing image " + i + " of " + jobs.length + "…", i / Math.max(1, jobs.length));
        return recompressImage(ctx, job.ref, job.obj, L).then(function (ok) { if (ok) stats.changed++; }, function () {})
          .then(tick).then(next);
      }
      return next().then(function () {
        progress && progress("Saving…", 1);
        return doc.save({ useObjectStreams:true, updateFieldAppearances:false });
      }).then(function (out) {
        return { bytes:out, stats:stats };
      });
    });
  }

  // Many PDFs carry the same font or picture once per page (signatures, logos, page-by-page exports).
  // Identical streams are merged into one and every reference pointed at it: lossless, often a big saving.
  function dedupeStreams(ctx) {
    var P = PDFLib, seen = {}, remap = {}, merged = 0;
    function hash(bytes) {
      var h = 2166136261 >>> 0;
      for (var i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 16777619) >>> 0; }
      return h;
    }
    function same(a, b) { if (a.length !== b.length) return false; for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }
    ctx.enumerateIndirectObjects().forEach(function (pair) {
      var ref = pair[0], obj = pair[1];
      if (!(obj instanceof P.PDFRawStream) || obj.contents.length < 512) return;
      var key = obj.contents.length + ":" + hash(obj.contents) + ":" + obj.dict.toString();
      var first = seen[key];
      if (first && same(first.obj.contents, obj.contents)) { remap[ref.toString()] = first.ref; merged++; }
      else if (!first) seen[key] = { ref:ref, obj:obj };
    });
    if (!merged) return 0;
    function fix(v) {
      if (v instanceof P.PDFRef) { var to = remap[v.toString()]; return to || v; }
      if (v instanceof P.PDFDict) { v.entries().forEach(function (e) { var nv = fix(e[1]); if (nv !== e[1]) v.set(e[0], nv); }); return v; }
      if (v instanceof P.PDFArray) { for (var i = 0; i < v.size(); i++) { var x = v.get(i), nx = fix(x); if (nx !== x) v.set(i, nx); } return v; }
      return v;
    }
    ctx.enumerateIndirectObjects().forEach(function (pair) {
      var o = pair[1];
      if (o instanceof P.PDFDict || o instanceof P.PDFArray) fix(o);
      else if (o && o.dict) fix(o.dict);
    });
    fix(ctx.trailerInfo && ctx.trailerInfo.Root ? ctx.lookup(ctx.trailerInfo.Root) : null);
    Object.keys(remap).forEach(function (k) {
      var parts = k.split(" "); ctx.delete(P.PDFRef.of(parseInt(parts[0], 10), parseInt(parts[1], 10)));
    });
    return merged;
  }

  function lookupColorSpace(ctx, cs) {
    cs = ctx.lookup(cs);
    var nm = nameOf(cs);
    if (nm === "/DeviceRGB" || nm === "/CalRGB") return 3;
    if (nm === "/DeviceGray" || nm === "/CalGray") return 1;
    if (cs instanceof PDFLib.PDFArray) {
      var kind = nameOf(cs.get(0));
      if (kind === "/ICCBased") {
        var st = ctx.lookup(cs.get(1)), n = st && st.dict ? st.dict.get(PDFLib.PDFName.of("N")) : null;
        var nn = n && n.asNumber ? n.asNumber() : 0;
        return nn === 3 || nn === 1 ? nn : 0;
      }
      if (kind === "/CalRGB") return 3;
      if (kind === "/CalGray") return 1;
    }
    return 0;   // CMYK, Indexed, Lab, Separation… left as they are
  }

  function recompressImage(ctx, ref, obj, L) {
    var P = PDFLib, N = function (n) { return P.PDFName.of(n); }, d = obj.dict;
    function num(k) { var v = ctx.lookup(d.get(N(k))); return v && v.asNumber ? v.asNumber() : 0; }
    var W = num("Width"), H = num("Height"), bpc = num("BitsPerComponent") || 8;
    if (!W || !H || W * H < 40000) return Promise.resolve(false);                       // icons and small art
    var im = d.get(N("ImageMask")); if (im && String(im) === "true") return Promise.resolve(false);
    if (d.get(N("Decode")) || d.get(N("Mask"))) return Promise.resolve(false);
    var comps = lookupColorSpace(ctx, d.get(N("ColorSpace")));
    if (!comps) return Promise.resolve(false);
    var f = ctx.lookup(d.get(N("Filter"))), filter = "";
    if (f instanceof P.PDFArray) { if (f.size() !== 1) return Promise.resolve(false); filter = nameOf(f.get(0)); }
    else filter = nameOf(f);
    var parms = ctx.lookup(d.get(N("DecodeParms")));
    if (parms instanceof P.PDFArray) parms = ctx.lookup(parms.get(0));
    var pred = parms && parms.get ? parms.get(N("Predictor")) : null;
    var before = obj.contents.length;
    var source;
    if (filter === "/DCTDecode") {
      if (comps !== 3 && comps !== 1) return Promise.resolve(false);
      source = createImageBitmap(new Blob([obj.contents], { type:"image/jpeg" }));
    } else if (filter === "/FlateDecode" && bpc === 8 && !(pred && pred.asNumber && pred.asNumber() > 1)) {
      var raw = P.decodePDFRawStream(obj).decode();
      if (raw.length < W * H * comps) return Promise.resolve(false);
      var px = new Uint8ClampedArray(W * H * 4);
      for (var p = 0, q = 0; p < W * H; p++, q += comps) {
        var o = p * 4;
        if (comps === 3) { px[o] = raw[q]; px[o + 1] = raw[q + 1]; px[o + 2] = raw[q + 2]; }
        else { px[o] = px[o + 1] = px[o + 2] = raw[q]; }
        px[o + 3] = 255;
      }
      source = createImageBitmap(new ImageData(px, W, H));
    } else return Promise.resolve(false);

    return source.then(function (bmp) {
      var s = Math.min(1, L.maxSide / Math.max(bmp.width, bmp.height));
      var nw = Math.max(1, Math.round(bmp.width * s)), nh = Math.max(1, Math.round(bmp.height * s));
      var cv = document.createElement("canvas"); cv.width = nw; cv.height = nh;
      var g = cv.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, nw, nh);
      g.imageSmoothingQuality = "high"; g.drawImage(bmp, 0, 0, nw, nh);
      if (bmp.close) bmp.close();
      return canvasBlob(cv, "image/jpeg", L.q).then(blobBytes).then(function (jpg) {
        if (jpg.length > before * 0.9) return false;                                  // not worth it
        var nd = d.clone(ctx);
        nd.set(N("Width"), P.PDFNumber.of(nw)); nd.set(N("Height"), P.PDFNumber.of(nh));
        nd.set(N("ColorSpace"), N("DeviceRGB")); nd.set(N("BitsPerComponent"), P.PDFNumber.of(8));
        nd.set(N("Filter"), N("DCTDecode")); nd.delete(N("DecodeParms")); nd.delete(N("Intent"));
        nd.set(N("Length"), P.PDFNumber.of(jpg.length));
        ctx.assign(ref, P.PDFRawStream.of(nd, jpg));
        return true;
      });
    });
  }

  function rasterizePdf(bytes, L, progress) {
    return pdfjsLib.getDocument({ data:bytes.slice(0), isEvalSupported:false }).promise.then(function (pdf) {
      return PDFLib.PDFDocument.create().then(function (out) {
        var n = 0;
        function page() {
          if (n >= pdf.numPages) return out.save({ useObjectStreams:true });
          n++;
          progress && progress("Page " + n + " of " + pdf.numPages + "…", n / pdf.numPages);
          return pdf.getPage(n).then(function (pg) {
            var v1 = pg.getViewport({ scale:1 }), vp = pg.getViewport({ scale:L.dpi / 72 });
            var cv = document.createElement("canvas"); cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
            var g = cv.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, cv.width, cv.height);
            return pg.render({ canvasContext:g, viewport:vp }).promise.then(function () { return canvasBlob(cv, "image/jpeg", L.q); })
              .then(blobBytes).then(function (jpg) { return out.embedJpg(jpg); }).then(function (img) {
                var p = out.addPage([v1.width, v1.height]); p.drawImage(img, { x:0, y:0, width:v1.width, height:v1.height });
                pg.cleanup();
              });
          }).then(page);
        }
        return page();
      });
    }).then(function (b) { return { bytes:b, stats:{ raster:true } }; });
  }

  // ======================= FONTS (Word to PDF) =======================
  // The document is laid out with the same fonts that get embedded in the PDF, so every word lands
  // exactly where the browser put it.
  var FONT_FILES = {
    "sans-0-0":"NotoSans-400Regular", "sans-1-0":"NotoSans-700Bold", "sans-0-1":"NotoSans-400Regular_Italic", "sans-1-1":"NotoSans-700Bold_Italic",
    "serif-0-0":"NotoSerif-400Regular", "serif-1-0":"NotoSerif-700Bold", "serif-0-1":"NotoSerif-400Regular_Italic", "serif-1-1":"NotoSerif-700Bold_Italic"
  };
  var fontBytes = {}, fontsReady = null;
  function loadFonts() {
    if (fontsReady) return fontsReady;
    fontsReady = Promise.all(Object.keys(FONT_FILES).map(function (k) {
      return fetch("vendor/fonts/" + FONT_FILES[k] + ".ttf").then(function (r) {
        if (!r.ok) throw new Error("font " + FONT_FILES[k]);
        return r.arrayBuffer();
      }).then(function (buf) {
        fontBytes[k] = new Uint8Array(buf);
        var parts = k.split("-");
        var ff = new FontFace(parts[0] === "serif" ? "PWSerif" : "PWSans", buf.slice(0),
          { weight:parts[1] === "1" ? "700" : "400", style:parts[2] === "1" ? "italic" : "normal" });
        document.fonts.add(ff); return ff.load();
      });
    }))["catch"](function (e) { fontsReady = null; throw e; });
    return fontsReady;
  }
  var SERIF = /times|georgia|cambria|garamond|book antiqua|palatino|serif|constantia|century|baskerville|bodoni|didot|minion|mangal|bookman|liberation serif|noto serif/i;
  function isSerif(family) {
    var first = (family || "").split(",")[0].replace(/["']/g, "").trim();
    if (/sans/i.test(first)) return false;
    return SERIF.test(first);
  }

  // ======================= WORD TO PDF =======================
  function wordToPdf(file, progress) {
    var holder, style;
    return Promise.all([
      window.JSZip ? null : loadScript("vendor/jszip.min.js"),
      loadFonts()
    ]).then(function () { return window.docx ? null : loadScript("vendor/docx-preview.min.js"); })
      .then(function () { return window.fontkit ? null : loadScript("vendor/fontkit.min.js"); })
      .then(function () { return file.arrayBuffer(); })
      .then(function (buf) {
        progress && progress("Reading the document…", 0.05);
        holder = el("div", { "class":"pwconv", "aria-hidden":"true", style:"position:fixed;left:-20000px;top:0;width:auto;background:#fff;z-index:-1" });
        style = el("div");
        document.body.appendChild(holder); document.body.appendChild(style);
        return window.docx.renderAsync(buf, holder, style, {
          inWrapper:false, ignoreWidth:false, ignoreHeight:false, ignoreFonts:true, breakPages:true,
          ignoreLastRenderedPageBreak:false, useBase64URL:true, renderHeaders:true, renderFooters:true,
          renderFootnotes:true, renderEndnotes:true, renderComments:false, renderChanges:false, experimental:true, className:"docx"
        });
      }).then(function () {
        progress && progress("Laying out pages…", 0.15);
        // our fonts everywhere, serif where the document asked for a serif face
        Array.prototype.forEach.call(holder.querySelectorAll("*"), function (e) {
          var ecs = getComputedStyle(e);
          e.style.setProperty("font-family", isSerif(ecs.fontFamily) ? "PWSerif" : "PWSans", "important");
          e.style.setProperty("hyphens", "manual", "important");          // Word doesn't hyphenate unless asked
          // Word's default table cell margins (0.075") when the document doesn't set its own
          if ((e.tagName === "TD" || e.tagName === "TH") && parseFloat(ecs.paddingLeft) <= 1.5) {
            e.style.paddingLeft = "7.2px"; e.style.paddingRight = "7.2px";
          }
        });
        materializeMarkers(holder);
        // timers, not animation frames: conversion keeps going if the tab is in the background
        return document.fonts.ready.then(function () { return new Promise(function (r) { setTimeout(r, 80); }); });
      }).then(function () {
        return drawDomToPdf(holder, progress);
      }).then(function (out) {
        holder.remove(); style.remove(); return out;
      }, function (e) {
        if (holder) holder.remove(); if (style) style.remove();
        if (/zip|end of central directory|Corrupted/i.test(String(e && e.message))) throw new Error("This doesn't look like a .docx file. Old .doc files must be saved as .docx in Word first.");
        throw e;
      });
  }

  // List numbers and bullets are drawn by CSS ::before / ::marker, which aren't real text.
  // Work the numbers out the way CSS counters would and put them in as real text.
  function fmtCounter(n, type) {
    type = (type || "decimal").trim();
    function alpha(v) { var s = ""; while (v > 0) { v--; s = String.fromCharCode(97 + (v % 26)) + s; v = Math.floor(v / 26); } return s; }
    function roman(v) {
      var m = [[1000,"m"],[900,"cm"],[500,"d"],[400,"cd"],[100,"c"],[90,"xc"],[50,"l"],[40,"xl"],[10,"x"],[9,"ix"],[5,"v"],[4,"iv"],[1,"i"]], s = "";
      m.forEach(function (x) { while (v >= x[0]) { s += x[1]; v -= x[0]; } }); return s;
    }
    switch (type) {
      case "lower-alpha": case "lower-latin": return alpha(n);
      case "upper-alpha": case "upper-latin": return alpha(n).toUpperCase();
      case "lower-roman": return roman(n);
      case "upper-roman": return roman(n).toUpperCase();
      case "decimal-leading-zero": return (n < 10 ? "0" : "") + n;
      case "disc": return "\u2022"; case "circle": return "\u25E6"; case "square": return "\u25AA"; case "none": return "";
      default: return String(n);
    }
  }
  function parseCounterList(v) {
    var out = [];
    if (!v || v === "none") return out;
    var t = v.trim().split(/\s+/);
    for (var i = 0; i < t.length; i++) {
      var name = t[i], val = null;
      if (i + 1 < t.length && /^-?\d+$/.test(t[i + 1])) { val = parseInt(t[i + 1], 10); i++; }
      out.push([name, val]);
    }
    return out;
  }
  function cleanSymbol(s) {
    return s.replace(/[\uF0B7\uF0A7\uF076\uF0D8\uF0FC\uF06E\uF0A8\u25CF]/g, "\u2022").replace(/[\uE000-\uF8FF]/g, "\u2022");
  }
  function materializeMarkers(root) {
    var counters = {};
    function apply(list, set) { list.forEach(function (c) { if (!c[0]) return; counters[c[0]] = set ? (c[1] || 0) : (counters[c[0]] || 0) + (c[1] === null ? 1 : c[1]); }); }
    // docx-preview puts counter-reset on its wrapper
    Array.prototype.forEach.call(root.querySelectorAll("*"), function (e) {
      var cs = getComputedStyle(e);
      // a list keeps counting across pages: only the first reset of each counter counts
      if (cs.counterReset && cs.counterReset !== "none") parseCounterList(cs.counterReset).forEach(function (c) { if (counters[c[0]] === undefined) counters[c[0]] = c[1] || 0; });
      if (e.tagName !== "P") return;
      if (cs.counterSet && cs.counterSet !== "none") apply(parseCounterList(cs.counterSet), true);
      if (cs.counterIncrement && cs.counterIncrement !== "none") apply(parseCounterList(cs.counterIncrement), false);
      var before = getComputedStyle(e, "::before"), content = before.content, text = null;
      // docx-preview counts on the ::before box
      if (content && content !== "none" && before.counterIncrement && before.counterIncrement !== "none") apply(parseCounterList(before.counterIncrement), false);
      if (content && content !== "none" && content !== "normal") {
        text = "";
        var re = /"((?:\\.|[^"\\])*)"|counter\(\s*([\w-]+)\s*(?:,\s*([\w-]+))?\s*\)/g, m;
        while ((m = re.exec(content))) {
          if (m[1] !== undefined) text += m[1].replace(/\\9 ?/g, "\t").replace(/\\a0 ?/gi, "\u00a0").replace(/\\(.)/g, "$1");
          else text += fmtCounter(counters[m[2]] || 0, m[3]);
        }
        text = cleanSymbol(text);
        if (!text.trim() && before.backgroundImage && before.backgroundImage !== "none") text = "\u2022";
      } else if (cs.display === "list-item" && cs.listStyleType && cs.listStyleType !== "none") {
        text = fmtCounter(1, cs.listStyleType) + " ";
      }
      if (text === null || !text.trim()) return;
      var tabbed = /\t/.test(text);
      var sp = document.createElement("span");
      sp.textContent = text.replace(/\t/g, "").trimEnd();
      sp.style.cssText = "display:inline-block;white-space:pre;min-width:" + (tabbed ? "0.45in" : "0") + ";" +
        "font-weight:" + before.fontWeight + ";font-style:" + before.fontStyle + ";color:" + before.color + ";font-size:" + before.fontSize + ";";
      sp.style.setProperty("font-family", isSerif(before.fontFamily) ? "PWSerif" : "PWSans", "important");
      e.insertBefore(sp, e.firstChild);
      e.classList.add("pw-nomarker");
    });
    var st = document.createElement("style");
    st.textContent = ".pwconv .pw-nomarker::before{content:none!important;display:none!important}.pwconv .pw-nomarker{list-style:none!important}";
    root.appendChild(st);
  }

  function parseColor(c) {
    var m = /rgba?\(([^)]+)\)/.exec(c || ""); if (!m) return null;
    var p = m[1].split(/[\s,\/]+/).filter(Boolean).map(parseFloat);
    if (p.length > 3 && p[3] === 0) return null;
    return { c:PDFLib.rgb(p[0] / 255, p[1] / 255, p[2] / 255), a:p.length > 3 ? p[3] : 1 };
  }
  function fontKey(cs) {
    var serif = /PWSerif/.test(cs.fontFamily) ? "serif" : "sans";
    var bold = (parseInt(cs.fontWeight, 10) || 400) >= 600 ? 1 : 0, ital = /italic|oblique/.test(cs.fontStyle) ? 1 : 0;
    return serif + "-" + bold + "-" + ital;
  }
  // distance from the top of a text box to the baseline, as a share of the font size
  var baselineCache = {};
  function baselineRatio(key) {
    if (baselineCache[key]) return baselineCache[key];
    var p = key.split("-");
    var probe = el("div", { style:"position:fixed;left:-30000px;top:0;font-size:100px;line-height:normal;white-space:nowrap" });
    var t = el("span", { text:"Hxg" }), mark = el("span", { style:"display:inline-block;width:1px;height:0;vertical-align:baseline" });
    probe.style.setProperty("font-family", p[0] === "serif" ? "PWSerif" : "PWSans", "important");
    probe.style.fontWeight = p[1] === "1" ? "700" : "400"; probe.style.fontStyle = p[2] === "1" ? "italic" : "normal";
    probe.appendChild(t); probe.appendChild(mark); document.body.appendChild(probe);
    var r = document.createRange(); r.selectNodeContents(t.firstChild);
    var tr = r.getClientRects()[0], mr = mark.getBoundingClientRect();
    var ratio = { base:(mr.top - tr.top) / tr.height, h:tr.height / 100 };
    probe.remove();
    baselineCache[key] = ratio; return ratio;
  }

  function drawDomToPdf(root, progress) {
    var P = PDFLib;
    return P.PDFDocument.create().then(function (doc) {
      doc.registerFontkit(window.fontkit);
      doc.setProducer("PDF Workbench"); doc.setCreator("PDF Workbench");
      var fonts = {};
      function font(key) {
        if (!fonts[key]) fonts[key] = doc.embedFont(fontBytes[key], { subset:true });
        return fonts[key];
      }
      var sections = Array.prototype.slice.call(root.querySelectorAll("section.docx"));
      if (!sections.length) sections = [root];
      var imgCache = {};
      function embedImage(src) {
        if (!imgCache[src]) imgCache[src] = fetch(src).then(function (r) { return r.blob(); }).then(function (b) {
          if (/png/.test(b.type)) return blobBytes(b).then(function (x) { return doc.embedPng(x); });
          if (/jpe?g/.test(b.type)) return blobBytes(b).then(function (x) { return doc.embedJpg(x); });
          return createImageBitmap(b).then(function (bmp) {
            var cv = document.createElement("canvas"); cv.width = bmp.width; cv.height = bmp.height; cv.getContext("2d").drawImage(bmp, 0, 0);
            return canvasBlob(cv, "image/png").then(blobBytes).then(function (x) { return doc.embedPng(x); });
          });
        })["catch"](function () { return null; });
        return imgCache[src];
      }

      var si = 0, pageCount = 0;
      function nextSection() {
        if (si >= sections.length) return Promise.resolve();
        var sec = sections[si++];
        progress && progress("Drawing page " + (pageCount + 1) + "…", 0.2 + 0.75 * si / sections.length);
        return drawSection(sec).then(tick).then(nextSection);
      }

      function collect(sec) {
        var sr = sec.getBoundingClientRect(), items = [], boxes = [];
        function zone(node) {
          var e = node.nodeType === 1 ? node : node.parentElement;
          if (e.closest("header")) return "head";
          if (e.closest("footer")) return "foot";
          return "body";
        }
        // text, word by word
        var tw = document.createTreeWalker(sec, NodeFilter.SHOW_TEXT, null), node, range = document.createRange();
        while ((node = tw.nextNode())) {
          var par = node.parentElement; if (!par || par.closest("style,script")) continue;
          var cs = getComputedStyle(par);
          if (cs.visibility === "hidden" || cs.display === "none" || parseFloat(cs.opacity) === 0) continue;
          var txt = node.nodeValue, re = /\S+/g, m;
          if (!txt.trim()) continue;
          var key = fontKey(cs), size = parseFloat(cs.fontSize), color = parseColor(cs.color);
          var deco = cs.textDecorationLine || cs.textDecoration || "", z = zone(node);
          while ((m = re.exec(txt))) {
            range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length);
            var rects = range.getClientRects();
            if (!rects.length) continue;
            if (rects.length === 1) {
              var r = rects[0]; if (r.width < 0.1) continue;
              items.push({ t:"text", s:m[0], x:r.left - sr.left, y:r.top - sr.top, w:r.width, h:r.height, key:key, size:size, color:color, deco:deco, z:z });
            } else {
              // a word broken across lines (hyphenation): place it piece by piece, letter by letter
              var prevR = null;
              for (var k = 0; k < m[0].length; k++) {
                range.setStart(node, m.index + k); range.setEnd(node, m.index + k + 1);
                var cr = range.getClientRects()[0]; if (!cr || cr.width < 0.1) continue;
                if (prevR && cr.top > prevR.top + prevR.height / 2) {
                  // the browser hyphenated here: draw the hyphen it shows at the line end
                  items.push({ t:"text", s:"-", x:prevR.right - sr.left, y:prevR.top - sr.top, w:size * 0.3, h:prevR.height, key:key, size:size, color:color, deco:"", z:z });
                }
                items.push({ t:"text", s:m[0][k], x:cr.left - sr.left, y:cr.top - sr.top, w:cr.width, h:cr.height, key:key, size:size, color:color, deco:deco, z:z });
                prevR = cr;
              }
            }
          }
        }
        // images
        Array.prototype.forEach.call(sec.querySelectorAll("img"), function (im) {
          var r = im.getBoundingClientRect(); if (r.width < 1 || r.height < 1 || !im.src) return;
          items.push({ t:"img", src:im.src, x:r.left - sr.left, y:r.top - sr.top, w:r.width, h:r.height, z:zone(im) });
        });
        // shading and borders (table cells, shaded paragraphs, highlighted text)
        Array.prototype.forEach.call(sec.querySelectorAll("*"), function (e) {
          if (e === sec) return;
          var cs = getComputedStyle(e);
          if (cs.display === "none" || cs.visibility === "hidden") return;
          var bg = parseColor(cs.backgroundColor);
          var sides = ["Top", "Right", "Bottom", "Left"].map(function (sd) {
            var w = parseFloat(cs["border" + sd + "Width"]) || 0, st = cs["border" + sd + "Style"];
            return w > 0 && st !== "none" && st !== "hidden" ? { w:w, c:parseColor(cs["border" + sd + "Color"]), dash:st === "dashed" || st === "dotted" } : null;
          });
          if (!bg && !sides.some(Boolean)) return;
          var rects = cs.display === "inline" ? Array.prototype.slice.call(e.getClientRects()) : [e.getBoundingClientRect()];
          rects.forEach(function (r) {
            if (r.width < 0.5 && r.height < 0.5) return;
            boxes.push({ x:r.left - sr.left, y:r.top - sr.top, w:r.width, h:r.height, bg:bg && bg.a > 0.02 ? bg : null, sides:sides, z:zone(e) });
          });
        });
        return { sr:sr, items:items, boxes:boxes };
      }

      function drawSection(sec) {
        var data = collect(sec), sr = data.sr, cs = getComputedStyle(sec);
        var pxW = sr.width, pageHpx = parseFloat(sec.style.minHeight) || parseFloat(sec.style.height) || pxW * 1.414;
        if (/pt$/.test(sec.style.minHeight || sec.style.height || "")) pageHpx = pageHpx * 96 / 72;
        var padT = parseFloat(cs.paddingTop) || 0, padB = parseFloat(cs.paddingBottom) || 0;
        var totalH = Math.max(sr.height, pageHpx), avail = pageHpx - padT - padB;
        // split an overflowing section into pages, never through the middle of a line
        var cuts = [];
        if (totalH <= pageHpx + 2) cuts.push([0, totalH, 0]);
        else {
          var body = data.items.filter(function (it) { return it.z === "body"; });
          var start = padT;
          var bodyEnd = body.reduce(function (a, it) { return Math.max(a, it.y + it.h); }, 0);
          var guard = 0;
          while (start < bodyEnd - 0.5 && guard++ < 500) {
            var limit = start + avail, cut = limit;
            body.forEach(function (it) {
              if (it.y < limit && it.y + it.h > limit && it.y > start + 1) cut = Math.min(cut, it.y - 0.5);
            });
            if (cut <= start + 1) cut = limit;
            cuts.push([start, cut, padT - start]);
            start = cut;
          }
          if (!cuts.length) cuts.push([0, totalH, 0]);
        }
        var k = 72 / 96, wPt = pxW * k, hPt = pageHpx * k;
        var footShift = totalH - pageHpx;
        var jobs = [];
        cuts.forEach(function (c, ci) {
          var page = doc.addPage([wPt, hPt]); pageCount++;
          var first = ci === 0;
          function place(it) {             // y offset for this page, or null if not on it
            if (it.z === "head") return 0;
            if (it.z === "foot") return -footShift;
            if (cuts.length === 1) return 0;
            if (it.y >= c[0] - 0.5 && it.y < c[1] - 0.5) return c[2];
            if (first && it.y < c[0]) return 0;
            return null;
          }
          // boxes first (behind text), clipped to this page's slice
          data.boxes.forEach(function (b) {
            var off, y0 = b.y, y1 = b.y + b.h;
            if (b.z === "head") off = 0; else if (b.z === "foot") off = -footShift;
            else if (cuts.length === 1) off = 0;
            else { y0 = Math.max(b.y, ci === 0 ? 0 : c[0]); y1 = Math.min(b.y + b.h, ci === cuts.length - 1 ? totalH : c[1]); if (y1 <= y0) return; off = c[2]; }
            var X = b.x * k, Y = hPt - (y1 + off) * k, W = b.w * k, H = (y1 - y0) * k;
            if (b.bg) page.drawRectangle({ x:X, y:Y, width:W, height:H, color:b.bg.c, opacity:b.bg.a });
            var s = b.sides;
            function ln(x1, y1_, x2, y2_, sd) {
              if (!sd || !sd.c) return;
              page.drawLine({ start:{ x:x1, y:y1_ }, end:{ x:x2, y:y2_ }, thickness:Math.max(0.25, sd.w * k), color:sd.c.c, dashArray:sd.dash ? [2, 2] : undefined });
            }
            var top = hPt - (y0 + off) * k, bot = Y;
            if (y0 === b.y) ln(X, top, X + W, top, s[0]);
            if (y1 === b.y + b.h) ln(X, bot, X + W, bot, s[2]);
            ln(X + W, top, X + W, bot, s[1]); ln(X, top, X, bot, s[3]);
          });
          data.items.forEach(function (it) {
            var off = place(it); if (off === null) return;
            if (it.t === "img") {
              jobs.push(embedImage(it.src).then(function (img) {
                if (img) page.drawImage(img, { x:it.x * k, y:hPt - (it.y + off + it.h) * k, width:it.w * k, height:it.h * k });
              }));
              return;
            }
            jobs.push(font(it.key).then(function (f) {
              var br = baselineRatio(it.key);
              var sizePt = it.size * k, base = it.y + (it.h - it.size * br.h) / 2 + it.size * br.base;
              var yPt = hPt - (base + off) * k;
              var color = it.color ? it.color.c : P.rgb(0, 0, 0);
              try { page.drawText(it.s, { x:it.x * k, y:yPt, size:sizePt, font:f, color:color, opacity:it.color ? it.color.a : 1 }); }
              catch (e) { try { page.drawText(it.s.replace(/[^\x20-\x7e\u00a0-\u024f\u20b9\u2022]/g, "?"), { x:it.x * k, y:yPt, size:sizePt, font:f, color:color }); } catch (e2) {} }
              if (/underline/.test(it.deco)) page.drawLine({ start:{ x:it.x * k, y:yPt - sizePt * 0.12 }, end:{ x:(it.x + it.w) * k, y:yPt - sizePt * 0.12 }, thickness:Math.max(0.4, sizePt * 0.06), color:color });
              if (/line-through/.test(it.deco)) page.drawLine({ start:{ x:it.x * k, y:yPt + sizePt * 0.28 }, end:{ x:(it.x + it.w) * k, y:yPt + sizePt * 0.28 }, thickness:Math.max(0.4, sizePt * 0.06), color:color });
            }));
          });
        });
        return Promise.all(jobs);
      }

      return nextSection().then(function () {
        progress && progress("Saving…", 0.98);
        return doc.save({ useObjectStreams:true });
      }).then(function (b) { return { bytes:b, pages:pageCount }; });
    });
  }

  // ======================= PDF TO WORD =======================
  function xmlEsc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, ""); }
  function sameBytes(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i += 97) if (a[i] !== b[i]) return false;
    for (i = a.length - 64; i < a.length; i++) if (i >= 0 && a[i] !== b[i]) return false;
    return true;
  }
  function wordFont(name) {
    var n = (name || "").replace(/^[A-Z]{6}\+/, "");
    if (/courier|mono|consol/i.test(n)) return "Courier New";
    if (/calibri/i.test(n)) return "Calibri";
    if (/cambria/i.test(n)) return "Cambria";
    if (/georgia/i.test(n)) return "Georgia";
    if (/garamond/i.test(n)) return "Garamond";
    if (/verdana/i.test(n)) return "Verdana";
    if (/tahoma/i.test(n)) return "Tahoma";
    if (/segoe/i.test(n)) return "Segoe UI";
    if (/times|serif|minion|roman/i.test(n) && !/sans/i.test(n)) return "Times New Roman";
    if (/helvetica|arial|sans|noto|roboto|open|lato|inter/i.test(n)) return "Arial";
    return "Arial";
  }
  function pdfToWord(bytes, progress) {
    var OPS = pdfjsLib.OPS;
    return Promise.all([window.JSZip ? null : loadScript("vendor/jszip.min.js")]).then(function () {
      return pdfjsLib.getDocument({ data:bytes.slice(0), isEvalSupported:false }).promise;
    }).then(function (pdf) {
      var pages = [], media = [], scanned = 0;
      var n = 0;
      function nextPage() {
        if (n >= pdf.numPages) return Promise.resolve();
        n++;
        progress && progress("Reading page " + n + " of " + pdf.numPages + "…", 0.05 + 0.85 * n / pdf.numPages);
        return pdf.getPage(n).then(function (pg) {
          var vp = pg.getViewport({ scale:1 });
          return Promise.all([pg.getOperatorList(), pg.getTextContent()]).then(function (r) {
            return readPage(pg, vp, r[0], r[1]);
          }).then(function (pdata) { pages.push(pdata); pg.cleanup(); });
        }).then(tick).then(nextPage);
      }

      function readPage(pg, vp, ops, tc) {
        // fonts: real names tell bold / italic
        function fontMeta(fn) {
          var nm = "";
          try { var fo = pg.commonObjs.get(fn); nm = (fo && (fo.name || fo.loadedName)) || ""; } catch (e) {}
          var fam = tc.styles[fn] ? tc.styles[fn].fontFamily : "";
          return { name:nm, bold:/bold|black|heavy|semibold|demi/i.test(nm), italic:/italic|oblique/i.test(nm),
                   family:wordFont(nm || fam) };
        }
        var fcache = {};
        var items = [];
        tc.items.forEach(function (it) {
          if (!it.str) return;
          var tr = pdfjsLib.Util.transform(vp.transform, it.transform);
          var size = Math.hypot(tr[2], tr[3]);
          if (Math.abs(it.transform[1]) > 0.01 && Math.abs(it.transform[0]) < 0.01) return;    // vertical text: skip
          var fm = fcache[it.fontName] || (fcache[it.fontName] = fontMeta(it.fontName));
          items.push({ s:it.str, x:tr[4], yb:tr[5], size:size, w:it.width * vp.scale, bold:fm.bold, italic:fm.italic, family:fm.family });
        });
        // images and their placement, from the drawing commands
        var imgs = [], ctm = [1, 0, 0, 1, 0, 0], stack = [];
        for (var i = 0; i < ops.fnArray.length; i++) {
          var fn = ops.fnArray[i], a = ops.argsArray[i];
          if (fn === OPS.save) stack.push(ctm.slice());
          else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
          else if (fn === OPS.transform) ctm = pdfjsLib.Util.transform(ctm, a);
          else if (fn === OPS.paintImageXObject || fn === OPS.paintJpegXObject) {
            var m = pdfjsLib.Util.transform(vp.transform, ctm);
            var x0 = m[4], y0 = m[5], x1 = m[4] + m[0] + m[2], y1 = m[5] + m[1] + m[3];
            var bx = Math.min(x0, x1, m[4] + m[0], m[4] + m[2]), by = Math.min(y0, y1, m[5] + m[1], m[5] + m[3]);
            var bw = Math.max(x0, x1, m[4] + m[0], m[4] + m[2]) - bx, bh = Math.max(y0, y1, m[5] + m[1], m[5] + m[3]) - by;
            if (bw > 24 && bh > 24) imgs.push({ id:a[0], x:bx, y:by, w:bw, h:bh });
          }
        }
        var pdata = { w:vp.width, h:vp.height, items:items, blocks:[] };
        var big = imgs.filter(function (m2) { return m2.w * m2.h > vp.width * vp.height * 0.5; });
        var noText = items.filter(function (it) { return it.s.trim(); }).length < 3;
        return Promise.all(imgs.map(function (m2) {
          return imageToPng(pg, m2.id).then(function (png) {
            if (!png) return;
            // the same picture on several pages (a signature, a logo) is stored once
            var key = png.bytes.length + ":" + png.w + "x" + png.h;
            for (var mi = 0; mi < media.length; mi++) {
              var o = media[mi];
              if (o.key === key && sameBytes(o.bytes, png.bytes)) { m2.png = o; m2.idx = mi; return; }
            }
            png.key = key; m2.png = png; m2.idx = media.length; media.push(png);
          });
        })).then(function () {
          if (noText && big.length) scanned++;
          pdata.imgs = imgs.filter(function (m2) { return m2.png; });
          prepLines(pdata);
          return pdata;
        });
      }

      function imageToPng(pg, id) {
        return new Promise(function (resolve) {
          var done = false, timer = setTimeout(function () { if (!done) { done = true; resolve(null); } }, 4000);
          function got(img) {
            if (done) return; done = true; clearTimeout(timer);
            try {
              if (!img) return resolve(null);
              var cv = document.createElement("canvas"), g = cv.getContext("2d");
              if (img.bitmap) { cv.width = img.bitmap.width; cv.height = img.bitmap.height; g.drawImage(img.bitmap, 0, 0); }
              else if (img.data && img.width) {
                cv.width = img.width; cv.height = img.height;
                var id2 = g.createImageData(img.width, img.height), src = img.data, dst = id2.data, np = img.width * img.height;
                var kind = img.kind;   // 1 = 1bpp, 2 = RGB, 3 = RGBA
                if (kind === 3) dst.set(src.subarray(0, np * 4));
                else if (kind === 2) for (var p = 0; p < np; p++) { dst[p * 4] = src[p * 3]; dst[p * 4 + 1] = src[p * 3 + 1]; dst[p * 4 + 2] = src[p * 3 + 2]; dst[p * 4 + 3] = 255; }
                else if (kind === 1) {
                  var rowBytes = (img.width + 7) >> 3;
                  for (var yy = 0; yy < img.height; yy++) for (var xx = 0; xx < img.width; xx++) {
                    var bit = (src[yy * rowBytes + (xx >> 3)] >> (7 - (xx & 7))) & 1, v = bit ? 255 : 0, o = (yy * img.width + xx) * 4;
                    dst[o] = dst[o + 1] = dst[o + 2] = v; dst[o + 3] = 255;
                  }
                } else return resolve(null);
                g.putImageData(id2, 0, 0);
              } else return resolve(null);
              // keep Word files reasonable: cap very large images
              var max = 2000, s = Math.min(1, max / Math.max(cv.width, cv.height));
              if (s < 1) { var c2 = document.createElement("canvas"); c2.width = Math.round(cv.width * s); c2.height = Math.round(cv.height * s); c2.getContext("2d").drawImage(cv, 0, 0, c2.width, c2.height); cv = c2; }
              // keep transparency (stamps, logos) as PNG; photos as JPEG
              var opaque = true;
              try {
                var ad = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data;
                for (var ai = 3; ai < ad.length; ai += 16) if (ad[ai] < 250) { opaque = false; break; }
              } catch (e) {}
              canvasBlob(cv, opaque ? "image/jpeg" : "image/png", 0.85).then(blobBytes).then(function (b) {
                resolve({ bytes:b, ext:opaque ? "jpeg" : "png", w:cv.width, h:cv.height });
              });
            } catch (e) { resolve(null); }
          }
          try {
            if (pg.objs.has(id)) got(pg.objs.get(id)); else pg.objs.get(id, got);
          } catch (e) {
            try { pg.commonObjs.get(id, got); } catch (e2) { got(null); }
          }
        });
      }

      // text items -> lines -> paragraphs, and images placed in reading order
      // runs, text, extent and tab positions of a line (or a piece of one) from its items
      function finishLine(L) {
        L.x0 = L.items[0].x;
        var last = L.items[L.items.length - 1]; L.x1 = last.x + last.w;
        var runs = [], prev = null;
        L.tabs = [];
        L.items.forEach(function (it) {
          var text = it.s;
          if (prev) {
            var gap = it.x - (prev.x + prev.w);
            if (gap > it.size * 2.2) { text = "\t" + text.replace(/^\s+/, ""); L.tabs.push(it.x); }
            else if (gap > it.size * 0.18 && !/\s$/.test(prev.s) && !/^\s/.test(text)) text = " " + text;
          }
          var r = runs[runs.length - 1];
          var sz = Math.round(it.size * 2) / 2;
          if (r && r.bold === it.bold && r.italic === it.italic && r.size === sz && r.family === it.family) r.text += text;
          else runs.push({ text:text, bold:it.bold, italic:it.italic, size:sz, family:it.family });
          prev = it;
        });
        L.runs = runs;
        L.text = runs.map(function (r) { return r.text; }).join("");
        return L;
      }
      function joinSegs(segs, yb) {
        var items = []; segs.forEach(function (sg) { items = items.concat(sg.items); });
        return finishLine({ yb:yb, size:Math.max.apply(null, segs.map(function (sg) { return sg.size; })), items:items });
      }
      function prepLines(pdata) {
        var items = pdata.items.slice().sort(function (a, b) { return a.yb - b.yb || a.x - b.x; });
        var lines = [];
        items.forEach(function (it) {
          var L = null;
          for (var i = lines.length - 1; i >= 0 && i >= lines.length - 4; i--) {
            if (Math.abs(lines[i].yb - it.yb) < Math.max(lines[i].size, it.size) * 0.45) { L = lines[i]; break; }
          }
          if (!L) { L = { yb:it.yb, size:it.size, items:[] }; lines.push(L); }
          L.items.push(it); L.size = Math.max(L.size, it.size);
        });
        lines.forEach(function (L) {
          L.items.sort(function (a, b) { return a.x - b.x; });
          finishLine(L);
          // pieces of the line separated by wide gaps (columns)
          var segs = [], cur = null, prev = null;
          L.items.forEach(function (it) {
            if (!cur || it.x - (prev.x + prev.w) > it.size * 2.2) { cur = { yb:L.yb, size:0, items:[] }; segs.push(cur); }
            cur.items.push(it); cur.size = Math.max(cur.size, it.size); prev = it;
          });
          L.segs = segs.map(function (sg) { return finishLine(sg); }).filter(function (sg) { return sg.text.trim(); });
        });
        lines = lines.filter(function (L) { return L.text.trim(); });
        lines.forEach(function (L) { L.zone = L.yb < pdata.h * 0.075 ? "top" : L.yb > pdata.h * 0.93 ? "bottom" : ""; });
        pdata.lines = lines;
      }
      function hfKey(t) { return t.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase(); }
      // header and footer lines: the same text near the top or bottom of most pages (or of a 1-page doc's edge)
      function findHeaderFooter() {
        var count = {}, hf = { top:[], bottom:[] };
        pages.forEach(function (pg) {
          var seen = {};
          pg.lines.forEach(function (L) { if (L.zone) { var k = L.zone + "|" + hfKey(L.text); if (!seen[k]) { seen[k] = 1; count[k] = (count[k] || 0) + 1; } } });
        });
        var need = pages.length >= 2 ? Math.max(2, Math.ceil(pages.length * 0.5)) : Infinity;
        pages.forEach(function (pg, pi) {
          pg.lines.forEach(function (L) {
            if (!L.zone) return;
            var k = L.zone + "|" + hfKey(L.text);
            if (count[k] >= need) {
              L.hf = true;
              if (!hf[L.zone].some(function (x) { return x.key === k; })) hf[L.zone].push({ key:k, line:L, page:pg });
            }
          });
        });
        return hf;
      }
      // lines -> paragraphs within a column [left, right]
      function makeParas(lines, left, right) {
        var contentW = Math.max(1, right - left), mid = (left + right) / 2;
        var narrow = contentW < 160;            // a label column: short lines still belong together
        function align(L) {
          if (narrow) return "left";              // labels are left-aligned; short lines only look centred
          var w = L.x1 - L.x0;
          if (w < contentW * 0.85 && Math.abs((L.x0 + L.x1) / 2 - mid) < contentW * 0.04 && L.x0 > left + contentW * 0.05) return "center";
          if (w < contentW * 0.7 && Math.abs(L.x1 - right) < 4 && L.x0 > left + contentW * 0.3) return "right";
          return "left";
        }
        var paras = [], P = null;
        lines.forEach(function (L) {
          var a = align(L);
          if (P) {
            var gap = L.yb - P.lastYb, lh = P.lastSize * 1.55;
            var same = gap > 0 && gap <= Math.max(lh, P.lineGap ? P.lineGap * 1.25 : 0) && Math.abs(L.size - P.size) < 1.2 && a === P.align &&
                       (a !== "left" || Math.abs(L.x0 - P.x) < P.size * (narrow ? 2.6 : 1.2) || (P.lines === 1 && L.x0 < P.x && L.x0 >= left - 2)) &&
                       !/^\s*([•●▪\-–•▪◦]|\d{1,2}[.)]|[a-z][.)])\s/.test(L.text) &&
                       (narrow || P.lastX1 > right - contentW * 0.25) && !L.tabs.length && !P.tabs.length;
            if (same) {
              P.lineGap = P.lineGap || gap;
              var lastRun = P.runs[P.runs.length - 1];
              var joinSpace = /[-­]$/.test(lastRun.text) ? "" : " ";
              // a word wrapped without a hyphen in a narrow column ("Representati" + "ons,")
              if (narrow && /[a-z]$/.test(lastRun.text) && /^[a-z]/.test(L.text.trim()) && P.lastX1 >= right - P.lastSize * 0.9) joinSpace = "";
              if (joinSpace === "") lastRun.text = lastRun.text.replace(/­$/, "");
              L.runs.forEach(function (r, ri) {
                var t = ri === 0 ? joinSpace + r.text.replace(/^\s+/, "") : r.text;
                var lr = P.runs[P.runs.length - 1];
                if (lr.bold === r.bold && lr.italic === r.italic && lr.size === r.size && lr.family === r.family) lr.text += t;
                else P.runs.push({ text:t, bold:r.bold, italic:r.italic, size:r.size, family:r.family });
              });
              P.lastYb = L.yb; P.lastSize = L.size; P.lastX1 = L.x1; P.lines++;
              if (P.lines === 2 && L.x0 < P.x) { P.firstIndent = P.x - L.x0; P.x = L.x0; }
              return;
            }
          }
          P = { t:"p", runs:L.runs.map(function (r) { return Object.assign({}, r); }), x:L.x0, top:L.yb - L.size, yb:L.yb, lastYb:L.yb,
                size:L.size, lastSize:L.size, align:L.tabs.length ? "left" : a, lines:1, lastX1:L.x1, firstIndent:0, tabs:L.tabs.slice(), x1:L.x1,
                colLeft:left, colRight:right };
          paras.push(P);
        });
        return paras;
      }
      // Documents laid out with a narrow label column on the left and the text on the right
      // (contracts: "5. Warranties | 1. The Seller represents…"). Returns where the text column starts.
      function labelColumn(lines, left, right) {
        var segs = []; lines.forEach(function (L) { segs = segs.concat(L.segs || []); });
        var bins = {};
        segs.forEach(function (sg) { if (sg.x0 > left + 50) { var k = Math.round(sg.x0 / 3); bins[k] = (bins[k] || 0) + 1; } });
        var best = 0, bk = null;
        Object.keys(bins).forEach(function (k) { var c = (bins[k] || 0) + (bins[+k - 1] || 0) + (bins[+k + 1] || 0); if (c > best) { best = c; bk = +k; } });
        if (bk === null || best < Math.max(6, lines.length * 0.3)) return 0;
        var bx = Infinity;
        segs.forEach(function (sg) { if (Math.abs(sg.x0 / 3 - bk) <= 1.5) bx = Math.min(bx, sg.x0); });
        if (bx - left < 55 || bx > left + (right - left) * 0.45) return 0;
        var labels = segs.filter(function (sg) { return sg.x0 < bx - 20 && sg.x1 < bx - 3 && /[A-Za-z]{3,}/.test(sg.text); });
        var crossing = lines.filter(function (L) { return (L.segs || []).some(function (sg) { return sg.x0 < bx - 3 && sg.x1 > bx + 30; }); });
        if (labels.length < 2 || crossing.length > lines.length * 0.35) return 0;
        return bx;
      }
      function spaceOut(list, startTop) {
        var prevBottom = startTop;
        list.forEach(function (b) {
          var top = b.y, bottom = b.kind === "p" ? b.p.lastYb + b.p.lastSize * 0.3 : b.kind === "img" ? b.m.y + b.m.h : b.bottom;
          b.before = Math.max(0, top - prevBottom - (b.kind === "p" ? b.p.size * 0.25 : 0));
          prevBottom = Math.max(prevBottom, bottom);
        });
      }
      function buildBlocks(pdata, imgs) {
        var lines = pdata.lines.filter(function (L) { return !L.hf; });
        var left = lines.length ? Math.min.apply(null, lines.map(function (L) { return L.x0; })) : 72;
        var right = lines.length ? Math.max.apply(null, lines.map(function (L) { return L.x1; })) : pdata.w - 72;
        left = Math.max(18, Math.min(left, pdata.w * 0.3)); right = Math.min(pdata.w - 18, Math.max(right, pdata.w * 0.7));
        pdata.margins = { left:left, right:pdata.w - right, top:lines.length ? Math.max(18, lines[0].yb - lines[0].size) : 72 };
        pdata.left = left; pdata.right = right;
        function pBlock(p) { return { kind:"p", y:p.top, p:p }; }
        var bx = labelColumn(lines, left, right);
        var blocks;
        if (!bx) {
          blocks = makeParas(lines, left, right).map(pBlock);
          imgs.forEach(function (m) { blocks.push({ kind:"img", y:m.y, m:m }); });
          blocks.sort(function (a, b) { return a.y - b.y; });
          spaceOut(blocks, pdata.margins.top);
          pdata.blocks = blocks; pageEnd(pdata); return;
        }
        // split every line into its label part and its text part
        var labL = [], bodL = [], fullL = [];
        lines.forEach(function (L) {
          var sg = [];
          // a piece that runs across the column edge with a word gap right at the edge is two pieces
          (L.segs || [L]).forEach(function (g) {
            if (g.x0 < bx - 3 && g.x1 > bx + 2) {
              for (var k = 1; k < g.items.length; k++) {
                var pr = g.items[k - 1], it = g.items[k];
                if (it.x >= bx - 4 && pr.x + pr.w <= bx + 1 && it.x - (pr.x + pr.w) >= it.size * 0.25) {
                  sg.push(finishLine({ yb:L.yb, size:g.size, items:g.items.slice(0, k) }));
                  sg.push(finishLine({ yb:L.yb, size:g.size, items:g.items.slice(k) }));
                  return;
                }
              }
            }
            sg.push(g);
          });
          if (sg.some(function (g) { return g.x0 < bx - 3 && g.x1 > bx + 2; })) { fullL.push(L); return; }
          var lab = sg.filter(function (g) { return g.x1 <= bx + 2; }), bod = sg.filter(function (g) { return g.x0 >= bx - 3; });
          if (lab.length) labL.push(joinSegs(lab, L.yb));
          if (bod.length) bodL.push(joinSegs(bod, L.yb));
        });
        var ev = [];
        makeParas(labL, left, bx - 4).forEach(function (p) { ev.push({ t:"L", y:p.top, b:pBlock(p) }); });
        makeParas(bodL, bx, right).forEach(function (p) { ev.push({ t:"B", y:p.top, b:pBlock(p) }); });
        makeParas(fullL, left, right).forEach(function (p) { ev.push({ t:"F", y:p.top, b:pBlock(p) }); });
        imgs.forEach(function (m) { ev.push({ t:m.x >= bx - 3 ? "B" : "F", y:m.y, b:{ kind:"img", y:m.y, m:m } }); });
        ev.sort(function (a, b) { return a.y - b.y; });
        blocks = []; var table = null, row = null;
        ev.forEach(function (e) {
          if (e.t === "F") { table = null; row = null; blocks.push(e.b); return; }
          if (e.t === "L") {
            if (!table) { table = { kind:"table", y:e.y, bottom:e.y, rows:[], bx:bx, left:left, right:right }; blocks.push(table); }
            if (!row || row.body.length) { row = { label:[], body:[], y:e.y }; table.rows.push(row); }
            row.label.push(e.b);
          } else if (row) row.body.push(e.b);
          else { blocks.push(e.b); return; }
          var bot = e.b.kind === "p" ? e.b.p.lastYb + e.b.p.lastSize * 0.3 : e.b.m.y + e.b.m.h;
          table.bottom = Math.max(table.bottom, bot);
        });
        blocks.forEach(function (b) {
          if (b.kind !== "table") return;
          b.rows.forEach(function (r, ri) {
            var top = ri ? b.rows[ri - 1].bottom || r.y : r.y;
            spaceOut(r.label, r.y); spaceOut(r.body, r.y);
            r.label.concat(r.body).forEach(function (x) { r.bottom = Math.max(r.bottom || 0, x.kind === "p" ? x.p.lastYb + x.p.lastSize * 0.3 : x.m.y + x.m.h); });
            r.before = Math.max(0, r.y - top - 4);
          });
        });
        spaceOut(blocks, pdata.margins.top);
        pdata.blocks = blocks;
        pageEnd(pdata);
      }
      function pageEnd(pdata) {
        var end = 0;
        pdata.blocks.forEach(function (b) {
          end = Math.max(end, b.kind === "p" ? b.p.lastYb : b.kind === "img" ? b.m.y + b.m.h : b.bottom || 0);
        });
        pdata.endY = end;
      }

      return nextPage().then(function () {
        var hf = findHeaderFooter();
        pages.forEach(function (pg) { buildBlocks(pg, pg.imgs || []); });
        progress && progress("Writing the Word document…", 0.95);
        return writeDocx(pages, media, hf);
      }).then(function (blob) { return { blob:blob, pages:pages.length, scanned:scanned }; });
    });
  }

  function writeDocx(pages, media, hf) {
    var zip = new window.JSZip();
    var TW = 20;                 // twips per point
    var EMU = 12700;             // EMUs per point
    var rels = [], body = [];
    media.forEach(function (m, i) {
      zip.file("word/media/image" + (i + 1) + "." + m.ext, m.bytes);
      rels.push('<Relationship Id="rIdImg' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image' + (i + 1) + "." + m.ext + '"/>');
    });
    var same = pages.every(function (p) { return Math.abs(p.w - pages[0].w) < 2 && Math.abs(p.h - pages[0].h) < 2; });
    function hfXml(tag, list) {
      var ps = list.map(function (h) {
        var L = h.line, pg = h.page, w = pg.w, mid = Math.abs((L.x0 + L.x1) / 2 - w / 2) < w * 0.06, rgt = !mid && L.x0 > w * 0.5;
        var runs = L.runs.map(function (r) {
          return '<w:r><w:rPr><w:rFonts w:ascii="' + xmlEsc(r.family) + '" w:hAnsi="' + xmlEsc(r.family) + '"/>' + (r.bold ? "<w:b/>" : "") + (r.italic ? "<w:i/>" : "") +
            '<w:sz w:val="' + Math.round(r.size * 2) + '"/></w:rPr><w:t xml:space="preserve">' + xmlEsc(r.text.replace(/\t/g, " ")) + '</w:t></w:r>';
        }).join("");
        return '<w:p><w:pPr>' + (mid ? '<w:jc w:val="center"/>' : rgt ? '<w:jc w:val="right"/>' : "") + '</w:pPr>' + runs + '</w:p>';
      }).join("") || "<w:p/>";
      return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:' + tag + ' xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' + ps + '</w:' + tag + '>';
    }
    var hasHead = hf && hf.top.length, hasFoot = hf && hf.bottom.length;
    if (hasHead) { zip.file("word/header1.xml", hfXml("hdr", hf.top)); rels.push('<Relationship Id="rIdHdr1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'); }
    if (hasFoot) { zip.file("word/footer1.xml", hfXml("ftr", hf.bottom)); rels.push('<Relationship Id="rIdFtr1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>'); }
    function sectPr(p) {
      var m = p.margins || { left:72, right:72, top:72 };
      var refs = (hasHead ? '<w:headerReference w:type="default" r:id="rIdHdr1"/>' : "") + (hasFoot ? '<w:footerReference w:type="default" r:id="rIdFtr1"/>' : "");
      return '<w:sectPr>' + refs + '<w:pgSz w:w="' + Math.round(p.w * TW) + '" w:h="' + Math.round(p.h * TW) + '"' + (p.w > p.h ? ' w:orient="landscape"' : "") + '/>' +
        '<w:pgMar w:top="' + Math.round(Math.min(m.top, 144) * TW) + '" w:right="' + Math.round(Math.max(18, Math.min(m.right, 144)) * TW) + '" w:bottom="' + Math.round(54 * TW) + '" w:left="' + Math.round(Math.max(18, Math.min(m.left, 144)) * TW) + '" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
    }
    var imgId = 1;
    function runsXml(p) {
      var out = [];
      p.runs.forEach(function (r) {
        var rPr = '<w:rFonts w:ascii="' + xmlEsc(r.family || "Arial") + '" w:hAnsi="' + xmlEsc(r.family || "Arial") + '" w:cs="' + xmlEsc(r.family || "Arial") + '"/>' +
          (r.bold ? "<w:b/>" : "") + (r.italic ? "<w:i/>" : "") + '<w:sz w:val="' + Math.max(2, Math.round((r.size || 11) * 2)) + '"/>';
        r.text.split("\t").forEach(function (part, k) {
          if (k > 0) out.push('<w:r><w:rPr>' + rPr + '</w:rPr><w:tab/></w:r>');
          if (part) out.push('<w:r><w:rPr>' + rPr + '</w:rPr><w:t xml:space="preserve">' + xmlEsc(part) + '</w:t></w:r>');
        });
      });
      return out.join("");
    }
    // one paragraph (text or picture); "origin" is the x where this column starts, "maxW" its width
    function blockXml(b, origin, colRight, maxW, extraPPr) {
      var pPr = [extraPPr || ""], before = Math.round(Math.min(b.before || 0, 72) * TW);
      if (b.kind === "p") {
        var p = b.p, ind = Math.max(0, Math.round((p.x - origin) * TW));
        pPr.push('<w:spacing w:before="' + before + '" w:after="0"' + (p.lineGap ? ' w:line="' + Math.round(p.lineGap * TW) + '" w:lineRule="atLeast"' : "") + '/>');
        if (ind || p.firstIndent) pPr.push('<w:ind w:left="' + ind + '"' + (p.firstIndent ? ' w:firstLine="' + Math.round(p.firstIndent * TW) + '"' : "") + '/>');
        if (p.tabs && p.tabs.length) {
          pPr.push('<w:tabs>' + p.tabs.map(function (tx, ti) {
            var lastSeg = ti === p.tabs.length - 1, rightAligned = lastSeg && Math.abs(p.x1 - colRight) < 6;
            return rightAligned ? '<w:tab w:val="right" w:pos="' + Math.round((colRight - origin) * TW) + '"/>' : '<w:tab w:val="left" w:pos="' + Math.max(0, Math.round((tx - origin) * TW)) + '"/>';
          }).join("") + '</w:tabs>');
        }
        if (p.align !== "left") pPr.push('<w:jc w:val="' + (p.align === "center" ? "center" : "right") + '"/>');
        return '<w:p><w:pPr>' + pPr.join("") + '</w:pPr>' + runsXml(p) + '</w:p>';
      }
      var m = b.m, s = Math.min(1, maxW / m.w), cx = Math.round(m.w * s * EMU), cy = Math.round(m.h * s * EMU);
      var indImg = Math.max(0, Math.round((m.x - origin) * TW));
      pPr.push('<w:spacing w:before="' + before + '" w:after="0"/>');
      if (indImg && s === 1 && m.x + m.w <= colRight + 2) pPr.push('<w:ind w:left="' + indImg + '"/>');
      var id = imgId++;
      return '<w:p><w:pPr>' + pPr.join("") + '</w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="' + cx + '" cy="' + cy + '"/><wp:docPr id="' + id + '" name="Picture ' + id + '"/>' +
        '<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
        '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
        '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="' + id + '" name="image' + (m.idx + 1) + '"/><pic:cNvPicPr/></pic:nvPicPr>' +
        '<pic:blipFill><a:blip r:embed="rIdImg' + (m.idx + 1) + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
        '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>' +
        '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
    }
    // label column + text column, as a borderless two-column table
    function tableXml(t) {
      var w1 = Math.round((t.bx - t.left) * TW), w2 = Math.round((t.right - t.bx) * TW);
      var rows = t.rows.map(function (r, ri) {
        function cell(list, w, origin, colRight) {
          var inner = list.map(function (x, i) {
            var extra = i === 0 && r.before ? '' : '';
            if (i === 0) x.before = r.before || 0;
            return blockXml(x, origin, colRight, colRight - origin);
          }).join("") || "<w:p/>";
          return '<w:tc><w:tcPr><w:tcW w:w="' + w + '" w:type="dxa"/></w:tcPr>' + inner + '</w:tc>';
        }
        return '<w:tr>' + cell(r.label, w1, t.left, t.bx - 4) + cell(r.body, w2, t.bx, t.right) + '</w:tr>';
      }).join("");
      return '<w:tbl><w:tblPr><w:tblW w:w="' + (w1 + w2) + '" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
        '<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="115" w:type="dxa"/></w:tblCellMar>' +
        '<w:tblLook w:val="0000"/></w:tblPr><w:tblGrid><w:gridCol w:w="' + w1 + '"/><w:gridCol w:w="' + w2 + '"/></w:tblGrid>' + rows + '</w:tbl>';
    }
    pages.forEach(function (pg, pi) {
      var lastOfPage = pi === pages.length - 1;
      var blocks = pg.blocks;
      var lm = pg.left || 72, rm = pg.right || (pg.w - 72);
      if (!blocks.length) blocks = [{ kind:"p", before:0, p:{ runs:[{ text:"", size:11 }], align:"left", x:lm, firstIndent:0, size:11 } }];
      if (pi > 0 && blocks[0] && !(pages[pi - 1].endY < pages[pi - 1].h * 0.72)) blocks[0].before = Math.min(blocks[0].before || 0, 6);
      blocks.forEach(function (b, bi) {
        // let text flow from page to page; keep a page break only where the PDF page ended early on purpose
        var prevPg = pages[pi - 1];
        var newPage = bi === 0 && pi > 0 && same && prevPg && prevPg.endY !== undefined && prevPg.endY < prevPg.h * 0.72;
        var endSection = !same && bi === blocks.length - 1 && !lastOfPage;       // pages of different sizes get their own section
        if (b.kind === "table") {
          if (newPage) body.push('<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr><w:r><w:br w:type="page"/></w:r></w:p>');
          body.push(tableXml(b));
          if (endSection) body.push('<w:p><w:pPr>' + sectPr(pg) + '</w:pPr></w:p>');
          else if (blocks[bi + 1] && blocks[bi + 1].kind === "table") body.push('<w:p/>');
          return;
        }
        var extra = (newPage ? '<w:pageBreakBefore/>' : "");
        var x = blockXml(b, lm, rm, rm - lm, extra);
        if (endSection) x = x.replace("</w:pPr>", sectPr(pg) + "</w:pPr>");
        body.push(x);
      });
    });
    var doc = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>' + body.join("") + sectPr(pages[pages.length - 1] || { w:595, h:842 }) + '</w:body></w:document>';
    zip.file("word/document.xml", doc);
    zip.file("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      (hasHead ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : "") +
      (hasFoot ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : "") +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>');
    zip.file("_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>');
    zip.file("word/_rels/document.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' + rels.join("") + '</Relationships>');
    zip.file("word/styles.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial" w:eastAsia="Arial"/><w:sz w:val="22"/><w:lang w:val="en-IN"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>');
    var now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    zip.file("docProps/core.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      '<dc:creator>PDF Workbench</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">' + now + '</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">' + now + '</dcterms:modified></cp:coreProperties>');
    zip.file("docProps/app.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>PDF Workbench</Application></Properties>');
    return zip.generateAsync({ type:"blob", mimeType:"application/vnd.openxmlformats-officedocument.wordprocessingml.document", compression:"DEFLATE" });
  }

  // ======================= UI =======================
  function saveBlob(blob, name, types) {
    if (typeof window.showSaveFilePicker === "function" && window.self === window.top) {
      var asked = Date.now();
      return window.showSaveFilePicker({ suggestedName:name, types:types }).then(function (h) {
        return h.createWritable().then(function (w) { return w.write(blob).then(function () { return w.close(); }); }).then(function () { return h.name; });
      }, function (e) {
        // An instant "cancel" means the Save window never opened (some Chrome set-ups): save it anyway.
        if (e && e.name === "AbortError" && Date.now() - asked > 700) return null;
        return plain().then(function (n) { return n + " (Chrome didn't open its Save window, so it went to your Downloads folder)"; });
      });
    }
    return plain();
    function plain() {
      var url = URL.createObjectURL(blob), a = el("a", { href:url, download:name });
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
      return Promise.resolve(name);
    }
  }
  // Plain download straight to the Downloads folder: works in every browser, no dialog to miss.
  function directDownload(blob, name) {
    var url = URL.createObjectURL(blob), a = el("a", { href:url, download:name });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    status("Downloaded " + name + " to your Downloads folder.");
  }
  function saveButtons(label, blob, name, types) {
    var out = [el("button", { "class":"st-btn primary", type:"button", text:label, onclick:function () { directDownload(blob(), name); } })];
    if (typeof window.showSaveFilePicker === "function" && window.self === window.top) {
      out.push(el("button", { "class":"st-btn", type:"button", text:"Save as…", title:"Choose the folder and file name", onclick:function () {
        saveBlob(blob(), name, types).then(function (n) { status(n ? "Saved " + n : "Save cancelled."); }, function (e) { status("Could not save: " + (e.message || e), true); });
      } }));
    }
    return out;
  }
  function status(msg, bad) { var s = $("tvStatus"); if (s) { s.textContent = msg || ""; s.classList.toggle("bad", !!bad); } }
  function setProgress(msg, frac) {
    var b = $("tvBar"); if (b) { b.hidden = false; b.firstChild.style.width = Math.round(Math.min(1, Math.max(0, frac || 0)) * 100) + "%"; }
    status(msg);
  }
  function stopProgress() { var b = $("tvBar"); if (b) b.hidden = true; }

  function renderPreview(bytes, into, width, maxPages) {
    return pdfjsLib.getDocument({ data:bytes.slice(0), isEvalSupported:false }).promise.then(function (pdf) {
      into.textContent = "";
      var n = Math.min(pdf.numPages, maxPages || 3), chain = Promise.resolve();
      for (var i = 1; i <= n; i++) (function (k) {
        chain = chain.then(function () { return pdf.getPage(k); }).then(function (pg) {
          var v1 = pg.getViewport({ scale:1 }), dpr = Math.min(window.devicePixelRatio || 1, 2), vp = pg.getViewport({ scale:width / v1.width * dpr });
          var cv = el("canvas"); cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height); cv.style.width = width + "px";
          into.appendChild(cv);
          return pg.render({ canvasContext:cv.getContext("2d"), viewport:vp }).promise;
        });
      })(i);
      return chain.then(function () {
        if (pdf.numPages > n) into.appendChild(el("p", { "class":"tv-more", text:"+ " + (pdf.numPages - n) + " more page" + (pdf.numPages - n > 1 ? "s" : "") }));
        return pdf.numPages;
      });
    });
  }

  function shell() {
    var root = $("toolview"); root.textContent = "";
    var mark = '<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><path d="M8 3h11l7 7v17a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="var(--ink)"/><path d="M19 3v5a2 2 0 0 0 2 2h5" fill="var(--hl)"/><path d="M10.5 21.5l3.4-.8 7.7-7.7a1.6 1.6 0 0 0-2.3-2.3l-7.7 7.7z" fill="var(--hl)"/><path d="M10 25h12" stroke="var(--hl)" stroke-width="1.8" stroke-linecap="round"/></svg>';
    var tabs = el("nav", { "class":"st-tabs", "aria-label":"Convert" });
    Object.keys(TOOLS).forEach(function (k) {
      tabs.appendChild(el("button", { type:"button", "class":"st-tab", "data-tool":k, text:TOOLS[k].title, onclick:function () { window.PW.goTool(k); } }));
    });
    root.appendChild(el("header", { "class":"st-bar" }, [
      el("button", { "class":"home-btn", type:"button", title:"Back to the home page", "aria-label":"Back to the home page",
        html:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg><span>Home</span>', onclick:function () { window.PW.home(); } }),
      el("button", { "class":"brand", type:"button", html:mark + '<span class="name">PDF Workbench</span>', onclick:function () { window.PW.home(); } }),
      tabs, el("div", { "class":"sp" })
    ]));
    root.appendChild(el("main", { "class":"tv-main", id:"tvMain" }));
    // drop anywhere on the tool page
    root.addEventListener("dragover", function (e) { e.preventDefault(); var z = $("tvDrop"); if (z) z.classList.add("hot"); });
    root.addEventListener("dragleave", function (e) { if (e.target === root || !root.contains(e.relatedTarget)) { var z = $("tvDrop"); if (z) z.classList.remove("hot"); } });
    root.addEventListener("drop", function (e) {
      e.preventDefault(); var z = $("tvDrop"); if (z) z.classList.remove("hot");
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) pick(f);
    });
  }

  function view() {
    var t = TOOLS[cur], main = $("tvMain"); main.textContent = "";
    Array.prototype.forEach.call(document.querySelectorAll("#toolview .st-tab"), function (b) { b.classList.toggle("on", b.dataset.tool === cur); });
    if (cur === "scan") { scanView(main); return; }
    var s = state[cur] || (state[cur] = {});
    var card = el("section", { "class":"tv-card" });
    card.appendChild(el("h1", { text:t.title }));
    card.appendChild(el("p", { "class":"tv-lede", text:t.hint + " Your file stays on this device." }));
    var input = el("input", { type:"file", accept:t.accept, hidden:true, id:"tvFile" });
    input.addEventListener("change", function () { var f = input.files && input.files[0]; input.value = ""; if (f) pick(f); });
    var drop = el("div", { "class":"drop tv-drop", id:"tvDrop" }, [
      s.file ? el("button", { "class":"st-btn", type:"button", text:"Choose a different file", onclick:function () { input.click(); } })
             : el("button", { "class":"upload", type:"button", html:'<svg viewBox="0 0 24 24"><path d="M12 16V4M6 10l6-6 6 6M4 20h16"/></svg>' + (cur === "word-to-pdf" ? "Choose a Word file" : "Choose a PDF"), onclick:function () { input.click(); } }),
      el("p", { "class":"or", style:s.file ? "font-weight:600;color:var(--ink)" : null, text:s.file ? s.file.name + " · " + mb(s.file.size) : "or drop it here" }), input
    ]);
    card.appendChild(drop);

    if (cur === "compress") {
      s.level = s.level || "recommended";
      var opts = el("div", { "class":"tv-levels", role:"radiogroup", "aria-label":"Compression level" });
      Object.keys(LEVELS).forEach(function (k) {
        var L = LEVELS[k];
        var b = el("button", { type:"button", role:"radio", "aria-checked":String(s.level === k), "data-level":k, "class":"tv-level" + (s.level === k ? " on" : ""), onclick:function () { s.level = k; s.result = null; view(); } },
          [el("b", { text:L.label }), el("span", { text:L.note }), el("em", { "class":"tv-est", text:estText(s, k) })]);
        opts.appendChild(b);
      });
      card.appendChild(opts);
    }
    if (cur === "word-to-pdf") card.appendChild(el("p", { "class":"st-hint", text:"Text stays real text in the PDF. Fonts are matched to the closest clean sans-serif or serif face, so very complex layouts can shift slightly. Old .doc files need to be saved as .docx first." }));
    if (cur === "pdf-to-word") card.appendChild(el("p", { "class":"st-hint", text:"Works best with PDFs made from Word or other documents. Paragraphs, fonts, bold and italic, alignment and pictures come across; complex tables become plain text. Scanned pages are added as pictures." }));

    var go = el("button", { "class":"st-btn primary tv-go", type:"button", id:"tvGo", text:{ compress:"Compress PDF", "pdf-to-word":"Convert to Word", "word-to-pdf":"Convert to PDF" }[cur],
      disabled:!s.file, onclick:run });
    card.appendChild(go);
    card.appendChild(el("div", { "class":"tv-bar", id:"tvBar", hidden:true }, [el("i")]));
    card.appendChild(el("div", { "class":"st-status", id:"tvStatus" }));
    var res = el("div", { "class":"tv-result", id:"tvResult" });
    card.appendChild(res);
    main.appendChild(card);
    var pv = el("div", { "class":"tv-preview", id:"tvPreview" });
    main.appendChild(pv);
    if (s.result) showResult();
  }

  // Work out every level's result as soon as a PDF is chosen, so each option shows the size it will
  // give. Results are kept, so pressing Compress afterwards is instant.
  function estText(s, k) {
    var e = s.est && s.est[k];
    if (!s.file) return "";
    if (!e) return s.estimating ? "Working out size…" : "";
    if (e.error) return "";
    if (e.bytes.length >= s.file.size) return "No saving for this file";
    return "\u2248 " + mb(e.bytes.length) + "  (\u2212" + Math.round((1 - e.bytes.length / s.file.size) * 100) + "%)";
  }
  function paintEst(s) {
    if (cur !== "compress" || state.compress !== s) return;
    Array.prototype.forEach.call(document.querySelectorAll(".tv-level"), function (b) {
      var em = b.querySelector(".tv-est"); if (em) em.textContent = estText(s, b.getAttribute("data-level"));
    });
  }
  function estimateAll(s, f) {
    if (f.size > 60 * 1048576) return;                       // very large files: work it out on Compress only
    var token = s.estToken = {}, order = ["recommended", "strong", "light", "image"];
    s.estimating = true; paintEst(s);
    f.arrayBuffer().then(function (buf) {
      var bytes = new Uint8Array(buf), i = 0;
      function next() {
        if (s.estToken !== token || s.file !== f) return;
        if (i >= order.length) { s.estimating = false; paintEst(s); return; }
        var k = order[i++];
        return compressPdf(bytes, k, null).then(function (r) { if (s.estToken === token) s.est[k] = r; },
                                                function () { if (s.estToken === token) s.est[k] = { error:true }; })
          .then(function () { paintEst(s); }).then(tick).then(next);
      }
      return next();
    })["catch"](function () { s.estimating = false; paintEst(s); });
  }

  function pick(f) {
    if (cur === "scan") { if (window.PWScan) window.PWScan._add([f]); return; }
    var s = state[cur] || (state[cur] = {});
    var isPdf = /\.pdf$/i.test(f.name) || f.type === "application/pdf";
    var isDocx = /\.docx$/i.test(f.name);
    if (cur === "word-to-pdf" && !isDocx) {
      if (/\.doc$/i.test(f.name)) { status("Old .doc files can't be read in the browser. Open it in Word and use Save As → Word Document (.docx).", true); return; }
      status("Choose a Word document (.docx).", true); return;
    }
    if (cur !== "word-to-pdf" && !isPdf) { status("Choose a PDF file.", true); return; }
    s.file = f; s.result = null; s.est = {}; view(); status("");
    if (cur === "compress") estimateAll(s, f);
  }

  function run() {
    var s = state[cur], f = s.file; if (!f) return;
    var go = $("tvGo"); go.disabled = true;
    $("tvResult").textContent = ""; $("tvPreview").textContent = "";
    var t0 = performance.now();
    var job;
    var ready = cur === "compress" && s.est && s.est[s.level] && s.est[s.level].bytes;
    if (ready) job = Promise.resolve({ bytes:s.est[s.level].bytes, stats:s.est[s.level].stats, before:f.size, after:s.est[s.level].bytes.length });
    else if (cur === "compress") job = f.arrayBuffer().then(function (b) { return compressPdf(new Uint8Array(b), s.level, setProgress); })
      .then(function (r) { return { bytes:r.bytes, stats:r.stats, before:f.size, after:r.bytes.length }; });
    else if (cur === "word-to-pdf") job = wordToPdf(f, setProgress).then(function (r) { return { bytes:r.bytes, pages:r.pages }; });
    else job = f.arrayBuffer().then(function (b) { return pdfToWord(new Uint8Array(b), setProgress); });
    job.then(function (r) {
      r.ms = performance.now() - t0; s.result = r; stopProgress(); go.disabled = false; showResult();
    })["catch"](function (e) {
      stopProgress(); go.disabled = false;
      var m = (e && e.message) || String(e);
      if (/password|encrypt/i.test(m)) m = "This PDF is password-protected. Remove the password first.";
      status("Could not convert this file: " + m, true);
    });
  }

  function baseName() { return (state[cur].file.name || "document").replace(/\.(pdf|docx)$/i, ""); }

  function showResult() {
    var s = state[cur], r = s.result, res = $("tvResult"), pv = $("tvPreview");
    res.textContent = ""; status("");
    var pdfTypes = [{ description:"PDF document", accept:{ "application/pdf":[".pdf"] } }];
    if (cur === "compress") {
      var keepOriginal = r.after >= r.before;
      var pct = Math.round((1 - r.after / r.before) * 100);
      res.appendChild(el("div", { "class":"tv-stat" }, [
        el("b", { text:keepOriginal ? "Already well compressed" : "\u2212" + pct + "%" }),
        el("span", { text:keepOriginal ? "This PDF is already compact. The compressed version wasn't smaller, so keep your original." : mb(r.before) + " \u2192 " + mb(r.after) })
      ]));
      if (r.stats && !r.stats.raster && r.stats.images === 0 && !keepOriginal) res.appendChild(el("p", { "class":"st-hint", text:"This PDF has no photos or scans, so only the file structure could be tidied up." }));
      if (r.stats && r.stats.raster) res.appendChild(el("p", { "class":"st-hint", text:"Pages are now images: text can't be selected or edited in this version." }));
      if (!keepOriginal) {
        res.appendChild(el("div", { "class":"tv-actions" }, saveButtons("Download compressed PDF", function () { return new Blob([r.bytes], { type:"application/pdf" }); }, baseName() + "-compressed.pdf", pdfTypes).concat([
          el("button", { "class":"st-btn", type:"button", text:"Open in editor", onclick:function () { window.PW.openBytes(r.bytes.slice(0), baseName() + "-compressed.pdf"); } })
        ])));
        renderPreview(r.bytes, pv, Math.min(520, pv.clientWidth - 20 || 480), 2)["catch"](function () {});
      }
    } else if (cur === "word-to-pdf") {
      res.appendChild(el("div", { "class":"tv-stat" }, [el("b", { text:"Ready" }), el("span", { text:r.pages + " page" + (r.pages === 1 ? "" : "s") + " · " + mb(r.bytes.length) })]));
      res.appendChild(el("div", { "class":"tv-actions" }, saveButtons("Download PDF", function () { return new Blob([r.bytes], { type:"application/pdf" }); }, baseName() + ".pdf", pdfTypes).concat([
        el("button", { "class":"st-btn", type:"button", text:"Open in editor", onclick:function () { window.PW.openBytes(r.bytes.slice(0), baseName() + ".pdf"); } })
      ])));
      renderPreview(r.bytes, pv, Math.min(520, pv.clientWidth - 20 || 480), 3)["catch"](function () {});
    } else {
      res.appendChild(el("div", { "class":"tv-stat" }, [el("b", { text:"Ready" }), el("span", { text:r.pages + " page" + (r.pages === 1 ? "" : "s") + " · " + mb(r.blob.size) })]));
      if (r.scanned) res.appendChild(el("p", { "class":"st-hint", text:r.scanned + " scanned page" + (r.scanned > 1 ? "s were" : " was") + " added as a picture. To get editable text from a scan, open it in the editor, use Make text editable, save, then convert." }));
      res.appendChild(el("div", { "class":"tv-actions" }, saveButtons("Download Word file", function () { return r.blob; }, baseName() + ".docx",
        [{ description:"Word document", accept:{ "application/vnd.openxmlformats-officedocument.wordprocessingml.document":[".docx"] } }])));
    }
  }

  function open(tool) {
    if (!built) { shell(); built = true; }
    cur = TOOLS[tool] ? tool : cur;
    view();
  }
  window.PWTools = { open:open, _compress:compressPdf, _wordToPdf:wordToPdf, _pdfToWord:pdfToWord };
})();
