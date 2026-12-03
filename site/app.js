/* global twttr */
(() => {
  "use strict";

  const PAGE_SIZE = 20;
  const META_URL = "./data.meta.json";
  const STORE_KEY = "xlikes.v1";
  const ALL = "すべて";

  const $ = (id) => document.getElementById(id);
  const gate = $("gate");
  const app = $("app");
  const form = $("gate-form");
  const passwordInput = $("password");
  const rememberInput = $("remember");
  const errorEl = $("gate-error");
  const statusEl = $("gate-status");
  const unlockBtn = $("unlock-btn");
  const listEl = $("list");
  const listMeta = $("list-meta");
  const genresEl = $("genres");
  const searchEl = $("search");
  const sentinel = $("sentinel");
  const moreBtn = $("more-btn");
  const emptyEl = $("empty");
  const summaryEl = $("summary");

  let data = null; // { genres, authors, posts, counts, total }
  let activeGenre = ALL;
  let query = "";
  let filtered = [];
  let shown = 0;
  let embedObserver = null;
  let widgetsLoading = null;

  function showError(msg) {
    errorEl.hidden = false;
    errorEl.textContent = msg;
  }
  function clearError() {
    errorEl.hidden = true;
    errorEl.textContent = "";
  }
  function showStatus(msg) {
    statusEl.hidden = !msg;
    statusEl.textContent = msg || "";
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(bytes) {
    let s = "";
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
    return btoa(s);
  }

  async function deriveKey(password, salt, iterations) {
    const enc = new TextEncoder();
    const material = await crypto.subtle.importKey(
      "raw",
      enc.encode(password),
      "PBKDF2",
      false,
      ["deriveKey"],
    );
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      material,
      { name: "AES-GCM", length: 256 },
      true,
      ["decrypt"],
    );
  }

  async function importRawKey(raw) {
    return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, true, ["decrypt"]);
  }

  function parseEncHeader(buf) {
    const view = new DataView(buf);
    const magic = new TextDecoder().decode(new Uint8Array(buf, 0, 5));
    if (magic !== "XLIK1") throw new Error("bad-magic");
    let o = 5;
    const iter = view.getUint32(o); o += 4;
    const saltLen = view.getUint8(o); o += 1;
    const salt = new Uint8Array(buf, o, saltLen); o += saltLen;
    const ivLen = view.getUint8(o); o += 1;
    const iv = new Uint8Array(buf, o, ivLen); o += ivLen;
    const body = new Uint8Array(buf, o);
    return { iter, salt: salt.slice(), iv: iv.slice(), body };
  }

  async function aesDecrypt(key, iv, body) {
    return crypto.subtle.decrypt({ name: "AES-GCM", iv, tagLength: 128 }, key, body);
  }

  async function gunzip(bytes) {
    if (typeof DecompressionStream === "function") {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      const ab = await new Response(stream).arrayBuffer();
      return new Uint8Array(ab);
    }
    throw new Error("このブラウザはgzipの展開に対応していません。Safari 16.4以降か、最新のChrome/Firefoxを使ってください。");
  }

  async function decryptPayload(key, fileBuf) {
    const parsed = parseEncHeader(fileBuf);
    const plainGz = await aesDecrypt(key, parsed.iv, parsed.body);
    const jsonBytes = await gunzip(plainGz);
    return JSON.parse(new TextDecoder().decode(jsonBytes));
  }

  function readStore(which) {
    try {
      const raw = (which === "local" ? localStorage : sessionStorage).getItem(STORE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
  function writeStore(which, obj) {
    const raw = JSON.stringify(obj);
    if (which === "local") localStorage.setItem(STORE_KEY, raw);
    else sessionStorage.setItem(STORE_KEY, raw);
  }
  function clearStores() {
    try { localStorage.removeItem(STORE_KEY); } catch {}
    try { sessionStorage.removeItem(STORE_KEY); } catch {}
  }

  async function keyFromStore(meta) {
    const stored = readStore("local") || readStore("session");
    if (!stored || !stored.key || stored.salt !== meta.salt || stored.iter !== meta.iter) {
      return null;
    }
    try {
      return await importRawKey(b64ToBytes(stored.key));
    } catch {
      return null;
    }
  }

  async function persistKey(key, meta, remember) {
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
    const obj = { v: 1, salt: meta.salt, iter: meta.iter, key: bytesToB64(raw) };
    writeStore("session", obj);
    if (remember) writeStore("local", obj);
    else {
      try { localStorage.removeItem(STORE_KEY); } catch {}
    }
  }

  async function loadAndDecrypt(key, meta) {
    const files = (meta.files && meta.files.length) ? meta.files : [{ file: "data.enc" }];
    const parts = [];
    for (const f of files) {
      const res = await fetch("./" + f.file, { cache: "no-store" });
      if (!res.ok) throw new Error("missing-data");
      const buf = await res.arrayBuffer();
      parts.push(await decryptPayload(key, buf));
    }
    if (parts.length === 1 && !parts[0].partial) return parts[0];
    const merged = { ...parts[0], posts: parts.flatMap((p) => p.posts || []) };
    merged.total = merged.posts.length;
    delete merged.partial;
    return merged;
  }

  function formatDate(iso) {
    if (!iso) return "日付不明";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) {
      const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (m) return `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日`;
      return "日付不明";
    }
    const p = new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "numeric",
      day: "numeric",
    }).format(d);
    return p;
  }

  function formatCount(n) {
    return n.toLocaleString("ja-JP");
  }

  function postUrl(user, id) {
    const u = user || "i";
    return `https://twitter.com/${encodeURIComponent(u)}/status/${encodeURIComponent(id)}`;
  }

  function applyFilter() {
    const gIdx = activeGenre === ALL ? -1 : data.genres.indexOf(activeGenre);
    const q = query.trim().toLowerCase();
    const posts = data.posts;
    const authors = data.authors;
    const out = [];
    for (let i = 0; i < posts.length; i++) {
      const p = posts[i];
      if (gIdx >= 0 && p[3] !== gIdx) continue;
      if (q) {
        const a = authors[p[1]] || ["", ""];
        const hay = (p[4] || "") + " " + (a[0] || "") + " " + (a[1] || "") + " " + p[0];
        if (!hay.toLowerCase().includes(q)) continue;
      }
      out.push(i);
    }
    filtered = out;
    shown = 0;
    listEl.replaceChildren();
    renderMore();
  }

  function updateMeta() {
    const total = filtered.length;
    if (total === 0) {
      listMeta.textContent = "";
      emptyEl.hidden = false;
      sentinel.hidden = true;
      return;
    }
    emptyEl.hidden = true;
    const label = activeGenre === ALL ? "すべて" : activeGenre;
    listMeta.textContent = `${label}  ${formatCount(Math.min(shown, total))} / ${formatCount(total)}件（新しいいいね順）`;
    sentinel.hidden = shown >= total;
  }

  function renderCard(postIndex) {
    const p = data.posts[postIndex];
    const id = p[0];
    const author = data.authors[p[1]] || ["", ""];
    const user = author[0] || "";
    const name = author[1] || user || "不明";
    const created = p[2];
    const genre = data.genres[p[3]] || "";
    const text = p[4] || "";
    const url = postUrl(user, id);

    const article = document.createElement("article");
    article.className = "post";
    article.dataset.id = id;
    article.dataset.user = user;

    const fallback = document.createElement("div");
    fallback.className = "fallback";

    const head = document.createElement("div");
    head.className = "fallback-head";
    const nameEl = document.createElement("span");
    nameEl.className = "fallback-name";
    nameEl.textContent = name;
    const userEl = document.createElement("span");
    userEl.className = "fallback-user";
    userEl.textContent = user ? "@" + user : "";
    const dateEl = document.createElement("span");
    dateEl.className = "fallback-date";
    dateEl.textContent = formatDate(created);
    const genreEl = document.createElement("span");
    genreEl.className = "fallback-genre";
    genreEl.textContent = genre;
    head.append(nameEl, userEl, dateEl, genreEl);

    const textEl = document.createElement("div");
    textEl.className = "fallback-text";
    textEl.textContent = text;

    const link = document.createElement("a");
    link.className = "open-x";
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Xで開く";

    fallback.append(head, textEl, link);

    const slot = document.createElement("div");
    slot.className = "embed-slot";
    slot.dataset.pending = "1";

    article.append(fallback, slot);
    return article;
  }

  function renderMore() {
    const start = shown;
    const end = Math.min(filtered.length, shown + PAGE_SIZE);
    const frag = document.createDocumentFragment();
    const nodes = [];
    for (let i = start; i < end; i++) {
      const el = renderCard(filtered[i]);
      nodes.push(el);
      frag.appendChild(el);
    }
    listEl.appendChild(frag);
    shown = end;
    updateMeta();
    if (embedObserver) {
      for (const el of nodes) {
        const slot = el.querySelector(".embed-slot");
        if (slot) embedObserver.observe(slot);
      }
    }
  }

  function ensureObserver() {
    if (embedObserver) return;
    embedObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          embedObserver.unobserve(entry.target);
          loadEmbed(entry.target);
        }
      },
      { rootMargin: "300px 0px" },
    );
  }

  function loadWidgets() {
    if (window.twttr && window.twttr.widgets) return Promise.resolve(window.twttr);
    if (widgetsLoading) return widgetsLoading;
    widgetsLoading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://platform.twitter.com/widgets.js";
      s.async = true;
      s.charset = "utf-8";
      s.onload = () => resolve(window.twttr);
      s.onerror = () => {
        widgetsLoading = null;
        reject(new Error("widgets"));
      };
      document.head.appendChild(s);
    });
    return widgetsLoading;
  }

  async function loadEmbed(slot) {
    if (!slot || slot.dataset.pending !== "1") return;
    slot.dataset.pending = "0";
    const post = slot.closest(".post");
    if (!post) return;
    const id = post.dataset.id;
    const user = post.dataset.user || "i";
    const url = postUrl(user, id);

    const bq = document.createElement("blockquote");
    bq.className = "twitter-tweet";
    bq.dataset.dnt = "true";
    bq.dataset.theme = "dark";
    const a = document.createElement("a");
    a.href = url;
    bq.appendChild(a);
    slot.appendChild(bq);

    let ok = false;
    const markEmbedded = () => {
      if (ok) return;
      if (slot.querySelector("iframe")) {
        ok = true;
        post.classList.add("is-embedded");
      }
    };
    const mo = new MutationObserver(markEmbedded);
    mo.observe(slot, { childList: true, subtree: true });
    setTimeout(() => mo.disconnect(), 12000);

    try {
      const tw = await loadWidgets();
      if (tw && tw.widgets && typeof tw.widgets.load === "function") {
        await tw.widgets.load(slot);
        markEmbedded();
      }
    } catch {
      // keep the lightweight fallback visible
    }
    setTimeout(markEmbedded, 2500);
  }

  function renderGenreButtons() {
    genresEl.replaceChildren();
    const names = [ALL, ...data.genres];
    for (const name of names) {
      const count = name === ALL ? data.total : (data.counts && data.counts[name]) || 0;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "genre-btn";
      btn.textContent = `${name} ${formatCount(count)}`;
      btn.setAttribute("aria-pressed", name === activeGenre ? "true" : "false");
      btn.addEventListener("click", () => {
        if (activeGenre === name) return;
        activeGenre = name;
        for (const b of genresEl.querySelectorAll(".genre-btn")) {
          b.setAttribute("aria-pressed", b === btn ? "true" : "false");
        }
        applyFilter();
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
      genresEl.appendChild(btn);
    }
  }

  function openApp(payload) {
    data = payload;
    if (!data.counts) {
      data.counts = {};
      for (const g of data.genres) data.counts[g] = 0;
      for (const p of data.posts) data.counts[data.genres[p[3]]] = (data.counts[data.genres[p[3]]] || 0) + 1;
    }
    data.total = data.posts.length;
    gate.hidden = true;
    app.hidden = false;
    summaryEl.textContent = `${formatCount(data.total)}件 · 新しいいいね順`;
    activeGenre = ALL;
    query = "";
    searchEl.value = "";
    renderGenreButtons();
    ensureObserver();
    applyFilter();
    loadWidgets().catch(() => {});
  }

  function lock() {
    data = null;
    filtered = [];
    shown = 0;
    listEl.replaceChildren();
    clearStores();
    app.hidden = true;
    gate.hidden = false;
    passwordInput.value = "";
    rememberInput.checked = false;
    showStatus("");
    clearError();
    passwordInput.focus();
  }

  async function unlockWithPassword(password, remember) {
    showStatus("復号しています…");
    const metaRes = await fetch(META_URL, { cache: "no-store" });
    if (!metaRes.ok) throw new Error("missing-meta");
    const meta = await metaRes.json();
    const salt = b64ToBytes(meta.salt);
    const key = await deriveKey(password, salt, meta.iter);
    const payload = await loadAndDecrypt(key, meta);
    if (!payload || !Array.isArray(payload.posts)) throw new Error("bad-payload");
    await persistKey(key, meta, remember);
    openApp(payload);
  }

  async function tryStoredKey() {
    showStatus("記憶した鍵で開いています…");
    const metaRes = await fetch(META_URL, { cache: "no-store" });
    if (!metaRes.ok) throw new Error("missing-meta");
    const meta = await metaRes.json();
    const key = await keyFromStore(meta);
    if (!key) {
      showStatus("");
      return false;
    }
    try {
      const payload = await loadAndDecrypt(key, meta);
      const stored = readStore("local");
      if (stored) rememberInput.checked = true;
      openApp(payload);
      return true;
    } catch {
      clearStores();
      showStatus("");
      return false;
    }
  }

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    clearError();
    const password = passwordInput.value;
    if (!password) {
      showError("パスワードを入力してください。");
      return;
    }
    unlockBtn.disabled = true;
    try {
      await unlockWithPassword(password, rememberInput.checked);
    } catch (err) {
      showStatus("");
      const name = (err && err.name) || "";
      if (name === "OperationError" || name === "InvalidAccessError" || (err && err.message === "bad-magic")) {
        showError("パスワードが違います。もう一度入力してください。");
      } else if (err && /gzip/i.test(String(err.message))) {
        showError(String(err.message));
      } else {
        showError("パスワードが違います。もう一度入力してください。");
      }
      passwordInput.focus();
      passwordInput.select();
    } finally {
      unlockBtn.disabled = false;
    }
  });

  $("lock-btn").addEventListener("click", lock);

  let searchTimer = 0;
  searchEl.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      query = searchEl.value;
      applyFilter();
    }, 150);
  });

  moreBtn.addEventListener("click", renderMore);

  const moreObs = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting) && data && shown < filtered.length) {
        renderMore();
      }
    },
    { rootMargin: "200px 0px" },
  );
  moreObs.observe(sentinel);

  tryStoredKey().catch(() => {
    showStatus("");
  });
})();
