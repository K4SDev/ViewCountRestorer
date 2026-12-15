// ViewCountRestorer
// Reads the view counts that X sends to the browser (from page requests,
// background workers and the service worker), remembers them by post id,
// and draws them back into each post's action bar.
(() => {
  if (window.__xvc) return;

  const views = new Map(); // post id -> view count
  const stats = { fetch: 0, xhr: 0, workerMsgs: 0, swMsgs: 0, portMsgs: 0, workers: 0 };
  const viewKeys = new Map(); // key name -> sample, for diagnosing new data shapes

  // ---------- 1. Find view counts in any data X moves around ----------

  const ID_RE = /^\d{15,20}$/;
  const VIEW_KEYS = ["views", "view_count", "viewCount", "views_count", "viewsCount",
    "impression_count", "impressionCount", "ext_views"];
  const ID_KEYS = ["rest_id", "id_str", "post_id", "postId", "tweet_id", "tweetId", "id"];
  const SUB_KEYS = ["stats", "counts", "metrics", "engagement", "public_metrics", "legacy"];

  function viewValue(o) {
    if (!o || typeof o !== "object") return undefined;
    for (const k of VIEW_KEYS) {
      if (!(k in o)) continue;
      let v = o[k];
      if (v && typeof v === "object") v = v.count ?? v.value ?? v.total;
      if (v === null || v === undefined || v === "") continue;
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
    return undefined;
  }

  function idOf(o, parentKey) {
    for (const k of ID_KEYS) {
      const v = o[k];
      if (typeof v === "string" && ID_RE.test(v)) return v;
    }
    if (parentKey && ID_RE.test(parentKey)) return parentKey;
    return null;
  }

  function record(id, n) {
    const prev = views.get(id);
    if (prev === undefined || n > prev) views.set(id, n);
  }

  function noteKeys(o) {
    if (viewKeys.size >= 40) return;
    for (const k in o) {
      if (!/view|impression/i.test(k) || viewKeys.has(k)) continue;
      let sample;
      try { sample = JSON.stringify(o[k]); } catch (_) { sample = String(o[k]); }
      viewKeys.set(k, {
        sample: String(sample).slice(0, 80),
        siblings: Object.keys(o).slice(0, 15).join(","),
      });
    }
  }

  function harvest(node, parentKey, depth, seen) {
    if (!node || typeof node !== "object" || depth > 80 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) harvest(item, null, depth + 1, seen);
      return;
    }
    if (node instanceof Map) {
      for (const [k, v] of node) harvest(v, typeof k === "string" ? k : null, depth + 1, seen);
      return;
    }
    noteKeys(node);
    const id = idOf(node, parentKey);
    if (id) {
      let n = viewValue(node);
      if (n === undefined) for (const s of SUB_KEYS) if ((n = viewValue(node[s])) !== undefined) break;
      if (n !== undefined) record(id, n);
    }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === "object") harvest(v, k, depth + 1, seen);
    }
  }

  const decoder = new TextDecoder();
  function onData(data) {
    try {
      if (typeof data === "string") {
        const s = data.trimStart();
        if (s[0] !== "{" && s[0] !== "[") return;
        data = JSON.parse(s);
      } else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        const s = decoder.decode(data).trimStart();
        if (s[0] !== "{" && s[0] !== "[") return;
        data = JSON.parse(s);
      }
      const before = views.size;
      harvest(data, null, 0, new WeakSet());
      if (views.size !== before) scheduleRender();
    } catch (_) {}
  }

  function isApiUrl(url) {
    return typeof url === "string" && (url.includes("/graphql/") || url.includes("/i/api/") || url.includes("api.x.com"));
  }

  // Page fetch()
  const origFetch = window.fetch;
  window.fetch = function (...args) {
    const promise = origFetch.apply(this, args);
    try {
      const input = args[0];
      const url = input instanceof Request ? input.url : String(input);
      if (isApiUrl(url)) {
        promise.then((res) => {
          stats.fetch++;
          res.clone().text().then(onData).catch(() => {});
        }).catch(() => {});
      }
    } catch (_) {}
    return promise;
  };

  // Page XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__xvcUrl = String(url);
    return origOpen.call(this, method, url, ...rest);
  };
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    if (isApiUrl(this.__xvcUrl)) {
      this.addEventListener("load", () => {
        stats.xhr++;
        try {
          if (this.responseType === "" || this.responseType === "text") onData(this.responseText);
          else onData(this.response);
        } catch (_) {}
      });
    }
    return origSend.apply(this, args);
  };

  // Messages from background workers (X's new feed loads data in one)
  if (window.Worker) {
    const OrigWorker = window.Worker;
    window.Worker = new Proxy(OrigWorker, {
      construct(target, args, newTarget) {
        const w = Reflect.construct(target, args, newTarget);
        stats.workers++;
        try { w.addEventListener("message", (e) => { stats.workerMsgs++; onData(e.data); }); } catch (_) {}
        return w;
      },
    });
  }
  if (window.SharedWorker) {
    const OrigShared = window.SharedWorker;
    window.SharedWorker = new Proxy(OrigShared, {
      construct(target, args, newTarget) {
        const w = Reflect.construct(target, args, newTarget);
        stats.workers++;
        try { w.port.addEventListener("message", (e) => { stats.portMsgs++; onData(e.data); }); } catch (_) {}
        return w;
      },
    });
  }
  // MessageChannel ports handed to workers
  if (window.MessagePort) {
    const origPortAdd = MessagePort.prototype.addEventListener;
    const tapped = new WeakSet();
    MessagePort.prototype.addEventListener = function (type, ...rest) {
      if (type === "message" && !tapped.has(this)) {
        tapped.add(this);
        origPortAdd.call(this, "message", (e) => { stats.portMsgs++; onData(e.data); });
      }
      return origPortAdd.call(this, type, ...rest);
    };
    const desc = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage");
    if (desc && desc.set) {
      Object.defineProperty(MessagePort.prototype, "onmessage", {
        ...desc,
        set(fn) {
          if (!tapped.has(this)) {
            tapped.add(this);
            origPortAdd.call(this, "message", (e) => { stats.portMsgs++; onData(e.data); });
          }
          return desc.set.call(this, fn);
        },
      });
    }
  }
  // Service worker messages
  try {
    navigator.serviceWorker && navigator.serviceWorker.addEventListener("message", (e) => {
      stats.swMsgs++;
      onData(e.data);
    });
  } catch (_) {}

  // ---------- 2. Draw the counts on posts ----------

  function format(n) {
    if (n < 1000) return String(n);
    for (const [size, suffix] of [[1e9, "B"], [1e6, "M"], [1e3, "K"]]) {
      if (n >= size) {
        const x = n / size;
        const s = x < 10 ? (Math.floor(x * 10) / 10).toFixed(1).replace(/\.0$/, "") : String(Math.floor(x));
        return s + suffix;
      }
    }
  }

  function postIdFor(group) {
    let link = null;
    if (group.id && group.id.endsWith("-counts")) {
      link = document.getElementById(group.id.slice(0, -"-counts".length) + "-time");
    }
    if (!link) {
      const art = group.closest("article");
      link = art && (art.querySelector('a[id$="-time"][href*="/status/"]') || art.querySelector('a[href*="/status/"]'));
    }
    const m = link && (link.getAttribute("href") || "").match(/\/status\/(\d+)/);
    return m ? m[1] : null;
  }

  const SVG_NS = "http://www.w3.org/2000/svg";
  const ICON_PATH = "M8.75 21V3h2v18h-2zM18 21V8.5h2V21h-2zM4 21l.004-10h2L6 21H4zm9.248 0v-7h2v7h-2z";
  const noHover = (cls) => cls.split(/\s+/).filter((c) => c && !c.startsWith("hover:")).join(" ");

  function buildEl(group) {
    const reply = group.querySelector('[data-engagement-action="reply"]');
    const rBtn = reply && reply.querySelector(".x-engagement-button, button");
    const rPill = rBtn && rBtn.querySelector(".x-engagement-pill");

    const slot = document.createElement("div");
    slot.className = (reply && reply.className) || "min-w-0 flex-1";
    slot.classList.add("xvc-views");

    const btn = document.createElement("span");
    btn.className = noHover((rBtn && rBtn.className) || "group x-engagement-button text-secondary");
    btn.style.cursor = "default";

    const pill = document.createElement("span");
    pill.className = (rPill && rPill.className) || "x-engagement-pill h-9 px-2.5";
    pill.style.display = pill.style.display || "";

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", "1em");
    svg.setAttribute("height", "1em");
    if (!rPill) svg.style.cssText = "width:18.75px;height:18.75px";
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", ICON_PATH);
    svg.appendChild(path);

    const outer = document.createElement("span");
    outer.className = "inline-flex overflow-hidden";
    const inner = document.createElement("span");
    inner.className = "inline-flex tabular-nums text-subtext2 ps-1";
    const num = document.createElement("span");
    num.className = "xvc-n";
    num.dir = "ltr";
    inner.appendChild(num);
    outer.appendChild(inner);

    pill.append(svg, outer);
    btn.appendChild(pill);
    slot.appendChild(btn);
    return slot;
  }

  function directChild(group, node) {
    while (node && node.parentElement !== group) node = node.parentElement;
    return node;
  }

  function focalPostId() {
    const m = location.pathname.match(/\/status\/(\d+)/);
    return m ? m[1] : null;
  }

  function render() {
    const focal = focalPostId();
    for (const reply of document.querySelectorAll('[data-engagement-action="reply"]')) {
      const group = reply.closest('[role="group"]');
      if (!group) continue;
      const id = postIdFor(group);
      const n = id ? views.get(id) : undefined;
      let el = group.querySelector(".xvc-views");

      // Skip the main post on its own page, where X still shows views itself.
      if (n === undefined || id === focal) {
        if (el) el.remove();
        continue;
      }

      const text = format(n);
      if (!el) {
        el = buildEl(group);
        const like = group.querySelector('[data-engagement-action="like"]');
        const after = like ? directChild(group, like) : directChild(group, reply);
        if (after) after.after(el);
        else group.appendChild(el);
      }
      if (el.dataset.id !== id || el.dataset.text !== text) {
        el.dataset.id = id;
        el.dataset.text = text;
        el.querySelector(".xvc-n").textContent = text;
        el.title = `${n.toLocaleString()} views`;
      }
    }
  }

  let pending = false;
  function scheduleRender() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      try { render(); } catch (_) {}
    });
  }

  new MutationObserver(scheduleRender).observe(document.documentElement, { childList: true, subtree: true });

  // ---------- 3. Diagnostics: run __xvc.report() in the console ----------
  window.__xvc = {
    views,
    stats,
    report() {
      const out = {
        version: "1.0.0",
        counts: views.size,
        postsOnPage: document.querySelectorAll('[data-engagement-action="reply"]').length,
        added: document.querySelectorAll(".xvc-views").length,
        stats,
        viewKeys: Object.fromEntries(viewKeys),
      };
      const json = JSON.stringify(out, null, 1);
      try { copy(json); } catch (_) {}
      console.log(json);
      return "copied";
    },
  };
})();
