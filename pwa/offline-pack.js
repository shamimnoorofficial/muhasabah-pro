/* MHSOffline — the offline library. Every reading text downloads as a whole in one go and is kept on
 * this device (IndexedDB, plus the "mhs-library" cache for alternative Quran scripts), in exactly
 * the same records the Quran, Hadith and Seerah readers already read, so they open instantly offline.
 *  - Quran: the Arabic text and the reader's translation are 2 requests for all 114 surahs.
 *  - Indo-Pak / Tajweed / Imla'i script: 1 request for the whole Quran.
 *  - Hadith: 2 requests per book (translation + Arabic), split into chapters on the device.
 *  - Seerah: the English book in 1 request; translations in bundles of 100 pages.
 * Small essentials (Quran, the two 40-hadith books, the English Seerah) are fetched automatically in
 * the background after install when the connection is not metered; large hadith books are one tap
 * each or "Download everything". Downloads ask the browser to keep this storage (persist), so it is
 * not cleared when the device runs low on space. Downloads are never repeated once complete. */
(function () {
  "use strict";
  if (window.MHSOffline) return;
  var QAPI = "https://api.alquran.cloud/v1/quran/", HAPI = "https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/", VAPI = "https://api.quran.com/api/v4/quran/verses/";
  var BISM = /^بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ\s*/;
  var RASM_SRC = { indopak: "indopak", tajweed: "uthmani_tajweed", imlaei: "imlaei" };
  var AUTO_KEY = "mhs:offline:auto";

  function X() { return window.MHSX; }
  function lang() { try { return X().lang(); } catch (e) { return document.documentElement.lang || "en"; } }
  function tr(en, bn, ar) { var l = lang(); return l === "bn" ? bn : l === "ar" ? (ar || en) : en; }
  function num(n) { try { return X().num(n); } catch (e) { return String(n); } }
  function el(tag, attrs, kids) { return X().el(tag, attrs, kids); }
  function store() { return window.MHS && window.MHS.get && window.MHS.set ? window.MHS : null; }
  function get(k) { var s = store(); return s ? s.get(k).catch(function () { return null; }) : Promise.resolve(null); }
  function put(k, v) { var s = store(); return s ? s.set(k, v) : Promise.reject(Error("storage")); }
  function json(url) { return fetch(url).then(function (r) { if (!r.ok) throw Error("http " + r.status); return r.json(); }); }
  function mb(bytes) { return (bytes / 1048576 >= 10 ? Math.round(bytes / 1048576) : Math.round(bytes / 104857.6) / 10) + " MB"; }
  function size(bytes) { return "≈ " + num(mb(bytes).split(" ")[0]) + " MB"; }

  /* ---------- Quran ---------- */
  function quranEdition() { var l = lang(); return l === "bn" ? "bn.bengali" : l === "ar" ? "" : "en.sahih"; }
  async function quran() {
    var ed = quranEdition(), tag = ed || "ar", mark = "offline:quran:" + tag;
    if (await get(mark)) return;
    var parts = await Promise.all(["quran-uthmani"].concat(ed ? [ed] : []).map(function (e) { return json(QAPI + e); }));
    var ar = parts[0].data && parts[0].data.surahs, tl = parts[1] && parts[1].data && parts[1].data.surahs;
    if (!Array.isArray(ar) || ar.length !== 114 || (ed && (!Array.isArray(tl) || tl.length !== 114))) throw Error("quran");
    for (var i = 0; i < 114; i++) {
      var s = ar[i], n = s.number, t = tl && tl[i];
      await put("quran:" + n + ":" + tag, { n: n, ayahs: s.ayahs.map(function (a, y) {
        var text = a.text;
        if (y === 0 && n !== 1 && n !== 9) text = text.normalize("NFC").replace(BISM, "");
        return { a: a.numberInSurah, ar: text, tr: t && t.ayahs[y] ? t.ayahs[y].text : "" };
      }) });
    }
    await put(mark, { at: Date.now() });
  }
  function currentRasm() { try { return window.MHSRasm.get(); } catch (e) { return "uthmani"; } }
  /* Alternative scripts are stored per surah in the same cache entries the reader looks up. */
  async function rasm(kind) {
    var src = RASM_SRC[kind || currentRasm()], mark = "offline:rasm:" + src;
    if (!src || !("caches" in window) || await get(mark)) return;
    var j = await json(VAPI + src), by = {};
    (j.verses || []).forEach(function (v) { var c = Number(String(v.verse_key).split(":")[0]); (by[c] = by[c] || []).push(v); });
    if (Object.keys(by).length !== 114) throw Error("rasm");
    var cache = await caches.open("mhs-library");
    for (var c = 1; c <= 114; c++) await cache.put(VAPI + src + "?chapter_number=" + c, new Response(JSON.stringify({ verses: by[c] }), { headers: { "Content-Type": "application/json" } }));
    await put(mark, { at: Date.now() });
  }

  /* ---------- Hadith ---------- */
  function hadithEdition(id) { return (lang() === "bn" ? "ben-" : "eng-") + id; }
  function books() { return (window.MHSHadith && window.MHSHadith.books) || []; }
  async function hadith(id) {
    var ed = hadithEdition(id), mark = "offline:hadith:" + ed;
    if (await get(mark)) return;
    if (window.MHSHadith && window.MHSHadith.chapters) await window.MHSHadith.chapters();
    var r = await Promise.all([json(HAPI + "editions/" + ed + ".min.json"), json(HAPI + "editions/ara-" + id + ".min.json").catch(function () { return null; })]);
    var book = r[0], arabic = {}, meta = book.metadata || {}, names = meta.sections || {}, ranges = meta.section_details || {}, by = {};
    if (r[1] && r[1].hadiths) r[1].hadiths.forEach(function (u) { arabic[u.hadithnumber] = u.text; });
    (book.hadiths || []).forEach(function (u) { var b = u.reference && u.reference.book; if (b) (by[b] = by[b] || []).push(u); });
    var sections = Object.keys(names).filter(function (k) { return k !== "0" && names[k]; });
    if (!sections.length) throw Error("hadith");
    for (var i = 0; i < sections.length; i++) {
      var k = sections[i], list = by[k], d = ranges[k];
      // Books whose hadith carry no chapter reference fall back to the chapter's number range.
      if (!list && d) list = (book.hadiths || []).filter(function (u) { return u.hadithnumber >= d.hadithnumber_first && u.hadithnumber <= d.hadithnumber_last; });
      await put("hadith:" + ed + ":" + k, { name: names[k] || "", items: (list || []).map(function (u) {
        return { n: u.hadithnumber, ar: arabic[u.hadithnumber] || "", tr: u.text || "",
          grade: (u.grades || []).map(function (g) { return g.grade; }).filter(function (g, x, all) { return g && all.indexOf(g) === x; }).slice(0, 2).join(" · "),
          ref: u.reference ? "Book " + u.reference.book + ", Hadith " + u.reference.hadith : "" };
      }) });
    }
    await put(mark, { at: Date.now() });
  }

  /* ---------- Seerah ---------- */
  function seerahLang() { try { return window.MHSSeerah.readLang(); } catch (e) { return lang(); } }
  function seerah(l, progress, stopped) {
    if (!window.MHSSeerah || !window.MHSSeerah.downloadAll) return Promise.reject(Error("seerah"));
    return window.MHSSeerah.downloadAll(l, progress, stopped).then(function (ok) { if (!ok) throw Error("stopped"); });
  }

  /* ---------- Catalogue ---------- */
  function items() {
    var list = [], r = currentRasm(), sl = seerahLang();
    list.push({ id: "quran", group: "quran", title: tr("Quran · all 114 surahs", "কুরআন · সব ১১৪ সূরা", "القرآن · ١١٤ سورة"),
      sub: tr("Arabic text with the translation in your language", "আরবি লেখা ও আপনার ভাষার অনুবাদ", "النص العربي مع الترجمة"), bytes: lang() === "ar" ? 2.2e6 : 5e6,
      done: function () { return get("offline:quran:" + (quranEdition() || "ar")).then(Boolean); }, run: quran, auto: true });
    if (RASM_SRC[r]) list.push({ id: "rasm", group: "quran", title: tr("Quran script: ", "কুরআনের লিপি: ", "رسم المصحف: ") + ({ indopak: "Indo-Pak", tajweed: tr("Tajweed", "তাজবীদ", "التجويد"), imlaei: tr("Imla'i", "ইমলায়ী", "الإملائي") })[r],
      sub: tr("The script you chose in the reader", "রিডারে বেছে নেওয়া লিপি", "الرسم المختار في القارئ"), bytes: r === "tajweed" ? 4e6 : 1.8e6,
      done: function () { return get("offline:rasm:" + RASM_SRC[r]).then(Boolean); }, run: function () { return rasm(r); }, auto: true });
    list.push({ id: "seerah-en", group: "seerah", title: tr("Seerah · The Sealed Nectar (English)", "সীরাহ · আর-রাহীকুল মাখতূম (ইংরেজি)", "السيرة · الرحيق المختوم (الإنجليزية)"),
      sub: tr("The whole book with search", "পুরো বই, খোঁজার সুবিধাসহ", "الكتاب كاملاً مع البحث"), bytes: 1.6e6,
      done: function () { return window.MHSSeerah ? window.MHSSeerah.offlineReady("en") : Promise.resolve(false); }, run: function (p, s) { return seerah("en", p, s); }, auto: true });
    if (sl !== "en") list.push({ id: "seerah-tr", group: "seerah", title: tr("Seerah · ", "সীরাহ · ", "السيرة · ") + (window.MHSSeerah ? window.MHSSeerah.langName(sl) : sl) + tr(" translation", " অনুবাদ", ""),
      sub: tr("Pages not translated yet are translated during the download", "যে পৃষ্ঠার অনুবাদ এখনো হয়নি, ডাউনলোডের সময় সেটি অনুবাদ হবে", "تُترجم الصفحات غير المترجمة أثناء التنزيل"), bytes: 4e6,
      done: function () { return window.MHSSeerah ? window.MHSSeerah.offlineReady(sl) : Promise.resolve(false); }, run: function (p, s) { return seerah(sl, p, s); } });
    books().forEach(function (b) {
      var small = b.count < 100;
      list.push({ id: "hadith-" + b.id, group: "hadith", title: b[lang()] || b.en,
        sub: num(b.count) + tr(" hadith · Arabic and translation", "টি হাদিস · আরবি ও অনুবাদ", " حديث · العربية والترجمة"), bytes: b.count * (lang() === "bn" ? 3300 : 2000),
        done: function () { return get("offline:hadith:" + hadithEdition(b.id)).then(Boolean); }, run: function () { return hadith(b.id); }, auto: small });
    });
    return list;
  }

  /* ---------- Queue: one download at a time, shared by the panel and the background ---------- */
  var queue = [], active = null, listeners = [], state = {};
  function notify() { listeners = listeners.filter(function (f) { try { return f() !== false; } catch (e) { return false; } }); }
  function persist() { try { if (navigator.storage && navigator.storage.persist) return navigator.storage.persisted().then(function (p) { return p || navigator.storage.persist(); }).catch(function () { return false; }); } catch (e) {} return Promise.resolve(false); }
  function enqueue(item, quiet) {
    if (state[item.id] === "queued" || state[item.id] === "running") return;
    state[item.id] = "queued"; queue.push({ item: item, quiet: quiet }); notify(); pump();
  }
  async function pump() {
    if (active || !queue.length) return;
    var job = queue.shift(); active = job;
    var it = job.item; state[it.id] = "running"; state[it.id + ":p"] = ""; notify();
    try {
      if (await it.done()) state[it.id] = "done";
      else {
        await it.run(function (n, total) { state[it.id + ":p"] = num(n) + " / " + num(total); notify(); });
        state[it.id] = "done";
      }
    } catch (e) { state[it.id] = job.quiet ? "" : "failed"; }
    active = null; notify(); pump();
  }

  /* ---------- Background: essentials after install, on unmetered connections only ---------- */
  function autoOn() { try { return localStorage.getItem(AUTO_KEY) !== "0"; } catch (e) { return true; } }
  function unmetered() {
    var c = navigator.connection;
    if (!c) return true;
    if (c.saveData) return false;
    if (c.type && /cellular|bluetooth|wimax/.test(c.type)) return false;
    return !/(^|-)2g$/.test(c.effectiveType || "");
  }
  function installed() { try { return matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: window-controls-overlay)").matches || navigator.standalone === true; } catch (e) { return false; } }
  function background() {
    if (!autoOn() || !navigator.onLine || !store() || !navigator.serviceWorker || !navigator.serviceWorker.controller) return;
    var list = items().filter(function (i) { return i.auto; });
    // The two 40-hadith books are tiny: always kept. The rest waits for Wi-Fi or another unmetered network.
    if (!unmetered()) list = list.filter(function (i) { return i.bytes < 300000; });
    if (!list.length) return;
    if (installed()) persist();
    list.forEach(function (i) { enqueue(i, true); });
  }
  function scheduleBackground() {
    var go = function () { (window.requestIdleCallback || function (f) { setTimeout(f, 1); })(background, { timeout: 10000 }); };
    var start = function () { setTimeout(go, 8000); };
    if (document.readyState === "complete") start(); else window.addEventListener("load", start, { once: true });
    window.addEventListener("online", function () { setTimeout(go, 3000); });
  }

  /* ---------- Panel ---------- */
  function usage() {
    var s = navigator.storage;
    if (!s || !s.estimate) return Promise.resolve(null);
    return Promise.all([s.estimate().catch(function () { return {}; }), s.persisted ? s.persisted().catch(function () { return false; }) : false]);
  }
  function panel(host, opts) {
    opts = opts || {};
    var wrap = el("div", { class: "mhs-offline" }), list = items(), rows = {};
    var order = { "mhs-quran": "quran", "mhs-hadith": "hadith", "mhs-seerah": "seerah" }[opts.focus];
    if (order) list.sort(function (a, b) { return (b.group === order) - (a.group === order); });
    var info = el("p", { class: "mhs-offline-info", role: "status" });
    var all = el("button", { type: "button", class: "mhs-btn primary mhs-offline-all", on: { click: function () {
      persist();
      Promise.all(list.map(function (i) { return i.done(); })).then(function (d) { list.forEach(function (i, x) { if (!d[x]) enqueue(i); }); });
    } } }, ["⬇ " + tr("Download everything", "সব একবারে ডাউনলোড করুন", "تنزيل الكل")]);
    var total = list.reduce(function (s, i) { return s + i.bytes; }, 0);
    wrap.append(
      el("p", { class: "mhs-offline-intro", text: tr("Each book downloads whole, in one go, and stays on this device. It keeps working without internet and after app updates. Audio, sign-in and payments still need a connection.",
        "প্রতিটি বই একবারে পুরোটা ডাউনলোড হয় এবং এই ডিভাইসেই থাকে। ইন্টারনেট ছাড়া ও অ্যাপ আপডেটের পরেও চলবে। অডিও, লগইন ও পেমেন্টে ইন্টারনেট লাগবে।",
        "يُنزَّل كل كتاب كاملاً دفعة واحدة ويبقى على هذا الجهاز، ويعمل دون إنترنت وبعد تحديث التطبيق. الصوت وتسجيل الدخول والدفع تحتاج اتصالاً.") }),
      info, all,
      el("p", { class: "mhs-offline-total", text: tr("Everything: ", "সব মিলিয়ে: ", "الكل: ") + size(total) })
    );
    var ul = el("ul", { class: "mhs-offline-list" });
    list.forEach(function (it) {
      var status = el("small", { class: "mhs-offline-state" }), btn = el("button", { type: "button", class: "mhs-btn", on: { click: function () { persist(); enqueue(it); } } }, [tr("Download", "ডাউনলোড", "تنزيل")]);
      var li = el("li", { class: "mhs-offline-item" }, [el("div", { class: "mhs-offline-text" }, [el("b", { text: it.title }), el("small", { text: it.sub + " · " + size(it.bytes) }), status]), btn]);
      rows[it.id] = { it: it, li: li, status: status, btn: btn }; ul.appendChild(li);
    });
    wrap.appendChild(ul);
    var auto = el("input", { type: "checkbox", id: "mhs-offline-auto", checked: autoOn() ? true : null });
    auto.addEventListener("change", function () { try { localStorage.setItem(AUTO_KEY, auto.checked ? "1" : "0"); } catch (e) {} if (auto.checked) background(); });
    wrap.appendChild(el("label", { class: "mhs-setting-row", "for": "mhs-offline-auto" }, [el("span", { text: tr("Download the Quran, Seerah and the 40-hadith books automatically on Wi-Fi", "Wi-Fi-তে কুরআন, সীরাহ ও ৪০ হাদিসের বই নিজে থেকেই ডাউনলোড করুন", "نزّل القرآن والسيرة وكتب الأربعين تلقائياً عبر Wi-Fi") }), auto]));
    host.appendChild(wrap);

    var seq = 0;
    function refresh() {
      if (!wrap.isConnected && seq) return false;
      var my = ++seq;
      Promise.all(list.map(function (i) { return state[i.id] === "done" ? true : i.done(); })).then(function (done) {
        if (my !== seq) return;
        var count = 0, busy = false;
        list.forEach(function (it, x) {
          var r = rows[it.id], s = state[it.id], d = done[x] || s === "done";
          if (d) count++;
          if (s === "queued" || s === "running") busy = true;
          r.li.classList.toggle("is-done", !!d);
          r.status.textContent = d ? "✓ " + tr("On this device", "এই ডিভাইসে আছে", "على هذا الجهاز")
            : s === "running" ? tr("Downloading… ", "ডাউনলোড হচ্ছে… ", "جارٍ التنزيل… ") + (state[it.id + ":p"] || "")
            : s === "queued" ? tr("Waiting…", "অপেক্ষায়…", "في الانتظار…")
            : s === "failed" ? (navigator.onLine ? tr("Download failed. Try again.", "ডাউনলোড হয়নি। আবার চেষ্টা করুন।", "فشل التنزيل. أعد المحاولة.") : tr("Needs internet to download.", "ডাউনলোডে ইন্টারনেট লাগবে।", "يحتاج التنزيل إلى اتصال."))
            : "";
          r.btn.hidden = !!d; r.btn.disabled = s === "queued" || s === "running";
        });
        all.hidden = count === list.length; all.disabled = busy;
        usage().then(function (u) {
          if (my !== seq) return;
          var line = num(count) + " / " + num(list.length) + tr(" downloaded", " ডাউনলোড হয়েছে", " منزّل");
          if (u && u[0] && u[0].usage) line += " · " + tr("used on device: ", "ডিভাইসে ব্যবহৃত: ", "المستخدم: ") + num(mb(u[0].usage).split(" ")[0]) + " MB";
          if (u) line += " · " + (u[1] ? tr("protected from automatic clearing", "স্বয়ংক্রিয়ভাবে মুছে যাওয়া থেকে সুরক্ষিত", "محمي من المسح التلقائي") : tr("the browser may clear it when storage is low", "জায়গা কমলে ব্রাউজার মুছে দিতে পারে", "قد يمسحه المتصفح عند امتلاء المساحة"));
          info.textContent = line;
        });
      });
    }
    listeners.push(refresh); refresh();
  }
  function open(focus) {
    if (!X() || !X().sheet) return;
    var sh = X().sheet({ id: "mhs-offline-download", title: tr("Offline library", "অফলাইন লাইব্রেরি", "مكتبة دون اتصال") });
    panel(sh.body, { focus: focus });
  }

  window.MHSOffline = {
    open: open, panel: panel, items: items, persist: persist,
    quran: quran, rasm: rasm, hadith: hadith, seerah: seerah,
    label: function () { return tr("Offline library", "অফলাইন লাইব্রেরি", "مكتبة دون اتصال"); },
    hint: function () { return tr("Download the Quran, Hadith and Seerah whole, for reading without internet", "ইন্টারনেট ছাড়া পড়ার জন্য কুরআন, হাদিস ও সীরাহ পুরোটা একবারে ডাউনলোড করুন", "نزّل القرآن والحديث والسيرة كاملة للقراءة دون اتصال"); }
  };
  scheduleBackground();
})();
