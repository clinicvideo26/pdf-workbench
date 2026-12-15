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

  function friendly(e) {
    var c = (e && e.code) || "", m = (e && e.message) || String(e);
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
  function reset() { S.memberships = []; S.invites = []; S.cid = null; S.company = null; S.role = null; }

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
        var key = "pw.signedlog." + cid + "." + S.user.uid;
        try { if (!sessionStorage.getItem(key)) { sessionStorage.setItem(key, "1"); log("signin", { method:providerName() }); } } catch (e) {}
        emit();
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
  function signOut() { lsSet("pw.cid", null); return FB.signOut(auth); }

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
    return FB.setDoc(r, auditData(action, detail)).then(function () { return r.id; })["catch"](function (e) { console.warn("log failed", e); return null; });
  }
  // write one or more documents together with a fresh log entry (the rules require it)
  function loggedWrite(action, detail, writes) {
    var b = FB.writeBatch(db), a = auditRef();
    b.set(a, auditData(action, detail));
    writes.forEach(function (w) {
      var data = Object.assign({}, w.data, { lastAudit:a.id });
      if (w.merge) b.set(w.ref, data, { merge:true }); else if (w.update) b.update(w.ref, data); else b.set(w.ref, data);
    });
    return b.commit().then(function () { return a.id; });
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
    return FB.getDocs(FB.query.apply(null, q)).then(function (r) { return { rows:r.docs.map(function (d) { return d.data(); }), last:r.docs[r.docs.length - 1] || null }; });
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
      var docs = {}, list = null;
      q.docs.forEach(function (d) { docs[d.id] = d.data(); });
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
      writes.push({ ref:FB.doc(db, "companies", S.cid, "settings", sid(id)), data:{ p:plain, updatedAt:FB.serverTimestamp(), updatedBy:S.user.uid } });
      SENSITIVE.forEach(function (k) { if ((plain[k] || "") !== (prev[k] || "")) changed.push(k); });
    }
    IMG_KEYS.forEach(function (k) {
      var v = profile[k] || null;
      if (JSON.stringify(v) === JSON.stringify(prev[k] || null)) return;
      if (v && JSON.stringify(v).length > 900000) { toast("The " + k + " image is too large to save online. Use a smaller image.", true); return; }
      writes.push({ ref:FB.doc(db, "companies", S.cid, "settings", iid(id, k)), data:{ v:v } });
      changed.push(k);
    });
    if (!writes.length) return Promise.resolve(false);
    var detail = { fields:changed.slice(0, 20), profile:plain.name || id };
    if (changed.indexOf("bankAc") >= 0) detail.bankAc = { from:mask(prev.bankAc), to:mask(plain.bankAc) };
    if (changed.indexOf("bankIfsc") >= 0) detail.bankIfsc = { from:prev.bankIfsc || "", to:plain.bankIfsc || "" };
    if (changed.indexOf("upi") >= 0) detail.upi = { from:prev.upi || "", to:plain.upi || "" };
    var action = first ? "profile.create" : (detail.bankAc || detail.bankIfsc || detail.upi) ? "profile.bank" : "profile.update";
    if (first) detail = { fields:changed.slice(0, 20), profile:plain.name || id };
    return loggedWrite(action, detail, writes).then(function () {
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
        return (withQr ? sealFacts(code, facts) : Promise.resolve(null)).then(function (sealed) {
          var iref = FB.doc(db, "companies", S.cid, "invoices", id);
          if (c.exists()) tx.update(cref, { n:seq }); else tx.set(cref, { n:1 });
          tx.set(aref, auditData("doc.issue", { number:number, type:opts.inv.type, total:sum.total, buyer:sum.buyer }));
          tx.set(iref, {
            cid:S.cid, series:opts.series, seq:seq, number:number, type:opts.inv.type, status:"issued",
            date:opts.inv.date, buyer:sum.buyer, buyerGstin:sum.buyerGstin || "", total:sum.total, taxable:sum.taxable, tax:sum.tax,
            data:JSON.parse(JSON.stringify(Object.assign({}, opts.inv, { number:number }))),
            verifyId:vid, verifyCode:code, payments:[], files:[], createdBy:S.user.uid, createdByEmail:(S.user.email || "").toLowerCase(),
            createdAt:FB.serverTimestamp(), lastAudit:aref.id
          });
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
    return FB.getDocs(FB.query.apply(null, q)).then(function (r) { return { rows:r.docs.map(function (d) { return Object.assign({ id:d.id }, d.data()); }), last:r.docs[r.docs.length - 1] || null }; });
  }
  function cancelDoc(row, reason) {
    var b = FB.writeBatch(db), a = auditRef();
    b.set(a, auditData("doc.cancel", { number:row.number, reason:reason || "" }));
    b.update(FB.doc(db, "companies", S.cid, "invoices", row.id), { status:"cancelled", cancelReason:reason || "", cancelledAt:FB.serverTimestamp(), cancelledBy:S.user.uid, lastAudit:a.id });
    if (row.verifyId) b.update(FB.doc(db, "verify", row.verifyId), { status:"cancelled" });
    return b.commit();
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
    return FB.getDocs(FB.query(FB.collection(db, "companies", S.cid, "customers"), FB.limit(500))).then(function (q) { return q.docs.map(function (d) { return d.data(); }); });
  }
  function saveCustomer(c) {
    if (!c || !c.name) return Promise.resolve();
    return FB.setDoc(FB.doc(db, "companies", S.cid, "customers", keyOf(c.name)), Object.assign({}, c, { updatedAt:FB.serverTimestamp() }), { merge:true });
  }
  function listProducts() {
    return FB.getDocs(FB.query(FB.collection(db, "companies", S.cid, "products"), FB.limit(500))).then(function (q) { return q.docs.map(function (d) { return d.data(); }); });
  }
  function saveProducts(items) {
    var b = FB.writeBatch(db), n = 0;
    (items || []).forEach(function (it) {
      if (!it.desc || n > 100) return; n++;
      b.set(FB.doc(db, "companies", S.cid, "products", keyOf(it.desc)), { desc:it.desc, hsn:it.hsn || "", unit:it.unit || "", rate:+it.rate || 0, gst:+it.gst || 0, updatedAt:FB.serverTimestamp() }, { merge:true });
    });
    return n ? b.commit() : Promise.resolve();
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
    "company.export":"downloaded a backup of all company data", "doc.issue":"issued", "doc.cancel":"cancelled", "doc.download":"downloaded", "doc.view":"opened", "customers.view":"opened the customer list"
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
    renderTeam:renderTeam, renderDocs:renderDocs, listDocs:listDocs, toast:toast, friendly:friendly, SITE:SITE, verifyUrl:verifyUrl
  };
})();
