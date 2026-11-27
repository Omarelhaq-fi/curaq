// Admin panel — server-verified via /api/admin whoami.
// All privileged reads/writes go through /api/admin. This client file has
// NO hardcoded admin email and cannot open the UI without server confirmation.

(function () {
  let isAdminCache = false;
  let whoamiChecked = false;
  let whoamiPromise = null; // in-flight dedupe: concurrent boot callers share one request

  function authToken() {
    const u = window.firebase && firebase.auth && firebase.auth().currentUser;
    // Force refresh so a freshly-verified email is reflected in email_verified claim.
    return u ? u.getIdToken(true) : Promise.reject(new Error("Not signed in"));
  }

  async function api(path, opts = {}) {
    const token = await authToken();
    const headers = Object.assign(
      { "Content-Type": "application/json", Authorization: "Bearer " + token },
      opts.headers || {},
    );
    const r = await fetch(path, Object.assign({}, opts, { headers }));
    let data = null;
    try { data = await r.json(); } catch { /* ignore */ }
    if (!r.ok) throw new Error((data && data.error) || `HTTP ${r.status}`);
    return data;
  }
  window.checkAdmin = async function(force) {
    if (whoamiChecked && !force) return isAdminCache;
    if (!force && whoamiPromise) return whoamiPromise;
    // NOTE: do NOT trust sessionStorage here — a previous server-side bypass
    // poisoned cached '1' values for non-admins. Always verify with the server.
    // Clear any legacy cached value so stale admin flags disappear on next load.
    try { sessionStorage.removeItem('exora_is_admin'); } catch (_) {}
    whoamiPromise = (async () => {
      try {
        const res = await api("/api/admin?action=whoami", { method: "GET" });
        isAdminCache = !!res.admin;
        whoamiChecked = true;
        window.isAdminCache = isAdminCache;
        window.isQBankAdmin = isAdminCache;
        return isAdminCache;
      } catch (e) {
        return false;
      } finally {
        whoamiPromise = null;
      }
    })();
    return whoamiPromise;
  };

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function fmt(n) { return Number(n || 0).toLocaleString(); }

  window.adminCopyText = async function (text, btn) {
    const value = String(text == null ? "" : text);
    if (!value) return;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(value);
      } else {
        const ta = document.createElement("textarea");
        ta.value = value;
        ta.style.cssText = "position:fixed;top:-1000px;left:-1000px;opacity:0;";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      if (btn) {
        const prev = btn.textContent;
        btn.textContent = "Copied";
        setTimeout(() => { btn.textContent = prev; }, 1200);
      }
    } catch (_) { /* clipboard unavailable */ }
  };

  window.showAdminButton = async function () {
    const btn = document.getElementById("admin-panel-btn");
    if (!btn) return;
    const ok = await window.checkAdmin(false);
    btn.style.display = ok ? "flex" : "none";
  };

  window.openAdminPanel = async function (initialTab) {
    const ok = await window.checkAdmin();
    if (!ok) { alert("Admin only."); return; }
    const m = document.getElementById("admin-modal");
    if (m) m.style.display = "flex";
    window.switchAdminTab(initialTab || "keys");
  };

  window.closeAdminPanel = function () {
    const m = document.getElementById("admin-modal");
    if (m) m.style.display = "none";
  };

  window.toggleAdminMaximize = function() {
    const el = document.getElementById("admin-modal-content");
    if (el.style.maxWidth === "100vw") {
      el.style.maxWidth = "900px";
      el.style.height = "90vh";
      el.style.borderRadius = "16px";
    } else {
      el.style.maxWidth = "100vw";
      el.style.height = "100vh";
      el.style.borderRadius = "0";
    }
  };

  window.switchAdminTab = function (tab) {
    document.querySelectorAll(".admin-tab").forEach((t) => t.classList.remove("active"));
    const activeTab = document.querySelector(`.admin-tab[data-tab="${tab}"]`);
    if (activeTab) activeTab.classList.add("active");
    document.querySelectorAll(".admin-tab-panel").forEach((p) => (p.style.display = "none"));
    const panel = document.getElementById(`admin-panel-${tab}`);
    if (panel) panel.style.display = "block";
    if (tab === "keys") loadAdminProviders();
    if (tab === "capacity") loadAdminCapacity();
    if (tab === "functions") loadAdminFunctions();

    if (tab === "maintenance") loadAdminMaintenance();
    if (tab === "users") loadAdminUsers();
    if (tab === "notifications") loadAdminNotifications();
    if (tab === "stats") loadAdminStats();
    if (tab === "qbank") loadAdminQBank();
    if (tab === "library") loadAdminLibrary();
    if (tab === "reports") loadAdminReports();
    if (tab === "support") loadAdminSupport();
    if (tab === "peerstats") loadAdminPeerStats();
    if (tab === "access" && typeof window.loadAdminAccess === "function") window.loadAdminAccess();
    if (window.lucide && window.lucide.createIcons) { try { window.lucide.createIcons(); } catch (_) {} }
  };

  // ---------- AI PROVIDERS ----------
  // Full-pool editor: enable/disable, priority, per-key add/remove and test.
  // Draft edits are held in memory until "Save changes" fires one set_ai_providers POST.
  let providersState = null;      // { providers, meta, defaults }
  let providersDraft = null;      // partial patch keyed by providerId
  // Roles have been removed, model ordering is purely handled in AI Functions tab.

  async function loadAdminProviders() {
    const box = document.getElementById("admin-keys-content");
    if (!box) return;
    box.innerHTML = '<div style="color:var(--text-muted);padding:20px;text-align:center;">Loading providers…</div>';
    try {
      providersState = await api("/api/admin?action=get_ai_providers", { method: "GET" });
      providersDraft = providersDraft || {};
      renderProvidersEditor(box);
    } catch (e) {
      box.innerHTML = `<div style="color:#f43;padding:20px;">${escapeHtml(e.message)}</div>`;
    }
  }

  function providerEffective(id) {
    const base = providersState.providers[id];
    const patch = providersDraft[id] || {};
    return {
      enabled: patch.enabled !== undefined ? patch.enabled : base.enabled,
      priority: patch.priority !== undefined ? patch.priority : base.priority,
      // keys entries are { masked, hash?, raw? } — masked is always shown, hash/raw let save preserve or add.
      keys: patch.keys ? patch.keys.slice() : (base.keys || []).map(k => ({ masked: k.masked, hash: k.hash })),
    };
  }

  function renderProvidersEditor(box) {
    const meta = providersState.meta;
    const ids = Object.keys(providersState.providers).sort((a, b) => providerEffective(a).priority - providerEffective(b).priority);
    const cards = ids.map((id) => {
      const eff = providerEffective(id);
      const m = meta[id] || { label: id, defaultRpd: 0, defaultRpm: 0 };
      const keyRows = (eff.keys || []).map((k, i) => `
        <div style="display:flex;gap:8px;align-items:center;background:rgba(255,255,255,0.03);padding:8px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.06);">
          <div style="display:flex;flex-direction:column;gap:2px;">
            <button onclick="window.moveAdminProviderKey('${id}',${i},-1)" title="Move Up" style="background:transparent;border:none;padding:0;color:var(--text-muted);cursor:pointer;font-size:0.65rem;line-height:1;margin-bottom:-2px;">▲</button>
            <button onclick="window.moveAdminProviderKey('${id}',${i},1)" title="Move Down" style="background:transparent;border:none;padding:0;color:var(--text-muted);cursor:pointer;font-size:0.65rem;line-height:1;margin-top:-2px;">▼</button>
          </div>
          <code style="flex:1;font-size:0.78rem;color:var(--text-secondary);">${escapeHtml(k.masked || "•••")}</code>
          <span id="admin-keytest-${id}-${i}" style="font-size:0.7rem;color:var(--text-muted);"></span>
          <button class="btn-dark-pill" style="padding:4px 10px;font-size:0.72rem;" onclick="window.testAdminKey('${id}',${i})">Test</button>
          <button class="btn-dark-pill" style="padding:4px 10px;font-size:0.72rem;color:#f43;" onclick="window.removeAdminProviderKey('${id}',${i})">Remove</button>
        </div>`).join("") || `<div style="color:var(--text-muted);font-size:0.82rem;padding:8px 0;">No keys — add one below.</div>`;
      return `
        <div style="background:rgba(255,255,255,0.02);border:1px solid rgba(255,255,255,0.07);border-radius:12px;padding:16px;margin-bottom:14px;">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
            <div style="display:flex;flex-direction:column;gap:2px;border-right:1px solid rgba(255,255,255,0.1);padding-right:12px;">
               <button onclick="window.moveAdminProvider('${id}', -1)" title="Move Provider Up" style="background:transparent;border:none;color:var(--text-secondary);cursor:pointer;font-size:0.85rem;">▲</button>
               <button onclick="window.moveAdminProvider('${id}', 1)" title="Move Provider Down" style="background:transparent;border:none;color:var(--text-secondary);cursor:pointer;font-size:0.85rem;">▼</button>
            </div>
            <div style="flex:1;min-width:200px;">
              <div style="font-weight:700;color:var(--text-primary);font-size:1rem;">${escapeHtml(m.label)}</div>
              <div style="font-size:0.72rem;color:var(--text-muted);">Free tier ≈ ${m.defaultRpd} req/day · ${m.defaultRpm} req/min · ${eff.keys.length} key${eff.keys.length===1?"":"s"}</div>
            </div>
            <label style="display:flex;align-items:center;gap:6px;font-size:0.8rem;color:var(--text-secondary);">
              Priority <input type="number" min="1" max="100" value="${eff.priority}" onchange="window.updateAdminProviderPriority('${id}',this.value)" style="width:50px;padding:4px 6px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:4px;color:var(--text-primary);font-size:0.75rem;text-align:center;" title="Lower number = tried first">
            </label>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.8rem;color:var(--text-secondary);">
              <input type="checkbox" ${eff.enabled ? "checked" : ""} onchange="window.updateAdminProviderEnabled('${id}',this.checked)"> Enabled
            </label>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px;">${keyRows}</div>
          <div style="display:flex;gap:8px;">
            <input id="admin-newkey-${id}" placeholder="Paste new ${escapeHtml(m.label)} key" style="flex:1;padding:9px 12px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:var(--text-primary);font-family:monospace;font-size:0.82rem;">
            <button class="btn-action primary" style="padding:9px 16px;" onclick="window.addAdminProviderKey('${id}')">+ Add</button>
          </div>
        </div>`;
    }).join("");
    box.innerHTML = `
      <div style="font-size:0.8rem;color:var(--text-secondary);margin-bottom:20px;line-height:1.5;">
        Providers are tried in priority order (lower = tried first). Changes are held as a draft — click <b>Save changes</b> to publish. Existing keys are masked; saving with a masked entry drops it from the pool.
      </div>
      ${cards}
      <div style="display:flex;gap:10px;position:sticky;bottom:0;background:linear-gradient(180deg,transparent,var(--bg-primary) 40%);padding:14px 0 4px;">
        <button class="btn-action primary" style="padding:11px 22px;" onclick="window.saveAdminProviders()">Save changes</button>
        <button class="btn-dark-pill" style="padding:11px 18px;" onclick="window.discardAdminProviders()">Discard</button>
      </div>`;
    if (window.lucide && window.lucide.createIcons) { try { window.lucide.createIcons(); } catch (_) {} }
  }

  window.updateAdminProviderEnabled = (id, on) => {
    providersDraft[id] = providersDraft[id] || {};
    providersDraft[id].enabled = !!on;
  };
  window.updateAdminProviderPriority = (id, v) => {
    providersDraft[id] = providersDraft[id] || {};
    providersDraft[id].priority = Math.max(1, Math.min(100, parseInt(v, 10) || 50));
  };
  function draftKeysFor(id) {
    if (providersDraft[id] && Array.isArray(providersDraft[id].keys)) return providersDraft[id].keys;
    // Seed draft from persisted (hash-referenced) entries so save preserves them.
    const arr = (providersState.providers[id].keys || []).map(k => ({ masked: k.masked, hash: k.hash }));
    providersDraft[id] = providersDraft[id] || {};
    providersDraft[id].keys = arr;
    return arr;
  }
  window.addAdminProviderKey = async (id) => {
    const input = document.getElementById("admin-newkey-" + id);
    if (!input) return;
    const k = input.value.trim();
    if (!k || k.length < 10) return alert("Key looks too short.");
    const keys = draftKeysFor(id);
    // Store both raw (for save) and masked (for display + Test button).
    const masked = k.length > 10 ? k.slice(0, 4) + "…" + k.slice(-4) : "•••";
    keys.push({ raw: k, masked });
    input.value = "";
    renderProvidersEditor(document.getElementById("admin-keys-content"));
    // Auto-save so a page refresh doesn't lose the new key.
    try { await window.saveAdminProviders({ silent: true }); } catch (_) {}
  };
  window.removeAdminProviderKey = (id, i) => {
    if (!confirm("Remove this key from the pool?")) return;
    const keys = draftKeysFor(id);
    keys.splice(i, 1);
    renderProvidersEditor(document.getElementById("admin-keys-content"));
  };
  window.moveAdminProviderKey = (id, index, dir) => {
    const keys = draftKeysFor(id);
    const targetIdx = index + dir;
    if (targetIdx < 0 || targetIdx >= keys.length) return;
    const temp = keys[index];
    keys[index] = keys[targetIdx];
    keys[targetIdx] = temp;
    renderProvidersEditor(document.getElementById("admin-keys-content"));
  };
  window.moveAdminProvider = (id, dir) => {
    const ids = Object.keys(providersState.providers).sort((a, b) => providerEffective(a).priority - providerEffective(b).priority);
    const idx = ids.indexOf(id);
    if (idx === -1) return;
    const targetIdx = idx + dir;
    if (targetIdx < 0 || targetIdx >= ids.length) return;
    
    const currentId = ids[idx];
    const targetId = ids[targetIdx];
    
    providersDraft[currentId] = providersDraft[currentId] || {};
    providersDraft[targetId] = providersDraft[targetId] || {};
    
    let pCur = providerEffective(currentId).priority;
    let pTarg = providerEffective(targetId).priority;
    
    if (pCur === pTarg) {
      pCur = dir < 0 ? pCur - 1 : pCur + 1;
    }
    
    providersDraft[currentId].priority = pTarg;
    providersDraft[targetId].priority = pCur;
    
    renderProvidersEditor(document.getElementById("admin-keys-content"));
  };
  window.testAdminKey = async (id, i) => {
    const el = document.getElementById(`admin-keytest-${id}-${i}`);
    if (el) { el.textContent = "…testing"; el.style.color = "var(--text-muted)"; }
    try {
      // Prefer sending the raw draft key so freshly-added (unsaved) keys can be tested.
      const eff = providerEffective(id);
      const entry = (eff.keys || [])[i];
      const payload = { action: "test_ai_key", provider: id, keyIndex: i };
      if (entry && typeof entry.raw === "string") payload.key = entry.raw;
      const r = await api("/api/admin", { method: "POST", body: JSON.stringify(payload) });
      if (r && r.outcome === "ok") {
        if (el) { el.textContent = `✓ ${r.ms || 0}ms`; el.style.color = "#4ade80"; el.title = r.message || `HTTP ${r.status}`; }
      } else if (r && r.outcome === "rate_limited") {
        if (el) { el.textContent = `⚠ rate-limited (${r.status})`; el.style.color = "#f59e0b"; el.title = r.message || ""; }
      } else {
        const label = r && r.outcome === "not_found" ? "model not found" : ((r && r.outcome) || "failed");
        const status = r && r.status ? ` ${r.status}` : "";
        if (el) { el.textContent = `✗ ${label}${status}`; el.style.color = "#f43"; el.title = (r && r.message) || ""; }
      }
    } catch (e) {
      if (el) { el.textContent = "✗ " + e.message; el.style.color = "#f43"; }
    }
  };
  // (duplicate window.testAdminKey removed — the first definition above sends the raw draft key correctly.)
  window.saveAdminProviders = async (opts) => {
    const silent = !!(opts && opts.silent);
    if (!providersDraft || !Object.keys(providersDraft).length) {
      if (!silent) alert("No changes to save.");
      return;
    }
    const cleaned = {};
    for (const [id, p] of Object.entries(providersDraft)) {
      const q = { ...p };
      if (Array.isArray(q.keys)) {
        // Transform key entries: send { hash } to preserve, { raw } to add.
        q.keys = q.keys
          .map(k => {
            if (typeof k === "string") {
              return (!k.includes("…") && !k.includes("•")) ? { raw: k } : null;
            }
            if (k && typeof k === "object") {
              if (k.raw) return { raw: k.raw };
              if (k.hash) return { hash: k.hash };
            }
            return null;
          })
          .filter(Boolean);
      }
      cleaned[id] = q;
    }
    try {
      await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "set_ai_providers", providersConfig: cleaned }) });
      providersDraft = {};
      loadAdminProviders();
    } catch (e) { if (!silent) alert("Save failed: " + e.message); else console.warn("[admin] auto-save failed:", e.message); }
  };
  window.discardAdminProviders = () => {
    providersDraft = {};
    loadAdminProviders();
  };

  // ---------- AI CAPACITY ----------
  async function loadAdminCapacity() {
    const box = document.getElementById("admin-capacity-content");
    if (!box) return;
    box.innerHTML = '<div style="color:var(--text-muted);padding:20px;text-align:center;">Loading capacity…</div>';
    try {
      const snap = await api("/api/admin?action=get_ai_capacity", { method: "GET" });
      renderCapacity(box, snap);
    } catch (e) {
      box.innerHTML = `<div style="color:#f43;padding:20px;">${escapeHtml(e.message)}</div>`;
    }
  }
  function renderCapacity(box, snap) {
    const bar = (used, total) => {
      const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
      const color = pct >= 90 ? "#f43" : pct >= 70 ? "#f59e0b" : "#22c55e";
      return `<div style="background:rgba(255,255,255,0.06);border-radius:6px;height:8px;overflow:hidden;margin-top:4px;"><div style="width:${pct}%;height:100%;background:${color};transition:width .3s;"></div></div>
              <div style="font-size:0.72rem;color:var(--text-muted);margin-top:3px;">${(used||0).toLocaleString()} / ${(total||0).toLocaleString()} (${pct}%)</div>`;
    };
    const totalsCallsToday = (snap.totals && snap.totals.rpd) || 0;
    const totalsTokens = (snap.totals && snap.totals.tokens) || 0;
    const totalRpdBudget = snap.totalRpdBudget || 0;
    const budgetPct = totalRpdBudget > 0 ? Math.round((totalsCallsToday / totalRpdBudget) * 100) : 0;
    const alertColor = (lvl) => lvl === "danger" ? { bg: "rgba(244,63,94,0.12)", bd: "rgba(244,63,94,0.35)" }
      : lvl === "warn" ? { bg: "rgba(245,158,11,0.10)", bd: "rgba(245,158,11,0.30)" }
      : { bg: "rgba(59,130,246,0.10)", bd: "rgba(59,130,246,0.30)" };
    const alerts = (snap.alerts || []).map(a => {
      const c = alertColor(a.level || "info");
      return `<div style="padding:10px 12px;background:${c.bg};border:1px solid ${c.bd};border-radius:8px;margin-bottom:8px;font-size:0.85rem;color:var(--text-primary);">${escapeHtml(a.message || "")}</div>`;
    }).join("");
    const providers = (snap.perProvider || []).map(p => {
      const keys = (p.keys || []).map(k => {
        const cooling = k.coolUntil && k.coolUntil > Date.now();
        const dead = !!k.dead;
        const state = dead ? `<span style="color:#f43;">dead</span>`
          : cooling ? `<span style="color:#f59e0b;">cooling (${k.coolReason||"?"})</span>`
          : `<span style="color:#22c55e;">ready</span>`;
        return `<div style="display:flex;justify-content:space-between;gap:8px;font-size:0.75rem;padding:4px 0;border-top:1px dashed rgba(255,255,255,0.06);">
          <span style="font-family:monospace;color:var(--text-muted);">${escapeHtml(k.masked||"")}</span>
          <span>${state}</span>
          <span style="color:var(--text-muted);">${(k.rpdUsed||0).toLocaleString()}/${(k.rpdCap||0).toLocaleString()} req · ${(k.tokensUsed||0).toLocaleString()} tok · ${(k.rpm||0)} rpm</span>
        </div>`;
      }).join("");
      return `
      <div style="background:rgba(255,255,255,0.02);border:1px solid rgba(255,255,255,0.07);border-radius:10px;padding:14px;margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:8px;">
          <div>
            <div style="font-weight:700;color:var(--text-primary);">${escapeHtml(p.label||p.id)}</div>
            <div style="font-size:0.72rem;color:var(--text-muted);">${p.keyCount||0} keys (${p.usableKeyCount||0} usable) · priority ${p.priority} · ${p.enabled?"enabled":"disabled"}</div>
          </div>
          <div style="font-size:0.85rem;color:var(--text-secondary);">${(p.usedRpd||0).toLocaleString()} / ${(p.totalRpd||0).toLocaleString()} req today</div>
        </div>
        <div style="font-size:0.75rem;color:var(--text-secondary);margin-top:6px;">Daily request budget</div>
        ${bar(p.usedRpd||0, p.totalRpd||0)}
        ${keys ? `<div style="margin-top:8px;">${keys}</div>` : ""}
      </div>`;
    }).join("");
    box.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:18px;">
        <div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:10px;padding:14px;">
          <div style="font-size:0.72rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.05em;">Calls today</div>
          <div style="font-size:1.6rem;font-weight:700;color:var(--text-primary);">${totalsCallsToday.toLocaleString()}</div>
        </div>
        <div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:10px;padding:14px;">
          <div style="font-size:0.72rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.05em;">Total daily budget</div>
          <div style="font-size:1.6rem;font-weight:700;color:var(--text-primary);">${totalRpdBudget.toLocaleString()}</div>
          <div style="font-size:0.7rem;color:var(--text-muted);margin-top:2px;">${budgetPct}% used</div>
        </div>
        <div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:10px;padding:14px;">
          <div style="font-size:0.72rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.05em;">Tokens today</div>
          <div style="font-size:1.6rem;font-weight:700;color:var(--text-primary);">${totalsTokens.toLocaleString()}</div>
          <div style="font-size:0.7rem;color:var(--text-muted);margin-top:2px;">UTC day ${escapeHtml(snap.day||"")}</div>
        </div>
      </div>
      ${alerts ? `<div style="margin-bottom:14px;">${alerts}</div>` : ""}
      ${providers || '<div style="color:var(--text-muted);padding:20px;text-align:center;">No providers configured.</div>'}
      <button class="btn-dark-pill" style="padding:8px 16px;margin-top:8px;" onclick="window.loadAdminCapacity()">Refresh</button>
    `;
  }
  window.loadAdminCapacity = loadAdminCapacity;

  // ---------- AI FUNCTIONS (per-task chain health checker) ----------
  let functionsState = null; // { tasks: [{task,label,chain,baseChain,customChain}] }
  const functionsRuns = {};  // task -> last result
  const functionsStepRuns = {}; // task -> { index -> result }
  let functionsDraft = {};   // task -> ChainStep[]

  async function loadAdminFunctions() {
    const box = document.getElementById("admin-functions-content");
    if (!box) return;
    box.innerHTML = '<div style="color:var(--text-muted);padding:20px;text-align:center;">Loading AI functions…</div>';
    try {
      if (!providersState) {
        providersState = await api("/api/admin?action=get_ai_providers", { method: "GET" });
      }
      functionsState = await api("/api/admin?action=list_ai_functions", { method: "GET" });
      functionsDraft = {};
      renderFunctions(box);
    } catch (e) {
      box.innerHTML = `<div style="color:#f43;padding:20px;">${escapeHtml(e.message)}</div>`;
    }
  }

  function effectiveChainFor(t) {
    if (functionsDraft[t.task]) return functionsDraft[t.task];
    if (t.customChain && t.customChain.length > 0) return t.customChain;
    return t.baseChain || [];
  }

  function stepChip(s) {
    if (s.skipped) {
      const label = s.skipped === "no-key" ? "no key" : s.skipped;
      return `<span title="${escapeHtml(label)}" style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;background:rgba(255,255,255,0.05);color:var(--text-muted);font-size:0.7rem;">⊘ ${escapeHtml(s.provider)}·${escapeHtml(s.model)}</span>`;
    }
    const ok = s.ok;
    const bg = ok ? "rgba(34,197,94,0.15)" : s.status === 429 ? "rgba(245,158,11,0.15)" : s.status >= 500 ? "rgba(249,115,22,0.15)" : "rgba(244,63,94,0.15)";
    const fg = ok ? "#4ade80" : s.status === 429 ? "#f59e0b" : s.status >= 500 ? "#fb923c" : "#f87171";
    const mark = ok ? "✓" : s.status === 429 ? "⚠" : s.status >= 500 ? "⛔" : "✗";
    const detail = ok ? `${s.ms}ms` : `${s.status || "err"}`;
    const title = s.message ? escapeHtml(s.message) : "";
    return `<span title="${title}" style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;background:${bg};color:${fg};font-size:0.7rem;font-family:monospace;">${mark} ${escapeHtml(s.provider)}·${escapeHtml(s.model)} <b style="opacity:0.85;">${detail}</b></span>`;
  }

  function stepIcon(s) {
    if (s.skipped) {
      const label = s.skipped === "no-key" ? "no key" : s.skipped;
      return `<span title="${escapeHtml(label)}" style="color:var(--text-muted);font-size:0.8rem;margin-left:4px;">⊘ ${escapeHtml(label)}</span>`;
    }
    const ok = s.ok;
    const fg = ok ? "#4ade80" : s.status === 429 ? "#f59e0b" : s.status >= 500 ? "#fb923c" : "#f87171";
    const mark = ok ? "✓" : s.status === 429 ? "⚠" : s.status >= 500 ? "⛔" : "✗";
    const detail = ok ? `${s.ms}ms` : `${s.status || "err"}`;
    const title = s.message ? escapeHtml(s.message) : "";
    return `<span title="${title}" style="color:${fg};font-size:0.8rem;font-family:monospace;font-weight:bold;margin-left:4px;white-space:nowrap;">${mark} <span style="font-weight:normal;opacity:0.8;font-size:0.7rem;">${detail}</span></span>`;
  }

  function renderFunctions(box) {
    box = box || document.getElementById("admin-functions-content");
    if (!box) return;
    const tasks = (functionsState && functionsState.tasks) || [];
    
    const provs = providersState ? Object.keys(providersState.providers).filter(id => providersState.providers[id].enabled) : [];
    
    const rows = tasks.map((t) => {
      const chain = effectiveChainFor(t);
      const isCustom = functionsDraft[t.task] !== undefined || (t.customChain && t.customChain.length > 0);
      
      const chainHtml = chain.map((c, i) => `
        <div style="display:flex;align-items:center;gap:8px;background:rgba(255,255,255,0.03);padding:6px 10px;border-radius:6px;border:1px solid rgba(255,255,255,0.06);margin-bottom:4px;">
          <div style="display:flex;flex-direction:column;gap:2px;">
            <button onclick="window.moveAdminFunctionStep('${t.task}',${i},-1)" title="Move Up" style="background:transparent;border:none;padding:0;color:var(--text-muted);cursor:pointer;font-size:0.65rem;line-height:1;margin-bottom:-2px;">▲</button>
            <button onclick="window.moveAdminFunctionStep('${t.task}',${i},1)" title="Move Down" style="background:transparent;border:none;padding:0;color:var(--text-muted);cursor:pointer;font-size:0.65rem;line-height:1;margin-top:-2px;">▼</button>
          </div>
          <select onchange="window.updateAdminFunctionStep('${t.task}',${i},'provider',this.value)" style="padding:4px 8px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:4px;color:var(--text-primary);font-family:monospace;font-size:0.75rem;min-width:100px;">
            ${provs.map(p => `<option value="${escapeHtml(p)}" ${c.provider === p ? "selected" : ""}>${escapeHtml(p)}</option>`).join("")}
          </select>
          <select onchange="window.updateAdminFunctionStep('${t.task}',${i},'model',this.value)" style="flex:1;padding:4px 8px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:4px;color:var(--text-primary);font-family:monospace;font-size:0.75rem;">
            ${(providersState && providersState.meta[c.provider]?.catalog || []).map(m => `<option value="${escapeHtml(m)}" ${c.model === m ? "selected" : ""}>${escapeHtml(m)}</option>`).join("")}
            ${providersState && providersState.meta[c.provider]?.catalog?.includes(c.model) ? "" : `<option value="${escapeHtml(c.model)}" selected>${escapeHtml(c.model)}</option>`}
          </select>
          <button class="btn-dark-pill" style="padding:4px 10px;font-size:0.72rem;" onclick="window.checkAiFunction('${t.task}', 'test_step', ${i})">Test</button>
          ${functionsStepRuns[t.task]?.[i] ? stepIcon(functionsStepRuns[t.task][i]) : ""}
          <div style="flex:0.1;"></div>
          <button class="btn-dark-pill" style="padding:4px 10px;font-size:0.72rem;color:#f43;" onclick="window.removeAdminFunctionStep('${t.task}',${i})">Remove</button>
        </div>
      `).join("");

      const run = functionsRuns[t.task];
      let runHtml = "";
      if (run) {
         runHtml = `<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:4px;">${run.steps.map(stepChip).join("")}</div>
         <div style="margin-top:4px;font-size:0.7rem;color:var(--text-muted);">${run.firstSuccessIndex >= 0 ? `First success: step ${run.firstSuccessIndex + 1}` : "No step succeeded"} · ${run.elapsedMs}ms</div>`;
      }

      return `
        <div style="background:rgba(255,255,255,0.02);border:1px solid rgba(255,255,255,0.07);border-radius:10px;padding:12px 14px;margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
            <div style="min-width:0;flex:1;">
              <div style="font-weight:700;color:var(--text-primary);">${escapeHtml(t.label)} <span style="font-family:monospace;color:var(--text-muted);font-size:0.7rem;font-weight:400;margin-left:6px;">${escapeHtml(t.task)}</span>
              ${isCustom ? `<span style="margin-left:8px;padding:2px 6px;background:rgba(234,179,8,0.15);color:#eab308;font-size:0.65rem;border-radius:4px;">Custom Chain</span>` : ""}
              </div>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="btn-dark-pill" style="padding:6px 12px;font-size:0.75rem;" onclick="window.addAdminFunctionStep('${t.task}')">+ Add Step</button>
              <button class="btn-dark-pill" style="padding:6px 12px;font-size:0.75rem;" onclick="window.resetAdminFunctionChain('${t.task}')" title="Reset to default base chain">Reset</button>
            </div>
          </div>
          <div style="margin-bottom:8px;">${chainHtml || `<div style="font-size:0.75rem;color:var(--text-muted);">No fallback steps. Add one above.</div>`}</div>
          <div style="display:flex;gap:6px;border-top:1px solid rgba(255,255,255,0.05);padding-top:8px;">
            <button class="btn-dark-pill" style="padding:6px 12px;font-size:0.75rem;" onclick="window.checkAiFunction('${t.task}','first_success')">Run check</button>
            <button class="btn-dark-pill" style="padding:6px 12px;font-size:0.75rem;" onclick="window.checkAiFunction('${t.task}','full_chain')">Full chain</button>
          </div>
          ${runHtml}
        </div>`;
    }).join("");
    
    box.innerHTML = `
      <div style="margin-bottom:12px;padding:12px 14px;background:rgba(6,182,212,0.06);border:1px solid rgba(6,182,212,0.2);border-radius:8px;font-size:0.8rem;color:var(--text-secondary);">
        Each AI function has an ordered fallback chain across providers/models. You can completely customize the route per-task. 
      </div>
      <div style="display:flex;gap:8px;margin-bottom:12px;">
        <button class="btn-action primary" style="padding:9px 16px;" onclick="window.saveAdminFunctions(event)">Save Changes</button>
        <button class="btn-dark-pill" style="padding:9px 16px;" onclick="window.checkAllAiFunctions('first_success')">Check all</button>
        <button class="btn-dark-pill" style="padding:9px 16px;" onclick="window.loadAdminFunctions()">Discard & Reload</button>
      </div>
      ${rows || '<div style="color:var(--text-muted);padding:20px;text-align:center;">No tasks.</div>'}`;
  }

  window.loadAdminFunctions = loadAdminFunctions;
  window.addAdminFunctionStep = (task) => {
    const t = functionsState.tasks.find(x => x.task === task);
    const chain = [...effectiveChainFor(t)];
    const p = providersState ? Object.keys(providersState.providers).filter(id => providersState.providers[id].enabled)[0] : "gemini";
    const m = providersState && providersState.meta[p]?.catalog?.[0] || "";
    chain.push({ provider: p, model: m });
    functionsDraft[task] = chain;
    renderFunctions();
  };
  window.removeAdminFunctionStep = (task, i) => {
    const t = functionsState.tasks.find(x => x.task === task);
    const chain = [...effectiveChainFor(t)];
    chain.splice(i, 1);
    functionsDraft[task] = chain;
    renderFunctions();
  };
  window.moveAdminFunctionStep = (task, i, dir) => {
    const t = functionsState.tasks.find(x => x.task === task);
    const chain = [...effectiveChainFor(t)];
    const tgt = i + dir;
    if (tgt < 0 || tgt >= chain.length) return;
    const temp = chain[i];
    chain[i] = chain[tgt];
    chain[tgt] = temp;
    functionsDraft[task] = chain;
    renderFunctions();
  };
  window.updateAdminFunctionStep = (task, i, field, val) => {
    const t = functionsState.tasks.find(x => x.task === task);
    const chain = [...effectiveChainFor(t)];
    chain[i][field] = val;
    if (field === 'provider' && providersState) {
        chain[i].model = providersState.meta[val]?.catalog?.[0] || "";
    }
    functionsDraft[task] = chain;
    renderFunctions();
  };
  window.resetAdminFunctionChain = (task) => {
    functionsDraft[task] = [];
    renderFunctions();
  };
  window.saveAdminFunctions = async (event) => {
    const btn = event.target;
    const oldText = btn.textContent;
    btn.textContent = "Saving...";
    btn.disabled = true;
    try {
      const chains = {};
      functionsState.tasks.forEach(t => {
        if (functionsDraft[t.task] !== undefined) {
          if (functionsDraft[t.task].length > 0) chains[t.task] = functionsDraft[t.task];
        } else if (t.customChain && t.customChain.length > 0) {
          chains[t.task] = t.customChain;
        }
      });
      await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "set_ai_custom_chains", chains }) });
      await loadAdminFunctions();
    } catch (e) {
      alert("Failed to save: " + e.message);
    } finally {
      btn.textContent = oldText;
      btn.disabled = false;
    }
  };
  window.checkAiFunction = async function (task, mode, stepIndex = undefined) {
    try {
      const r = await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "check_ai_function", task, mode, stepIndex }) });
      if (stepIndex !== undefined) {
        if (!functionsStepRuns[task]) functionsStepRuns[task] = {};
        functionsStepRuns[task][stepIndex] = r.steps[0];
      } else {
        functionsRuns[task] = r;
      }
      renderFunctions();
    } catch (e) {
      alert("Check failed: " + e.message);
    }
  };
  window.checkAllAiFunctions = async function (mode) {
    const box = document.getElementById("admin-functions-content");
    if (box) box.insertAdjacentHTML("afterbegin", '<div id="admin-fn-running" style="padding:8px 12px;background:rgba(6,182,212,0.12);border:1px solid rgba(6,182,212,0.25);border-radius:6px;margin-bottom:10px;font-size:0.8rem;color:var(--text-primary);">Running checks…</div>');
    try {
      const r = await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "check_all_ai_functions", mode }) });
      for (const res of (r.results || [])) functionsRuns[res.task] = res;
      renderFunctions(box);
    } catch (e) { alert("Check failed: " + e.message); }
  };




  // ---------- MAINTENANCE ----------
  const MAINT_GROUPS = [
    { id: "chunk_plan",  label: "Study Plan generation",     desc: "Chunking a new document into sections." },
    { id: "summary",     label: "Summaries",                 desc: "Topic summaries + Smart Explain Summary." },
    { id: "flashcards",  label: "Flashcards",                desc: "Auto-generated flashcards from text." },
    { id: "mcq",         label: "MCQs / Exams",              desc: "Practice questions and answer explanations." },
    { id: "explain",     label: "Explain (Fast + Smart)",    desc: "Text selection popover explanations." },
    { id: "chat",        label: "AI Tutor Chat",             desc: "Free chat / legacy passthrough." },
    { id: "insight",     label: "Weekly Insight (Radar)",    desc: "AI weekly briefing generated on the Weak Spot Radar." },
  ];

  let lastCreatedWorkerCode = "";

  async function loadAdminMaintenance() {
    const box = document.getElementById("admin-maintenance-content");
    if (!box) return;
    box.innerHTML = '<div style="color:var(--text-muted);padding:20px;text-align:center;">Loading…</div>';
    try {
      const [data, authData, gateData] = await Promise.all([
        api("/api/admin?action=get_api_keys", { method: "GET" }),
        api("/api/admin?action=get_auth_settings", { method: "GET" }).catch(() => ({ settings: { requireEmailVerification: true } })),
        api("/api/admin?action=get_maintenance_gate", { method: "GET" }).catch(() => ({ gate: { enabled: false, message: "" }, codes: [] })),
      ]);
      const m = data.maintenance || { global: false, groups: {} };
      const authS = authData.settings || { requireEmailVerification: true };
      const gate = gateData.gate || { enabled: false, message: "" };
      const workerCodes = Array.isArray(gateData.codes) ? gateData.codes : [];
      if (typeof window.renderMaintenanceStatusPill === "function") {
        window.renderMaintenanceStatusPill({ maintenance: !!gate.enabled, allowed: true, role: "admin" });
      }
      const toggle = (checked, on) =>
        `<label style="position:relative;display:inline-block;width:44px;height:24px;flex-shrink:0;">
           <input type="checkbox" ${checked ? "checked" : ""} onchange="${on}" style="opacity:0;width:0;height:0;">
           <span style="position:absolute;cursor:pointer;inset:0;background:${checked ? "linear-gradient(90deg,#f43,#f97316)" : "rgba(255,255,255,0.12)"};border-radius:24px;transition:.2s;">
             <span style="position:absolute;height:18px;width:18px;left:${checked ? "23px" : "3px"};top:3px;background:#fff;border-radius:50%;transition:.2s;box-shadow:0 2px 6px rgba(0,0,0,0.35);"></span>
           </span>
         </label>`;
      const toggleBlue = (checked, on) =>
        `<label style="position:relative;display:inline-block;width:44px;height:24px;flex-shrink:0;">
           <input type="checkbox" ${checked ? "checked" : ""} onchange="${on}" style="opacity:0;width:0;height:0;">
           <span style="position:absolute;cursor:pointer;inset:0;background:${checked ? "linear-gradient(90deg,#06b6d4,#8b5cf6)" : "rgba(255,255,255,0.12)"};border-radius:24px;transition:.2s;">
             <span style="position:absolute;height:18px;width:18px;left:${checked ? "23px" : "3px"};top:3px;background:#fff;border-radius:50%;transition:.2s;box-shadow:0 2px 6px rgba(0,0,0,0.35);"></span>
           </span>
         </label>`;

      const nowMs = Date.now();
      const codesHtml = workerCodes.length
        ? workerCodes.map((c) => {
            const expired = !c.revoked && c.expiresAt > 0 && c.expiresAt <= nowMs;
            const statusText = c.revoked ? "Revoked" : (expired ? "Expired" : "Active");
            const statusColor = c.revoked ? "#f87171" : (expired ? "#fbbf24" : "#34d399");
            const expText = c.expiresAt > 0 ? `Expires ${new Date(c.expiresAt).toLocaleDateString()}` : "No expiry";
            const usedText = c.useCount > 0
              ? `Used ${c.useCount}×${c.lastUsedEmail ? " · last: " + escapeHtml(c.lastUsedEmail) : ""}`
              : "Unused";
            return `
              <div style="padding:10px 12px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:10px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                <div style="min-width:0;flex:1;">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <code style="font-size:0.88rem;font-weight:700;color:#fff;background:rgba(0,0,0,0.35);padding:3px 8px;border-radius:6px;letter-spacing:0.06em;">${escapeHtml(c.code)}</code>
                    <button type="button" class="btn-dark-pill" style="padding:3px 9px;font-size:0.72rem;" onclick="window.adminCopyText('${escapeHtml(c.code)}', this)">Copy</button>
                    <span style="font-size:0.72rem;font-weight:700;color:${statusColor};">● ${statusText}</span>
                    ${c.label ? `<span style="font-size:0.8rem;font-weight:600;color:#e2e8f0;">${escapeHtml(c.label)}</span>` : ""}
                  </div>
                  <div style="font-size:0.73rem;color:var(--text-muted);margin-top:4px;">
                    ${usedText} · ${expText}
                  </div>
                </div>
                <div style="display:flex;gap:6px;flex-shrink:0;">
                  ${c.revoked ? "" : `<button type="button" class="btn-dark-pill" style="padding:5px 10px;font-size:0.74rem;color:#fbbf24;" onclick="window.adminRevokeWorkerCode('${escapeHtml(c.code)}')">Revoke</button>`}
                  <button type="button" class="btn-dark-pill" style="padding:5px 10px;font-size:0.74rem;color:#f87171;" onclick="window.adminDeleteWorkerCode('${escapeHtml(c.code)}')">Delete</button>
                </div>
              </div>`;
          }).join("")
        : '<div style="font-size:0.8rem;color:var(--text-muted);padding:8px 0;">No worker access codes created yet.</div>';

      let html = `
        <div style="padding:16px;margin-bottom:14px;background:${gate.enabled ? "rgba(244,63,94,0.12)" : "rgba(255,255,255,0.03)"};border:1px solid ${gate.enabled ? "rgba(244,63,94,0.38)" : "rgba(255,255,255,0.08)"};border-radius:12px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span style="font-weight:800;color:#fff;font-size:1rem;">Dashboard Maintenance Gate</span>
                <span style="font-size:0.7rem;font-weight:800;padding:2px 8px;border-radius:999px;background:${gate.enabled ? "rgba(244,63,94,0.22)" : "rgba(16,185,129,0.16)"};color:${gate.enabled ? "#fda4af" : "#6ee7b7"};">${gate.enabled ? "LOCKED" : "OPEN"}</span>
              </div>
              <div style="font-size:0.78rem;color:var(--text-muted);margin-top:3px;">Makes the entire dashboard inaccessible to normal users. Only Admins and Workers with an active code can enter.</div>
            </div>
            ${toggle(!!gate.enabled, "window.toggleDashboardMaintenanceGate(this.checked)")}
          </div>
          <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;">
            <input id="admin-gate-message" type="text" class="login-input" value="${escapeHtml(gate.message || "")}" maxlength="400" placeholder="Maintenance message shown to visitors…" style="flex:1;min-width:220px;margin:0;" />
            <button type="button" class="btn-dark-pill" onclick="window.saveDashboardGateMessage()" style="white-space:nowrap;">Save Message</button>
          </div>
        </div>

        <div style="padding:16px;margin-bottom:18px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:12px;">
          <div style="font-weight:800;color:#fff;font-size:0.96rem;">Worker Access Codes</div>
          <div style="font-size:0.78rem;color:var(--text-muted);margin:3px 0 12px;">Generate codes for team members/workers to bypass the maintenance gate. Revoking a code blocks them immediately.</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
            <input id="admin-worker-code-label" type="text" class="login-input" placeholder="Worker label / name (e.g. Sara - QA)" maxlength="100" style="flex:1;min-width:180px;margin:0;" />
            <select id="admin-worker-code-expiry" class="login-input" style="width:150px;margin:0;cursor:pointer;">
              <option value="0">Never expires</option>
              <option value="1">Expires in 1 day</option>
              <option value="3">Expires in 3 days</option>
              <option value="7">Expires in 7 days</option>
              <option value="30">Expires in 30 days</option>
            </select>
            <button type="button" class="btn-action primary" onclick="window.adminCreateWorkerCode()" style="white-space:nowrap;">Create Code</button>
          </div>
          ${lastCreatedWorkerCode ? `
            <div style="padding:10px 12px;margin-bottom:12px;background:rgba(16,185,129,0.12);border:1px solid rgba(16,185,129,0.35);border-radius:10px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
              <div style="font-size:0.82rem;color:#a7f3d0;">New worker code ready: <code style="font-weight:800;color:#fff;font-size:0.95rem;margin-left:6px;letter-spacing:0.06em;">${escapeHtml(lastCreatedWorkerCode)}</code></div>
              <button type="button" class="btn-dark-pill" style="padding:4px 10px;font-size:0.75rem;" onclick="window.adminCopyText('${escapeHtml(lastCreatedWorkerCode)}', this)">Copy Code</button>
            </div>` : ""}
          <div style="display:flex;flex-direction:column;gap:8px;max-height:260px;overflow-y:auto;">${codesHtml}</div>
        </div>

        <div style="padding:14px 16px;margin-bottom:14px;background:${authS.requireEmailVerification ? "rgba(6,182,212,0.10)" : "rgba(255,255,255,0.03)"};border:1px solid ${authS.requireEmailVerification ? "rgba(6,182,212,0.32)" : "rgba(255,255,255,0.08)"};border-radius:12px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div>
            <div style="font-weight:800;color:#fff;font-size:0.98rem;">Require email verification</div>
            <div style="font-size:0.78rem;color:var(--text-muted);margin-top:3px;">When on, users must verify their email before using AI features or subscribing. Admins are always exempt.</div>
          </div>
          ${toggleBlue(authS.requireEmailVerification, "window.toggleRequireEmailVerification(this.checked)")}
        </div>
        <div style="padding:14px 16px;margin-bottom:18px;background:${m.global ? "rgba(244,63,94,0.12)" : "rgba(255,255,255,0.03)"};border:1px solid ${m.global ? "rgba(244,63,94,0.35)" : "rgba(255,255,255,0.08)"};border-radius:12px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div>
            <div style="font-weight:800;color:#fff;font-size:0.98rem;">Global AI Maintenance</div>
            <div style="font-size:0.78rem;color:var(--text-muted);margin-top:3px;">Blocks EVERY AI request for all non-admin users.</div>
          </div>
          ${toggle(m.global, "window.toggleMaintenance('__global__', this.checked)")}
        </div>
        <div style="font-size:0.78rem;color:var(--text-muted);margin:0 0 8px;text-transform:uppercase;letter-spacing:0.06em;">Per-feature toggles</div>
        <div style="display:flex;flex-direction:column;gap:8px;">`;
      for (const g of MAINT_GROUPS) {
        const on = !!m.groups[g.id];
        html += `
          <div style="padding:12px 14px;background:${on ? "rgba(244,63,94,0.08)" : "rgba(255,255,255,0.03)"};border:1px solid ${on ? "rgba(244,63,94,0.28)" : "rgba(255,255,255,0.08)"};border-radius:10px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <div style="min-width:0;">
              <div style="font-weight:700;color:var(--text-primary);font-size:0.9rem;">${escapeHtml(g.label)}</div>
              <div style="font-size:0.75rem;color:var(--text-muted);margin-top:2px;">${escapeHtml(g.desc)}</div>
            </div>
            ${toggle(on, `window.toggleMaintenance('${g.id}', this.checked)`)}
          </div>`;
      }
      html += `</div>`;
      box.innerHTML = html;
    } catch (e) {
      box.innerHTML = `<div style="color:#f43;padding:20px;">${escapeHtml(e.message)}</div>`;
    }
  }

  window.toggleDashboardMaintenanceGate = async function (enabled) {
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "set_maintenance_gate", enabled: !!enabled }),
      });
      loadAdminMaintenance();
    } catch (e) { alert("Failed: " + e.message); loadAdminMaintenance(); }
  };

  window.saveDashboardGateMessage = async function () {
    const inp = document.getElementById("admin-gate-message");
    const message = (inp && inp.value) || "";
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "set_maintenance_gate", message }),
      });
      loadAdminMaintenance();
    } catch (e) { alert("Failed: " + e.message); }
  };

  window.adminCreateWorkerCode = async function () {
    const labelEl = document.getElementById("admin-worker-code-label");
    const expEl = document.getElementById("admin-worker-code-expiry");
    const label = (labelEl && labelEl.value || "").trim();
    const expiresDays = parseInt((expEl && expEl.value) || "0", 10) || 0;
    try {
      const res = await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "create_worker_code", label, expiresDays }),
      });
      lastCreatedWorkerCode = (res && res.code && res.code.code) || "";
      loadAdminMaintenance();
    } catch (e) { alert("Failed: " + e.message); }
  };

  window.adminRevokeWorkerCode = async function (code) {
    if (!confirm(`Revoke worker code ${code}? Workers using it will immediately lose access.`)) return;
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "revoke_worker_code", code }),
      });
      if (lastCreatedWorkerCode === code) lastCreatedWorkerCode = "";
      loadAdminMaintenance();
    } catch (e) { alert("Failed: " + e.message); }
  };

  window.adminDeleteWorkerCode = async function (code) {
    if (!confirm(`Delete worker code ${code}?`)) return;
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "delete_worker_code", code }),
      });
      if (lastCreatedWorkerCode === code) lastCreatedWorkerCode = "";
      loadAdminMaintenance();
    } catch (e) { alert("Failed: " + e.message); }
  };

  window.toggleMaintenance = async function (groupId, on) {
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "set_maintenance", groupId, on: !!on }),
      });
      loadAdminMaintenance();
    } catch (e) { alert("Failed: " + e.message); loadAdminMaintenance(); }
  };

  window.toggleRequireEmailVerification = async function (on) {
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "set_auth_settings", authSettings: { requireEmailVerification: !!on } }),
      });
      loadAdminMaintenance();
    } catch (e) { alert("Failed: " + e.message); loadAdminMaintenance(); }
  };

  // ---------- USERS ----------
  async function loadAdminUsers() {
    const box = document.getElementById("admin-users-content");
    if (!box) return;
    box.innerHTML = '<div style="color:var(--text-muted);padding:20px;text-align:center;">Loading…</div>';
    try {
      const data = await api("/api/admin?action=list_users", { method: "GET" });
      const users = data.users || [];
      let proCount = 0, aplusCount = 0, totalCredits = 0;
      users.forEach((u) => {
        const notExpired = !u.proUntil || new Date(u.proUntil).getTime() > Date.now();
        if (u.plan === "pro" && notExpired) proCount++;
        if (u.plan === "aplus" && notExpired) aplusCount++;
        totalCredits += Number(u.creditsUsedThisMonth || 0);
      });
      const search = document.createElement("div");
      search.style.cssText = "display:flex;gap:12px;margin-bottom:14px;align-items:center;flex-wrap:wrap;";
      search.innerHTML = `
        <input id="admin-user-search" placeholder="Search by email, name or Telegram…" oninput="window.filterAdminUsers()" style="flex:1;min-width:200px;padding:10px 12px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:#fff;font-size:0.85rem;">
        <div style="display:flex;gap:14px;font-size:0.78rem;color:var(--text-muted);">
          <span><b style="color:var(--text-primary)">${users.length}</b> users</span>
          <span><b style="color:#67e8f9">${proCount}</b> Supporter</span>
          <span><b style="color:#fbbf24">${aplusCount}</b> Supporter+</span>
          <span><b style="color:var(--text-primary)">${fmt(totalCredits)}</b> credits used this month</span>
        </div>`;
      const list = document.createElement("div");
      list.id = "admin-user-rows";
      list.style.cssText = "display:flex;flex-direction:column;gap:8px;max-height:60vh;overflow-y:auto;";

      users.forEach((u) => {
        const proUntil = u.proUntil ? new Date(u.proUntil) : null;
        const notExpired = !proUntil || proUntil.getTime() > Date.now();
        const plan = (u.plan === "pro" || u.plan === "aplus") && notExpired ? u.plan : "free";
        const isPaid = plan !== "free";
        const credits = Number(u.credits || 0);
        const bonus = Number(u.creditsBonus || 0);
        const allotment = Number(u.creditsAllotment || 0);
        const usedM = Number(u.creditsUsedThisMonth || 0);
        const email = u.email || "(no email)";
        const lastIso = [u.lastActiveIso, u.lastSeenIso, u.lastLoginIso].filter(Boolean).sort().pop() || "";
        const last = lastIso ? new Date(lastIso).toLocaleString() : "—";

        const row = document.createElement("div");
        row.className = "admin-user-row";
        row.dataset.email = email.toLowerCase();
        row.dataset.search = [email, u.displayName, u.telegram, u.telegramType].filter(Boolean).join(" ").toLowerCase();
        row.style.cssText = "padding:10px 12px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:10px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;";

        const left = document.createElement("div");
        left.style.cssText = "min-width:0;flex:1;";
        const header = document.createElement("div");
        header.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap;";
        const emailEl = document.createElement("b");
        emailEl.style.cssText = "color:var(--text-primary);word-break:break-all;";
        emailEl.textContent = email;
        header.appendChild(emailEl);
        const badge = document.createElement("span");
        if (plan === "aplus") { badge.style.cssText = "background:linear-gradient(90deg,#f59e0b,#ef4444);color:#fff;padding:2px 8px;border-radius:999px;font-size:0.65rem;font-weight:800;"; badge.textContent = "SUPPORTER+"; }
        else if (plan === "pro") { badge.style.cssText = "background:linear-gradient(90deg,#06b6d4,#8b5cf6);color:#fff;padding:2px 8px;border-radius:999px;font-size:0.65rem;font-weight:800;"; badge.textContent = "SUPPORTER"; }
        else { badge.style.cssText = "background:rgba(255,255,255,0.08);color:var(--text-secondary);padding:2px 8px;border-radius:999px;font-size:0.65rem;font-weight:700;"; badge.textContent = "FREE"; }
        header.appendChild(badge);
        left.appendChild(header);
        if (isPaid && proUntil) {
          const until = document.createElement("div");
          until.style.cssText = "font-size:0.7rem;color:var(--text-muted);";
          until.textContent = "until " + proUntil.toLocaleDateString();
          left.appendChild(until);
        }
        const meta = document.createElement("div");
        meta.style.cssText = "font-size:0.7rem;color:var(--text-muted);margin-top:3px;";
        const creditPart = allotment > 0
          ? `${fmt(credits)} / ${fmt(allotment)} credits`
          : `${fmt(credits)} credits`;
        const bonusPart = bonus > 0 ? ` · +${fmt(bonus)} bonus` : "";
        const qbankPart = u.qbankAnswerCount > 0 ? ` · ${fmt(u.qbankAnswerCount)} qbank answers` : "";
        meta.textContent = `${creditPart}${bonusPart}${qbankPart} · ${fmt(usedM)} used this month · seen ${last}`;
        left.appendChild(meta);

        if (u.telegram) {
          const tgLine = document.createElement("div");
          tgLine.style.cssText = "display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:0.72rem;color:#67e8f9;margin-top:4px;";
          const tgLabel = document.createElement("span");
          tgLabel.textContent = `Telegram: ${u.telegram}${u.telegramType ? ` (${u.telegramType})` : ""}`;
          const tgCopy = document.createElement("button");
          tgCopy.className = "btn-dark-pill";
          tgCopy.style.cssText = "padding:2px 8px;font-size:0.66rem;";
          tgCopy.textContent = "Copy";
          tgCopy.addEventListener("click", (ev) => {
            ev.stopPropagation();
            window.adminCopyText(u.telegram, tgCopy);
          });
          tgLine.appendChild(tgLabel);
          tgLine.appendChild(tgCopy);
          left.appendChild(tgLine);
        }

        const actions = document.createElement("div");
        actions.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
        const mkBtn = (label, color, act) => {
          const b = document.createElement("button");
          b.className = "btn-dark-pill";
          b.style.cssText = "padding:5px 10px;font-size:0.72rem;" + (color ? "color:" + color + ";" : "");
          b.textContent = label;
          b.addEventListener("click", () => window.adminUserAction(u.uid, act));
          return b;
        };
        if (plan !== "pro") actions.appendChild(mkBtn("→ Supporter", "#67e8f9", "upgrade"));
        if (plan !== "aplus") actions.appendChild(mkBtn("→ Supporter+", "#fbbf24", "upgrade_aplus"));
        if (isPaid) actions.appendChild(mkBtn("Downgrade", null, "downgrade"));
        actions.appendChild(mkBtn("Refill", null, "reset_quota"));
        actions.appendChild(mkBtn("+ Credits", null, "grant_bonus"));
        actions.appendChild(mkBtn("Delete Data", "#f43", "delete_user"));

        row.appendChild(left);
        row.appendChild(actions);
        list.appendChild(row);
      });

      box.innerHTML = "";
      box.appendChild(search);
      box.appendChild(list);
    } catch (e) {
      box.innerHTML = `<div style="color:#f43;padding:20px;">${escapeHtml(e.message)}</div>`;
    }
  }

  window.filterAdminUsers = function () {
    const q = (document.getElementById("admin-user-search").value || "").toLowerCase();
    document.querySelectorAll(".admin-user-row").forEach((r) => {
      const hay = r.dataset.search || r.dataset.email || "";
      r.style.display = hay.includes(q) ? "" : "none";
    });
  };

  window.adminUserAction = async function (uid, action) {
    const payload = { uid, action };
    if (action === "upgrade" || action === "upgrade_aplus") {
      const tierLabel = action === "upgrade_aplus" ? "ULTIMATE" : "Pro";
      const d = prompt(`Grant ${tierLabel} for how many days?`, "30");
      if (!d) return;
      payload.days = parseInt(d, 10) || 30;
    }
    if (action === "grant_bonus") {
      const b = prompt("How many bonus credits to grant? (persist across months)", "1000");
      if (!b) return;
      payload.bonus = parseInt(b, 10) || 1000;
    }
    if (action === "downgrade" && !confirm("Downgrade this user to Free?")) return;
    if (action === "reset_quota" && !confirm("Refill this user's monthly credits to their plan's allotment?")) return;
    if (action === "delete_user" && !confirm("Clear this user's OmNote data document? (Auth account will remain.)")) return;
    try {
      await api("/api/admin", { method: "POST", body: JSON.stringify(payload) });
      loadAdminUsers();
    } catch (e) { alert("Failed: " + e.message); }
  };

  window.adminResetUser = function (uid) { return window.adminUserAction(uid, "delete_user"); };

  // ---------- CREDITS (uses "quotas" panel id from HTML) ----------
  let creditConfigDraft = null;

  async function loadAdminCredits() {
    const box = document.getElementById("admin-quotas-content");
    if (!box) return;
    box.innerHTML = '<div style="color:var(--text-muted);padding:20px;text-align:center;">Loading…</div>';
    try {
      const data = await api("/api/admin?action=get_credit_config", { method: "GET" });
      const cfg = data.config || data.defaults;
      creditConfigDraft = {
        plans: { ...(cfg.plans || {}) },
        multipliers: { ...(cfg.multipliers || {}) },
        featureCaps: cfg.featureCaps ? JSON.parse(JSON.stringify(cfg.featureCaps)) : { free: {}, pro: {}, aplus: {} },
      };
      renderCreditsEditor(box, data.defaults);
    } catch (e) {
      box.innerHTML = `<div style="color:#f43;padding:20px;">${escapeHtml(e.message)}</div>`;
    }
  }

  function renderCreditsEditor(box, defaults) {
    const planColor = { free: "#94a3b8", pro: "#67e8f9", aplus: "#fbbf24" };
    const planLabel = { free: "FREE", pro: "PRO", aplus: "ULTIMATE" };
    const plans = creditConfigDraft.plans;

    let planCards = "";
    for (const p of ["free", "pro", "aplus"]) {
      const v = plans[p] ?? (defaults.plans && defaults.plans[p]) ?? 0;
      planCards += `
        <div style="padding:14px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid ${planColor[p]}55;">
          <div style="color:${planColor[p]};font-size:0.7rem;text-transform:uppercase;letter-spacing:0.08em;font-weight:800;">${planLabel[p]}</div>
          <label style="font-size:0.72rem;color:var(--text-muted);display:block;margin:8px 0 4px;">Credits per month</label>
          <input type="number" min="0" step="100" value="${v}"
            onchange="window.updateCreditPlan('${p}', this.value)"
            style="width:100%;padding:8px 10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:#fff;font-size:0.95rem;font-weight:700;">
        </div>`;
    }

    const mults = creditConfigDraft.multipliers;
    const multRows = Object.entries(mults).map(([model, mult]) => `
      <div style="display:flex;gap:8px;align-items:center;background:rgba(255,255,255,0.03);padding:8px 10px;border-radius:8px;">
        <input value="${escapeHtml(model)}" onchange="window.renameCreditMultiplier('${escapeHtml(model)}', this.value)"
          style="flex:1;padding:6px 10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:6px;color:#fff;font-family:monospace;font-size:0.82rem;">
        <input type="number" min="0.01" step="0.1" value="${mult}" onchange="window.updateCreditMultiplier('${escapeHtml(model)}', this.value)"
          style="width:90px;padding:6px 10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:6px;color:#fff;font-size:0.82rem;">
        <span style="color:var(--text-muted);font-size:0.72rem;">×</span>
        <button class="btn-dark-pill" style="padding:4px 10px;font-size:0.7rem;color:#f43;" onclick="window.removeCreditMultiplier('${escapeHtml(model)}')">Remove</button>
      </div>`).join("");

    const featureLabels = {
      chunk_plan: "Study Plan",
      summary: "Summaries",
      flashcards: "Flashcards",
      mcq: "MCQs",
      explain: "Explain",
      chat: "AI Tutor",
      insight: "Weekly Insight"
    };
    
    let capsTable = `<div style="overflow-x:auto; margin-bottom: 22px;"><table style="width:100%; min-width: 600px; border-collapse: collapse; font-size: 0.85rem; text-align: left;">
      <thead>
        <tr style="border-bottom: 1px solid rgba(255,255,255,0.1);">
          <th style="padding: 10px; color: var(--text-muted); font-weight: 600;">Feature</th>
          <th style="padding: 10px; color: ${planColor.free};">Free <span style="font-size:0.7rem;font-weight:400;">(D / M)</span></th>
          <th style="padding: 10px; color: ${planColor.pro};">Supporter <span style="font-size:0.7rem;font-weight:400;">(D / M)</span></th>
          <th style="padding: 10px; color: ${planColor.aplus};">Supporter+ <span style="font-size:0.7rem;font-weight:400;">(D / M)</span></th>
        </tr>
      </thead>
      <tbody>`;
    
    for (const [key, label] of Object.entries(featureLabels)) {
      capsTable += `<tr style="border-bottom: 1px solid rgba(255,255,255,0.05);">
        <td style="padding: 10px; font-weight: 600; color: #fff;">${label} <br><span style="font-size:0.7rem;color:var(--text-muted);font-weight:400;">${key}</span></td>`;
      for (const p of ["free", "pro", "aplus"]) {
        const v = creditConfigDraft.featureCaps[p]?.[key] || defaults.featureCaps?.[p]?.[key] || { daily: 0, monthly: 0 };
        capsTable += `<td style="padding: 10px;">
          <input type="number" value="${v.daily}" min="0" onchange="window.updateFeatureCap('${p}', '${key}', 'daily', this.value)" style="width:50px; padding:4px; background:rgba(255,255,255,0.05); border:1px solid rgba(255,255,255,0.1); border-radius:4px; color:#fff; text-align:center;" title="Daily Cap (0=Unlimited)"> / 
          <input type="number" value="${v.monthly}" min="0" onchange="window.updateFeatureCap('${p}', '${key}', 'monthly', this.value)" style="width:60px; padding:4px; background:rgba(255,255,255,0.05); border:1px solid rgba(255,255,255,0.1); border-radius:4px; color:#fff; text-align:center;" title="Monthly Cap (0=Unlimited)">
        </td>`;
      }
      capsTable += `</tr>`;
    }
    capsTable += `</tbody></table></div>`;

    box.innerHTML = `
      <div style="margin-bottom:14px;color:var(--text-secondary);font-size:0.88rem;line-height:1.55;">
        Credits meter <b>real token usage</b>: <code>credits = ceil(tokens / 1000) × modelMultiplier</code> (floor 1).<br>
        Baseline is Gemini 3.1 Flash Lite (~$0.19 / 1M tokens) — 1 credit ≈ $0.00019 raw cost.
      </div>

      <div style="margin-bottom:8px;font-size:0.75rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;font-weight:700;">Monthly credit allotments</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin-bottom:22px;">
        ${planCards}
      </div>

      <div style="margin-bottom:8px;font-size:0.75rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;font-weight:700;">Per-Plan Feature Caps (0 = unlimited)</div>
      ${capsTable}

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <div style="font-size:0.75rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;font-weight:700;">Model cost multipliers</div>
        <button class="btn-dark-pill" style="padding:5px 10px;font-size:0.72rem;" onclick="window.addCreditMultiplier()">+ Add model</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:16px;">
        ${multRows || `<div style="color:var(--text-muted);font-size:0.85rem;padding:12px;">No multipliers — defaults apply (1.0×).</div>`}
      </div>

      <div style="display:flex;gap:10px;margin-top:20px;">
        <button class="btn-action primary" style="padding:10px 20px;" onclick="window.saveAdminCredits()">Save credits config</button>
        <button class="btn-dark-pill" style="padding:10px 16px;" onclick="window.resetAdminCredits()">Reset to defaults</button>
      </div>`;
  }

  window.updateCreditPlan = function (plan, value) {
    creditConfigDraft.plans[plan] = Math.max(0, parseInt(value, 10) || 0);
  };
  window.updateCreditMultiplier = function (model, value) {
    const v = parseFloat(value);
    if (v > 0) creditConfigDraft.multipliers[model] = v;
  };
  window.renameCreditMultiplier = function (oldModel, newModel) {
    const clean = String(newModel || "").trim();
    if (!clean || clean === oldModel) return;
    creditConfigDraft.multipliers[clean] = creditConfigDraft.multipliers[oldModel];
    delete creditConfigDraft.multipliers[oldModel];
    loadAdminCredits();
  };
  window.removeCreditMultiplier = function (model) {
    delete creditConfigDraft.multipliers[model];
    loadAdminCredits();
  };
  window.addCreditMultiplier = function () {
    const model = prompt("Model id (e.g. gemini-2.5-flash):", "");
    if (!model) return;
    creditConfigDraft.multipliers[model.trim()] = 1.0;
    loadAdminCredits();
  };
  window.updateFeatureCap = function(plan, key, type, value) {
    if (!creditConfigDraft.featureCaps[plan]) creditConfigDraft.featureCaps[plan] = {};
    if (!creditConfigDraft.featureCaps[plan][key]) creditConfigDraft.featureCaps[plan][key] = { daily: 0, monthly: 0 };
    creditConfigDraft.featureCaps[plan][key][type] = Math.max(0, parseInt(value, 10) || 0);
  };
  window.saveAdminCredits = async function () {
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "set_credit_config", config: creditConfigDraft }),
      });
      alert("Credits config saved.");
    } catch (e) { alert("Failed: " + e.message); }
  };
  window.resetAdminCredits = function () {
    if (!confirm("Reset to hardcoded defaults? (You'll still need to click Save.)")) return;
    loadAdminCredits();
  };

  // ---------- PAYMENTS ----------
  let paymentsDraft = null;

  async function loadAdminPayments() {
    const box = document.getElementById("admin-payments-content");
    if (!box) return;
    box.innerHTML = '<div style="color:var(--text-muted);padding:20px;text-align:center;">Loading…</div>';
    try {
      const data = await api("/api/admin?action=get_payments_settings", { method: "GET" });
      paymentsDraft = JSON.parse(JSON.stringify(data.settings));
      renderPaymentsEditor(box, !!data.kashierConfigured);
    } catch (e) {
      box.innerHTML = `<div style="color:#f43;padding:20px;">${escapeHtml(e.message)}</div>`;
    }
  }

  function renderPaymentsEditor(box, kashierConfigured) {
    const s = paymentsDraft;
    const statusChip = kashierConfigured
      ? '<span style="background:rgba(16,185,129,0.15);color:#6ee7b7;border:1px solid rgba(16,185,129,0.35);padding:3px 10px;border-radius:999px;font-size:0.7rem;font-weight:700;"><i data-lucide="check-circle-2" style="width:12px;height:12px;vertical-align:-2px;"></i> Kashier keys configured</span>'
      : '<span style="background:rgba(245,158,11,0.15);color:#fcd34d;border:1px solid rgba(245,158,11,0.35);padding:3px 10px;border-radius:999px;font-size:0.7rem;font-weight:700;"><i data-lucide="alert-triangle" style="width:12px;height:12px;vertical-align:-2px;"></i> Kashier keys missing</span>';
    const masterChip = s.enabled
      ? '<span style="background:rgba(16,185,129,0.15);color:#6ee7b7;border:1px solid rgba(16,185,129,0.35);padding:3px 10px;border-radius:999px;font-size:0.7rem;font-weight:700;">LIVE</span>'
      : '<span style="background:rgba(244,63,94,0.15);color:#fca5a5;border:1px solid rgba(244,63,94,0.35);padding:3px 10px;border-radius:999px;font-size:0.7rem;font-weight:700;">DISABLED</span>';

    const toggleRow = (id, label, sub, checked) => `
      <label for="${id}" style="display:flex;justify-content:space-between;align-items:center;gap:14px;padding:12px 14px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:10px;cursor:pointer;">
        <div style="min-width:0;">
          <div style="font-weight:700;color:var(--text-primary);font-size:0.9rem;">${label}</div>
          <div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">${sub}</div>
        </div>
        <input id="${id}" type="checkbox" ${checked ? "checked" : ""} style="width:18px;height:18px;cursor:pointer;accent-color:#06b6d4;">
      </label>`;

    box.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px;flex-wrap:wrap;">
        <div style="font-size:0.75rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;font-weight:700;">Payment wall</div>
        ${masterChip}${statusChip}
      </div>

      <div style="margin-bottom:14px;color:var(--text-secondary);font-size:0.85rem;line-height:1.55;">
        Toggle the payment wall globally or per plan / currency. When disabled, upgrade attempts return the message below and the checkout button won't open Kashier.
      </div>

      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:18px;">
        ${toggleRow("pay-enabled", "Master switch", "Turn the whole payment wall on or off.", s.enabled)}
      </div>

      <div style="margin:8px 0;font-size:0.72rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;font-weight:700;">Plans available for purchase</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;margin-bottom:18px;">
        ${toggleRow("pay-plan-pro", "Pro plan", "Allow users to buy the Pro tier.", s.allowedPlans.pro)}
        ${toggleRow("pay-plan-aplus", "Ultimate plan", "Allow users to buy the Ultimate tier.", s.allowedPlans.aplus)}
      </div>

      <div style="margin:8px 0;font-size:0.72rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;font-weight:700;">Currencies accepted</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;margin-bottom:18px;">
        ${toggleRow("pay-cur-usd", "USD", "Charge international users in US dollars.", s.allowedCurrencies.USD)}
        ${toggleRow("pay-cur-egp", "EGP", "Charge Egyptian users in local currency.", s.allowedCurrencies.EGP)}
      </div>

      <div style="margin:8px 0;font-size:0.72rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;font-weight:700;">Message shown when payments are disabled</div>
      <textarea id="pay-reason" rows="2" maxlength="400" style="width:100%;padding:10px 12px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:#fff;font-size:0.85rem;font-family:inherit;resize:vertical;margin-bottom:18px;">${escapeHtml(s.reason || "")}</textarea>

      <div style="display:flex;gap:10px;">
        <button class="btn-action primary" style="padding:10px 20px;" onclick="window.saveAdminPayments()">Save payment settings</button>
        <button class="btn-dark-pill" style="padding:10px 16px;" onclick="loadAdminPayments()">Reload</button>
      </div>
    `;
    if (window.lucide && window.lucide.createIcons) window.lucide.createIcons();
  }

  window.saveAdminPayments = async function () {
    if (!paymentsDraft) return;
    const patch = {
      enabled: !!document.getElementById("pay-enabled")?.checked,
      reason: (document.getElementById("pay-reason")?.value || "").trim(),
      allowedPlans: {
        pro: !!document.getElementById("pay-plan-pro")?.checked,
        aplus: !!document.getElementById("pay-plan-aplus")?.checked,
      },
      allowedCurrencies: {
        USD: !!document.getElementById("pay-cur-usd")?.checked,
        EGP: !!document.getElementById("pay-cur-egp")?.checked,
      },
    };
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "set_payments_settings", payments: patch }),
      });
      alert("Payment settings saved.");
      loadAdminPayments();
    } catch (e) { alert("Failed: " + e.message); }
  };
  window.loadAdminPayments = loadAdminPayments;

  // ---------- NOTIFICATIONS ----------
  let notifUsersCache = [];

  async function loadAdminNotifications() {
    const box = document.getElementById("admin-notifications-content");
    if (!box) return;
    box.innerHTML = '<div style="color:var(--text-muted);padding:20px;text-align:center;">Loading…</div>';
    try {
      const [usersRes, sentRes] = await Promise.all([
        api("/api/admin?action=list_users", { method: "GET" }),
        api("/api/notifications?action=list_sent", { method: "GET" }),
      ]);
      notifUsersCache = (usersRes.users || []).map((u) => ({
        uid: u.uid, email: u.email || "", plan: u.plan || "free", proUntil: u.proUntil || null,
      }));
      renderNotifPanel(box, sentRes.notifications || []);
    } catch (e) {
      box.innerHTML = `<div style="color:#f43;padding:20px;">${escapeHtml(e.message)}</div>`;
    }
  }

  function renderNotifPanel(box, sent) {
    box.innerHTML = `
      <div class="notif-admin-wrap">
        <div class="notif-admin-card">
          <div class="notif-admin-title"><i data-lucide="megaphone"></i> Compose notification</div>

          <div class="notif-form-grid">
            <label class="notif-field">
              <span>Title</span>
              <input id="na-title" maxlength="120" placeholder="e.g. New feature: Study Together" />
            </label>
            <label class="notif-field">
              <span>Type</span>
              <select id="na-type">
                <option value="info">Info</option>
                <option value="success">Success</option>
                <option value="warning">Warning</option>
                <option value="promo">Promo</option>
              </select>
            </label>
            <label class="notif-field notif-field-full">
              <span>Message</span>
              <textarea id="na-body" maxlength="600" rows="3" placeholder="Short message users see in their bell…"></textarea>
            </label>
            <label class="notif-field">
              <span>Link (optional)</span>
              <select id="na-link-kind">
                <option value="">No link</option>
                <option value="url">External URL</option>
                <option value="tab">Open app tab</option>
              </select>
            </label>
            <label class="notif-field">
              <span id="na-link-value-label">Link value</span>
              <input id="na-link-value" placeholder="https://…" />
            </label>
          </div>

          <div class="notif-audience">
            <div class="notif-audience-label">Audience</div>
            <div class="notif-audience-row">
              <label><input type="radio" name="na-aud" value="all" checked /> Everyone</label>
              <label><input type="radio" name="na-aud" value="plan" /> By plan</label>
              <label><input type="radio" name="na-aud" value="users" /> Specific users</label>
            </div>
            <div id="na-aud-plan" class="notif-audience-sub" style="display:none;">
              <label><input type="checkbox" value="free" /> Free</label>
              <label><input type="checkbox" value="pro" /> Pro</label>
              <label><input type="checkbox" value="aplus" /> Ultimate</label>
            </div>
            <div id="na-aud-users" class="notif-audience-sub" style="display:none;">
              <input id="na-user-search" placeholder="Search users by email…" />
              <div id="na-user-list" class="notif-user-list"></div>
              <div class="notif-user-count"><span id="na-user-count">0</span> selected</div>
            </div>
          </div>

          <div class="notif-actions">
            <button class="btn-primary" id="na-send"><i data-lucide="send"></i> Send</button>
            <span id="na-status" class="notif-status"></span>
          </div>
        </div>

        <div class="notif-admin-card">
          <div class="notif-admin-title"><i data-lucide="history"></i> Recent broadcasts</div>
          <div id="na-history" class="notif-history"></div>
        </div>
      </div>
    `;

    // Link kind changes placeholder
    const linkKind = box.querySelector("#na-link-kind");
    const linkValue = box.querySelector("#na-link-value");
    const linkLabel = box.querySelector("#na-link-value-label");
    function syncLinkUI() {
      if (linkKind.value === "url") {
        linkValue.placeholder = "https://…";
        linkLabel.textContent = "URL";
        linkValue.disabled = false;
      } else if (linkKind.value === "tab") {
        linkValue.placeholder = "study-plan | summary | ai-tutor | review";
        linkLabel.textContent = "Tab name";
        linkValue.disabled = false;
      } else {
        linkValue.value = "";
        linkValue.placeholder = "No link";
        linkLabel.textContent = "Link value";
        linkValue.disabled = true;
      }
    }
    linkKind.addEventListener("change", syncLinkUI);
    syncLinkUI();

    // Audience toggles
    const audPlan = box.querySelector("#na-aud-plan");
    const audUsers = box.querySelector("#na-aud-users");
    box.querySelectorAll('input[name="na-aud"]').forEach((r) => {
      r.addEventListener("change", () => {
        const v = box.querySelector('input[name="na-aud"]:checked').value;
        audPlan.style.display = v === "plan" ? "flex" : "none";
        audUsers.style.display = v === "users" ? "block" : "none";
        if (v === "users") renderUserPicker("");
      });
    });

    // User picker
    const selected = new Set();
    function renderUserPicker(q) {
      const list = box.querySelector("#na-user-list");
      const term = (q || "").trim().toLowerCase();
      const rows = notifUsersCache
        .filter((u) => !term || (u.email || "").toLowerCase().includes(term) || u.uid.includes(term))
        .slice(0, 100);
      list.innerHTML = rows.map((u) => `
        <label class="notif-user-row">
          <input type="checkbox" data-uid="${escapeHtml(u.uid)}" ${selected.has(u.uid) ? "checked" : ""}/>
          <span class="notif-user-email">${escapeHtml(u.email || "(no email)")}</span>
          <span class="notif-user-plan">${escapeHtml(u.plan)}</span>
        </label>
      `).join("") || `<div style="padding:14px;color:var(--text-muted);font-size:0.8rem;">No users</div>`;
      list.querySelectorAll("input[type=checkbox]").forEach((cb) => {
        cb.addEventListener("change", () => {
          const uid = cb.dataset.uid;
          if (cb.checked) selected.add(uid); else selected.delete(uid);
          box.querySelector("#na-user-count").textContent = String(selected.size);
        });
      });
    }
    box.querySelector("#na-user-search").addEventListener("input", (e) => renderUserPicker(e.target.value));

    // Send handler
    box.querySelector("#na-send").addEventListener("click", async () => {
      const btn = box.querySelector("#na-send");
      const status = box.querySelector("#na-status");
      const title = box.querySelector("#na-title").value.trim();
      const bodyTxt = box.querySelector("#na-body").value.trim();
      const type = box.querySelector("#na-type").value;
      const linkK = linkKind.value;
      const linkV = linkValue.value.trim();
      const audMode = box.querySelector('input[name="na-aud"]:checked').value;
      if (!title || !bodyTxt) { status.textContent = "Title and message are required."; status.style.color = "#f87171"; return; }

      let audience;
      if (audMode === "all") audience = { mode: "all" };
      else if (audMode === "plan") {
        const plans = [...box.querySelectorAll("#na-aud-plan input:checked")].map((el) => el.value);
        if (!plans.length) { status.textContent = "Pick at least one plan."; status.style.color = "#f87171"; return; }
        audience = { mode: "plan", plans };
      } else {
        if (selected.size === 0) { status.textContent = "Select at least one user."; status.style.color = "#f87171"; return; }
        audience = { mode: "users", userIds: [...selected] };
      }
      const link = linkK ? { kind: linkK, value: linkV } : null;

      btn.disabled = true;
      status.textContent = "Sending…";
      status.style.color = "var(--text-muted)";
      try {
        const res = await api("/api/notifications", {
          method: "POST",
          body: JSON.stringify({ action: "send", title, body: bodyTxt, type, link, audience }),
        });
        status.textContent = `Sent to ${res.recipientCount} user${res.recipientCount === 1 ? "" : "s"}.`;
        status.style.color = "#22c55e";
        box.querySelector("#na-title").value = "";
        box.querySelector("#na-body").value = "";
        linkValue.value = "";
        loadAdminNotifications();
      } catch (e) {
        status.textContent = e.message;
        status.style.color = "#f87171";
      } finally {
        btn.disabled = false;
      }
    });

    // History render
    const histBox = box.querySelector("#na-history");
    if (!sent.length) {
      histBox.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text-muted);font-size:0.85rem;">No broadcasts yet.</div>`;
    } else {
      histBox.innerHTML = sent.map((n) => {
        const when = n.createdAt ? new Date(n.createdAt).toLocaleString() : "";
        return `
          <div class="notif-hist-row">
            <div class="notif-hist-body">
              <div class="notif-hist-top">
                <span class="notif-hist-type notif-hist-type-${escapeHtml(n.type)}">${escapeHtml(n.type)}</span>
                <b>${escapeHtml(n.title)}</b>
              </div>
              <div class="notif-hist-msg">${escapeHtml(n.body)}</div>
              <div class="notif-hist-meta">${escapeHtml(n.audienceSummary)} · ${escapeHtml(when)} · by ${escapeHtml(n.createdByEmail)}</div>
            </div>
            <button class="btn-dark-pill notif-hist-del" data-id="${escapeHtml(n.id)}"><i data-lucide="trash-2"></i></button>
          </div>`;
      }).join("");
      histBox.querySelectorAll(".notif-hist-del").forEach((b) => {
        b.addEventListener("click", async () => {
          if (!confirm("Delete this broadcast from history?\n(Per-user copies already delivered are kept.)")) return;
          try {
            await api("/api/notifications", { method: "POST", body: JSON.stringify({ action: "delete", id: b.dataset.id }) });
            loadAdminNotifications();
          } catch (e) { alert("Failed: " + e.message); }
        });
      });
    }

    if (window.lucide && window.lucide.createIcons) window.lucide.createIcons();
  }
  window.loadAdminNotifications = loadAdminNotifications;

  // Mirror user to /users_index so it exists for server reads.
  window.mirrorUserToIndex = async function (user) {
    if (!user || !window.fsdb) return;
    try {
      await fsdb.collection("users_index").doc(user.uid).set(
        {
          email: user.email || "",
          lastSeen: firebase.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
    } catch (e) {
      console.warn("users_index mirror failed:", e && e.message);
    }
  };

  function attachAuthListener() {
    if (!window.firebase || !firebase.auth) {
      setTimeout(attachAuthListener, 200);
      return;
    }
    firebase.auth().onAuthStateChanged(function (user) {
      if (user) {
        whoamiChecked = false; whoamiPromise = null; // re-verify on account switch — never reuse previous account's result
        window.mirrorUserToIndex(user);
        window.showAdminButton();
      } else {
        whoamiChecked = false; isAdminCache = false;
        window.isAdminCache = false;
        window.isQBankAdmin = false;
        try { sessionStorage.removeItem('exora_is_admin'); } catch (_) {}
        const btn = document.getElementById("admin-panel-btn");
        if (btn) btn.style.display = "none";
        const w = document.getElementById('admin-diagnostic-widget');
        if (w) w.remove();
      }
    });
  }
  attachAuthListener();

  // ---------- STATS ----------
  function relTime(iso) {
    if (!iso) return "never";
    const diff = Date.now() - new Date(iso).getTime();
    if (diff < 60_000) return "just now";
    if (diff < 3600_000) return Math.floor(diff / 60_000) + "m ago";
    if (diff < 86400_000) return Math.floor(diff / 3600_000) + "h ago";
    if (diff < 30 * 86400_000) return Math.floor(diff / 86400_000) + "d ago";
    return new Date(iso).toLocaleDateString();
  }

  // Newest of AI usage (lastSeenIso), in-app interaction (lastActiveIso)
  // and Firebase Auth sign-in / token refresh (lastLoginIso)
  function lastActivityIso(u) {
    if (!u) return "";
    return [u.lastActiveIso, u.lastSeenIso, u.lastLoginIso]
      .filter(Boolean)
      .sort()
      .pop() || "";
  }


  async function loadAdminStats() {
    const box = document.getElementById("admin-stats-content");
    if (!box) return;
    box.innerHTML = '<div style="color:var(--text-muted);padding:20px;text-align:center;">Loading stats…</div>';
    try {
      const [ov, usersData, breakdown] = await Promise.all([
        api("/api/admin?action=stats_overview", { method: "GET" }),
        api("/api/admin?action=list_users", { method: "GET" }),
        api("/api/admin?action=stats_qbank_breakdown", { method: "GET" }).catch(() => null),
      ]);
      renderStatsTab(box, ov, usersData.users || [], breakdown || null);
    } catch (e) {
      box.innerHTML = `<div style="color:#f43;padding:20px;">${escapeHtml(e.message)}</div>`;
    }
  }

  function statCard(label, value, sub, accent) {
    const color = accent || "var(--accent-cyan)";
    return `<div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:16px;">
      <div style="font-size:0.72rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;font-weight:700;">${escapeHtml(label)}</div>
      <div style="font-size:1.8rem;font-weight:800;color:${color};margin-top:6px;line-height:1.1;">${escapeHtml(value)}</div>
      ${sub ? `<div style="font-size:0.72rem;color:var(--text-muted);margin-top:4px;">${escapeHtml(sub)}</div>` : ""}
    </div>`;
  }

  // Most-answered leaderboards (Top QBanks / Subjects / Categories).
  // Counts accumulate from new answers via server-side counters; answers
  // submitted before this shipped are not included.
  function boardCol(title, accent, items) {
    const top = (items || []).slice(0, 8);
    const max = top.length ? Math.max(...top.map((i) => i.answers)) : 0;
    const rows = top.map((i) => {
      const pct = max ? Math.max(4, Math.round((i.answers / max) * 100)) : 0;
      return `<div style="margin-bottom:9px;">
        <div style="display:flex;justify-content:space-between;gap:8px;font-size:0.76rem;margin-bottom:3px;">
          <span style="color:var(--text-primary);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(i.label)}</span>
          <span style="color:var(--text-secondary);font-variant-numeric:tabular-nums;flex-shrink:0;">${fmt(i.answers)}</span>
        </div>
        <div style="height:6px;border-radius:999px;background:rgba(255,255,255,0.07);overflow:hidden;">
          <div style="height:100%;width:${pct}%;border-radius:999px;background:${accent};"></div>
        </div>
      </div>`;
    }).join("");
    return `<div style="flex:1;min-width:220px;background:rgba(255,255,255,0.02);border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:14px 16px;">
      <div style="font-size:0.7rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;font-weight:700;margin-bottom:12px;">${escapeHtml(title)}</div>
      ${rows || `<div style="font-size:0.76rem;color:var(--text-muted);padding:6px 0;">No answers counted yet.</div>`}
    </div>`;
  }

  function breakdownBoards(bd) {
    if (!bd) return "";
    const banks = (bd.banks || []).map((b) => ({ label: b.name || b.bankId, answers: b.answers }));
    const subjects = (bd.subjects || []).map((s) => ({ label: s.name, answers: s.answers }));
    const chapters = (bd.chapters || []).map((c) => ({
      label: c.subject ? `${c.subject} · ${c.chapter}` : c.chapter,
      answers: c.answers,
    }));
    const empty = !banks.length && !subjects.length && !chapters.length;
    return `<div style="margin-bottom:20px;">
      <div style="font-size:0.78rem;font-weight:700;color:var(--text-primary);margin-bottom:2px;">Most answered</div>
      <div style="font-size:0.7rem;color:var(--text-muted);margin-bottom:12px;">${empty ? "Counts start from new answers — ask a question to seed the boards." : `Across ${fmt(bd.total || 0)} counted answers`}</div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;">
        ${boardCol("Top QBanks", "#22d3ee", banks)}
        ${boardCol("Top Subjects", "#a78bfa", subjects)}
        ${boardCol("Top Categories", "#f59e0b", chapters)}
      </div>
    </div>`;
  }

  function renderStatsTab(box, ov, users, breakdown) {
    // App-wide totals (fall back to summing the user list if aggregation is missing).
    const sumQ = users.reduce((a, u) => a + Number(u.qbankAnswerCount || 0), 0);
    const sumF = users.reduce((a, u) => a + Number(u.flashcardCount || 0), 0);
    const totalQ = Number(ov.totalQbankAnswers || 0) || sumQ;
    const totalF = Number(ov.totalFlashcards || 0) || sumF;
    const totalU = Number(ov.totalUsers || 0) || users.length;

    const cards = [
      statCard("Total Users", fmt(totalU), "registered accounts", "#a78bfa"),
      statCard("Active · 30 min", fmt(ov.active30m || 0), `of ${fmt(totalU)} · ${fmt(ov.active24h || 0)} in 24h`, "#22d3ee"),
      statCard("Flashcards", fmt(totalF), "app-wide total", "#f59e0b"),
      statCard("QBank Answers", fmt(totalQ), "questions answered app-wide", "#06b6d4"),
    ].join("");

    const withMeta = users.map((u) => ({
      u,
      q: Number(u.qbankAnswerCount || 0),
      f: Number(u.flashcardCount || 0),
      last: lastActivityIso(u),
    }));

    const rowsHtml = (list) => list.map(({ u, q, f, last }) => {
      return `<tr data-uid="${escapeHtml(u.uid)}" data-email="${escapeHtml((u.email || "").toLowerCase())}" data-q="${q}" data-f="${f}" data-last="${escapeHtml(last || "")}" style="border-top:1px solid rgba(255,255,255,0.06);cursor:pointer;">
        <td style="padding:10px 8px;color:var(--text-primary);word-break:break-all;">${escapeHtml(u.email || "(no email)")}${u.noProfile ? `<div style="font-size:0.64rem;color:var(--text-muted);">signed in · no data yet</div>` : ""}</td>
        <td style="padding:10px 8px;color:var(--text-secondary);text-align:right;font-variant-numeric:tabular-nums;">${fmt(f)}</td>
        <td style="padding:10px 8px;color:var(--text-secondary);text-align:right;font-variant-numeric:tabular-nums;font-weight:700;">${fmt(q)}</td>
        <td style="padding:10px 8px;color:var(--text-secondary);white-space:nowrap;">${escapeHtml(relTime(last))}${u.lastActionLabel ? `<div style="font-size:0.66rem;color:var(--text-muted);">${escapeHtml(u.lastActionLabel)}</div>` : ""}</td>
        <td style="padding:10px 8px;text-align:right;"><button class="btn-dark-pill" style="padding:5px 10px;font-size:0.7rem;" data-open-uid="${escapeHtml(u.uid)}">Details</button></td>
      </tr>`;
    }).join("");

    box.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:20px;">${cards}</div>
      ${breakdownBoards(breakdown)}
      <div style="display:flex;gap:10px;align-items:center;margin-bottom:10px;flex-wrap:wrap;">
        <input id="admin-stats-search" placeholder="Search by email…" style="flex:1;min-width:220px;padding:10px 12px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:#fff;font-size:0.85rem;">
        <select id="admin-stats-sort" style="padding:10px 12px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:#fff;font-size:0.8rem;">
          <option value="active">Sort: most active</option>
          <option value="qbank">Sort: most QBank answers</option>
          <option value="flash">Sort: most flashcards</option>
        </select>
        <button class="btn-dark-pill" id="admin-stats-refresh" style="padding:9px 14px;font-size:0.75rem;">Refresh</button>
      </div>
      <div style="max-height:50vh;overflow-y:auto;border:1px solid rgba(255,255,255,0.08);border-radius:12px;">
        <table style="width:100%;border-collapse:collapse;font-size:0.82rem;">
          <thead><tr style="background:rgba(255,255,255,0.04);">
            <th style="padding:10px 8px;text-align:left;color:var(--text-muted);font-weight:700;font-size:0.7rem;text-transform:uppercase;">User</th>
            <th style="padding:10px 8px;text-align:right;color:var(--text-muted);font-weight:700;font-size:0.7rem;text-transform:uppercase;">Flashcards</th>
            <th style="padding:10px 8px;text-align:right;color:var(--text-muted);font-weight:700;font-size:0.7rem;text-transform:uppercase;">QBank Answers</th>
            <th style="padding:10px 8px;text-align:left;color:var(--text-muted);font-weight:700;font-size:0.7rem;text-transform:uppercase;">Last Active</th>
            <th style="padding:10px 8px;"></th>
          </tr></thead>
          <tbody id="admin-stats-rows">${rowsHtml(withMeta) || '<tr><td colspan="5" style="padding:20px;text-align:center;color:var(--text-muted);">No users yet.</td></tr>'}</tbody>
        </table>
      </div>
      <div id="admin-stats-detail"></div>
    `;

    const applyFilter = () => {
      const q = (document.getElementById("admin-stats-search").value || "").toLowerCase();
      const sort = document.getElementById("admin-stats-sort").value;
      let list = withMeta.filter(({ u }) => (u.email || "").toLowerCase().includes(q));
      if (sort === "qbank") list.sort((a, b) => b.q - a.q);
      else if (sort === "flash") list.sort((a, b) => b.f - a.f);
      else list.sort((a, b) => String(b.last || "").localeCompare(String(a.last || "")));
      document.getElementById("admin-stats-rows").innerHTML = rowsHtml(list) || '<tr><td colspan="5" style="padding:20px;text-align:center;color:var(--text-muted);">No matches.</td></tr>';
      bindRows();
    };
    const search = document.getElementById("admin-stats-search");
    if (search) search.oninput = applyFilter;
    const sortSel = document.getElementById("admin-stats-sort");
    if (sortSel) sortSel.onchange = applyFilter;
    const refresh = document.getElementById("admin-stats-refresh");
    if (refresh) refresh.onclick = () => loadAdminStats();
    const bindRows = () => {
      box.querySelectorAll("[data-open-uid]").forEach((b) => {
        b.addEventListener("click", (ev) => {
          ev.stopPropagation();
          openUserStatsDetail(b.getAttribute("data-open-uid"));
        });
      });
      box.querySelectorAll("#admin-stats-rows tr[data-uid]").forEach((tr) => {
        tr.addEventListener("click", () => openUserStatsDetail(tr.getAttribute("data-uid")));
      });
    };
    bindRows();
  }

  async function openUserStatsDetail(uid) {
    const host = document.getElementById("admin-stats-detail");
    if (!host) return;
    host.innerHTML = `<div style="margin-top:16px;padding:20px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:12px;color:var(--text-muted);text-align:center;">Loading user…</div>`;
    try {
      const d = await api(`/api/admin?action=stats_user_detail&uid=${encodeURIComponent(uid)}`, { method: "GET" });
      const fc = Number(d.flashcardCount ?? d.totalFlashcards ?? 0);
      const qa = Number(d.qbankAnswers ?? 0);
      const tops = Array.isArray(d.topSubjects) ? d.topSubjects.slice(0, 5) : [];
      const topMax = tops.length ? Math.max(...tops.map((t) => Number(t.answers) || 0)) : 0;
      const topsHtml = tops.map((t) => {
        const n = Number(t.answers) || 0;
        const pct = topMax ? Math.max(4, Math.round((n / topMax) * 100)) : 0;
        return `<div style="margin-bottom:8px;">
          <div style="display:flex;justify-content:space-between;gap:8px;font-size:0.76rem;margin-bottom:3px;">
            <span style="color:var(--text-primary);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(t.subject)}</span>
            <span style="color:var(--text-secondary);font-variant-numeric:tabular-nums;flex-shrink:0;">${fmt(n)}</span>
          </div>
          <div style="height:6px;border-radius:999px;background:rgba(255,255,255,0.07);overflow:hidden;">
            <div style="height:100%;width:${pct}%;border-radius:999px;background:#a78bfa;"></div>
          </div>
        </div>`;
      }).join("");
      const tgLabel = d.telegramType === "phone" ? "Telegram phone"
        : d.telegramType === "username" ? "Telegram username"
        : "Telegram";
      host.innerHTML = `
        <div style="margin-top:16px;padding:20px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:10px;">
            <div>
              <div style="font-weight:700;color:var(--text-primary);word-break:break-all;">${escapeHtml(d.email || "(no email)")}</div>
              <div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">uid: ${escapeHtml(d.uid)} · last active ${escapeHtml(relTime(lastActivityIso(d)))}${d.lastActionLabel ? " (" + escapeHtml(d.lastActionLabel) + ")" : ""}</div>
            </div>
            <button class="btn-dark-pill" style="padding:6px 12px;font-size:0.75rem;" onclick="document.getElementById('admin-stats-detail').innerHTML='';">Close</button>
          </div>
          ${d.telegram ? `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;margin-bottom:12px;background:rgba(6,182,212,0.08);border:1px solid rgba(6,182,212,0.22);border-radius:10px;">
            <span style="font-size:0.68rem;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#22d3ee;">${escapeHtml(tgLabel)}</span>
            <b style="color:var(--text-primary);word-break:break-all;">${escapeHtml(d.telegram)}</b>
            <button class="btn-dark-pill" style="padding:3px 10px;font-size:0.7rem;margin-left:auto;" data-copy="${escapeHtml(d.telegram)}" onclick="window.adminCopyText(this.dataset.copy, this)">Copy</button>
          </div>` : `<div style="padding:10px 12px;margin-bottom:12px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:10px;font-size:0.74rem;color:var(--text-muted);">Telegram contact not provided.</div>`}
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;">
            ${statCard("Flashcards", fmt(fc), "user total", "#f59e0b")}
            ${statCard("QBank Answers", fmt(qa), "questions answered", "#06b6d4")}
            ${statCard("Last Active", relTime(lastActivityIso(d)), d.lastActionLabel ? escapeHtml(d.lastActionLabel) : "last seen", "#22d3ee")}
          </div>
          ${topsHtml ? `<div style="margin-top:14px;">
            <div style="font-size:0.72rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;font-weight:700;margin-bottom:8px;">Most answered subjects</div>
            ${topsHtml}
          </div>` : ""}
        </div>
      `;
      host.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) {
      host.innerHTML = `<div style="margin-top:16px;padding:16px;color:#f43;border:1px solid rgba(255,50,50,0.2);border-radius:10px;">${escapeHtml(e.message)}</div>`;
    }
  }

  // ---------- SUPPORT ----------
  let supportState = { status: "all", tickets: [], currentId: null, thread: null };

  async function loadAdminSupport() {
    const box = document.getElementById("admin-support-content");
    if (!box) return;
    box.innerHTML = '<div style="color:var(--text-muted);padding:20px;text-align:center;">Loading tickets…</div>';
    try {
      const data = await api(`/api/support?action=admin_list&status=${encodeURIComponent(supportState.status)}`, { method: "GET" });
      supportState.tickets = data.tickets || [];
      renderSupportTab(box);
    } catch (e) {
      box.innerHTML = `<div style="color:#f43;padding:20px;">${escapeHtml(e.message)}</div>`;
    }
  }

  function renderSupportTab(box) {
    const filterBtn = (v, label) => `<button class="btn-dark-pill support-filter ${supportState.status === v ? "is-active" : ""}" data-filter="${v}" style="padding:6px 12px;font-size:0.75rem;">${label}</button>`;
    const rows = supportState.tickets.map((t) => `
      <tr data-open="${escapeHtml(t.id)}" style="border-top:1px solid rgba(255,255,255,0.06);cursor:pointer;${t.adminUnread ? "background:rgba(6,182,212,0.06);" : ""}">
        <td style="padding:10px 8px;color:var(--text-primary);">
          <div style="font-weight:600;">${escapeHtml(t.subject)}</div>
          <div style="font-size:0.7rem;color:var(--text-muted);margin-top:2px;">${escapeHtml(t.lastMessagePreview || "")}</div>
        </td>
        <td style="padding:10px 8px;color:var(--text-secondary);white-space:nowrap;">${escapeHtml(t.email)}</td>
        <td style="padding:10px 8px;color:var(--text-secondary);white-space:nowrap;">${escapeHtml(t.category)}</td>
        <td style="padding:10px 8px;white-space:nowrap;">
          <span style="padding:3px 8px;border-radius:999px;font-size:0.7rem;font-weight:700;text-transform:uppercase;${t.status === "resolved" ? "background:rgba(34,197,94,0.15);color:#22c55e;" : "background:rgba(6,182,212,0.15);color:#22d3ee;"}">${escapeHtml(t.status)}</span>
        </td>
        <td style="padding:10px 8px;color:var(--text-secondary);white-space:nowrap;">${escapeHtml(relTime(t.lastMessageAt || t.createdAt))}</td>
      </tr>
    `).join("");

    box.innerHTML = `
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;flex-wrap:wrap;">
        ${filterBtn("all", "All")}
        ${filterBtn("open", "Open")}
        ${filterBtn("resolved", "Resolved")}
        <button class="btn-dark-pill" id="admin-support-refresh" style="padding:6px 12px;font-size:0.75rem;margin-left:auto;">Refresh</button>
      </div>
      <div style="max-height:50vh;overflow-y:auto;border:1px solid rgba(255,255,255,0.08);border-radius:12px;">
        <table style="width:100%;border-collapse:collapse;font-size:0.82rem;">
          <thead><tr style="background:rgba(255,255,255,0.04);">
            <th style="padding:10px 8px;text-align:left;color:var(--text-muted);font-weight:700;font-size:0.7rem;text-transform:uppercase;">Ticket</th>
            <th style="padding:10px 8px;text-align:left;color:var(--text-muted);font-weight:700;font-size:0.7rem;text-transform:uppercase;">User</th>
            <th style="padding:10px 8px;text-align:left;color:var(--text-muted);font-weight:700;font-size:0.7rem;text-transform:uppercase;">Category</th>
            <th style="padding:10px 8px;text-align:left;color:var(--text-muted);font-weight:700;font-size:0.7rem;text-transform:uppercase;">Status</th>
            <th style="padding:10px 8px;text-align:left;color:var(--text-muted);font-weight:700;font-size:0.7rem;text-transform:uppercase;">Updated</th>
          </tr></thead>
          <tbody>${rows || '<tr><td colspan="5" style="padding:20px;text-align:center;color:var(--text-muted);">No tickets.</td></tr>'}</tbody>
        </table>
      </div>
      <div id="admin-support-thread"></div>
    `;
    box.querySelectorAll(".support-filter").forEach((b) => {
      b.addEventListener("click", () => {
        supportState.status = b.getAttribute("data-filter");
        loadAdminSupport();
      });
    });
    box.querySelector("#admin-support-refresh").addEventListener("click", loadAdminSupport);
    box.querySelectorAll("tr[data-open]").forEach((tr) => {
      tr.addEventListener("click", () => openAdminThread(tr.getAttribute("data-open")));
    });
  }

  async function openAdminThread(id) {
    const host = document.getElementById("admin-support-thread");
    if (!host) return;
    host.innerHTML = '<div style="margin-top:16px;padding:16px;color:var(--text-muted);text-align:center;">Loading conversation…</div>';
    try {
      const data = await api(`/api/support?action=thread&id=${encodeURIComponent(id)}`, { method: "GET" });
      supportState.currentId = id;
      supportState.thread = data;
      renderAdminThread(host);
    } catch (e) {
      host.innerHTML = `<div style="margin-top:16px;color:#f43;">${escapeHtml(e.message)}</div>`;
    }
  }

  function renderAdminThread(host) {
    const t = supportState.thread.ticket;
    const msgs = (supportState.thread.messages || []).map((m) => `
      <div style="display:flex;flex-direction:column;gap:4px;padding:10px 12px;border-radius:10px;max-width:85%;${m.from === "admin" ? "align-self:flex-end;background:linear-gradient(135deg,rgba(6,182,212,0.15),rgba(139,92,246,0.15));border:1px solid rgba(6,182,212,0.3);" : "align-self:flex-start;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);"}">
        <div style="display:flex;justify-content:space-between;gap:10px;font-size:0.7rem;color:var(--text-muted);">
          <strong style="color:var(--text-primary);">${m.from === "admin" ? "You (Admin)" : escapeHtml(m.authorEmail || "User")}</strong>
          <span>${escapeHtml(new Date(m.createdAt || Date.now()).toLocaleString())}</span>
        </div>
        <div style="color:var(--text-primary);font-size:0.85rem;line-height:1.4;white-space:pre-wrap;">${escapeHtml(m.text)}</div>
      </div>
    `).join("");
    host.innerHTML = `
      <div style="margin-top:16px;padding:16px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:10px;">
          <div>
            <div style="font-weight:700;color:var(--text-primary);">${escapeHtml(t.subject)}</div>
            <div style="font-size:0.72rem;color:var(--text-muted);margin-top:2px;">${escapeHtml(t.email)} · ${escapeHtml(t.category)} · ${escapeHtml(t.status)}</div>
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn-dark-pill" id="admin-support-toggle" style="padding:6px 12px;font-size:0.75rem;">${t.status === "resolved" ? "Reopen" : "Mark resolved"}</button>
            <button class="btn-dark-pill" id="admin-support-delete" style="padding:6px 12px;font-size:0.75rem;color:#f43;">Delete</button>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;max-height:340px;overflow-y:auto;padding:8px;background:rgba(0,0,0,0.15);border-radius:10px;margin-bottom:10px;">${msgs || '<div style="color:var(--text-muted);text-align:center;padding:20px;">No messages.</div>'}</div>
        <div style="display:flex;gap:8px;">
          <textarea id="admin-support-reply" placeholder="Reply to user…" maxlength="4000" style="flex:1;min-height:70px;padding:10px 12px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:8px;color:var(--text-primary);font-family:inherit;font-size:0.85rem;resize:vertical;"></textarea>
          <button class="btn-action primary" id="admin-support-send" style="padding:10px 18px;align-self:flex-end;">Send</button>
        </div>
      </div>
    `;
    document.getElementById("admin-support-send").addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      const ta = document.getElementById("admin-support-reply");
      const text = (ta.value || "").trim();
      if (!text || btn.disabled) return;
      btn.disabled = true;
      try {
        await api("/api/support", { method: "POST", body: JSON.stringify({ action: "reply", id: supportState.currentId, message: text }) });
        ta.value = "";
        await openAdminThread(supportState.currentId);
        loadAdminSupport();
      } catch (e) { alert(e.message); }
      finally { btn.disabled = false; }
    });
    document.getElementById("admin-support-toggle").addEventListener("click", async () => {
      const newStatus = t.status === "resolved" ? "open" : "resolved";
      try {
        await api("/api/support", { method: "POST", body: JSON.stringify({ action: "admin_set_status", id: supportState.currentId, status: newStatus }) });
        await openAdminThread(supportState.currentId);
        loadAdminSupport();
      } catch (e) { alert(e.message); }
    });
    document.getElementById("admin-support-delete").addEventListener("click", async () => {
      if (!confirm("Delete this ticket and all messages?")) return;
      try {
        await api("/api/support", { method: "POST", body: JSON.stringify({ action: "admin_delete", id: supportState.currentId }) });
        supportState.currentId = null;
        supportState.thread = null;
        document.getElementById("admin-support-thread").innerHTML = "";
        loadAdminSupport();
      } catch (e) { alert(e.message); }
    });
  }

  // --- AI Model Debug Widget (Admin Only) ---
  window.showAdminAiDebug = function(meta) {
    if (!meta || !meta.provider) return;

    let widget = document.getElementById("admin-ai-debug-widget");
    if (!widget) {
      widget = document.createElement("div");
      widget.id = "admin-ai-debug-widget";
      widget.style.position = "fixed";
      widget.style.bottom = "20px";
      widget.style.right = "20px";
      widget.style.backgroundColor = "var(--bg-card)";
      widget.style.border = "1px solid var(--border)";
      widget.style.borderRadius = "8px";
      widget.style.padding = "10px 14px";
      widget.style.boxShadow = "0 4px 12px rgba(0,0,0,0.15)";
      widget.style.zIndex = "999999";
      widget.style.fontFamily = "var(--font-sans)";
      widget.style.fontSize = "0.75rem";
      widget.style.color = "var(--text-primary)";
      widget.style.cursor = "pointer";
      widget.style.userSelect = "none";
      document.body.appendChild(widget);
    }

    const summaryStr = `🤖 ${meta.provider} · ${meta.model} (${meta.ms}ms)`;

    let chainHtml = "";
    if (meta.chain && Array.isArray(meta.chain) && meta.chain.length > 0) {
      const isOverriding = !!window.adminAiOverride;
      chainHtml = `<div id="admin-ai-debug-dropdown" style="display:none; margin-top:10px; border-top:1px solid var(--border); padding-top:8px;">
        <div style="font-weight:600; margin-bottom:6px; color:var(--text-secondary);">Override next run for ${meta.task}:</div>
        ${meta.chain.map((c, i) => `
          <div class="admin-ai-debug-option" data-provider="${c.provider}" data-model="${c.model}" style="padding:4px 6px; border-radius:4px; margin-bottom:2px; transition:background-color 0.1s; display:flex; justify-content:space-between;">
            <span>${c.provider}</span> <span style="color:var(--text-muted);">${c.model}</span>
          </div>
        `).join('')}
        <div class="admin-ai-debug-clear" style="padding:4px 6px; border-radius:4px; margin-top:4px; text-align:center; color:var(--danger); font-weight:500;">
          ${isOverriding ? "Clear Override" : "Close"}
        </div>
      </div>`;
    }

    widget.innerHTML = `
      <div style="display:flex; align-items:center; gap:8px;">
        <span style="font-weight:500;">${window.adminAiOverride ? '<span style="color:var(--accent);">[Forced]</span>' : 'Last Action:'}</span> 
        <span style="color:var(--text-secondary);">${summaryStr}</span>
      </div>
      ${chainHtml}
    `;

    // Dropdown toggle
    widget.onclick = function(e) {
      if (e.target.closest('.admin-ai-debug-option') || e.target.closest('.admin-ai-debug-clear')) return;
      const dd = document.getElementById("admin-ai-debug-dropdown");
      if (dd) dd.style.display = dd.style.display === "none" ? "block" : "none";
    };

    // Option click handlers
    const options = widget.querySelectorAll('.admin-ai-debug-option');
    options.forEach(opt => {
      opt.addEventListener('mouseenter', () => opt.style.backgroundColor = "var(--bg-hover)");
      opt.addEventListener('mouseleave', () => opt.style.backgroundColor = "transparent");
      opt.onclick = function() {
        const p = this.dataset.provider;
        const m = this.dataset.model;
        window.adminAiOverride = { provider: p, model: m };
        widget.innerHTML = `<div style="display:flex; align-items:center; gap:8px;">
          <span style="color:var(--accent); font-weight:600;">Next action forced to:</span>
          <span>${p} · ${m}</span>
        </div>`;
      };
    });

    const clearBtn = widget.querySelector('.admin-ai-debug-clear');
    if (clearBtn) {
      clearBtn.addEventListener('mouseenter', () => clearBtn.style.backgroundColor = "var(--bg-hover)");
      clearBtn.addEventListener('mouseleave', () => clearBtn.style.backgroundColor = "transparent");
      clearBtn.onclick = function() {
        window.adminAiOverride = null;
        widget.style.display = "none";
      };
    }
  };

  // ---------- QBANK ----------
  // ---------- QBANK RESOURCES REVAMP ----------
  window.adminQBankResources = window.adminQBankResources || {};

  window.adminOpenResourcesModal = function(qbankId, qbankName) {
    let modal = document.getElementById("admin-resources-modal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "admin-resources-modal";
      modal.className = "modal";
      document.body.appendChild(modal);
    }
    
    // Migrate flat resources to a root category if needed
    let resArr = window.adminQBankResources[qbankId] || [];
    if (resArr.length > 0 && !resArr[0].isCategory) {
        window.adminQBankResources[qbankId] = [
            { id: Date.now().toString(36), isCategory: true, title: "General Resources", type: "category", items: resArr }
        ];
    }
    
    window.renderAdminResourcesModalUI(qbankId, qbankName);
    modal.style.display = "flex";
  };
  
  window.renderAdminResourcesModalUI = function(qbankId, qbankName) {
      const modal = document.getElementById("admin-resources-modal");
      if(!modal) return;
      const resArr = window.adminQBankResources[qbankId] || [];
      
      let html = `
        <div class="modal-content" style="max-width: 850px; width: 100%; max-height: 90vh; display: flex; flex-direction: column;">
          <button class="exam-close-btn" onclick="document.getElementById('admin-resources-modal').style.display='none'"><i data-lucide="x"></i></button>
          <div class="exam-title" style="margin-bottom: 18px;"><i data-lucide="library"></i> Manage Study Resources: ${escapeHtml(qbankName)}</div>
          
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom: 16px; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom:16px;">
            <div style="display:flex; gap:12px;">
                <input type="text" id="admin-res-newcat-input" class="login-input" placeholder="New Category Name (e.g. Cardiology)" style="margin:0; min-width:250px; font-size:0.85rem; padding:8px 12px;">
                <button class="btn-action primary" style="padding:8px 16px;" onclick="window.adminAddResourceCategory('${escapeHtml(qbankId)}', '${escapeHtml(qbankName).replace(/'/g, "\\'")}')"><i data-lucide="folder-plus"></i> Add Category</button>
            </div>
            <button class="btn-dark-pill" style="color:var(--accent-cyan); padding:8px 24px; font-weight:bold;" onclick="window.adminSaveQBankSettings('${escapeHtml(qbankId)}'); document.getElementById('admin-resources-modal').style.display='none';">Save & Close</button>
          </div>
          
          <div style="flex: 1; overflow-y: auto; display:flex; flex-direction:column; gap: 16px; padding-right:8px;" id="admin-resources-tree">
            ${resArr.map((cat, catIndex) => {
                let itemsHtml = (cat.items || []).map((item, itemIndex) => {
                    let icon = 'link';
                    let color = 'var(--text-primary)';
                    if (item.type === 'youtube') { icon = 'play-circle'; color = '#ef4444'; }
                    if (item.type === 'pdf') { icon = 'file-text'; color = '#3b82f6'; }
                    if (item.type === 'flashcards') { icon = 'credit-card'; color = '#eab308'; }
                    return `
                        <div style="display:flex; justify-content:space-between; align-items:flex-start; background:rgba(255,255,255,0.03); padding:12px 16px; border-radius:8px; margin-top:8px; border:1px solid rgba(255,255,255,0.02);">
                            <div style="display:flex; flex-direction:column; gap:6px; flex:1; overflow:hidden;">
                                <div style="display:flex; align-items:center; gap:8px;">
                                    <i data-lucide="${icon}" style="color:${color}; width:18px; height:18px;"></i>
                                    <strong style="color:var(--text-primary); font-size:0.95rem;">${escapeHtml(item.title)}</strong>
                                </div>
                                ${item.description ? `<div style="font-size:0.85rem; color:var(--text-muted); line-height:1.5; margin-left:26px;">${escapeHtml(item.description)}</div>` : ''}
                                <a href="${escapeHtml(item.url)}" target="_blank" style="color:var(--accent-cyan); font-size:0.75rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; display:inline-block; max-width:400px; opacity:0.8; margin-left:26px; transition:opacity 0.2s;" onmouseover="this.style.opacity='1'" onmouseout="this.style.opacity='0.8'">${escapeHtml(item.url)}</a>
                            </div>
                            <button class="btn-dark-pill" style="color:var(--danger); padding:6px 12px; font-size:0.8rem; margin-left:16px;" onclick="window.adminRemoveResourceItem('${escapeHtml(qbankId)}', '${escapeHtml(qbankName).replace(/'/g, "\\'")}', ${catIndex}, ${itemIndex})">Remove</button>
                        </div>
                    `;
                }).join('');
                
                return `
                <div style="background:rgba(255,255,255,0.02); border:1px solid rgba(255,255,255,0.05); border-radius:12px; padding:20px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; border-bottom:1px solid rgba(255,255,255,0.1); padding-bottom:12px;">
                        <div style="display:flex; align-items:center; gap:10px; font-size:1.15rem; font-weight:bold; color:var(--text-primary);">
                            <i data-lucide="folder"></i> ${escapeHtml(cat.title)}
                        </div>
                        <div style="display:flex; gap:10px;">
                            <button class="btn-dark-pill" style="color:var(--danger); padding:6px 12px; font-size:0.8rem;" onclick="window.adminRemoveResourceCategory('${escapeHtml(qbankId)}', '${escapeHtml(qbankName).replace(/'/g, "\\'")}', ${catIndex})">Delete Category</button>
                        </div>
                    </div>
                    
                    <div style="margin-bottom:16px; background:rgba(0,0,0,0.2); padding:16px; border-radius:8px; border:1px solid rgba(255,255,255,0.03);">
                        <div style="font-size:0.85rem; font-weight:bold; color:var(--text-secondary); margin-bottom:12px;">Add New Item to "${escapeHtml(cat.title)}"</div>
                        <div style="display:grid; grid-template-columns: 1fr 2fr 100px; gap:8px; margin-bottom:8px;">
                            <input type="text" id="admin-res-title-${catIndex}" class="login-input" placeholder="Item Title" style="margin:0; font-size:0.85rem; padding:8px 12px;">
                            <input type="text" id="admin-res-url-${catIndex}" class="login-input" placeholder="https://..." style="margin:0; font-size:0.85rem; padding:8px 12px;">
                            <select id="admin-res-type-${catIndex}" class="login-input" style="margin:0; font-size:0.85rem; padding:8px;">
                                <option value="youtube">YouTube</option>
                                <option value="pdf">PDF</option>
                                <option value="flashcards">Flashcards</option>
                                <option value="link">Link</option>
                            </select>
                        </div>
                        <div style="display:flex; gap:8px;">
                            <input type="text" id="admin-res-desc-${catIndex}" class="login-input" placeholder="Optional description or instructions for the student..." style="margin:0; font-size:0.85rem; padding:8px 12px; flex:1;">
                            <button class="btn-dark-pill" style="color:var(--accent-purple); padding:8px 24px; font-weight:bold;" onclick="window.adminAddResourceItem('${escapeHtml(qbankId)}', '${escapeHtml(qbankName).replace(/'/g, "\\'")}', ${catIndex})">Add</button>
                        </div>
                    </div>
                    
                    <div>${itemsHtml || '<div style="color:var(--text-muted); font-size:0.85rem; padding:8px; font-style:italic;">No resources in this category yet. Use the form above to add one.</div>'}</div>
                </div>
                `;
            }).join('') || '<div style="text-align:center; color:var(--text-muted); padding:60px 20px; font-size:1.1rem; border:1px dashed rgba(255,255,255,0.1); border-radius:12px;">No resources found. Create your first category above to start organizing study materials!</div>'}
          </div>
        </div>
      `;
      modal.innerHTML = html;
      if (window.lucide) window.lucide.createIcons();
  };
  
  window.adminAddResourceCategory = function(qbankId, qbankName) {
      const input = document.getElementById("admin-res-newcat-input");
      const title = input.value;
      if(!title || !title.trim()) return alert("Enter a category name.");
      if (!window.adminQBankResources[qbankId]) window.adminQBankResources[qbankId] = [];
      window.adminQBankResources[qbankId].push({
          id: Date.now().toString(36),
          isCategory: true,
          type: "category",
          title: title.trim(),
          items: []
      });
      window.renderAdminResourcesModalUI(qbankId, qbankName);
  };
  
  window.adminRemoveResourceCategory = function(qbankId, qbankName, catIndex) {
      if(confirm("Are you sure you want to delete this entire category AND all its resources?")) {
          window.adminQBankResources[qbankId].splice(catIndex, 1);
          window.renderAdminResourcesModalUI(qbankId, qbankName);
      }
  };
  
  window.adminAddResourceItem = function(qbankId, qbankName, catIndex) {
      const typeSelect = document.getElementById(`admin-res-type-${catIndex}`);
      const titleInput = document.getElementById(`admin-res-title-${catIndex}`);
      const urlInput = document.getElementById(`admin-res-url-${catIndex}`);
      const descInput = document.getElementById(`admin-res-desc-${catIndex}`);
      
      const type = typeSelect.value;
      const title = titleInput.value.trim();
      let url = urlInput.value.trim();
      const desc = descInput.value.trim();
      
      if(!title) return alert("Please provide a title for this resource.");
      if(!url) return alert("Please provide a valid URL.");
      
      if (!url.startsWith('http://') && !url.startsWith('https://')) {
          url = 'https://' + url;
      }
      
      window.adminQBankResources[qbankId][catIndex].items.push({
          id: Date.now().toString(36) + Math.random().toString(36).substr(2),
          type: type,
          title: title,
          url: url,
          description: desc
      });
      window.renderAdminResourcesModalUI(qbankId, qbankName);
  };
  
  window.adminRemoveResourceItem = function(qbankId, qbankName, catIndex, itemIndex) {
      if(confirm("Remove this resource item?")) {
          window.adminQBankResources[qbankId][catIndex].items.splice(itemIndex, 1);
          window.renderAdminResourcesModalUI(qbankId, qbankName);
      }
  };

  async function loadAdminQBank() {
    const list = document.getElementById("admin-qbank-list");
    const select = document.getElementById("admin-qbank-select");
    if (!list || !select) return;

    list.innerHTML = '<div style="color:var(--text-muted);text-align:center;">Loading...</div>';
    try {
      await adminEnsureLinking().catch(() => {});
      const res = await api("/api/admin?action=list_qbanks", { method: "GET" });
      let qbanks = res.qbanks || [];
      qbanks = qbanks.filter(q => q.kind !== "exam_prep");
      
      if (qbanks.length === 0) {
        list.innerHTML = '<div style="color:var(--text-muted);">No QBanks created yet.</div>';
        select.innerHTML = '<option value="">No QBanks available</option>';
      } else {
        const flags = { global: "🌍", usa: "🇺🇸", uk: "🇬🇧", australia: "🇦🇺", canada: "🇨🇦", india: "🇮🇳", europe: "🇪🇺", tunisia: "🇹🇳", algeria: "🇩🇿", egypt: "🇪🇬" };
        list.innerHTML = qbanks.map(q => {
          const flag = flags[q.country] || "🌍";
          const currentSubcats = (q.subcategories || "").replace(/'/g, "\\'");
          return `
          <div style="padding:12px; background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.08); border-radius:8px; display:flex; flex-direction:column; gap:10px;">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <div>
                <div style="font-weight:600; color:var(--text-primary); display:flex; align-items:center; gap:8px;">
                  ${q.coverUrl ? `<img src="${escapeHtml(q.coverUrl)}" alt="" style="width:28px; height:28px; object-fit:cover; border-radius:6px;">` : `<span>${flag}</span>`}${escapeHtml(q.name)}
                  <span style="font-size:0.68rem; font-weight:800; padding:2px 8px; border-radius:12px; ${q.bankType === "module_academic" ? "background:rgba(52,211,153,0.16); color:#34d399;" : q.bankType === "module_clinical" ? "background:rgba(96,165,250,0.16); color:#60a5fa;" : "background:rgba(167,139,250,0.16); color:#a78bfa;"}">${q.bankType === "module_academic" ? "MODULE · ACADEMIC" : q.bankType === "module_clinical" ? "MODULE · CLINICAL" : "LICENSE EXAM"}</span>
                  <span style="font-size:0.68rem; font-weight:800; padding:2px 8px; border-radius:12px; ${q.accessTier === "paid" ? "background:rgba(251,191,36,0.16); color:#fbbf24;" : "background:rgba(94,234,212,0.13); color:#5eead4;"}">${q.accessTier === "paid" ? "PAID" : "FREE"}</span>
                  <span id="admin-qbank-count-${escapeHtml(q.id)}" style="font-size:0.75rem; background:var(--accent-cyan); color:#000; padding:2px 8px; border-radius:12px; font-weight:800; display:none;">0 Qs</span>
                </div>
                <div style="font-size:0.75rem; color:var(--text-muted); margin-top:4px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;" title="${escapeHtml(q.subcategories || 'None')}">Rules: ${escapeHtml(q.subcategories || "None")}</div>
              </div>
              <div>
                <button class="btn-dark-pill" style="color:var(--accent-purple); margin-right:8px;" onclick="document.getElementById('admin-qbank-edit-${escapeHtml(q.id)}').style.display='flex'">Settings</button>
                <button class="btn-dark-pill" style="color:#34d399; margin-right:8px;" onclick="window.adminOpenGlobalBatchImport('${escapeHtml(q.id)}', '${escapeHtml(q.name).replace(/'/g, "\\'")}')">Batch Import</button>
                <button id="admin-qbank-publish-${escapeHtml(q.id)}" class="btn-dark-pill" style="color:#fcd34d; margin-right:8px;" onclick="window.adminPublishQBankChunks('${escapeHtml(q.id)}', 'admin-qbank-publish-${escapeHtml(q.id)}')">Publish Chunks</button>
                <button class="btn-dark-pill" style="color:var(--accent-cyan); margin-right:8px;" onclick="window.adminManageQBank('${escapeHtml(q.id)}', '${escapeHtml(q.name).replace(/'/g, "\\'")}')">Manage Questions</button>
                <button class="btn-dark-pill" style="color:var(--danger);" onclick="window.adminDeleteQBank('${escapeHtml(q.id)}')">Delete</button>
              </div>
            <div id="admin-qbank-edit-${escapeHtml(q.id)}" style="display:none; flex-direction:column; gap:10px; align-items:stretch; margin-top:4px; padding-top:10px; border-top:1px solid rgba(255,255,255,0.05);">
              <input type="text" id="admin-qbank-input-${escapeHtml(q.id)}" class="login-input" value="${escapeHtml(q.subcategories || "")}" placeholder="Comma-separated rules...">
              <label style="display:flex; align-items:center; gap:8px; font-size:0.9rem; color:var(--text-secondary);">
                Bank type
                <select id="admin-qbank-type-${escapeHtml(q.id)}" class="login-input" style="width:210px; cursor:pointer;">
                  <option value="license_exam" ${(q.bankType || "license_exam") === "license_exam" ? "selected" : ""}>License Exam (organ system + specialty)</option>
                  <option value="module_academic" ${q.bankType === "module_academic" ? "selected" : ""}>Module · Academic (objective → subject → topic)</option>
                  <option value="module_clinical" ${q.bankType === "module_clinical" ? "selected" : ""}>Module · Clinical (objective → system → topic)</option>
                </select>
              </label>
              <label style="display:flex; align-items:center; gap:8px; font-size:0.9rem; color:var(--text-secondary);">
                Access tier
                <select id="admin-qbank-tier-${escapeHtml(q.id)}" class="login-input" style="width:130px; cursor:pointer;">
                  <option value="free" ${q.accessTier === "paid" ? "" : "selected"}>Free</option>
                  <option value="paid" ${q.accessTier === "paid" ? "selected" : ""}>Paid</option>
                </select>
              </label>
              <div style="display:flex; gap:8px; align-items:center;">
                <input type="text" id="admin-qbank-cover-${escapeHtml(q.id)}" class="login-input" value="${escapeHtml(q.coverUrl || "")}" placeholder="Cover photo URL (modules show this on the storefront card)" style="flex:1;">
                <button type="button" class="btn-dark-pill" style="color:var(--accent-cyan); white-space:nowrap;" onclick="window.adminUploadWebpCover('admin-qbank-cover-${escapeHtml(q.id)}', this)">Upload WebP</button>
              </div>
              <div style="display:flex; gap:8px;">
                <input type="text" id="admin-qbank-desc-${escapeHtml(q.id)}" class="login-input" value="${escapeHtml(q.description || "")}" placeholder="Short description (optional)" style="flex:1;">
                <input type="text" id="admin-qbank-price-${escapeHtml(q.id)}" class="login-input" value="${escapeHtml(q.priceLabel || "")}" placeholder="Price label" style="flex:1;">
              </div>
              ${window.adminLinkingHTML ? window.adminLinkingHTML(q) : ""}
              <div style="display:flex; gap:20px; align-items:center; font-size:0.9rem; color:var(--text-secondary);">
                <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
                  <input type="checkbox" id="admin-qbank-locked-${escapeHtml(q.id)}" ${q.isLocked ? "checked" : ""} style="appearance:auto; width:16px; height:16px; cursor:pointer; accent-color:var(--accent-cyan);"> Under Maintenance (Locked)
                </label>
                <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
                  <input type="checkbox" id="admin-qbank-partylocked-${escapeHtml(q.id)}" ${q.isPartyLocked ? "checked" : ""} style="appearance:auto; width:16px; height:16px; cursor:pointer; accent-color:var(--accent-cyan);"> Disable Answer Party
                </label>
              </div>
              <div style="margin-top:2px; margin-bottom:4px; padding:10px 0;">
                <button class="btn-dark-pill" style="color:var(--primary-container); border:1px solid var(--primary-container); padding:8px 16px; width:100%; display:flex; justify-content:center; align-items:center; gap:8px;" onclick="window.adminOpenResourcesModal('${escapeHtml(q.id)}', '${escapeHtml(q.name).replace(/'/g, "\\'")}')">
                    <i data-lucide="library" style="width:18px;height:18px;"></i> Manage Study Resources
                </button>
              </div>
              <div style="display:flex; gap:10px;">
                <button class="btn-dark-pill" style="color:var(--accent-cyan);" onclick="window.adminSaveQBankSettings('${escapeHtml(q.id)}')">Save Settings</button>
                <button class="btn-dark-pill" onclick="document.getElementById('admin-qbank-edit-${escapeHtml(q.id)}').style.display='none'">Cancel</button>
              </div>
            </div>
          </div>
        `}).join('');
        
        select.innerHTML = '<option value="">Select QBank...</option>' + qbanks.map(q => {
          const flag = flags[q.country] || "🌍";
          return `<option value="${escapeHtml(q.id)}">${flag} ${escapeHtml(q.name)}</option>`
        }).join('');
        
        // Asynchronously fetch counts
        qbanks.forEach(async q => {
          window.adminQBankResources[q.id] = q.resources || [];
          try {
            const countRes = await api(`/api/admin?action=get_qbank_question_count&qbankId=${q.id}`, { method: "GET" });
            const countEl = document.getElementById(`admin-qbank-count-${q.id}`);
            if (countEl) {
              countEl.textContent = `${countRes.count} Qs`;
              countEl.style.display = "inline-block";
            }
          } catch (e) { console.error("Failed to fetch count for", q.name, e); }
        });
      }
    } catch (e) {
      list.innerHTML = `<div style="color:#f43;">Error: ${escapeHtml(e.message)}</div>`;
    }
  }
  window.loadAdminQBank = loadAdminQBank;

  window.adminPublishQBankChunks = async function(id, btnId) {
     const btn = document.getElementById(btnId);
     if (btn) {
         btn.disabled = true;
         btn.innerText = "Publishing...";
     }
     try {
       const res = await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "publish_qbank_chunks", qbankId: id }) });
       if (res.ok) {
           alert("Successfully published " + res.totalQuestions + " questions into " + res.chunksGenerated + " chunks!");
       } else {
           alert("Failed to publish: " + (res.error || "Unknown error"));
       }
     } catch (e) {
       alert("Error publishing: " + e.message);
     }
     if (btn) {
         btn.disabled = false;
         btn.innerText = "Publish Chunks";
     }
  };

  window.adminUploadWebpCover = function(targetInputId, btnEl) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      const origLabel = btnEl ? btnEl.textContent : "";
      if (btnEl) { btnEl.disabled = true; btnEl.textContent = "Converting…"; }
      try {
        const imgUrl = URL.createObjectURL(file);
        let webpDataUrl;
        try {
          const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error("Could not decode image"));
            el.src = imgUrl;
          });
          const maxDim = 800;
          const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
          const w = Math.max(1, Math.round((img.naturalWidth || maxDim) * scale));
          const h = Math.max(1, Math.round((img.naturalHeight || maxDim) * scale));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          webpDataUrl = canvas.toDataURL("image/webp", 0.82);
          if (!webpDataUrl.startsWith("data:image/webp;base64,")) {
            throw new Error("This browser cannot encode WebP images");
          }
        } finally {
          URL.revokeObjectURL(imgUrl);
        }
        if (btnEl) btnEl.textContent = "Uploading…";
        const res = await api("/api/admin", {
          method: "POST",
          body: JSON.stringify({ action: "upload_cover_webp", imageBase64: webpDataUrl })
        });
        const target = document.getElementById(targetInputId);
        if (target && res && res.url) target.value = res.url;
      } catch (e) {
        alert("Cover upload failed: " + (e && e.message ? e.message : e));
      } finally {
        if (btnEl) { btnEl.disabled = false; btnEl.textContent = origLabel || "Upload WebP"; }
      }
    };
    input.click();
  };

  window.adminCreateQBank = async function() {
    const input = document.getElementById("admin-qbank-name-input");
    const countrySel = document.getElementById("admin-qbank-country-input");
    const subcatsInput = document.getElementById("admin-qbank-create-subcats");
    const tierSel = document.getElementById("admin-qbank-tier-input");
    const typeSel = document.getElementById("admin-qbank-type-input");
    const coverInput = document.getElementById("admin-qbank-create-cover");
    const descInput = document.getElementById("admin-qbank-create-description");
    const priceInput = document.getElementById("admin-qbank-create-price");
    const name = input.value.trim();
    const country = countrySel ? countrySel.value : "global";
    const subcategories = subcatsInput ? subcatsInput.value.trim() : "";
    const accessTier = tierSel && tierSel.value === "paid" ? "paid" : "free";
    const bankType = typeSel ? typeSel.value : "license_exam";
    const coverUrl = coverInput ? coverInput.value.trim() : "";
    const description = descInput ? descInput.value.trim() : "";
    const priceLabel = priceInput ? priceInput.value.trim() : "";

    if (!name) return alert("Enter a name");
    try {
      await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "create_qbank", qbankName: name, country, subcategories, accessTier, bankType, coverUrl, description, priceLabel }) });
      input.value = "";
      if (subcatsInput) subcatsInput.value = "";
      if (coverInput) coverInput.value = "";
      if (descInput) descInput.value = "";
      if (priceInput) priceInput.value = "";
      loadAdminQBank();
    } catch (e) { alert("Failed: " + e.message); }
  };

  window.adminSaveQBankSettings = async function(id) {
    const input = document.getElementById(`admin-qbank-input-${id}`);
    const lockedInput = document.getElementById(`admin-qbank-locked-${id}`);
    const partyLockedInput = document.getElementById(`admin-qbank-partylocked-${id}`);
    const tierInput = document.getElementById(`admin-qbank-tier-${id}`);
    const typeInput = document.getElementById(`admin-qbank-type-${id}`);
    const coverInput = document.getElementById(`admin-qbank-cover-${id}`);
    const descInput = document.getElementById(`admin-qbank-desc-${id}`);
    const priceInput = document.getElementById(`admin-qbank-price-${id}`);
    if (!input) return;
    const checkedIds = (sel) => Array.from(document.querySelectorAll(sel)).filter(el => el.checked).map(el => el.value);
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({
          action: "edit_qbank_settings",
          qbankId: id,
          subcategories: input.value.trim(),
          isLocked: lockedInput ? lockedInput.checked : false,
          isPartyLocked: partyLockedInput ? partyLockedInput.checked : false,
          accessTier: tierInput ? tierInput.value : "free",
          bankType: typeInput ? typeInput.value : undefined,
          coverUrl: coverInput ? coverInput.value.trim() : undefined,
          description: descInput ? descInput.value.trim() : undefined,
          priceLabel: priceInput ? priceInput.value.trim() : undefined,
          majorIds: checkedIds(`[data-link-major="${id}"]`),
          collegeIds: checkedIds(`[data-link-college="${id}"]`),
          resources: window.adminQBankResources[id] || []
        })
      });
      loadAdminQBank();
    } catch (e) { alert("Failed: " + e.message); }
  };

  window.adminDeleteQBank = async function(id) {
    if (!confirm("Are you sure? This will delete the category.")) return;
    try {
      await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "delete_qbank", qbankId: id }) });
      loadAdminQBank();
    } catch (e) { alert("Failed: " + e.message); }
  };

  let currentAdminQBankId = null;
  let currentAdminQuestions = [];

  window.adminManageQBank = async function(id, name) {
    document.getElementById("admin-qbank-list").style.display = "none";
    document.getElementById("admin-qbank-manage-area").style.display = "block";
    document.getElementById("admin-qbank-manage-title").textContent = `Questions in ${name}`;
    currentAdminQBankId = id;
    
    const list = document.getElementById("admin-qbank-manage-list");
    list.innerHTML = `
      <div style="margin-bottom:15px; display:flex; justify-content:flex-end; gap:8px; flex-wrap:wrap;">
         <button class="btn-action primary" style="font-size:0.8rem; padding:6px 12px;" onclick="window.adminOpenBatchImport('${id}')">Batch Import (JSON / TXT)</button>
         <button class="btn-dark-pill" style="font-size:0.8rem; color:#a78bfa;" data-qbank-name="${escapeHtml(name)}" onclick="window.adminOpenQBankTaxonomy('${id}', this.dataset.qbankName)">AI Topic Taxonomy</button>
         <button class="btn-dark-pill" style="font-size:0.8rem; color:#22d3ee;" data-qbank-name="${escapeHtml(name)}" onclick="window.adminOpenQBankTaxonomy('${id}', this.dataset.qbankName, true)">Tag Pending (AI)</button>
         <button class="btn-dark-pill" style="font-size:0.8rem; color:var(--text-secondary);" onclick="window.adminBackfillQBankCodes('${id}')">Backfill Missing Codes</button>
         <button class="btn-dark-pill" style="font-size:0.8rem; color:#f59e0b;" onclick="window.adminRegenerateQBankCodes('${id}')">♻ Regenerate All IDs</button>
      </div>
      <div id="admin-batch-import-area" style="display:none; background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.08); border-radius:10px; padding:16px; margin-bottom:15px;"></div>
      <div id="admin-qbank-manage-list-content" style="color:var(--text-muted);text-align:center;">Loading questions...</div>
    `;
    const listContent = document.getElementById("admin-qbank-manage-list-content");
    
    try {
      const res = await api(`/api/admin`, { method: "POST", body: JSON.stringify({ action: "list_qbank_questions", qbankId: id }) });
      const questions = res.questions || [];
      currentAdminQuestions = questions;
      
      if (questions.length === 0) {
        listContent.innerHTML = '<div style="color:var(--text-muted);">No questions added to this QBank yet.</div>';
      } else {
        listContent.innerHTML = questions.map(q => {
           let parsedData = {};
           try { parsedData = JSON.parse(q.data); } catch(e){}
           const snippet = escapeHtml(q.questionText).substring(0, 100) + "...";
           
           let reportsHtml = "";
           if (q.reported && q.reports && q.reports.length > 0) {
             const reasons = q.reports.map(r => window.formatReportReason(r.reason?.stringValue)).join(" | ");
             reportsHtml = `
               <div style="margin-top:10px; padding:10px; background:rgba(244,63,94,0.1); border:1px solid rgba(244,63,94,0.2); border-radius:8px;">
                 <div style="color:#f43f5e; font-size:0.85rem; font-weight:700; margin-bottom:5px;"><i data-lucide="flag" style="width:14px;height:14px;vertical-align:-2px;"></i> Reported (${q.reports.length})</div>
                 <div style="font-size:0.8rem; color:var(--text-secondary); margin-bottom:8px;">${escapeHtml(reasons)}</div>
                 <button class="btn-dark-pill" style="font-size:0.75rem; padding:4px 8px;" onclick="window.adminClearQBankReports('${id}', '${q.id}')">Clear Reports</button>
               </div>
             `;
           }

           const codeBadge = parsedData.code ? `<span style="font-size:0.75rem; padding:2px 6px; background:rgba(255,255,255,0.1); border-radius:4px; margin-right:8px; font-family:monospace;">${escapeHtml(parsedData.code)}</span>` : "";
           const tagsHtml = (parsedData.tags || []).map(t => `<span style="font-size:0.7rem; padding:2px 6px; background:rgba(167, 139, 250, 0.15); border:1px solid rgba(167, 139, 250, 0.3); border-radius:4px; color:#a78bfa; margin-right:4px;">#${escapeHtml(t)}</span>`).join("");
           const subjectBadge = parsedData.subject && parsedData.subject !== "Uncategorized" ? `<span style="font-size:0.7rem; padding:2px 6px; background:rgba(34, 211, 238, 0.15); border:1px solid rgba(34, 211, 238, 0.3); border-radius:4px; color:#22d3ee; margin-right:4px;">${escapeHtml(parsedData.subject)}</span>` : "";
           const topicBadge = Array.isArray(parsedData.taxonomyPath) && parsedData.taxonomyPath.length
             ? `<span style="font-size:0.7rem; padding:2px 6px; background:rgba(34,197,94,0.12); border:1px solid rgba(34,197,94,0.3); border-radius:4px; color:#4ade80; margin-right:4px;">${escapeHtml(parsedData.taxonomyPath.join(" > "))}</span>`
             : "";

           return `
            <div style="padding:12px; background:rgba(255,255,255,0.03); border:1px solid ${q.reported ? 'rgba(244,63,94,0.3)' : 'rgba(255,255,255,0.08)'}; border-radius:8px; display:flex; flex-direction:column; gap:10px;">
              <div style="font-size:0.95rem; color:var(--text-primary); display:flex; gap:10px; align-items:flex-start;">
                <input type="checkbox" class="qbank-delete-checkbox" value="${q.id}" style="margin-top:4px; cursor:pointer;">
                <div style="flex:1;">
                   <div style="margin-bottom:6px;">${codeBadge}${subjectBadge}${topicBadge}${tagsHtml}</div>
                   <span>${snippet}</span>
                </div>
              </div>
              ${reportsHtml}
              <div id="admin-qbank-editor-${q.id}" style="display:none; padding:15px; background:rgba(0,0,0,0.2); border-radius:8px; gap:10px; flex-direction:column; margin-bottom:10px;">
                 <label style="font-size:0.8rem; color:var(--text-secondary);">Question Text</label>
                 <textarea id="edit-qtext-${q.id}" class="login-input" rows="3">${escapeHtml(q.questionText)}</textarea>
                 
                 <label style="font-size:0.8rem; color:var(--text-secondary);">Subject</label>
                 <input type="text" id="edit-qsubject-${q.id}" class="login-input" value="${escapeHtml(parsedData.subject || '')}">
                 
                 <label style="font-size:0.8rem; color:var(--text-secondary);">Chapter</label>
                 <input type="text" id="edit-qchapter-${q.id}" class="login-input" value="${escapeHtml(parsedData.chapter || '')}">
                 
                 <label style="font-size:0.8rem; color:var(--text-secondary);">Tags (comma separated)</label>
                 <input type="text" id="edit-qtags-${q.id}" class="login-input" value="${escapeHtml((parsedData.tags || []).join(', '))}">
                 
                 <label style="font-size:0.8rem; color:var(--text-secondary);">Options & Correct Answers</label>
                 <div id="edit-qoptions-${q.id}" style="display:flex; flex-direction:column; gap:5px;">
                    ${(parsedData.options || []).map((opt, i) => `
                      <div class="edit-qoption-row" style="display:flex; gap:8px; align-items:center;">
                         <input type="checkbox" class="edit-qoption-correct" ${parsedData.correctIndices?.includes(i) ? 'checked' : ''} style="cursor:pointer; width:16px; height:16px;">
                         <input type="text" class="login-input edit-qoption-text" style="flex:1;" value="${escapeHtml(opt)}">
                         <button class="btn-dark-pill" style="padding:4px 8px; color:var(--danger);" onclick="this.parentElement.remove()">X</button>
                      </div>
                    `).join('')}
                 </div>
                 <button class="btn-dark-pill" style="align-self:flex-start; margin-top:5px; font-size:0.75rem;" onclick="window.adminAddQBankOption('${q.id}')">+ Add Option</button>
                 
                 <label style="font-size:0.8rem; color:var(--text-secondary); margin-top:10px;">Explanation</label>
                 <textarea id="edit-qexplanation-${q.id}" class="login-input" rows="3">${escapeHtml(parsedData.explanation || '')}</textarea>
              </div>
              <textarea id="admin-qbank-qdata-${q.id}" style="display:none;">${escapeHtml(q.data)}</textarea>
              <div style="display:flex; gap:8px;">
                <button class="btn-dark-pill" onclick="window.adminEditQuestion('${id}', '${q.id}')">✎ Edit Question</button>
                <button class="btn-dark-pill" style="color:var(--danger);" onclick="window.adminDeleteQBankQuestion('${q.id}')">Delete</button>
              </div>
            </div>
           `;
        }).join('');
      }
      if (window.lucide && window.lucide.createIcons) window.lucide.createIcons();
    } catch(e) {
      listContent.innerHTML = `<div style="color:#f43;">Error: ${escapeHtml(e.message)}</div>`;
    }
  };

  async function adminFetchQBankTaxonomy(qbankId) {
    return api("/api/admin", { method: "POST", body: JSON.stringify({ action: "get_qbank_taxonomy", qbankId }) });
  }

  async function adminFetchQBankTagIndex(qbankId) {
    return api("/api/admin", { method: "POST", body: JSON.stringify({ action: "list_qbank_tag_index", qbankId }) });
  }

  function adminTaxonomyStatsText(index, extra) {
    if (!index) return extra || "";
    const bits = [
      `${index.total || 0} questions`,
      `${index.tagged || 0} tagged`,
      `${index.pending || 0} pending`,
      `taxonomy v${index.version || 0}`,
    ];
    if (index.chunked) bits.push("published bank");
    if (extra) bits.push(extra);
    return bits.join(" · ");
  }

  function adminSetTaxonomyProgress(done, total, label) {
    const bar = document.getElementById("admin-taxonomy-bar");
    const status = document.getElementById("admin-taxonomy-status");
    if (bar) bar.style.width = `${total ? Math.round((done / total) * 100) : 0}%`;
    if (status && label) status.textContent = label;
  }

  function adminTaxonomyCleanSegment(value) {
    return String(value == null ? "" : value)
      .replace(/^[\s\-*•]+/, "")
      .replace(/\s+/g, " ")
      .replace(/:\s*$/, "")
      .trim()
      .slice(0, 80);
  }

  function adminSplitTaxonomyBranch(value) {
    return String(value || "")
      .split(/\s*(?:>|\/|→|›|\u203a|\\)\s*/)
      .map(adminTaxonomyCleanSegment)
      .filter(Boolean);
  }

  function adminTaxonomyKey(path) {
    return path.map((s) => String(s).trim().toLowerCase()).join("\u0001");
  }

  function adminTaxonomyLevel(depth) {
    if (depth <= 1) return "Subject";
    if (depth === 2) return "Chapter";
    if (depth === 3) return "Part";
    return "Subtopic";
  }

  function adminTaxonomyNodes(paths) {
    const nodes = new Map();
    for (const path of paths) {
      for (let depth = 1; depth <= path.length; depth++) {
        const node = path.slice(0, depth);
        const key = adminTaxonomyKey(node);
        if (!nodes.has(key)) nodes.set(key, node);
      }
    }
    return [...nodes.values()];
  }

  function adminTaxonomyDirectChildren(paths, categoryPath) {
    const categoryKey = adminTaxonomyKey(categoryPath);
    const children = new Map();
    for (const path of paths) {
      if (path.length <= categoryPath.length) continue;
      if (adminTaxonomyKey(path.slice(0, categoryPath.length)) !== categoryKey) continue;
      const child = path.slice(0, categoryPath.length + 1);
      const key = adminTaxonomyKey(child);
      if (!children.has(key)) children.set(key, child);
    }
    return [...children.values()];
  }

  function adminQuestionData(question) {
    try { return JSON.parse(question && question.data ? question.data : "{}"); }
    catch { return {}; }
  }

  async function adminEnsureCurrentQuestions(qbankId) {
    if (Array.isArray(currentAdminQuestions) && currentAdminQuestions.length) return;
    const res = await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "list_qbank_questions", qbankId }) });
    currentAdminQuestions = Array.isArray(res.questions) ? res.questions : [];
  }

  function adminQuestionIdsForCategory(categoryPath) {
    const target = categoryPath.map((s) => String(s).trim().toLowerCase());
    if (!target.length) return [];
    const textarea = document.getElementById("admin-taxonomy-text");
    const allPaths = adminParseTaxonomyText(textarea ? textarea.value : "");
    const labels = new Set(target);
    for (const path of allPaths) {
      if (path.length <= categoryPath.length) continue;
      if (adminTaxonomyKey(path.slice(0, categoryPath.length)) !== adminTaxonomyKey(categoryPath)) continue;
      path.slice(categoryPath.length).forEach((segment) => labels.add(String(segment).trim().toLowerCase()));
    }
    const questions = Array.isArray(currentAdminQuestions) ? currentAdminQuestions : [];
    return questions.filter((question) => {
      const data = adminQuestionData(question);
      const path = Array.isArray(data.taxonomyPath)
        ? data.taxonomyPath.map((s) => String(s).trim().toLowerCase())
        : [];
      if (path.length >= target.length && target.every((segment, index) => path[index] === segment)) return true;
      const subject = String(data.subject || "").trim().toLowerCase();
      const chapter = String(data.chapter || "").trim().toLowerCase();
      if (target.length === 1) return subject === target[0];
      if (subject !== target[0]) return false;
      return [...labels].some((label) => label && (chapter === label || chapter.includes(label)));
    }).map((question) => question.id);
  }

  function adminParseTaxonomyText(value) {
    const paths = [];
    const seen = new Set();
    const stack = [];
    const addPath = (segments) => {
      const path = segments.map(adminTaxonomyCleanSegment).filter(Boolean).slice(0, 5);
      if (!path.length) return;
      const key = adminTaxonomyKey(path);
      if (seen.has(key)) return;
      seen.add(key);
      paths.push(path);
    };
    for (const rawLine of String(value || "").replace(/\r\n?/g, "\n").split("\n")) {
      const raw = rawLine.replace(/\t/g, "  ");
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) continue;
      const indent = (raw.match(/^ */) || [""])[0].length;
      const line = trimmed.replace(/^[-*•]\s+/, "").trim();
      if (!line) continue;
      while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop();
      if (/(?:>|\/|→|›|\u203a|\\)/.test(line)) {
        const segments = adminSplitTaxonomyBranch(line);
        addPath([...stack.map((s) => s.label), ...segments]);
        segments.forEach((label) => stack.push({ indent, label }));
        continue;
      }
      const label = adminTaxonomyCleanSegment(line);
      if (!label) continue;
      addPath([...stack.map((s) => s.label), label]);
      stack.push({ indent, label });
    }
    return paths;
  }

  function adminTaxonomyParentPath() {
    const select = document.getElementById("admin-taxonomy-parent");
    if (!select || !select.value) return [];
    try {
      const parsed = JSON.parse(select.value);
      return Array.isArray(parsed) ? parsed.map((s) => String(s)) : [];
    } catch {
      return [];
    }
  }

  function adminTaxonomySelectedCategory() {
    const select = document.getElementById("admin-taxonomy-category");
    if (!select || !select.value) return [];
    try {
      const parsed = JSON.parse(select.value);
      return Array.isArray(parsed) ? parsed.map((s) => String(s)) : [];
    } catch {
      return [];
    }
  }

  window.adminRenderTaxonomyQuick = function(preferredPath) {
    const select = document.getElementById("admin-taxonomy-category");
    if (!select) return;
    const textarea = document.getElementById("admin-taxonomy-text");
    const paths = adminParseTaxonomyText(textarea ? textarea.value : "");
    const nodes = adminTaxonomyNodes(paths);
    const chapters = nodes.filter((path) => path.length === 2);
    const state = window.__adminTaxonomyState;
    if (state) state.taxonomyNodes = nodes;
    let selected = null;
    const candidates = [preferredPath, state && state.selectedTaxonomyCategory, adminTaxonomySelectedCategory()];
    for (const candidate of candidates) {
      if (!Array.isArray(candidate) || candidate.length < 2) continue;
      const chapter = candidate.slice(0, 2);
      const key = adminTaxonomyKey(chapter);
      const match = chapters.find((path) => adminTaxonomyKey(path) === key);
      if (match) { selected = match; break; }
    }
    if (!selected && chapters.length) selected = chapters[0];
    select.innerHTML = chapters.length
      ? chapters.map((path) => `<option value="${escapeHtml(JSON.stringify(path))}">${escapeHtml(`${path[0]} › ${path[1]}`)}</option>`).join("")
      : '<option value="">No chapters yet — add one in Advanced</option>';
    if (selected) {
      const value = JSON.stringify(selected);
      const option = [...select.options].find((item) => item.value === value);
      if (option) select.value = option.value;
    }
    if (state) state.selectedTaxonomyCategory = selected;

    const categoryMeta = document.getElementById("admin-taxonomy-category-meta");
    const questions = selected ? adminQuestionIdsForCategory(selected) : [];
    if (categoryMeta) {
      categoryMeta.textContent = selected
        ? `Chapter · ${selected[0]} › ${selected[1]} · ${questions.length} question(s) match`
        : "No chapters yet. Open Advanced below and add a Subject, then a Chapter.";
    }

    const tags = selected ? adminTaxonomyDirectChildren(paths, selected) : [];
    if (state) state.categoryTags = tags;
    const tagsBox = document.getElementById("admin-taxonomy-tags");
    if (tagsBox) {
      tagsBox.innerHTML = tags.length
        ? tags.map((path, index) => `<span style="display:inline-flex; align-items:center; gap:5px; font-size:0.78rem; padding:4px 7px; border-radius:999px; background:rgba(34,211,238,0.12); border:1px solid rgba(34,211,238,0.35); color:var(--text-primary);">${escapeHtml(path[path.length - 1])}<button type="button" onclick="window.adminRemoveTaxonomyTag(${index})" title="Remove part" style="background:none; border:0; color:var(--text-muted); cursor:pointer; font-size:0.9rem; line-height:1; padding:0;">×</button></span>`).join("")
        : '<span style="font-size:0.78rem; color:var(--text-muted);">No parts yet. Add a part above.</span>';
    }
    const hint = document.getElementById("admin-taxonomy-tag-hint");
    if (hint) {
      if (!selected) hint.textContent = "Add a chapter in Advanced, then choose it here.";
      else if (!tags.length) hint.textContent = "Add at least one part before scanning this chapter.";
      else hint.textContent = `${tags.length} part(s) · ${questions.length} question(s) will be scanned.`;
    }
    const scanBtn = document.getElementById("admin-taxonomy-scan-category");
    if (scanBtn) scanBtn.disabled = !selected || !tags.length;
    const tagInput = document.getElementById("admin-taxonomy-tag");
    if (tagInput && selected) tagInput.placeholder = `e.g. STEMI (Part in ${selected[1]})`;
  };

  window.adminTaxonomyCategoryChanged = function() {
    const state = window.__adminTaxonomyState;
    const category = adminTaxonomySelectedCategory();
    if (state) state.selectedTaxonomyCategory = category;
    window.adminRenderTaxonomyQuick(category);
    const input = document.getElementById("admin-taxonomy-tag");
    if (input) input.focus();
  };

  window.adminAddTaxonomyTag = function() {
    const textarea = document.getElementById("admin-taxonomy-text");
    const input = document.getElementById("admin-taxonomy-tag");
    const status = document.getElementById("admin-taxonomy-status");
    if (!textarea || !input) return;
    const category = adminTaxonomySelectedCategory();
    const segments = adminSplitTaxonomyBranch(input.value);
    if (category.length !== 2) {
      if (status) status.textContent = "Choose a chapter first, or add one in Advanced.";
      return;
    }
    if (!segments.length) {
      if (status) status.textContent = "Type a part name first.";
      input.focus();
      return;
    }
    if (segments.length !== 1) {
      if (status) status.textContent = "Add one Part at a time. The hierarchy is Subject › Chapter › Part.";
      input.select();
      return;
    }
    const paths = adminParseTaxonomyText(textarea.value);
    const fullPath = [...category, ...segments];
    if (paths.some((path) => adminTaxonomyKey(path) === adminTaxonomyKey(fullPath))) {
      if (status) status.textContent = `"${fullPath.join(" › ")}" already exists.`;
      input.select();
      return;
    }
    if (paths.length >= 2000) {
      if (status) status.textContent = "Taxonomy is limited to 2,000 paths.";
      return;
    }
    paths.push(fullPath);
    textarea.value = paths.map((path) => path.join(" > ")).join("\n");
    const state = window.__adminTaxonomyState;
    if (state) state.paths = paths;
    input.value = "";
    window.adminRenderTaxonomyParents();
    window.adminRenderTaxonomyQuick(category);
    if (status) status.textContent = `Added part "${fullPath.join(" › ")}". Add another or click Save & scan.`;
    input.focus();
  };

  window.adminRemoveTaxonomyTag = function(index) {
    const state = window.__adminTaxonomyState;
    const path = state && Array.isArray(state.categoryTags) ? state.categoryTags[index] : null;
    const textarea = document.getElementById("admin-taxonomy-text");
    if (!Array.isArray(path) || !path.length || !textarea) return;
    if (!window.confirm(`Remove part "${path[path.length - 1]}" and everything inside it?`)) return;
    const key = adminTaxonomyKey(path);
    const paths = adminParseTaxonomyText(textarea.value);
    const kept = paths.filter((item) =>
      !(item.length >= path.length && adminTaxonomyKey(item.slice(0, path.length)) === key)
    );
    textarea.value = kept.map((item) => item.join(" > ")).join("\n");
    if (state) state.paths = kept;
    window.adminRefreshTaxonomyUI();
    const status = document.getElementById("admin-taxonomy-status");
    if (status) status.textContent = `Removed part "${path[path.length - 1]}". Click Save taxonomy to persist.`;
  };

  window.adminRefreshTaxonomyUI = function(preferredPath) {
    window.adminRenderTaxonomyParents();
    window.adminRenderTaxonomyQuick(preferredPath);
  };

  window.adminSaveTaxonomyCategory = async function(qbankId) {
    const category = adminTaxonomySelectedCategory();
    const textarea = document.getElementById("admin-taxonomy-text");
    const status = document.getElementById("admin-taxonomy-status");
    if (category.length !== 2 || !textarea) {
      if (status) status.textContent = "Choose a chapter first.";
      return;
    }
    const tags = adminTaxonomyDirectChildren(adminParseTaxonomyText(textarea.value), category);
    if (!tags.length) {
      if (status) status.textContent = "Add at least one part under this chapter first.";
      return;
    }
    await window.adminSaveQBankTaxonomy(qbankId, true, category);
  };

  window.adminRenderTaxonomyParents = function(preferredPath) {
    const select = document.getElementById("admin-taxonomy-parent");
    if (!select) return;
    const textarea = document.getElementById("admin-taxonomy-text");
    const paths = adminParseTaxonomyText(textarea ? textarea.value : "");
    const nodes = new Map();
    for (const path of paths) {
      for (let depth = 1; depth <= path.length; depth++) {
        const node = path.slice(0, depth);
        const key = adminTaxonomyKey(node);
        if (!nodes.has(key)) nodes.set(key, node);
      }
    }
    let currentKey = "";
    if (Array.isArray(preferredPath) && preferredPath.length) {
      currentKey = adminTaxonomyKey(preferredPath);
    } else if (select.value) {
      try { currentKey = adminTaxonomyKey(JSON.parse(select.value)); } catch { currentKey = ""; }
    }
    const nodeList = [...nodes.values()];
    const state = window.__adminTaxonomyState;
    if (state) state.taxonomyNodes = nodeList;
    select.innerHTML = '<option value="">Top level (new subject)</option>' + nodeList.map((path) =>
      `<option value="${escapeHtml(JSON.stringify(path))}">${escapeHtml(`${adminTaxonomyLevel(path.length)} · ${path.join(" › ")}`)}</option>`
    ).join("");
    if (currentKey) {
      const match = [...select.options].find((option) => {
        if (!option.value) return false;
        try { return adminTaxonomyKey(JSON.parse(option.value)) === currentKey; } catch { return false; }
      });
      if (match) select.value = match.value;
    }
    const tree = document.getElementById("admin-taxonomy-tree");
    if (tree) {
      let selectedIndex = -1;
      nodeList.forEach((path, index) => {
        if (currentKey && adminTaxonomyKey(path) === currentKey) selectedIndex = index;
      });
      tree.innerHTML = nodeList.length
        ? nodeList.map((path, index) => {
            const active = index === selectedIndex;
            const level = adminTaxonomyLevel(path.length);
            return `<div data-node-index="${index}" style="display:flex; align-items:center; gap:4px; margin-left:${(path.length - 1) * 14}px; padding:3px 4px; border-radius:6px; background:${active ? "rgba(34,211,238,0.14)" : "transparent"};">
              <button type="button" onclick="window.adminChooseTaxonomyParent(${index})" title="${escapeHtml(path.join(" › "))}" style="flex:1; min-width:0; text-align:left; background:none; border:0; color:inherit; cursor:pointer; font-size:0.8rem; padding:2px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(path[path.length - 1])}</button>
              <span style="font-size:0.66rem; color:var(--text-muted); border:1px solid rgba(148,163,184,0.28); border-radius:999px; padding:1px 5px; white-space:nowrap;">${level}</span>
              <button type="button" onclick="window.adminRemoveTaxonomyNode(${index})" title="Remove ${escapeHtml(path.join(" › "))} and everything inside it" style="background:none; border:0; color:var(--text-muted); cursor:pointer; font-size:0.95rem; line-height:1; padding:2px 4px;">×</button>
            </div>`;
          }).join("")
        : '<div style="font-size:0.78rem; color:var(--text-muted); padding:4px 2px;">No categories yet. Start by adding a subject above.</div>';
      if (selectedIndex >= 0) {
        const row = tree.querySelector(`[data-node-index="${selectedIndex}"]`);
        if (row) requestAnimationFrame(() => row.scrollIntoView({ block: "nearest" }));
      }
    }
    window.adminUpdateTaxonomyPreview();
  };

  window.adminChooseTaxonomyParent = function(index) {
    const state = window.__adminTaxonomyState;
    const path = state && Array.isArray(state.taxonomyNodes) ? state.taxonomyNodes[index] : null;
    if (!Array.isArray(path) || !path.length) return;
    const select = document.getElementById("admin-taxonomy-parent");
    if (select) {
      const value = JSON.stringify(path);
      const option = [...select.options].find((item) => item.value === value);
      if (option) select.value = option.value;
    }
    const input = document.getElementById("admin-taxonomy-new");
    const status = document.getElementById("admin-taxonomy-status");
    if (status) status.textContent = `Adding inside "${path.join(" › ")}". Type its name in the box above.`;
    window.adminRenderTaxonomyParents(path);
    if (input) input.focus();
  };

  window.adminRemoveTaxonomyNode = function(index) {
    const state = window.__adminTaxonomyState;
    const path = state && Array.isArray(state.taxonomyNodes) ? state.taxonomyNodes[index] : null;
    const textarea = document.getElementById("admin-taxonomy-text");
    if (!Array.isArray(path) || !path.length || !textarea) return;
    const key = adminTaxonomyKey(path);
    const paths = adminParseTaxonomyText(textarea.value);
    const kept = paths.filter((item) =>
      !(item.length >= path.length && adminTaxonomyKey(item.slice(0, path.length)) === key)
    );
    if (kept.length === paths.length) return;
    if (!window.confirm(`Remove "${path.join(" › ")}" and everything inside it?`)) return;
    textarea.value = kept.map((item) => item.join(" > ")).join("\n");
    if (state) state.paths = kept;
    window.adminRefreshTaxonomyUI();
    const status = document.getElementById("admin-taxonomy-status");
    if (status) status.textContent = `Removed "${path.join(" › ")}". Click Save taxonomy to persist.`;
  };

  window.adminUpdateTaxonomyPreview = function() {
    const preview = document.getElementById("admin-taxonomy-preview");
    const input = document.getElementById("admin-taxonomy-new");
    if (!preview || !input) return;
    const parent = adminTaxonomyParentPath();
    const segments = adminSplitTaxonomyBranch(input.value);
    if (!segments.length) {
      preview.textContent = parent.length
        ? `Adding inside ${parent.join(" › ")}. Type a ${adminTaxonomyLevel(parent.length + 1).toLowerCase()} name.`
        : "Top level adds a new subject. Type its name.";
      return;
    }
    const target = [...parent, ...segments];
    preview.textContent = `${adminTaxonomyLevel(target.length)}: ${target.slice(0, 3).join(" › ")}${target.length > 3 ? " (only Subject › Chapter › Part is allowed)" : ""}`;
  };

  window.adminAddTaxonomyBranch = function() {
    const textarea = document.getElementById("admin-taxonomy-text");
    const input = document.getElementById("admin-taxonomy-new");
    const status = document.getElementById("admin-taxonomy-status");
    if (!textarea || !input) return;
    const paths = adminParseTaxonomyText(textarea.value);
    const parent = adminTaxonomyParentPath();
    const segments = adminSplitTaxonomyBranch(input.value);
    if (!segments.length) {
      if (status) status.textContent = "Type a branch name first.";
      input.focus();
      return;
    }
    const parentKey = parent.length ? adminTaxonomyKey(parent) : "";
    const parentExists = !parentKey || paths.some((path) =>
      path.length >= parent.length && adminTaxonomyKey(path.slice(0, parent.length)) === parentKey
    );
    if (!parentExists) {
      if (status) status.textContent = "That parent is no longer in the taxonomy. Choose it again.";
      window.adminRenderTaxonomyParents();
      return;
    }
    if (parent.length + segments.length > 3) {
      if (status) status.textContent = "The hierarchy is Subject › Chapter › Part only.";
      return;
    }
    const fullPath = [...parent, ...segments];
    if (paths.some((path) => adminTaxonomyKey(path) === adminTaxonomyKey(fullPath))) {
      if (status) status.textContent = `"${fullPath.join(" › ")}" already exists.`;
      input.select();
      return;
    }
    if (paths.length >= 2000) {
      if (status) status.textContent = "Taxonomy is limited to 2,000 paths.";
      return;
    }
    paths.push(fullPath);
    textarea.value = paths.map((path) => path.join(" > ")).join("\n");
    const state = window.__adminTaxonomyState;
    if (state) state.paths = paths;
    input.value = "";
    window.adminRefreshTaxonomyUI(parent.length ? parent : fullPath);
    if (status) {
      const nextStep = parent.length === 1
        ? "Add Parts inside it from the quick editor above."
        : parent.length === 2
          ? "This is a Part. Add another chapter or choose Top level for a new subject."
          : "Add a chapter inside it, or choose Top level for another subject.";
      status.textContent = `Added "${fullPath.join(" › ")}". ${nextStep} Click Save taxonomy to persist.`;
    }
    input.focus();
  };

  async function adminTagQuestionsInBatches(qbankId, ids, onProgress, scopePath) {
    let tagged = 0;
    let unmatched = 0;
    for (let i = 0; i < ids.length; i += 20) {
      const batch = ids.slice(i, i + 20);
      if (onProgress) onProgress(i, ids.length, tagged);
      const payload = { action: "tag_qbank_questions", qbankId, questionIds: batch };
      if (Array.isArray(scopePath) && scopePath.length) payload.scopePath = scopePath;
      const res = await api("/api/admin", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      tagged += res.tagged || 0;
      unmatched += Array.isArray(res.unmatched) ? res.unmatched.length : 0;
      if (onProgress) onProgress(Math.min(i + batch.length, ids.length), ids.length, tagged);
    }
    return { tagged, unmatched };
  }

  async function adminPublishQBankAfterTagging(qbankId) {
    return api("/api/admin", {
      method: "POST",
      body: JSON.stringify({ action: "publish_qbank_chunks", qbankId }),
    });
  }

  window.adminTagImportedQuestionIds = async function(qbankId, ids, onProgress) {
    if (!qbankId || !Array.isArray(ids) || ids.length === 0) return { tagged: 0, skipped: true };
    try {
      const tax = await adminFetchQBankTaxonomy(qbankId);
      if (!tax || !Array.isArray(tax.paths) || tax.paths.length === 0) {
        return { tagged: 0, skipped: true, reason: "no_taxonomy" };
      }
      const result = await adminTagQuestionsInBatches(qbankId, ids, onProgress);
      let published = false;
      let publishError = "";
      if (tax.chunked) {
        try {
          await adminPublishQBankAfterTagging(qbankId);
          published = true;
        } catch (publishErr) {
          publishError = publishErr.message || "Chunk publish failed";
        }
      }
      return { ...result, published, publishError };
    } catch (e) {
      console.warn("[taxonomy] auto-tag after import failed:", e.message);
      return { tagged: 0, error: e.message };
    }
  };

  window.adminOpenQBankTaxonomy = async function(qbankId, name, autoRun) {
    const existing = document.getElementById("admin-taxonomy-modal");
    if (existing) existing.remove();
    window.__adminTaxonomyState = { id: qbankId, name: name || "QBank", refresh: false, busy: false, paths: [] };
    document.body.insertAdjacentHTML("beforeend", `
      <div id="admin-taxonomy-modal" style="position:fixed; inset:0; z-index:10050; background:rgba(0,0,0,0.58); backdrop-filter:blur(3px); display:flex; align-items:center; justify-content:center; padding:18px;" onclick="if(event.target===this) window.adminCloseQBankTaxonomy()">
        <div style="width:min(780px,100%); max-height:92vh; overflow:auto; background:var(--surface-color,#fff); color:var(--text-primary); border:1px solid rgba(148,163,184,0.35); border-radius:16px; padding:20px; box-shadow:0 24px 70px rgba(0,0,0,0.45);">
          <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:8px;">
            <div>
              <div style="font-size:1.15rem; font-weight:800;">AI topic taxonomy</div>
              <div style="font-size:0.82rem; color:var(--text-muted); margin-top:4px;">${escapeHtml(name || "QBank")}</div>
            </div>
            <button type="button" class="btn-dark-pill" style="padding:4px 10px;" onclick="window.adminCloseQBankTaxonomy()">✕</button>
          </div>
          <p style="font-size:0.84rem; color:var(--text-secondary); line-height:1.5; margin:0 0 12px;">
            Browse QBank → Subject → Chapter → Part. Choose a chapter, add its parts, then save. AI scans that chapter and tags each question to one of its parts.
          </p>
          <div style="border:1px solid rgba(34,211,238,0.4); border-radius:12px; padding:14px; margin-bottom:12px; background:rgba(34,211,238,0.08);">
            <div style="font-size:0.95rem; font-weight:800; margin-bottom:2px;">Choose a chapter</div>
            <div style="font-size:0.77rem; color:var(--text-muted); margin-bottom:10px;">Select the Subject › Chapter you want to organize into Parts.</div>
            <select id="admin-taxonomy-category" class="login-input" onchange="window.adminTaxonomyCategoryChanged()" style="width:100%; font-size:0.84rem; padding:9px 10px;">
              <option value="">Loading chapters…</option>
            </select>
            <div id="admin-taxonomy-category-meta" style="font-size:0.78rem; color:var(--text-muted); margin-top:7px;"></div>

            <div style="font-size:0.9rem; font-weight:800; margin-top:14px;">Add parts</div>
            <div style="font-size:0.77rem; color:var(--text-muted); margin-bottom:8px;">Add one part at a time. AI will match each question to the closest part.</div>
            <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
              <input id="admin-taxonomy-tag" class="login-input" onkeydown="if(event.key==='Enter'){event.preventDefault();window.adminAddTaxonomyTag();}" placeholder="e.g. Heart failure" style="flex:1; min-width:220px; font-size:0.84rem; padding:8px 10px;">
              <button type="button" class="btn-action primary" style="font-size:0.84rem; padding:8px 14px; white-space:nowrap;" onclick="window.adminAddTaxonomyTag()">+ Add part</button>
            </div>
            <div id="admin-taxonomy-tags" style="display:flex; flex-wrap:wrap; gap:6px; margin-top:10px;"></div>
            <div id="admin-taxonomy-tag-hint" style="font-size:0.78rem; color:var(--text-muted); margin-top:8px;"></div>
            <div style="display:flex; justify-content:flex-end; margin-top:12px;">
              <button type="button" id="admin-taxonomy-scan-category" class="btn-action primary" style="font-size:0.84rem; padding:8px 14px;" onclick="window.adminSaveTaxonomyCategory('${escapeHtml(qbankId)}')">Save &amp; scan this chapter</button>
            </div>
          </div>

          <details id="admin-taxonomy-advanced" style="border:1px solid rgba(148,163,184,0.28); border-radius:12px; padding:10px 12px; margin-bottom:14px;">
            <summary style="cursor:pointer; font-size:0.82rem; font-weight:700;">Advanced: add subjects/chapters or edit all paths</summary>
            <div style="border:1px solid rgba(148,163,184,0.22); border-radius:10px; padding:10px; margin-top:10px; background:rgba(148,163,184,0.06);">
              <div style="font-size:0.82rem; font-weight:700; margin-bottom:8px;">Add a new subject, chapter, or part</div>
              <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                <select id="admin-taxonomy-parent" class="login-input" onchange="window.adminUpdateTaxonomyPreview()" style="width:min(280px,100%); font-size:0.82rem; padding:8px 10px;">
                  <option value="">Top level (new subject)</option>
                </select>
                <input id="admin-taxonomy-new" class="login-input" oninput="window.adminUpdateTaxonomyPreview()" onkeydown="if(event.key==='Enter'){event.preventDefault();window.adminAddTaxonomyBranch();}" placeholder="Type a name" style="flex:1; min-width:180px; font-size:0.84rem; padding:8px 10px;">
                <button type="button" class="btn-dark-pill" style="font-size:0.8rem; padding:8px 12px; white-space:nowrap;" onclick="window.adminAddTaxonomyBranch()">+ Add</button>
              </div>
              <div id="admin-taxonomy-preview" style="font-size:0.76rem; color:var(--text-muted); margin-top:6px;"></div>
              <div style="border-top:1px dashed rgba(148,163,184,0.28); margin-top:8px; padding-top:8px;">
                <div style="font-size:0.74rem; color:var(--text-muted); margin-bottom:4px;">Click a category to add inside it</div>
                <div id="admin-taxonomy-tree" style="max-height:150px; overflow:auto; display:flex; flex-direction:column; gap:2px;"></div>
              </div>
            </div>
            <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin:12px 0 6px;">
              <div style="font-size:0.8rem; font-weight:700;">All paths</div>
              <div style="font-size:0.74rem; color:var(--text-muted);">One full path per line</div>
            </div>
            <textarea id="admin-taxonomy-text" class="login-input" spellcheck="false" onblur="window.adminRefreshTaxonomyUI()" placeholder="Cardiology &gt; Heart diseases &gt; Heart failure&#10;Cardiology &gt; Arrhythmias &gt; Atrial fibrillation&#10;Neurology &gt; Stroke &gt; Ischemic stroke" style="width:100%; min-height:180px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:0.82rem; line-height:1.55; resize:vertical;"></textarea>
          </details>
          <div id="admin-taxonomy-stats" style="font-size:0.8rem; color:var(--text-muted); margin-top:8px;">Loading taxonomy…</div>
          <div style="height:8px; border-radius:999px; background:rgba(148,163,184,0.18); overflow:hidden; margin-top:12px;">
            <div id="admin-taxonomy-bar" style="height:100%; width:0%; background:linear-gradient(90deg,#007a7a,#22d3ee); transition:width .25s;"></div>
          </div>
          <div id="admin-taxonomy-status" style="min-height:20px; font-size:0.82rem; color:var(--text-secondary); margin-top:8px;"></div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; justify-content:flex-end; margin-top:14px;">
            <button type="button" class="btn-dark-pill" onclick="window.adminCloseQBankTaxonomy()">Close</button>
            <button type="button" id="admin-taxonomy-save" class="btn-dark-pill" style="color:var(--accent-cyan);" onclick="window.adminSaveQBankTaxonomy('${escapeHtml(qbankId)}', false)">Save taxonomy</button>
            <button type="button" id="admin-taxonomy-run" class="btn-action primary" style="font-size:0.85rem; padding:8px 14px;" onclick="window.adminSaveQBankTaxonomy('${escapeHtml(qbankId)}', true)">Save &amp; tag all questions</button>
          </div>
        </div>
      </div>
    `);

    const textarea = document.getElementById("admin-taxonomy-text");
    const stats = document.getElementById("admin-taxonomy-stats");
    try {
      const tax = await adminFetchQBankTaxonomy(qbankId);
      const paths = Array.isArray(tax.paths) ? tax.paths : [];
      if (textarea) textarea.value = tax.text || "";
      if (window.__adminTaxonomyState) window.__adminTaxonomyState.paths = paths;
      window.adminRefreshTaxonomyUI();
      if (stats) {
        stats.textContent = `${paths.length} branch(es) · taxonomy v${tax.version || 0}${tax.chunked ? " · published bank" : ""}`;
      }
      if (!paths.length) {
        const advanced = document.getElementById("admin-taxonomy-advanced");
        if (advanced) advanced.open = true;
        if (stats) stats.textContent = "No taxonomy saved yet. Add a subject in Advanced, then choose it above.";
        return;
      }
      if (autoRun) setTimeout(() => window.adminRunQBankTaxonomyTagging(qbankId), 150);
    } catch (e) {
      if (stats) stats.textContent = "Failed to load taxonomy: " + e.message;
    }
  };

  window.adminCloseQBankTaxonomy = function() {
    const modal = document.getElementById("admin-taxonomy-modal");
    if (modal) modal.remove();
    const state = window.__adminTaxonomyState;
    window.__adminTaxonomyState = null;
    if (state && state.refresh && currentAdminQBankId) {
      window.adminManageQBank(currentAdminQBankId, state.name || "QBank");
    }
  };

  window.adminSaveQBankTaxonomy = async function(qbankId, run, scopePath) {
    const state = window.__adminTaxonomyState;
    if (state && state.busy) return;
    const textarea = document.getElementById("admin-taxonomy-text");
    if (!textarea) return;
    const status = document.getElementById("admin-taxonomy-status");
    const saveBtn = document.getElementById("admin-taxonomy-save");
    const runBtn = document.getElementById("admin-taxonomy-run");
    const scanBtn = document.getElementById("admin-taxonomy-scan-category");
    if (status) status.textContent = "Saving taxonomy…";
    if (saveBtn) saveBtn.disabled = true;
    if (runBtn) runBtn.disabled = true;
    if (scanBtn) scanBtn.disabled = true;
    try {
      const res = await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "save_qbank_taxonomy", qbankId, taxonomyText: textarea.value }),
      });
      textarea.value = res.text || "";
      if (state) {
        state.refresh = true;
        state.paths = Array.isArray(res.paths) ? res.paths : [];
      }
      window.adminRefreshTaxonomyUI();
      if (status) status.textContent = `${res.paths ? res.paths.length : 0} branches saved at version ${res.version}.`;
      if (run) {
        await window.adminRunQBankTaxonomyTagging(qbankId, scopePath);
        return;
      }
      const stats = document.getElementById("admin-taxonomy-stats");
      if (stats) stats.textContent = `${res.paths ? res.paths.length : 0} branch(es) · taxonomy v${res.version}${res.chunked ? " · published bank" : ""}`;
    } catch (e) {
      if (status) status.textContent = "Save failed: " + e.message;
    } finally {
      if (saveBtn) saveBtn.disabled = false;
      if (runBtn) runBtn.disabled = false;
      if (scanBtn) scanBtn.disabled = false;
      window.adminRenderTaxonomyQuick();
    }
  };

  window.adminRunQBankTaxonomyTagging = async function(qbankId, scopePath) {
    const state = window.__adminTaxonomyState;
    if (state && state.busy) return;
    if (state) state.busy = true;
    const scope = Array.isArray(scopePath) ? scopePath.map((s) => String(s)).filter(Boolean).slice(0, 5) : [];
    const saveBtn = document.getElementById("admin-taxonomy-save");
    const runBtn = document.getElementById("admin-taxonomy-run");
    const scanBtn = document.getElementById("admin-taxonomy-scan-category");
    if (saveBtn) saveBtn.disabled = true;
    if (runBtn) runBtn.disabled = true;
    if (scanBtn) scanBtn.disabled = true;
    const stats = document.getElementById("admin-taxonomy-stats");
    try {
      const tax = await adminFetchQBankTaxonomy(qbankId);
      if (!tax.paths || tax.paths.length === 0) {
        adminSetTaxonomyProgress(0, 0, "Save a taxonomy first, then run AI tagging.");
        return;
      }
      if (scope.length) {
        const scopeKey = adminTaxonomyKey(scope);
        const scopedTags = tax.paths.filter((path) =>
          path.length > scope.length && adminTaxonomyKey(path.slice(0, scope.length)) === scopeKey
        );
        if (!scopedTags.length) {
          adminSetTaxonomyProgress(0, 0, "Add at least one part under this chapter before scanning.");
          return;
        }
      }

      let pending = [];
      if (scope.length) {
        await adminEnsureCurrentQuestions(qbankId);
        pending = adminQuestionIdsForCategory(scope);
        if (!pending.length) {
          adminSetTaxonomyProgress(0, 0, "No questions match this chapter. Check the subject/chapter, or use Save & tag all.");
          return;
        }
        if (stats) stats.textContent = `${scope.join(" › ")} · ${pending.length} matching question(s)`;
      } else {
        const index = await adminFetchQBankTagIndex(qbankId);
        if (stats) stats.textContent = adminTaxonomyStatsText(index);
        pending = Array.isArray(index.pendingIds) ? index.pendingIds : [];
        if (pending.length === 0) {
          if (tax.chunked) {
            adminSetTaxonomyProgress(1, 1, "All questions are tagged — republishing chunks…");
            await adminPublishQBankAfterTagging(qbankId);
            adminSetTaxonomyProgress(1, 1, "All questions are tagged. Chunks republished.");
          } else {
            adminSetTaxonomyProgress(1, 1, "All questions are already tagged.");
          }
          return;
        }
      }

      const scopeLabel = scope.length ? scope.join(" › ") : "";
      const startText = scope.length
        ? `Scanning ${pending.length} question(s) in ${scopeLabel}…`
        : `Tagging ${pending.length} questions in batches of 20…`;
      adminSetTaxonomyProgress(0, pending.length, startText);
      const result = await adminTagQuestionsInBatches(qbankId, pending, (done, total, tagged) => {
        adminSetTaxonomyProgress(done, total, `${scope.length ? "Scanning" : "Tagging"} ${total} questions · ${done}/${total} processed · ${tagged} tagged`);
      }, scope);
      if (state) state.refresh = true;
      let publishError = "";
      if (tax.chunked) {
        adminSetTaxonomyProgress(pending.length, pending.length, "Publishing updated question chunks…");
        try {
          await adminPublishQBankAfterTagging(qbankId);
        } catch (publishErr) {
          publishError = publishErr.message || "Chunk publish failed";
        }
      }
      if (publishError) {
        adminSetTaxonomyProgress(1, 1, `Tagged ${result.tagged} question(s), but chunks failed to publish: ${publishError}. Run the scan again to retry publishing.`);
        return;
      }
      const chunkNote = tax.chunked ? " Chunks published." : "";
      if (scope.length) {
        if (stats) stats.textContent = `${scopeLabel} · ${pending.length} scanned · ${result.tagged} tagged · ${result.unmatched} unmatched`;
        adminSetTaxonomyProgress(1, 1, `Scanned ${pending.length} question(s) in ${scopeLabel}. ${result.tagged} tagged · ${result.unmatched} unmatched.${chunkNote}`);
        return;
      }
      const after = await adminFetchQBankTagIndex(qbankId);
      if (stats) stats.textContent = adminTaxonomyStatsText(after);
      const remainNote = after.pending > 0 ? ` ${after.pending} still pending — run again to retry.` : " All questions tagged.";
      adminSetTaxonomyProgress(1, 1, `Tagged ${result.tagged} question(s).${chunkNote}${remainNote}`);
    } catch (e) {
      adminSetTaxonomyProgress(0, 0, "Tagging stopped: " + e.message);
    } finally {
      if (state) state.busy = false;
      if (saveBtn) saveBtn.disabled = false;
      if (runBtn) runBtn.disabled = false;
      if (scanBtn && !scope.length) scanBtn.disabled = false;
      window.adminRenderTaxonomyQuick();
    }
  };

  window.adminCloseManageQBank = function() {
    document.getElementById("admin-qbank-list").style.display = "flex";
    document.getElementById("admin-qbank-manage-area").style.display = "none";
    currentAdminQBankId = null;
  };

  // Shared rich-text editor launcher. Works from both Manage Questions
  // (currentAdminQuestions) and Reported Questions (fetches on demand).
  window.adminEditQuestion = async function(qbankId, questionId, isReported) {
    let raw = null;
    // Fast path: question list already in memory
    if (!isReported && currentAdminQBankId === qbankId) {
      const found = currentAdminQuestions.find(q => q.id === questionId);
      if (found) raw = found;
    }
    if (!raw) {
      try {
        const res = await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "list_qbank_questions", qbankId }) });
        raw = (res.questions || []).find(q => q.id === questionId);
      } catch (e) { return alert("Failed to load question: " + e.message); }
    }
    if (!raw) return alert("Question not found.");

    let parsedData = {};
    try { parsedData = JSON.parse(raw.data); } catch (e) {}

    window.openRichQuestionEditor({
      qbankId,
      questionId,
      questionText: raw.questionText,
      data: parsedData,
      onSave: async (payload) => {
        await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "update_qbank_question", qbankId, questionId, ...payload }) });
        // Sync the live session cache so students/editors see changes instantly
        try {
          const parsed = JSON.parse(payload.dataJson);
          delete parsed.questionText;
          window.qbankPatchCachedQuestion && window.qbankPatchCachedQuestion(qbankId, questionId, payload.questionText, parsed);
          const local = currentAdminQuestions.find(q => q.id === questionId);
          if (local) { local.questionText = payload.questionText; local.data = payload.dataJson; }
        } catch (e) {}
        alert("Question updated successfully.");
        if (!isReported && currentAdminQBankId === qbankId) {
          window.adminManageQBank(qbankId, document.getElementById("admin-qbank-manage-title").textContent.replace("Questions in ", ""));
        } else {
          loadAdminReports();
        }
      }
    });
  };

  window.adminToggleEditQBankQuestion = function(id) {
    const editor = document.getElementById(`admin-qbank-editor-${id}`);
    const saveBtn = document.getElementById(`admin-qbank-savebtn-${id}`);
    const isVisible = editor.style.display !== "none";
    
    editor.style.display = isVisible ? "none" : "flex";
    saveBtn.style.display = isVisible ? "none" : "block";
  };

  window.adminAddQBankOption = function(id) {
    const container = document.getElementById(`edit-qoptions-${id}`);
    const div = document.createElement("div");
    div.className = "edit-qoption-row";
    div.style.cssText = "display:flex; gap:8px; align-items:center;";
    div.innerHTML = `
       <input type="checkbox" class="edit-qoption-correct" style="cursor:pointer; width:16px; height:16px;">
       <input type="text" class="login-input edit-qoption-text" style="flex:1;" value="">
       <button class="btn-dark-pill" style="padding:4px 8px; color:var(--danger);" onclick="this.parentElement.remove()">X</button>
    `;
    container.appendChild(div);
  };

  window.adminSaveQBankQuestion = async function(id) {
    if (!currentAdminQBankId) return;
    
    const qtext = document.getElementById(`edit-qtext-${id}`).value;
    const subject = document.getElementById(`edit-qsubject-${id}`).value;
    const chapter = document.getElementById(`edit-qchapter-${id}`).value;
    const tagsStr = document.getElementById(`edit-qtags-${id}`).value;
    const tags = tagsStr.split(',').map(s => s.trim()).filter(s => s);
    const explanation = document.getElementById(`edit-qexplanation-${id}`).value;
    
    const optionsContainer = document.getElementById(`edit-qoptions-${id}`);
    const rows = optionsContainer.querySelectorAll('.edit-qoption-row');
    let options = [];
    let correctIndices = [];
    
    rows.forEach((row, idx) => {
       const isCorrect = row.querySelector('.edit-qoption-correct').checked;
       const text = row.querySelector('.edit-qoption-text').value;
       options.push(text);
       if (isCorrect) correctIndices.push(idx);
    });
    
    // Retain previous hidden properties (like code and createdAt)
    const originalDataRaw = document.getElementById(`admin-qbank-qdata-${id}`).value;
    let originalData = {};
    try { originalData = JSON.parse(originalDataRaw); } catch(e){}
    
    const newData = {
      ...originalData,
      subject,
      chapter,
      tags,
      options,
      correctIndices,
      explanation
    };

    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({
          action: "update_qbank_question",
          qbankId: currentAdminQBankId,
          questionId: id,
          questionText: qtext,
          dataJson: JSON.stringify(newData)
        })
      });
      alert("Question updated successfully.");
      window.adminManageQBank(currentAdminQBankId, document.getElementById("admin-qbank-manage-title").textContent.replace("Questions in ", ""));
    } catch(e) {
      alert("Failed: " + e.message);
    }
  };

  window.adminClearQBankReports = async function(qbankId, questionId) {
    if (!confirm("Clear all reports for this question?")) return;
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "clear_qbank_question_reports", qbankId, questionId })
      });
      window.adminManageQBank(currentAdminQBankId, document.getElementById("admin-qbank-manage-title").textContent.replace("Questions in ", ""));
    } catch(e) {
      alert("Failed to clear reports: " + e.message);
    }
  };

  window.adminBackfillQBankCodes = async function(qbankId) {
    if (!confirm("This will assign a random code to all questions in this QBank that don't have one. Continue?")) return;
    try {
      const res = await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "backfill_qbank_codes", qbankId, mode: "missing" })
      });
      alert(`Backfilled codes for ${res.updatedCount || 0} questions.`);
      window.adminManageQBank(currentAdminQBankId, document.getElementById("admin-qbank-manage-title").textContent.replace("Questions in ", ""));
    } catch (e) {
      alert("Failed to backfill: " + e.message);
    }
  };

  window.adminRegenerateQBankCodes = async function(qbankId) {
    if (!confirm(
      "REGENERATE ALL IDS?\n\n" +
      "Every question in this QBank will get a brand-new unique system ID.\n" +
      "Old IDs (including duplicates shared with other banks) stop working.\n\n" +
      "Recommended if this bank was imported with source-file IDs.\n\nContinue?"
    )) return;
    try {
      const res = await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "backfill_qbank_codes", qbankId, mode: "regenerate" })
      });
      alert(`Regenerated ${res.updatedCount || 0} question IDs. Every question now has a fresh unique system ID.`);
      window.adminManageQBank(currentAdminQBankId, document.getElementById("admin-qbank-manage-title").textContent.replace("Questions in ", ""));
    } catch (e) {
      alert("Failed to regenerate: " + e.message);
    }
  };

  window.adminDeleteQBankQuestion = async function(id) {
    if (!currentAdminQBankId) return;
    if (!confirm("Delete this question permanently?")) return;
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({
          action: "delete_multiple_qbank_questions",
          qbankId: currentAdminQBankId,
          questionIds: [id]
        })
      });
      window.adminManageQBank(currentAdminQBankId, document.getElementById("admin-qbank-manage-title").textContent.replace("Questions in ", ""));
      if (document.getElementById("admin-panel-reports").style.display !== "none") {
         loadAdminReports();
      }
    } catch(e) {
      alert("Failed: " + e.message);
    }
  };

  const AI_PROMPT_GUIDE_TEXT = `You are an expert medical professor creating high-yield Multiple Choice Questions (MCQs) for a medical QBank.

Generate [NUMBER] clinical questions about [EDUCATIONAL OBJECTIVE / ORGAN SYSTEM / CLINICAL SPECIALTY / SUB-TOPIC].
You MUST format your response EXACTLY following this strict text structure. Do not use markdown tables or JSON. Use plain text exactly as shown below.

STRICT FORMAT RULES:
1. Start each educational objective with: \`  -> Objective: [Educational objective]\`
2. Start each organ system inside that objective with: \`  -> Organ System: [Organ system]\`
3. Start each clinical specialty inside that organ system with: \`  -> Clinical Specialty: [Clinical specialty]\`
4. Start each sub-topic/disease inside that clinical specialty with: \`  -> Sub-topic / Disease: [Sub-topic or disease]\`
5. Objective, Organ System, Clinical Specialty, and Sub-topic / Disease are ALL mandatory for every question.
6. Start each question with: \`Question [Number] [Code: random_5_chars] (Année: [Year]):\`
7. Write the question text on the next line.
8. List options A to E.
9. For the correct option(s), append exactly \` ✅ (CORRECT)\` immediately after the option text.
10. For every option (both correct and incorrect), append an explanation arrow exactly formatted as: \` -> Note: [Explanation for this specific option]\`
11. Add a general explanation at the end starting exactly with: \`Explication générale: [Overall explanation and clinical pearls]\`
12. Add a separator exactly as: \`--------------------------------------------------\`

EXAMPLE OF THE EXACT REQUIRED FORMAT:

  -> Objective: Understand the diagnosis and emergency management of acute coronary syndromes
  -> Organ System: Cardiovascular
  -> Clinical Specialty: Cardiology
  -> Sub-topic / Disease: STEMI
Question 1 [Code: a1b2c] (Année: 2024):
A 60-year-old man presents with sudden chest pain. Which diagnosis is most likely?
  A. Pericarditis -> Note: Pericarditic pain is usually pleuritic and relieved by leaning forward.
  B. Acute coronary syndrome ✅ (CORRECT) -> Note: Constricting retrosternal pain radiating to the left arm is typical.
  C. Aortic dissection -> Note: Consider migrating pain and unequal blood pressures.
  D. Pulmonary embolism -> Note: Pleuritic pain and risk factors would be more prominent.
  E. Pneumothorax -> Note: Reduced breath sounds and hyperresonance would be expected.
Explication générale: Key lesson: Always consider ACS first for constricting chest pain. Common trap: Waiting for troponin before obtaining an ECG.

--------------------------------------------------`;

  const JSON_IMPORT_GUIDE_TEXT = `You are an expert medical professor creating high-yield Multiple Choice Questions (MCQs) for a medical QBank.

Generate [NUMBER] clinical questions about [EDUCATIONAL OBJECTIVE / ORGAN SYSTEM / CLINICAL SPECIALTY / SUB-TOPIC].
Return ONLY valid JSON. Do not use markdown fences, comments, or text outside the JSON.

Use exactly this structure:

{
  "questions": [
    {
      "questionText": "A 60-year-old man presents with sudden chest pain. Which diagnosis is most likely?",
      "options": [
        { "text": "Pericarditis", "correct": false, "explanation": "The pain is usually pleuritic and relieved by leaning forward." },
        { "text": "Acute coronary syndrome", "correct": true, "explanation": "Constricting chest pain radiating to the left arm is typical." },
        { "text": "Aortic dissection", "correct": false, "explanation": "Look for tearing pain and unequal blood pressures." },
        { "text": "Pulmonary embolism", "correct": false, "explanation": "Pleuritic pain and risk factors would be more prominent." },
        { "text": "Pneumothorax", "correct": false, "explanation": "Reduced breath sounds and hyperresonance would be expected." }
      ],
      "explanation": "Overall explanation and clinical pearls.",
      "objective": "Understand the diagnosis and emergency management of acute coronary syndromes",
      "organSystem": "Cardiovascular",
      "clinicalSpecialty": "Cardiology",
      "subTopic": "STEMI",
      "tags": ["Chest pain", "Troponin"],
      "year": "2024",
      "code": "a1b2c"
    }
  ]
}

RULES:
1. Every question MUST include questionText, options, objective, organSystem, clinicalSpecialty, subTopic, and tags.
2. Objective → Organ System → Clinical Specialty → Sub-topic / Disease is the required hierarchy. A question cannot be imported without all four.
3. options must contain 2-6 choices. Use { "text", "correct", "explanation" } objects as shown. Mark every correct option with "correct": true.
4. String options plus a zero-based "correctIndices" array are also accepted.
5. subTopic is the Sub-topic / Disease inside the Clinical Specialty. It becomes the leaf browsing location automatically.
6. tags must be 1-6 free-form topic labels. Do not put years in tags or paths.
7. Keep objective, organSystem, clinicalSpecialty, and subTopic names consistent across the whole file.
8. year and code are optional. Do not invent a code if you are unsure.
9. explanation is the overall explanation. Each option explanation is shown beside that option.
10. Do not include duplicate questions. Do not use markdown inside the JSON.
11. Keep each JSON file to 2,000 questions or fewer.

The top-level value may be the "questions" object shown above or a plain JSON array.`;

  // --- Module guides: Objective > Subject/System > Topic -------------------
  // Picked automatically from the chosen bank's type. Conversion prompts
  // reformat an existing question list into the exact import format.
  const AI_PROMPT_GUIDE_ACADEMIC = `You are an expert medical professor creating high-yield Multiple Choice Questions (MCQs) for a medical MODULE (academic) question bank.

Generate [NUMBER] questions about [EDUCATIONAL OBJECTIVE / SUBJECT / TOPIC].
You MUST format your response EXACTLY following this strict text structure. Do not use markdown tables or JSON. Use plain text exactly as shown below.

STRICT FORMAT RULES:
1. Start each educational objective with: \`  -> Objective: [Educational objective, e.g. "Physiology of the Cardiovascular System"]\`
2. Start each subject inside that objective with: \`  -> Subject: [Subject, e.g. Physiology or Anatomy]\`
3. Start each topic inside that subject with: \`  -> Topic: [Specific topic, e.g. Cardiac Cycle or Frank-Starling Law]\`
4. Objective, Subject, and Topic are ALL mandatory for every question. NEVER use Organ System / Clinical Specialty / Sub-topic headers in this module.
5. Start each question with: \`Question [Number] [Code: random_5_chars] (Année: [Year]):\`
6. Write the question text on the next line.
7. List options A to E.
8. For the correct option(s), append exactly \` ✅ (CORRECT)\` immediately after the option text.
9. For every option (both correct and incorrect), append an explanation arrow exactly formatted as: \` -> Note: [Explanation for this specific option]\`
10. Add a general explanation at the end starting exactly with: \`Explication générale: [Overall explanation and teaching pearls]\`
11. Add a separator exactly as: \`--------------------------------------------------\`

EXAMPLE OF THE EXACT REQUIRED FORMAT:

  -> Objective: Cardiovascular physiology
  -> Subject: Physiology
  -> Topic: Cardiac cycle
Question 1 [Code: a1b2c] (Année: 2024):
During isovolumetric contraction, which statement is true?
  A. All valves are closed, pressure rises, volume constant -> Note: Ventricular pressure rises while both valves remain shut.
  B. Ejection into the aorta ✅ (CORRECT) -> Note: Ejection starts after the aortic valve opens, which happens after pressure rises past aortic pressure.
  C. Atrial systole occurs -> Note: Atrial systole precedes ventricular contraction.
  D. Rapid filling of the ventricle -> Note: Rapid filling happens after valve opening in diastole.
  E. Coronary flow is maximal -> Note: Coronary filling peaks in diastole.
Explication générale: Key lesson: Isovolumetric contraction = rising pressure, constant volume, all valves closed. Common trap: confusing it with ejection.

--------------------------------------------------`;

  const AI_PROMPT_GUIDE_CLINICAL = `You are an expert medical professor creating high-yield Multiple Choice Questions (MCQs) for a medical MODULE (clinical) question bank.

Generate [NUMBER] questions about [EDUCATIONAL OBJECTIVE, e.g. Pediatrics / SYSTEM, e.g. General Peds / TOPIC, e.g. Hypothyroidism].
You MUST format your response EXACTLY following this strict text structure. Do not use markdown tables or JSON. Use plain text exactly as shown below.

STRICT FORMAT RULES:
1. Start each educational objective with: \`  -> Objective: [Educational objective, e.g. Pediatrics]\`
2. Start each system inside that objective with: \`  -> System: [System, e.g. General Peds]\`
3. Start each topic inside that system with: \`  -> Topic: [Specific disease/topic, e.g. Hypothyroidism]\`
4. Objective, System, and Topic are ALL mandatory for every question. NEVER use Organ System / Clinical Specialty / Sub-topic headers in this module.
5. Start each question with: \`Question [Number] [Code: random_5_chars] (Année: [Year]):\`
6. Write the question text on the next line (clinical vignette + lead-in question).
7. List options A to E.
8. For the correct option(s), append exactly \` ✅ (CORRECT)\` immediately after the option text.
9. For every option (both correct and incorrect), append an explanation arrow exactly formatted as: \` -> Note: [Explanation for this specific option]\`
10. Add a general explanation at the end starting exactly with: \`Explication générale: [Overall explanation and teaching pearls]\`
11. Add a separator exactly as: \`--------------------------------------------------\`

EXAMPLE OF THE EXACT REQUIRED FORMAT:

  -> Objective: Pediatrics
  -> System: General Peds
  -> Topic: Hypothyroidism
Question 1 [Code: a1b2c] (Année: 2024):
A 3-month-old infant has prolonged jaundice, poor feeding, and large fontanelle. TSH is high and free T4 is low. What is the most likely diagnosis?
  A. Transient hypothyroxinemia -> Note: Thyroid tests normalise without treatment; here TSH is high with low T4.
  B. Congenital hypothyroidism ✅ (CORRECT) -> Note: High TSH + low T4 with prolonged jaundice and large fontanelle is classic untreated congenital hypothyroidism.
  C. Hypopituitarism -> Note: TSH would be low or inappropriately normal.
  D. Thyroid dyshormonogenesis only -> Note: That is a cause of congenital hypothyroidism, not the clinical syndrome itself.
  E. Maternal hypothyroidism effect -> Note: Maternal hormone does not sustain infant hypothyroidism at 3 months.
Explication générale: Key lesson: Untreated congenital hypothyroidism presents with prolonged neonatal jaundice, large fontanelle, and high TSH/low Free T4. Common trap: missing the screening need — levothyroxine must start early.

--------------------------------------------------`;

  const JSON_IMPORT_GUIDE_ACADEMIC = `You are an expert medical professor creating high-yield Multiple Choice Questions (MCQs) for a medical MODULE (academic) question bank.

Generate [NUMBER] questions. Return ONLY valid JSON. Do not use markdown fences, comments, or text outside the JSON.

Use exactly this structure. Every question needs objective, subject, and topic (Objective > Subject > Topic):

{
  "questions": [
    {
      "questionText": "During isovolumetric contraction, which statement is true?",
      "options": [
        { "text": "All valves are closed, pressure rises, volume constant", "correct": false, "explanation": "..." },
        { "text": "Ejection into the aorta", "correct": true, "explanation": "..." }
      ],
      "explanation": "Overall explanation and teaching pearls.",
      "objective": "Cardiovascular physiology",
      "subject": "Physiology",
      "topic": "Cardiac cycle",
      "tags": ["Cardiac cycle"],
      "year": "2024",
      "code": "a1b2c"
    }
  ]
}

RULES:
1. Every question MUST include questionText, options, objective, subject, topic, and tags. NEVER use "system", "organSystem", "clinicalSpecialty", or "subTopic" — this is an academic module (Objective > Subject > Topic).
2. Objective > Subject > Topic is the required hierarchy. A question cannot be imported without all three.
3. options must contain 2-6 choices with { "text", "correct", "explanation" } objects. Mark every correct option with "correct": true.
4. Keep objective, subject, and topic names consistent across the whole file.
5. tags must be 1-6 free-form topic labels. Do not put years in tags or paths.
6. year and code are optional. Do not invent a code if you are unsure.
7. explanation is the overall explanation. Each option explanation is shown beside that option.
8. Do not include duplicate questions. Do not use markdown inside the JSON.
9. Keep each JSON file to 2,000 questions or fewer.
10. The top-level value may be the "questions" object shown above or a plain JSON array.`;

  const JSON_IMPORT_GUIDE_CLINICAL = `You are an expert medical professor creating high-yield Multiple Choice Questions (MCQs) for a medical MODULE (clinical) question bank.

Generate [NUMBER] questions. Return ONLY valid JSON. Do not use markdown fences, comments, or text outside the JSON.

Use exactly this structure. Every question needs objective, system, and topic (Objective > System > Topic):

{
  "questions": [
    {
      "questionText": "A 3-month-old infant has prolonged jaundice, poor feeding, and large fontanelle. TSH is high and free T4 is low. What is the most likely diagnosis?",
      "options": [
        { "text": "Hypopituitarism", "correct": false, "explanation": "TSH would be low or inappropriately normal." },
        { "text": "Congenital hypothyroidism", "correct": true, "explanation": "High TSH + low T4 with prolonged jaundice and large fontanelle is classic untreated congenital hypothyroidism." }
      ],
      "explanation": "Untreated congenital hypothyroidism = prolonged jaundice, large fontanelle, high TSH.",
      "objective": "Pediatrics",
      "system": "General Peds",
      "topic": "Hypothyroidism",
      "tags": ["Hypothyroidism"],
      "year": "2024",
      "code": "a1b2c"
    }
  ]
}

RULES:
1. Every question MUST include questionText, options, objective, system, topic, and tags. NEVER use "subject", "organSystem", "clinicalSpecialty", or "subTopic" — this is a clinical module (Objective > System > Topic).
2. Objective > System > Topic is the required hierarchy. A question cannot be imported without all three.
3. options must contain 2-6 choices with { "text", "correct", "explanation" } objects. Mark every correct option with "correct": true.
4. Keep objective, system, and topic names consistent across the whole file.
5. tags must be 1-6 free-form topic labels. Do not put years in tags or paths.
6. year and code are optional. Do not invent a code if you are unsure.
7. explanation is the overall explanation. Each option explanation is shown beside that option.
8. Do not include duplicate questions. Do not use markdown inside the JSON.
9. Keep each JSON file to 2,000 questions or fewer.
10. The top-level value may be the "questions" object shown above or a plain JSON array.`;

  // Conversion prompt: reformat an EXISTING question list into the import
  // format. Picked by bank type, same as the generation guides above.
  function reformatGuideText(kind, bankType) {
    const middle = bankType === "module_clinical"
      ? "System (e.g. General Peds)"
      : bankType === "module_academic"
        ? "Subject (e.g. Physiology)"
        : "Organ System";
    const leaf = bankType === "license_exam" ? "Sub-topic / Disease" : "Topic";
    const headers = bankType === "license_exam"
      ? "  -> Objective: [...] then  -> Organ System: [...] then  -> Clinical Specialty: [...] then  -> Sub-topic / Disease: [...]"
      : bankType === "module_clinical"
        ? "  -> Objective: [e.g. Pediatrics] then  -> System: [e.g. General Peds] then  -> Topic: [e.g. Hypothyroidism]"
        : "  -> Objective: [...] then  -> Subject: [e.g. Physiology] then  -> Topic: [...]";
    const jsonFields = bankType === "license_exam"
      ? '"objective", "organSystem", "clinicalSpecialty", "subTopic"'
      : bankType === "module_clinical"
        ? '"objective", "system", "topic"'
        : '"objective", "subject", "topic"';
    if (kind === "json") {
      return `You are a medical data formatter. I will paste an EXISTING list of questions. Do NOT write new questions, do NOT paraphrase, do NOT drop any question. Reformat EVERY question into valid JSON for a question-bank importer.

Return ONLY valid JSON with this exact structure:
{ "questions": [ { "questionText": "...", "options": [ { "text": "...", "correct": true|false, "explanation": "..." } ], "explanation": "...", ${jsonFields}, "tags": ["..."], "year": "...", "code": "..." } ] }

RULES:
1. Keep EVERY question, in the same order. Keep the original language.
2. Classify each question: ${middle} is the middle level, ${leaf} is the leaf level. Never invent Clinical Specialty / Sub-topic fields for modules, and never drop any of ${jsonFields} for license exams.
3. "options" must contain 2-6 choices; mark correct ones with "correct": true.
4. If the source has NO correct answer marked, mark the single best answer true.
5. Keep each option's explanation if given; otherwise leave "".
6. "explanation" is the overall explanation from the source; "" if missing.
7. "tags": 1-6 short labels. "year"/"code" optional — leave them out if unsure. Never invent codes.
8. No markdown fences, no commentary, no text outside the JSON. Max 2,000 questions per file.`;
    }
    return `You are a medical data formatter. I will paste an EXISTING list of questions. Do NOT write new questions, do NOT paraphrase, do NOT drop any question. Reformat EVERY question into this EXACT plain-text format:

${headers}
Question [Number] [Code: random_5_chars] (Année: [Year]):
[Full question text on the next line]
  A. [Option] -> Note: [Why right/wrong]
  B. [Option] ✅ (CORRECT) -> Note: [Why right/wrong]
  ... options C to E (or fewer if the source has fewer) ...
Explication générale: [Overall explanation from the source]

--------------------------------------------------

RULES:
1. Keep EVERY question, in the same order. Keep the original language.
2. Middle level is ${middle}; leaf level is ${leaf}. Repeat the headers before each group of questions that shares them, and never mix in the other bank type's headers.
3. Append exactly " ✅ (CORRECT)" after the correct option text; append "-> Note: ..." after EVERY option.
4. If the source has no marked correct answer, mark the single best answer.
5. Explication générale must be the source's overall explanation; write "Key lesson: ..." only if the source has none.
6. Use plain text only — no markdown tables, no JSON, no commentary outside the format.`;
  }

  function importGuideText(format, bankType) {
    if (bankType === "module_academic") return format === "json" ? JSON_IMPORT_GUIDE_ACADEMIC : AI_PROMPT_GUIDE_ACADEMIC;
    if (bankType === "module_clinical") return format === "json" ? JSON_IMPORT_GUIDE_CLINICAL : AI_PROMPT_GUIDE_CLINICAL;
    return format === "json" ? JSON_IMPORT_GUIDE_TEXT : AI_PROMPT_GUIDE_TEXT;
  }

  // Multi-File Sequential Batch Import State & Helper Functions
  let activeBatchFilesQueue = [];
  let isBatchImportingRunning = false;

  function renderBatchImportQueue(prefix) {
    const queueList = document.getElementById(`${prefix}-queue-list`);
    const countBadge = document.getElementById(`${prefix}-queue-count`);
    if (!queueList) return;

    if (countBadge) countBadge.textContent = `${activeBatchFilesQueue.length} file(s) in queue`;

    if (activeBatchFilesQueue.length === 0) {
      queueList.innerHTML = `<div style="text-align:center; padding:15px; color:var(--text-muted); font-size:0.85rem; background:rgba(0,0,0,0.15); border-radius:6px; border:1px dashed rgba(255,255,255,0.1);">No files added to queue yet. Click "Choose Files" above to select one or multiple .json or .txt files.</div>`;
      return;
    }

    queueList.innerHTML = activeBatchFilesQueue.map((item, idx) => {
      let statusBadge = `<span style="font-size:0.75rem; padding:2px 8px; border-radius:12px; background:rgba(255,255,255,0.1); color:var(--text-secondary);">Pending</span>`;
      if (item.status === 'importing') {
        statusBadge = `<span style="font-size:0.75rem; padding:2px 8px; border-radius:12px; background:rgba(6,182,212,0.2); color:#22d3ee; font-weight:bold;">Importing...</span>`;
      } else if (item.status === 'done') {
        statusBadge = `<span style="font-size:0.75rem; padding:2px 8px; border-radius:12px; background:rgba(34,197,94,0.2); color:#4ade80; font-weight:bold;">✅ Done (${item.imported} imported${item.duplicatesSkipped > 0 ? ', ' + item.duplicatesSkipped + ' dupes skipped' : ''})</span>`;
      } else if (item.status === 'error') {
        statusBadge = `<span style="font-size:0.75rem; padding:2px 8px; border-radius:12px; background:rgba(244,63,94,0.2); color:#f43f5e; font-weight:bold;">❌ Error: ${escapeHtml(item.errorMsg)}</span>`;
      }

      const fileSizeKb = item.file && item.file.size ? Math.round(item.file.size / 1024) : 0;
      const sizeStr = fileSizeKb > 1024 ? (fileSizeKb / 1024).toFixed(1) + ' MB' : fileSizeKb + ' KB';

      return `
        <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; padding:10px 12px; background:rgba(0,0,0,0.2); border:1px solid rgba(255,255,255,0.06); border-radius:8px; margin-bottom:8px;">
          <div style="flex:1; min-width:200px;">
            <div style="font-size:0.85rem; font-weight:600; color:var(--text-primary); display:flex; align-items:center; gap:6px;">
              📄 ${escapeHtml(item.file ? item.file.name : 'Raw Text')} <span style="font-size:0.75rem; color:var(--text-muted); font-weight:normal;">(${sizeStr})</span>
            </div>
            <div style="margin-top:4px;">${statusBadge}</div>
          </div>

          <div style="display:flex; flex-direction:column; gap:6px; flex:1; max-width:360px;">
            <input type="text" class="login-input batch-file-objective-input" data-idx="${idx}" value="${escapeHtml(item.objective || '')}" placeholder="Fallback educational objective..." style="font-size:0.78rem; padding:4px 8px;" ${isBatchImportingRunning ? 'disabled' : ''}>
            <input type="text" class="login-input batch-file-subcat-input" data-idx="${idx}" value="${escapeHtml(item.subcategory)}" placeholder="${(window.__adminBatchBankType === "module_clinical" ? "Fallback system..." : window.__adminBatchBankType === "module_academic" ? "Fallback subject..." : "Fallback organ system...")}" style="font-size:0.78rem; padding:4px 8px;" ${isBatchImportingRunning ? 'disabled' : ''}>
          </div>

          <div>
            ${!isBatchImportingRunning ? `<button class="btn-dark-pill" style="font-size:0.75rem; color:var(--danger); padding:4px 8px;" onclick="window.adminRemoveBatchFile(${idx}, '${prefix}')">Remove</button>` : ''}
          </div>
        </div>
      `;
    }).join('');

    queueList.querySelectorAll('.batch-file-subcat-input').forEach(inp => {
      inp.addEventListener('input', function(e) {
        const idx = parseInt(e.target.getAttribute('data-idx'));
        if (activeBatchFilesQueue[idx]) activeBatchFilesQueue[idx].subcategory = e.target.value;
      });
    });
    queueList.querySelectorAll('.batch-file-objective-input').forEach(inp => {
      inp.addEventListener('input', function(e) {
        const idx = parseInt(e.target.getAttribute('data-idx'));
        if (activeBatchFilesQueue[idx]) activeBatchFilesQueue[idx].objective = e.target.value;
      });
    });
  }

  window.adminRemoveBatchFile = function(idx, prefix) {
    if (isBatchImportingRunning) return;
    activeBatchFilesQueue.splice(idx, 1);
    renderBatchImportQueue(prefix);
  };

  window.adminApplyGlobalSubcategory = function(prefix) {
    const globalInput = document.getElementById(`${prefix}-global-subcat-input`);
    if (!globalInput) return;
    const val = globalInput.value.trim();
    if (!val) return alert("Enter an organ system to apply to all files in queue.");

    activeBatchFilesQueue.forEach(item => {
      item.subcategory = val;
    });
    renderBatchImportQueue(prefix);
  };

  window.adminApplyGlobalObjective = function(prefix) {
    const globalInput = document.getElementById(`${prefix}-global-objective-input`);
    if (!globalInput) return;
    const val = globalInput.value.trim();
    if (!val) return alert("Enter an educational objective to apply to all files in queue.");

    activeBatchFilesQueue.forEach(item => {
      item.objective = val;
    });
    renderBatchImportQueue(prefix);
  };

  window.adminClearBatchQueue = function(prefix) {
    if (isBatchImportingRunning) return;
    activeBatchFilesQueue = [];
    renderBatchImportQueue(prefix);
  };

  window.adminStartSequentialBatchImport = async function(qbankId, prefix, onSuccessCallback) {
    const textPastedInput = document.getElementById(`${prefix}-text`);
    const textPasted = textPastedInput ? textPastedInput.value.trim() : "";
    const fileSubcatGlobalInput = document.getElementById(`${prefix}-subcategory`);
    const fileSubcatGlobal = fileSubcatGlobalInput ? fileSubcatGlobalInput.value.trim() : "";
    const objectiveGlobalInput = document.getElementById(`${prefix}-objective`);
    const objectiveGlobal = objectiveGlobalInput ? objectiveGlobalInput.value.trim() : "";

    if (activeBatchFilesQueue.length === 0 && textPasted) {
      activeBatchFilesQueue.push({
        id: 'pasted-' + Date.now(),
        file: { name: 'Pasted Raw Text', size: textPasted.length },
        rawText: textPasted,
        subcategory: fileSubcatGlobal || 'Uncategorized',
        objective: objectiveGlobal || '',
        status: 'pending',
        imported: 0,
        duplicatesSkipped: 0,
        totalFound: 0,
        errorMsg: ''
      });
    }

    if (activeBatchFilesQueue.length === 0) {
      return alert("Please select one or multiple .json or .txt files, or paste formatted questions first.");
    }

    if (isBatchImportingRunning) return;
    isBatchImportingRunning = true;

    const btn = document.getElementById(`${prefix}-btn`);
    const oldBtnText = btn ? btn.textContent : "Import Questions";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Processing Queue...";
    }

    const progressContainer = document.getElementById(`${prefix}-progress-container`);
    const progressBar = document.getElementById(`${prefix}-progress-bar`);
    const progressStatus = document.getElementById(`${prefix}-progress-status`);

    if (progressContainer) progressContainer.style.display = 'block';

    let totalImportedAll = 0;
    let totalFoundAll = 0;
    let totalDuplicatesAll = 0;
    let totalInvalidAll = 0;
    let failedCount = 0;
    const untaggedQuestionIds = [];
    const preTaggedQuestionIds = [];

    const totalFiles = activeBatchFilesQueue.length;

    for (let i = 0; i < totalFiles; i++) {
      const item = activeBatchFilesQueue[i];
      item.status = 'importing';
      renderBatchImportQueue(prefix);

      const percent = Math.round(((i) / totalFiles) * 100);
      if (progressBar) progressBar.style.width = `${percent}%`;
      if (progressStatus) progressStatus.textContent = `Importing file ${i + 1} of ${totalFiles}: ${item.file.name}...`;

      try {
        let fileContent = item.rawText;
        if (!fileContent && item.file) {
          fileContent = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = e => resolve(e.target.result);
            reader.onerror = e => reject(new Error("Failed to read file " + item.file.name));
            reader.readAsText(item.file);
          });
        }

        const res = await api("/api/admin", {
          method: "POST",
          body: JSON.stringify({
            action: "batch_import_qbank_txt",
            qbankId,
            bankType: window.__adminBatchBankType || "",
            rawText: fileContent,
            fileSubcategory: item.subcategory ? item.subcategory.trim() : "",
            fileObjective: item.objective ? item.objective.trim() : "",
            skipDuplicates: true
          })
        });

        item.status = 'done';
        item.imported = res.imported || 0;
        item.duplicatesSkipped = res.duplicatesSkipped || 0;
        item.totalFound = res.totalFound || 0;

        totalImportedAll += item.imported;
        totalFoundAll += item.totalFound;
        totalDuplicatesAll += item.duplicatesSkipped;
        totalInvalidAll += res.invalidSkipped || 0;
        const incomingIds = Array.isArray(res.untaggedQuestionIds)
          ? res.untaggedQuestionIds
          : (Array.isArray(res.questionIds) ? res.questionIds : []);
        untaggedQuestionIds.push(...incomingIds);
        if (Array.isArray(res.preTaggedQuestionIds)) preTaggedQuestionIds.push(...res.preTaggedQuestionIds);
      } catch (e) {
        item.status = 'error';
        item.errorMsg = e.message || "Upload failed";
        failedCount++;
      }

      renderBatchImportQueue(prefix);
    }

    if (progressBar) progressBar.style.width = '100%';

    const uniqueUntaggedIds = Array.from(new Set(untaggedQuestionIds));
    const uniquePreTaggedIds = Array.from(new Set(preTaggedQuestionIds));
    let tagResult = null;
    let didPublish = false;
    let publishError = "";

    if (uniqueUntaggedIds.length && typeof window.adminTagImportedQuestionIds === "function") {
      if (progressStatus) progressStatus.innerHTML = `<span style="color:#22d3ee; font-weight:bold;">Tagging ${uniqueUntaggedIds.length} untagged question(s) with AI (20 per batch)…</span>`;
      tagResult = await window.adminTagImportedQuestionIds(qbankId, uniqueUntaggedIds, (done, total, tagged) => {
        if (progressStatus) progressStatus.innerHTML = `<span style="color:#22d3ee; font-weight:bold;">Tagging imported questions · ${done}/${total} processed · ${tagged} tagged</span>`;
      });
      didPublish = !!(tagResult && tagResult.published);
      if (tagResult && tagResult.publishError) publishError = tagResult.publishError;
    }

    if (uniquePreTaggedIds.length && !didPublish && typeof adminFetchQBankTaxonomy === "function" && typeof adminPublishQBankAfterTagging === "function") {
      try {
        const tax = await adminFetchQBankTaxonomy(qbankId);
        if (tax && tax.chunked) {
          if (progressStatus) progressStatus.innerHTML = `<span style="color:#22d3ee; font-weight:bold;">Publishing chunks for ${uniquePreTaggedIds.length} structured question(s)…</span>`;
          await adminPublishQBankAfterTagging(qbankId);
          didPublish = true;
        }
      } catch (publishErr) {
        publishError = publishErr.message || "Chunk publish failed";
      }
    }

    if (progressStatus) {
      const bits = [`${totalImportedAll} imported`];
      if (uniquePreTaggedIds.length) bits.push(`${uniquePreTaggedIds.length} structured from import`);
      if (tagResult && tagResult.tagged) bits.push(`${tagResult.tagged} AI-tagged`);
      if (didPublish) bits.push("chunks published");
      if (publishError) bits.push(`publish failed: ${escapeHtml(publishError)}`);
      if (totalInvalidAll) bits.push(`${totalInvalidAll} invalid JSON item(s) skipped`);
      if (totalDuplicatesAll) bits.push(`${totalDuplicatesAll} duplicates skipped`);
      if (failedCount) bits.push(`${failedCount} file(s) failed`);
      if (tagResult && tagResult.error) bits.push(`AI tagging failed: ${escapeHtml(tagResult.error)}`);
      const statusColor = failedCount || (tagResult && tagResult.error) ? '#f59e0b' : '#4ade80';
      progressStatus.innerHTML = `<span style="color:${statusColor}; font-weight:bold;">Import complete · ${bits.join(" · ")}.</span>`;
    }

    isBatchImportingRunning = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = oldBtnText;
    }

    if (onSuccessCallback) {
      onSuccessCallback();
    }
  };

  function createBatchImportFormHTML(prefix, qbankId, isModal) {
    const bt = window.__adminBatchBankType || "";
    const fmt = bt === "module_clinical" ? "Objective → System → Topic" : bt === "module_academic" ? "Objective → Subject → Topic" : "Objective → Organ System → Clinical Specialty → Sub-topic / Disease";
    return `
      <div style="font-size:0.85rem; color:var(--text-secondary); margin-bottom:12px;">
        Upload <code>.json</code> files, multiple <code>.txt</code> files, or paste either format. This bank imports as <b>${fmt}</b>.
        <button class="btn-dark-pill" style="font-size:0.7rem; padding:2px 8px; margin-left:8px; color:var(--accent-cyan);" onclick="window.adminShowImportGuide('${prefix}', 'json')">JSON Guide</button>
        <button class="btn-dark-pill" style="font-size:0.7rem; padding:2px 8px; margin-left:4px; color:var(--accent-cyan);" onclick="window.adminShowImportGuide('${prefix}', 'txt')">TXT Guide</button>
        <button class="btn-dark-pill" style="font-size:0.7rem; padding:2px 8px; margin-left:4px; color:#a78bfa;" onclick="window.adminShowImportGuide('${prefix}', 'reformat-txt')">Reformat my questions (TXT)</button>
        <button class="btn-dark-pill" style="font-size:0.7rem; padding:2px 8px; margin-left:4px; color:#a78bfa;" onclick="window.adminShowImportGuide('${prefix}', 'reformat-json')">Reformat my questions (JSON)</button>
      </div>

      <div id="${prefix}-ai-prompt-guide-container" style="display:none; padding:12px; background:rgba(6,182,212,0.1); border:1px solid rgba(6,182,212,0.2); border-radius:8px; margin-bottom:15px;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <strong id="${prefix}-guide-title" style="color:var(--text-primary); font-size:0.9rem;">JSON import format</strong>
          <button class="btn-action primary" style="font-size:0.75rem; padding:4px 10px;" onclick="window.adminCopyImportGuide('${prefix}')">Copy to Clipboard</button>
        </div>
        <textarea id="${prefix}-guide-text" readonly style="width:100%; height:180px; background:rgba(0,0,0,0.2); border:1px solid rgba(255,255,255,0.1); border-radius:6px; color:var(--text-primary); font-family:monospace; font-size:0.8rem; padding:8px; resize:vertical;"></textarea>
      </div>

      <!-- File Select Dropzone & Input -->
      <div style="padding:15px; background:rgba(255,255,255,0.02); border:2px dashed rgba(255,255,255,0.15); border-radius:10px; margin-bottom:14px; text-align:center;">
        <input type="file" id="${prefix}-file-input" accept=".txt,.json,application/json,text/plain" multiple style="display:none;">
        <div style="font-size:0.9rem; color:var(--text-primary); font-weight:600; margin-bottom:6px;">Select one or multiple .json or .txt files</div>
        <div style="font-size:0.8rem; color:var(--text-secondary); margin-bottom:12px;">Choose multiple files (e.g. Cardiologie.json, Pneumologie.txt) to queue them up.</div>
        <button class="btn-action primary" type="button" style="font-size:0.85rem; padding:8px 16px;" onclick="document.getElementById('${prefix}-file-input').click()">📁 Select JSON / TXT Files...</button>
      </div>

      <!-- File Queue Area -->
      <div style="margin-bottom:16px; background:rgba(255,255,255,0.02); border:1px solid rgba(255,255,255,0.08); border-radius:10px; padding:12px;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; flex-wrap:wrap; gap:8px;">
          <div style="font-size:0.85rem; font-weight:700; color:var(--text-primary); display:flex; align-items:center; gap:8px;">
            <span>Queue</span>
            <span id="${prefix}-queue-count" style="font-size:0.75rem; background:rgba(6,182,212,0.2); color:#22d3ee; padding:2px 8px; border-radius:10px;">0 file(s) in queue</span>
          </div>

          <div style="display:flex; gap:6px; align-items:center;">
            <input type="text" id="${prefix}-global-objective-input" class="login-input" placeholder="Bulk educational objective..." style="font-size:0.75rem; padding:4px 8px; width:180px;">
            <button class="btn-dark-pill" style="font-size:0.75rem; padding:4px 8px; color:var(--accent-cyan);" onclick="window.adminApplyGlobalObjective('${prefix}')">Apply Objective</button>
            <input type="text" id="${prefix}-global-subcat-input" class="login-input" placeholder="${bt === "module_clinical" ? "Bulk system..." : bt === "module_academic" ? "Bulk subject..." : "Bulk organ system..."}" style="font-size:0.75rem; padding:4px 8px; width:150px;">
            <button class="btn-dark-pill" style="font-size:0.75rem; padding:4px 8px; color:var(--accent-cyan);" onclick="window.adminApplyGlobalSubcategory('${prefix}')">Apply ${bt === "module_clinical" ? "System" : bt === "module_academic" ? "Subject" : "Organ System"}</button>
            <button class="btn-dark-pill" style="font-size:0.75rem; padding:4px 8px; color:var(--text-muted);" onclick="window.adminClearBatchQueue('${prefix}')">Clear Queue</button>
          </div>
        </div>

        <div id="${prefix}-queue-list" style="max-height: 350px; overflow-y: auto; padding-right: 4px;"></div>
      </div>

      <!-- Optional Raw Text Area -->
      <details style="margin-bottom:14px;">
        <summary style="font-size:0.8rem; color:var(--text-secondary); cursor:pointer; padding:6px 0; font-weight:600;">Or Paste TXT or JSON Directly</summary>
        <div style="margin-top:8px;">
          <textarea id="${prefix}-text" class="login-input" rows="6" placeholder="Paste formatted TXT or JSON here..." style="font-family:monospace; font-size:0.85rem; margin-bottom:8px;"></textarea>
          <div style="display:flex; align-items:center; gap:8px; margin-bottom:6px;">
            <label style="font-size:0.8rem; color:var(--text-secondary); white-space:nowrap;">Fallback educational objective:</label>
            <input type="text" id="${prefix}-objective" class="login-input" placeholder="e.g. Understand ACS diagnosis and management" style="flex:1; font-size:0.8rem; padding:4px 8px;">
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            <label style="font-size:0.8rem; color:var(--text-secondary); white-space:nowrap;">Fallback ${bt === "module_clinical" ? "system" : bt === "module_academic" ? "subject" : "organ system"}:</label>
            <input type="text" id="${prefix}-subcategory" class="login-input" placeholder="${bt === "module_clinical" ? "e.g. General Peds" : bt === "module_academic" ? "e.g. Physiology" : "e.g. Cardiovascular"}" style="flex:1; font-size:0.8rem; padding:4px 8px;">
          </div>
        </div>
      </details>

      <!-- Progress Indicator -->
      <div id="${prefix}-progress-container" style="display:none; margin-bottom:14px; padding:12px; background:rgba(0,0,0,0.3); border-radius:8px; border:1px solid rgba(255,255,255,0.08);">
        <div id="${prefix}-progress-status" style="font-size:0.85rem; color:var(--text-primary); margin-bottom:8px;">Starting import...</div>
        <div style="width:100%; height:8px; background:rgba(255,255,255,0.1); border-radius:4px; overflow:hidden;">
          <div id="${prefix}-progress-bar" style="width:0%; height:100%; background:linear-gradient(90deg, #06b6d4 0%, #3b82f6 100%); transition:width 0.3s ease;"></div>
        </div>
      </div>

      <button id="${prefix}-btn" class="btn-action primary" style="width:100%; font-weight:bold; padding:10px 16px;" onclick="window.adminStartSequentialBatchImport('${qbankId}', '${prefix}', ${isModal ? 'function(){ loadAdminQBank(); }' : 'function(){ window.adminManageQBank(\'' + qbankId + '\', document.getElementById(\'admin-qbank-manage-title\').textContent.replace(\'Questions in \', \'\')); }'})">Import All Files (Sequential)</button>
    `;
  }

  function setupBatchImportEvents(prefix) {
    activeBatchFilesQueue = [];
    renderBatchImportQueue(prefix);

    const fileInp = document.getElementById(`${prefix}-file-input`);
    if (fileInp) {
      fileInp.addEventListener("change", function(e) {
        const files = Array.from(e.target.files);
        files.forEach(f => {
          const defaultSubcat = f.name.replace(/\.[^/.]+$/, '').trim();
          activeBatchFilesQueue.push({
            id: 'file-' + Date.now() + '-' + Math.random().toString(36).substr(2, 5),
            file: f,
            subcategory: defaultSubcat,
            objective: '',
            status: 'pending',
            imported: 0,
            duplicatesSkipped: 0,
            totalFound: 0,
            errorMsg: ''
          });
        });
        renderBatchImportQueue(prefix);
        e.target.value = "";
      });
    }
  }

  window.adminShowImportGuide = function(prefix, format) {
    const container = document.getElementById(`${prefix}-ai-prompt-guide-container`);
    const title = document.getElementById(`${prefix}-guide-title`);
    const textarea = document.getElementById(`${prefix}-guide-text`);
    if (!container) return;
    const bt = window.__adminBatchBankType || "";
    const isReformat = format === "reformat-txt" || format === "reformat-json";
    const isJson = format === "json" || format === "reformat-json";
    container.style.display = "block";
    container.dataset.format = isJson ? "json" : "txt";
    const bankName = bt === "module_clinical"
      ? "Module · Clinical (objective → system → topic)"
      : bt === "module_academic"
        ? "Module · Academic (objective → subject → topic)"
        : "License Exam (objective → organ system → specialty → sub-topic)";
    if (title) title.textContent = (isReformat ? "Reformat-my-list prompt — " : "") + (isJson ? "JSON" : "TXT") + " format — " + bankName;
    if (textarea) {
      textarea.value = isReformat
        ? reformatGuideText(isJson ? "json" : "txt", bt)
        : importGuideText(isJson ? "json" : "txt", bt);
    }
  };

  window.adminToggleAIPromptGuideForm = function(prefix) {
    const container = document.getElementById(`${prefix}-ai-prompt-guide-container`);
    if (!container) return;
    if (container.style.display === "none") {
      window.adminShowImportGuide(prefix, "txt");
    } else {
      container.style.display = "none";
    }
  };

  window.adminCopyImportGuide = function(prefix) {
    const textarea = document.getElementById(`${prefix}-guide-text`);
    const text = textarea ? textarea.value : "";
    if (!text) return alert("Open a format guide first.");
    navigator.clipboard.writeText(text).then(() => {
      alert("Import guide copied to clipboard!");
    }).catch(() => {
      alert("Failed to copy. Please select the text and copy manually.");
    });
  };

  window.adminOpenBatchImport = async function(qbankId) {
    const area = document.getElementById("admin-batch-import-area");
    if (!area) return;
    try {
      const res = await api("/api/admin?action=list_qbanks", { method: "GET" });
      const bank = (res.qbanks || []).find(b => b.id === qbankId);
      window.__adminBatchBankType = bank ? (bank.bankType || "license_exam") : "license_exam";
    } catch (_) {
      window.__adminBatchBankType = window.__adminBatchBankType || "license_exam";
    }
    area.style.display = "block";
    const prefix = "admin-batch-import";
    area.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
        <h3 style="margin:0; font-size:1.1rem; color:var(--text-primary);">Batch Import Questions (JSON / TXT)</h3>
        <button class="btn-dark-pill" style="font-size:0.75rem;" onclick="document.getElementById('admin-batch-import-area').style.display='none'">Close</button>
      </div>
      ${createBatchImportFormHTML(prefix, qbankId, false)}
    `;
    setupBatchImportEvents(prefix);
  };

  window.adminOpenGlobalBatchImport = async function(qbankId, qbankName) {
    try {
      const res = await api("/api/admin?action=list_qbanks", { method: "GET" });
      const bank = (res.qbanks || []).find(b => b.id === qbankId);
      window.__adminBatchBankType = bank ? (bank.bankType || "license_exam") : "license_exam";
    } catch (_) {
      window.__adminBatchBankType = window.__adminBatchBankType || "license_exam";
    }
    let modal = document.getElementById("admin-global-batch-import-modal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "admin-global-batch-import-modal";
      modal.className = "modal";
      document.body.appendChild(modal);
    }
    
    modal.style.display = "flex";
    const prefix = "admin-global-batch-import";
    modal.innerHTML = `
      <div class="modal-content" style="max-width: 680px;">
        <button class="exam-close-btn" onclick="document.getElementById('admin-global-batch-import-modal').style.display='none'"><i data-lucide="x"></i></button>
        <div class="exam-title" style="margin-bottom: 18px;"><i data-lucide="upload"></i> Batch Import Questions (JSON / TXT): ${escapeHtml(qbankName)}</div>
        ${createBatchImportFormHTML(prefix, qbankId, true)}
        <div style="display:flex; gap:10px; justify-content:flex-end; margin-top: 16px;">
          <button class="btn-dark-pill" type="button" onclick="document.getElementById('admin-global-batch-import-modal').style.display='none'">Close</button>
        </div>
      </div>
    `;

    if (window.lucide) window.lucide.createIcons();
    setupBatchImportEvents(prefix);
  };

  window.adminToggleGlobalAIPromptGuide = function() {
    window.adminToggleAIPromptGuideForm('admin-global-batch-import');
  };

  window.adminToggleAIPromptGuide = function() {
    window.adminToggleAIPromptGuideForm('admin-batch-import');
  };

  window.adminCopyPromptGuide = function() {
    navigator.clipboard.writeText(importGuideText("txt", window.__adminBatchBankType || "")).then(() => {
      alert("AI Prompt Guide copied to clipboard!");
    }).catch(() => {
      alert("Failed to copy. Please select the text and copy manually.");
    });
  };

  async function loadAdminReports() {
    const list = document.getElementById("admin-reports-content");
    if (!list) return;
    list.innerHTML = '<div style="color:var(--text-muted);text-align:center;">Loading reported questions...</div>';
    
    try {
      const res = await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "list_reported_questions" }) });
      const questions = res.questions || [];
      
      if (questions.length === 0) {
        list.innerHTML = '<div style="color:var(--text-muted);text-align:center;">No questions are currently reported!</div>';
      } else {
        list.innerHTML = questions.map(q => {
           let parsedData = {};
           try { parsedData = JSON.parse(q.data); } catch(e){}
           const snippet = escapeHtml(q.questionText).substring(0, 100) + "...";
           
           const reasons = (q.reports || []).map(r => window.formatReportReason(r.reason?.stringValue)).join(" | ");
           
           const codeBadge = parsedData.code ? `<span style="font-size:0.75rem; padding:2px 6px; background:rgba(255,255,255,0.1); border-radius:4px; margin-right:8px; font-family:monospace;">${escapeHtml(parsedData.code)}</span>` : "";
           
           return `
            <div style="padding:12px; background:rgba(255,255,255,0.03); border:1px solid rgba(244,63,94,0.3); border-radius:8px; display:flex; flex-direction:column; gap:10px;">
              <div style="font-size:0.95rem; color:var(--text-primary); display:flex; gap:10px; align-items:flex-start;">
                <div style="flex:1;">
                   <div style="margin-bottom:6px;">${codeBadge} <span style="font-size:0.75rem; color:var(--text-muted);">QBank: ${escapeHtml(q.qbankId)}</span></div>
                   <span>${snippet}</span>
                </div>
              </div>
              <div style="margin-top:10px; padding:10px; background:rgba(244,63,94,0.1); border:1px solid rgba(244,63,94,0.2); border-radius:8px;">
                 <div style="color:#f43f5e; font-size:0.85rem; font-weight:700; margin-bottom:5px;"><i data-lucide="flag" style="width:14px;height:14px;vertical-align:-2px;"></i> Reported (${q.reports?.length || 0})</div>
                 <div style="font-size:0.8rem; color:var(--text-secondary); margin-bottom:8px;">${escapeHtml(reasons)}</div>
                 <div style="display:flex; gap:8px; flex-wrap:wrap;">
                   <button class="btn-dark-pill" style="font-size:0.75rem; padding:4px 8px;" onclick="window.adminEditQuestion('${q.qbankId}', '${q.id}', true)">✎ Edit Question</button>
                   <button class="btn-dark-pill" style="font-size:0.75rem; padding:4px 8px;" onclick="window.adminClearGlobalReports('${q.qbankId}', '${q.id}')">Clear Reports</button>
                   <button class="btn-dark-pill" style="font-size:0.75rem; padding:4px 8px; color:var(--danger);" onclick="window.adminDeleteGlobalQuestion('${q.qbankId}', '${q.id}')">Delete Question</button>
                 </div>
              </div>
            </div>
           `;
        }).join('');
        if (window.lucide && window.lucide.createIcons) window.lucide.createIcons();
      }
    } catch(e) {
      let errMsg = escapeHtml(e.message);
      // Auto-linkify Firestore index creation URLs
      errMsg = errMsg.replace(/(https:\/\/console\.firebase\.google\.com[^\s]+)/g, '<a href="$1" target="_blank" style="color:var(--accent-cyan); text-decoration:underline;">$1</a>');
      list.innerHTML = `<div style="color:#f43; background:rgba(244,63,94,0.1); padding:15px; border-radius:8px;">
        <div style="font-weight:bold; margin-bottom:10px;">Error Loading Reports</div>
        <div style="font-family:monospace; font-size:0.85rem; word-break:break-all;">${errMsg}</div>
        <div style="margin-top:10px; font-size:0.8rem; color:var(--text-secondary);">If this is a missing index error, click the link above to create it in the Firebase Console.</div>
      </div>`;
    }
  }
  window.loadAdminReports = loadAdminReports;

  window.adminClearGlobalReports = async function(qbankId, questionId) {
    if (!confirm("Clear all reports for this question?")) return;
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "clear_qbank_question_reports", qbankId, questionId })
      });
      loadAdminReports();
    } catch(e) {
      alert("Failed to clear reports: " + e.message);
    }
  };

  window.adminDeleteGlobalQuestion = async function(qbankId, questionId) {
    if (!confirm("Delete this question permanently?")) return;
    window.qbankRemoveCachedQuestion && window.qbankRemoveCachedQuestion(qbankId, questionId);
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({
          action: "delete_multiple_qbank_questions",
          qbankId: qbankId,
          questionIds: [questionId]
        })
      });
      loadAdminReports();
    } catch(e) {
      alert("Failed: " + e.message);
    }
  };

  window.adminSaveGlobalQBankQuestion = async function(qbankId, questionId) {
    const qtext = document.getElementById(`admin-qbank-qtext-${questionId}`).value;
    const qdata = document.getElementById(`admin-qbank-qdata-${questionId}`).value;
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({
          action: "update_qbank_question",
          qbankId: qbankId,
          questionId: questionId,
          questionText: qtext,
          dataJson: qdata
        })
      });
      alert("Question updated successfully.");
      loadAdminReports();
    } catch(e) {
      alert("Failed: " + e.message);
    }
  };

  window.adminDeleteSelectedQBankQuestions = async function() {
    if (!currentAdminQBankId) return;
    const checkboxes = document.querySelectorAll(".qbank-delete-checkbox:checked");
    const ids = Array.from(checkboxes).map(c => c.value);
    
    if (ids.length === 0) return alert("No questions selected");
    ids.forEach(id => window.qbankRemoveCachedQuestion && window.qbankRemoveCachedQuestion(currentAdminQBankId, id));
    if (!confirm(`Delete ${ids.length} selected questions permanently?`)) return;
    
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({
          action: "delete_multiple_qbank_questions",
          qbankId: currentAdminQBankId,
          questionIds: ids
        })
      });
      window.adminManageQBank(currentAdminQBankId, document.getElementById("admin-qbank-manage-title").textContent.replace("Questions in ", ""));
    } catch(e) {
      alert("Failed: " + e.message);
    }
  };

  window.adminScanDuplicates = function() {
    if (!currentAdminQuestions || currentAdminQuestions.length === 0) return alert("No questions to scan.");
    
    let seenTexts = new Set();
    let duplicateIds = [];
    
    for (const q of currentAdminQuestions) {
      const cleanText = q.questionText.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (seenTexts.has(cleanText)) {
        duplicateIds.push(q.id);
      } else {
        seenTexts.add(cleanText);
      }
    }
    
    if (duplicateIds.length === 0) {
      return alert("No duplicates found!");
    }
    
    let count = 0;
    const checkboxes = document.querySelectorAll(".qbank-delete-checkbox");
    checkboxes.forEach(c => {
      if (duplicateIds.includes(c.value)) {
        c.checked = true;
        count++;
      }
    });
    
    alert(`Found ${count} duplicate(s). They have been selected for you. Click 'Delete Selected' to remove them.`);
  };

  window.adminSelectBySubject = function() {
    if (!currentAdminQuestions || currentAdminQuestions.length === 0) return alert("No questions available.");
    const subject = prompt("Enter the exact subject name to select all its questions:");
    if (!subject) return;
    
    let matchIds = [];
    const lowerSub = subject.toLowerCase().trim();
    
    for (const q of currentAdminQuestions) {
      let parsed = {};
      try { parsed = JSON.parse(q.data); } catch(e){}
      const qSub = (parsed.subject || "").toLowerCase().trim();
      if (qSub === lowerSub) {
        matchIds.push(q.id);
      }
    }
    
    if (matchIds.length === 0) return alert("No questions found for subject: " + subject);
    
    let count = 0;
    const checkboxes = document.querySelectorAll(".qbank-delete-checkbox");
    checkboxes.forEach(c => {
      if (matchIds.includes(c.value)) {
        c.checked = true;
        count++;
      }
    });
    
    alert(`Found and selected ${count} question(s) in "${subject}". Click 'Delete Selected' to remove them.`);
  };

  let isAddingQBankQuestion = false;
  window.adminAddQBankQuestion = async function() {
    if (isAddingQBankQuestion) return;
    const select = document.getElementById("admin-qbank-select");
    const textarea = document.getElementById("admin-qbank-raw-input");
    const subcatsInput = document.getElementById("admin-qbank-subcategories-input");
    const status = document.getElementById("admin-qbank-add-status");
    
    const qbankId = select.value;
    const rawText = textarea.value.trim();
    const subcategories = subcatsInput ? subcatsInput.value.trim() : "";
    
    if (!qbankId) return alert("Select a QBank");
    if (!rawText) return alert("Enter raw question text");
    
    isAddingQBankQuestion = true;
    status.style.color = "var(--text-secondary)";
    status.textContent = "AI is processing your questions... Please wait.";
    
    try {
      const res = await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "add_qbank_question", qbankId, rawText, subcategories }) });
      status.style.color = "var(--accent-cyan)";
      const count = res.questionIds ? res.questionIds.length : 0;
      let msg = `${count} question(s) added successfully using ${res.provider} (${res.model})!`;
      if (res.duplicatesSkipped > 0) {
        msg += ` (${res.duplicatesSkipped} duplicate(s) skipped)`;
      }
      status.textContent = msg;
      if (Array.isArray(res.questionIds) && res.questionIds.length && typeof window.adminTagImportedQuestionIds === "function") {
        status.textContent = msg + " Tagging topics with AI…";
        const tagResult = await window.adminTagImportedQuestionIds(qbankId, res.questionIds, (done, total, tagged) => {
          status.textContent = `Tagging topics · ${done}/${total} processed · ${tagged} tagged`;
        });
        if (tagResult && tagResult.tagged) {
          msg += ` ${tagResult.tagged} AI-tagged${tagResult.published ? " · chunks published" : ""}.`;
          if (tagResult.publishError) msg += ` Chunk publish failed: ${tagResult.publishError}.`;
          status.textContent = msg;
        } else if (tagResult && tagResult.error) {
          msg += ` AI tagging failed: ${tagResult.error}`;
          status.textContent = msg;
        }
      }
      textarea.value = "";
      setTimeout(() => { status.textContent = ""; }, 6500);
    } catch (e) {
      status.style.color = "var(--danger)";
      status.textContent = "Failed: " + e.message;
    } finally {
      isAddingQBankQuestion = false;
    }
  };

  // ---------- EXAM PREP SUB-BANKS MANAGEMENT ----------
  const EP_ADMIN_FLAGS = { global: "🌍", usa: "🇺🇸", uk: "🇬🇧", australia: "🇦🇺", canada: "🇨🇦", india: "🇮🇳", europe: "🇪🇺", tunisia: "🇹🇳", algeria: "🇩🇿", egypt: "🇪🇬", morocco: "🇲🇦" };

  window.loadAdminExamPrep = async function() {
    await window.adminRefreshExamPrepList();
  };

  window.adminCreateExamPrep = async function() {
    const nameEl = document.getElementById("admin-ep-name");
    const countryEl = document.getElementById("admin-ep-country");
    const yearEl = document.getElementById("admin-ep-year");
    const tierEl = document.getElementById("admin-ep-tier");
    const name = nameEl.value.trim();
    if (!name) return alert("Enter a name for the sub-bank.");
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({
          action: "create_qbank",
          qbankName: name,
          country: countryEl ? countryEl.value : "global",
          year: yearEl ? yearEl.value.trim() : "",
          accessTier: tierEl && tierEl.value === "paid" ? "paid" : "free",
          kind: "exam_prep",
          subcategories: ""
        })
      });
      nameEl.value = "";
      if (yearEl) yearEl.value = "";
      window.adminRefreshExamPrepList();
    } catch (e) { alert("Failed: " + e.message); }
  };

  window.adminRefreshExamPrepList = async function() {
    const list = document.getElementById("admin-ep-list");
    if (!list) return;
    list.innerHTML = '<div style="color:var(--text-muted);">Loading...</div>';
    try {
      const res = await api("/api/admin?action=list_qbanks", { method: "GET" });
      const items = (res.qbanks || []).filter(q => q.kind === "exam_prep");
      if (items.length === 0) {
        list.innerHTML = '<div style="color:var(--text-muted); font-style:italic;">No exam prep banks yet. Create your first one above.</div>';
        return;
      }
      list.innerHTML = items.map(q => `
        <div style="background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.08); border-radius:10px; padding:14px 18px; display:flex; flex-direction:column; gap:10px;">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
            <div>
              <div style="font-weight:600; color:var(--text-primary); display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <span>${EP_ADMIN_FLAGS[q.country] || "🌍"}</span>
                <i data-lucide="graduation-cap" style="width:15px;height:15px;color:#a78bfa;"></i>
                ${escapeHtml(q.name)}
                <span style="font-size:0.68rem; font-weight:800; padding:2px 8px; border-radius:12px; ${q.accessTier === "paid" ? "background:rgba(251,191,36,0.16); color:#fbbf24;" : "background:rgba(94,234,212,0.13); color:#5eead4;"}">${q.accessTier === "paid" ? "PAID" : "FREE"}</span>
                <span id="admin-ep-count-${escapeHtml(q.id)}" style="font-size:0.75rem; background:var(--accent-purple); color:#000; padding:2px 8px; border-radius:12px; font-weight:800; display:none;">0 Qs</span>
              </div>
              <div style="font-size:0.78rem; color:var(--text-muted); margin-top:4px;">
                ${q.year ? `📅 ${escapeHtml(q.year)} · ` : ""}${EP_ADMIN_FLAGS[q.country] || ""} ${escapeHtml(q.country)}
              </div>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button class="btn-dark-pill" style="color:#34d399;" onclick="window.adminOpenGlobalBatchImport('${escapeHtml(q.id)}', '${escapeHtml(q.name).replace(/'/g, "\\'")}')">Batch Import</button>
              <button id="admin-ep-publish-${escapeHtml(q.id)}" class="btn-dark-pill" style="color:#fcd34d;" onclick="window.adminPublishQBankChunks('${escapeHtml(q.id)}', 'admin-ep-publish-${escapeHtml(q.id)}')">Publish Chunks</button>
              <button class="btn-dark-pill" style="color:var(--accent-cyan);" onclick="window.adminManageQBank('${escapeHtml(q.id)}', '${escapeHtml(q.name).replace(/'/g, "\\'")}')">Manage Questions</button>
              <button class="btn-dark-pill" style="color:var(--accent-purple);" onclick="document.getElementById('admin-ep-edit-${escapeHtml(q.id)}').style.display='flex'">Edit</button>
              <button class="btn-dark-pill" style="color:var(--danger);" onclick="window.adminDeleteQBank('${escapeHtml(q.id)}')">Delete</button>
            </div>
          </div>
          <div id="admin-ep-edit-${escapeHtml(q.id)}" style="display:none; flex-direction:column; gap:10px; padding-top:10px; border-top:1px solid rgba(255,255,255,0.05);">
            <input type="text" id="admin-ep-edit-name-${escapeHtml(q.id)}" class="login-input" value="${escapeHtml(q.name)}" placeholder="Name">
            <div style="display:flex; gap:10px; flex-wrap:wrap;">
              <input type="text" id="admin-ep-edit-year-${escapeHtml(q.id)}" class="login-input" value="${escapeHtml(q.year || "")}" placeholder="Year" style="width:120px;">
              <select id="admin-ep-edit-country-${escapeHtml(q.id)}" class="login-input" style="width:150px; cursor:pointer;">
                ${Object.keys(EP_ADMIN_FLAGS).map(c => `<option value="${c}" ${q.country === c ? "selected" : ""}>${EP_ADMIN_FLAGS[c]} ${c}</option>`).join("")}
              </select>
              <select id="admin-ep-edit-tier-${escapeHtml(q.id)}" class="login-input" style="width:120px; cursor:pointer;">
                <option value="free" ${q.accessTier === "paid" ? "" : "selected"}>Free</option>
                <option value="paid" ${q.accessTier === "paid" ? "selected" : ""}>Paid</option>
              </select>
              <select id="admin-ep-edit-type-${escapeHtml(q.id)}" class="login-input" style="width:210px; cursor:pointer;">
                <option value="license_exam" ${(q.bankType || "license_exam") === "license_exam" ? "selected" : ""}>License Exam</option>
                <option value="module_academic" ${q.bankType === "module_academic" ? "selected" : ""}>Module · Academic</option>
                <option value="module_clinical" ${q.bankType === "module_clinical" ? "selected" : ""}>Module · Clinical</option>
              </select>
            </div>
            <div style="display:flex; gap:8px; align-items:center;">
              <input type="text" id="admin-ep-edit-cover-${escapeHtml(q.id)}" class="login-input" value="${escapeHtml(q.coverUrl || "")}" placeholder="Cover photo URL (modules)" style="flex:1;">
              <button type="button" class="btn-dark-pill" style="color:var(--accent-cyan); white-space:nowrap;" onclick="window.adminUploadWebpCover('admin-ep-edit-cover-${escapeHtml(q.id)}', this)">Upload WebP</button>
            </div>
            <div style="display:flex; gap:10px;">
              <button class="btn-dark-pill" style="color:var(--accent-cyan);" onclick="window.adminSaveExamPrepSettings('${escapeHtml(q.id)}')">Save</button>
              <button class="btn-dark-pill" onclick="document.getElementById('admin-ep-edit-${escapeHtml(q.id)}').style.display='none'">Cancel</button>
            </div>
          </div>
        </div>`).join("");

      // Async question counts
      items.forEach(async q => {
        try {
          const cRes = await api(`/api/admin?action=get_qbank_question_count&qbankId=${q.id}`, { method: "GET" });
          const el = document.getElementById(`admin-ep-count-${q.id}`);
          if (el) { el.textContent = `${cRes.count} Qs`; el.style.display = "inline-block"; }
        } catch (e) {}
      });

      if (window.lucide) window.lucide.createIcons();
    } catch (e) {
      list.innerHTML = `<div style="color:#f43;">Error: ${escapeHtml(e.message)}</div>`;
    }
  };

  window.adminSaveExamPrepSettings = async function(id) {
    const name = document.getElementById(`admin-ep-edit-name-${id}`).value.trim();
    const year = document.getElementById(`admin-ep-edit-year-${id}`).value.trim();
    const country = document.getElementById(`admin-ep-edit-country-${id}`).value;
    const tier = document.getElementById(`admin-ep-edit-tier-${id}`);
    const typeEl = document.getElementById(`admin-ep-edit-type-${id}`);
    const coverEl = document.getElementById(`admin-ep-edit-cover-${id}`);
    if (!name) return alert("Name cannot be empty.");
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({
          action: "edit_qbank_settings", qbankId: id, qbankName: name, year, country,
          accessTier: tier ? tier.value : "free",
          bankType: typeEl ? typeEl.value : undefined,
          coverUrl: coverEl ? coverEl.value.trim() : undefined,
        })
      });
      window.adminRefreshExamPrepList();
    } catch (e) { alert("Failed: " + e.message); }
  };

  // Load data when the Exam Prep admin tab opens
  const origSwitchAdminTab = window.switchAdminTab;
  window.switchAdminTab = function(tab) {
    origSwitchAdminTab(tab);
    if (tab === "examprep") window.loadAdminExamPrep();
  };


  // Formats a stored report reason: structured JSON (new) or plain text (legacy).
  window.formatReportReason = function(raw) {
    let out = "";
    try {
      const o = JSON.parse(raw);
      if (o && typeof o === "object" && o.option) {
        const LABELS = {
          wrong_answer: "The answer is wrong",
          invalid_question: "Question is invalid / unclear",
          needs_explanation: "Needs a better explanation",
          typo: "Typo / formatting issue",
          other: "Other problem",
        };
        out = LABELS[o.option] || String(o.option);
        if (o.suggestedAnswer) out += " — suggests: “" + o.suggestedAnswer + "”";
        if (o.details) out += " — " + o.details;
        return out;
      }
    } catch (_) {}
    return String(raw || "");
  };

  // ---------- LICENSES & QBANK ASSIGNMENTS ----------
  let adminAccessQbanks = [];
  let adminAccessUsers = [];
  let adminAssignUid = "";

  function accessEsc(v) {
    return window.escapeHtml ? window.escapeHtml(String(v == null ? "" : v)) : String(v == null ? "" : v);
  }

  window.loadAdminAccess = async function() {
    await Promise.allSettled([window.loadAdminLicenses(), window.loadAdminAccessData()]);
    window.loadAccessRequests();
  };

  window.loadAdminLicenses = async function() {
    const listEl = document.getElementById("admin-license-list");
    if (!listEl) return;
    listEl.innerHTML = '<div style="color:var(--text-muted);font-size:0.8rem;">Loading licenses…</div>';
    try {
      const [res, qres] = await Promise.all([
        api("/api/admin", { method: "POST", body: JSON.stringify({ action: "list_licenses" }) }),
        api("/api/admin?action=list_qbanks", { method: "GET" }).catch(() => ({ qbanks: [] })),
      ]);
      const bankName = {};
      (qres.qbanks || []).forEach(b => { bankName[b.id] = b.name || b.id; });
      // Scope picker for new licenses: all paid banks, or one specific bank.
      const scopeSel = document.getElementById("admin-license-scope");
      if (scopeSel && !scopeSel.dataset.filled) {
        scopeSel.dataset.filled = "1";
        const opts = [...(qres.qbanks || [])].sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
          .map(b => `<option value="${accessEsc(b.id)}">${accessEsc(b.name || b.id)}${b.bankType && b.bankType !== "license_exam" ? ` (${b.bankType === "module_clinical" ? "Clinical" : "Academic"} module)` : ""}</option>`);
        scopeSel.innerHTML = `<option value="">All paid banks (global)</option>` + opts.join("");
      }
      const licenses = Array.isArray(res.licenses) ? res.licenses : [];
      if (!licenses.length) {
        listEl.innerHTML = '<div style="color:var(--text-muted);font-size:0.8rem;">No licenses generated yet.</div>';
        return;
      }
      listEl.innerHTML = licenses.map(l => {
        const state = l.revoked ? "is-revoked" : (l.usedBy ? "is-used" : "is-free");
        const scope = l.bankId ? `scoped: ${accessEsc(bankName[l.bankId] || l.bankId)}` : "all paid banks";
        const status = l.revoked ? "Revoked" : (l.usedBy ? `Used by ${accessEsc(l.usedEmail || l.usedBy)}` : "Unused");
        const until = l.activatedUntil ? ` · active until ${new Date(l.activatedUntil).toLocaleDateString()}` : "";
        const removedNote = l.accessRemovedAt ? `<div style="font-size:0.72rem;margin-top:3px;color:#fbbf24;">Access removed ${new Date(l.accessRemovedAt).toLocaleDateString()}${l.accessRemovedBy ? ` by ${accessEsc(l.accessRemovedBy)}` : ""} — student can no longer use this license</div>` : "";
        return `<div class="admin-license-row">
          <div style="min-width:0;">
            <code>${accessEsc(l.code)}</code>
            <span style="margin-left:8px;">${l.days} days</span>
            <span style="margin-left:8px;opacity:.65;">${scope}</span>
            ${l.note ? `<span style="margin-left:8px;opacity:.7;">${accessEsc(l.note)}</span>` : ""}
            <div class="${state}" style="font-size:0.72rem;margin-top:3px;">${status}${until}</div>
            ${removedNote}
          </div>
          <div style="display:flex; gap:6px; flex-shrink:0;">
            ${l.revoked ? "" : `<button class="btn-dark-pill" style="padding:5px 10px;font-size:0.72rem;color:#f87171;" onclick="window.adminRevokeLicense('${accessEsc(l.code)}')">Revoke</button>`}
            ${l.usedBy && !l.accessRemovedAt ? `<button class="btn-dark-pill" style="padding:5px 10px;font-size:0.72rem;color:#fbbf24;" onclick="window.adminRemoveLicenseAccess('${accessEsc(l.code)}')">Stop user access</button>` : ""}
          </div>
        </div>`;
      }).join("");
    } catch (e) {
      listEl.innerHTML = `<div style="color:#f87171;font-size:0.8rem;">${accessEsc(e.message)}</div>`;
    }
  };

  window.adminGenerateLicense = async function() {
    const daysEl = document.getElementById("admin-license-days");
    const noteEl = document.getElementById("admin-license-note");
    const scopeEl = document.getElementById("admin-license-scope");
    const out = document.getElementById("admin-license-code");
    const days = Math.max(1, Math.min(3650, parseInt(daysEl && daysEl.value, 10) || 30));
    try {
      if (out) out.textContent = "Generating…";
      const res = await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "generate_license", licenseDays: days, licenseNote: (noteEl && noteEl.value) || "", licenseBankId: (scopeEl && scopeEl.value) || "" }),
      });
      if (out) out.textContent = res.code || "";
      if (noteEl) noteEl.value = "";
      window.loadAdminLicenses();
    } catch (e) {
      if (out) out.textContent = "";
      alert("Failed: " + e.message);
    }
  };

  window.adminRevokeLicense = async function(code) {
    if (!confirm("Revoke this license? Students who already redeemed it keep their remaining days. Use “Stop user access” to also remove their access now.")) return;
    try {
      await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "revoke_license", licenseCode: code }) });
      window.loadAdminLicenses();
    } catch (e) { alert("Failed: " + e.message); }
  };

  window.adminRemoveLicenseAccess = async function(code) {
    if (!confirm(`Stop this student from using license ${code}?\n\nTheir access from this license is removed immediately. Admin-assigned banks stay untouched.`)) return;
    try {
      const res = await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "remove_license_access", licenseCode: code }) });
      const who = res.usedEmail || res.userUid || "the student";
      const what = res.removed === "paidUntil" ? "paid access (paidUntil cleared)" : res.removed ? `access to bank ${res.removed.replace("grant:", "")}` : "no active grant to remove";
      alert(`Done. ${who}: ${what}.`);
      window.loadAdminLicenses();
    } catch (e) { alert("Failed: " + e.message); }
  };

  window.loadAdminAccessData = async function() {
    const box = document.getElementById("admin-assign-qbanks");
    try {
      const [qres, ures] = await Promise.all([
        api("/api/admin?action=list_qbanks", { method: "GET" }),
        api("/api/admin", { method: "POST", body: JSON.stringify({ action: "list_users" }) }),
      ]);
      adminAccessQbanks = (qres.qbanks || []).filter(q => q && q.id);
      adminAccessUsers = (ures.users || []).filter(u => u && u.uid);
      window.renderAdminAssignBanks();
    } catch (e) {
      if (box) box.innerHTML = `<div style="color:#f87171;font-size:0.8rem;">${accessEsc(e.message)}</div>`;
    }
  };

  window.renderAdminAssignBanks = function() {
    const box = document.getElementById("admin-assign-qbanks");
    if (!box) return;
    const user = adminAccessUsers.find(u => u.uid === adminAssignUid) || null;
    const grants = new Set(user && Array.isArray(user.grants) ? user.grants : []);
    const summary = document.getElementById("admin-assign-user-summary");
    if (summary) {
      summary.textContent = user
        ? `${user.displayName || "User"} · ${user.email || user.uid}${user.paidUntil > Date.now() ? ` · paid until ${new Date(user.paidUntil).toLocaleDateString()}` : ""}`
        : "No user selected yet.";
    }
    const sorted = [...adminAccessQbanks].sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
    box.innerHTML = sorted.map(q => {
      const tier = q.accessTier === "paid" ? "paid" : "free";
      return `<label class="admin-assign-item">
        <input type="checkbox" value="${accessEsc(q.id)}" ${grants.has(q.id) ? "checked" : ""}>
        <span>${accessEsc(q.name || q.id)}</span>
        <span class="tier ${tier}">${tier.toUpperCase()}</span>
      </label>`;
    }).join("") || '<div style="color:var(--text-muted);font-size:0.8rem;">No QBanks found.</div>';
  };

  window.adminFindAssignUser = function() {
    const input = document.getElementById("admin-assign-user");
    const box = document.getElementById("admin-assign-qbanks");
    const query = String((input && input.value) || "").trim().toLowerCase();
    if (!query) {
      alert("Enter an email, name, or UID first.");
      return;
    }
    const exact = adminAccessUsers.find(u =>
      String(u.uid || "").toLowerCase() === query ||
      String(u.email || "").toLowerCase() === query
    );
    const matches = exact ? [exact] : adminAccessUsers.filter(u =>
      String(u.email || "").toLowerCase().includes(query) ||
      String(u.displayName || "").toLowerCase().includes(query)
    ).slice(0, 12);
    if (matches.length === 1) {
      window.adminSelectAssignUser(matches[0].uid);
      return;
    }
    if (!matches.length) {
      if (box) box.innerHTML = '<div style="color:#f87171;font-size:0.8rem;">No matching user.</div>';
      return;
    }
    if (box) {
      box.innerHTML = matches.map(u => `<button type="button" class="btn-dark-pill" style="text-align:left;padding:8px 12px;font-size:0.78rem;" onclick="window.adminSelectAssignUser('${accessEsc(u.uid)}')">${accessEsc(u.displayName || "User")} · ${accessEsc(u.email || u.uid)}</button>`).join("");
    }
  };

  window.adminSelectAssignUser = function(uid) {
    adminAssignUid = uid;
    const user = adminAccessUsers.find(u => u.uid === uid);
    const input = document.getElementById("admin-assign-user");
    if (input && user) input.value = user.email || user.uid;
    window.renderAdminAssignBanks();
  };

  window.adminSaveAssignments = async function() {
    const status = document.getElementById("admin-assign-status");
    if (!adminAssignUid) { alert("Find and select a user first."); return; }
    const checked = [...document.querySelectorAll("#admin-assign-qbanks input[type=checkbox]:checked")].map(el => el.value);
    try {
      if (status) status.textContent = "Saving…";
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "assign_user_qbanks", uid: adminAssignUid, grants: checked }),
      });
      const user = adminAccessUsers.find(u => u.uid === adminAssignUid);
      if (user) user.grants = checked;
      if (status) status.textContent = "Saved. The student sees the change on their next bank refresh.";
    } catch (e) {
      if (status) status.textContent = "";
      alert("Failed: " + e.message);
    }
  };

  window.adminClearPaid = async function() {
    if (!adminAssignUid) { alert("Find and select a user first."); return; }
    if (!confirm("Clear this user's paid license access? Assigned banks stay.")) return;
    try {
      await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "clear_user_paid", uid: adminAssignUid }) });
      const user = adminAccessUsers.find(u => u.uid === adminAssignUid);
      if (user) user.paidUntil = 0;
      window.renderAdminAssignBanks();
    } catch (e) { alert("Failed: " + e.message); }
  };

  // ---------- ACCESS REQUESTS MODERATION ----------
  window.loadAccessRequests = async function() {
    const listEl = document.getElementById("admin-access-list");
    if (!listEl) return;
    listEl.innerHTML = '<div style="color:var(--text-muted); padding:20px;">Loading requests…</div>';
    try {
      const res = await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "list_access_requests" }) });
      const reqs = res.requests || [];
      if (reqs.length === 0) {
        listEl.innerHTML = '<div style="color:var(--text-muted); padding:24px; text-align:center; border:1px dashed rgba(255,255,255,0.12); border-radius:12px;">No pending requests.</div>';
        return;
      }
      listEl.innerHTML = reqs.map(r => `
        <div class="acc-req-card" data-id="${r.id}" style="background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.09); border-radius:12px; padding:16px 18px;">
          <div style="display:flex; justify-content:space-between; gap:14px; flex-wrap:wrap;">
            <div style="min-width:0;">
              <div style="font-weight:700; color:var(--text-primary);">${window.escapeHtml ? window.escapeHtml(r.bankName) : r.bankName}</div>
              <div style="font-size:0.82rem; color:var(--text-muted); margin-top:3px;">${window.escapeHtml ? window.escapeHtml(r.email) : r.email} · ${new Date(r.createdAt).toLocaleString()}</div>
              <div style="margin-top:8px; font-size:0.9rem; color:var(--text-secondary); line-height:1.5;">“${window.escapeHtml ? window.escapeHtml(r.reason) : r.reason}”</div>
            </div>
            <div style="display:flex; gap:8px; align-items:flex-start;">
              <button class="btn-action primary" style="padding:7px 14px; font-size:0.85rem;" onclick="window.resolveAccessRequest('${r.id}','accept')">Accept</button>
              <button class="btn-dark-pill" style="color:#f87171;" onclick="window.resolveAccessRequest('${r.id}','reject')">Reject</button>
            </div>
          </div>
        </div>`).join("");
    } catch (e) {
      listEl.innerHTML = `<div style="color:var(--danger);">Failed to load: ${e.message}</div>`;
    }
  };

  window.resolveAccessRequest = async function(requestId, decision) {
    if (!confirm(decision === "accept"
      ? "Grant this student access to the bank and notify them?"
      : "Reject this request? The student will be notified.")) return;
    try {
      await api("/api/admin", { method: "POST", body: JSON.stringify({ action: "resolve_access_request", requestId, decision }) });
      alert(decision === "accept" ? "Access granted and student notified." : "Request rejected and student notified.");
      window.loadAccessRequests();
    } catch (e) {
      alert("Failed: " + e.message);
    }
  };

  // ---------- PEER STATS ----------
  async function loadAdminPeerStats() {
    const box = document.getElementById("admin-peerstats-content");
    if (!box) return;
    box.innerHTML = '<div style="color:var(--text-muted);padding:20px;text-align:center;">Loading peer stats…</div>';
    try {
      // Get current threshold from server
      const data = await api("/api/admin?action=get_peer_stats_settings", { method: "GET" });
      const currentThreshold = data.settings?.threshold || 50;

      box.innerHTML = `
        <div style="max-width:600px;">
          <h3 style="color:#fff; margin-bottom:16px;">Peer Answer Statistics</h3>
          <p style="color:var(--text-muted); font-size:0.85rem; margin-bottom:20px;">
            Control when peer statistics become visible to users. Stats are hidden until a question receives enough answers.
          </p>
          
          <div style="background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.08); border-radius:12px; padding:20px; margin-bottom:20px;">
            <label style="display:block; font-size:0.75rem; font-weight:700; color:var(--text-muted); text-transform:uppercase; letter-spacing:0.05em; margin-bottom:8px;">
              Minimum Answers Threshold
            </label>
            <p style="font-size:0.8rem; color:var(--text-muted); margin-bottom:12px;">
              Peer stats will be hidden until a question has at least this many total answers.
            </p>
            <div style="display:flex; gap:12px; align-items:center;">
              <input id="peer-threshold-input" type="number" min="1" max="1000" value="${currentThreshold}" 
                style="width:100px; padding:10px 12px; background:rgba(255,255,255,0.05); border:1px solid rgba(255,255,255,0.1); border-radius:8px; color:#fff; font-size:1rem; text-align:center;">
              <button class="btn-action primary" onclick="window.savePeerThreshold()" style="padding:10px 20px;">Save Threshold</button>
            </div>
          </div>
          
          <div style="background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.08); border-radius:12px; padding:20px;">
            <h4 style="color:#fff; font-size:0.9rem; margin-bottom:12px;">How it works</h4>
            <ul style="color:var(--text-muted); font-size:0.8rem; line-height:1.6; padding-left:16px;">
              <li>Every answer submission is logged globally</li>
              <li>Percentages are calculated from total answers per question</li>
              <li>Stats show "Pending" until threshold is reached</li>
              <li>Once threshold is crossed, real percentages appear automatically</li>
            </ul>
          </div>
        </div>
      `;
    } catch (e) {
      box.innerHTML = `<div style="color:#f43;padding:20px;">Failed to load: ${e.message}</div>`;
    }
  }

  window.savePeerThreshold = async function() {
    const input = document.getElementById("peer-threshold-input");
    if (!input) return;
    const threshold = parseInt(input.value, 10);
    if (isNaN(threshold) || threshold < 1) {
      alert("Please enter a valid number (minimum 1)");
      return;
    }
    try {
      await api("/api/admin", { 
        method: "POST", 
        body: JSON.stringify({ 
          action: "set_peer_stats_settings", 
          settings: { threshold: threshold } 
        }) 
      });
      alert("Threshold saved successfully!");
      // Reload threshold in qbank.js if available
      if (window._loadPeerThreshold) window._loadPeerThreshold();
      loadAdminPeerStats(); // Reload to show updated value
    } catch (e) {
      alert("Failed to save: " + e.message);
    }
  };

  // ---------- MEDICAL LIBRARY (per-bank books) ----------
  // Each bank owns its book collection: qbanks/{bankId}/books/{bookId}.
  // Workflow: Export concepts (.txt) -> author book JSON -> Import book.
  window.__adminLibraryBank = null;

  async function loadAdminLibrary() {
    const c = document.getElementById("admin-library-content");
    if (!c) return;
    c.innerHTML = '<div style="color:var(--text-muted);text-align:center;padding:20px;">Loading banks…</div>';
    try {
      const res = await api("/api/admin?action=list_qbanks", { method: "GET" });
      const banks = (res.qbanks || []).filter((q) => q.kind !== "exam_prep");
      if (!banks.length) {
        c.innerHTML = '<div style="color:var(--text-muted);">No QBanks yet — create one in the QBank tab first.</div>';
        return;
      }
      if (!window.__adminLibraryBank || !banks.some((b) => b.id === window.__adminLibraryBank)) {
        window.__adminLibraryBank = banks[0].id;
      }
      const opts = banks.map((b) => `<option value="${escapeHtml(b.id)}" ${b.id === window.__adminLibraryBank ? "selected" : ""}>${escapeHtml(b.name)}</option>`).join("");
      c.innerHTML = `
        <h3 style="color:var(--text-primary); margin:0 0 4px 0;">Medical Library</h3>
        <p style="color:var(--text-muted); font-size:0.85rem; margin:0 0 16px 0;">Each bank has its own book collection. Export study concepts to author books, then import them as JSON.</p>
        <div style="display:flex; gap:10px; align-items:center; margin-bottom:16px; flex-wrap:wrap;">
          <select id="admin-library-bank" class="login-input" style="min-width:220px;" onchange="window.adminLibrarySetBank(this.value)">${opts}</select>
          <button class="btn-dark-pill" style="color:#34d399;" onclick="window.adminLibraryExportConcepts(this)">Export study concepts (.txt)</button>
          <button class="btn-dark-pill" style="color:#fcd34d;" onclick="window.adminLibraryBackfill(this)" title="One-time scan: seeds the digest from all questions so exports stay instant">Backfill digest</button>
        </div>
        <div id="admin-library-books" style="display:flex; flex-direction:column; gap:10px; margin-bottom:20px;"></div>
        <div style="background:rgba(255,255,255,0.02); border:1px solid rgba(255,255,255,0.08); border-radius:10px; padding:16px;">
          <div style="font-weight:700; color:var(--text-primary); margin-bottom:10px;">Import book (JSON)</div>
          <input type="file" id="admin-library-file" accept=".json,application/json" class="login-input" style="margin-bottom:10px;">
          <textarea id="admin-library-text" class="login-input" rows="6" style="width:100%; margin-bottom:10px;" placeholder='Paste one book object or an array of books…'></textarea>
          <div style="display:flex; gap:10px; align-items:center;">
            <input type="text" id="admin-library-title" class="login-input" placeholder="Title override (optional)" style="flex:1;">
            <button class="btn-action primary" onclick="window.adminLibraryImport(this)">Import book</button>
          </div>
          <div id="admin-library-status" style="font-size:0.85rem; margin-top:10px; min-height:18px;"></div>
          <details style="margin-top:10px; font-size:0.82rem; color:var(--text-muted);">
            <summary style="cursor:pointer; color:var(--accent-cyan);">JSON format</summary>
            <pre style="white-space:pre-wrap; background:rgba(0,0,0,0.25); padding:10px; border-radius:8px; margin-top:8px;">{
  "title": "Cardiology Library",
  "subject": "Cardiology",
  "units": [
    { "title": "Unit 1: Fundamentals",
      "chapters": [
        { "title": "Chapter 1: Heart Failure",
          "lessons": [
            { "title": "1.1 Definition", "body": "Markdown lesson text…" }
          ] } ] } ]
}</pre>
            <div style="margin-top:6px;">Shorthands: top-level <b>chapters</b> wraps into one unit; top-level <b>lessons</b> wraps into one unit + chapter. Re-importing the same title overwrites that book. Max ~900KB per book.</div>
          </details>
        </div>`;
      if (window.lucide && window.lucide.createIcons) { try { window.lucide.createIcons(); } catch (_) {} }
      await window.adminLibraryRefreshBooks();
    } catch (e) {
      c.innerHTML = `<div style="color:var(--danger);">Failed to load banks: ${escapeHtml(e.message)}</div>`;
    }
  }

  window.adminLibrarySetBank = async function (id) {
    window.__adminLibraryBank = id;
    await window.adminLibraryRefreshBooks();
  };

  window.adminLibraryRefreshBooks = async function () {
    const box = document.getElementById("admin-library-books");
    if (!box || !window.__adminLibraryBank) return;
    box.innerHTML = '<div style="color:var(--text-muted);">Loading books…</div>';
    try {
      const res = await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "list_library_books", qbankId: window.__adminLibraryBank }),
      });
      const books = res.books || [];
      if (!books.length) {
        box.innerHTML = '<div style="color:var(--text-muted); font-size:0.85rem;">No books in this bank yet — import one below.</div>';
        return;
      }
      box.innerHTML = books.map((b) => `
        <div style="padding:12px; background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.08); border-radius:8px; display:flex; justify-content:space-between; align-items:center; gap:10px;">
          <div>
            <div style="font-weight:600; color:var(--text-primary);">${escapeHtml(b.title)}</div>
            <div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">${b.lessonCount || 0} lessons${b.subject ? ` · ${escapeHtml(b.subject)}` : ""}</div>
          </div>
          <button class="btn-dark-pill" style="color:var(--danger);" onclick="window.adminLibraryDeleteBook('${escapeHtml(b.id)}')">Delete</button>
        </div>`).join("");
    } catch (e) {
      box.innerHTML = `<div style="color:var(--danger);">Failed to load books: ${escapeHtml(e.message)}</div>`;
    }
  };

  window.adminLibraryImport = async function (btn) {
    const status = document.getElementById("admin-library-status");
    const say = (t, ok) => { if (status) { status.textContent = t; status.style.color = ok ? "#34d399" : "#f43f5e"; } };
    if (!window.__adminLibraryBank) { say("Pick a bank first.", false); return; }
    let rawText = "";
    const ta = document.getElementById("admin-library-text");
    const fi = document.getElementById("admin-library-file");
    try {
      if (fi && fi.files && fi.files[0]) rawText = await fi.files[0].text();
      else if (ta) rawText = ta.value;
    } catch (e) { say("Could not read file: " + e.message, false); return; }
    if (!rawText.trim()) { say("Paste JSON or choose a .json file first.", false); return; }
    const title = (document.getElementById("admin-library-title") || {}).value || "";
    if (btn) { btn.disabled = true; btn.textContent = "Importing…"; }
    say("Importing…", true);
    try {
      const res = await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "import_library_json", qbankId: window.__adminLibraryBank, rawText, bookTitle: title }),
      });
      const names = (res.books || []).map((b) => `${b.title} (${b.lessons} lessons)`).join(", ");
      say(`Imported ${res.imported} book(s): ${names}`, true);
      if (ta) ta.value = "";
      if (fi) fi.value = "";
      await window.adminLibraryRefreshBooks();
    } catch (e) {
      say("Import failed: " + e.message, false);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "Import book"; }
    }
  };

  window.adminLibraryDeleteBook = async function (id) {
    if (!confirm("Delete this book? Students will lose access to it.")) return;
    try {
      await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "delete_library_book", qbankId: window.__adminLibraryBank, bookId: id }),
      });
      await window.adminLibraryRefreshBooks();
    } catch (e) {
      alert("Delete failed: " + e.message);
    }
  };

  window.adminLibraryExportConcepts = async function (btn) {
    if (!window.__adminLibraryBank) return;
    const orig = btn ? btn.innerHTML : "";
      if (btn) { btn.disabled = true; btn.textContent = "Exporting…"; }
    try {
      const res = await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "export_study_concepts", qbankId: window.__adminLibraryBank }),
      });
      const blob = new Blob([res.text || ""], { type: "text/plain;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = res.filename || "concepts.txt";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      alert(`Exported ${res.withConcepts} concepts.${res.backfilledAt ? ` Digest backfilled: ${res.backfilledAt}.` : " Digest never backfilled - run Backfill digest for full coverage of older concepts."} Served from digest - 1 read.`);
    } catch (e) {
      alert("Export failed: " + e.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = orig; }
    }
  };

  // ---------- COLLEGE CATALOGUE & BANK ASSOCIATIONS ----------
  let collegeStructure = null;
  let collegeBanks = [];
  let collegeEditingId = "";
  let collegeSaving = false;

  // Module audience linking: major/college checkboxes for bank settings.
  // Loaded once from the academic structure (same data onboarding uses).
  let linkingStructure = null;
  let linkingLoading = null;
  function adminEnsureLinking() {
    if (linkingStructure) return Promise.resolve(linkingStructure);
    if (!linkingLoading) {
      linkingLoading = api("/api/admin?action=get_academic_structure", { method: "GET" })
        .then((res) => { linkingStructure = res.structure || { countries: [], majors: [], colleges: [] }; return linkingStructure; })
        .catch(() => { linkingStructure = { countries: [], majors: [], colleges: [] }; return linkingStructure; });
    }
    return linkingLoading;
  }
  window.adminLinkingHTML = function (q) {
    const s = linkingStructure;
    if (!s) return `<div style="font-size:0.78rem; color:var(--text-muted);">Major / college linking loads after the catalogue finishes loading.</div>`;
    const selM = new Set(Array.isArray(q.majorIds) ? q.majorIds : []);
    const selC = new Set(Array.isArray(q.collegeIds) ? q.collegeIds : []);
    const majors = (s.majors || []).map(m => {
      const country = (s.countries || []).find(c => c.id === m.countryId);
      return `<label style="display:flex; align-items:center; gap:6px; font-size:0.8rem; color:var(--text-secondary);"><input type="checkbox" data-link-major="${escapeHtml(q.id)}" value="${escapeHtml(m.id)}" ${selM.has(m.id) ? "checked" : ""} style="appearance:auto; width:14px; height:14px; accent-color:var(--accent-cyan);">${escapeHtml(m.name)}${country ? ` <span style="color:var(--text-muted);">(${escapeHtml(country.name)})</span>` : ""}</label>`;
    }).join("") || '<span style="font-size:0.78rem; color:var(--text-muted);">No majors yet — add them in Colleges.</span>';
    const colleges = (s.colleges || []).map(c => {
      const major = (s.majors || []).find(m => m.id === c.majorId);
      return `<label style="display:flex; align-items:center; gap:6px; font-size:0.8rem; color:var(--text-secondary);"><input type="checkbox" data-link-college="${escapeHtml(q.id)}" value="${escapeHtml(c.id)}" ${selC.has(c.id) ? "checked" : ""} style="appearance:auto; width:14px; height:14px; accent-color:var(--accent-cyan);">${escapeHtml(c.name)}${major ? ` <span style="color:var(--text-muted);">(${escapeHtml(major.name)})</span>` : ""}</label>`;
    }).join("") || '<span style="font-size:0.78rem; color:var(--text-muted);">No colleges yet — add them in Colleges.</span>';
    const linked = selM.size + selC.size;
    return `<details style="font-size:0.82rem; color:var(--text-secondary);">
      <summary style="cursor:pointer; font-weight:700;">Audience linking — ${linked ? `${linked} linked` : "everyone"} <span style="font-weight:500; color:var(--text-muted);">(modules only; License Exams are for all)</span></summary>
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-top:8px;">
        <div><div style="font-weight:700; margin-bottom:4px;">Majors</div>${majors}</div>
        <div><div style="font-weight:700; margin-bottom:4px;">Colleges</div>${colleges}</div>
      </div>
    </details>`;
  };

  function acSlug(value) {
    return String(value || "").toLowerCase().normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "").slice(0, 48) || "item";
  }

  function acUniqueId(prefix, seed, used) {
    const base = `${prefix}-${acSlug(seed)}`.slice(0, 64);
    let id = base;
    let n = 2;
    while (used.has(id)) id = `${base}-${n++}`;
    return id;
  }

  function acStatus(message, bad) {
    const el = document.getElementById("admin-colleges-status");
    if (!el) return;
    el.textContent = message || "";
    el.style.color = bad ? "var(--danger)" : "var(--accent-cyan)";
    if (message) setTimeout(() => { if (el.textContent === message) el.textContent = ""; }, 3500);
  }

  async function acPersist(message) {
    if (!collegeStructure || collegeSaving) return;
    collegeSaving = true;
    acStatus("Saving...");
    try {
      const res = await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "save_academic_structure", structure: collegeStructure }),
      });
      collegeStructure = res.structure;
      acStatus(message || "Saved.");
      acRenderColleges();
    } catch (e) {
      acStatus("Save failed: " + e.message, true);
      alert("Could not save college catalogue: " + e.message);
    } finally {
      collegeSaving = false;
    }
  }

  function acBankName(id) {
    const bank = collegeBanks.find((b) => b.id === id);
    return bank ? bank.name : id;
  }

  function acBankCheckboxes(college, kind) {
    const list = collegeBanks
      .filter((b) => (kind === "prep" ? b.kind === "exam_prep" : b.kind !== "exam_prep"))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const selected = new Set(kind === "prep" ? college.prepIds || [] : college.qbankIds || []);
    if (!list.length) {
      return `<div style="color:var(--text-muted);font-size:0.82rem;padding:8px 0;">No ${kind === "prep" ? "exam-prep" : "main"} banks available.</div>`;
    }
    return `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:6px;">${list.map((b) => `
      <label style="display:flex;align-items:center;gap:8px;padding:7px 9px;border:1px solid rgba(255,255,255,0.08);border-radius:7px;font-size:0.82rem;color:var(--text-secondary);cursor:pointer;">
        <input type="checkbox" data-ac-bank="${escapeHtml(b.id)}" data-ac-kind="${kind}" ${selected.has(b.id) ? "checked" : ""} style="accent-color:#22d3ee;">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(b.name)}</span>
        ${b.college ? `<span style="margin-left:auto;color:var(--text-muted);font-size:0.72rem;">${escapeHtml(b.college)}</span>` : ""}
      </label>`).join("")}</div>`;
  }

  function acRenderEditor(college) {
    if (!college) return "";
    return `
      <div style="margin:10px 0 4px;padding:14px;border:1px solid rgba(34,211,238,0.25);border-radius:10px;background:rgba(34,211,238,0.04);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;">
          <div style="font-weight:700;color:var(--text-primary);font-size:0.9rem;">Attach banks to ${escapeHtml(college.name)}</div>
          <button class="btn-dark-pill" onclick="window.adminCollegeCancelBanks()">Cancel</button>
        </div>
        <div style="font-size:0.72rem;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:var(--text-muted);margin:8px 0 5px;">Main QBanks</div>
        ${acBankCheckboxes(college, "main")}
        <div style="font-size:0.72rem;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:var(--text-muted);margin:14px 0 5px;">Exam Prep</div>
        ${acBankCheckboxes(college, "prep")}
        <div style="display:flex;gap:8px;margin-top:14px;">
          <button class="btn-action primary" style="padding:8px 18px;" onclick="window.adminCollegeSaveBanks('${escapeHtml(college.id)}')">Save attachments</button>
        </div>
      </div>`;
  }

  function acRenderColleges() {
    const box = document.getElementById("admin-colleges-content");
    if (!box) return;
    if (!collegeStructure) {
      box.innerHTML = '<div style="color:var(--text-muted);">Loading college catalogue...</div>';
      return;
    }
    const countries = collegeStructure.countries || [];
    const majors = collegeStructure.majors || [];
    const colleges = collegeStructure.colleges || [];
    const countryOptions = countries.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join("");
    const majorOptions = majors.map((m) => {
      const c = countries.find((x) => x.id === m.countryId);
      return `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}${c ? " — " + escapeHtml(c.name) : ""}</option>`;
    }).join("");

    const tree = countries.map((country) => {
      const cMajors = majors.filter((m) => m.countryId === country.id);
      const cColleges = colleges.filter((c) => c.countryId === country.id);
      const majorBlocks = cMajors.map((major) => {
        const mColleges = cColleges.filter((c) => c.majorId === major.id);
        const collegeRows = mColleges.map((college) => {
          const mainCount = (college.qbankIds || []).length;
          const prepCount = (college.prepIds || []).length;
          return `
            <div style="border:1px solid rgba(255,255,255,0.08);border-radius:8px;padding:10px 12px;background:rgba(255,255,255,0.02);">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <i data-lucide="school" style="width:15px;height:15px;color:#a78bfa;"></i>
                <span style="font-weight:600;color:var(--text-primary);">${escapeHtml(college.name)}</span>
                ${college.source === "user" ? '<span style="font-size:0.68rem;padding:2px 7px;border-radius:99px;background:rgba(251,191,36,0.15);color:#fbbf24;font-weight:700;">USER ADDED</span>' : ""}
                <span style="font-size:0.72rem;color:var(--text-muted);margin-left:auto;">${mainCount} main · ${prepCount} prep</span>
                <button class="btn-dark-pill" style="color:var(--accent-cyan);" onclick="window.adminCollegeEditBanks('${escapeHtml(college.id)}')">Banks</button>
                <button class="btn-dark-pill" style="color:var(--danger);" onclick="window.adminCollegeDelete('${escapeHtml(college.id)}')">Delete</button>
              </div>
              ${collegeEditingId === college.id ? acRenderEditor(college) : ""}
            </div>`;
        }).join("");
        return `
          <div style="margin:12px 0 0 14px;padding-left:14px;border-left:2px solid rgba(255,255,255,0.08);">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
              <i data-lucide="book-marked" style="width:14px;height:14px;color:#22d3ee;"></i>
              <span style="font-weight:700;color:var(--text-secondary);font-size:0.88rem;">${escapeHtml(major.name)}</span>
              <button class="btn-dark-pill" style="padding:3px 9px;font-size:0.7rem;" onclick="window.adminCollegeDeleteMajor('${escapeHtml(major.id)}')">Delete major</button>
            </div>
            ${collegeRows || '<div style="color:var(--text-muted);font-size:0.8rem;padding:4px 0 8px;">No colleges yet.</div>'}
          </div>`;
      }).join("");
      return `
        <div style="border:1px solid rgba(255,255,255,0.1);border-radius:12px;padding:14px 16px;background:rgba(255,255,255,0.025);">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
            <span style="font-size:1.05rem;">${country.code ? `<img src="https://flagcdn.com/${escapeHtml(country.code)}.svg" alt="" style="width:22px;border-radius:3px;">` : "🌍"}</span>
            <span style="font-weight:800;color:var(--text-primary);">${escapeHtml(country.name)}</span>
            <span style="font-size:0.72rem;color:var(--text-muted);">${cColleges.length} college${cColleges.length === 1 ? "" : "s"}</span>
            <button class="btn-dark-pill" style="color:var(--danger);margin-left:auto;padding:4px 10px;font-size:0.72rem;" onclick="window.adminCollegeDeleteCountry('${escapeHtml(country.id)}')">Delete country</button>
          </div>
          ${majorBlocks || '<div style="color:var(--text-muted);font-size:0.8rem;padding:6px 0 2px;">No majors yet.</div>'}
        </div>`;
    }).join("");

    box.innerHTML = `
      <div id="admin-colleges-status" style="min-height:18px;font-size:0.82rem;font-weight:600;margin-bottom:10px;"></div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px;margin-bottom:22px;">
        <div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:10px;padding:14px;">
          <div style="font-weight:700;color:var(--text-primary);margin-bottom:8px;">Add country</div>
          <input id="ac-country-name" class="login-input" placeholder="Country name" style="width:100%;margin-bottom:8px;">
          <div style="display:flex;gap:8px;">
            <input id="ac-country-code" class="login-input" placeholder="Flag code (eg: tn)" maxlength="2" style="width:130px;">
            <button class="btn-action primary" style="flex:1;" onclick="window.adminCollegeAddCountry()">Add</button>
          </div>
        </div>
        <div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:10px;padding:14px;">
          <div style="font-weight:700;color:var(--text-primary);margin-bottom:8px;">Add major</div>
          <select id="ac-major-country" class="login-input" style="width:100%;margin-bottom:8px;">${countryOptions}</select>
          <div style="display:flex;gap:8px;">
            <input id="ac-major-name" class="login-input" placeholder="Major name" style="flex:1;">
            <button class="btn-action primary" onclick="window.adminCollegeAddMajor()">Add</button>
          </div>
        </div>
        <div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:10px;padding:14px;">
          <div style="font-weight:700;color:var(--text-primary);margin-bottom:8px;">Add college</div>
          <select id="ac-college-major" class="login-input" style="width:100%;margin-bottom:8px;">${majorOptions || '<option value="">Create a major first</option>'}</select>
          <div style="display:flex;gap:8px;">
            <input id="ac-college-name" class="login-input" placeholder="College name" style="flex:1;">
            <button class="btn-action primary" onclick="window.adminCollegeAddCollege()">Add</button>
          </div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:12px;">${tree || '<div style="color:var(--text-muted);">No countries yet.</div>'}</div>`;

    if (window.lucide && window.lucide.createIcons) {
      try { window.lucide.createIcons(); } catch (_) {}
    }
  }

  window.loadAdminColleges = async function () {
    const box = document.getElementById("admin-colleges-content");
    if (!box) return;
    box.innerHTML = '<div style="color:var(--text-muted);padding:16px;">Loading college catalogue...</div>';
    try {
      const [ac, qb] = await Promise.all([
        api("/api/admin?action=get_academic_structure", { method: "GET" }),
        api("/api/admin?action=list_qbanks", { method: "GET" }),
      ]);
      collegeStructure = ac.structure;
      collegeBanks = qb.qbanks || [];
      if (collegeEditingId && !(collegeStructure.colleges || []).some((c) => c.id === collegeEditingId)) {
        collegeEditingId = "";
      }
      acRenderColleges();
    } catch (e) {
      box.innerHTML = `<div style="color:var(--danger);padding:16px;">Could not load colleges: ${escapeHtml(e.message)}</div>`;
    }
  };

  window.adminCollegeAddCountry = function () {
    if (!collegeStructure) return;
    const nameEl = document.getElementById("ac-country-name");
    const codeEl = document.getElementById("ac-country-code");
    const name = (nameEl.value || "").trim();
    if (name.length < 2) return alert("Enter a country name.");
    const used = new Set((collegeStructure.countries || []).map((c) => c.id));
    const code = (codeEl.value || "").trim().toLowerCase().replace(/[^a-z]/g, "").slice(0, 2);
    let id = code || acSlug(name);
    if (used.has(id)) id = acUniqueId("country", name, used);
    collegeStructure.countries.push({ id, name, code, source: "admin" });
    nameEl.value = "";
    codeEl.value = "";
    acPersist("Country added.");
  };

  window.adminCollegeAddMajor = function () {
    if (!collegeStructure) return;
    const countryId = (document.getElementById("ac-major-country") || {}).value || "";
    const nameEl = document.getElementById("ac-major-name");
    const name = (nameEl.value || "").trim();
    if (!countryId) return alert("Add a country first.");
    if (name.length < 2) return alert("Enter a major name.");
    const used = new Set((collegeStructure.majors || []).map((m) => m.id));
    collegeStructure.majors.push({ id: acUniqueId("major", `${countryId}-${name}`, used), countryId, name, source: "admin" });
    nameEl.value = "";
    acPersist("Major added.");
  };

  window.adminCollegeAddCollege = function () {
    if (!collegeStructure) return;
    const majorId = (document.getElementById("ac-college-major") || {}).value || "";
    const nameEl = document.getElementById("ac-college-name");
    const name = (nameEl.value || "").trim();
    if (!majorId) return alert("Add a major first.");
    if (name.length < 2) return alert("Enter a college name.");
    const major = collegeStructure.majors.find((m) => m.id === majorId);
    if (!major) return alert("That major no longer exists.");
    const used = new Set((collegeStructure.colleges || []).map((c) => c.id));
    collegeStructure.colleges.push({
      id: acUniqueId("college", `${majorId}-${name}`, used),
      countryId: major.countryId,
      majorId,
      name,
      qbankIds: [],
      prepIds: [],
      source: "admin",
    });
    nameEl.value = "";
    acPersist("College added.");
  };

  window.adminCollegeDeleteCountry = function (id) {
    if (!collegeStructure || !confirm("Delete this country and all of its majors and colleges?")) return;
    const removedCollegeIds = collegeStructure.colleges.filter((c) => c.countryId === id).map((c) => c.id);
    collegeStructure.colleges = collegeStructure.colleges.filter((c) => c.countryId !== id);
    collegeStructure.majors = collegeStructure.majors.filter((m) => m.countryId !== id);
    collegeStructure.countries = collegeStructure.countries.filter((c) => c.id !== id);
    if (removedCollegeIds.includes(collegeEditingId)) collegeEditingId = "";
    acPersist("Country deleted.");
  };

  window.adminCollegeDeleteMajor = function (id) {
    if (!collegeStructure || !confirm("Delete this major and its colleges?")) return;
    const removedCollegeIds = collegeStructure.colleges.filter((c) => c.majorId === id).map((c) => c.id);
    collegeStructure.colleges = collegeStructure.colleges.filter((c) => c.majorId !== id);
    collegeStructure.majors = collegeStructure.majors.filter((m) => m.id !== id);
    if (removedCollegeIds.includes(collegeEditingId)) collegeEditingId = "";
    acPersist("Major deleted.");
  };

  window.adminCollegeDelete = function (id) {
    if (!collegeStructure || !confirm("Delete this college?")) return;
    collegeStructure.colleges = collegeStructure.colleges.filter((c) => c.id !== id);
    if (collegeEditingId === id) collegeEditingId = "";
    acPersist("College deleted.");
  };

  window.adminCollegeEditBanks = function (id) {
    collegeEditingId = collegeEditingId === id ? "" : id;
    acRenderColleges();
  };

  window.adminCollegeCancelBanks = function () {
    collegeEditingId = "";
    acRenderColleges();
  };

  window.adminCollegeSaveBanks = function (id) {
    if (!collegeStructure) return;
    const college = collegeStructure.colleges.find((c) => c.id === id);
    if (!college) return;
    const main = [];
    const prep = [];
    document.querySelectorAll("[data-ac-bank]").forEach((el) => {
      if (!el.checked) return;
      const bankId = el.getAttribute("data-ac-bank");
      if (el.getAttribute("data-ac-kind") === "prep") prep.push(bankId);
      else main.push(bankId);
    });
    college.qbankIds = main;
    college.prepIds = prep;
    collegeEditingId = "";
    acPersist("Bank attachments saved.");
  };

  window.adminLibraryBackfill = async function (btn) {
    if (!window.__adminLibraryBank) return;
    if (!confirm("Scan every question once to seed the concepts digest? After this, exports cost 1 read.")) return;
    const orig = btn ? btn.innerHTML : "";
    if (btn) { btn.disabled = true; btn.textContent = "Backfilling…"; }
    try {
      const res = await api("/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "backfill_concepts_digest", qbankId: window.__adminLibraryBank }),
      });
      alert(`Digest seeded: ${res.withConcepts} concepts from ${res.total} questions. Exports are now 1 read.`);
    } catch (e) {
      alert("Backfill failed: " + e.message);
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = orig; }
    }
  };

})();
