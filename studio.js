/* PDF Workbench: Create
   Company profile, letterheads (built-in designs or the company's own), letters, and GST invoices,
   quotations and proforma invoices. Everything is generated in the browser with pdf-lib and saved
   only in this browser (localStorage). Loaded on demand by index.html, which provides window.PW. */
(function () {
  "use strict";

  var A4 = [595.28, 841.89];
  var STATES = [
    ["01","Jammu and Kashmir"],["02","Himachal Pradesh"],["03","Punjab"],["04","Chandigarh"],["05","Uttarakhand"],
    ["06","Haryana"],["07","Delhi"],["08","Rajasthan"],["09","Uttar Pradesh"],["10","Bihar"],["11","Sikkim"],
    ["12","Arunachal Pradesh"],["13","Nagaland"],["14","Manipur"],["15","Mizoram"],["16","Tripura"],["17","Meghalaya"],
    ["18","Assam"],["19","West Bengal"],["20","Jharkhand"],["21","Odisha"],["22","Chhattisgarh"],["23","Madhya Pradesh"],
    ["24","Gujarat"],["26","Dadra and Nagar Haveli and Daman and Diu"],["27","Maharashtra"],["29","Karnataka"],["30","Goa"],
    ["31","Lakshadweep"],["32","Kerala"],["33","Tamil Nadu"],["34","Puducherry"],["35","Andaman and Nicobar Islands"],
    ["36","Telangana"],["37","Andhra Pradesh"],["38","Ladakh"],["97","Other Territory"],["96","Outside India (export)"]
  ];
  var GST_RATES = [0, 0.25, 3, 5, 18, 40];
  // Usual GST rates by HSN heading (first 4 digits), from the CBIC rate schedule
  // in force from 22 Sep 2025. Only a suggestion: the user can change it, and
  // their change is remembered for that HSN code (pw.hsnRates).
  var HSN_RATES = {
    "2505": [5, "natural sands, incl. silica and quartz sand"],
    "2506": [5, "quartz and quartzite"],
    "2517": [5, "gravel, crushed stone and aggregates"],
    "2523": [18, "cement and clinker"],
    "2529": [5, "feldspar and fluorspar"],
    "2530": [5, "other mineral substances"]
  };
  function hsnKey(h) { return String(h || "").replace(/\D/g, ""); }
  function hsnLearned() { return store.get("pw.hsnRates", {}); }
  function learnHsnRate(h, rate) {
    var k = hsnKey(h); if (k.length < 4) return;
    var m = hsnLearned(); m[k] = rate; store.set("pw.hsnRates", m);
  }
  // your own earlier rate for this exact code, then for its heading, then the usual rate
  function suggestGst(h) {
    var k = hsnKey(h); if (k.length < 4) return null;
    var m = hsnLearned();
    if (m[k] != null) return { rate:m[k], why:"the rate you used before for HSN " + k };
    if (m[k.slice(0, 4)] != null) return { rate:m[k.slice(0, 4)], why:"the rate you used before for HSN " + k.slice(0, 4) };
    var t = HSN_RATES[k.slice(0, 4)];
    return t ? { rate:t[0], why:"usual rate for HSN " + k.slice(0, 4) + " (" + t[1] + "). Change it if your item is different" } : null;
  }
  var DESIGNS = [
    { id:"classic", name:"Classic" }, { id:"modern", name:"Modern" }, { id:"band", name:"Bold band" },
    { id:"sidebar", name:"Side strip" }, { id:"minimal", name:"Minimal" }, { id:"elegant", name:"Elegant" }
  ];
  var DOC_TYPES = {
    invoice:   { title:"TAX INVOICE",      prefix:"INV", dueLabel:"Due date",     terms:"Payment due within 15 days of the invoice date.\nPlease quote the invoice number with your payment." },
    quotation: { title:"QUOTATION",        prefix:"QTN", dueLabel:"Valid until",  terms:"Prices are valid until the date shown.\nGST extra as applicable. Delivery within 7 days of confirmed order." },
    proforma:  { title:"PROFORMA INVOICE", prefix:"PI",  dueLabel:"Valid until",  terms:"This is a proforma invoice, not a tax invoice.\nGoods will be dispatched on receipt of payment." }
  };

  // ---------------- small helpers ----------------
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
  var store = {
    get:function (k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set:function (k, v) {
      try { localStorage.setItem(k, JSON.stringify(v)); return true; }
      catch (e) { status("Your browser's storage is full, so this change wasn't saved. Use smaller images.", true); return false; }
    }
  };
  function today() { var d = new Date(); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
  function addDays(iso, n) { var d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + n); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function fmtDate(iso) {
    if (!iso) return "";
    var d = new Date(iso + "T00:00:00"); if (isNaN(d)) return iso;
    return pad2(d.getDate()) + " " + ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][d.getMonth()] + " " + d.getFullYear();
  }
  function fy(iso) {
    var d = new Date((iso || today()) + "T00:00:00"), y = d.getFullYear();
    if (d.getMonth() < 3) y--;
    return y + "-" + String(y + 1).slice(2);
  }
  function stateName(code) { for (var i = 0; i < STATES.length; i++) if (STATES[i][0] === code) return STATES[i][1]; return ""; }
  function num(v) { var n = parseFloat(String(v).replace(/,/g, "")); return isFinite(n) ? n : 0; }
  function money(n) {
    var neg = n < 0; n = Math.abs(n);
    var s = n.toFixed(2), parts = s.split("."), x = parts[0];
    var last3 = x.slice(-3), rest = x.slice(0, -3);
    if (rest) last3 = "," + last3;
    rest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",");
    return (neg ? "-" : "") + rest + last3 + "." + parts[1];
  }
  // Indian numbering in words: lakh and crore
  function inWords(amount) {
    var ones = ["","One","Two","Three","Four","Five","Six","Seven","Eight","Nine","Ten","Eleven","Twelve","Thirteen",
                "Fourteen","Fifteen","Sixteen","Seventeen","Eighteen","Nineteen"];
    var tens = ["","","Twenty","Thirty","Forty","Fifty","Sixty","Seventy","Eighty","Ninety"];
    function two(n) { return n < 20 ? ones[n] : tens[Math.floor(n / 10)] + (n % 10 ? " " + ones[n % 10] : ""); }
    function three(n) { var h = Math.floor(n / 100), r = n % 100; return (h ? ones[h] + " Hundred" + (r ? " " : "") : "") + (r ? two(r) : ""); }
    function words(n) {
      if (n === 0) return "Zero";
      var out = [], crore = Math.floor(n / 1e7); n %= 1e7;
      var lakh = Math.floor(n / 1e5); n %= 1e5;
      var thou = Math.floor(n / 1e3); n %= 1e3;
      if (crore) out.push(words(crore) + " Crore");
      if (lakh) out.push(two(lakh) + " Lakh");
      if (thou) out.push(two(thou) + " Thousand");
      if (n) out.push(three(n));
      return out.join(" ");
    }
    amount = Math.round(amount * 100) / 100;
    var r = Math.floor(amount), p = Math.round((amount - r) * 100);
    return "Indian Rupees " + words(r) + (p ? " and " + two(p) + " Paise" : "") + " Only";
  }
  function hexRgb(h) {
    h = (h || "#0f7b5f").replace("#", "");
    if (h.length === 3) h = h.split("").map(function (c) { return c + c; }).join("");
    var n = parseInt(h, 16);
    return PDFLib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  }
  function tint(h, t) {   // mix a colour with white (t = 0..1 white share)
    h = (h || "#0f7b5f").replace("#", ""); var n = parseInt(h, 16);
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return PDFLib.rgb((r + (255 - r) * t) / 255, (g + (255 - g) * t) / 255, (b + (255 - b) * t) / 255);
  }
  var GREY = null, INK = null, LINE = null;
  function debounce(fn, ms) { var t = 0; return function () { clearTimeout(t); t = setTimeout(fn, ms); }; }
  function dataUrlBytes(u) {
    var b64 = u.split(",")[1], bin = atob(b64), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesB64(bytes) {
    var s = "", CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(s);
  }

  // ---------------- state ----------------
  var DEFAULT_PROFILE = {
    name:"", tagline:"", address:"", state:"", phone:"", email:"", website:"", gstin:"", pan:"", cin:"",
    pin:"", color:"#0f7b5f", design:"modern", logo:null, signature:null, stamp:null, signName:"", signTitle:"Authorised Signatory",
    signature2:null, signName2:"", signTitle2:"Director", signature3:null, signName3:"", signTitle3:"Director",
    signature4:null, signName4:"", signTitle4:"Director", signerCount:1,
    bankName:"", bankAcName:"", bankAc:"", bankIfsc:"", bankBranch:"", upi:"", custom:null, customTop:140, customBottom:80,
    allPages:true, logoScale:100, logoDX:0, logoDY:0, logoBox:true, hideName:false, nameDX:0, nameDY:0, addrDX:0, addrDY:0
  };
  // business profiles: one per GSTIN / company the person bills from. "main" keeps the original storage key.
  function pkey(id) { return !id || id === "main" ? "pw.profile" : "pw.profile." + id; }
  function localProfiles() {
    var pr = store.get("pw.profiles", null);
    if (!pr || !Array.isArray(pr.list) || !pr.list.length) pr = { list:[{ id:"main" }], active:"main" };
    if (!pr.list.some(function (x) { return x.id === pr.active; })) pr.active = pr.list[0].id;
    return pr;
  }
  var profiles = localProfiles(), cloudProfiles = null;
  var profile = Object.assign({}, DEFAULT_PROFILE, store.get(pkey(profiles.active), {}));
  var letter = Object.assign({ date:today(), ref:"", to:"", subject:"", body:"", closing:"Yours sincerely,", sign:true, stamp:false },
                             store.get("pw.letter", {}));
  var clients = store.get("pw.clients", []);
  var counters = store.get("pw.counters", {});
  var inv = store.get("pw.invoice", null) || newInvoice("invoice");
  var tab = "invoice", lhMode = "blank", libs = null, fonts = null, lastBytes = null, lastName = "", genToken = 0;
  var applySrc = null;   // PDF chosen for "Add letterhead to a PDF"
  var products = [], busy = false;

  // short code that keeps each profile's numbers apart, e.g. INV/AP/2026-27/001
  function pcode() {
    var c = String(profile.code || "").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 8);
    if (c) return c;
    if (profiles.active === "main") return "";
    var i = 0; profiles.list.forEach(function (x, j) { if (x.id === profiles.active) i = j; });
    return "B" + (i + 1);
  }
  function numPrefix(type, date) { var c = pcode(); return DOC_TYPES[type].prefix + (c ? "/" + c : "") + "/" + fy(date) + "/"; }
  function counterKey(type, date) { return type + (profiles.active !== "main" ? ":" + profiles.active : "") + ":" + fy(date); }
  function nextNumber(type, date) {
    return numPrefix(type, date) + String((counters[counterKey(type, date)] || 0) + 1).padStart(3, "0");
  }
  function newInvoice(type) {
    var d = today();
    return { type:type, number:nextNumber(type, d), autoNumber:true, date:d, due:addDays(d, type === "invoice" ? 15 : 30),
      client:{ name:"", address:"", gstin:"", state:"", phone:"" }, place:"",
      items:[{ desc:"", hsn:"", qty:1, unit:"Nos", rate:0, gst:18 }], discount:0,
      notes:"", terms:DOC_TYPES[type].terms, format:"modern", showBank:true, showUpi:false, showSign:true, showStamp:true, ref:"" };
  }
  function saveProfile() { if (cloud()) { saveCloudProfile(); return; } store.set(pkey(profiles.active), profile); }
  function saveInv() { store.set("pw.invoice", inv); }
  function saveLetter() { store.set("pw.letter", letter); }

  // ---------------- libraries (fontkit + Unicode font for ₹, QR codes) ----------------
  function loadScript(src) {
    return new Promise(function (ok, bad) {
      var s = document.createElement("script"); s.src = src; s.onload = ok;
      s.onerror = function () { bad(new Error("Could not load " + src)); }; document.head.appendChild(s);
    });
  }
  // load packets live in loads.js, fetched the first time the Loads tab is opened
  var loadsP = null;
  function loadLoads() {
    if (window.PWLoads) return Promise.resolve();
    if (!loadsP) loadsP = loadScript("loads.js?v=" + ((window.PW && window.PW.build) || "")).then(null, function (e) { loadsP = null; throw e; });
    return loadsP;
  }
  var regenLoads = debounce(function () { if (tab === "loads") generate(); }, 350);
  function loadLibs() {
    if (libs) return libs;
    libs = Promise.all([
      window.fontkit ? null : loadScript("vendor/fontkit.min.js"),
      window.qrcode ? null : loadScript("vendor/qrcode.js"),
      fetch("vendor/fonts/NotoSans-400Regular.ttf").then(function (r) { return r.arrayBuffer(); }),
      fetch("vendor/fonts/NotoSans-700Bold.ttf").then(function (r) { return r.arrayBuffer(); })
    ]).then(function (r) {
      fonts = { regular:new Uint8Array(r[2]), bold:new Uint8Array(r[3]) };
      GREY = PDFLib.rgb(0.38, 0.4, 0.45); INK = PDFLib.rgb(0.1, 0.11, 0.14); LINE = PDFLib.rgb(0.82, 0.84, 0.82);
    })["catch"](function (e) { libs = null; throw e; });
    return libs;
  }

  // A document with our fonts embedded. Times is used only for the Elegant letterhead's name.
  function newDoc() {
    return PDFLib.PDFDocument.create().then(function (doc) {
      doc.registerFontkit(window.fontkit);
      return Promise.all([
        doc.embedFont(fonts.regular, { subset:true }), doc.embedFont(fonts.bold, { subset:true }),
        doc.embedFont(PDFLib.StandardFonts.TimesRomanBold), doc.embedFont(PDFLib.StandardFonts.TimesRomanItalic)
      ]).then(function (f) {
        doc.setProducer("PDF Workbench"); doc.setCreator("PDF Workbench");
        return { doc:doc, F:f[0], B:f[1], T:f[2], TI:f[3], imgs:{} };
      });
    });
  }
  function embedImg(ctx, key, img) {
    if (!img || !img.dataUrl) return Promise.resolve(null);
    if (ctx.imgs[key]) return Promise.resolve(ctx.imgs[key]);
    var bytes = dataUrlBytes(img.dataUrl);
    var p = /^data:image\/png/i.test(img.dataUrl) ? ctx.doc.embedPng(bytes) : ctx.doc.embedJpg(bytes);
    return p.then(function (e) { ctx.imgs[key] = e; return e; });
  }
  function prepImages(ctx, designOverride) {
    return Promise.all([embedImg(ctx, "logo", profile.logo), embedImg(ctx, "signature", profile.signature),
                        embedImg(ctx, "stamp", profile.stamp),
                        embedImg(ctx, "signature2", profile.signature2), embedImg(ctx, "signature3", profile.signature3),
                        embedImg(ctx, "signature4", profile.signature4)]).then(function () {
      if ((designOverride || profile.design) !== "custom" || !profile.custom) return;
      var c = profile.custom;
      if (c.kind === "pdf") {
        return PDFLib.PDFDocument.load(dataUrlBytes(c.dataUrl)).then(function (src) {
          return ctx.doc.embedPage(src.getPage(0));
        }).then(function (pg) { ctx.imgs.custom = pg; ctx.imgs.customIsPage = true; });
      }
      return embedImg(ctx, "custom", c);
    });
  }

  // text helpers (y measured from the top of the page)
  function T(page, str, x, y, size, font, color, opt) {
    str = String(str == null ? "" : str); if (!str) return 0;
    var w = safeWidth(font, str, size);
    if (opt && opt.align === "right") x -= w; else if (opt && opt.align === "center") x -= w / 2;
    try { page.drawText(str, { x:x, y:page.getHeight() - y, size:size, font:font, color:color || INK }); }
    catch (e) { if (opt && opt.fallback) page.drawText(str, { x:x, y:page.getHeight() - y, size:size, font:opt.fallback, color:color || INK }); }
    return w;
  }
  function safeWidth(font, str, size) { try { return font.widthOfTextAtSize(str, size); } catch (e) { return str.length * size * 0.5; } }
  function wrap(str, font, size, width) {
    var out = [];
    String(str || "").split(/\r?\n/).forEach(function (para) {
      if (!para.trim()) { out.push(""); return; }
      var words = para.split(/\s+/), line = "";
      words.forEach(function (w) {
        var t = line ? line + " " + w : w;
        if (safeWidth(font, t, size) <= width || !line) {
          // a single word wider than the line: break it
          if (!line && safeWidth(font, t, size) > width) {
            var part = "";
            for (var i = 0; i < w.length; i++) {
              if (safeWidth(font, part + w[i], size) > width && part) { out.push(part); part = ""; }
              part += w[i];
            }
            line = part; return;
          }
          line = t;
        } else { out.push(line); line = w; }
      });
      out.push(line);
    });
    return out;
  }
  function rect(page, x, y, w, h, color, opt) {
    var o = { x:x, y:page.getHeight() - y - h, width:w, height:h };
    if (color) o.color = color;
    if (opt && opt.border) { o.borderColor = opt.border; o.borderWidth = opt.bw || 0.6; }
    if (!color) o.opacity = 0, o.borderOpacity = 1;
    page.drawRectangle(o);
  }
  function hline(page, x1, x2, y, color, t) {
    page.drawLine({ start:{ x:x1, y:page.getHeight() - y }, end:{ x:x2, y:page.getHeight() - y }, thickness:t || 0.6, color:color || LINE });
  }
  function vline(page, x, y1, y2, color, t) {
    page.drawLine({ start:{ x:x, y:page.getHeight() - y1 }, end:{ x:x, y:page.getHeight() - y2 }, thickness:t || 0.6, color:color || LINE });
  }
  function drawImg(page, img, x, y, maxW, maxH, align) {
    if (!img) return { w:0, h:0 };
    var s = Math.min(maxW / img.width, maxH / img.height);
    var w = img.width * s, h = img.height * s;
    if (align === "center") x -= w / 2; else if (align === "right") x -= w;
    page.drawImage(img, { x:x, y:page.getHeight() - y - h, width:w, height:h });
    return { w:w, h:h, x:x };
  }
  // signatories: slot 1 is the original signature/signName/signTitle; slots 2-4 are other directors
  var MAX_SIGNERS = 4;
  function signKey(i, base) { return i === 1 ? base : base + i; }
  function signer(i) {
    return { i:i, img:signKey(i, "signature"), name:profile[signKey(i, "signName")] || "", title:profile[signKey(i, "signTitle")] || "",
             has:!!profile[signKey(i, "signature")] };
  }
  function signerSlots() {
    var n = Math.max(1, Math.min(MAX_SIGNERS, +profile.signerCount || 1));
    for (var i = 2; i <= MAX_SIGNERS; i++) if (profile[signKey(i, "signature")] || profile[signKey(i, "signName")]) n = Math.max(n, i);
    var out = []; for (i = 1; i <= n; i++) out.push(signer(i)); return out;
  }
  function letterSigns(i) { return !!letter[i === 1 ? "sign" : "sign" + i]; }
  // the logo, at the size and position the person chose (drag it on the preview, or use the size slider)
  var lastLogoRect = null;
  function drawLogo(ctx, page, x, y, maxW, maxH, align, opt) {
    var img = ctx.imgs.logo; if (!img) return { w:0, h:0, x:x };
    var k = Math.max(0.4, Math.min(2.5, (+profile.logoScale || 100) / 100));
    var sc = Math.min(maxW * k / img.width, maxH * k / img.height), w = img.width * sc, h = img.height * sc;
    if (align === "center") x -= w / 2; else if (align === "right") x -= w;
    var rx = x + (+profile.logoDX || 0), ry = y + (+profile.logoDY || 0);
    if (opt && opt.box) page.drawRectangle({ x:rx - opt.px, y:page.getHeight() - ry - h - opt.py, width:w + 2 * opt.px, height:h + 2 * opt.py, color:PDFLib.rgb(1, 1, 1), opacity:1 });
    page.drawImage(img, { x:rx, y:page.getHeight() - ry - h, width:w, height:h });
    if (!ctx.logoRect) { ctx.logoRect = { x:rx, y:ry, w:w, h:h }; if (!ctx.thumb) lastLogoRect = lastRects.logo = ctx.logoRect; }
    return { w:w, h:h, x:x };
  }
  // movable header text ("name" = company name + tagline, "addr" = address and contact lines)
  var lastRects = {}, letterParts = [];
  function MT(ctx, what, page, str, x, y, size, font, color, opt) {
    var dx = +profile[what + "DX"] || 0, dy = +profile[what + "DY"] || 0;
    var w = T(page, str, x + dx, y + dy, size, font, color, opt);
    if (w && ctx.lhPage === 1 && !ctx.thumb) {
      var al = opt && opt.align, left = x + dx - (al === "center" ? w / 2 : al === "right" ? w : 0);
      var r = { x:left, y:y + dy - size * 0.85, w:w, h:size * 1.1 }, rs = ctx.rects = ctx.rects || {}, n = rs[what];
      rs[what] = n ? { x:Math.min(n.x, r.x), y:Math.min(n.y, r.y), w:Math.max(n.x + n.w, r.x + r.w) - Math.min(n.x, r.x), h:Math.max(n.y + n.h, r.y + r.h) - Math.min(n.y, r.y) } : r;
      lastRects[what] = rs[what];
    }
    return w;
  }
  function NT(ctx, page, str, x, y, size, font, color, opt) { return MT(ctx, "name", page, str, x, y, size, font, color, opt); }
  function AT(ctx, page, str, x, y, size, font, color, opt) { return MT(ctx, "addr", page, str, x, y, size, font, color, opt); }
  function contactLines() {
    var p = profile, lines = [];
    var addr = (p.address || "").split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    var pin = String(p.pin || "").replace(/\s+/g, "");
    if (pin && addr.join(" ").replace(/\s+/g, "").indexOf(pin) >= 0) pin = "";   // already typed in the address
    if (p.state && addr.join(" ").toLowerCase().indexOf(stateName(p.state).toLowerCase()) < 0) addr.push(stateName(p.state) + (pin ? " - " + pin : ""));
    else if (pin) { if (addr.length) addr[addr.length - 1] += " - " + pin; else addr.push(pin); }
    var reach = [p.phone, p.email, p.website].filter(Boolean);
    var ids = [p.gstin ? "GSTIN: " + p.gstin : "", p.cin ? "CIN: " + p.cin : "", p.pan ? "PAN: " + p.pan : ""].filter(Boolean);
    return { addr:addr, reach:reach, ids:ids };
  }

  // ---------------- letterheads ----------------
  // Each design draws on a page and returns the area left for content (top/bottom from the top edge).
  function drawLetterhead(ctx, page, first, designOverride) {
    var p = profile, W = page.getWidth(), H = page.getHeight(), c = hexRgb(p.color), cl = contactLines();
    var name = p.name || "Your Company Name", F = ctx.F, B = ctx.B, logo = ctx.imgs.logo;
    var showName = !(p.hideName && logo);
    ctx.lhPage = (ctx.lhPage || 0) + 1;
    var M = 48;
    if (!first && !p.allPages) return { top:56, bottom:H - 50, left:M, right:W - M };
    var design = designOverride || p.design;

    if (design === "custom") {
      var bg = ctx.imgs.custom;
      if (bg) {
        if (ctx.imgs.customIsPage) page.drawPage(bg, { x:0, y:0, width:W, height:H });
        else page.drawImage(bg, { x:0, y:0, width:W, height:H });
      }
      return { top:+p.customTop || 140, bottom:H - (+p.customBottom || 80), left:M, right:W - M };
    }

    var footY, top;
    if (design === "classic") {
      var y = 34;
      if (logo) { y += drawLogo(ctx, page, W / 2, y, 150, 56, "center").h + 8; }
      if (showName) { NT(ctx, page, name, W / 2, y + 18, 19, B, INK, { align:"center" }); y += 24; }
      if (p.tagline) { NT(ctx, page, p.tagline, W / 2, y + 10, 9.5, F, GREY, { align:"center" }); y += 14; }
      var line1 = cl.addr.join(", ");
      wrap(line1, F, 8.5, W - 2 * M).forEach(function (l) { AT(ctx, page, l, W / 2, y + 11, 8.5, F, GREY, { align:"center" }); y += 11; });
      y += 8; hline(page, M, W - M, y, c, 1.4); hline(page, M, W - M, y + 2.6, c, 0.5);
      top = y + 26;
      footY = H - 40;
      hline(page, M, W - M, footY - 12, LINE, 0.6);
      T(page, cl.reach.concat(cl.ids).join("   |   "), W / 2, footY, 8, F, GREY, { align:"center" });
      return { top:top, bottom:footY - 26, left:M, right:W - M };
    }
    if (design === "modern") {
      rect(page, 0, 0, W, 7, c);
      var lw = 0;
      if (logo) lw = drawLogo(ctx, page, M, 30, 120, 54).w + 14;
      if (showName) NT(ctx, page, name, M + lw, 52, 17, B, INK); if (p.tagline) NT(ctx, page, p.tagline, M + lw, showName ? 66 : 56, 9, F, GREY);
      var ry = 36;
      cl.addr.concat(cl.reach).forEach(function (l) { AT(ctx, page, l, W - M, ry, 8.5, F, GREY, { align:"right" }); ry += 11; });
      var hy = Math.max(96, ry + 8);
      hline(page, M, W - M, hy, c, 1.2);
      footY = H - 34;
      if (cl.ids.length) T(page, cl.ids.join("     "), M, footY, 7.8, F, GREY);
      rect(page, 0, H - 7, W, 7, tint(p.color, 0.55));
      return { top:hy + 26, bottom:footY - 22, left:M, right:W - M };
    }
    if (design === "band") {
      var bh = 104; rect(page, 0, 0, W, bh, c);
      var lx = M;
      if (logo) {
        var boxed = p.logoBox !== false;
        var lg = drawLogo(ctx, page, M + (boxed ? 8 : 0), 32, 100, 52, null, boxed ? { box:true, px:8, py:6 } : null);
        lx = M + lg.w + (boxed ? 16 : 0) + 14;
      }
      var white = PDFLib.rgb(1, 1, 1);
      if (showName) NT(ctx, page, name, lx, 56, 18, B, white); if (p.tagline) NT(ctx, page, p.tagline, lx, showName ? 71 : 56, 9, F, tint("#ffffff", 0));
      var ry2 = 34;
      cl.addr.concat(cl.reach).slice(0, 6).forEach(function (l) { AT(ctx, page, l, W - M, ry2, 8.3, F, white, { align:"right" }); ry2 += 10.6; });
      rect(page, 0, H - 26, W, 26, tint(p.color, 0.85));
      if (cl.ids.length) T(page, cl.ids.join("     "), W / 2, H - 10, 7.8, F, INK, { align:"center" });
      return { top:bh + 30, bottom:H - 48, left:M, right:W - M };
    }
    if (design === "sidebar") {
      rect(page, 0, 0, 18, H, c);
      var sx = 60;
      if (logo) drawLogo(ctx, page, W - M, 34, 110, 52, "right");
      if (showName) NT(ctx, page, name, sx, 56, 19, B, INK); if (p.tagline) NT(ctx, page, p.tagline, sx, showName ? 71 : 56, 9.5, F, GREY);
      hline(page, sx, sx + 60, 84, c, 2.4);
      var fy0 = H - 34 - (cl.addr.length > 2 ? 11 : 0);
      var fl = [cl.addr.join(", "), cl.reach.join("   ·   "), cl.ids.join("   ")].filter(Boolean);
      var yy = H - 30 - (fl.length - 1) * 11;
      fl.forEach(function (l) { AT(ctx, page, l, sx, yy, 8, F, GREY); yy += 11; });
      return { top:112, bottom:H - 30 - fl.length * 11 - 18, left:sx, right:W - M };
    }
    if (design === "minimal") {
      var mx = M;
      if (logo) mx += drawLogo(ctx, page, M, 34, 80, 36).w + 10;
      if (showName) NT(ctx, page, name, mx, 52, 13, B, INK); if (p.tagline) NT(ctx, page, p.tagline, mx, showName ? 64 : 52, 8.5, F, GREY);
      hline(page, M, W - M, 82, LINE, 0.6);
      var fy2 = H - 42;
      hline(page, M, W - M, fy2 - 12, LINE, 0.5);
      AT(ctx, page, cl.addr.join(", "), M, fy2, 7.8, F, GREY);
      AT(ctx, page, cl.reach.join("   ·   "), M, fy2 + 10, 7.8, F, GREY);
      if (cl.ids.length) T(page, cl.ids.join("   "), W - M, fy2 + 10, 7.8, F, GREY, { align:"right" });
      return { top:106, bottom:fy2 - 26, left:M, right:W - M };
    }
    // elegant
    var ey = 40;
    if (logo) ey += drawLogo(ctx, page, W / 2, ey, 90, 44, "center").h + 10;
    var up = name.toUpperCase(), size = 19, sp = 2.2, tw = 0;
    for (var i = 0; i < up.length; i++) tw += safeWidth(ctx.T, up[i], size) + sp;
    tw -= sp;
    var ok = true; try { ctx.T.encodeText(up); } catch (e) { ok = false; }
    if (!showName) { tw = 0; }
    else if (ok) {
      var cx = W / 2 - tw / 2;
      for (i = 0; i < up.length; i++) { NT(ctx, page, up[i], cx, ey + 16, size, ctx.T, INK); cx += safeWidth(ctx.T, up[i], size) + sp; }
    } else { tw = NT(ctx, page, name, W / 2, ey + 16, size, B, INK, { align:"center" }); }
    if (showName) { hline(page, M, W / 2 - tw / 2 - 14, ey + 10, c, 0.8); hline(page, W / 2 + tw / 2 + 14, W - M, ey + 10, c, 0.8); ey += 22; }
    if (p.tagline) { NT(ctx, page, p.tagline, W / 2, ey + 10, 10, ctx.TI, GREY, { align:"center", fallback:F }); ey += 14; }
    var efy = H - 46;
    hline(page, W / 2 - 40, W / 2 + 40, efy - 14, c, 0.8);
    AT(ctx, page, cl.addr.join(", "), W / 2, efy, 8, F, GREY, { align:"center" });
    AT(ctx, page, cl.reach.concat(cl.ids).join("   ·   "), W / 2, efy + 11, 8, F, GREY, { align:"center" });
    return { top:ey + 34, bottom:efy - 30, left:M, right:W - M };
  }

  function addPage(ctx, first) {
    var page = ctx.doc.addPage(A4);
    var box = drawLetterhead(ctx, page, first);
    (ctx.boxes = ctx.boxes || []).push(box);
    return { page:page, box:box };
  }

  // ---------------- letter ----------------
  function buildLetter(blank) {
    return newDoc().then(function (ctx) {
      return prepImages(ctx).then(function () {
        var cur = addPage(ctx, true), page = cur.page, box = cur.box, F = ctx.F, B = ctx.B;
        if (blank) return ctx.doc.save();
        var y = box.top, size = 10.5, lh = 15.5, W = box.right - box.left;
        function need(h) {
          if (y + h <= box.bottom) return;
          cur = addPage(ctx, false); page = cur.page; box = cur.box; y = box.top;
        }
        if (letter.ref) T(page, "Ref: " + letter.ref, box.left, y, 9.5, F, GREY);
        T(page, fmtDate(letter.date), box.right, y, 9.5, F, GREY, { align:"right" });
        y += 30;
        if (letter.to) {
          T(page, "To,", box.left, y, size, F); y += lh;
          wrap(letter.to, F, size, W * 0.6).forEach(function (l, i) { T(page, l, box.left, y, size, i === 0 ? B : F); y += lh; });
          y += 10;
        }
        if (letter.subject) {
          wrap("Subject: " + letter.subject, B, size, W).forEach(function (l) { need(lh); T(page, l, box.left, y, size, B); y += lh; });
          y += 10;
        }
        wrap(letter.body || "", F, size, W).forEach(function (l) {
          need(lh);
          if (l) T(page, l, box.left, y, size, F);
          y += l ? lh : lh * 0.7;
        });
        y += 14;
        var closing = String(letter.closing == null ? "" : letter.closing).trim() || "Yours sincerely,";
        var cLines = wrap(closing, F, size, W * 0.7);
        need(100 + cLines.length * lh);
        cLines.forEach(function (l, i) { if (i) y += l ? lh : lh * 0.7; if (l) T(page, l, box.left, y, size, F); });
        y += 14;
        // signatures, names and stamp: each one is its own piece. Size comes from the sliders; each piece
        // moves on its own when dragged on the preview, and can be copied with Ctrl+C / Ctrl+V.
        var sigH = 0, pg = ctx.doc.getPageCount() - 1;
        var kz = function (v) { return Math.max(0.5, Math.min(2.5, (+v || 100) / 100)); };
        var chosen = signerSlots().filter(function (sg) { return letterSigns(sg.i) && (sg.has || sg.name); });
        var cols = chosen.length ? chosen : [signer(1)];
        var colW = cols.length > 1 ? Math.min(200, W / cols.length) : W;
        var gk = kz(letter.signScale), sdx = +letter.signDX || 0, sdy = +letter.signDY || 0, y0 = y;
        var items = {}, order = [];
        function add(it) { items[it.key] = it; order.push(it.key); }
        cols.forEach(function (sg, ci) {
          var im = chosen.length ? ctx.imgs[sg.img] : null; if (!im) return;
          var mw = Math.min(140 * gk, colW - 12), mh = 48 * gk, sc = Math.min(mw / im.width, mh / im.height);
          sigH = Math.max(sigH, im.height * sc);
          add({ key:"sig" + sg.i, img:im, x:box.left + ci * colW + sdx, y:y0 + sdy, mw:mw, mh:mh });
        });
        if (letter.stamp && ctx.imgs.stamp) {
          var sk = kz(letter.stampScale);
          add({ key:"stamp", img:ctx.imgs.stamp, x:cols.length > 1 ? Math.min(box.left + colW * cols.length, box.right - 78 * sk) : box.left + 130,
                y:y0 - 8, mw:78 * sk, mh:78 * sk });
        }
        y += Math.max(sigH, 30) + 14;
        var ny = y;
        cols.forEach(function (sg, ci) {
          var tw = cols.length > 1 ? colW - 10 : W, lines = [], h = 0;
          if (sg.name) wrap(sg.name, B, size, tw).forEach(function (l) { lines.push({ t:l, f:B, s:size, c:INK, h:lh }); h += lh; });
          if (sg.title) wrap(sg.title, F, 9.5, tw).forEach(function (l) { lines.push({ t:l, f:F, s:9.5, c:GREY, h:13 }); h += 13; });
          if (lines.length) add({ key:"name" + sg.i, lines:lines, x:box.left + ci * colW, y:ny });
          y = Math.max(y, ny + h);
        });
        // the company name goes under the signatory unless the closing already names it; it moves on its own too
        var named = profile.name && closing.toLowerCase().replace(/\s+/g, " ").indexOf(profile.name.toLowerCase().replace(/\s+/g, " ")) >= 0;
        if (profile.name && !named) add({ key:"company", lines:[{ t:profile.name, f:F, s:9.5, c:GREY, h:13 }], x:box.left, y:y });
        var pos = letter.pos || {};
        function offOf(key) {
          if (key === "stamp") return { dx:+letter.stampDX || 0, dy:+letter.stampDY || 0 };
          var o = pos[key] || {}; return { dx:+o.dx || 0, dy:+o.dy || 0 };
        }
        function drawPiece(it, o, rk) {
          var r;
          if (it.img) {
            var d = drawImg(page, it.img, it.x + o.dx, it.y + o.dy, it.mw, it.mh);
            r = { x:d.x, y:it.y + o.dy, w:d.w, h:d.h };
          } else {
            var yy = it.y + o.dy, w = 0, top = yy - it.lines[0].s * 0.85, hh = 0;
            it.lines.forEach(function (l, li) { w = Math.max(w, T(page, l.t, it.x + o.dx, yy, l.s, l.f, l.c)); if (li < it.lines.length - 1) { yy += l.h; hh += l.h; } });
            r = { x:it.x + o.dx, y:top, w:w, h:hh + it.lines[it.lines.length - 1].s * 1.1 };
          }
          r.pg = pg; r.part = true; lastRects[rk] = r; letterParts.push(rk);
        }
        order.forEach(function (k) { drawPiece(items[k], offOf(k), k); });
        (letter.copies || []).forEach(function (c) {
          var it = items[c.of]; if (!it) return;
          drawPiece(it, { dx:+c.dx || 0, dy:+c.dy || 0 }, "copy:" + c.id);
        });
        return ctx.doc.save();
      });
    });
  }

  // letterhead behind every page (or the first) of an existing PDF
  function buildApplied() {
    if (!applySrc) return Promise.resolve(null);
    return newDoc().then(function (ctx) {
      return prepImages(ctx).then(function () { return PDFLib.PDFDocument.load(applySrc.bytes, { ignoreEncryption:true }); })
        .then(function (src) {
          var pages = src.getPages();
          return ctx.doc.embedPages(pages).then(function (emb) {
            emb.forEach(function (e, i) {
              var sz = pages[i].getSize(), page = ctx.doc.addPage([sz.width, sz.height]);
              if (i === 0 || profile.allPages) {
                // draw the letterhead at A4 proportions scaled to this page
                var sx = sz.width / A4[0], sy = sz.height / A4[1];
                if (Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) drawLetterhead(ctx, page, true);
                else {
                  // other page sizes: draw the A4 design through a scaling transform
                  page.pushOperators(PDFLib.pushGraphicsState(), PDFLib.concatTransformationMatrix(sx, 0, 0, sy, 0, 0));
                  drawLetterhead(ctx, { getWidth:function () { return A4[0]; }, getHeight:function () { return A4[1]; },
                    drawText:page.drawText.bind(page), drawRectangle:page.drawRectangle.bind(page), drawLine:page.drawLine.bind(page),
                    drawImage:page.drawImage.bind(page), drawPage:page.drawPage.bind(page) }, true);
                  page.pushOperators(PDFLib.popGraphicsState());
                }
              }
              page.drawPage(e, { x:0, y:0, width:sz.width, height:sz.height });
            });
            return ctx.doc.save();
          });
        });
    });
  }

  // ---------------- invoice / quotation ----------------
  // your own state: from the profile, or else from the first two digits of your GSTIN
  function supplierState() {
    if (profile.state) return profile.state;
    var g = String(profile.gstin || "");
    return /^\d\d/.test(g) && stateName(g.slice(0, 2)) ? g.slice(0, 2) : "";
  }
  function calc() {
    var pos = inv.place || (inv.client && inv.client.state) || "", mine = supplierState();
    var intra = !pos || !mine || pos === mine;
    var rows = inv.items.map(function (it) {
      var qty = num(it.qty), rate = num(it.rate), taxable = qty * rate, g = num(it.gst);
      return { it:it, qty:qty, rate:rate, taxable:taxable, gst:g, tax:taxable * g / 100 };
    });
    var sub = rows.reduce(function (a, r) { return a + r.taxable; }, 0);
    var disc = Math.min(num(inv.discount), sub), f = sub ? (sub - disc) / sub : 1;
    var groups = {};
    rows.forEach(function (r) { var k = r.gst; groups[k] = groups[k] || { rate:k, taxable:0, tax:0 }; groups[k].taxable += r.taxable * f; groups[k].tax += r.tax * f; });
    var taxTotal = Object.keys(groups).reduce(function (a, k) { return a + groups[k].tax; }, 0);
    var raw = sub - disc + taxTotal, total = Math.round(raw);
    return { rows:rows, sub:sub, disc:disc, groups:groups, taxTotal:taxTotal, round:total - raw, total:total, intra:intra };
  }

  function buildInvoice() {
    var dt = DOC_TYPES[inv.type], c = calc(), fmt = inv.format;
    return newDoc().then(function (ctx) {
      return prepImages(ctx).then(function () {
        var F = ctx.F, B = ctx.B, col = hexRgb(profile.color), soft = tint(profile.color, 0.9);
        var cur = addPage(ctx, true), page = cur.page, box = cur.box, L = box.left, R = box.right, W = R - L;
        var y = box.top - 6;

        // title + document details
        T(page, dt.title, L, y + 14, 16, B, col);
        if (profile.gstin) T(page, "GSTIN: " + profile.gstin, L, y + 30, 8.5, F, GREY);
        var meta = [["No.", inv.number], ["Date", fmtDate(inv.date)]];
        if (inv.due) meta.push([dt.dueLabel, fmtDate(inv.due)]);
        if (inv.ref) meta.push(["Ref / PO", inv.ref]);
        var my = y + 4;
        meta.forEach(function (m) {
          T(page, m[0], R - 150, my + 8, 8.5, F, GREY); T(page, m[1], R, my + 8, 9, B, INK, { align:"right" }); my += 13;
        });
        y = Math.max(y + 40, my + 6);
        // verification QR (online accounts): scanning it opens the genuine record of this document
        if (inv.verifyUrl && window.qrcode) {
          var vq = window.qrcode(0, "M"); vq.addData(inv.verifyUrl); vq.make();
          var vn = vq.getModuleCount(), vs = 54, vc = vs / vn, vx = R - 150 - vs - 18, vy = box.top - 4;
          for (var r3 = 0; r3 < vn; r3++) for (var c3 = 0; c3 < vn; c3++) if (vq.isDark(r3, c3)) rect(page, vx + c3 * vc, vy + r3 * vc, vc + 0.05, vc + 0.05, INK);
          T(page, "Scan to verify", vx + vs / 2, vy + vs + 9, 6.8, B, GREY, { align:"center" });
          T(page, "Code from seller", vx + vs / 2, vy + vs + 17, 6, F, GREY, { align:"center" });
          y = Math.max(y, vy + vs + 24);
        } else if (cloud() && !inv.verifyUrl && !inv.noQr && !inv.issued) {
          var px = R - 150 - 54 - 18, pyy = box.top - 4;
          rect(page, px, pyy, 54, 54, null, { border:LINE, bw:0.8 });
          T(page, "QR added", px + 27, pyy + 24, 6.5, F, GREY, { align:"center" });
          T(page, "on download", px + 27, pyy + 33, 6.5, F, GREY, { align:"center" });
          y = Math.max(y, pyy + 70);
        }
        if (inv.cancelled) {
          page.drawText("CANCELLED", { x:A4[0] * 0.18, y:A4[1] * 0.35, size:84, font:B, color:PDFLib.rgb(0.75, 0.1, 0.1), opacity:0.18, rotate:PDFLib.degrees(35) });
        }

        // parties
        var colW = (W - 16) / 2, cl = inv.client, py = y;
        function party(x, title, lines, draw) {
          var yy = py + 14;
          if (draw) T(page, title, x + 10, yy, 7.8, B, GREY);
          yy += 14;
          lines.forEach(function (l) {
            wrap(l.t, l.b ? B : F, l.s || 9, colW - 20).forEach(function (w) {
              if (draw) T(page, w, x + 10, yy, l.s || 9, l.b ? B : F, l.g ? GREY : INK);
              yy += (l.s || 9) + 3.5;
            });
          });
          return yy;
        }
        var billLines = cl.name ? [{ t:cl.name, b:true, s:10 }] : [];
        (cl.address || "").split(/\r?\n/).filter(Boolean).forEach(function (a) { billLines.push({ t:a }); });
        if (cl.phone) billLines.push({ t:"Phone: " + cl.phone, g:true, s:8.5 });
        if (cl.gstin) billLines.push({ t:"GSTIN: " + cl.gstin, s:8.5 });
        var shipLines = [];
        var pos = inv.place || cl.state;
        if (pos) shipLines.push({ t:stateName(pos), b:true });
        shipLines.push({ t:c.intra ? "Intra-state supply: CGST + SGST" : "Inter-state supply: IGST", g:true, s:8.5 });
        if (supplierState()) shipLines.push({ t:"Supplier state: " + stateName(supplierState()), g:true, s:8.5 });
        var billTitle = inv.type === "quotation" ? "QUOTATION FOR" : "BILL TO";
        var ph = Math.max(party(L, billTitle, billLines, false), party(L + colW + 16, "PLACE OF SUPPLY", shipLines, false)) - py + 6;
        rect(page, L, py, colW, ph, soft); rect(page, L + colW + 16, py, colW, ph, soft);
        party(L, billTitle, billLines, true);
        party(L + colW + 16, "PLACE OF SUPPLY", shipLines, true);
        y = py + ph + 16;

        // items table
        var cols = [
          { k:"#",    w:22,  a:"center" }, { k:"Item / description", w:0, a:"left" }, { k:"HSN/SAC", w:52, a:"left" },
          { k:"Qty",  w:48,  a:"right" },  { k:"Rate", w:62, a:"right" }, { k:"Taxable", w:68, a:"right" },
          { k:"GST",  w:34,  a:"right" },  { k:"Amount", w:72, a:"right" }
        ];
        var fixed = cols.reduce(function (a, x) { return a + x.w; }, 0); cols[1].w = W - fixed;
        var fs = fmt === "compact" ? 8.3 : 8.8, pad = 5;
        function header() {
          var hh = 20, x = L;
          if (fmt === "modern") rect(page, L, y, W, hh, col);
          else if (fmt === "classic") rect(page, L, y, W, hh, tint(profile.color, 0.85), { border:LINE });
          cols.forEach(function (cc) {
            var tc = fmt === "modern" ? PDFLib.rgb(1, 1, 1) : INK, tx = cc.a === "right" ? x + cc.w - pad : cc.a === "center" ? x + cc.w / 2 : x + pad;
            T(page, cc.k, tx, y + 13.5, 8, B, tc, { align:cc.a });
            if (fmt === "classic" && x > L) vline(page, x, y, y + hh, LINE);
            x += cc.w;
          });
          if (fmt === "compact") hline(page, L, R, y + hh, INK, 0.8);
          y += hh;
        }
        header();
        var tableTop = y, reserve = 210;
        c.rows.forEach(function (r, i) {
          var lines = wrap(r.it.desc || "—", F, fs, cols[1].w - 2 * pad);
          var rh = Math.max(18, lines.length * (fs + 3) + 8);
          var last = i === c.rows.length - 1;
          if (y + rh > box.bottom - (last ? reserve : 0)) {
            if (fmt === "classic") closeGrid();
            cur = addPage(ctx, false); page = cur.page; box = cur.box; y = box.top;
            T(page, dt.title + " " + inv.number + " (continued)", L, y + 8, 9, B, GREY); y += 20;
            header(); tableTop = y;
          }
          if (fmt === "modern" && i % 2 === 1) rect(page, L, y, W, rh, soft);
          var cells = [String(i + 1), null, r.it.hsn || "", (r.qty % 1 ? r.qty.toFixed(2) : r.qty) + (r.it.unit ? " " + r.it.unit : ""),
                       money(r.rate), money(r.taxable), (r.gst % 1 ? r.gst : r.gst) + "%", money(r.taxable + r.tax)];
          var x = L;
          cols.forEach(function (cc, k) {
            var tx = cc.a === "right" ? x + cc.w - pad : cc.a === "center" ? x + cc.w / 2 : x + pad;
            if (k === 1) lines.forEach(function (ln, j) { T(page, ln, tx, y + 12 + j * (fs + 3), fs, F, INK); });
            else T(page, cells[k], tx, y + 12, fs, F, INK, { align:cc.a });
            x += cc.w;
          });
          y += rh;
          if (fmt !== "classic") hline(page, L, R, y, LINE, 0.5);
        });
        function closeGrid() {
          rect(page, L, tableTop, W, y - tableTop, null, { border:LINE });
          var x = L; cols.forEach(function (cc, k) { if (k) vline(page, x, tableTop, y, LINE); x += cc.w; });
        }
        if (fmt === "classic") closeGrid();
        y += 12;

        // totals (right) and amount in words + bank (left)
        if (y + reserve > box.bottom) { cur = addPage(ctx, false); page = cur.page; box = cur.box; y = box.top; }
        var tx0 = R - 230, ty = y;
        function trow(label, val, bold) {
          T(page, label, tx0, ty + 10, bold ? 10 : 9, bold ? B : F, bold ? INK : GREY);
          T(page, val, R, ty + 10, bold ? 10.5 : 9, bold ? B : F, INK, { align:"right" }); ty += bold ? 18 : 14;
        }
        if (c.disc) { trow("Sub-total", money(c.sub)); trow("Discount", "- " + money(c.disc)); }
        trow("Taxable value", money(c.sub - c.disc));
        Object.keys(c.groups).sort(function (a, b) { return a - b; }).forEach(function (k) {
          var g = c.groups[k]; if (!g.tax && +k === 0) return;
          if (c.intra) { trow("CGST @ " + (k / 2) + "%", money(g.tax / 2)); trow("SGST @ " + (k / 2) + "%", money(g.tax / 2)); }
          else trow("IGST @ " + k + "%", money(g.tax));
        });
        if (Math.abs(c.round) >= 0.005) trow("Round off", (c.round > 0 ? "+ " : "- ") + money(Math.abs(c.round)));
        ty += 2;
        rect(page, tx0 - 8, ty, R - tx0 + 8, 24, fmt === "compact" ? soft : col);
        var tcol = fmt === "compact" ? INK : PDFLib.rgb(1, 1, 1);
        T(page, "Total", tx0, ty + 16, 11, B, tcol); T(page, "₹ " + money(c.total), R - 6, ty + 16, 12, B, tcol, { align:"right" });
        ty += 34;

        var lx = L, lw2 = tx0 - L - 24, ly = y;
        T(page, "Amount in words", lx, ly + 10, 7.8, B, GREY); ly += 22;
        wrap(inWords(c.total), B, 9, lw2).forEach(function (l) { T(page, l, lx, ly, 9, B, INK); ly += 13; });
        ly += 8;
        var hasBank = inv.showBank && (profile.bankAc || profile.bankName);
        var qrSize = 0;
        if (inv.showUpi && profile.upi && window.qrcode && inv.type !== "quotation") {
          // UPI QR under the total, so it never collides with the bank details
          var upi = "upi://pay?pa=" + encodeURIComponent(profile.upi) + "&pn=" + encodeURIComponent(profile.name || "") +
                    "&am=" + c.total.toFixed(2) + "&cu=INR&tn=" + encodeURIComponent(inv.number);
          var qr = window.qrcode(0, "M"); qr.addData(upi); qr.make();
          var n = qr.getModuleCount(); qrSize = 70; var cell = qrSize / n, qx = tx0 - 8, qy = ty - 4;
          for (var r2 = 0; r2 < n; r2++) for (var c2 = 0; c2 < n; c2++) if (qr.isDark(r2, c2)) rect(page, qx + c2 * cell, qy + r2 * cell, cell + 0.05, cell + 0.05, INK);
          T(page, "Scan to pay", qx + qrSize + 10, qy + 30, 8.5, B, INK);
          T(page, "₹ " + money(c.total) + " by UPI", qx + qrSize + 10, qy + 43, 8, F, GREY);
          T(page, profile.upi, qx + qrSize + 10, qy + 55, 8, F, GREY);
          ty = qy + qrSize + 10;
        }
        if (hasBank) {
          T(page, "Bank details", lx, ly + 10, 7.8, B, GREY); ly += 24;
          [["Account name", profile.bankAcName || profile.name], ["Bank", profile.bankName], ["Account no.", profile.bankAc],
           ["IFSC", profile.bankIfsc], ["Branch", profile.bankBranch], ["UPI", profile.upi]].forEach(function (b) {
            if (!b[1]) return; T(page, b[0], lx, ly, 8.5, F, GREY); T(page, b[1], lx + 72, ly, 8.5, F, INK); ly += 12;
          });
        }
        ly += 8;
        var text = [inv.notes ? { h:"Notes", t:inv.notes } : null, inv.terms ? { h:"Terms & conditions", t:inv.terms } : null].filter(Boolean);
        var sigTop = Math.max(ty + 8, ly);
        text.forEach(function (blk) {
          if (ly + 30 > box.bottom) { cur = addPage(ctx, false); page = cur.page; box = cur.box; ly = box.top; sigTop = ly; }
          T(page, blk.h, lx, ly + 2, 7.8, B, GREY); ly += 14;
          wrap(blk.t, F, 8.3, lw2).forEach(function (l) { if (ly < box.bottom) T(page, l, lx, ly + 2, 8.3, F, INK); ly += 11.5; });
          ly += 8;
        });

        // signature block
        var sy = Math.min(Math.max(sigTop, ty + 6), box.bottom - 96);
        T(page, "For " + (profile.name || "Your Company Name"), R, sy + 10, 9, B, INK, { align:"right" });
        if (inv.showStamp && ctx.imgs.stamp) drawImg(page, ctx.imgs.stamp, R - 150, sy + 14, 72, 72);
        if (inv.showSign && ctx.imgs.signature) drawImg(page, ctx.imgs.signature, R, sy + 22, 130, 46, "right");
        hline(page, R - 150, R, sy + 76, LINE, 0.6);
        T(page, profile.signName || profile.signTitle || "Authorised Signatory", R, sy + 88, 8.5, profile.signName ? B : F, INK, { align:"right" });
        if (profile.signName && profile.signTitle) T(page, profile.signTitle, R, sy + 99, 8, F, GREY, { align:"right" });

        // page numbers when the document runs over one page
        var all = ctx.doc.getPages();
        if (all.length > 1) all.forEach(function (pg, i) {
          var bx = (ctx.boxes || [])[i];
          T(pg, "Page " + (i + 1) + " of " + all.length, bx ? bx.right : pg.getWidth() - 48, bx ? bx.bottom + 12 : pg.getHeight() - 14, 7.5, F, GREY, { align:"right" });
        });
        return ctx.doc.save();
      });
    });
  }

  // ---------------- preview ----------------
  // one pdf.js worker for every preview, and each preview document is destroyed once drawn. Without this a
  // new worker was started for every redraw and never stopped, so the page got slower the longer it was used.
  var pdfWorker = null;
  function previewWorker() {
    if (!pdfWorker || pdfWorker.destroyed) { try { pdfWorker = new pdfjsLib.PDFWorker({ name:"pw-preview" }); } catch (e) { pdfWorker = null; } }
    return pdfWorker;
  }
  function renderPreview(bytes, into, width) {
    var w = previewWorker(), opts = { data:bytes.slice(0), isEvalSupported:false };
    if (w) opts.worker = w;
    var task = pdfjsLib.getDocument(opts);
    return task.promise.then(function (pdf) {
      var jobs = [], frag = document.createDocumentFragment(), canvases = [];
      for (var i = 1; i <= pdf.numPages; i++) {
        (function (n) {
          var cv = document.createElement("canvas"); canvases.push(cv);
          jobs.push(pdf.getPage(n).then(function (pg) {
            var v1 = pg.getViewport({ scale:1 }), dpr = Math.min(window.devicePixelRatio || 1, 2);
            var sc = width / v1.width, vp = pg.getViewport({ scale:sc * dpr });
            cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
            cv.style.width = width + "px";
            return pg.render({ canvasContext:cv.getContext("2d"), viewport:vp }).promise;
          }));
        })(i);
      }
      return Promise.all(jobs).then(function () {
        canvases.forEach(function (c) { frag.appendChild(c); });
        into.textContent = ""; into.appendChild(frag);
        var n = pdf.numPages;
        try { pdf.destroy(); } catch (e) {}
        return n;
      }, function (err) { try { pdf.destroy(); } catch (e) {} throw err; });
    }, function (err) { try { task.destroy(); } catch (e) {} throw err; });
  }
  function previewWidth() {
    var pv = $("stPreview"); if (!pv) return 600;
    return Math.max(260, Math.min(760, pv.clientWidth - 48));
  }
  var refresh = debounce(function () { generate(); }, 350);
  function generate() {
    var my = ++genToken;
    status("Updating preview…");
    return loadLibs().then(function () {
      lastLogoRect = null; lastRects = {}; letterParts = [];
      if (tab === "loads") {
        return loadLoads().then(function () {
          lastName = window.PWLoads.fileName();
          return window.PWLoads.build({ fonts:fonts, fontkit:window.fontkit });
        });
      }
      if (tab === "invoice") { lastName = (DOC_TYPES[inv.type].title.toLowerCase().replace(/ /g, "-")) + "-" + inv.number.replace(/[^\w-]+/g, "-") + ".pdf"; return buildInvoice(); }
      if (tab === "letterhead") {
        if (lhMode === "letter") { lastName = "letter-" + (letter.date || today()) + ".pdf"; return buildLetter(false); }
        if (lhMode === "apply") { lastName = applySrc ? applySrc.name.replace(/\.pdf$/i, "") + "-letterhead.pdf" : ""; return buildApplied(); }
        lastName = "letterhead.pdf"; return buildLetter(true);
      }
      lastName = "letterhead.pdf"; return buildLetter(true);
    }).then(function (bytes) {
      if (my !== genToken) return;
      lastBytes = bytes;
      var pages = $("stPages");
      if (!bytes) {
        pages.innerHTML = tab === "loads"
          ? '<p class="st-empty">Start a new load or open one from the list. Its packet, with a first page listing every paper, appears here.</p>'
          : '<p class="st-empty">Choose a PDF to put your letterhead on. Each page keeps its content; the letterhead is drawn behind it.</p>';
        status(""); return;
      }
      return renderPreview(bytes, pages, previewWidth()).then(function (n) {
        if (my === genToken) status(n > 1 ? n + " pages" : "");
        drawSel();
      });
    })["catch"](function (e) { if (my === genToken) status("Could not build the preview: " + (e.message || e), true); });
  }
  function status(msg, bad) { var s = $("stStatus"); if (!s) return; s.textContent = msg || ""; s.classList.toggle("bad", !!bad); }

  // ---------------- saving ----------------
  function download(direct) {
    if (!lastBytes) { status("Nothing to save yet.", true); return; }
    if (busy) { status("Still working…"); return; }
    if (tab === "invoice" && cloud()) {
      busy = true;
      issueOnline().then(function () { busy = false; saveFile(direct); }, function (e) { busy = false; status(window.PWCloud.friendly(e), true); });
      return;
    }
    saveFile(direct);
  }
  function saveFile(direct) {
    var bytes = lastBytes, name = lastName || "document.pdf";
    var done = function () {
      if (tab === "invoice") commitInvoice();
      status(direct === true ? "Downloaded " + name + " to your Downloads folder." : "Saved " + name);
    };
    // "Save as…": the browser's Save window (folder and name); a name box plus a normal download if it can't open.
    if (direct !== true && window.PW && window.PW.pickSaveTarget) {
      window.PW.pickSaveTarget(name, ".pdf", "application/pdf", "PDF document").then(function (t) {
        if (!t) { status(window.PW.saveCancelled || "Save cancelled."); return; }
        return t.write(bytes).then(function () {
          name = t.name;
          if (tab === "invoice") commitInvoice();
          status("Saved " + name + " to " + t.where + "." + (t.note ? " " + t.note : ""));
        });
      })["catch"](function (e) { status("Could not save: " + ((e && e.message) || e), true); });
      return;
    }
    plain();
    function plain() {
      var url = URL.createObjectURL(new Blob([bytes], { type:"application/pdf" }));
      var a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000); done();
    }
  }
  function openInEditor() {
    if (!lastBytes) { status("Nothing to open yet.", true); return; }
    if (busy) { status("Still working…"); return; }
    var go = function () {
      var b = lastBytes.slice(0), n = lastName || "document.pdf";
      if (tab === "invoice") commitInvoice();
      window.PW.openBytes(b, n);
    };
    if (tab === "invoice" && cloud()) {
      busy = true;
      issueOnline().then(function () { busy = false; go(); }, function (e) { busy = false; status(window.PWCloud.friendly(e), true); });
      return;
    }
    go();
  }
  // remember the client and move the document number on, once it has been saved
  function commitInvoice() {
    var C = cloud();
    if (C) {
      if (inv.client.name) {
        C.saveCustomer(Object.assign({}, inv.client))["catch"](function () {});
        clients = [Object.assign({}, inv.client)].concat(clients.filter(function (x) { return (x.name || "").toLowerCase() !== inv.client.name.toLowerCase(); }));
      }
      C.saveProducts(inv.items).then(function () { return C.listProducts(); }).then(function (p) { products = p; fillClientList(); })["catch"](function () {});
      inv = Object.assign(newInvoice(inv.type), { format:inv.format, showBank:inv.showBank, showUpi:inv.showUpi, showSign:inv.showSign, showStamp:inv.showStamp, noQr:inv.noQr });
      saveInv();
      if (tab === "invoice") setTimeout(function () { open("invoice"); }, 0);
      return;
    }
    var key = counterKey(inv.type, inv.date), m = /(\d+)\s*$/.exec(inv.number || "");
    if (m) counters[key] = Math.max(counters[key] || 0, parseInt(m[1], 10));
    store.set("pw.counters", counters);
    var cl = inv.client;
    if (cl.name) {
      clients = clients.filter(function (x) { return x.name.toLowerCase() !== cl.name.toLowerCase(); });
      clients.unshift(Object.assign({}, cl)); clients = clients.slice(0, 200);
      store.set("pw.clients", clients);
    }
    inv.autoNumber = true; inv.number = nextNumber(inv.type, inv.date); saveInv();
    var n = $("invNumber"); if (n) n.value = inv.number;
    fillClientList();
  }

  // ---------------- online accounts (cloud.js, optional) ----------------
  var cloudStart = null, cloudCid = null, cloudSave = null;
  function cloud() { return window.PWCloud && window.PWCloud.active() ? window.PWCloud : null; }
  function startCloud(slot) {
    if (cloudStart) return cloudStart;
    cloudStart = (window.PWCloud ? Promise.resolve() : loadScript("cloud.js?v=" + ((window.PW && window.PW.build) || ""))).then(function () {
      var C = window.PWCloud;
      if (!C) return;
      return C.prepare().then(function (ok) {
      if (!ok) return;
      C.mountAccount(slot, { prefill:function () { return { name:profile.name, gstin:profile.gstin }; }, open:function (w) { open(w); } });
      C.on(onCloud);
      return C.init();
      });
    })["catch"](function (e) { console.warn("Online accounts not available:", e); });
    return cloudStart;
  }
  function onCloud(S) {
    // a locked company (encryption on, password not entered here yet) is a different state: unlocking reloads its data
    var cid = S.user && S.cid ? S.cid + (S.locked ? "#locked" : "") : null;
    if (cid === cloudCid) return;
    cloudCid = cid;
    if (!cid) {      // signed out: back to what this browser has saved
      cloudProfiles = null; profiles = localProfiles();
      profile = Object.assign({}, DEFAULT_PROFILE, store.get(pkey(profiles.active), {}));
      clients = store.get("pw.clients", []); products = [];
      inv.verifyUrl = null; inv.autoNumber = true; inv.number = nextNumber(inv.type, inv.date);
      if (built) open(tab === "docs" || tab === "team" ? "invoice" : tab);
      return;
    }
    var C = window.PWCloud;
    C.loadProfiles().then(function (r) {
      if (cloudCid !== cid) return;
      if (r.list.length) {
        cloudProfiles = r.data;
        var want = store.get("pw.profileActive." + cid, null);
        profiles = { list:r.list, active:r.data[want] ? want : r.list[0].id };
        profile = Object.assign({}, DEFAULT_PROFILE, r.data[profiles.active]);
      } else if (C.can("admin") && (profile.name || profile.logo || profile.bankAc)) {
        // first sign-in for this company: carry this browser's business profiles online
        var loc = localProfiles(), up = {};
        loc.list.forEach(function (x) { up[x.id] = Object.assign({}, DEFAULT_PROFILE, store.get(pkey(x.id), {})); });
        cloudProfiles = up; profiles = { list:loc.list.map(function (x) { return { id:x.id }; }), active:loc.active };
        profile = Object.assign({}, DEFAULT_PROFILE, up[profiles.active]);
        loc.list.reduce(function (pr, x) { return pr.then(function () { return C.saveProfile(up[x.id], x.id); }); }, Promise.resolve())
          .then(function () { return profiles.list.length > 1 ? C.saveProfileIndex(profiles.list) : null; })
          .then(function () { C.toast("Your company details are now saved online for the team."); })["catch"](function (e) { C.toast(C.friendly(e), true); });
      } else {
        cloudProfiles = {}; profiles = { list:[{ id:"main" }], active:"main" };
        profile = Object.assign({}, DEFAULT_PROFILE, { name:S.company.name, gstin:S.company.gstin || "" });
      }
      return Promise.all([C.listCustomers(), C.listProducts()]).then(function (r) {
        if (cloudCid !== cid) return;
        clients = r[0]; products = r[1];
      });
    })["catch"](function (e) { C.toast(C.friendly(e), true); }).then(function () {
      if (cloudCid === cid && built) open(tab);
    });
  }
  function saveCloudProfile() {
    var C = cloud(); if (!C || !C.can("admin")) return;
    clearTimeout(cloudSave);
    if (cloudProfiles) cloudProfiles[profiles.active] = profile;
    var id = profiles.active, snap = profile;
    cloudSave = setTimeout(function () {
      cloudSave = null;
      C.saveProfile(snap, id)["catch"](function (e) { C.toast(C.friendly(e), true); });
    }, 1200);
  }
  function series() { return inv.type + (profiles.active !== "main" ? "_" + profiles.active : "") + "_" + fy(inv.date); }
  function cloudNumber(seq) { return numPrefix(inv.type, inv.date) + String(seq).padStart(3, "0"); }
  function peekCloudNumber(input) {
    var C = cloud(); if (!C) return;
    var key = series();
    C.peekNumber(key).then(function (n) {
      if (!cloud() || series() !== key || inv.verifyUrl) return;
      var want = cloudNumber(n);
      if (inv.number !== want) { inv.number = want; inv.autoNumber = true; if (input) input.value = want; saveInv(); refresh(); }
    })["catch"](function () {});
  }
  // fix the number online (in order, never reused), save the document, then rebuild it with its verification QR
  function issueOnline() {
    var C = cloud();
    if (!C.can("staff")) return Promise.reject(new Error("Viewers can't issue documents. Ask the owner to make you Staff or Admin."));
    var c = calc(), r2 = function (n) { return Math.round(n * 100) / 100; };
    status("Saving to " + C.state().company.name + "…");
    inv.profileId = profiles.active;
    return C.issue({
      series:series(), makeNumber:cloudNumber, inv:inv, qr:!inv.noQr,
      summary:{ total:r2(c.total), taxable:r2(c.sub - c.disc), tax:r2(c.taxTotal), buyer:inv.client.name || "", buyerGstin:inv.client.gstin || "",
        company:profile.name || C.state().company.name, gstin:profile.gstin || "" }
    }).then(function (r) {
      inv.number = r.number; inv.verifyUrl = r.verifyUrl; inv.autoNumber = false; inv.issued = true;
      if (r.verifyCode) { inv.verifyCode = r.verifyCode; showCode(r.number, r.verifyCode); }
      lastName = (DOC_TYPES[inv.type].title.toLowerCase().replace(/ /g, "-")) + "-" + inv.number.replace(/[^\w-]+/g, "-") + ".pdf";
      return loadLibs().then(buildInvoice);
    }).then(function (bytes) { lastBytes = bytes; return renderPreview(bytes, $("stPages"), previewWidth()); });
  }
  // the PDF of a document saved online, rebuilt from its record (as it was issued)
  function invoiceBytes(row) {
    var C = cloud(), keep = inv, keepP = profile, pid = row.data && row.data.profileId;
    if (pid && cloudProfiles && cloudProfiles[pid] && pid !== profiles.active) profile = Object.assign({}, DEFAULT_PROFILE, cloudProfiles[pid]);
    inv = Object.assign({}, row.data, { number:row.number, verifyUrl:row.verifyId ? C.verifyUrl(row.verifyId) : null, issued:true, cancelled:row.status === "cancelled" });
    return loadLibs().then(buildInvoice).then(function (bytes) { inv = keep; profile = keepP; return bytes; }, function (e) { inv = keep; profile = keepP; throw e; });
  }
  // a load packet started from a saved invoice: number, customer and date filled in, the invoice PDF already attached
  function startLoad(row) {
    var C = cloud();
    status("Getting " + row.number + " ready…");
    Promise.all([invoiceBytes(row), loadLoads()]).then(function (r) {
      return window.PWLoads.fromInvoice(row, r[0], "invoice-" + row.number.replace(/[^\w-]+/g, "-") + ".pdf");
    }).then(function () { open("loads"); C.toast("Load started for " + row.number + ", with the invoice attached."); }, function (e) { C.toast("Could not start the load: " + (e.message || e), true); });
  }
  function redownload(row) {
    var C = cloud();
    var name = (DOC_TYPES[row.type] ? DOC_TYPES[row.type].title.toLowerCase().replace(/ /g, "-") : "document") + "-" + row.number.replace(/[^\w-]+/g, "-") + (row.status === "cancelled" ? "-cancelled" : "") + ".pdf";
    invoiceBytes(row).then(function (bytes) {
      var url = URL.createObjectURL(new Blob([bytes], { type:"application/pdf" }));
      var a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
      C.log("doc.download", { number:row.number });
      C.toast("Downloaded " + name);
    }, function (e) { C.toast("Could not build that document: " + (e.message || e), true); });
  }
  function convertToInvoice(row) {
    var d = row.data || {};
    inv = Object.assign(newInvoice("invoice"), { client:Object.assign({}, d.client || {}), items:JSON.parse(JSON.stringify(d.items || [])),
      place:d.place || "", placeTouched:d.placeTouched, discount:d.discount || 0, ref:row.number, notes:d.notes || "",
      format:d.format || "modern", showBank:d.showBank !== false, showUpi:!!d.showUpi, showSign:d.showSign !== false, showStamp:d.showStamp !== false });
    saveInv(); open("invoice");
    window.PWCloud.toast("Tax invoice started from " + row.number + ". Check it, then download to issue it.");
  }
  function panel(which) {
    var C = cloud(), box = el("div");
    box.appendChild(el("div", { style:"margin-bottom:14px" }, [el("button", { "class":"st-btn small", type:"button", text:"← Back to invoice", onclick:function () { open("invoice"); } })]));
    var body = el("div"); box.appendChild(body);
    if (!C) { body.appendChild(el("p", { "class":"st-hint", text:"Sign in to see this." })); return box; }
    if (which === "team") C.renderTeam(body);
    else C.renderDocs(body, { redownload:redownload, convert:convertToInvoice, startLoad:startLoad });
    return box;
  }

  // ---------------- business profiles (several GSTINs or companies) ----------------
  function profileData(id) {
    if (id === profiles.active) return profile;
    if (cloud()) return (cloudProfiles && cloudProfiles[id]) || {};
    return store.get(pkey(id), {});
  }
  function profileLabel(id, i) {
    var d = profileData(id) || {};
    return (d.name || "Profile " + (i + 1)) + (d.gstin ? " · " + d.gstin : d.code ? " · " + d.code : "");
  }
  function flushProfile() {
    if (profiles.active === "__gone") return;
    var C = cloud();
    if (C && cloudSave) { clearTimeout(cloudSave); cloudSave = null; if (C.can("admin")) C.saveProfile(profile, profiles.active)["catch"](function (e) { C.toast(C.friendly(e), true); }); }
    else if (!C) store.set(pkey(profiles.active), profile);
  }
  function switchProfile(id) {
    if (id === profiles.active) return;
    flushProfile();
    var C = cloud();
    if (C) { cloudProfiles[profiles.active] = profile; profile = Object.assign({}, DEFAULT_PROFILE, cloudProfiles[id] || {}); store.set("pw.profileActive." + C.state().cid, id); }
    else profile = Object.assign({}, DEFAULT_PROFILE, store.get(pkey(id), {}));
    profiles.active = id;
    if (!C) store.set("pw.profiles", profiles);
    if (!inv.verifyUrl) { inv.autoNumber = true; inv.number = nextNumber(inv.type, inv.date); saveInv(); }
    open(tab);
  }
  function addProfile() {
    var C = cloud();
    if (C && !C.can("admin")) { status("Only the owner or an admin can add a business profile.", true); return; }
    flushProfile();
    var id = "p" + Date.now().toString(36), np = Object.assign({}, DEFAULT_PROFILE, { design:profile.design, color:profile.color, name:"New business profile" });
    if (C) {
      var list = profiles.list.concat([{ id:id }]);
      C.saveProfile(np, id).then(function () { return C.saveProfileIndex(list, "profile.list", { added:np.name }); }).then(function () {
        cloudProfiles[id] = np; profiles.list = list; switchProfile(id); open("profile");
        C.toast("New business profile added. Fill in its name, GSTIN, address and logo.");
      })["catch"](function (e) { C.toast(C.friendly(e), true); });
      return;
    }
    store.set(pkey(id), np); profiles.list.push({ id:id }); store.set("pw.profiles", profiles);
    switchProfile(id); open("profile");
    status("New business profile added. Fill in its name, GSTIN, address and logo.");
  }
  function removeProfile() {
    var id = profiles.active; if (id === "main") return;
    if (!window.confirm("Remove the business profile \"" + (profile.name || "this profile") + "\" from the list? Documents already issued from it are kept.")) return;
    var C = cloud(), list = profiles.list.filter(function (x) { return x.id !== id; });
    var done = function () { profiles.list = list; var next = list[0].id; profiles.active = "__gone"; switchProfile(next); };
    if (C) { C.saveProfileIndex(list, "profile.list", { removed:profile.name || id }).then(function () { delete cloudProfiles[id]; done(); })["catch"](function (e) { C.toast(C.friendly(e), true); }); return; }
    try { localStorage.removeItem(pkey(id)); } catch (e) {}
    profiles.list = list; store.set("pw.profiles", profiles); done();
  }
  function profilePicker(label) {
    var sel = el("select", { "aria-label":label });
    profiles.list.forEach(function (x, i) { sel.appendChild(el("option", { value:x.id, text:profileLabel(x.id, i), selected:x.id === profiles.active })); });
    sel.addEventListener("change", function () { switchProfile(sel.value); });
    return sel;
  }

  // ---------------- UI ----------------
  function field(label, input, cls) { return el("label", { "class":"st-f" + (cls ? " " + cls : "") }, [label, input]); }
  function bindText(obj, key, attrs, after) {
    var tagName = attrs && attrs.multiline ? "textarea" : "input";
    var a = Object.assign({}, attrs || {}); delete a.multiline;
    if (tagName === "input" && !a.type) a.type = "text";
    var inp = el(tagName, a);
    inp.value = obj[key] == null ? "" : obj[key];
    inp.addEventListener("input", function () { obj[key] = inp.type === "number" ? inp.value : inp.value; if (after) after(); });
    return inp;
  }
  function stateSelect(obj, key, after, blankLabel) {
    var s = el("select");
    s.appendChild(el("option", { value:"", text:blankLabel || "Select state" }));
    // states A to Z; "Other Territory" and "Outside India" stay at the end
    STATES.filter(function (st) { return +st[0] < 90; }).sort(function (a, b) { return a[1].localeCompare(b[1]); })
      .concat(STATES.filter(function (st) { return +st[0] >= 90; }))
      .forEach(function (st) { s.appendChild(el("option", { value:st[0], text:st[1] })); });
    s.value = obj[key] || "";
    s.addEventListener("change", function () { obj[key] = s.value; if (after) after(); });
    return s;
  }
  function check(label, obj, key, after) {
    var c = el("input", { type:"checkbox" }); c.checked = !!obj[key];
    c.addEventListener("change", function () { obj[key] = c.checked; if (after) after(); });
    return el("label", { "class":"st-check" }, [c, label]);
  }
  function onProfile() {
    saveProfile(); refresh();
    Array.prototype.forEach.call(document.querySelectorAll('#stForm select[aria-label="Business profile"] option, #stForm select[aria-label="Bill from"] option'), function (o) {
      profiles.list.forEach(function (x, i) { if (x.id === o.value) o.textContent = profileLabel(x.id, i); });
    });
  }

  function imageField(key, title, help, removeDefault) {
    var box = el("div", { "class":"thumbbox" }), fileIn = el("input", { type:"file", accept:"image/png,image/jpeg", hidden:true });
    var rm = el("input", { type:"checkbox" }); rm.checked = removeDefault;
    function paint() {
      box.textContent = "";
      if (profile[key]) box.appendChild(el("img", { src:profile[key].dataUrl, alt:"" }));
      else box.appendChild(el("span", { text:"None" }));
      clearBtn.hidden = !profile[key];
    }
    var pick = el("button", { "class":"st-btn small", type:"button", text:"Upload", onclick:function () { fileIn.click(); } });
    var clearBtn = el("button", { "class":"st-btn small danger", type:"button", text:"Remove", onclick:function () { profile[key] = null; paint(); onProfile(); } });
    fileIn.addEventListener("change", function () {
      var f = fileIn.files && fileIn.files[0]; fileIn.value = ""; if (!f) return;
      status("Preparing image…");
      window.PW.readFile(f).then(function (u) {
        return window.PW.processImage(u, { max:900, removeBg:rm.checked ? 50 : 0, trim:rm.checked });
      }).then(function (img) {
        if (!img) { status("Nothing left after removing the background. Untick it and try again.", true); return; }
        profile[key] = { dataUrl:img.dataUrl, w:img.w, h:img.h }; paint(); onProfile();
      })["catch"](function (e) { status("That image could not be read: " + (e.message || e), true); });
    });
    var wrapEl = el("div", { "class":"st-img" }, [box, el("div", null, [
      el("b", { text:title }),
      el("div", { "class":"row" }, [pick, clearBtn, el("label", { "class":"st-check", style:"margin:0" }, [rm, "Remove background"])]),
      help ? el("p", { "class":"st-hint", text:help }) : null, fileIn])]);
    paint();
    return wrapEl;
  }

  // size, position and look of the logo on letterheads, letters and invoices
  function logoControls() {
    var box = el("div", { "class":"st-logoctl" });
    var size = el("input", { type:"range", min:40, max:250, step:5, value:+profile.logoScale || 100, "aria-label":"Logo size" });
    var out = el("span", { "class":"st-hint", style:"margin:0;min-width:44px;text-align:right", text:(+profile.logoScale || 100) + "%" });
    size.addEventListener("input", function () { profile.logoScale = +size.value; out.textContent = size.value + "%"; onProfile(); });
    box.appendChild(el("label", { "class":"st-f full" }, ["Logo size", el("div", { style:"display:flex;align-items:center;gap:10px" }, [size, out])]));
    box.appendChild(el("div", { style:"display:flex;gap:8px;flex-wrap:wrap;margin:6px 0 4px" }, [
      el("button", { "class":"st-btn small", type:"button", text:"Reset logo size and position", onclick:function () {
        profile.logoScale = 100; profile.logoDX = 0; profile.logoDY = 0; size.value = 100; out.textContent = "100%"; onProfile();
      } })
    ]));
    box.appendChild(check("My logo already shows the company name — don't repeat it", profile, "hideName", onProfile));
    box.appendChild(check("White box behind the logo (Bold band design)", profile, "logoBox", onProfile));
    return box;
  }
  function profileForm() {
    var f = el("div");
    f.appendChild(el("h2", { text:"Company profile" }));
    var C = cloud();
    f.appendChild(el("p", { "class":"lede", text:C ? "Fill this in once. Saved online for " + C.state().company.name + " and shared with your team. Changes to bank or UPI details are recorded in the activity log." : "Fill this in once. Your letterheads, letters, invoices and quotations pick it up automatically. It's saved only in this browser." }));
    if (C && !C.can("admin")) {
      f.appendChild(el("p", { "class":"st-hint", text:"Only the owner or an admin can change company details. You can see them here." }));
      setTimeout(function () { Array.prototype.forEach.call(f.querySelectorAll("input,select,textarea,button"), function (x) { if (!x.closest(".st-profbar")) x.disabled = true; }); }, 0);
    }
    var canEdit = !C || C.can("admin");
    var bar = el("div", { "class":"st-profbar" }, [field("Business profile", profilePicker("Business profile"), "full")]);
    var acts = el("div", { style:"display:flex;gap:8px;flex-wrap:wrap;margin:8px 0 2px" });
    if (canEdit) acts.appendChild(el("button", { "class":"st-btn small", type:"button", text:"+ Add another business / GSTIN", onclick:addProfile }));
    if (canEdit && profiles.active !== "main") acts.appendChild(el("button", { "class":"st-btn small danger", type:"button", text:"Remove this profile", onclick:removeProfile }));
    bar.appendChild(acts);
    bar.appendChild(el("p", { "class":"st-hint", text:"Have more than one GSTIN or company? Add a profile for each. Every profile has its own name, logo, address, bank details and invoice numbers, and you choose which one to bill from." }));
    f.appendChild(bar);
    f.appendChild(el("h3", { text:"Company" }));
    f.appendChild(el("div", { "class":"st-grid" }, [
      field("Company name", bindText(profile, "name", { placeholder:"Kaveri Traders Pvt Ltd" }, onProfile), "full"),
      field("Tagline (optional)", bindText(profile, "tagline", { placeholder:"Industrial minerals since 1998" }, onProfile), "full"),
      field("Address", bindText(profile, "address", { multiline:true, rows:3, placeholder:"Plot 12, Industrial Estate\nVijayawada 520007" }, onProfile), "full"),
      field("State", (function () { var ss = stateSelect(profile, "state", onProfile); ss.id = "stProfileState"; return ss; })()),
      field("PIN code", (function () {
        var pi = bindText(profile, "pin", { inputmode:"numeric", placeholder:"524101" }, onProfile);
        pi.addEventListener("input", function () { var v = pi.value.replace(/\D/g, "").slice(0, 6); if (v !== pi.value) { pi.value = v; profile.pin = v; onProfile(); } });
        return pi;
      })()),
      field("Brand colour", bindText(profile, "color", { type:"color" }, onProfile)),
      field("Phone", bindText(profile, "phone", { type:"tel", placeholder:"+91 98xxx xxxxx" }, onProfile)),
      field("Email", bindText(profile, "email", { type:"email", placeholder:"accounts@company.in" }, onProfile)),
      field("Website", bindText(profile, "website", { placeholder:"www.company.in" }, onProfile), "full"),
      field("GSTIN", bindText(profile, "gstin", { placeholder:"37ABCDE1234F1Z5", maxlength:15, style:"text-transform:uppercase" }, function () {
        profile.gstin = profile.gstin.toUpperCase();
        if (/^\d\d/.test(profile.gstin) && stateName(profile.gstin.slice(0, 2)) && profile.state !== profile.gstin.slice(0, 2)) {
          profile.state = profile.gstin.slice(0, 2);
          var sel = document.getElementById("stProfileState"); if (sel) sel.value = profile.state;
        }
        onProfile();
      })),
      field("PAN", bindText(profile, "pan", { maxlength:10, style:"text-transform:uppercase" }, function () { profile.pan = profile.pan.toUpperCase(); onProfile(); })),
      field("Code in invoice numbers", bindText(profile, "code", { maxlength:8, placeholder:profiles.active === "main" ? "Optional, e.g. AP" : "e.g. TN", style:"text-transform:uppercase" }, function () {
        profile.code = String(profile.code || "").toUpperCase().replace(/[^A-Z0-9-]/g, "");
        if (!inv.verifyUrl && inv.autoNumber) { inv.number = nextNumber(inv.type, inv.date); saveInv(); }
        onProfile();
      })),
      field("CIN (optional)", bindText(profile, "cin", {}, onProfile), "full")
    ]));
    f.appendChild(el("h3", { text:"Logo, signature and stamp" }));
    f.appendChild(imageField("logo", "Logo", "PNG with a transparent background looks best.", false));
    if (profile.logo) f.appendChild(logoControls());
    f.appendChild(el("div", { style:"display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:10px 0 0" }, [
      el("span", { "class":"st-hint", style:"margin:0", text:"Drag the logo, company name or address on the preview to move them." }),
      el("button", { "class":"st-btn small", type:"button", text:"Reset name and address positions", onclick:function () { profile.nameDX = 0; profile.nameDY = 0; profile.addrDX = 0; profile.addrDY = 0; onProfile(); } })
    ]));
    f.appendChild(imageField("stamp", "Company stamp or seal", null, true));
    f.appendChild(el("h3", { text:"Signatories" }));
    f.appendChild(el("p", { "class":"st-hint", text:"Add each director who signs. When writing a letter you tick who signs it. Invoices use the first signatory." }));
    var sl = signerSlots();
    sl.forEach(function (sg) {
      var i = sg.i, box = el("div", { style:"border:1px solid var(--line, #d8dcd6);border-radius:8px;padding:10px 12px;margin:10px 0" });
      box.appendChild(imageField(signKey(i, "signature"), i === 1 ? "Signature (first signatory)" : "Signature", "A photo of a signature on white paper works; the paper is removed.", true));
      box.appendChild(el("div", { "class":"st-grid" }, [
        field("Signatory name", bindText(profile, signKey(i, "signName"), { placeholder:i === 1 ? "R. Prasad" : "Name" }, onProfile)),
        field("Designation", bindText(profile, signKey(i, "signTitle"), {}, onProfile))
      ]));
      if (i > 1 && i === sl.length) box.appendChild(el("button", { "class":"st-btn small danger", type:"button", text:"Remove this signatory", onclick:function () {
        profile[signKey(i, "signature")] = null; profile[signKey(i, "signName")] = ""; profile[signKey(i, "signTitle")] = "Director";
        profile.signerCount = i - 1; letter["sign" + i] = false; saveLetter(); onProfile(); open("profile");
      } }));
      f.appendChild(box);
    });
    if (sl.length < MAX_SIGNERS) f.appendChild(el("button", { "class":"st-btn small", type:"button", text:"+ Add another director", onclick:function () {
      profile.signerCount = sl.length + 1; onProfile(); open("profile");
    } }));
    f.appendChild(el("h3", { text:"Bank details (for invoices)" }));
    f.appendChild(el("div", { "class":"st-grid" }, [
      field("Account name", bindText(profile, "bankAcName", { placeholder:"Same as company name" }, onProfile), "full"),
      field("Bank", bindText(profile, "bankName", {}, onProfile)),
      field("Branch", bindText(profile, "bankBranch", {}, onProfile)),
      field("Account number", bindText(profile, "bankAc", { inputmode:"numeric" }, onProfile)),
      field("IFSC", bindText(profile, "bankIfsc", { maxlength:11, style:"text-transform:uppercase" }, function () { profile.bankIfsc = profile.bankIfsc.toUpperCase(); onProfile(); })),
      field("UPI ID (for the QR code)", bindText(profile, "upi", { placeholder:"company@okhdfcbank" }, onProfile), "full")
    ]));
    f.appendChild(el("h3", { text:"Share with your team" }));
    f.appendChild(el("p", { "class":"st-hint", text:"Save your settings to a file and open it on another computer, so everyone uses the same details and letterhead." }));
    var imp = el("input", { type:"file", accept:".json,application/json", hidden:true });
    imp.addEventListener("change", function () {
      var file = imp.files && imp.files[0]; imp.value = ""; if (!file) return;
      file.text().then(function (t) {
        var d = JSON.parse(t); if (!d || !d.profile) throw new Error("not a PDF Workbench settings file");
        profile = Object.assign({}, DEFAULT_PROFILE, d.profile); saveProfile();
        if (d.clients) { clients = d.clients; store.set("pw.clients", clients); }
        if (d.counters) { counters = d.counters; store.set("pw.counters", counters); }
        status("Settings loaded."); open(tab);
      })["catch"](function (e) { status("Could not read that file: " + (e.message || e), true); });
    });
    f.appendChild(el("div", { "class":"row", style:"display:flex;gap:8px;flex-wrap:wrap;margin-top:8px" }, [
      el("button", { "class":"st-btn", type:"button", text:"Save settings file", onclick:function () {
        var blob = new Blob([JSON.stringify({ app:"pdf-workbench", version:1, profile:profile, clients:clients, counters:counters })], { type:"application/json" });
        var a = el("a", { href:URL.createObjectURL(blob), download:"pdf-workbench-settings.json" }); document.body.appendChild(a); a.click(); a.remove();
      } }),
      el("button", { "class":"st-btn", type:"button", text:"Load settings file", onclick:function () { imp.click(); } }), imp
    ]));
    return f;
  }

  // design thumbnails only change when the business profile changes, so keep them between visits
  var thumbCache = {}, thumbSig = "";
  function profileSig() {
    var str = profiles.active + "|" + JSON.stringify(profile), h = 5381;
    for (var i = 0; i < str.length; i += 7) h = ((h * 33) ^ str.charCodeAt(i)) | 0;   // sampled hash: cheap on big images
    return str.length + ":" + h;
  }
  function designPicker() {
    var grid = el("div", { "class":"st-designs" });
    var sig = profileSig();
    if (sig !== thumbSig) { thumbCache = {}; thumbSig = sig; }
    var custIn = el("input", { type:"file", accept:"application/pdf,image/png,image/jpeg", hidden:true });
    function card(d) {
      var cv = el("canvas"), c = el("button", { type:"button", "class":"st-design" + (profile.design === d.id ? " on" : ""), onclick:function () {
        profile.design = d.id; onProfile(); Array.prototype.forEach.call(grid.children, function (x) { x.classList.remove("on"); }); c.classList.add("on");
        customBox.hidden = d.id !== "custom";
      } }, [cv, d.name]);
      // small live thumbnail of each design with the current profile
      if (thumbCache[d.id]) { var cached = thumbCache[d.id]; cv.replaceWith(cached); return c; }
      loadLibs().then(function () {
        return newDoc().then(function (ctx) {
          ctx.thumb = true;
          return prepImages(ctx, d.id).then(function () { var pg = ctx.doc.addPage(A4); drawLetterhead(ctx, pg, true, d.id); return ctx.doc.save(); });
        });
      }).then(function (bytes) {
        var holder = el("div"); return renderPreview(bytes, holder, 120).then(function () {
          var n = holder.firstChild; if (thumbSig === sig) thumbCache[d.id] = n; if (cv.parentNode) cv.replaceWith(n);
        });
      })["catch"](function () {});
      return c;
    }
    DESIGNS.forEach(function (d) { grid.appendChild(card(d)); });
    var up = el("button", { type:"button", "class":"st-design upload" + (profile.design === "custom" ? " on" : ""), onclick:function () {
      if (profile.custom) { profile.design = "custom"; onProfile(); Array.prototype.forEach.call(grid.children, function (x) { x.classList.remove("on"); }); up.classList.add("on"); customBox.hidden = false; }
      else custIn.click();
    } }, [el("span", { html:'<svg viewBox="0 0 24 24"><path d="M12 16V4M6 10l6-6 6 6M4 20h16"/></svg>' }), profile.custom ? "Your letterhead" : "Upload yours"]);
    grid.appendChild(up);
    custIn.addEventListener("change", function () {
      var f = custIn.files && custIn.files[0]; custIn.value = ""; if (!f) return;
      if (f.size > 3.5e6) { status("That file is over 3.5 MB. Use a smaller image or a one-page PDF.", true); return; }
      var isPdf = /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name);
      f.arrayBuffer().then(function (buf) {
        var bytes = new Uint8Array(buf);
        if (isPdf) {
          return PDFLib.PDFDocument.load(bytes, { ignoreEncryption:true }).then(function (d) {
            return d.getPageCount() > 1 ? PDFLib.PDFDocument.create().then(function (one) {
              return one.copyPages(d, [0]).then(function (cp) { one.addPage(cp[0]); return one.save(); });
            }) : bytes;
          }).then(function (b) { return { kind:"pdf", dataUrl:"data:application/pdf;base64," + bytesB64(b) }; });
        }
        return window.PW.readFile(f).then(function (u) { return { kind:"image", dataUrl:u }; });
      }).then(function (c) {
        profile.custom = c; profile.design = "custom";
        if (!cloud() && !store.set(pkey(profiles.active), profile)) { profile.custom = null; profile.design = "modern"; return; }
        if (cloud()) saveProfile();
        status("Your letterhead is in. Set where the writing area starts and ends below.");
        open("letterhead");
      })["catch"](function (e) { status("Could not read that file: " + (e.message || e), true); });
    });
    var customBox = el("div", { hidden:profile.design !== "custom" }, [
      el("p", { "class":"st-hint", text:"Set how much space your letterhead's header and footer take, so letters and invoices start below the header and stop above the footer." }),
      el("div", { "class":"st-grid" }, [
        field("Header height (pt)", bindText(profile, "customTop", { type:"number", min:40, max:400, step:5 }, onProfile)),
        field("Footer height (pt)", bindText(profile, "customBottom", { type:"number", min:20, max:300, step:5 }, onProfile))
      ]),
      el("div", { style:"margin-top:8px" }, [el("button", { "class":"st-btn small", type:"button", text:"Replace with another file", onclick:function () { custIn.click(); } }),
        " ", el("button", { "class":"st-btn small danger", type:"button", text:"Remove my letterhead", onclick:function () { profile.custom = null; profile.design = "modern"; onProfile(); open(tab); } })])
    ]);
    return el("div", null, [grid, custIn, customBox,
      check("Put the letterhead on every page (otherwise only the first)", profile, "allPages", onProfile)]);
  }

  function letterheadForm() {
    var f = el("div");
    f.appendChild(el("h2", { text:"Letterhead" }));
    f.appendChild(el("p", { "class":"lede", text:"Pick a design or upload your own. Your logo, address and colour come from the company profile." }));
    if (profiles.list.length > 1) f.appendChild(el("div", { style:"margin-bottom:12px" }, [field("Business profile", profilePicker("Business profile"), "full")]));
    if (!profile.name) f.appendChild(el("p", { "class":"st-hint", html:'Tip: add your company details in <b>Company profile</b> first.' }));
    f.appendChild(designPicker());
    f.appendChild(el("h3", { text:"What do you want to make?" }));
    var seg = el("div", { "class":"st-seg" });
    [["blank", "Blank letterhead"], ["letter", "Write a letter"], ["apply", "Add to a PDF"]].forEach(function (m) {
      seg.appendChild(el("button", { type:"button", "class":lhMode === m[0] ? "on" : "", text:m[1], onclick:function () { lhMode = m[0]; open("letterhead"); } }));
    });
    f.appendChild(seg);
    if (lhMode === "blank") f.appendChild(el("p", { "class":"st-hint", text:"Download it to print on, or open it in the editor to type on it." }));
    if (lhMode === "letter") {
      var up = function () { saveLetter(); refresh(); };
      f.appendChild(el("div", { "class":"st-grid" }, [
        field("Date", bindText(letter, "date", { type:"date" }, up)),
        field("Reference (optional)", bindText(letter, "ref", {}, up)),
        field("To", bindText(letter, "to", { multiline:true, rows:4, placeholder:"The Purchase Manager\nABC Industries Ltd\nHyderabad" }, up), "full"),
        field("Subject", bindText(letter, "subject", {}, up), "full"),
        field("Letter", bindText(letter, "body", { multiline:true, rows:12, placeholder:"Dear Sir/Madam,\n\nWe are pleased to…" }, up), "full"),
        field("Closing", bindText(letter, "closing", { multiline:true, rows:3, placeholder:"Yours sincerely,\nFor " + (profile.name || "Your Company Pvt Ltd") }, up), "full")
      ]));
      f.appendChild(el("p", { "class":"st-hint", text:"Press Enter for a new line. Your signature and stamp go below the closing." }));
      var slots = signerSlots();
      if (slots.length === 1) f.appendChild(check("Add my signature", letter, "sign", up));
      else {
        f.appendChild(el("p", { "class":"st-hint", style:"margin:10px 0 2px", text:"Who signs this letter? Tick one or more." }));
        slots.forEach(function (sg) {
          var label = (sg.name || ("Signatory " + sg.i)) + (sg.title ? " (" + sg.title + ")" : "");
          f.appendChild(check(label, letter, sg.i === 1 ? "sign" : "sign" + sg.i, up));
        });
      }
      f.appendChild(check("Add the company stamp", letter, "stamp", up));
      var anySig = slots.some(function (sg) { return sg.has; });
      if (anySig || profile.stamp) {
        var sizeSlider = function (label, key) {
          var r = el("input", { type:"range", min:50, max:250, step:5, value:+letter[key] || 100, "aria-label":label });
          var o = el("span", { "class":"st-hint", style:"margin:0;min-width:44px;text-align:right", text:(+letter[key] || 100) + "%" });
          r.addEventListener("input", function () { letter[key] = +r.value; o.textContent = r.value + "%"; up(); });
          return el("label", { "class":"st-f full" }, [label, el("div", { style:"display:flex;align-items:center;gap:10px" }, [r, o])]);
        };
        if (anySig) f.appendChild(sizeSlider("Signature size", "signScale"));
        if (profile.stamp) f.appendChild(sizeSlider("Stamp size", "stampScale"));
        f.appendChild(el("p", { "class":"st-hint", text:"On the preview, drag any signature, name or the stamp to move just that one. Click one to select it, then Ctrl+C and Ctrl+V to add a copy (as many as you like). Delete removes a copy; arrow keys nudge it." }));
        f.appendChild(el("div", { style:"margin:6px 0 4px" }, [el("button", { "class":"st-btn small", type:"button", text:"Reset signature and stamp", onclick:function () {
          letter.signScale = 100; letter.stampScale = 100; letter.signDX = 0; letter.signDY = 0; letter.stampDX = 0; letter.stampDY = 0;
          letter.pos = {}; letter.copies = []; selKey = null;
          saveLetter(); open("letterhead");
        } })]));
      }
      var missing = [];
      var noImg = slots.filter(function (sg) { return letterSigns(sg.i) && !sg.has; });
      if (noImg.length) missing.push(slots.length > 1 ? "signature for " + noImg.map(function (sg) { return sg.name || "Signatory " + sg.i; }).join(" and ") : "signature");
      if (!profile.stamp) missing.push("stamp");
      if (missing.length) f.appendChild(el("p", { "class":"st-hint", style:"color:#b45309",
        html:"No " + missing.join(" or ") + " uploaded for this business yet, so " + (missing.length > 1 ? "they" : "it") +
             " can't appear on the letter. Upload " + (missing.length > 1 ? "them" : "it") + " in <b>Company profile</b> under “Logo, signature and stamp”." }));
    }
    if (lhMode === "apply") {
      var pin = el("input", { type:"file", accept:"application/pdf", hidden:true });
      pin.addEventListener("change", function () {
        var file = pin.files && pin.files[0]; pin.value = ""; if (!file) return;
        file.arrayBuffer().then(function (b) { applySrc = { name:file.name, bytes:new Uint8Array(b) }; open("letterhead"); });
      });
      f.appendChild(el("p", { "class":"st-hint", text:"Your letterhead is drawn behind each page. Works best with PDFs that have white space at the top and bottom, like Word exports." }));
      f.appendChild(el("div", null, [el("button", { "class":"st-btn", type:"button", text:applySrc ? "Choose a different PDF" : "Choose a PDF", onclick:function () { pin.click(); } }),
        applySrc ? el("span", { "class":"st-hint", style:"margin-left:10px", text:applySrc.name }) : null, pin]));
    }
    return f;
  }

  function fillClientList() {
    var dl = $("stClients"); if (dl) { dl.textContent = ""; clients.forEach(function (c) { dl.appendChild(el("option", { value:c.name })); }); }
    var dp = $("stProducts"); if (dp) { dp.textContent = ""; products.forEach(function (p) { dp.appendChild(el("option", { value:p.desc })); }); }
  }

  function invoiceForm() {
    var f = el("div"), up = function () { saveInv(); refresh(); totalsBox(); };
    f.appendChild(el("h2", { text:"Invoice & quotation" }));
    f.appendChild(el("p", { "class":"lede", text:"Fill in the customer and items. GST is split into CGST and SGST, or IGST, from your state and the place of supply." }));
    if (!supplierState()) f.appendChild(el("p", { "class":"st-hint", style:"color:var(--warn);font-weight:600", html:'Your own state isn\'t set, so GST is always shown as CGST + SGST. Add your <b>state</b> (or GSTIN) in <b>Company profile</b> and IGST will be used for other states.' }));
    else if (!profile.name) f.appendChild(el("p", { "class":"st-hint", html:'Add your company name and GSTIN in <b>Company profile</b> so they appear on the document.' }));
    if (profiles.list.length > 1) f.appendChild(el("div", { style:"margin-bottom:12px" }, [field("Bill from", profilePicker("Bill from"), "full")]));
    var seg = el("div", { "class":"st-seg" });
    Object.keys(DOC_TYPES).forEach(function (k) {
      seg.appendChild(el("button", { type:"button", "class":inv.type === k ? "on" : "", text:{ invoice:"Tax invoice", quotation:"Quotation", proforma:"Proforma" }[k], onclick:function () {
        var wasDefaultTerms = inv.terms === DOC_TYPES[inv.type].terms;
        inv.type = k; if (inv.autoNumber) inv.number = nextNumber(k, inv.date);
        if (wasDefaultTerms) inv.terms = DOC_TYPES[k].terms;
        saveInv(); open("invoice");
      } }));
    });
    f.appendChild(seg);
    var number = bindText(inv, "number", { id:"invNumber" }, function () { inv.autoNumber = false; up(); });
    if (cloud()) { number.readOnly = true; number.title = "Given out in order when you download, so numbers never repeat"; peekCloudNumber(number); }
    f.appendChild(el("div", { "class":"st-grid" }, [
      field("Number", number),
      field("Date", bindText(inv, "date", { type:"date" }, function () { if (inv.autoNumber) { inv.number = nextNumber(inv.type, inv.date); number.value = inv.number; } up(); })),
      field(DOC_TYPES[inv.type].dueLabel, bindText(inv, "due", { type:"date" }, up)),
      field("PO / reference (optional)", bindText(inv, "ref", {}, up))
    ]));
    if (cloud()) {
      var qrBox = el("input", { type:"checkbox" }); qrBox.checked = !inv.noQr;
      qrBox.addEventListener("change", function () { inv.noQr = !qrBox.checked; up(); });
      f.appendChild(el("label", { "class":"st-check" }, [qrBox, "Add a verification QR"]));
      f.appendChild(el("p", { "class":"st-hint", text:"Saved online for " + window.PWCloud.state().company.name + ". The number is fixed when you download. With the QR, you get a verification code to send your customer: the QR shows nothing until that code is entered, and it never shows bank details or the customer's name." }));
    }

    f.appendChild(el("h3", { text:inv.type === "quotation" ? "Quotation for" : "Bill to" }));
    var cl = inv.client;
    var nameIn = bindText(cl, "name", { list:"stClients", placeholder:"Customer or company name", autocomplete:"off" }, function () {
      var hit = clients.filter(function (c) { return c.name === cl.name; })[0];
      if (hit) { Object.assign(cl, hit); if (!inv.place) inv.place = hit.state || ""; saveInv(); open("invoice"); return; }
      up();
    });
    f.appendChild(el("datalist", { id:"stClients" }));
    f.appendChild(el("datalist", { id:"stProducts" }));
    f.appendChild(el("div", { "class":"st-grid" }, [
      field("Name", nameIn, "full"),
      field("Address", bindText(cl, "address", { multiline:true, rows:3 }, up), "full"),
      field("GSTIN (if registered)", bindText(cl, "gstin", { maxlength:15, style:"text-transform:uppercase" }, function () {
        cl.gstin = cl.gstin.toUpperCase();
        if (/^\d\d/.test(cl.gstin) && stateName(cl.gstin.slice(0, 2))) {
          cl.state = cl.gstin.slice(0, 2); if (!inv.placeTouched) inv.place = cl.state;
          setSelect("Customer state", cl.state); if (!inv.placeTouched) setSelect("Place of supply", inv.place);
        }
        up();
      })),
      field("Phone", bindText(cl, "phone", { type:"tel" }, up)),
      field("Customer state", stateSelect(cl, "state", function () { if (!inv.placeTouched) inv.place = cl.state; saveInv(); open("invoice"); })),
      field("Place of supply", stateSelect(inv, "place", function () { inv.placeTouched = true; up(); }, "Same as customer"))
    ]));

    f.appendChild(el("h3", { text:"Items" }));
    var list = el("div", { "class":"st-items" });
    inv.items.forEach(function (it, i) {
      var tot = el("div", { "class":"line-total" });
      function upd() { var t = num(it.qty) * num(it.rate); tot.textContent = "Taxable ₹ " + money(t) + "  ·  with GST ₹ " + money(t * (1 + num(it.gst) / 100)); up(); }
      // Any rate can be typed; the usual rates are offered as suggestions, so a
      // change in GST rates never needs a new version of the site.
      if (!document.getElementById("stGstRates")) {
        var dl = el("datalist", { id:"stGstRates" }); GST_RATES.forEach(function (r) { dl.appendChild(el("option", { value:r })); });
        document.body.appendChild(dl);
      }
      var g = el("input", { type:"number", min:"0", max:"100", step:"0.01", inputmode:"decimal", list:"stGstRates", title:"GST rate in %. Pick a common rate or type any rate." });
      g.value = String(it.gst); g.addEventListener("input", function () { var v = num(g.value); if (v < 0 || v > 100) return; it.gst = v; gstNote.textContent = ""; upd(); });
      // a rate the user sets by hand is remembered for this HSN code next time
      g.addEventListener("change", function () { if (hsnKey(it.hsn).length >= 4) learnHsnRate(it.hsn, num(g.value)); });
      var gstNote = el("div", { "class":"st-hint", style:"grid-column:1/-1;margin:0" });
      var hsnIn = bindText(it, "hsn", { inputmode:"numeric" }, function () {
        var sg = suggestGst(it.hsn);
        if (sg) { it.gst = num(sg.rate); g.value = String(it.gst); gstNote.textContent = "GST " + it.gst + "%: " + sg.why + "."; }
        else gstNote.textContent = "";
        upd();
      });
      var row = el("div", { "class":"st-item" }, [
        inv.items.length > 1 ? el("button", { "class":"x", type:"button", title:"Remove item", text:"✕", onclick:function () { inv.items.splice(i, 1); saveInv(); open("invoice"); } }) : null,
        field("Description", bindText(it, "desc", { placeholder:"Quartz grit, 25 kg bag", list:"stProducts", autocomplete:"off" }, function () {
          var hit = products.filter(function (p) { return p.desc === it.desc; })[0];
          if (hit && !it.rate) { it.hsn = hit.hsn || it.hsn; it.unit = hit.unit || it.unit; it.rate = hit.rate || it.rate; it.gst = hit.gst != null ? hit.gst : it.gst; saveInv(); open("invoice"); return; }
          upd();
        }), "desc"),
        field("HSN/SAC", hsnIn),
        field("Qty", bindText(it, "qty", { type:"number", min:0, step:"any" }, upd)),
        field("Unit", bindText(it, "unit", { placeholder:"Nos" }, upd)),
        field("Rate (₹)", bindText(it, "rate", { type:"number", min:0, step:"any" }, upd)),
        field("GST %", g), gstNote, tot
      ]);
      var t0 = num(it.qty) * num(it.rate); tot.textContent = "Taxable ₹ " + money(t0) + "  ·  with GST ₹ " + money(t0 * (1 + num(it.gst) / 100));
      list.appendChild(row);
    });
    f.appendChild(list);
    f.appendChild(el("div", { style:"margin-top:10px" }, [el("button", { "class":"st-btn", type:"button", text:"+ Add item", onclick:function () {
      var last = inv.items[inv.items.length - 1] || {};
      inv.items.push({ desc:"", hsn:"", qty:1, unit:last.unit || "Nos", rate:0, gst:last.gst == null ? 18 : last.gst }); saveInv(); open("invoice");
      setTimeout(function () { var d = document.querySelectorAll(".st-item .desc input"); if (d.length) d[d.length - 1].focus(); }, 30);
    } })]));
    f.appendChild(el("div", { "class":"st-grid", style:"margin-top:12px" }, [field("Discount (₹, before GST)", bindText(inv, "discount", { type:"number", min:0, step:"any" }, up))]));
    var tb = el("div", { "class":"st-totals", id:"stTotals" }); f.appendChild(tb);

    f.appendChild(el("h3", { text:"Notes and terms" }));
    f.appendChild(el("div", { "class":"st-grid" }, [
      field("Notes (optional)", bindText(inv, "notes", { multiline:true, rows:2 }, up), "full"),
      field("Terms & conditions", bindText(inv, "terms", { multiline:true, rows:3 }, up), "full")
    ]));
    f.appendChild(el("h3", { text:"Layout" }));
    var fs = el("div", { "class":"st-seg" });
    [["modern", "Modern"], ["classic", "Classic grid"], ["compact", "Compact"]].forEach(function (m) {
      fs.appendChild(el("button", { type:"button", "class":inv.format === m[0] ? "on" : "", text:m[1], onclick:function () { inv.format = m[0]; saveInv(); open("invoice"); } }));
    });
    f.appendChild(fs);
    f.appendChild(el("p", { "class":"st-hint", html:"The header comes from your letterhead (<b>" + (profile.design === "custom" ? "your uploaded letterhead" : (DESIGNS.filter(function (d) { return d.id === profile.design; })[0] || DESIGNS[1]).name) + "</b>). Change it in the Letterhead tab." }));
    f.appendChild(check("Show bank details", inv, "showBank", up));
    f.appendChild(check("Add a UPI QR code for the total", inv, "showUpi", up));
    f.appendChild(check("Add my signature", inv, "showSign", up));
    f.appendChild(check("Add the company stamp", inv, "showStamp", up));
    if (inv.showUpi && !profile.upi) f.appendChild(el("p", { "class":"st-hint", text:"Add your UPI ID in Company profile to show the QR code." }));
    f.appendChild(el("div", { style:"margin-top:14px" }, [el("button", { "class":"st-btn small", type:"button", text:"Start a new document", onclick:function () {
      var keep = { format:inv.format, showBank:inv.showBank, showUpi:inv.showUpi, showSign:inv.showSign, showStamp:inv.showStamp };
      inv = Object.assign(newInvoice(inv.type), keep); saveInv(); open("invoice");
    } })]));
    setTimeout(function () { fillClientList(); totalsBox(); }, 0);
    return f;
  }
  function setSelect(label, value) {
    Array.prototype.forEach.call(document.querySelectorAll("#stForm .st-f"), function (f) {
      if (f.firstChild && f.firstChild.nodeValue === label) { var sel = f.querySelector("select"); if (sel) sel.value = value; }
    });
  }
  function totalsBox() {
    var tb = $("stTotals"); if (!tb) return;
    var c = calc(); tb.textContent = "";
    function row(a, b, cls) { tb.appendChild(el("div", { "class":cls || "" }, [el("span", { text:a }), el("span", { text:b })])); }
    row("Taxable value", "₹ " + money(c.sub - c.disc));
    row(c.intra ? "CGST + SGST" : "IGST", "₹ " + money(c.taxTotal));
    if (Math.abs(c.round) >= 0.005) row("Round off", "₹ " + money(c.round));
    row("Total", "₹ " + money(c.total), "grand");
  }

  // The verification code stays on screen until closed: the customer needs it
  // to open the QR, and a message that fades away is too easy to miss.
  function showCode(number, code) {
    var old = document.getElementById("stCodeScrim"); if (old) old.remove();
    var msg = "Verification code for invoice " + number + ": " + code + "\nScan the QR on the invoice and enter this code to check it is genuine.";
    var copyBtn = el("button", { "class":"st-btn", type:"button", text:"Copy code" });
    copyBtn.addEventListener("click", function () {
      (navigator.clipboard ? navigator.clipboard.writeText(code) : Promise.reject()).then(function () { copyBtn.textContent = "Copied"; }, function () { window.prompt("Verification code", code); });
    });
    var scrim = el("div", { "class":"scrim", id:"stCodeScrim" }, [
      el("div", { "class":"modal", role:"dialog", "aria-modal":"true", "aria-labelledby":"stCodeTitle" }, [
        el("h2", { id:"stCodeTitle", text:number + " saved" }),
        el("p", { text:"Send this verification code to your customer. They need it to open the QR on the invoice. You can find it again any time under Saved documents." }),
        el("div", { text:code, style:"font:700 30px/1.2 var(--font-display);letter-spacing:4px;text-align:center;padding:14px;border:1.5px dashed var(--line);border-radius:10px;margin:4px 0 6px;user-select:all" }),
        el("div", { "class":"modal-ops" }, [
          el("a", { "class":"st-btn", href:"https://wa.me/?text=" + encodeURIComponent(msg), target:"_blank", rel:"noopener", text:"Send on WhatsApp", style:"text-decoration:none" }),
          copyBtn,
          el("button", { "class":"st-btn primary", type:"button", text:"Done", onclick:function () { scrim.remove(); } })
        ])
      ])
    ]);
    scrim.addEventListener("click", function (e) { if (e.target === scrim) scrim.remove(); });
    document.addEventListener("keydown", function esc(e) { if (e.key === "Escape") { scrim.remove(); document.removeEventListener("keydown", esc); } });
    document.body.appendChild(scrim);
  }

  function shell() {
    var root = $("studio"); root.textContent = "";
    var mark = '<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><path d="M8 3h11l7 7v17a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="var(--ink)"/><path d="M19 3v5a2 2 0 0 0 2 2h5" fill="var(--hl)"/><path d="M10.5 21.5l3.4-.8 7.7-7.7a1.6 1.6 0 0 0-2.3-2.3l-7.7 7.7z" fill="var(--hl)"/><path d="M10 25h12" stroke="var(--hl)" stroke-width="1.8" stroke-linecap="round"/></svg>';
    var tabs = el("nav", { "class":"st-tabs", "aria-label":"Create" });
    [["invoice", 'Invoice<span class="long"> &amp; quotation</span>'], ["loads", '<span class="long">Load papers</span><span class="short">Loads</span>'], ["letterhead", "Letterhead"], ["profile", '<span class="long">Company profile</span><span class="short">Profile</span>']].forEach(function (t) {
      tabs.appendChild(el("button", { type:"button", "class":"st-tab", "data-tab":t[0], html:t[1], onclick:function () { open(t[0]); } }));
    });
    root.appendChild(el("header", { "class":"st-bar" }, [
      el("button", { "class":"home-btn", type:"button", title:"Back to the home page", "aria-label":"Back to the home page",
        html:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg><span>Home</span>', onclick:function () { window.PW.home(); } }),
      el("button", { "class":"brand", type:"button", html:mark + '<span class="name">PDF Workbench</span>', onclick:function () { window.PW.home(); } }),
      tabs, el("div", { "class":"sp" }),
      el("div", { id:"stAccount", style:"display:flex;align-items:center" }),
      el("button", { "class":"st-btn small st-editpdf", type:"button", text:"Edit a PDF", onclick:function () { window.PW.home(); setTimeout(function () { var b = document.getElementById("btnUpload"); if (b) b.click(); }, 50); } })
    ]));
    root.appendChild(el("div", { "class":"st-shell" }, [
      el("aside", { "class":"st-form", id:"stForm" }),
      el("main", { "class":"st-preview", id:"stPreview" }, [
        el("div", { "class":"st-pages", id:"stPages" }),
        el("div", { "class":"st-actions" }, [
          el("div", { style:"flex-basis:100%" }, [el("div", { "class":"st-status", id:"stStatus" })]),
          // phones: the preview sits below a long form, so one tap jumps between them
          el("button", { "class":"st-btn st-phone-only", type:"button", id:"stJump", text:"Preview", onclick:function () {
            var pages = $("stPages"), r = pages.getBoundingClientRect(), atPreview = r.top < window.innerHeight * 0.5;
            (atPreview ? $("stForm") : pages).scrollIntoView({ behavior:"smooth", block:"start" });
            this.textContent = atPreview ? "Preview" : "Back to form";
          } }),
          el("button", { "class":"st-btn", type:"button", text:"Open in editor", title:"Add text, move things or annotate before saving", onclick:openInEditor }),
          el("button", { "class":"st-btn", type:"button", id:"stSaveAs", text:"Save as…", title:"Choose the folder and file name", hidden:!(window.PW && window.PW.pickSaveTarget), onclick:download }),
          el("button", { "class":"st-btn primary", type:"button", id:"stDownload", text:"Download PDF", onclick:function () { download(true); } })
        ])
      ])
    ]));
    window.addEventListener("resize", debounce(function () { if (!$("studio").hidden && lastBytes) renderPreview(lastBytes, $("stPages"), previewWidth()).then(drawSel); }, 200));
    startCloud($("stAccount"));
    enableLogoDrag($("stPages"));
  }
  // ---- letter pieces: move, select, copy, paste, delete ----
  var selKey = null, clip = null;
  function r1(v) { return Math.round(v * 10) / 10; }
  function pieceOffset(key) {
    if (key === "stamp") return { dx:+letter.stampDX || 0, dy:+letter.stampDY || 0 };
    if (key.indexOf("copy:") === 0) { var c = findCopy(key); return c ? { dx:+c.dx || 0, dy:+c.dy || 0 } : { dx:0, dy:0 }; }
    var o = (letter.pos || {})[key] || {}; return { dx:+o.dx || 0, dy:+o.dy || 0 };
  }
  function findCopy(key) { var id = key.slice(5); return (letter.copies || []).filter(function (c) { return String(c.id) === id; })[0] || null; }
  function movePiece(key, dx, dy, now) {
    if (key === "stamp") { letter.stampDX = r1((+letter.stampDX || 0) + dx); letter.stampDY = r1((+letter.stampDY || 0) + dy); }
    else if (key.indexOf("copy:") === 0) { var c = findCopy(key); if (!c) return; c.dx = r1((+c.dx || 0) + dx); c.dy = r1((+c.dy || 0) + dy); }
    else { letter.pos = letter.pos || {}; var o = letter.pos[key] = letter.pos[key] || { dx:0, dy:0 }; o.dx = r1((+o.dx || 0) + dx); o.dy = r1((+o.dy || 0) + dy); }
    saveLetter(); if (now) generate(); else nudgeRefresh();
  }
  var nudgeRefresh = debounce(function () { generate(); }, 90);
  function drawSel() {
    var pages = $("stPages"); if (!pages) return;
    var old = pages.querySelector(".st-sel"); if (old) old.remove();
    Array.prototype.forEach.call(document.querySelectorAll(".st-logoghost.keep"), function (g) { g.remove(); });
    if (!selKey || tab !== "letterhead" || lhMode !== "letter") return;
    var L = lastRects[selKey];
    if (!L || !L.part) { selKey = null; return; }
    var cv = pages.querySelectorAll("canvas")[L.pg]; if (!cv) return;
    var pr = pages.getBoundingClientRect(), cr = cv.getBoundingClientRect(), k = cr.width / A4[0];
    if (getComputedStyle(pages).position === "static") pages.style.position = "relative";
    pages.appendChild(el("div", { "class":"st-sel", style:"position:absolute;pointer-events:none;border:2px dashed var(--accent,#0f7b5f);border-radius:3px;" +
      "left:" + (cr.left - pr.left + L.x * k - 3) + "px;top:" + (cr.top - pr.top + L.y * k - 3) + "px;width:" + (L.w * k + 6) + "px;height:" + (L.h * k + 6) + "px" }));
  }
  document.addEventListener("keydown", function (e) {
    if (!selKey || tab !== "letterhead" || lhMode !== "letter") return;
    var st = $("studio"); if (!st || st.hidden) return;
    var t = e.target, tg = t && t.tagName;
    if (tg === "INPUT" || tg === "TEXTAREA" || tg === "SELECT" || (t && t.isContentEditable)) return;
    var mod = e.ctrlKey || e.metaKey, key = (e.key || "").toLowerCase();
    if (mod && key === "c") { e.preventDefault(); clip = selKey.indexOf("copy:") === 0 ? (findCopy(selKey) || {}).of : selKey; status("Copied. Press Ctrl+V to paste."); return; }
    if (mod && key === "v" && clip) {
      e.preventDefault();
      var base = pieceOffset(selKey && (selKey.indexOf("copy:") === 0 ? (findCopy(selKey) || {}).of === clip : selKey === clip) ? selKey : clip);
      var id = Date.now().toString(36) + Math.floor(Math.random() * 1000);
      (letter.copies = letter.copies || []).push({ id:id, of:clip, dx:r1(base.dx + 18), dy:r1(base.dy + 18) });
      selKey = "copy:" + id; saveLetter(); refresh(); return;
    }
    if ((key === "delete" || key === "backspace") && selKey.indexOf("copy:") === 0) {
      e.preventDefault();
      var cid = selKey.slice(5);
      letter.copies = (letter.copies || []).filter(function (c) { return String(c.id) !== cid; });
      selKey = null; saveLetter(); refresh(); return;
    }
    if (key === "escape") { selKey = null; drawSel(); return; }
    var step = e.shiftKey ? 10 : 1;
    var arrows = { arrowleft:[-step, 0], arrowright:[step, 0], arrowup:[0, -step], arrowdown:[0, step] };
    if (arrows[key]) { e.preventDefault(); movePiece(selKey, arrows[key][0], arrows[key][1]); }
  });
  // drag the logo or the company name on the first page of the preview to move them
  function enableLogoDrag(pages) {
    // letter pieces (signatures, names, stamp and their copies) can be on any page; logo, name and address
    // belong to the business profile and sit on the first page
    function hit(e) {
      var cvs = pages.querySelectorAll("canvas");
      if (!cvs.length || (tab === "letterhead" && lhMode === "apply")) return null;
      var pgIdx = Array.prototype.indexOf.call(cvs, e.target);
      if (pgIdx < 0) return null;
      var cv = cvs[pgIdx], canProfile = !(cloud() && !window.PWCloud.can("admin"));
      var r = cv.getBoundingClientRect(), k = r.width / A4[0];
      var x = (e.clientX - r.left) / k, y = (e.clientY - r.top) / k;
      function inside(L) { return L && x >= L.x - 4 && x <= L.x + L.w + 4 && y >= L.y - 4 && y <= L.y + L.h + 4; }
      if (tab === "letterhead" && lhMode === "letter") {
        for (var j = letterParts.length - 1; j >= 0; j--) {      // last drawn is on top
          var P = lastRects[letterParts[j]];
          if (P && P.pg === pgIdx && inside(P)) return { cv:cv, r:r, k:k, what:letterParts[j], L:P };
        }
      }
      if (pgIdx !== 0 || !canProfile) return null;
      var cands = [["logo", lastRects.logo], ["name", lastRects.name], ["addr", lastRects.addr]];
      for (var i = 0; i < cands.length; i++) if (inside(cands[i][1])) return { cv:cv, r:r, k:k, what:cands[i][0], L:cands[i][1] };
      return null;
    }
    var drag = null;
    pages.addEventListener("pointermove", function (e) {
      if (drag) { drag.ghost.style.transform = "translate(" + (e.clientX - drag.x0) + "px," + (e.clientY - drag.y0) + "px)"; return; }
      var cv = pages.querySelector("canvas"), h = hit(e);
      if (cv) { cv.style.cursor = h ? "move" : ""; cv.title = h ? (({ logo:"Drag to move the logo", name:"Drag to move the company name", addr:"Drag to move the address" })[h.what] ||
          "Drag to move. Ctrl+C then Ctrl+V makes a copy.") : ""; }
    });
    pages.addEventListener("pointerdown", function (e) {
      var h = hit(e);
      if (!h || !lastRects[h.what] || !lastRects[h.what].part) { if (selKey) { selKey = null; drawSel(); } }
      if (!h) return;
      e.preventDefault();
      if (lastRects[h.what] && lastRects[h.what].part) { selKey = h.what; drawSel(); }
      var L = h.L, ghost = el("div", { "class":"st-logoghost" });
      try {   // a picture of the piece itself, so it follows the pointer
        var sc = h.cv.width / h.r.width, snap = document.createElement("canvas");
        snap.width = Math.max(1, Math.round((L.w * h.k + 4) * sc)); snap.height = Math.max(1, Math.round((L.h * h.k + 4) * sc));
        snap.getContext("2d").drawImage(h.cv, (L.x * h.k - 2) * sc, (L.y * h.k - 2) * sc, snap.width, snap.height, 0, 0, snap.width, snap.height);
        snap.style.cssText = "width:100%;height:100%;display:block;opacity:.9";
        ghost.appendChild(snap);
      } catch (er) {}
      ghost.style.cssText = "position:fixed;border:2px dashed var(--accent);background:rgba(15,123,95,.08);pointer-events:none;z-index:50;border-radius:3px;" +
        "left:" + (h.r.left + L.x * h.k - 2) + "px;top:" + (h.r.top + L.y * h.k - 2) + "px;width:" + (L.w * h.k + 4) + "px;height:" + (L.h * h.k + 4) + "px";
      document.body.appendChild(ghost);
      drag = { x0:e.clientX, y0:e.clientY, k:h.k, ghost:ghost, id:e.pointerId, what:h.what };
      try { pages.setPointerCapture(e.pointerId); } catch (er) {}
    });
    function end(e, cancel) {
      if (!drag) return;
      var d = drag; drag = null;
      try { pages.releasePointerCapture(d.id); } catch (er) {}
      var dx = (e.clientX - d.x0) / d.k, dy = (e.clientY - d.y0) / d.k;
      if (cancel || (Math.abs(dx) < 1 && Math.abs(dy) < 1)) { d.ghost.remove(); return; }
      // leave the picture where it was dropped until the redrawn preview replaces it
      d.ghost.classList.add("keep"); setTimeout(function () { d.ghost.remove(); }, 4000);
      if (lastRects[d.what] && lastRects[d.what].part) { movePiece(d.what, dx, dy, true); return; }
      var kx = d.what + "DX", ky = d.what + "DY";
      profile[kx] = Math.round(((+profile[kx] || 0) + dx) * 10) / 10;
      profile[ky] = Math.round(((+profile[ky] || 0) + dy) * 10) / 10;
      saveProfile(); generate();
    }
    pages.addEventListener("pointerup", function (e) { end(e); });
    pages.addEventListener("pointercancel", function (e) { end(e, true); });
  }

  var built = false;
  function open(which) {
    if (!built) { shell(); built = true; }
    if (which === "letter") { which = "letterhead"; lhMode = "letter"; }
    if ((which === "docs" || which === "team") && !cloud()) which = "invoice";
    tab = which || tab || "invoice";
    var isPanel = tab === "docs" || tab === "team";
    document.querySelector(".st-shell").classList.toggle("pwc-wide", isPanel);
    if (isPanel) {
      Array.prototype.forEach.call(document.querySelectorAll(".st-tab"), function (b) { b.classList.remove("on"); });
      var pf = $("stForm"); pf.textContent = ""; pf.appendChild(panel(tab)); pf.scrollTop = 0;
      return;
    }
    if (window.PW && window.PW.studioTab) window.PW.studioTab(tab === "letterhead" && lhMode === "letter" ? "letter" : tab);
    Array.prototype.forEach.call(document.querySelectorAll(".st-tab"), function (b) { b.classList.toggle("on", b.dataset.tab === tab); });
    var form = $("stForm"), scroll = form.scrollTop; form.textContent = "";
    if (tab === "loads") {
      var lbox = el("div");
      form.appendChild(lbox);
      loadLoads().then(function () {
        var C = cloud();
        window.PWLoads.mount(lbox, { onChange:regenLoads, invoices:C ? {
          list:function () { return C.listDocs().then(function (r) { return r.rows.filter(function (x) { return x.type === "invoice" && x.status !== "cancelled"; }); }); },
          file:invoiceBytes
        } : null });
      })["catch"](function (e) { status(e.message || String(e), true); });
    } else form.appendChild(tab === "profile" ? profileForm() : tab === "letterhead" ? letterheadForm() : invoiceForm());
    form.scrollTop = scroll;
    $("stDownload").textContent = tab === "invoice" ? "Download " + { invoice:"invoice", quotation:"quotation", proforma:"proforma" }[inv.type] : tab === "loads" ? "Download packet" : "Download PDF";
    loadLibs().then(generate)["catch"](function (e) { status(e.message || String(e), true); });
  }

  window.PWStudio = { open:open, _calc:calc, _inWords:inWords, _money:money, _logoRect:function () { return lastLogoRect; }, _nameRect:function () { return lastRects.name; }, _rects:function () { return lastRects; } };
})();
