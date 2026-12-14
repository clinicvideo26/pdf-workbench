/* PDF Workbench: load packets.
   Every load's papers (invoice, e-way bill, both weighbridge slips, LR, lorry
   photos, debit note, insurance) kept together and turned into one PDF.
   Papers arrive over days, so they wait in this browser's storage (IndexedDB)
   on this computer. Nothing is uploaded.
   studio.js mounts the form (PWLoads.mount) and asks for the packet's bytes
   (PWLoads.build) whenever the preview needs updating. */
(function () {
  "use strict";

  var KINDS = [
    { id:"invoice",   label:"Invoice",                    hint:"The tax invoice for this load." },
    { id:"ewaybill",  label:"E-way bill",                 hint:"From the e-way bill portal." },
    { id:"wb_load",   label:"Weighbridge slip: loading",  hint:"Weight when the lorry was loaded." },
    { id:"wb_recv",   label:"Weighbridge slip: receiving", hint:"Weight at the receiving company." },
    { id:"lr",        label:"LR / bilty",                 hint:"The transporter's lorry receipt." },
    { id:"photos",    label:"Lorry photos",               hint:"Photos of the loaded lorry. Add as many as you need.", many:true },
    { id:"debit",     label:"Debit note",                 hint:"Raised later if there is a shortage or difference." },
    { id:"insurance", label:"Insurance certificate",      hint:"Transit insurance for this load." },
    { id:"other",     label:"Other papers",               hint:"Anything else for this load. Not counted in the checklist.", many:true, extra:true }
  ];
  var CHECK = KINDS.filter(function (k) { return !k.extra; });
  var IMG_MAX = 1800;          // longest side of a photo in the packet, in pixels
  var DB_NAME = "pw-loads";

  // ---------- storage ----------
  var dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise(function (ok, bad) {
      var rq = indexedDB.open(DB_NAME, 1);
      rq.onupgradeneeded = function () {
        var d = rq.result;
        if (!d.objectStoreNames.contains("loads")) d.createObjectStore("loads", { keyPath:"id" });
        if (!d.objectStoreNames.contains("files")) d.createObjectStore("files", { keyPath:"id" }).createIndex("loadId", "loadId");
      };
      rq.onsuccess = function () { ok(rq.result); };
      rq.onerror = function () { dbp = null; bad(rq.error || new Error("This browser can't store load papers (storage is blocked, or this is a private window).")); };
    });
    return dbp;
  }
  function tx(stores, mode, fn) {
    return db().then(function (d) {
      return new Promise(function (ok, bad) {
        var t = d.transaction(stores, mode), out;
        t.oncomplete = function () { ok(out); };
        t.onerror = t.onabort = function () { bad(t.error || new Error("Could not save. The browser's storage may be full.")); };
        out = fn(t);
      });
    });
  }
  function reqP(rq) { return new Promise(function (ok, bad) { rq.onsuccess = function () { ok(rq.result); }; rq.onerror = function () { bad(rq.error); }; }); }
  function allLoads() {
    return db().then(function (d) { return reqP(d.transaction("loads").objectStore("loads").getAll()); })
      .then(function (r) { return r.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); }); });
  }
  function filesOf(loadId) {
    return db().then(function (d) { return reqP(d.transaction("files").objectStore("files").index("loadId").getAll(loadId)); })
      .then(function (r) { return r.sort(function (a, b) { return a.order - b.order; }); });
  }
  function putLoad(L) { L.updatedAt = Date.now(); return tx(["loads"], "readwrite", function (t) { t.objectStore("loads").put(L); }); }
  function putFile(f) { return tx(["files"], "readwrite", function (t) { t.objectStore("files").put(f); }); }
  function delFile(id) { return tx(["files"], "readwrite", function (t) { t.objectStore("files")["delete"](id); }); }
  function delLoad(L, files) {
    return tx(["loads", "files"], "readwrite", function (t) {
      t.objectStore("loads")["delete"](L.id);
      files.forEach(function (f) { t.objectStore("files")["delete"](f.id); });
    });
  }
  function uid() { var a = new Uint8Array(8); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (x) { return ("0" + x.toString(16)).slice(-2); }).join(""); }

  // ---------- small DOM helper ----------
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
  function field(label, input, full) { return el("label", { "class":"st-f" + (full ? " full" : "") }, [label, input]); }
  function today() { var d = new Date(); return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2); }
  function niceDate(s) {
    if (!s) return "";
    var d = new Date(s + "T00:00:00");
    return isNaN(d) ? s : d.toLocaleDateString("en-IN", { day:"numeric", month:"short", year:"numeric" });
  }
  function ago(ms) {
    var m = Math.round((Date.now() - ms) / 60000);
    if (m < 1) return "just now"; if (m < 60) return m + " min ago";
    var h = Math.round(m / 60); if (h < 24) return h + " h ago";
    var d = Math.round(h / 24); return d === 1 ? "yesterday" : d + " days ago";
  }
  function size(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB"; }

  // ---------- state ----------
  var host = null, onChange = function () {}, cur = null, curFiles = [], filter = "", invHook = null;

  function progress(L, files) {
    var have = {}, done = 0, missing = [];
    files.forEach(function (f) { have[f.kind] = true; });
    CHECK.forEach(function (k) {
      if (have[k.id] || (L.na && L.na[k.id])) done++; else missing.push(k.label);
    });
    return { done:done, total:CHECK.length, missing:missing };
  }

  // ---------- views ----------
  function mount(into, hooks) {
    host = into; onChange = (hooks && hooks.onChange) || onChange; invHook = (hooks && hooks.invoices) || null;
    if (cur) showLoad(cur.id); else showList();
  }

  function showList() {
    cur = null; curFiles = [];
    host.textContent = "";
    host.appendChild(el("h2", { text:"Load papers" }));
    host.appendChild(el("p", { "class":"lede", text:"Keep every load's invoice, e-way bill, weighbridge slips, LR, lorry photos, debit note and insurance together, then download them as one PDF. Papers wait in this browser on this computer until the load is complete; nothing is uploaded. Clearing the browser's data removes them, so download each packet when it's done." }));
    var search = el("input", { type:"search", placeholder:"Search load, customer, invoice or lorry number", value:filter, "aria-label":"Search loads" });
    host.appendChild(el("div", { style:"display:flex;gap:8px;margin:0 0 8px;flex-wrap:wrap" }, [
      invHook ? el("button", { "class":"st-btn primary", type:"button", text:"Start from an invoice", onclick:function () { pickInvoice(null); } }) : null,
      el("button", { "class":invHook ? "st-btn" : "st-btn primary", type:"button", text:"+ New load", onclick:newLoad })
    ]));
    if (!invHook) host.appendChild(el("p", { "class":"st-hint", style:"margin:0 0 10px", text:"Sign in on the Invoice page to start a load straight from one of your saved invoices, with its number, customer and PDF filled in for you." }));
    host.appendChild(el("label", { "class":"st-f", style:"margin:0 0 12px" }, [search]));
    var list = el("div", { style:"display:flex;flex-direction:column;gap:8px" });
    host.appendChild(list);
    function draw(loads, counts) {
      list.textContent = "";
      var q = filter.trim().toLowerCase();
      var shown = loads.filter(function (L) {
        return !q || [L.loadNo, L.customer, L.invoiceNo, L.vehicle].join(" ").toLowerCase().indexOf(q) >= 0;
      });
      if (!loads.length) { list.appendChild(el("p", { "class":"st-hint", text:"No loads yet. Start one when a lorry is loaded, and add each paper as it comes in." })); return; }
      if (!shown.length) { list.appendChild(el("p", { "class":"st-hint", text:"No load matches \"" + filter + "\"." })); return; }
      shown.forEach(function (L) {
        var p = counts[L.id], complete = p.done === p.total;
        list.appendChild(el("button", { type:"button", "class":"st-item", style:"display:block;text-align:left;cursor:pointer;font:inherit;color:inherit", onclick:function () { showLoad(L.id); } }, [
          el("div", { style:"display:flex;justify-content:space-between;gap:8px;align-items:baseline" }, [
            el("b", { text:"Load " + (L.loadNo || "(no number)") + (L.customer ? " · " + L.customer : "") }),
            el("span", { text:complete ? "Complete" : p.done + " of " + p.total + " papers", style:"font-size:12.5px;font-weight:700;white-space:nowrap;color:" + (complete ? "var(--accent)" : "var(--ink-soft)") })
          ]),
          el("div", { "class":"st-hint", style:"margin-top:3px", text:[L.invoiceNo ? "Invoice " + L.invoiceNo : "", L.vehicle, niceDate(L.date), "updated " + ago(L.updatedAt || Date.now())].filter(Boolean).join(" · ") }),
          complete ? null : el("div", { "class":"st-hint", style:"margin-top:2px", text:"Missing: " + p.missing.join(", ") })
        ]));
      });
    }
    search.addEventListener("input", function () { filter = search.value; refresh(); });
    function refresh() {
      allLoads().then(function (loads) {
        return Promise.all(loads.map(function (L) { return filesOf(L.id); })).then(function (fs) {
          var counts = {}; loads.forEach(function (L, i) { counts[L.id] = progress(L, fs[i]); });
          draw(loads, counts);
        });
      })["catch"](function (e) { list.textContent = ""; list.appendChild(el("p", { "class":"st-hint", style:"color:var(--danger)", text:e.message || String(e) })); });
    }
    refresh();
    onChange();
  }

  // choose one of the company's saved invoices (newest first) for a new or the open load
  function pickInvoice(L) {
    var box = el("div", { "class":"st-item", style:"display:block;margin:0 0 12px" }, [el("p", { "class":"st-hint", style:"margin:0", text:"Loading your saved invoices…" })]);
    var anchor = L ? host.querySelector("h3") : host.querySelector(".st-f");
    host.insertBefore(box, anchor);
    invHook.list().then(function (rows) {
      return allLoads().then(function (loads) {
        var used = {}; loads.forEach(function (x) { if (x.invoiceNo) used[x.invoiceNo] = x.loadNo || true; });
        box.textContent = "";
        box.appendChild(el("div", { style:"display:flex;justify-content:space-between;align-items:center;margin-bottom:6px" }, [
          el("b", { text:"Pick the invoice for this load" }),
          el("button", { "class":"st-btn small", type:"button", text:"Close", onclick:function () { box.remove(); } })
        ]));
        if (!rows.length) { box.appendChild(el("p", { "class":"st-hint", text:"No saved invoices yet. Download an invoice on the Invoice page first." })); return; }
        rows.forEach(function (r) {
          var taken = used[r.number] && (!L || L.invoiceNo !== r.number);
          box.appendChild(el("button", { type:"button", "class":"st-btn", style:"display:flex;width:100%;justify-content:space-between;margin-top:6px;text-align:left",
            onclick:function () {
              box.textContent = ""; box.appendChild(el("p", { "class":"st-hint", style:"margin:0", text:"Attaching " + r.number + "…" }));
              invHook.file(r).then(function (bytes) { return fromInvoice(r, bytes, "invoice-" + r.number.replace(/[^\w-]+/g, "-") + ".pdf", L); })
                ["catch"](function (e) { box.textContent = ""; box.appendChild(el("p", { "class":"st-hint", style:"color:var(--danger)", text:"Couldn't attach it: " + (e.message || e) })); });
            } }, [
            el("span", { text:r.number + (r.buyer ? " · " + r.buyer : "") }),
            el("span", { "class":"st-hint", style:"margin:0;white-space:nowrap", text:taken ? "already in load " + used[r.number] : "₹" + Number(r.total || 0).toLocaleString("en-IN") + " · " + niceDate(r.date) })
          ]));
        });
      });
    })["catch"](function (e) { box.textContent = ""; box.appendChild(el("p", { "class":"st-hint", style:"color:var(--danger)", text:e.message || String(e) })); });
  }

  // a load for this invoice: the open one, or the load that already has this
  // invoice number, or a new one. The invoice PDF goes in the Invoice slot.
  function fromInvoice(row, bytes, name, into) {
    return allLoads().then(function (loads) {
      var L = into || loads.filter(function (x) { return x.invoiceNo === row.number; })[0];
      if (!L) {
        var max = 0;
        loads.forEach(function (x) { var n = parseInt(String(x.loadNo || "").replace(/\D/g, ""), 10); if (n > max) max = n; });
        L = { id:uid(), loadNo:String(max + 1), date:row.date || today(), customer:"", invoiceNo:"", vehicle:"", notes:"", na:{}, createdAt:Date.now() };
      }
      L.invoiceNo = row.number;
      if (!L.customer) L.customer = row.buyer || "";
      if (!L.na) L.na = {};
      delete L.na.invoice;
      var buf = bytes.buffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes;
      return filesOf(L.id).then(function (old) {
        return tx(["files", "loads"], "readwrite", function (t) {
          var st = t.objectStore("files");
          old.filter(function (f) { return f.kind === "invoice"; }).forEach(function (f) { st["delete"](f.id); });
          st.put({ id:uid(), loadId:L.id, kind:"invoice", order:1, addedAt:Date.now(), data:buf, type:"application/pdf", name:name, size:buf.byteLength, fromInvoice:row.number });
          L.updatedAt = Date.now();
          t.objectStore("loads").put(L);
        });
      }).then(function () { cur = L; if (host) showLoad(L.id); return L; });
    });
  }

  function newLoad() {
    allLoads().then(function (loads) {
      // next number after the highest plain number used so far
      var max = 0;
      loads.forEach(function (L) { var n = parseInt(String(L.loadNo || "").replace(/\D/g, ""), 10); if (n > max) max = n; });
      var L = { id:uid(), loadNo:String(max + 1), date:today(), customer:"", invoiceNo:"", vehicle:"", notes:"", na:{}, createdAt:Date.now() };
      return putLoad(L).then(function () { showLoad(L.id); });
    })["catch"](function (e) { alert(e.message || e); });
  }

  function showLoad(id) {
    Promise.all([allLoads(), filesOf(id)]).then(function (r) {
      var L = r[0].filter(function (x) { return x.id === id; })[0];
      if (!L) { showList(); return; }
      cur = L; curFiles = r[1];
      if (!cur.na) cur.na = {};
      drawLoad();
      onChange();
    });
  }

  var saveTimer = null;
  function touch() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { putLoad(cur); onChange(); }, 500);
  }

  function drawLoad() {
    var L = cur;
    host.textContent = "";
    host.appendChild(el("button", { "class":"st-btn small", type:"button", text:"← All loads", onclick:showList, style:"margin-bottom:12px" }));
    host.appendChild(el("h2", { text:"Load " + (L.loadNo || "") }));
    var p = progress(L, curFiles);
    host.appendChild(el("p", { "class":"lede", text:p.done === p.total ? "All papers are in. Download the packet below." : p.done + " of " + p.total + " papers in. Missing: " + p.missing.join(", ") + "." }));

    function inp(key, attrs) {
      var i = el("input", Object.assign({ type:"text" }, attrs || {})); i.value = L[key] || "";
      i.addEventListener("input", function () { L[key] = i.value; touch(); });
      return i;
    }
    host.appendChild(el("h3", { text:"Load details" }));
    host.appendChild(el("div", { "class":"st-grid" }, [
      field("Load number", inp("loadNo")),
      field("Date", inp("date", { type:"date" })),
      field("Customer", inp("customer", { placeholder:"Who the goods went to" }), true),
      field("Invoice number", inp("invoiceNo", { placeholder:"e.g. INV/2026-27/014" })),
      field("Lorry number", inp("vehicle", { placeholder:"e.g. AP 26 TB 4521" }))
    ]));

    host.appendChild(el("h3", { text:"Papers" }));
    host.appendChild(el("p", { "class":"st-hint", style:"margin:-4px 0 10px", text:"Add a PDF, a photo or a scan for each paper. They go into the packet in this order. Tick \"Not needed\" when a load doesn't have that paper." }));
    KINDS.forEach(function (k) { host.appendChild(kindRow(k)); });

    host.appendChild(el("h3", { text:"Notes" }));
    var notes = el("textarea", { placeholder:"Anything to remember about this load (shown on the packet's first page)" });
    notes.value = L.notes || "";
    notes.addEventListener("input", function () { L.notes = notes.value; touch(); });
    host.appendChild(field("", notes, true));

    host.appendChild(el("div", { style:"margin-top:22px;display:flex;gap:8px;flex-wrap:wrap" }, [
      el("button", { "class":"st-btn small danger", type:"button", text:"Delete this load", onclick:function () {
        if (!window.confirm("Delete load " + (L.loadNo || "") + " and all its papers from this computer? This can't be undone. Download the packet first if you need it.")) return;
        delLoad(L, curFiles).then(showList);
      } })
    ]));
  }

  function kindRow(k) {
    var L = cur, files = curFiles.filter(function (f) { return f.kind === k.id; });
    var na = !!(L.na && L.na[k.id]);
    var ok = files.length > 0 || na;
    var picker = el("input", { type:"file", accept:"application/pdf,image/*", multiple:k.many ? true : false, hidden:true });
    picker.addEventListener("change", function () { addFiles(k, Array.prototype.slice.call(picker.files)); picker.value = ""; });
    var box = el("div", { "class":"st-item", style:"display:block;margin-bottom:8px" + (k.extra ? ";border-style:dashed" : "") });
    box.appendChild(el("div", { style:"display:flex;align-items:center;gap:10px" }, [
      el("span", { "aria-hidden":"true", text:k.extra ? "+" : ok ? "✓" : "○", style:"width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font-weight:800;font-size:13px;flex:none;" +
        (k.extra ? "background:var(--line-soft);color:var(--ink-soft)" : ok ? "background:var(--accent);color:#fff" : "border:1.5px solid var(--line);color:var(--ink-soft)") }),
      el("div", { style:"flex:1;min-width:0" }, [
        el("b", { text:k.label, style:"font-size:14.5px" + (na ? ";text-decoration:line-through;color:var(--ink-soft)" : "") }),
        el("div", { "class":"st-hint", style:"margin:1px 0 0", text:na ? "Marked not needed for this load." : k.hint })
      ]),
      !na && k.id === "invoice" && invHook ? el("button", { "class":"st-btn small", type:"button", text:"From saved", title:"Attach one of your saved invoices", onclick:function () { pickInvoice(L); } }) : null,
      na ? null : el("button", { "class":"st-btn small", type:"button", text:files.length && !k.many ? "Replace" : k.id === "invoice" && invHook ? "Upload" : "Add", onclick:function () { picker.click(); } }),
      picker
    ]));
    files.forEach(function (f, i) {
      var isImg = /^image\//.test(f.type);
      box.appendChild(el("div", { style:"display:flex;align-items:center;gap:8px;margin:8px 0 0 32px;font-size:13px" }, [
        el("span", { text:isImg ? "🖼" : "📄", "aria-hidden":"true" }),
        el("span", { text:f.name, title:f.name, style:"flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" }),
        el("span", { "class":"st-hint", style:"margin:0;white-space:nowrap", text:size(f.size) }),
        k.many && files.length > 1 ? el("button", { "class":"st-btn small", type:"button", text:"↑", title:"Move up", disabled:i === 0, onclick:function () { swap(files, i, i - 1); } }) : null,
        k.many && files.length > 1 ? el("button", { "class":"st-btn small", type:"button", text:"↓", title:"Move down", disabled:i === files.length - 1, onclick:function () { swap(files, i, i + 1); } }) : null,
        el("button", { "class":"st-btn small danger", type:"button", text:"Remove", onclick:function () {
          delFile(f.id).then(function () { showLoad(L.id); });
        } })
      ]));
    });
    if (!k.extra) {
      var nb = el("input", { type:"checkbox" }); nb.checked = na;
      nb.addEventListener("change", function () { L.na[k.id] = nb.checked; putLoad(L).then(function () { showLoad(L.id); }); });
      if (!files.length) box.appendChild(el("label", { "class":"st-check", style:"margin:8px 0 0 32px;font-size:13px;font-weight:500" }, [nb, "Not needed for this load"]));
    }
    // drop files straight onto the paper's row
    box.addEventListener("dragover", function (e) { e.preventDefault(); e.stopPropagation(); box.style.borderColor = "var(--accent)"; });
    box.addEventListener("dragleave", function () { box.style.borderColor = ""; });
    box.addEventListener("drop", function (e) {
      e.preventDefault(); e.stopPropagation(); box.style.borderColor = "";
      var fl = Array.prototype.slice.call(e.dataTransfer.files || []).filter(okType);
      if (!k.many) fl = fl.slice(0, 1);
      if (fl.length) addFiles(k, fl);
    });
    return box;
  }
  function okType(f) { return f.type === "application/pdf" || /^image\//.test(f.type) || /\.pdf$/i.test(f.name); }

  function swap(files, a, b) {
    var x = files[a].order; files[a].order = files[b].order; files[b].order = x;
    Promise.all([putFile(files[a]), putFile(files[b])]).then(function () { cur.updatedAt = Date.now(); return putLoad(cur); }).then(function () { showLoad(cur.id); });
  }

  function addFiles(k, list) {
    // papers wait here for days: ask the browser not to clear them when space runs low
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist()["catch"](function () {});
    list = list.filter(okType);
    if (!list.length) { alert("Add a PDF or a photo (JPG, PNG)."); return; }
    var L = cur, existing = curFiles.filter(function (f) { return f.kind === k.id; });
    var base = existing.reduce(function (m, f) { return Math.max(m, f.order); }, 0);
    var jobs = list.map(function (file, i) {
      return file.arrayBuffer().then(function (buf) {
        var type = file.type || (/\.pdf$/i.test(file.name) ? "application/pdf" : "");
        if (type === "application/pdf") return { data:buf, type:type, name:file.name, size:file.size };
        // photos are shrunk once, when added, so the packet stays a sensible size
        return shrinkImage(new Blob([buf], { type:type })).then(function (r) {
          return { data:r.buf, type:"image/jpeg", name:file.name, size:r.buf.byteLength, w:r.w, h:r.h };
        });
      }).then(function (f) {
        return Object.assign(f, { id:uid(), loadId:L.id, kind:k.id, order:base + 1 + i, addedAt:Date.now() });
      });
    });
    Promise.all(jobs).then(function (fs) {
      // a single-paper slot is replaced, not added to
      var gone = k.many ? [] : existing;
      return tx(["files", "loads"], "readwrite", function (t) {
        var st = t.objectStore("files");
        gone.forEach(function (f) { st["delete"](f.id); });
        fs.forEach(function (f) { st.put(f); });
        L.updatedAt = Date.now(); if (L.na) delete L.na[k.id];
        t.objectStore("loads").put(L);
      });
    }).then(function () { showLoad(L.id); })["catch"](function (e) {
      alert("Couldn't add that file: " + (e.message || e));
    });
  }

  function shrinkImage(blob) {
    return createImageBitmap(blob).then(function (bm) {
      var s = Math.min(1, IMG_MAX / Math.max(bm.width, bm.height));
      var w = Math.round(bm.width * s), h = Math.round(bm.height * s);
      var c = document.createElement("canvas"); c.width = w; c.height = h;
      var g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); g.drawImage(bm, 0, 0, w, h);
      if (bm.close) bm.close();
      return new Promise(function (ok, bad) {
        c.toBlob(function (b) { if (!b) { bad(new Error("couldn't read the photo")); return; } b.arrayBuffer().then(function (buf) { ok({ buf:buf, w:w, h:h }); }); }, "image/jpeg", 0.82);
      });
    }, function () { throw new Error("this browser can't open that photo format. Save it as JPG or PNG first."); });
  }

  // ---------- the packet ----------
  function fileName() {
    if (!cur) return "load-packet.pdf";
    var parts = ["Load", cur.loadNo, cur.customer, cur.invoiceNo].filter(function (x) { return x && String(x).trim(); });
    return parts.join(" ").replace(/[\\/:*?"<>|#%&{}$!'@+`=]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 120) + ".pdf";
  }

  // ctx: { fonts:{regular,bold}, fontkit }
  function build(ctx) {
    if (!cur) return Promise.resolve(null);
    var L = cur, files = curFiles.slice(), PL = window.PDFLib;
    var order = {}; KINDS.forEach(function (k, i) { order[k.id] = i; });
    files.sort(function (a, b) { return order[a.kind] - order[b.kind] || a.order - b.order; });
    var A4 = [595.28, 841.89], M = 42;
    return PL.PDFDocument.create().then(function (doc) {
      var R, B;
      if (ctx && ctx.fontkit && ctx.fonts) {
        doc.registerFontkit(ctx.fontkit);
        R = doc.embedFont(ctx.fonts.regular, { subset:true }); B = doc.embedFont(ctx.fonts.bold, { subset:true });
      } else { R = doc.embedFont(PL.StandardFonts.Helvetica); B = doc.embedFont(PL.StandardFonts.HelveticaBold); }
      return Promise.all([R, B]).then(function (f) {
        R = f[0]; B = f[1];
        var INK = PL.rgb(0.1, 0.11, 0.14), SOFT = PL.rgb(0.4, 0.42, 0.46), GREEN = PL.rgb(0.12, 0.43, 0.33), RED = PL.rgb(0.68, 0.16, 0.12), LINE = PL.rgb(0.85, 0.86, 0.84);
        var cover = doc.addPage(A4), sections = [];
        // add every paper after the cover, noting where each starts
        var chain = Promise.resolve();
        files.forEach(function (f) {
          chain = chain.then(function () {
            var start = doc.getPageCount() + 1;
            if (f.type === "application/pdf") {
              return PL.PDFDocument.load(f.data, { ignoreEncryption:true }).then(function (src) {
                return doc.copyPages(src, src.getPageIndices());
              }).then(function (pages) {
                pages.forEach(function (pg) { doc.addPage(pg); });
                sections.push({ f:f, start:start, n:pages.length });
              }, function () {
                var pg = doc.addPage(A4);
                pg.drawText("Couldn't read " + f.name + " (it may be password-protected or damaged).", { x:M, y:A4[1] - M - 20, size:11, font:R, color:RED });
                sections.push({ f:f, start:start, n:1, bad:true });
              });
            }
            return doc.embedJpg(f.data).then(function (img) {
              var land = img.width > img.height, size = land ? [A4[1], A4[0]] : A4;
              var pg = doc.addPage(size), cap = 26;
              var aw = size[0] - 2 * M, ah = size[1] - 2 * M - cap, s = Math.min(aw / img.width, ah / img.height);
              var w = img.width * s, h = img.height * s;
              var k = kindOf(f.kind), same = files.filter(function (x) { return x.kind === f.kind; }), idx = same.indexOf(f) + 1;
              pg.drawText(k.label + (same.length > 1 ? " " + idx + " of " + same.length : "") + "  ·  Load " + (L.loadNo || ""), { x:M, y:size[1] - M - 12, size:10, font:B, color:SOFT });
              pg.drawImage(img, { x:(size[0] - w) / 2, y:M + (ah - h) / 2, width:w, height:h });
              sections.push({ f:f, start:start, n:1 });
            });
          });
        });
        return chain.then(function () {
          drawCover(cover, { L:L, files:files, sections:sections, R:R, B:B, INK:INK, SOFT:SOFT, GREEN:GREEN, RED:RED, LINE:LINE, A4:A4, M:M });
          doc.setTitle(fileName().replace(/\.pdf$/, ""));
          doc.setCreator("PDF Workbench");
          return doc.save();
        });
      });
    });
  }
  function kindOf(id) { return KINDS.filter(function (k) { return k.id === id; })[0] || KINDS[KINDS.length - 1]; }

  function drawCover(pg, o) {
    var L = o.L, y = o.A4[1] - o.M, x = o.M, W = o.A4[0] - 2 * o.M;
    function t(s, X, Y, sz, f, c) { pg.drawText(String(s), { x:X, y:Y, size:sz, font:f, color:c || o.INK }); }
    function fit(s, f, sz, maxW) { s = String(s || ""); while (s.length > 1 && f.widthOfTextAtSize(s, sz) > maxW) s = s.slice(0, -2) + "…"; return s; }
    t("LOAD PACKET", x, y - 10, 10, o.B, o.GREEN);
    t(fit("Load " + (L.loadNo || ""), o.B, 26, W), x, y - 42, 26, o.B);
    y -= 70;
    var rows = [["Customer", L.customer], ["Invoice", L.invoiceNo], ["Lorry", L.vehicle], ["Date", niceDate(L.date)]].filter(function (r) { return r[1]; });
    rows.forEach(function (r) { t(r[0], x, y, 11, o.R, o.SOFT); t(fit(r[1], o.B, 12, W - 90), x + 90, y, 12, o.B); y -= 20; });
    y -= 10;
    var p = progress(L, o.files), naN = CHECK.filter(function (k) { return L.na && L.na[k.id] && !o.files.some(function (f) { return f.kind === k.id; }); }).length;
    var inN = p.done - naN, papers = function (n) { return n + (n === 1 ? " paper" : " papers"); };
    var summary = p.done === p.total
      ? "Complete: " + papers(inN) + " included" + (naN ? ", " + naN + " not needed" : "")
      : papers(inN) + " included" + (naN ? ", " + naN + " not needed" : "") + ", " + p.missing.length + " missing";
    t(summary, x, y, 12, o.B, p.done === p.total ? o.GREEN : o.RED);
    y -= 24;
    pg.drawLine({ start:{ x:x, y:y + 8 }, end:{ x:x + W, y:y + 8 }, thickness:0.8, color:o.LINE });
    t("Contents", x, y - 8, 11, o.B, o.SOFT); t("Page", x + W - 30, y - 8, 11, o.B, o.SOFT);
    y -= 30;
    KINDS.forEach(function (k) {
      var secs = o.sections.filter(function (s) { return s.f.kind === k.id; });
      if (k.extra && !secs.length) return;
      var na = L.na && L.na[k.id];
      var col = secs.length ? o.GREEN : na ? o.SOFT : o.RED;
      // drawn marks (not text): a filled dot when included, a dash when not needed, a ring when missing
      if (secs.length) pg.drawCircle({ x:x + 6, y:y + 4, size:5, color:col });
      else if (na) pg.drawLine({ start:{ x:x + 2, y:y + 4 }, end:{ x:x + 10, y:y + 4 }, thickness:1.6, color:col });
      else pg.drawCircle({ x:x + 6, y:y + 4, size:5, borderColor:col, borderWidth:1.4 });
      t(k.label, x + 20, y, 12, o.B, secs.length ? o.INK : o.SOFT);
      var note = secs.length ? (secs.length > 1 ? secs.length + " files" : "") : na ? "not needed" : "missing";
      if (note) t(note, x + 230, y, 10.5, o.R, secs.length ? o.SOFT : col);
      if (secs.length) {
        var a = secs[0].start, b = secs[secs.length - 1].start + secs[secs.length - 1].n - 1;
        var pr = a === b ? String(a) : a + "–" + b;
        t(pr, x + W - o.B.widthOfTextAtSize(pr, 11), y, 11, o.B);
      }
      y -= 22;
    });
    if (L.notes && L.notes.trim()) {
      y -= 12; t("Notes", x, y, 11, o.B, o.SOFT); y -= 18;
      String(L.notes).split(/\n/).forEach(function (line) {
        var words = line.split(/\s+/), cur2 = "";
        words.forEach(function (w) {
          var tryS = cur2 ? cur2 + " " + w : w;
          if (o.R.widthOfTextAtSize(tryS, 11) > W && cur2) { if (y > o.M + 20) t(cur2, x, y, 11, o.R); y -= 16; cur2 = w; } else cur2 = tryS;
        });
        if (cur2 && y > o.M + 20) { t(cur2, x, y, 11, o.R); } y -= 16;
      });
    }
    t("Made with PDF Workbench · " + new Date().toLocaleDateString("en-IN", { day:"numeric", month:"short", year:"numeric" }), x, o.M - 8, 9, o.R, o.SOFT);
  }

  window.PWLoads = {
    mount:mount, build:build, fileName:fileName, fromInvoice:fromInvoice,
    hasLoad:function () { return !!cur; },
    current:function () { return cur; }
  };
})();
