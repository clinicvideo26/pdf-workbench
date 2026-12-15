/* PDF Workbench — online accounts for the Create section.
   Sign in (Google, Microsoft, or email and password), a private space per company, team roles,
   an activity log that cannot be edited, invoices saved online with running numbers, and a
   public verification record per invoice. Loaded on demand by studio.js; when it is not
   configured or the person stays signed out, the Create section keeps working offline as before. */
(function () {
  "use strict";
  if (window.PWCloud) return; // already loaded (the home page and the Create section share one copy)

  // Project settings live in firebase-config.js (window.PW_FIREBASE). null = online features stay hidden.
  var CONFIG = null, configLoad = null;
  var SITE = "https://pdf-workbench.onrender.com";
  var ROLES = { owner:"Owner", admin:"Admin", staff:"Staff", viewer:"Viewer" };
  var ROLE_HELP = {
    admin:"Create, edit and cancel documents, manage customers and company details",
    staff:"Create quotations and invoices; cannot cancel or change company details",
    viewer:"Can only look — for example your accountant or CA"
  };
  var RANK = { owner:4, admin:3, staff:2, viewer:1 };
  function verifyUrl(vid) { return SITE + "/verify.html?id=" + vid; }

  var FB = null, app = null, auth = null, db = null, ready = null;
  var S = { user:null, memberships:[], invites:[], cid:null, company:null, role:null, loaded:false };
  var listeners = [];

  function $(id) { return document.getElementById(id); }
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
  function emit() { listeners.forEach(function (f) { try { f(S); } catch (e) {} }); }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function randId(n) {
    var a = new Uint8Array(n || 18), s = "", abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    crypto.getRandomValues(a); for (var i = 0; i < a.length; i++) s += abc[a[i] % abc.length]; return s;
  }
  // ---- verification code: the public record holds only an encrypted copy of the
  // invoice's key facts. The code (shared by the seller with their customer)
  // is needed to open it; this site's database can't read it.
  function makeCode() {
    var a = new Uint8Array(8), abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", s = "";
    crypto.getRandomValues(a); for (var i = 0; i < 8; i++) s += abc[a[i] % 32];
    return s.slice(0, 4) + "-" + s.slice(4);
  }
  function b64(u8) { var s = ""; for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); }
  function codeKey(code, salt) {
    var norm = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    return crypto.subtle.importKey("raw", new TextEncoder().encode(norm), "PBKDF2", false, ["deriveKey"]).then(function (base) {
      return crypto.subtle.deriveKey({ name:"PBKDF2", salt:salt, iterations:250000, hash:"SHA-256" }, base, { name:"AES-GCM", length:256 }, false, ["encrypt", "decrypt"]);
    });
  }
  function sealFacts(code, facts) {
    var salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    return codeKey(code, salt).then(function (key) {
      return crypto.subtle.encrypt({ name:"AES-GCM", iv:iv }, key, new TextEncoder().encode(JSON.stringify(facts)));
    }).then(function (ct) { return { salt:b64(salt), iv:b64(iv), ct:b64(new Uint8Array(ct)) }; });
  }

  // ---------------- company encryption (optional; the owner turns it on) ----------------
  // One random company key: 32 bytes for AES-GCM (the data) and 32 for HMAC (record names, so
  // a customer's name isn't visible in the database either). Online it is only ever stored
  // locked twice: once with the company password, once with the printed recovery key. Each
  // computer unlocks once and keeps the key in this browser as non-extractable keys.
  var PW_ITER = 600000, RK_ITER = 150000, RK_ABC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  var INV_SECRET = ["buyer", "buyerGstin", "total", "taxable", "tax", "data", "verifyCode", "cancelReason"];
  function unb64(t) { var b = atob(t), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function aad() { return new TextEncoder().encode("pw1|" + S.cid); }
  function kek(secret, salt, it) {
    return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "PBKDF2", false, ["deriveKey"]).then(function (base) {
      return crypto.subtle.deriveKey({ name:"PBKDF2", salt:salt, iterations:it, hash:"SHA-256" }, base, { name:"AES-GCM", length:256 }, false, ["encrypt", "decrypt"]);
    });
  }
  function normRecovery(t) { return String(t || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); }
  function makeRecovery() {
    var a = new Uint8Array(24), t = ""; crypto.getRandomValues(a);
    for (var i = 0; i < 24; i++) t += RK_ABC[a[i] % 32];
    return t.match(/.{4}/g).join("-");
  }
  function wrapRaw(raw, secret, it) {
    var salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    return kek(secret, salt, it).then(function (k) { return crypto.subtle.encrypt({ name:"AES-GCM", iv:iv, additionalData:aad() }, k, raw); })
      .then(function (ct) { return { salt:b64(salt), iv:b64(iv), ct:b64(new Uint8Array(ct)), it:it }; });
  }
  function unwrapRaw(w, secret) {
    return kek(secret, unb64(w.salt), w.it).then(function (k) { return crypto.subtle.decrypt({ name:"AES-GCM", iv:unb64(w.iv), additionalData:aad() }, k, unb64(w.ct)); })
      .then(function (raw) { return new Uint8Array(raw); }, function () { var e = new Error("wrong"); e.code = "pw/wrong-secret"; throw e; });
  }
  function importKeys(raw, kv) {
    return Promise.all([
      crypto.subtle.importKey("raw", raw.slice(0, 32), { name:"AES-GCM" }, false, ["encrypt", "decrypt"]),
      crypto.subtle.importKey("raw", raw.slice(32, 64), { name:"HMAC", hash:"SHA-256" }, false, ["sign"])
    ]).then(function (k) { return { aes:k[0], mac:k[1], kv:kv }; });
  }
  // this computer's copy of the unlocked keys (IndexedDB keeps CryptoKey objects without exposing them)
  function keyDb() {
    return new Promise(function (ok, bad) {
      var r = indexedDB.open("pw-keys", 1);
      r.onupgradeneeded = function () { r.result.createObjectStore("k"); };
      r.onsuccess = function () { ok(r.result); }; r.onerror = function () { bad(r.error); };
    });
  }
  function keyOp(mode, fn) {
    return keyDb().then(function (d) {
      return new Promise(function (ok, bad) {
        var t = d.transaction("k", mode), st = t.objectStore("k"), req = fn(st), out;
        if (req) req.onsuccess = function () { out = req.result; };
        t.oncomplete = function () { d.close(); ok(out); }; t.onerror = function () { d.close(); bad(t.error); };
      });
    })["catch"](function () { return null; });
  }
  function keyGet(cid) { return keyOp("readonly", function (st) { return st.get(cid); }); }
  function keyPut(cid, k) { return keyOp("readwrite", function (st) { return st.put(k, cid); }); }
  function keyClear() { return keyOp("readwrite", function (st) { return st.clear(); }); }
  function lockedErr() { var e = new Error("Company data is locked on this computer. Enter the company password to open it."); e.code = "pw/locked"; return e; }
  function seal(obj) {
    if (!S.key) return Promise.reject(lockedErr());
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return crypto.subtle.encrypt({ name:"AES-GCM", iv:iv, additionalData:aad() }, S.key.aes, new TextEncoder().encode(JSON.stringify(obj === undefined ? null : obj)))
      .then(function (ct) { return { e:1, iv:b64(iv), ct:b64(new Uint8Array(ct)) }; });
  }
  function isSealed(x) { return !!(x && typeof x === "object" && x.e === 1 && typeof x.ct === "string"); }
  function unseal(x) {
    if (!isSealed(x)) return Promise.resolve(x);
    if (!S.key) return Promise.reject(lockedErr());
    return crypto.subtle.decrypt({ name:"AES-GCM", iv:unb64(x.iv), additionalData:aad() }, S.key.aes, unb64(x.ct))
      .then(function (pt) { return JSON.parse(new TextDecoder().decode(pt)); });
  }
  // a record's id: readable when encryption is off, a keyed hash when it is on
  function nameKey(t) {
    var k = keyOf(t);
    if (!S.enc) return Promise.resolve(k);
    if (!S.key) return Promise.reject(lockedErr());
    return crypto.subtle.sign("HMAC", S.key.mac, new TextEncoder().encode(k)).then(function (sig) {
      var u = new Uint8Array(sig).slice(0, 16), h = ""; for (var i = 0; i < u.length; i++) h += ("0" + u[i].toString(16)).slice(-2);
      return "h" + h;
    });
  }
  // writes must not go out readable once the company has turned encryption on
  function needKey() {
    if (S.enc && !S.key) { setTimeout(function () { openUnlock(); }, 0); return Promise.reject(lockedErr()); }
    return Promise.resolve();
  }
  function sealRec(obj) { return S.enc ? seal(obj).then(function (x) { return { s:x }; }) : Promise.resolve(obj); }
  function openRec(d) { return d && d.s ? unseal(d.s).then(function (x) { return Object.assign({}, x); }) : Promise.resolve(d); }
  function sealInv(rec) {
    if (!S.enc) return Promise.resolve(rec);
    var secret = {}, out = {};
    Object.keys(rec).forEach(function (k) { if (INV_SECRET.indexOf(k) >= 0) secret[k] = rec[k]; else out[k] = rec[k]; });
    return seal(secret).then(function (x) { out.s = x; return out; });
  }
  function openInv(row) {
    if (!row || !row.s) return Promise.resolve(row);
    return unseal(row.s).then(function (x) { var r = Object.assign({}, row, x); delete r.s; return r; });
  }
  function sealDetail(action, detail) {
    if (!detail || !S.enc || isSealed(detail)) return Promise.resolve(detail || null);
    if (!S.key) return action === "signin" ? Promise.resolve(detail) : Promise.reject(lockedErr());
    return seal(detail);
  }
  function loadCrypto() {
    S.enc = false; S.key = null; S.crypto = null; S.locked = false;
    var cid = S.cid;
    return FB.getDoc(FB.doc(db, "companies", cid, "settings", "crypto")).then(function (d) {
      if (S.cid !== cid || !d.exists()) return;
      S.enc = true; S.crypto = d.data();
      return keyGet(cid).then(function (k) {
        if (S.cid !== cid) return;
        if (k && k.kv === S.crypto.kv && k.aes) S.key = k; else S.locked = true;
      });
    });
  }
  function unlockWith(secret, useRecovery) {
    var c = S.crypto, cid = S.cid;
    return unwrapRaw(useRecovery ? c.r : c.p, useRecovery ? normRecovery(secret) : secret).then(function (raw) {
      return importKeys(raw, c.kv).then(function (k) {
        raw.fill(0);
        S.key = k; S.locked = false;
        return keyPut(cid, k).then(function () { return k; });
      });
    });
  }
  // owner: turn encryption on. Returns the recovery key, which is shown once.
  function enableEncryption(password) {
    if (S.role !== "owner") return Promise.reject(new Error("Only the owner can turn on encryption."));
    if (S.enc) return Promise.reject(new Error("Encryption is already on for this company."));
    var raw = crypto.getRandomValues(new Uint8Array(64)), rk = makeRecovery(), kv = randId(12);
    return Promise.all([wrapRaw(raw, password, PW_ITER), wrapRaw(raw, normRecovery(rk), RK_ITER), importKeys(raw, kv)]).then(function (r) {
      raw.fill(0);
      var doc = { v:1, kv:kv, p:r[0], r:r[1], by:S.user.uid, at:FB.serverTimestamp(), done:false };
      // the record is written before the key is used, so a half-finished change can always be resumed
      return loggedWrite("company.encrypt", null, [{ ref:FB.doc(db, "companies", S.cid, "settings", "crypto"), data:doc }]).then(function () {
        S.enc = true; S.crypto = Object.assign({}, doc, { at:null }); S.key = r[2]; S.locked = false;
        return keyPut(S.cid, r[2]);
      }).then(function () { emit(); return rk; });
    });
  }
  function changePassword(current, next, useRecovery) {
    if (S.role !== "owner") return Promise.reject(new Error("Only the owner can change the company password."));
    var c = S.crypto;
    return unwrapRaw(useRecovery ? c.r : c.p, useRecovery ? normRecovery(current) : current).then(function (raw) {
      return wrapRaw(raw, next, PW_ITER).then(function (w) {
        return (S.key ? Promise.resolve(S.key) : importKeys(raw, c.kv)).then(function (k) {
          raw.fill(0);
          var doc = Object.assign({}, c, { p:w }); delete doc.lastAudit; doc.at = c.at || FB.serverTimestamp();
          return loggedWrite("company.password", null, [{ ref:FB.doc(db, "companies", S.cid, "settings", "crypto"), data:doc }]).then(function () {
            S.crypto = doc; S.key = k; S.locked = false;
            return keyPut(S.cid, k);
          });
        });
      });
    }).then(function () { emit(); });
  }
  // owner: replace the recovery key. The old one stops working at once; the password is unchanged.
  function newRecoveryKey(password) {
    if (S.role !== "owner") return Promise.reject(new Error("Only the owner can make a new recovery key."));
    var c = S.crypto, rk = makeRecovery();
    return unwrapRaw(c.p, password).then(function (raw) {
      return wrapRaw(raw, normRecovery(rk), RK_ITER).then(function (w) {
        raw.fill(0);
        var doc = Object.assign({}, c, { r:w }); delete doc.lastAudit; doc.at = c.at || FB.serverTimestamp();
        return loggedWrite("company.recovery", null, [{ ref:FB.doc(db, "companies", S.cid, "settings", "crypto"), data:doc }]).then(function () { S.crypto = doc; return rk; });
      });
    });
  }
  // rewrite everything saved before encryption was turned on (safe to run again; skips what's done)
  function migrate(step) {
    step = step || function () {};
    if (!S.enc || !S.key) return Promise.reject(lockedErr());
    if (RANK[S.role] < 3) return Promise.resolve(0);
    var done = 0;
    function batchOf(sets, deletes, withAudit) {
      var b = FB.writeBatch(db), a = auditRef();
      return sealDetail("company.encrypt.migrate", { records:sets.length }).then(function (det) {
        if (withAudit) b.set(a, auditData("company.encrypt.migrate", det));
        sets.forEach(function (w) { b.set(w.ref, withAudit && w.logged ? Object.assign({}, w.data, { lastAudit:a.id }) : w.data); });
        (deletes || []).forEach(function (r) { b["delete"](r); });
        return b.commit();
      }).then(function () { done += sets.length; step(done); });
    }
    function chunks(arr, n) { var out = []; for (var i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; }
    function serial(list, fn) { return list.reduce(function (p, x) { return p.then(function () { return fn(x); }); }, Promise.resolve()); }
    function raw(name) { return allDocs(name); }
    // invoices: secret fields into one sealed field; numbers, dates and status stay as they are
    var invP = raw("invoices").then(function (rows) {
      var todo = rows.filter(function (r) { return !r.s && INV_SECRET.some(function (k) { return k in r; }); });
      return serial(chunks(todo, 100), function (part) {
        return Promise.all(part.map(function (r) {
          var id = r._id, d = Object.assign({}, r); delete d._id;
          return sealInv(d).then(function (x) { return { ref:FB.doc(db, "companies", S.cid, "invoices", id), data:x, logged:true }; });
        })).then(function (sets) { return batchOf(sets, null, true); });
      });
    });
    function recs(name, field) {
      return raw(name).then(function (rows) {
        var todo = rows.filter(function (r) { return !r.s; });
        return serial(chunks(todo, 100), function (part) {
          var dels = [];
          return Promise.all(part.map(function (r) {
            var id = r._id, d = Object.assign({}, r); delete d._id; delete d.updatedAt;
            return Promise.all([nameKey(d[field] || id), seal(d)]).then(function (x) {
              if (x[0] !== id) dels.push(FB.doc(db, "companies", S.cid, name, id));
              return { ref:FB.doc(db, "companies", S.cid, name, x[0]), data:{ s:x[1], updatedAt:FB.serverTimestamp() } };
            });
          })).then(function (sets) { return batchOf(sets, dels, false); });
        });
      });
    }
    // company profiles: text in one batch each, every image on its own (they are large)
    var setP = raw("settings").then(function (rows) {
      var todo = rows.filter(function (r) { return !r.s && r._id !== "crypto" && r._id !== "profiles" && ("p" in r || "v" in r); });
      return serial(todo, function (r) {
        var val = "p" in r ? r.p : r.v;
        return seal(val).then(function (x) {
          if (JSON.stringify(x).length > 1000000) { toast("One saved image is too large to encrypt; it stays as it was. Upload a smaller one to replace it.", true); return; }
          var d = { s:x }; if (r.updatedAt) { d.updatedAt = FB.serverTimestamp(); d.updatedBy = S.user.uid; }
          return batchOf([{ ref:FB.doc(db, "companies", S.cid, "settings", r._id), data:d, logged:true }], null, true);
        });
      });
    });
    return invP.then(function () { return recs("customers", "name"); }).then(function () { return recs("products", "desc"); })
      .then(function () { return setP; })
      .then(function () {
        if (S.role === "owner" && !S.crypto.done) {
          var doc = Object.assign({}, S.crypto, { done:true }); delete doc.lastAudit; doc.at = S.crypto.at || FB.serverTimestamp();
          return loggedWrite("company.encrypt.done", { records:done }, [{ ref:FB.doc(db, "companies", S.cid, "settings", "crypto"), data:doc }]).then(function () { S.crypto = doc; });
        }
      }).then(function () { return done; });
  }

  function friendly(e) {
    var c = (e && e.code) || "", m = (e && e.message) || String(e);
    if (c === "pw/locked") return m;
    if (c === "pw/wrong-secret") return "That password (or recovery key) doesn't match. Check it and try again.";
    if (/permission-denied|insufficient permissions/i.test(c + m)) return "You don't have permission to do that in this company.";
    if (/popup-closed|cancelled-popup/i.test(c)) return "Sign-in window was closed.";
    if (/popup-blocked/i.test(c)) return "Your browser blocked the sign-in window. Allow pop-ups for this site and try again.";
    if (/network|unavailable|offline/i.test(c + m)) return "No connection to the server. Check your internet and try again.";
    if (/invalid-email/i.test(c)) return "That email address doesn't look right.";
    if (/quota|resource-exhausted/i.test(c + m)) return "The free daily limit was reached. Try again after 1:30 pm IST.";
    if (/invalid-credential|wrong-password|user-not-found|invalid-login/i.test(c)) return "Email or password is wrong. Check both, or use \"Forgot password\".";
    if (/email-already-in-use/i.test(c)) return "An account with this email already exists. Sign in instead, or use \"Forgot password\".";
    if (/weak-password/i.test(c)) return "Use a longer password: at least 8 characters.";
    if (/too-many-requests/i.test(c)) return "Too many tries. Wait a few minutes and try again, or reset your password.";
    if (/operation-not-allowed/i.test(c)) return "Email and password sign-in isn't switched on yet. Use Google for now.";
    if (/account-exists-with-different-credential/i.test(c)) return "This email already signs in another way. Use the method you used before.";
    return m.replace(/^Firebase:\s*/, "");
  }

  // ---------------- start-up ----------------
  function loadScript(src) {
    return new Promise(function (ok, bad) {
      var s = document.createElement("script"); s.src = src; s.onload = ok;
      s.onerror = function () { bad(new Error("Could not load " + src)); }; document.head.appendChild(s);
    });
  }
  function prepare() {
    if (!configLoad) configLoad = (window.PW_FIREBASE !== undefined ? Promise.resolve() : loadScript("firebase-config.js?v=" + ((window.PW && window.PW.build) || ""))["catch"](function () {}))
      .then(function () { CONFIG = window.PW_FIREBASE || null; return !!CONFIG; });
    return configLoad;
  }
  function init() {
    if (ready) return ready;
    ready = prepare().then(function (ok) { if (!ok) return false; return start(); });
    return ready;
  }
  function start() {
    return (window.FB ? Promise.resolve() : loadScript("vendor/firebase.js?v=" + ((window.PW && window.PW.build) || ""))).then(function () {
      FB = window.FB;
      app = FB.initializeApp(CONFIG);
      auth = FB.getAuth(app);
      db = FB.getFirestore(app);
      return FB.setPersistence(auth, FB.browserLocalPersistence)["catch"](function () {});
    }).then(function () {
      return finishEmailLink()["catch"](function (e) { toast(friendly(e), true); });
    }).then(function () {
      return new Promise(function (ok) {
        var first = true;
        FB.onAuthStateChanged(auth, function (u) {
          S.user = u || null;
          S.unverified = !!(u && !u.emailVerified && isPassword(u));
          (u && !S.unverified ? afterSignIn() : Promise.resolve(reset())).then(function () {
            S.loaded = true; emit(); if (first) { first = false; ok(true); }
            // the link in the verification email may have been clicked since this browser last checked
            if (S.unverified) checkVerified()["catch"](function () {});
          });
        });
      });
    })["catch"](function (e) { console.warn("Online accounts unavailable:", e); return false; });
  }
  function isPassword(u) { return !!(u && u.providerData && u.providerData.some(function (p) { return p.providerId === "password"; })); }
  function reset() { S.memberships = []; S.invites = []; S.cid = null; S.company = null; S.role = null; S.enc = false; S.key = null; S.crypto = null; S.locked = false; }

  function afterSignIn() {
    var u = S.user, em = (u.email || "").toLowerCase();
    return Promise.all([
      FB.getDocs(FB.query(FB.collection(db, "memberships"), FB.where("uid", "==", u.uid))),
      em && u.emailVerified ? FB.getDocs(FB.query(FB.collection(db, "invites"), FB.where("email", "==", em))) : Promise.resolve({ docs:[] })
    ]).then(function (r) {
      S.memberships = r[0].docs.map(function (d) { return d.data(); });
      S.invites = r[1].docs.map(function (d) { return d.data(); })
        .filter(function (i) { return !S.memberships.some(function (m) { return m.cid === i.cid; }); });
      var want = lsGet("pw.cid");
      var pick = S.memberships.filter(function (m) { return m.cid === want; })[0] || S.memberships[0];
      return pick ? selectCompany(pick.cid) : null;
    })["catch"](function (e) { console.warn(e); toast(friendly(e), true); });
  }
  function selectCompany(cid) {
    return Promise.all([FB.getDoc(FB.doc(db, "companies", cid)), FB.getDoc(FB.doc(db, "companies", cid, "members", S.user.uid))])
      .then(function (r) {
        if (!r[0].exists() || !r[1].exists()) throw new Error("You are no longer a member of that company.");
        S.cid = cid; S.company = Object.assign({ cid:cid }, r[0].data()); S.role = r[1].data().role;
        lsSet("pw.cid", cid);
        return loadCrypto()["catch"](function (e) { console.warn("encryption state", e); }).then(function () {
          var key = "pw.signedlog." + cid + "." + S.user.uid;
          try { if (!sessionStorage.getItem(key)) { sessionStorage.setItem(key, "1"); log("signin", { method:providerName() }); } } catch (e) {}
          emit();
          if (S.locked) setTimeout(function () { openUnlock(); }, 300);
          else if (S.enc && S.crypto && !S.crypto.done && RANK[S.role] >= 3) resumeMigrate();
        });
      })["catch"](function (e) {
        S.cid = null; S.company = null; S.role = null; lsSet("pw.cid", null);
        toast(friendly(e), true);
      });
  }
  function providerName() {
    var p = S.user && S.user.providerData && S.user.providerData[0];
    var id = p ? p.providerId : "";
    return id === "google.com" ? "Google" : id === "microsoft.com" ? "Microsoft" : id === "password" ? "Email and password" : "Email link";
  }

  // ---------------- signing in ----------------
  function signInGoogle() {
    var p = new FB.GoogleAuthProvider(); p.setCustomParameters({ prompt:"select_account" });
    return FB.signInWithPopup(auth, p);
  }
  function signInMicrosoft() {
    var p = new FB.OAuthProvider("microsoft.com"); p.setCustomParameters({ prompt:"select_account" });
    return FB.signInWithPopup(auth, p);
  }
  var VERIFY_URL = function () { return { url:location.origin + "/invoice" }; };
  function signUpPassword(email, pw) {
    return FB.createUserWithEmailAndPassword(auth, String(email || "").trim().toLowerCase(), pw)
      .then(function (c) { return FB.sendEmailVerification(c.user, VERIFY_URL())["catch"](function () {}).then(function () { return c.user; }); });
  }
  function signInPassword(email, pw) { return FB.signInWithEmailAndPassword(auth, String(email || "").trim().toLowerCase(), pw); }
  function resetPassword(email) { return FB.sendPasswordResetEmail(auth, String(email || "").trim().toLowerCase(), VERIFY_URL()); }
  function resendVerify() { return FB.sendEmailVerification(auth.currentUser, VERIFY_URL()); }
  // after the person clicks the link in the verification email: refresh the account and load the company
  function checkVerified() {
    var u = auth.currentUser; if (!u) return Promise.resolve(false);
    return FB.reload(u).then(function () { return u.getIdToken(true); }).then(function () {
      if (!u.emailVerified) return false;
      S.user = u; S.unverified = false;
      return afterSignIn().then(function () { emit(); return true; });
    });
  }
  function sendEmailLink(email) {
    email = String(email || "").trim().toLowerCase();
    return FB.sendSignInLinkToEmail(auth, email, { url:location.origin + "/invoice?signin=1", handleCodeInApp:true })
      .then(function () { lsSet("pw.signinEmail", email); return email; });
  }
  function finishEmailLink() {
    if (!FB.isSignInWithEmailLink(auth, location.href)) return Promise.resolve();
    var email = lsGet("pw.signinEmail");
    if (!email) email = window.prompt("Confirm the email address you asked for the sign-in link with:") || "";
    if (!email) return Promise.resolve();
    return FB.signInWithEmailLink(auth, email.trim().toLowerCase(), location.href).then(function () {
      lsSet("pw.signinEmail", null);
      try { history.replaceState(null, "", location.pathname); } catch (e) {}
    });
  }
  // signing out also forgets this computer's unlocked company keys
  function signOut() { lsSet("pw.cid", null); S.key = null; return keyClear().then(function () { return FB.signOut(auth); }); }

  // ---------------- activity log ----------------
  function auditRef() { return FB.doc(FB.collection(db, "companies", S.cid, "audit")); }
  function auditData(action, detail) {
    var d = { at:FB.serverTimestamp(), uid:S.user.uid, email:(S.user.email || "").toLowerCase(), action:action,
              ua:String(navigator.userAgent || "").slice(0, 300) };
    if (detail) d.detail = detail;
    return d;
  }
  function log(action, detail) {
    if (!S.cid || !S.user) return Promise.resolve(null);
    var r = auditRef();
    return sealDetail(action, detail).then(function (det) { return FB.setDoc(r, auditData(action, det)); })
      .then(function () { return r.id; })["catch"](function (e) { console.warn("log failed", e); return null; });
  }
  // write one or more documents together with a fresh log entry (the rules require it)
  function loggedWrite(action, detail, writes) {
    var b = FB.writeBatch(db), a = auditRef();
    return sealDetail(action, detail).then(function (det) {
      b.set(a, auditData(action, det));
      writes.forEach(function (w) {
        var data = Object.assign({}, w.data, { lastAudit:a.id });
        if (w.merge) b.set(w.ref, data, { merge:true }); else if (w.update) b.update(w.ref, data); else b.set(w.ref, data);
      });
      return b.commit();
    }).then(function () { return a.id; });
  }

  // ---------------- companies and team ----------------
  function createCompany(name, gstin) {
    var u = S.user, cref = FB.doc(FB.collection(db, "companies")), cid = cref.id, b = FB.writeBatch(db);
    b.set(cref, { name:name, gstin:(gstin || "").toUpperCase(), domain:"", ownerUid:u.uid, createdAt:FB.serverTimestamp(), region:"asia-south1" });
    b.set(FB.doc(db, "companies", cid, "members", u.uid), { uid:u.uid, email:(u.email || "").toLowerCase(), name:u.displayName || "", role:"owner", cid:cid, addedAt:FB.serverTimestamp() });
    b.set(FB.doc(db, "memberships", u.uid + "_" + cid), { uid:u.uid, cid:cid, companyName:name });
    return b.commit().then(function () {
      S.memberships.push({ uid:u.uid, cid:cid, companyName:name });
      return selectCompany(cid);
    }).then(function () { return log("company.create", { name:name }); });
  }
  function acceptInvite(inv) {
    var u = S.user, em = (u.email || "").toLowerCase(), b = FB.writeBatch(db);
    b.set(FB.doc(db, "companies", inv.cid, "members", u.uid), { uid:u.uid, email:em, name:u.displayName || "", role:inv.role, cid:inv.cid, addedAt:FB.serverTimestamp() });
    b.set(FB.doc(db, "memberships", u.uid + "_" + inv.cid), { uid:u.uid, cid:inv.cid, companyName:inv.companyName || "" });
    return b.commit().then(function () {
      return FB.deleteDoc(FB.doc(db, "invites", inv.cid + "_" + em))["catch"](function () {});
    }).then(function () {
      S.memberships.push({ uid:u.uid, cid:inv.cid, companyName:inv.companyName });
      S.invites = S.invites.filter(function (i) { return i.cid !== inv.cid; });
      return selectCompany(inv.cid);
    }).then(function () { return log("member.join", { role:inv.role }); });
  }
  function declineInvite(inv) {
    return FB.deleteDoc(FB.doc(db, "invites", inv.cid + "_" + (S.user.email || "").toLowerCase())).then(function () {
      S.invites = S.invites.filter(function (i) { return i.cid !== inv.cid; }); emit();
    });
  }
  function listMembers() {
    return FB.getDocs(FB.collection(db, "companies", S.cid, "members")).then(function (q) { return q.docs.map(function (d) { return d.data(); }); });
  }
  function listInvites() {
    return FB.getDocs(FB.query(FB.collection(db, "invites"), FB.where("cid", "==", S.cid))).then(function (q) { return q.docs.map(function (d) { return d.data(); }); });
  }
  function invite(email, role) {
    email = String(email || "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return Promise.reject(new Error("Enter a full email address."));
    var dom = S.company.domain;
    if (dom && email.split("@")[1] !== dom) return Promise.reject(new Error("Only @" + dom + " addresses can join this company."));
    return loggedWrite("member.invite", { email:email, role:role }, [{ ref:FB.doc(db, "invites", S.cid + "_" + email),
      data:{ cid:S.cid, email:email, role:role, companyName:S.company.name, invitedBy:(S.user.email || "").toLowerCase(), at:FB.serverTimestamp() } }]);
  }
  function revokeInvite(email) {
    return FB.deleteDoc(FB.doc(db, "invites", S.cid + "_" + email)).then(function () { return log("member.invite.revoke", { email:email }); });
  }
  function changeRole(m, role) {
    return loggedWrite("member.role", { email:m.email, from:m.role, to:role }, [{ ref:FB.doc(db, "companies", S.cid, "members", m.uid), update:true, data:{ role:role } }]);
  }
  function removeMember(m) {
    return log("member.remove", { email:m.email, role:m.role }).then(function () {
      return Promise.all([FB.deleteDoc(FB.doc(db, "companies", S.cid, "members", m.uid)),
                          FB.deleteDoc(FB.doc(db, "memberships", m.uid + "_" + S.cid))["catch"](function () {})]);
    });
  }
  function setDomain(dom) {
    dom = String(dom || "").trim().toLowerCase().replace(/^@/, "");
    if (dom && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(dom)) return Promise.reject(new Error("Enter a domain like furaise.com"));
    return loggedWrite("company.domain", { from:S.company.domain || "", to:dom }, [{ ref:FB.doc(db, "companies", S.cid), update:true, data:{ domain:dom } }])
      .then(function () { S.company.domain = dom; emit(); });
  }
  function updateCompanyName(name, gstin) {
    if (!name || (name === S.company.name && (gstin || "") === (S.company.gstin || ""))) return Promise.resolve();
    return loggedWrite("company.rename", { from:S.company.name, to:name }, [{ ref:FB.doc(db, "companies", S.cid), update:true, data:{ name:name, gstin:(gstin || "").toUpperCase() } }])
      .then(function () { S.company.name = name; S.company.gstin = gstin; emit(); });
  }
  function listAudit(after) {
    var q = [FB.collection(db, "companies", S.cid, "audit"), FB.orderBy("at", "desc")];
    if (after) q.push(FB.startAfter(after));
    q.push(FB.limit(50));
    return FB.getDocs(FB.query.apply(null, q)).then(function (r) {
      return Promise.all(r.docs.map(function (d) {
        var a = d.data();
        if (!isSealed(a.detail)) return a;
        return unseal(a.detail).then(function (x) { a.detail = x; return a; }, function () { a.detail = null; a.locked = true; return a; });
      })).then(function (rows) { return { rows:rows, last:r.docs[r.docs.length - 1] || null }; });
    });
  }

  // ---------------- company profile (bank details, logo, signature, stamp) ----------------
  var IMG_KEYS = ["logo", "signature", "stamp", "custom", "signature2", "signature3", "signature4"];
  var SENSITIVE = ["bankName", "bankAcName", "bankAc", "bankIfsc", "bankBranch", "upi", "gstin", "pan", "name"];
  var lastSaved = {};
  function sid(id) { return !id || id === "main" ? "profile" : "profile__" + id; }
  function iid(id, k) { return !id || id === "main" ? "img_" + k : "img__" + id + "__" + k; }
  // all business profiles of the company: { list:[{id,label}], data:{ id: profile } }
  function loadProfiles() {
    return FB.getDocs(FB.collection(db, "companies", S.cid, "settings")).then(function (q) {
      var docs = {};
      q.docs.forEach(function (d) { docs[d.id] = d.data(); });
      // sealed profile text and images are opened first; the rest reads as before
      return Promise.all(Object.keys(docs).map(function (id) {
        var d = docs[id];
        if (!d || !d.s || id === "crypto") return null;
        return unseal(d.s).then(function (x) { var o = Object.assign({}, d); delete o.s; if (/^img_/.test(id)) o.v = x; else o.p = x; docs[id] = o; });
      })).then(function () { return docs; });
    }).then(function (docs) {
      var list = null;
      if (docs.profiles && Array.isArray(docs.profiles.list)) list = docs.profiles.list;
      if (!list) list = docs.profile ? [{ id:"main", label:"" }] : [];
      var data = {};
      lastSaved = {};
      list.forEach(function (it) {
        var d = docs[sid(it.id)]; if (!d) return;
        var p = Object.assign({}, d.p || {});
        IMG_KEYS.forEach(function (k) { var im = docs[iid(it.id, k)]; p[k] = im ? im.v || null : null; });
        data[it.id] = p; lastSaved[it.id] = JSON.parse(JSON.stringify(p));
      });
      return { list:list.filter(function (it) { return data[it.id]; }), data:data };
    });
  }
  function loadProfile() { return loadProfiles().then(function (r) { return r.data.main || null; }); }
  function saveProfileIndex(list, action, detail) {
    return loggedWrite(action || "profile.list", detail || null, [{ ref:FB.doc(db, "companies", S.cid, "settings", "profiles"), data:{ list:list } }]);
  }
  function saveProfile(profile, id) {
    id = id || "main";
    if (!S.cid || RANK[S.role] < 3) return Promise.resolve(false);
    var plain = {}, writes = [], changed = [];
    Object.keys(profile).forEach(function (k) { if (IMG_KEYS.indexOf(k) < 0) plain[k] = profile[k]; });
    var first = !lastSaved[id], prev = lastSaved[id] || {};
    var plainChanged = Object.keys(plain).some(function (k) { return JSON.stringify(plain[k]) !== JSON.stringify(prev[k]); });
    if (plainChanged) {
      writes.push({ ref:FB.doc(db, "companies", S.cid, "settings", sid(id)), data:{ p:plain, updatedAt:FB.serverTimestamp(), updatedBy:S.user.uid }, seal:"p" });
      SENSITIVE.forEach(function (k) { if ((plain[k] || "") !== (prev[k] || "")) changed.push(k); });
    }
    IMG_KEYS.forEach(function (k) {
      var v = profile[k] || null;
      if (JSON.stringify(v) === JSON.stringify(prev[k] || null)) return;
      if (v && JSON.stringify(v).length > 900000) { toast("The " + k + " image is too large to save online. Use a smaller image.", true); return; }
      if (v && S.enc && JSON.stringify(v).length > 700000) { toast("The " + k + " image is too large to save encrypted. Use a smaller image (under about 500 KB).", true); return; }
      writes.push({ ref:FB.doc(db, "companies", S.cid, "settings", iid(id, k)), data:{ v:v }, seal:"v" });
      changed.push(k);
    });
    if (!writes.length) return Promise.resolve(false);
    var detail = { fields:changed.slice(0, 20), profile:plain.name || id };
    if (changed.indexOf("bankAc") >= 0) detail.bankAc = { from:mask(prev.bankAc), to:mask(plain.bankAc) };
    if (changed.indexOf("bankIfsc") >= 0) detail.bankIfsc = { from:prev.bankIfsc || "", to:plain.bankIfsc || "" };
    if (changed.indexOf("upi") >= 0) detail.upi = { from:prev.upi || "", to:plain.upi || "" };
    var action = first ? "profile.create" : (detail.bankAc || detail.bankIfsc || detail.upi) ? "profile.bank" : "profile.update";
    if (first) detail = { fields:changed.slice(0, 20), profile:plain.name || id };
    // with encryption on, the profile text and each image go out sealed
    return needKey().then(function () {
      return Promise.all(writes.map(function (w) {
        if (!S.enc || !w.seal) return w;
        var val = w.data[w.seal], d = Object.assign({}, w.data); delete d[w.seal];
        return seal(val).then(function (x) { d.s = x; return { ref:w.ref, data:d }; });
      }));
    }).then(function (ws) { return loggedWrite(action, detail, ws); }).then(function () {
      lastSaved[id] = JSON.parse(JSON.stringify(profile));
      if (id === "main" && plain.name && plain.name !== S.company.name) return updateCompanyName(plain.name, plain.gstin);
    }).then(function () { return true; });
  }
  function mask(ac) { ac = String(ac || ""); return ac ? "••" + ac.slice(-4) : ""; }

  // ---------------- documents: running numbers, saving, verification ----------------
  function peekNumber(series) {
    return FB.getDoc(FB.doc(db, "companies", S.cid, "counters", series)).then(function (d) { return (d.exists() ? d.data().n : 0) + 1; });
  }
  // allocate the next number, save the document and its public verification record, all in one transaction
  function issue(opts) {
    if (S.enc && !S.key) return needKey();
    // opts: { series, makeNumber(seq) -> string, inv, totals, summary, qr (default true) }
    var withQr = opts.qr !== false;
    var cref = FB.doc(db, "companies", S.cid, "counters", opts.series), vid = withQr ? randId(18) : "", aref = auditRef(), out = null;
    var code = withQr ? makeCode() : "";
    // The number isn't known until the transaction runs, so the sealed record is
    // made inside it; the key is derived first (it is the slow part).
    return FB.runTransaction(db, function (tx) {
      return tx.get(cref).then(function (c) {
        var seq = (c.exists() ? c.data().n : 0) + 1, number = opts.makeNumber(seq), id = opts.series + "_" + seq;
        var sum = opts.summary;
        var facts = { company:sum.company, gstin:sum.gstin || "", number:number, type:opts.inv.type, date:opts.inv.date, total:sum.total };
        var rec = {
          cid:S.cid, series:opts.series, seq:seq, number:number, type:opts.inv.type, status:"issued",
          date:opts.inv.date, buyer:sum.buyer, buyerGstin:sum.buyerGstin || "", total:sum.total, taxable:sum.taxable, tax:sum.tax,
          data:JSON.parse(JSON.stringify(Object.assign({}, opts.inv, { number:number }))),
          verifyId:vid, verifyCode:code, payments:[], files:[], createdBy:S.user.uid, createdByEmail:(S.user.email || "").toLowerCase(),
          createdAt:FB.serverTimestamp(), lastAudit:aref.id
        };
        return Promise.all([withQr ? sealFacts(code, facts) : Promise.resolve(null), sealInv(rec),
          sealDetail("doc.issue", { number:number, type:opts.inv.type, total:sum.total, buyer:sum.buyer })]).then(function (z) {
          var sealed = z[0];
          var iref = FB.doc(db, "companies", S.cid, "invoices", id);
          if (c.exists()) tx.update(cref, { n:seq }); else tx.set(cref, { n:1 });
          tx.set(aref, auditData("doc.issue", z[2]));
          tx.set(iref, z[1]);
          // Public record: no customer, no bank, no amounts in readable form - only
          // whether it is issued or cancelled, plus the sealed facts.
          if (withQr) tx.set(FB.doc(db, "verify", vid), {
            cid:S.cid, inv:id, v:2, salt:sealed.salt, iv:sealed.iv, ct:sealed.ct,
            status:"issued", replacedBy:"", issuedAt:FB.serverTimestamp()
          });
          out = { id:id, seq:seq, number:number, verifyId:vid, verifyUrl:withQr ? verifyUrl(vid) : null, verifyCode:code };
        });
      });
    }).then(function () { return out; });
  }
  function listDocs(after) {
    var q = [FB.collection(db, "companies", S.cid, "invoices"), FB.orderBy("createdAt", "desc")];
    if (after) q.push(FB.startAfter(after));
    q.push(FB.limit(40));
    return FB.getDocs(FB.query.apply(null, q)).then(function (r) {
      return Promise.all(r.docs.map(function (d) { return openInv(Object.assign({ id:d.id }, d.data())); }))
        .then(function (rows) { return { rows:rows, last:r.docs[r.docs.length - 1] || null }; });
    });
  }
  function cancelDoc(row, reason) {
    var b = FB.writeBatch(db), a = auditRef(), ref = FB.doc(db, "companies", S.cid, "invoices", row.id);
    return needKey().then(function () {
      return sealDetail("doc.cancel", { number:row.number, reason:reason || "" });
    }).then(function (det) {
      b.set(a, auditData("doc.cancel", det));
      if (!S.enc) {
        b.update(ref, { status:"cancelled", cancelReason:reason || "", cancelledAt:FB.serverTimestamp(), cancelledBy:S.user.uid, lastAudit:a.id });
        return;
      }
      // encrypted: the reason joins the sealed part, so the whole record is written again
      return FB.getDoc(ref).then(function (d) { return openInv(d.data()); }).then(function (full) {
        full.cancelReason = reason || ""; delete full.id;
        return sealInv(Object.assign(full, { status:"cancelled", cancelledAt:FB.serverTimestamp(), cancelledBy:S.user.uid, lastAudit:a.id }));
      }).then(function (rec) { b.set(ref, rec); });
    }).then(function () {
      if (row.verifyId) b.update(FB.doc(db, "verify", row.verifyId), { status:"cancelled" });
      return b.commit();
    });
  }

  // ---------------- customers and products ----------------
  function keyOf(s) { return String(s || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || randId(8); }
  // ---------------- backup: a full copy of the company's online data ----------------
  function allDocs(name, order) {
    var out = [];
    function page(after) {
      var q = [FB.collection(db, "companies", S.cid, name)];
      if (order) q.push(FB.orderBy(order, "asc"));
      if (after) q.push(FB.startAfter(after));
      q.push(FB.limit(300));
      return FB.getDocs(FB.query.apply(null, q)).then(function (r) {
        r.docs.forEach(function (d) { out.push(Object.assign({ _id:d.id }, d.data())); });
        return r.docs.length === 300 ? page(r.docs[r.docs.length - 1]) : out;
      });
    }
    return page(null);
  }
  function plain(v) {
    // Firestore timestamps → ISO text, so the file reads the same everywhere
    if (v && typeof v.toDate === "function") return v.toDate().toISOString();
    if (Array.isArray(v)) return v.map(plain);
    if (v && typeof v === "object") { var o = {}; Object.keys(v).forEach(function (k) { o[k] = plain(v[k]); }); return o; }
    return v;
  }
  function csv(rows, cols) {
    function cell(x) { x = x == null ? "" : String(x); return /[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; }
    return "\ufeff" + [cols.map(function (c) { return cell(c[0]); }).join(",")].concat(rows.map(function (r) {
      return cols.map(function (c) { return cell(typeof c[1] === "function" ? c[1](r) : r[c[1]]); }).join(",");
    })).join("\r\n");
  }
  function backup() {
    if (RANK[S.role] < 3) return Promise.reject(new Error("Only the owner or an admin can download a backup."));
    var jz = window.JSZip ? Promise.resolve() : loadScript("vendor/jszip.min.js");
    return Promise.all([
      jz, FB.getDoc(FB.doc(db, "companies", S.cid)), allDocs("members"), allDocs("settings"), allDocs("customers"),
      allDocs("products"), allDocs("invoices", "createdAt"), allDocs("audit", "at")
    ]).then(function (r) {
      if (S.enc && !S.key) throw lockedErr();
      function each(rows, fn) { return Promise.all(rows.map(function (x) { return fn(x)["catch"](function () { return x; }); })); }
      return Promise.all([
        each(r[3].filter(function (x) { return x._id !== "crypto"; }), function (x) { return x.s ? unseal(x.s).then(function (v) { var o = Object.assign({}, x); delete o.s; o[/^img_/.test(x._id) ? "v" : "p"] = v; return o; }) : Promise.resolve(x); }),
        each(r[4], function (x) { return openRec(x).then(function (v) { return Object.assign({ _id:x._id }, v); }); }),
        each(r[5], function (x) { return openRec(x).then(function (v) { return Object.assign({ _id:x._id }, v); }); }),
        each(r[6], openInv),
        each(r[7], function (x) { return isSealed(x.detail) ? unseal(x.detail).then(function (v) { return Object.assign({}, x, { detail:v }); }) : Promise.resolve(x); })
      ]).then(function (o) { r[3] = o[0]; r[4] = o[1]; r[5] = o[2]; r[6] = o[3]; r[7] = o[4]; return r; });
    }).then(function (r) {
      var data = plain({ exportedAt:new Date(), exportedBy:S.user.email, company:r[1].data(), members:r[2], settings:r[3],
        customers:r[4], products:r[5], invoices:r[6], activityLog:r[7] });
      var zip = new window.JSZip();
      zip.file("README.txt", "Backup of " + S.company.name + " from PDF Workbench, " + new Date().toLocaleString("en-IN") + ".\r\n\r\n" +
        "backup.json   everything: company and bank details, team, customers, products, every invoice with its items, and the activity log\r\n" +
        "invoices.csv  one line per invoice or quotation, opens in Excel\r\n" +
        "customers.csv saved customers, opens in Excel\r\n" +
        "activity.csv  who did what and when\r\n\r\n" +
        "This file contains bank details and customer data. Keep it somewhere safe and don't email it around.\r\n");
      zip.file("backup.json", JSON.stringify(data, null, 2));
      zip.file("invoices.csv", csv(data.invoices, [["Number","number"],["Type","type"],["Date","date"],["Customer","buyer"],["Customer GSTIN","buyerGstin"],
        ["Taxable value","taxable"],["Tax","tax"],["Total","total"],["Status","status"],["Cancel reason","cancelReason"],["Issued at","createdAt"],["Verification code","verifyCode"]]));
      zip.file("customers.csv", csv(data.customers, [["Name","name"],["GSTIN","gstin"],["Address","address"],["State","state"],["Phone","phone"],["Email","email"]]));
      zip.file("activity.csv", csv(data.activityLog, [["When","at"],["Who","email"],["What","action"],["Details", function (a) { return a.detail ? JSON.stringify(a.detail) : ""; }],["Device","ua"]]));
      return zip.generateAsync({ type:"blob", compression:"DEFLATE" }).then(function (blob) {
        var name = shortName(S.company.name).replace(/[^\w .-]+/g, "") + " backup " + new Date().toISOString().slice(0, 10) + ".zip";
        var url = URL.createObjectURL(blob), a = document.createElement("a");
        a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
        log("company.export", { invoices:data.invoices.length, customers:data.customers.length });
        return { name:name, invoices:data.invoices.length };
      });
    });
  }

  function listCustomers() {
    return FB.getDocs(FB.query(FB.collection(db, "companies", S.cid, "customers"), FB.limit(500))).then(function (q) { return Promise.all(q.docs.map(function (d) { return openRec(d.data()); })); });
  }
  function saveCustomer(c) {
    if (!c || !c.name) return Promise.resolve();
    if (!S.enc) return FB.setDoc(FB.doc(db, "companies", S.cid, "customers", keyOf(c.name)), Object.assign({}, c, { updatedAt:FB.serverTimestamp() }), { merge:true });
    return needKey().then(function () { return Promise.all([nameKey(c.name), seal(c)]); }).then(function (x) {
      return FB.setDoc(FB.doc(db, "companies", S.cid, "customers", x[0]), { s:x[1], updatedAt:FB.serverTimestamp() });
    });
  }
  function listProducts() {
    return FB.getDocs(FB.query(FB.collection(db, "companies", S.cid, "products"), FB.limit(500))).then(function (q) { return Promise.all(q.docs.map(function (d) { return openRec(d.data()); })); });
  }
  function saveProducts(items) {
    var list = (items || []).filter(function (it) { return it.desc; }).slice(0, 100);
    if (!list.length) return Promise.resolve();
    if (!S.enc) {
      var b = FB.writeBatch(db);
      list.forEach(function (it) {
        b.set(FB.doc(db, "companies", S.cid, "products", keyOf(it.desc)), { desc:it.desc, hsn:it.hsn || "", unit:it.unit || "", rate:+it.rate || 0, gst:+it.gst || 0, updatedAt:FB.serverTimestamp() }, { merge:true });
      });
      return b.commit();
    }
    return needKey().then(function () {
      return Promise.all(list.map(function (it) {
        var d = { desc:it.desc, hsn:it.hsn || "", unit:it.unit || "", rate:+it.rate || 0, gst:+it.gst || 0 };
        return Promise.all([nameKey(it.desc), seal(d)]);
      }));
    }).then(function (pairs) {
      var b = FB.writeBatch(db);
      pairs.forEach(function (x) { b.set(FB.doc(db, "companies", S.cid, "products", x[0]), { s:x[1], updatedAt:FB.serverTimestamp() }); });
      return b.commit();
    });
  }

  // ---------------- UI: small toast ----------------
  function toast(msg, bad) {
    var t = $("pwcToast");
    if (!t) { t = el("div", { id:"pwcToast", role:"status", "aria-live":"polite" }); document.body.appendChild(t); }
    t.textContent = msg; t.className = "pwc-toast show" + (bad ? " bad" : "");
    clearTimeout(t._h); t._h = setTimeout(function () { t.className = "pwc-toast"; }, bad ? 7000 : 3500);
  }

  // ---------------- UI: styles ----------------
  function css() {
    if ($("pwcCss")) return;
    var s = el("style", { id:"pwcCss" });
    s.textContent = [
      ".pwc-acct{display:inline-flex;align-items:center;gap:8px;border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:999px;padding:5px 12px 5px 6px;font:600 13.5px var(--font-ui);cursor:pointer;max-width:260px}",
      ".pwc-acct:hover{border-color:var(--accent)}",
      ".pwc-acct .av{width:26px;height:26px;border-radius:50%;background:var(--accent-wash);color:var(--accent);display:grid;place-items:center;font-weight:700;font-size:12px;flex:none;overflow:hidden}",
      ".pwc-acct .av img{width:100%;height:100%;object-fit:cover}",
      ".pwc-acct .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".pwc-acct.out{padding:7px 14px}",
      ".pwc-dlg{border:0;border-radius:14px;padding:0;max-width:440px;width:calc(100% - 32px);background:var(--panel);color:var(--ink);box-shadow:var(--shadow)}",
      ".pwc-dlg::backdrop{background:rgba(20,23,28,.45)}",
      ".pwc-dlg .in{padding:24px 24px 20px}",
      ".pwc-dlg h2{font:700 21px var(--font-display);margin:0 0 6px}",
      ".pwc-dlg p{margin:0 0 14px;color:var(--ink-soft);font-size:14px;line-height:1.5}",
      ".pwc-prov{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:10px;padding:11px 14px;font:600 15px var(--font-ui);cursor:pointer;margin-bottom:10px}",
      ".pwc-prov:hover{border-color:var(--accent)}",
      ".pwc-prov svg{width:18px;height:18px;flex:none}",
      ".pwc-or{display:flex;align-items:center;gap:10px;color:var(--ink-soft);font-size:12.5px;margin:6px 0 12px}",
      ".pwc-or::before,.pwc-or::after{content:'';flex:1;height:1px;background:var(--line)}",
      ".pwc-row{display:flex;gap:8px}",
      ".pwc-stack{display:grid;gap:8px}.pwc-stack input[hidden]{display:none}",
      ".pwc-points{margin:0 0 14px;padding-left:18px;color:var(--ink-soft);font-size:13.5px;line-height:1.45}.pwc-points li{margin-bottom:6px}",
      ".pwc-rk{font:600 17px/1.4 ui-monospace,Menlo,Consolas,monospace;letter-spacing:1px;text-align:center;padding:14px;border:1px dashed var(--accent);border-radius:10px;margin:0 0 12px;user-select:all;word-break:break-all}",
      ".pwc-dlg label.pwc-check{display:flex;flex-direction:row;gap:8px;align-items:flex-start;font-size:13.5px;margin:4px 0 12px;cursor:pointer}.pwc-dlg label.pwc-check input{margin-top:3px;flex:none;width:auto}",
      ".pwc-links{display:flex;justify-content:space-between;gap:12px;margin-top:10px;flex-wrap:wrap}",
      ".pwc-links .linkbtn,.pwc-dlg .linkbtn{background:none;border:0;padding:2px 0;color:var(--accent);font:500 13.5px var(--font-ui);cursor:pointer;text-decoration:underline;text-underline-offset:3px}",
      ".pwc-links .linkbtn[hidden]{display:none}",
      ".pwc-row input,.pwc-dlg input,.pwc-dlg select{flex:1;min-width:0;font:400 15px var(--font-ui);color:var(--ink);background:var(--panel);border:1px solid var(--line);border-radius:9px;padding:10px 12px}",
      ".pwc-dlg input:focus,.pwc-dlg select:focus{outline:2px solid var(--accent);border-color:var(--accent)}",
      ".pwc-dlg label{display:block;font-size:13px;font-weight:600;color:var(--ink-soft);margin:0 0 12px}",
      ".pwc-dlg label input{display:block;width:100%;margin-top:5px}",
      ".pwc-msg{font-size:13.5px;margin:10px 0 0;min-height:1em}",
      ".pwc-msg.bad{color:var(--danger)}.pwc-msg.ok{color:var(--ok)}",
      ".pwc-close{position:absolute;top:10px;right:10px;border:0;background:none;color:var(--ink-soft);font-size:22px;cursor:pointer;line-height:1;padding:6px}",
      ".pwc-fine{font-size:12px;color:var(--ink-soft);margin-top:14px;line-height:1.5}",
      ".pwc-menu{position:absolute;right:12px;top:58px;z-index:60;background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow);min-width:260px;padding:8px}",
      ".pwc-menu .who{padding:8px 10px 10px;border-bottom:1px solid var(--line-soft);margin-bottom:6px;font-size:13px;color:var(--ink-soft);line-height:1.45}",
      ".pwc-menu .who b{display:block;color:var(--ink);font-size:14px}",
      ".pwc-menu button{display:block;width:100%;text-align:left;border:0;background:none;color:var(--ink);font:500 14px var(--font-ui);padding:9px 10px;border-radius:8px;cursor:pointer}",
      ".pwc-menu button:hover{background:var(--accent-wash)}",
      ".pwc-menu .co.on{font-weight:700;color:var(--accent)}",
      ".pwc-panel h3{font:700 17px var(--font-display);margin:4px 0 10px}",
      ".pwc-panel .sec{margin-bottom:22px}",
      ".pwc-list{border:1px solid var(--line);border-radius:10px;overflow:hidden;background:var(--panel)}",
      ".pwc-item{display:flex;align-items:center;gap:10px;padding:10px 12px;border-top:1px solid var(--line-soft);font-size:13.5px}",
      ".pwc-item:first-child{border-top:0}",
      ".pwc-item .grow{flex:1;min-width:0}",
      ".pwc-item .t{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".pwc-item .s{color:var(--ink-soft);font-size:12.5px;margin-top:2px;overflow-wrap:anywhere}",
      ".pwc-item select{font:500 13px var(--font-ui);border:1px solid var(--line);border-radius:7px;padding:4px 6px;background:var(--panel);color:var(--ink)}",
      ".pwc-tag{font-size:11.5px;font-weight:700;padding:2px 8px;border-radius:999px;background:var(--accent-wash);color:var(--accent);white-space:nowrap}",
      ".pwc-tag.bad{background:rgba(179,38,30,.1);color:var(--danger)}",
      ".pwc-empty{padding:16px 12px;color:var(--ink-soft);font-size:13.5px}",
      ".pwc-act .when{color:var(--ink-soft);font-size:12px;white-space:nowrap}",
      ".pwc-more{margin-top:10px}",
      ".pwc-toast{position:fixed;left:50%;bottom:22px;transform:translateX(-50%) translateY(20px);opacity:0;pointer-events:none;background:var(--ink);color:var(--panel);padding:10px 16px;border-radius:10px;font:500 14px var(--font-ui);z-index:200;transition:.2s;max-width:calc(100% - 32px)}",
      ".pwc-toast.show{opacity:1;transform:translateX(-50%)}",
      ".pwc-toast.bad{background:var(--danger);color:#fff}",
      ".st-shell.pwc-wide{grid-template-columns:minmax(0,1fr)}",
      ".st-shell.pwc-wide .st-preview{display:none}",
      ".st-shell.pwc-wide .st-form{border-right:0}",
      ".st-shell.pwc-wide .st-form>div{max-width:880px;margin:0 auto}",
      "@media (max-width:720px){.pwc-acct .nm{display:none}.pwc-acct{padding:5px}.pwc-acct.out .nm{display:inline}.pwc-acct.out{padding:7px 12px}}"
    ].join("\n");
    document.head.appendChild(s);
  }

  var G_ICON = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>';
  var MS_ICON = '<svg viewBox="0 0 23 23" aria-hidden="true"><path fill="#f35325" d="M1 1h10v10H1z"/><path fill="#81bc06" d="M12 1h10v10H12z"/><path fill="#05a6f0" d="M1 12h10v10H1z"/><path fill="#ffba08" d="M12 12h10v10H12z"/></svg>';

  function dialog(build) {
    css();
    var d = el("dialog", { "class":"pwc-dlg" }), inner = el("div", { "class":"in", style:"position:relative" });
    inner.appendChild(el("button", { "class":"pwc-close", type:"button", "aria-label":"Close", text:"×", onclick:function () { d.close(); } }));
    d.appendChild(inner); document.body.appendChild(d);
    d.addEventListener("close", function () { d.remove(); });
    build(inner, d);
    d.showModal();
    return d;
  }

  // ---------------- UI: sign in ----------------
  function openSignIn(why) {
    return dialog(function (box, d) {
      var msg = el("p", { "class":"pwc-msg" });
      function bad(e) { msg.className = "pwc-msg bad"; msg.textContent = friendly(e); }
      box.appendChild(el("h2", { text:"Sign in to save online" }));
      box.appendChild(el("p", { text:why || "Keep invoices, customers and company details online, share them with your team, and add a verification QR to every invoice." }));
      box.appendChild(el("button", { "class":"pwc-prov", type:"button", html:G_ICON + "Continue with Google", onclick:function () {
        signInGoogle().then(function () { d.close(); })["catch"](bad);
      } }));
      if (CONFIG && CONFIG.microsoft) box.appendChild(el("button", { "class":"pwc-prov", type:"button", html:MS_ICON + "Continue with Microsoft", onclick:function () {
        signInMicrosoft().then(function () { d.close(); })["catch"](bad);
      } }));
      box.appendChild(el("div", { "class":"pwc-or", text:"or use your email and password" }));
      var mode = "in";
      var em = el("input", { type:"email", placeholder:"you@company.com", autocomplete:"email", "aria-label":"Email address" });
      var pw = el("input", { type:"password", placeholder:"Password", autocomplete:"current-password", "aria-label":"Password" });
      var pw2 = el("input", { type:"password", placeholder:"Type the password again", autocomplete:"new-password", "aria-label":"Repeat password", hidden:true });
      var go = el("button", { "class":"st-btn primary", type:"button", text:"Sign in", style:"width:100%" });
      var forgot = el("button", { "class":"linkbtn", type:"button", text:"Forgot password?" });
      var swap = el("button", { "class":"linkbtn", type:"button", text:"New here? Create an account" });
      function setMode(m) {
        mode = m; msg.className = "pwc-msg"; msg.textContent = "";
        pw2.hidden = m !== "up";
        pw.setAttribute("autocomplete", m === "up" ? "new-password" : "current-password");
        pw.placeholder = m === "up" ? "Choose a password (8 or more characters)" : "Password";
        go.textContent = m === "up" ? "Create account" : "Sign in";
        swap.textContent = m === "up" ? "Have an account? Sign in" : "New here? Create an account";
        forgot.hidden = m === "up";
      }
      function submit() {
        var e = em.value.trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) { bad({ code:"invalid-email" }); return; }
        if (mode === "up") {
          if (pw.value.length < 8) { bad({ code:"weak-password" }); return; }
          if (pw.value !== pw2.value) { msg.className = "pwc-msg bad"; msg.textContent = "The two passwords don't match."; return; }
        } else if (!pw.value) { msg.className = "pwc-msg bad"; msg.textContent = "Enter your password."; return; }
        go.disabled = true; msg.className = "pwc-msg"; msg.textContent = mode === "up" ? "Creating your account…" : "Signing in…";
        (mode === "up" ? signUpPassword(e, pw.value) : signInPassword(e, pw.value)).then(function () {
          d.close();
          if (S.unverified || (auth.currentUser && !auth.currentUser.emailVerified)) openVerify();
        })["catch"](bad).then(function () { go.disabled = false; });
      }
      go.addEventListener("click", submit);
      [em, pw, pw2].forEach(function (i) { i.addEventListener("keydown", function (e) { if (e.key === "Enter") submit(); }); });
      swap.addEventListener("click", function () { setMode(mode === "up" ? "in" : "up"); });
      forgot.addEventListener("click", function () {
        var e = em.value.trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) { msg.className = "pwc-msg bad"; msg.textContent = "Type your email above first, then press Forgot password."; em.focus(); return; }
        forgot.disabled = true;
        resetPassword(e).then(function () { msg.className = "pwc-msg ok"; msg.textContent = "If an account exists for " + e + ", a reset link is on its way. Check spam too."; })
          ["catch"](bad).then(function () { forgot.disabled = false; });
      });
      box.appendChild(el("div", { "class":"pwc-stack" }, [em, pw, pw2, go]));
      box.appendChild(el("div", { "class":"pwc-links" }, [forgot, swap]));
      box.appendChild(msg);
      box.appendChild(el("p", { "class":"pwc-fine", html:"Passwords are handled by Google's Firebase sign-in service and stored only in scrambled form; we can't see them. Company data is stored in Mumbai, India. <a href=\"/privacy.html\" target=\"_blank\" rel=\"noopener\">Privacy</a>" }));
    });
  }

  // ---------------- UI: company encryption ----------------
  function pwField(ph, auto) { return el("input", { type:"password", placeholder:ph, autocomplete:auto || "current-password" }); }
  function msgEl() { return el("p", { "class":"pwc-msg" }); }
  function say(m, text, kind) { m.className = "pwc-msg" + (kind ? " " + kind : ""); m.textContent = text; }
  var migrating = null;
  function resumeMigrate() {
    if (migrating) return migrating;
    toast("Encrypting your saved data…");
    migrating = migrate(function (n) { toast("Encrypting your saved data… " + n + " records done"); }).then(function (n) {
      migrating = null; toast(n ? "All saved data is now encrypted (" + n + " records)." : "All saved data is encrypted."); emit();
    }, function (e) { migrating = null; toast("Encryption paused: " + friendly(e) + " It continues next time you open the company.", true); });
    return migrating;
  }
  function openUnlock() {
    if (!S.enc || S.key || $("pwcUnlock")) return;
    return dialog(function (box, d) {
      d.id = "pwcUnlock";
      var m = msgEl(), mode = "pw";
      box.appendChild(el("h2", { text:"Unlock " + (S.company ? S.company.name : "company data") }));
      var intro = el("p", { text:"This company's invoices, customers and bank details are encrypted. Enter the company password once on this computer. Ask your owner if you don't know it." });
      box.appendChild(intro);
      var f = pwField("Company password");
      var go = el("button", { "class":"st-btn primary", type:"button", text:"Unlock", style:"width:100%" });
      var sw = el("button", { "class":"linkbtn", type:"button", text:"Forgot the password? Use the recovery key" });
      function submit() {
        if (!f.value.trim()) { say(m, "Enter the " + (mode === "pw" ? "company password." : "recovery key."), "bad"); return; }
        go.disabled = true; say(m, "Checking… this takes a second.");
        var p = mode === "pw" ? unlockWith(f.value, false) : unlockWith(f.value, true);
        p.then(function () {
          d.close(); toast("Unlocked on this computer."); emit();
          if (mode === "rk" && S.role === "owner") setTimeout(function () { openChangePassword(true, f.value); }, 200);
          if (S.crypto && !S.crypto.done && RANK[S.role] >= 3) resumeMigrate();
        }, function (e) { say(m, friendly(e), "bad"); }).then(function () { go.disabled = false; });
      }
      go.addEventListener("click", submit);
      f.addEventListener("keydown", function (e) { if (e.key === "Enter") submit(); });
      sw.addEventListener("click", function () {
        mode = mode === "pw" ? "rk" : "pw";
        f.type = mode === "pw" ? "password" : "text"; f.value = "";
        f.placeholder = mode === "pw" ? "Company password" : "Recovery key, like ABCD-EFGH-…";
        sw.textContent = mode === "pw" ? "Forgot the password? Use the recovery key" : "Use the company password instead";
        intro.textContent = mode === "pw" ? "This company's invoices, customers and bank details are encrypted. Enter the company password once on this computer. Ask your owner if you don't know it."
          : "Type the recovery key from the sheet you saved when encryption was turned on." + (S.role === "owner" ? " You'll then choose a new company password." : "");
        say(m, ""); f.focus();
      });
      box.appendChild(el("div", { "class":"pwc-stack" }, [f, go]));
      box.appendChild(el("div", { "class":"pwc-links" }, [sw]));
      box.appendChild(m);
      setTimeout(function () { f.focus(); }, 50);
    });
  }
  function recoverySheet(rk) {
    var txt = "PDF Workbench: recovery key for " + S.company.name + "\r\n\r\n" + rk + "\r\n\r\n" +
      "Created " + new Date().toLocaleString("en-IN") + " by " + S.user.email + ".\r\n\r\n" +
      "Keep this somewhere safe and offline (print it, put it in the office safe).\r\n" +
      "If the company password is ever forgotten, this key is the ONLY way to open the company's invoices again.\r\n" +
      "Nobody else has a copy, not even PDF Workbench.\r\n";
    var url = URL.createObjectURL(new Blob([txt], { type:"text/plain" })), a = document.createElement("a");
    a.href = url; a.download = shortName(S.company.name).replace(/[^\w .-]+/g, "") + " recovery key.txt";
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }
  // the one-time "save your recovery key" screen, used when turning encryption on and when replacing the key
  function showRecovery(box, rk, doneText, onDone, note) {
    box.textContent = "";
    box.appendChild(el("h2", { text:"Save your recovery key" }));
    box.appendChild(el("p", { text:note || "This is the only way back in if the company password is forgotten. It is shown once." }));
    box.appendChild(el("div", { "class":"pwc-rk", text:rk }));
    var dl = el("button", { "class":"st-btn", type:"button", text:"Download it as a file", style:"width:100%;margin-bottom:8px" });
    dl.addEventListener("click", function () { recoverySheet(rk); });
    var ok = el("input", { type:"checkbox" });
    var fin = el("button", { "class":"st-btn primary", type:"button", text:doneText, style:"width:100%", disabled:true });
    ok.addEventListener("change", function () { fin.disabled = !ok.checked; });
    fin.addEventListener("click", onDone);
    box.appendChild(dl);
    box.appendChild(el("label", { "class":"pwc-check" }, [ok, " I've printed or saved the recovery key somewhere safe"]));
    box.appendChild(fin);
  }
  function openNewRecovery() {
    return dialog(function (box, d) {
      var m = msgEl();
      box.appendChild(el("h2", { text:"Make a new recovery key" }));
      box.appendChild(el("p", { text:"The old recovery key stops working as soon as the new one is made. Use this if the old key was shown to anyone, or lost. Your company password stays the same." }));
      var f = pwField("Company password");
      var go = el("button", { "class":"st-btn primary", type:"button", text:"Make a new recovery key", style:"width:100%" });
      function submit() {
        if (!f.value) { say(m, "Enter the company password.", "bad"); return; }
        go.disabled = true; say(m, "Making the new key…");
        newRecoveryKey(f.value).then(function (rk) {
          showRecovery(box, rk, "Done", function () { d.close(); toast("New recovery key saved. The old one no longer works."); },
            "Your new recovery key. The old one no longer works. This one is shown once.");
        }, function (e) { say(m, friendly(e), "bad"); go.disabled = false; });
      }
      go.addEventListener("click", submit);
      f.addEventListener("keydown", function (e) { if (e.key === "Enter") submit(); });
      box.appendChild(el("div", { "class":"pwc-stack" }, [f, go]));
      box.appendChild(m);
      setTimeout(function () { f.focus(); }, 50);
    });
  }
  function openEncrypt() {
    return dialog(function (box, d) {
      var m = msgEl();
      box.appendChild(el("h2", { text:"Turn on encryption" }));
      box.appendChild(el("p", { text:"Invoices, customers, products, bank details and the activity log are locked with a company password before they leave this computer. Nobody without the password can read them, not even us or Google." }));
      box.appendChild(el("ul", { "class":"pwc-points" }, [
        el("li", { text:"Share the password only with staff who should see invoices. Each computer asks for it once." }),
        el("li", { text:"You'll get a recovery key next. Print it and keep it safe: if the password AND the recovery key are lost, the data can't be recovered by anyone." }),
        el("li", { text:"Company name, invoice numbers, dates and the team list stay readable so numbering and sign-in keep working. Activity-log entries made before today stay as they were (the log can't be changed)." })
      ]));
      var p1 = pwField("Company password (at least 10 characters)", "new-password"), p2 = pwField("Type it again", "new-password");
      var go = el("button", { "class":"st-btn primary", type:"button", text:"Next: get the recovery key", style:"width:100%" });
      go.addEventListener("click", function () {
        if (p1.value.length < 10) { say(m, "Use at least 10 characters. A short sentence works well.", "bad"); return; }
        if (p1.value !== p2.value) { say(m, "The two passwords don't match.", "bad"); return; }
        go.disabled = true; say(m, "Setting up… this takes a few seconds.");
        enableEncryption(p1.value).then(function (rk) {
          showRecovery(box, rk, "Done: encrypt my saved data", function () { d.close(); resumeMigrate(); });
        }, function (e) { say(m, friendly(e), "bad"); go.disabled = false; });
      });
      box.appendChild(el("div", { "class":"pwc-stack" }, [p1, p2, go]));
      box.appendChild(m);
    });
  }
  function openChangePassword(fromRecovery, recoveryKey) {
    return dialog(function (box, d) {
      var m = msgEl();
      box.appendChild(el("h2", { text:fromRecovery ? "Choose a new company password" : "Change the company password" }));
      box.appendChild(el("p", { text:"Staff will need the new password on computers that aren't unlocked yet. Computers already unlocked keep working. Do this when someone who knew the password leaves." }));
      var cur = pwField("Current company password"), p1 = pwField("New password (at least 10 characters)", "new-password"), p2 = pwField("Type it again", "new-password");
      var go = el("button", { "class":"st-btn primary", type:"button", text:"Change password", style:"width:100%" });
      go.addEventListener("click", function () {
        if (!fromRecovery && !cur.value) { say(m, "Enter the current password.", "bad"); return; }
        if (p1.value.length < 10) { say(m, "Use at least 10 characters.", "bad"); return; }
        if (p1.value !== p2.value) { say(m, "The two new passwords don't match.", "bad"); return; }
        go.disabled = true; say(m, "Changing…");
        changePassword(fromRecovery ? recoveryKey : cur.value, p1.value, !!fromRecovery).then(function () { d.close(); toast("Company password changed."); },
          function (e) { say(m, friendly(e), "bad"); go.disabled = false; });
      });
      box.appendChild(el("div", { "class":"pwc-stack" }, (fromRecovery ? [] : [cur]).concat([p1, p2, go])));
      box.appendChild(m);
    });
  }

  // ---------------- UI: confirm the email of a new password account ----------------
  function openVerify() {
    if ($("pwcVerify")) return;
    return dialog(function (box, d) {
      d.id = "pwcVerify";
      var msg = el("p", { "class":"pwc-msg" });
      var email = (auth.currentUser && auth.currentUser.email) || "";
      box.appendChild(el("h2", { text:"Confirm your email" }));
      box.appendChild(el("p", { text:"We sent a link to " + email + ". Open that email (check spam too), click the link, then come back here and press the button below." }));
      var done = el("button", { "class":"st-btn primary", type:"button", text:"I've clicked the link", style:"width:100%" });
      done.addEventListener("click", function () {
        done.disabled = true; msg.className = "pwc-msg"; msg.textContent = "Checking…";
        checkVerified().then(function (ok) {
          if (ok) { d.close(); toast("Email confirmed. You're signed in."); return; }
          msg.className = "pwc-msg bad"; msg.textContent = "Not confirmed yet. Click the link in the email first, then press this again.";
        })["catch"](function (e) { msg.className = "pwc-msg bad"; msg.textContent = friendly(e); }).then(function () { done.disabled = false; });
      });
      var again = el("button", { "class":"linkbtn", type:"button", text:"Send the email again" });
      again.addEventListener("click", function () {
        again.disabled = true;
        resendVerify().then(function () { msg.className = "pwc-msg ok"; msg.textContent = "Sent again to " + email + "."; })
          ["catch"](function (e) { msg.className = "pwc-msg bad"; msg.textContent = friendly(e); })
          .then(function () { setTimeout(function () { again.disabled = false; }, 30000); });
      });
      var out = el("button", { "class":"linkbtn", type:"button", text:"Use a different email" });
      out.addEventListener("click", function () { d.close(); signOut().then(function () { openSignIn(); }); });
      box.appendChild(done);
      box.appendChild(el("div", { "class":"pwc-links" }, [again, out]));
      box.appendChild(msg);
    });
  }

  // ---------------- UI: first-time company set-up / invitations ----------------
  function openSetup(prefill) {
    return dialog(function (box, d) {
      var msg = el("p", { "class":"pwc-msg" });
      box.appendChild(el("h2", { text:S.invites.length ? "Join your company" : "Set up your company" }));
      if (S.invites.length) {
        box.appendChild(el("p", { text:"You've been invited to:" }));
        S.invites.forEach(function (inv) {
          box.appendChild(el("div", { "class":"pwc-item", style:"border:1px solid var(--line);border-radius:10px;margin-bottom:8px" }, [
            el("div", { "class":"grow" }, [el("div", { "class":"t", text:inv.companyName || "A company" }), el("div", { "class":"s", text:ROLES[inv.role] + " · invited by " + (inv.invitedBy || "the owner") })]),
            el("button", { "class":"st-btn small", type:"button", text:"Decline", onclick:function () { declineInvite(inv).then(function () { d.close(); openSetup(prefill); }); } }),
            el("button", { "class":"st-btn small primary", type:"button", text:"Join", onclick:function (e) {
              e.target.disabled = true;
              acceptInvite(inv).then(function () { d.close(); toast("You joined " + (inv.companyName || "the company") + "."); })["catch"](function (er) { msg.className = "pwc-msg bad"; msg.textContent = friendly(er); e.target.disabled = false; });
            } })
          ]));
        });
        box.appendChild(el("div", { "class":"pwc-or", text:"or start a new company" }));
      } else {
        box.appendChild(el("p", { text:"One time only. Your company gets its own private space — only people you invite can see it." }));
      }
      var name = el("input", { type:"text", maxlength:120, value:(prefill && prefill.name) || "", placeholder:"Furaise Private Limited" });
      var gst = el("input", { type:"text", maxlength:15, value:(prefill && prefill.gstin) || "", placeholder:"Optional", style:"text-transform:uppercase" });
      box.appendChild(el("label", null, ["Company name", name]));
      box.appendChild(el("label", null, ["GSTIN", gst]));
      var btn = el("button", { "class":"st-btn primary", type:"button", text:"Create company", onclick:function () {
        var n = name.value.trim(); if (!n) { msg.className = "pwc-msg bad"; msg.textContent = "Enter the company name."; return; }
        btn.disabled = true; msg.className = "pwc-msg"; msg.textContent = "Creating…";
        createCompany(n, gst.value.trim()).then(function () { d.close(); toast(n + " is ready. Your company details are now saved online."); })
          ["catch"](function (e) { btn.disabled = false; msg.className = "pwc-msg bad"; msg.textContent = friendly(e); });
      } });
      box.appendChild(btn); box.appendChild(msg);
    });
  }

  // ---------------- UI: account button + menu (in the Create bar) ----------------
  // "Furaise Minerals Private Limited" → "Furaise Minerals" for the button; the full name stays in the menu and on documents
  function shortName(n) {
    var t = String(n || "").replace(/[\s,]+(private|pvt\.?)\s*(limited|ltd\.?)\s*$/i, "").replace(/[\s,]+(limited|ltd\.?|llp|opc)\s*$/i, "").trim();
    return t || String(n || "");
  }
  var menuOpener = null;
  function openMenu() { return menuOpener ? menuOpener() : false; }
  // the home page shows who is signed in without loading the online-accounts code; keep its note current
  listeners.push(function () {
    if (!S.loaded) return;
    try {
      if (S.user && S.company) { localStorage.setItem("pw.acctName", shortName(S.company.name)); localStorage.setItem("pw.acctRole", S.role || ""); }
      else { localStorage.removeItem("pw.acctName"); localStorage.removeItem("pw.acctRole"); }
    } catch (e) {}
  });
  function mountAccount(slot, hooks) {
    css();
    function initials(s) { return String(s || "?").trim().split(/\s+/).map(function (w) { return w[0]; }).join("").slice(0, 2).toUpperCase(); }
    function paint() {
      slot.textContent = "";
      if (!CONFIG) return;
      if (!S.loaded) return;
      if (!S.user) {
        slot.appendChild(el("button", { "class":"pwc-acct out", type:"button", html:'<span class="nm">Sign in</span>', title:"Save invoices online and share with your team", onclick:function () { openSignIn(); } }));
        return;
      }
      if (S.unverified) {
        slot.appendChild(el("button", { "class":"pwc-acct out", type:"button", html:'<span class="nm">Confirm your email</span>', title:"Open the link we emailed you, then confirm here", onclick:function () { openVerify(); } }));
        return;
      }
      if (S.locked) {
        slot.appendChild(el("button", { "class":"pwc-acct out", type:"button", html:'<span class="nm">Unlock company data</span>', title:"Enter the company password", onclick:function () { openUnlock(); } }));
        return;
      }
      var label = S.company ? shortName(S.company.name) : "Set up company";
      var av = el("span", { "class":"av" });
      if (S.user.photoURL) av.appendChild(el("img", { src:S.user.photoURL, alt:"", referrerpolicy:"no-referrer" })); else av.textContent = initials(S.user.displayName || S.user.email);
      var b = el("button", { "class":"pwc-acct", type:"button", "aria-haspopup":"menu", title:(S.company ? S.company.name + "\n" : "") + (S.user.email || "") + (S.role ? " · " + ROLES[S.role] : "") }, [av, el("span", { "class":"nm", text:label })]);
      b.addEventListener("click", function (e) { e.stopPropagation(); if (!S.company) openSetup(hooks.prefill && hooks.prefill()); else toggleMenu(b); });
      slot.appendChild(b);
      menuOpener = function () { if (!S.company || !b.isConnected) return false; if (!$("pwcMenu")) toggleMenu(b); return true; };
    }
    function toggleMenu(anchor) {
      var old = $("pwcMenu"); if (old) { old.remove(); return; }
      var m = el("div", { "class":"pwc-menu", id:"pwcMenu", role:"menu" });
      m.appendChild(el("div", { "class":"who" }, [el("b", { text:S.company.name }), (S.user.email || "") + " · " + ROLES[S.role]]));
      if (S.memberships.length > 1) S.memberships.forEach(function (ms) {
        m.appendChild(el("button", { type:"button", "class":"co" + (ms.cid === S.cid ? " on" : ""), text:ms.companyName || ms.cid, onclick:function () { m.remove(); selectCompany(ms.cid); } }));
      });
      if (hooks.open) {
        m.appendChild(el("button", { type:"button", text:"Saved documents", onclick:function () { m.remove(); hooks.open("docs"); } }));
        if (RANK[S.role] >= 3) m.appendChild(el("button", { type:"button", text:"Team & activity log", onclick:function () { m.remove(); hooks.open("team"); } }));
        if (S.role === "owner" && !S.enc) m.appendChild(el("button", { type:"button", text:"Turn on encryption", onclick:function () { m.remove(); openEncrypt(); } }));
        if (S.role === "owner" && S.enc && S.key) m.appendChild(el("button", { type:"button", text:"Change company password", onclick:function () { m.remove(); openChangePassword(false); } }));
        if (S.role === "owner" && S.enc && S.key) m.appendChild(el("button", { type:"button", text:"Make a new recovery key", onclick:function () { m.remove(); openNewRecovery(); } }));
        if (RANK[S.role] >= 3) m.appendChild(el("button", { type:"button", text:"Download a backup", onclick:function () {
          m.remove(); toast("Preparing the backup…");
          backup().then(function (r) { toast("Backup downloaded: " + r.name + " (" + r.invoices + " documents)."); }, function (e) { toast(friendly(e), true); });
        } }));
      }
      if (S.invites.length) m.appendChild(el("button", { type:"button", text:"Invitations (" + S.invites.length + ")", onclick:function () { m.remove(); openSetup(); } }));
      m.appendChild(el("button", { type:"button", text:"Start another company", onclick:function () { m.remove(); S.invites = S.invites || []; openSetup(); } }));
      m.appendChild(el("button", { type:"button", text:"Sign out", onclick:function () { m.remove(); signOut().then(function () { toast("Signed out. Your work stays in this browser."); }); } }));
      document.body.appendChild(m);
      var r = anchor.getBoundingClientRect(); m.style.top = (r.bottom + 6 + window.scrollY) + "px"; m.style.right = Math.max(8, window.innerWidth - r.right) + "px";
      setTimeout(function () { document.addEventListener("click", function off(e) { if (!m.contains(e.target)) { m.remove(); document.removeEventListener("click", off); } }); }, 0);
    }
    listeners.push(paint);
    paint();
    // after signing in with no company yet, offer set-up straight away
    var offered = false;
    listeners.push(function () { if (S.user && !S.unverified && !S.company && S.loaded && !offered) { offered = true; openSetup(hooks.prefill && hooks.prefill()); } });
  }

  // ---------------- UI: team & activity ----------------
  var ACTIONS = {
    "signin":"signed in", "company.create":"created the company", "company.rename":"renamed the company", "company.domain":"changed the allowed email domain",
    "member.invite":"invited", "member.invite.revoke":"cancelled the invitation for", "member.join":"joined the company", "member.role":"changed the role of",
    "member.remove":"removed", "profile.update":"updated company details", "profile.create":"saved the company details online", "profile.list":"changed the list of business profiles", "profile.bank":"changed bank / UPI details",
    "company.export":"downloaded a backup of all company data", "company.encrypt":"turned on encryption", "company.encrypt.migrate":"encrypted saved records", "company.encrypt.done":"finished encrypting saved data", "company.password":"changed the company password", "company.recovery":"made a new recovery key", "doc.issue":"issued", "doc.cancel":"cancelled", "doc.download":"downloaded", "doc.view":"opened", "customers.view":"opened the customer list"
  };
  function when(ts) {
    if (!ts || !ts.toDate) return "";
    var d = ts.toDate();
    return d.toLocaleDateString("en-IN", { day:"numeric", month:"short", year:"numeric" }) + ", " + d.toLocaleTimeString("en-IN", { hour:"numeric", minute:"2-digit" });
  }
  function device(ua) {
    ua = ua || ""; var b = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
    var o = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iPhone/iPad" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
    return [b, o].filter(Boolean).join(" on ");
  }
  function describe(a) {
    var d = a.detail || {}, v = ACTIONS[a.action] || a.action, extra = "";
    if (a.locked) return (a.email || "Someone") + " " + v + " (details are encrypted; unlock to read them)";
    if (a.action === "doc.issue") extra = (d.type || "document") + " " + (d.number || "") + (d.total != null ? ", ₹" + Number(d.total).toLocaleString("en-IN", { minimumFractionDigits:2, maximumFractionDigits:2 }) : "") + (d.buyer ? " to " + d.buyer : "");
    else if (a.action === "doc.cancel" || a.action === "doc.download" || a.action === "doc.view") extra = (d.number || "") + (d.reason ? " (" + d.reason + ")" : "");
    else if (a.action === "member.invite") extra = (d.email || "") + " as " + (ROLES[d.role] || d.role);
    else if (a.action === "member.invite.revoke" || a.action === "member.remove") extra = d.email || "";
    else if (a.action === "member.role") extra = (d.email || "") + ": " + (ROLES[d.from] || d.from) + " → " + (ROLES[d.to] || d.to);
    else if (a.action === "member.join") extra = "as " + (ROLES[d.role] || d.role);
    else if (a.action === "company.domain") extra = (d.from || "any") + " → " + (d.to || "any");
    else if (a.action === "profile.bank") extra = [d.bankAc ? "account " + (d.bankAc.from || "none") + " → " + (d.bankAc.to || "none") : "", d.bankIfsc ? "IFSC " + (d.bankIfsc.from || "none") + " → " + (d.bankIfsc.to || "none") : "", d.upi ? "UPI " + (d.upi.from || "none") + " → " + (d.upi.to || "none") : ""].filter(Boolean).join("; ");
    else if (a.action === "profile.create") extra = d.profile ? "for " + d.profile : "";
    else if (a.action === "profile.list") extra = d.added ? "(added " + d.added + ")" : d.removed ? "(removed " + d.removed + ")" : "";
    else if (a.action === "profile.update" && d.fields) extra = (d.profile ? "for " + d.profile + " " : "") + "(" + d.fields.join(", ") + ")";
    else if (a.action === "company.export") extra = "(" + (d.invoices || 0) + " documents, " + (d.customers || 0) + " customers)";
    else if (a.action === "signin") extra = d.method ? "with " + d.method : "";
    return (a.email || "Someone") + " " + v + (extra ? " " + extra : "");
  }
  function renderTeam(box) {
    css(); box.textContent = ""; box.className = "pwc-panel";
    var owner = S.role === "owner";
    // members
    var secM = el("div", { "class":"sec" }, [el("h3", { text:"People in " + S.company.name })]);
    var list = el("div", { "class":"pwc-list" }, [el("div", { "class":"pwc-empty", text:"Loading…" })]);
    secM.appendChild(list); box.appendChild(secM);
    function paintMembers() {
      Promise.all([listMembers(), owner ? listInvites() : Promise.resolve([])]).then(function (r) {
        list.textContent = "";
        r[0].sort(function (a, b) { return RANK[b.role] - RANK[a.role]; }).forEach(function (m) {
          var me = m.uid === S.user.uid, roleEl;
          if (owner && !me && m.role !== "owner") {
            roleEl = el("select", { "aria-label":"Role for " + m.email });
            ["admin", "staff", "viewer"].forEach(function (k) { roleEl.appendChild(el("option", { value:k, text:ROLES[k], selected:m.role === k })); });
            roleEl.addEventListener("change", function () {
              changeRole(m, roleEl.value).then(function () { toast(m.email + " is now " + ROLES[roleEl.value] + "."); m.role = roleEl.value; })
                ["catch"](function (e) { toast(friendly(e), true); roleEl.value = m.role; });
            });
          } else roleEl = el("span", { "class":"pwc-tag", text:ROLES[m.role] + (me ? " (you)" : "") });
          var row = el("div", { "class":"pwc-item" }, [el("div", { "class":"grow" }, [el("div", { "class":"t", text:m.name || m.email }), el("div", { "class":"s", text:m.email })]), roleEl]);
          if (owner && !me && m.role !== "owner") row.appendChild(el("button", { "class":"st-btn small danger", type:"button", text:"Remove", onclick:function () {
            if (!window.confirm("Remove " + m.email + " from " + S.company.name + "? They lose access immediately.")) return;
            removeMember(m).then(function () { toast(m.email + " was removed."); paintMembers(); })["catch"](function (e) { toast(friendly(e), true); });
          } }));
          list.appendChild(row);
        });
        r[1].forEach(function (iv) {
          list.appendChild(el("div", { "class":"pwc-item" }, [
            el("div", { "class":"grow" }, [el("div", { "class":"t", text:iv.email }), el("div", { "class":"s", text:"Invited as " + ROLES[iv.role] + " — they join by signing in with this email" })]),
            el("span", { "class":"pwc-tag", text:"Invited" }),
            el("button", { "class":"st-btn small", type:"button", text:"Cancel", onclick:function () { revokeInvite(iv.email).then(paintMembers)["catch"](function (e) { toast(friendly(e), true); }); } })
          ]));
        });
      })["catch"](function (e) { list.innerHTML = ""; list.appendChild(el("div", { "class":"pwc-empty", text:friendly(e) })); });
    }
    paintMembers();
    if (owner) {
      var em = el("input", { type:"email", placeholder:"name@company.com", "aria-label":"Email to invite" });
      var role = el("select", { "aria-label":"Role" });
      ["staff", "admin", "viewer"].forEach(function (k) { role.appendChild(el("option", { value:k, text:ROLES[k] })); });
      var help = el("p", { "class":"st-hint", text:ROLE_HELP.staff });
      role.addEventListener("change", function () { help.textContent = ROLE_HELP[role.value]; });
      var add = el("button", { "class":"st-btn primary", type:"button", text:"Invite", onclick:function () {
        add.disabled = true;
        invite(em.value, role.value).then(function () { toast("Invitation saved. Ask " + em.value.trim() + " to open this site and sign in with that email."); em.value = ""; paintMembers(); })
          ["catch"](function (e) { toast(friendly(e), true); }).then(function () { add.disabled = false; });
      } });
      secM.appendChild(el("div", { "class":"pwc-row", style:"margin-top:12px;flex-wrap:wrap" }, [em, role, add]));
      secM.appendChild(help);
      // domain lock
      var secD = el("div", { "class":"sec" }, [el("h3", { text:"Who can join" })]);
      var dom = el("input", { type:"text", placeholder:"furaise.com", value:S.company.domain || "", "aria-label":"Allowed email domain" });
      secD.appendChild(el("p", { "class":"st-hint", style:"margin:0 0 8px", text:"Lock the company to your own email domain. When set, only addresses ending in @your-domain can be invited or join. Leave empty to allow any email." }));
      secD.appendChild(el("div", { "class":"pwc-row" }, [dom, el("button", { "class":"st-btn", type:"button", text:"Save", onclick:function () {
        setDomain(dom.value).then(function () { toast(dom.value.trim() ? "Only @" + S.company.domain + " addresses can join now." : "Any email can be invited now."); })["catch"](function (e) { toast(friendly(e), true); });
      } })]));
      box.appendChild(secD);
    }
    // activity log
    var secA = el("div", { "class":"sec" }, [el("h3", { text:"Activity log" }),
      el("p", { "class":"st-hint", style:"margin:0 0 8px", text:"Every sign-in, document and change is recorded with the person, time and device. Nobody — not even the owner — can edit or delete these entries." })]);
    var alist = el("div", { "class":"pwc-list" }, [el("div", { "class":"pwc-empty", text:"Loading…" })]);
    var more = el("button", { "class":"st-btn small pwc-more", type:"button", text:"Show older", hidden:true });
    secA.appendChild(alist); secA.appendChild(more); box.appendChild(secA);
    var cursor = null, first = true;
    function page() {
      more.disabled = true;
      listAudit(cursor).then(function (r) {
        if (first) { alist.textContent = ""; first = false; }
        if (!r.rows.length && !cursor) alist.appendChild(el("div", { "class":"pwc-empty", text:"Nothing recorded yet." }));
        r.rows.forEach(function (a) {
          alist.appendChild(el("div", { "class":"pwc-item pwc-act" }, [
            el("div", { "class":"grow" }, [el("div", { "class":"t", style:"white-space:normal", text:describe(a) }), el("div", { "class":"s", text:device(a.ua) })]),
            el("span", { "class":"when", text:when(a.at) })
          ]));
        });
        cursor = r.last; more.hidden = r.rows.length < 50; more.disabled = false;
      })["catch"](function (e) { alist.textContent = ""; alist.appendChild(el("div", { "class":"pwc-empty", text:friendly(e) })); });
    }
    more.addEventListener("click", page);
    page();
  }

  // ---------------- UI: saved documents ----------------
  function renderDocs(box, hooks) {
    css(); box.textContent = ""; box.className = "pwc-panel";
    var sec = el("div", { "class":"sec" }, [el("h3", { text:"Saved documents" }),
      el("p", { "class":"st-hint", style:"margin:0 0 8px", text:"Everything issued in " + S.company.name + ", newest first. Numbers are given out in order and never reused." })]);
    var list = el("div", { "class":"pwc-list" }, [el("div", { "class":"pwc-empty", text:"Loading…" })]);
    var more = el("button", { "class":"st-btn small pwc-more", type:"button", text:"Show older", hidden:true });
    sec.appendChild(list); sec.appendChild(more); box.appendChild(sec);
    var cursor = null, first = true, canCancel = RANK[S.role] >= 3;
    var TYPE = { invoice:"Tax invoice", quotation:"Quotation", proforma:"Proforma" };
    function page() {
      listDocs(cursor).then(function (r) {
        if (first) { list.textContent = ""; first = false; }
        if (!r.rows.length && !cursor) list.appendChild(el("div", { "class":"pwc-empty", text:"No documents yet. Download an invoice or quotation and it appears here." }));
        r.rows.forEach(function (row) {
          var cancelled = row.status === "cancelled";
          var acts = el("div", { style:"display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end" });
          acts.appendChild(el("button", { "class":"st-btn small", type:"button", text:"Download", onclick:function () { hooks.redownload(row); } }));
          if (row.type === "invoice" && !cancelled && hooks.startLoad) acts.appendChild(el("button", { "class":"st-btn small", type:"button", text:"Start load", title:"Start a load packet with this invoice already attached", onclick:function () { hooks.startLoad(row); } }));
          if (row.type !== "invoice" && !cancelled && RANK[S.role] >= 2) acts.appendChild(el("button", { "class":"st-btn small", type:"button", text:"Make invoice", title:"Start a tax invoice with the same customer and items", onclick:function () { hooks.convert(row); } }));
          if (!cancelled && row.verifyCode) acts.appendChild(el("button", { "class":"st-btn small", type:"button", text:"Copy code", title:"Verification code to share with your customer", onclick:function () {
            var msg = "Verification code for " + row.number + ": " + row.verifyCode;
            (navigator.clipboard ? navigator.clipboard.writeText(row.verifyCode) : Promise.reject()).then(function () { toast("Code copied: " + row.verifyCode); }, function () { window.prompt(msg, row.verifyCode); });
          } }));
          if (!cancelled && row.verifyId) acts.appendChild(el("button", { "class":"st-btn small", type:"button", text:"Copy link", title:"Verification page link", onclick:function () {
            var url = verifyUrl(row.verifyId);
            (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () { toast("Verification link copied."); }, function () { window.prompt("Verification link:", url); });
          } }));
          if (canCancel && !cancelled) acts.appendChild(el("button", { "class":"st-btn small danger", type:"button", text:"Cancel", onclick:function () {
            var why = window.prompt("Cancel " + row.number + "? It stays on record as cancelled and its QR shows \"Cancelled\".\n\nReason:");
            if (why === null) return;
            cancelDoc(row, why).then(function () { toast(row.number + " cancelled."); first = true; cursor = null; page(); })["catch"](function (e) { toast(friendly(e), true); });
          } }));
          list.appendChild(el("div", { "class":"pwc-item", style:"flex-wrap:wrap" }, [
            el("div", { "class":"grow" }, [
              el("div", { "class":"t" }, [row.number + "  ", el("span", { "class":"pwc-tag" + (cancelled ? " bad" : ""), text:cancelled ? "Cancelled" : TYPE[row.type] || row.type })]),
              el("div", { "class":"s", text:(row.buyer || "No customer") + " · ₹" + Number(row.total || 0).toLocaleString("en-IN", { minimumFractionDigits:2, maximumFractionDigits:2 }) + " · " + row.date + " · by " + (row.createdByEmail || "") }),
              row.verifyCode && !cancelled ? el("div", { "class":"s" }, ["Verification code: ", el("b", { text:row.verifyCode, style:"letter-spacing:1px;user-select:all" })]) : null
            ]), acts
          ]));
        });
        cursor = r.last; more.hidden = r.rows.length < 40;
      })["catch"](function (e) { list.textContent = ""; list.appendChild(el("div", { "class":"pwc-empty", text:friendly(e) })); });
    }
    more.addEventListener("click", page);
    page();
  }

  window.PWCloud = {
    init:init, prepare:prepare, configured:function () { return !!CONFIG; }, state:function () { return S; },
    on:function (f) { listeners.push(f); }, active:function () { return !!(S.user && S.cid); },
    can:function (r) { return !!S.role && RANK[S.role] >= RANK[r]; },
    signIn:openSignIn, verify:openVerify, setup:openSetup, signOut:signOut, mountAccount:mountAccount, openMenu:openMenu, shortName:shortName, backup:backup, ready:function () { return !!(S.loaded && S.user && S.company); },
    loadProfile:loadProfile, loadProfiles:loadProfiles, saveProfile:saveProfile, saveProfileIndex:saveProfileIndex, peekNumber:peekNumber, issue:issue, log:log,
    listCustomers:listCustomers, saveCustomer:saveCustomer, listProducts:listProducts, saveProducts:saveProducts,
    renderTeam:renderTeam, renderDocs:renderDocs, listDocs:listDocs, toast:toast, friendly:friendly, unlock:function () { return openUnlock(); }, SITE:SITE, verifyUrl:verifyUrl
  };
  // automated tests only: never set on the live site
  if (window.PW_TEST === "cloud") window.PWCloud._t = {
    use:function (fb, d) { FB = fb; db = d; }, enableEncryption:enableEncryption, migrate:migrate, unlockWith:unlockWith, loadCrypto:loadCrypto,
    changePassword:changePassword, keyClear:keyClear, cancelDoc:cancelDoc, backup:backup, listAudit:listAudit, openEncrypt:openEncrypt, openUnlock:openUnlock, newRecoveryKey:newRecoveryKey
  };
})();
