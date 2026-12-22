/* GeoNerd (was placez / worldz): click or type the country, state or province you're asked for.
 *
 * Rendering: two stacked <canvas> layers.
 *   #base  the map itself (country fills + orange outlines). Redrawn only when you zoom/pan,
 *          resize, or a country changes colour.
 *   #top   everything that moves or flashes: hover tint, wrong/reveal flashes, dots for tiny
 *          countries, labels, ping rings. Cheap to redraw every frame.
 */
(() => {
  "use strict";

  const D = window.WORLDZ_DATA; // real Natural Earth outlines + country list (see scripts/build-data.mjs)
  const R = 6371.0088; // km
  const SMALL_KM2 = 100000; // "small" = under 100,000 km²
  const DOT_PX = 10; // countries drawn smaller than this on screen become clickable dots
  const LO_K = 2.5; // below this zoom the simplified outlines are used
  const HD_K = 4; // from this zoom on, the detailed 1:10m outlines are used (once they have loaded)
  const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

  const MODES = [
    { id: "world", name: "World", box: [-179.9, -56, 179.9, 84] },
    { id: "Africa", name: "Africa", box: [-26, -36, 56, 38] },
    { id: "Asia", name: "Asia", box: [25, -12, 146, 77] },
    { id: "Europe", name: "Europe", box: [-25, 34, 45, 72] },
    { id: "North America", name: "North America", box: [-168, 6, -50, 80] },
    { id: "South America", name: "South America", box: [-82, -56, -34, 13] },
    { id: "Oceania", name: "Oceania", box: [110, -50, 208, 22] },
  ];
  const SIZES = [
    { id: "all", name: "All", sub: "every country" },
    { id: "small", name: "Small", sub: "under 100,000 km²" },
    { id: "big", name: "Big", sub: "100,000 km² and up" },
  ];
  const LEVELS = [
    { id: "easy", name: "Easy", fill: true, tries: 3, desc: "Found countries fill in and are labelled. 3 guesses each." },
    { id: "medium", name: "Medium", fill: true, tries: 1, desc: "Found countries fill in and are labelled. 1 guess each." },
    { id: "hard", name: "Hard", fill: false, tries: 3, desc: "Nothing fills in, so remember what you've done. 3 guesses each." },
    { id: "expert", name: "Expert", fill: false, tries: 1, desc: "Nothing fills in. 1 guess each." },
  ];

  const $ = (s) => document.querySelector(s);
  const stage = $("#stage");
  const baseCv = $("#base");
  const topCv = $("#top");
  const bctx = baseCv.getContext("2d");
  const tctx = topCv.getContext("2d");
  const hitCtx = document.createElement("canvas").getContext("2d");
  const cursorEl = $("#cursor");
  const pillEl = $("#pill");

  // Everything in the Hints dropdown. Each one can be switched on or off.
  const HINTS = [
    { group: "Help while you play" },
    { id: "label", t: "Name under the pointer", s: "The country to find follows your mouse. It's always shown at the top as well." },
    { id: "arrow", t: "Direction arrow", s: "After a wrong guess, an arrow points toward the answer and shows how far off you were (3-guess levels)." },
    { id: "neighbours", t: "Neighbour outline", s: "On your last guess, outlines the countries that border the answer. Islands have none (3-guess levels)." },
    { id: "fly", t: "Fly to the answer", s: "When you miss, the map zooms to the country, then back." },
    { id: "retry", t: "Missed countries come back", s: "They're asked again later in the round. Your score keeps the first try." },
    { id: "tints", t: "Region tints", s: "A faint colour per region, like West Africa or the Caribbean." },
    { id: "dots", t: "Dots for small countries", s: "Tiny countries show as a clickable dot until you zoom in. Key: D." },
    { group: "Extras" },
    { id: "streak", t: "Streak and best scores", s: "Your streak while playing, and your best score and time on each map." },
  ];
  // (borders live in View; sound has its own button)
  const HINT_DEFAULTS = { label: true, arrow: false, neighbours: false, fly: true, retry: false, tints: false, dots: true, streak: true, borders: true };

  // ---------- settings (remembered, but the app works without storage) ----------
  const CONTINENTS = MODES.filter((m) => m.id !== "world").map((m) => m.id);
  // places: "countries" (independent countries only), "both" (plus territories & dependencies) or "territories"
  const PLACES = ["countries", "both", "territories"];
  // subject: "countries" or "states" (states & provinces of the chosen countries)
  // answer: "click" the place you're asked for, or "type" the name of the place that's outlined
  // sel: what's on the map, kept separately for each subject: whole continents plus any countries you add by name or click
  const STATES_INDEX = window.GEONERD_STATES_INDEX || {}; // country id -> number of states/provinces we have
  const hasStates = (id) => !!STATES_INDEX[id];
  const ALL_IDS = new Set(D.countries.map((c) => c.id));
  const DEF_SEL = () => ({ countries: { continents: [...CONTINENTS], custom: [] }, states: { continents: [], custom: ["USA"] } });
  // mapStyle: "classic" (flat colours) or "real" (satellite imagery, like a real globe)
  const DEFAULTS = { continents: [...CONTINENTS], size: "all", level: "easy", view: "flat", places: "countries", subject: "countries", answer: "click", mapStyle: "classic", sound: true };
  let settings = { ...DEFAULTS, hints: { ...HINT_DEFAULTS }, sel: DEF_SEL() };
  const cleanSel = (x, subject) => {
    const d = DEF_SEL()[subject];
    if (!x || typeof x !== "object") return d;
    const continents = Array.isArray(x.continents) ? x.continents.filter((c) => CONTINENTS.includes(c)) : d.continents;
    const custom = Array.isArray(x.custom) ? [...new Set(x.custom.filter((id) => ALL_IDS.has(id) && (subject !== "states" || hasStates(id))))] : d.custom;
    return continents.length || custom.length ? { continents, custom } : d;
  };
  try {
    const saved = JSON.parse(localStorage.getItem("geonerd-settings") || localStorage.getItem("worldz-settings") || "null");
    if (saved && SIZES.some((s) => s.id === saved.size) && LEVELS.some((l) => l.id === saved.level)) {
      const hints = { ...HINT_DEFAULTS, ...(saved.hints || {}) };
      if (saved.dots === false) hints.dots = false; // older saved setting
      if (!saved.hintsV3) { hints.arrow = false; hints.neighbours = false; } // one-time: arrow + neighbour outline default to off
      let continents = Array.isArray(saved.continents) ? saved.continents.filter((c) => CONTINENTS.includes(c)) : saved.mode && saved.mode !== "world" && CONTINENTS.includes(saved.mode) ? [saved.mode] : [...CONTINENTS];
      if (!continents.length) continents = [...CONTINENTS];
      const sel = DEF_SEL();
      sel.countries = saved.sel ? cleanSel(saved.sel.countries, "countries") : { continents, custom: [] };
      if (saved.sel) sel.states = cleanSel(saved.sel.states, "states");
      settings = { size: saved.size, level: saved.level, view: saved.view === "globe" ? "globe" : "flat", places: PLACES.includes(saved.places) ? saved.places : "countries", subject: saved.subject === "states" ? "states" : "countries", answer: saved.answer === "type" ? "type" : "click", mapStyle: saved.mapStyle === "real" ? "real" : "classic", sound: saved.sound !== false, hints, sel };
    }
  } catch (e) {}
  // the selection for whatever you're learning now
  const curSel = () => settings.sel[settings.subject];
  const isStates = () => settings.subject === "states";
  const isType = () => settings.answer === "type";
  const isReal = () => settings.mapStyle === "real" && satOk;
  let satOk = true; // set false if the satellite layer can't run (no WebGL at all)
  const isGlobe = () => settings.view === "globe";
  const hint = (id) => !!settings.hints[id];
  const saveSettings = () => {
    try {
      localStorage.setItem("geonerd-settings", JSON.stringify({ ...settings, hintsV3: true }));
    } catch (e) {}
  };

  // ---------- data helpers ----------
  const polyCache = new WeakMap();
  function polyInfo(coords) {
    let i = polyCache.get(coords);
    if (!i) {
      const poly = { type: "Polygon", coordinates: coords };
      i = { poly, area: d3.geoArea(poly) * R * R, centroid: null };
      polyCache.set(coords, i);
    }
    return i;
  }
  const polysOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);
  const modeOf = (id) => MODES.find((m) => m.id === id);
  const levelOf = (id) => LEVELS.find((l) => l.id === id);
  // A selection is any set of continents; all of them is "World".
  const isWorld = (list) => list.length === CONTINENTS.length;
  const sizeOk = (c, size) => size === "all" || (size === "small" ? c.area < SMALL_KM2 : c.area >= SMALL_KM2);
  const placeOk = (c, places) => places === "both" || (places === "territories" ? !!c.territory : !c.territory);
  const poolFor = (list, size, places = settings.places) => D.countries.filter((c) => placeOk(c, places) && (isWorld(list) || c.continents.some((x) => list.includes(x))) && sizeOk(c, size));
  const countryOf = new Map(D.countries.map((c) => [c.id, c]));
  const inConts = (c, list) => isWorld(list) || c.continents.some((x) => list.includes(x));
  // Countries mode: the countries in the round. Continents follow the size / territory filters;
  // countries you added yourself are always in.
  function countryPool(sel = curSel(), size = settings.size, places = settings.places) {
    const ids = new Set(poolFor(sel.continents, size, places).map((c) => c.id));
    for (const id of sel.custom) ids.add(id);
    return [...ids];
  }
  // Countries whose states / provinces are on the map (states mode).
  function stateCountries(sel = settings.sel.states) {
    const ids = new Set();
    if (sel.continents.length) for (const c of D.countries) if (hasStates(c.id) && inConts(c, sel.continents)) ids.add(c.id);
    for (const id of sel.custom) if (hasStates(id)) ids.add(id);
    return [...ids];
  }
  // How many places a round will have.
  const poolCount = () => (isStates() ? stateCountries().reduce((a, id) => a + STATES_INDEX[id], 0) : countryPool().length);
  // countries that are "on" the map at all (the rest are drawn as quiet background)
  function selCountrySet() {
    const sel = curSel();
    const ids = new Set(sel.custom);
    if (sel.continents.length) for (const c of D.countries) if (inConts(c, sel.continents)) ids.add(c.id);
    return ids;
  }
  // what a round is made of, in words
  const placesNoun = (n, places = settings.places) => (isStates() ? (n === 1 ? "state / province" : "states & provinces") : places === "countries" ? (n === 1 ? "country" : "countries") : places === "territories" ? (n === 1 ? "territory" : "territories") : n === 1 ? "place" : "places");
  const contName = (list) => (isWorld(list) ? "World" : CONTINENTS.filter((c) => list.includes(c)).map((c) => modeOf(c).name).join(" + "));
  function selectionName(sel = curSel()) {
    const parts = [];
    if (sel.continents.length) parts.push(contName(sel.continents));
    const names = sel.custom.map((id) => countryOf.get(id).name);
    if (names.length) parts.push(names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", "));
    return parts.join(" + ") || "Nothing picked";
  }
  const selectionKey = (sel = curSel()) => (isWorld(sel.continents) ? "world" : [...sel.continents].sort().join("+")) + (sel.custom.length ? "&" + [...sel.custom].sort().join("+") : "");
  // lon/lat box around a country's main land (tiny far-off islands, like the Aleutians, are left out)
  const boxCache = new Map();
  function countryBox(id) {
    if (boxCache.has(id)) return boxCache.get(id);
    const c = countryOf.get(id);
    let b;
    if (c.geometry) {
      const polys = polysOf(c.geometry);
      const big = Math.max(...polys.map((p) => polyInfo(p).area));
      const keep = polys.filter((p) => polyInfo(p).area >= big * 0.001);
      const bb = d3.geoBounds({ type: "MultiPolygon", coordinates: keep });
      b = [bb[0][0], bb[0][1], bb[1][0] < bb[0][0] ? bb[1][0] + 360 : bb[1][0], bb[1][1]];
    } else b = [c.latlng[1] - 2, c.latlng[0] - 2, c.latlng[1] + 2, c.latlng[0] + 2];
    // keep small countries from filling the whole screen
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    const half = Math.max(b[2] - b[0], (b[3] - b[1]) * 1.4, 3) / 2;
    b = [Math.min(b[0], cx - half), Math.max(-85, Math.min(b[1], cy - half / 1.4)), Math.max(b[2], cx + half), Math.min(85, Math.max(b[3], cy + half / 1.4))];
    boxCache.set(id, b);
    return b;
  }
  // The area to start on: the smallest lon/lat box around the chosen continents and countries.
  function startBox(sel = curSel()) {
    if (isWorld(sel.continents)) return MODES[0].box;
    const boxes = sel.continents.map((id) => modeOf(id).box).concat(sel.custom.map(countryBox));
    return boxesBox(boxes);
  }
  function boxesBox(boxes) {
    if (!boxes.length) return MODES[0].box;
    if (boxes.length === 1) return boxes[0];
    const covered = new Array(360).fill(false);
    let s = 90,
      n = -90;
    for (const box of boxes) {
      const [w, bs, e, bn] = box;
      s = Math.min(s, bs);
      n = Math.max(n, bn);
      for (let x = Math.floor(w); x < Math.ceil(e); x++) covered[(((x + 180) % 360) + 360) % 360] = true;
    }
    // the widest stretch of longitude nobody uses is where the map gets cut
    let best = 0,
      bestEnd = 0;
    for (let i = 0; i < 720; i++) {
      let len = 0;
      while (len < 360 && !covered[(i + len) % 360]) len++;
      if (len > best) {
        best = len;
        bestEnd = i + len;
      }
      i += len;
    }
    if (best < 40) return MODES[0].box; // the choice wraps almost all the way round
    const start = (bestEnd % 360) - 180;
    return [start, s, start + (360 - best), n];
  }

  // (moved up: polygon helpers are used by countryBox)


  // Real-world centre of each place's main landmass, for "how far off" distances.
  const anchorCache = new WeakMap();
  function anchorOf(c) {
    let a = anchorCache.get(c);
    if (!a) {
      if (c.geometry) {
        const big = polysOf(c.geometry).reduce((a, p) => (polyInfo(p).area > polyInfo(a).area ? p : a));
        a = d3.geoCentroid(polyInfo(big).poly);
      } else a = [c.latlng[1], c.latlng[0]];
      anchorCache.set(c, a);
    }
    return a;
  }
  const distanceKm = (a, b) => d3.geoDistance(anchorOf(items.get(a).c), anchorOf(items.get(b).c)) * R;

  // One soft colour per sub-region (or per country, on a states map), for the region tints.
  const TINTS = ["#ff5e3a", "#4e6bff", "#2e9e72", "#e2b100", "#7a5cff", "#14a3b8", "#d6447f", "#b0492e", "#8fbf3a", "#c77dff"];
  const regionTint = new Map([...new Set(D.countries.map((c) => c.subregion))].sort().map((r, i) => [r, TINTS[i % TINTS.length]]));
  const tintOf = (sub) => {
    if (!regionTint.has(sub)) regionTint.set(sub, TINTS[regionTint.size % TINTS.length]);
    return regionTint.get(sub);
  };

  // ---------- what you're asked about: countries, or the states & provinces of the chosen countries ----------
  let U = D.countries; // the places on the map right now
  let unitsStates = false; // U holds states rather than countries
  // Four soft shades of land, spread so places that share a border get different ones
  // (greedy colouring over the real border list). Same for everyone, so it gives nothing away.
  let shadeOf = new Map();
  function setUnits(list, states) {
    U = list;
    unitsStates = states;
    shadeOf = new Map();
    for (const c of [...list].sort((a, b) => (b.neighbors || []).length - (a.neighbors || []).length)) {
      const taken = new Set((c.neighbors || []).map((n) => shadeOf.get(n)));
      let i = 0;
      while (taken.has(i) && i < 3) i++;
      shadeOf.set(c.id, i);
    }
    // the same name in two countries (Punjab, La Rioja ...): say which one
    if (states) {
      const count = new Map();
      for (const u of list) count.set(u.base, (count.get(u.base) || 0) + 1);
      for (const u of list) u.name = count.get(u.base) > 1 ? `${u.base} (${countryOf.get(u.country).name})` : u.base;
    }
  }
  setUnits(D.countries, false);

  // States & provinces: data/states/XXX.js (one small TopoJSON per country), loaded when first needed.
  const statesCache = new Map(); // country id -> [units]
  const statesLoading = new Map();
  function loadStates(cid) {
    if (statesCache.has(cid)) return Promise.resolve();
    if (statesLoading.has(cid)) return statesLoading.get(cid);
    const pr = loadScript(`data/states/${cid}.js`)
      .then(() => {
        const topo = (window.GEONERD_STATES || {})[cid];
        const c = countryOf.get(cid);
        const geoms = topo.objects.s.geometries;
        const units = geoms.map((gm, j) => {
          const p = gm.properties;
          const f = topojson.feature(topo, gm);
          return {
            id: `${cid}:${j}`,
            base: p.n,
            name: p.n,
            aliases: p.a || [],
            kind: p.t || "",
            country: cid,
            continents: c.continents,
            subregion: c.name,
            flag: c.flag,
            area: p.ar || 1,
            latlng: p.ll,
            geometry: f.geometry ? fixWinding(f.geometry) : null,
            neighbors: (p.nb || []).map((k) => `${cid}:${k}`),
          };
        });
        statesCache.set(cid, units);
      })
      .catch(() => statesCache.set(cid, []))
      .finally(() => statesLoading.delete(cid));
    statesLoading.set(cid, pr);
    return pr;
  }
  // Make U match the menu choices (loading any states needed). Resolves false if a newer call took over.
  let unitsGen = 0;
  async function refreshUnits() {
    const gen = ++unitsGen;
    if (!isStates()) {
      if (unitsStates || U !== D.countries) setUnits(D.countries, false);
      return true;
    }
    const cids = stateCountries();
    const missing = cids.filter((id) => !statesCache.has(id));
    if (missing.length) {
      const t = setTimeout(() => ($("#loading").hidden = false), 150);
      await Promise.all(missing.map(loadStates));
      clearTimeout(t);
      $("#loading").hidden = true;
    }
    if (gen !== unitsGen) return false;
    setUnits(cids.flatMap((id) => statesCache.get(id) || []), true);
    return true;
  }
  // countries drawn as background on a states map
  const ctxGeoms = () => (unitsStates ? D.context.map((x) => x.geometry).concat(D.countries.filter((c) => c.geometry).map((c) => c.geometry)) : D.context.map((x) => x.geometry));
  // detailed 1:10m outlines exist for countries only
  const hdOk = () => HD && !unitsStates;

  // ---------- detailed outlines (data/world-hi.js, ~1 MB gzipped), fetched in the background ----------
  let HD = null;
  function loadScript(src) {
    return new Promise((ok, fail) => {
      const el = document.createElement("script");
      el.src = src;
      el.onload = ok;
      el.onerror = fail;
      document.head.appendChild(el);
    });
  }
  function loadHd() {
    if (loadHd.started) return;
    loadHd.started = true;
    Promise.all([window.topojson ? null : loadScript("vendor/topojson-client.min.js"), loadScript("data/world-hi.js")])
      .then(() => {
        const h = window.WORLDZ_HI;
        const geoms = h.topo.objects.countries.geometries;
        const geomOf = (idx) => fixWinding(idx.length > 1 ? topojson.merge(h.topo, idx.map((i) => geoms[i])) : topojson.feature(h.topo, geoms[idx[0]]).geometry);
        HD = { countries: h.countries, context: h.context, geomOf };
        warmHd();
        glBuildHd();
        request(true);
      })
      .catch(() => {}); // no detailed outlines: the 1:50m ones carry on
  }
  // d3 reads a polygon wound the wrong way as "the whole globe except this shape"; a few
  // 1:10m pieces (in the Maldives) come out like that, which painted the whole sea grey.
  function fixWinding(g) {
    if (!g) return g;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
    for (const p of polys) if (d3.geoArea({ type: "Polygon", coordinates: p }) > 2 * Math.PI) p.forEach((ring) => ring.reverse());
    return g;
  }
  function buildHd(it) {
    const idx = HD.countries[it.c.id];
    it.hd = idx ? new Path2D(hdPath({ type: "Feature", geometry: HD.geomOf(idx) }) || "") : null;
  }
  // Build the detailed outlines a few at a time while the browser is idle, so zooming in
  // never stalls on them.
  function warmHd() {
    if (!hdOk() || !proj || gl) return; // the WebGL map builds its own; outlines for clicks are made when needed
    const gen = ++warmHd.gen;
    const todo = [...items.values()].filter((it) => it.hi && it.hd === undefined);
    const idle = window.requestIdleCallback || ((f) => setTimeout(() => f({ timeRemaining: () => 8 }), 16));
    const step = (dl) => {
      if (gen !== warmHd.gen) return; // the map was rebuilt
      while (todo.length && dl.timeRemaining() > 2) {
        const it = todo.pop();
        if (it.hd === undefined) buildHd(it);
      }
      if (todo.length) idle(step);
      else if (transform.k >= HD_K) request(true);
    };
    idle(step);
  }
  warmHd.gen = 0;
  // While you're zooming or dragging, the lighter 1:50m outlines are drawn; the detailed ones
  // come in once the map stops moving.
  let moving = false,
    settleTimer = 0;
  // The outline to draw or hit-test for a country at zoom k.
  function pathFor(it, k) {
    if (k < LO_K) return it.lo;
    if (k >= HD_K && hdOk() && !moving) {
      if (it.hd === undefined) buildHd(it);
      if (it.hd) return it.hd;
    }
    return it.hi;
  }
  let hdCtx = null;
  function hdContext() {
    if (!hdCtx) {
      hdCtx = [];
      for (const i of HD.context) {
        const feat = { type: "Feature", geometry: HD.geomOf([i]) };
        const str = hdPath(feat);
        if (!str) continue;
        const bb = d3.geoPath(proj).bounds(feat);
        hdCtx.push({ hd: new Path2D(str), bb: [bb[0][0], bb[0][1], bb[1][0], bb[1][1]] });
      }
    }
    return hdCtx;
  }

  // ---------- colours (read from the CSS tokens so light/dark and the Pebblez palette stay in one place) ----------
  let colors = {};
  function readColors() {
    const cs = getComputedStyle(document.documentElement);
    const g = (n) => cs.getPropertyValue(n).trim();
    colors = {
      land: g("--land"),
      shades: [g("--land"), g("--land-2"), g("--land-3"), g("--land-4")],
      ctx: g("--land-ctx"),
      stroke: g("--land-stroke"),
      ocean: g("--ocean"),
      t1: g("--good-1"),
      t2: g("--good-2"),
      t3: g("--good-3"),
      missed: g("--bad"),
      wrong: g("--destructive"),
      accent: g("--accent"),
      dot: g("--dot"),
      dotHover: g("--foreground"),
      tint: g("--hover-tint"),
      coral: g("--coral"),
      target: g("--target"),
      dark: document.documentElement.classList.contains("dark"),
    };
    // Realistic map: the imagery shows through, so land is see-through and everything else is a wash on top.
    if (isReal()) {
      Object.assign(colors, {
        land: "rgba(0,0,0,0)",
        shades: ["rgba(0,0,0,0)", "rgba(0,0,0,0)", "rgba(0,0,0,0)", "rgba(0,0,0,0)"],
        ctx: "rgba(0,0,0,0)",
        quiet: "rgba(4,8,18,0.5)",
        stroke: "rgba(255,255,255,0.55)",
        t1: "rgba(70,200,140,0.62)",
        t2: "rgba(50,160,110,0.66)",
        t3: "rgba(35,120,85,0.7)",
        missed: "rgba(235,80,70,0.62)",
        target: "rgba(255,206,60,0.6)",
        tint: "rgba(255,255,255,0.2)",
        dot: "#f4f1e8",
      });
    } else colors.quiet = colors.ctx;
  }
  const resultColor = (r) => (r.ok ? colors["t" + Math.min(3, r.tries)] : colors.missed);
  // land colour of a place: its result, quiet background, or one of four shades (one plain shade with borders off,
  // so a borderless map really gives nothing away)
  // In type mode the place to name is painted into the map itself, so it moves and zooms exactly with it.
  const isTypeTarget = (it) => screen === "play" && isType() && game && game.i < game.queue.length && it.c.id === game.queue[game.i] && !game.busy;
  const landColor = (it) => (isTypeTarget(it) ? colors.target : it.shown ? resultColor(it.shown) : it.quiet ? colors.quiet : hint("borders") ? colors.shades[shadeOf.get(it.c.id) || 0] : colors.land);
  const tinted = (it) => hint("tints") && !it.shown && !it.quiet && !isReal() && !isTypeTarget(it);
  // context shapes: quiet on a realistic states map (other countries), invisible otherwise there
  const ctxColor = () => (isReal() && unitsStates ? colors.quiet : colors.ctx);

  // ---------- map ----------
  let W = 0,
    H = 0,
    dpr = 1,
    proj = null,
    hdPath = null,
    transform = d3.zoomIdentity,
    zoomBehavior = null;
  let items = new Map(); // country id -> item
  let poolItems = []; // clickable countries
  let dotItems = []; // pool countries that can show as a dot
  let ctxShapes = []; // territories etc, not clickable
  const active = new Set(); // items with a running flash / label / shake
  let pings = []; // { id, t0 }
  let stageRect = { left: 0, top: 0, width: 0, height: 0 };
  let hover = null;

  // Outline simplifier for the zoomed-out view: drops points closer than `tol` px to the last kept one.
  function lowRes(projection, tol) {
    let s = "",
      lx = 0,
      ly = 0;
    const t2 = tol * tol;
    const sink = {
      moveTo(x, y) {
        s += "M" + x.toFixed(1) + " " + y.toFixed(1);
        lx = x;
        ly = y;
      },
      lineTo(x, y) {
        const dx = x - lx,
          dy = y - ly;
        if (dx * dx + dy * dy >= t2) {
          s += "L" + x.toFixed(1) + " " + y.toFixed(1);
          lx = x;
          ly = y;
        }
      },
      closePath() {
        s += "Z";
      },
      arc() {},
      rect() {},
    };
    const gp = d3.geoPath(projection, sink);
    return (feat) => {
      s = "";
      gp(feat);
      return s;
    };
  }

  // Drawing resolution. Starts at the screen's pixel density (max 2) and steps down automatically
  // if frames come out slow while panning/zooming, so slower machines stay smooth.
  let dprCap = Math.min(2, window.devicePixelRatio || 1);
  function sizeCanvases() {
    dpr = dprCap;
    for (const c of [baseCv, topCv, glCv, sat && sat.cv]) {
      if (!c) continue;
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
    }
    if (sat) sat.key = "";
  }
  let lastFrame = 0,
    slowFrames = 0;
  function watchFrameRate(now) {
    const dt = now - lastFrame;
    lastFrame = now;
    if (dt > 120 || dt <= 0) return; // idle gap, not a gesture
    slowFrames = dt > 30 ? slowFrames + 1 : Math.max(0, slowFrames - 1);
    if (slowFrames >= 10 && dprCap > 1) {
      slowFrames = 0;
      dprCap = Math.max(1, dprCap - 0.5);
      sizeCanvases();
      dirtyBase = true;
    }
  }

  const millerRaw = (l, p) => [l, 1.25 * Math.log(Math.tan(Math.PI / 4 + 0.4 * p))];
  millerRaw.invert = (x, y) => [x, 2.5 * Math.atan(Math.exp(0.8 * y)) - 0.625 * Math.PI];

  // ---------- globe ----------
  let globeView = null, // { rot: [λ, φ], zoom } where you are now
    globeSpawn = null, // where this map started (the reset button goes back here)
    globeR = 200,
    globeMoving = false;
  const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
  function spawnGlobe(w, s, e, n) {
    const cx = (w + e) / 2,
      cy = clampN((s + n) / 2, -60, 60);
    const world = e - w > 300;
    let r = 0;
    for (const p of [
      [w, s],
      [w, n],
      [e, s],
      [e, n],
      [cx, s],
      [cx, n],
      [w, cy],
      [e, cy],
    ])
      r = Math.max(r, d3.geoDistance([cx, cy], p));
    const zoom = world ? 1 : clampN(0.95 / Math.sin(Math.min(r, Math.PI / 2)), 1, 6);
    return { rot: [-cx, world ? -15 : -cy], zoom };
  }
  const sea = $("#sea");
  function placeSea() {
    const r = proj.scale();
    sea.style.width = sea.style.height = 2 * r + "px";
    sea.style.transform = `translate(${W / 2 - r}px, ${H / 2 - r}px)`;
  }

  function buildMap() {
    if (typeof stopGlide === "function") stopGlide();
    const rect = topCv.getBoundingClientRect(); // the canvas sits inside the stage's 1px border
    stageRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    W = Math.max(280, rect.width);
    H = Math.max(280, rect.height);
    sizeCanvases();
    items = new Map();
    poolItems = [];
    dotItems = [];
    ctxShapes = [];
    active.clear();
    pings = [];
    hover = null;

    const [w, s, e, n] = startBox();
    const globe = isGlobe();
    stage.classList.toggle("globe", globe);
    const zh = document.querySelector("#hud-bottom .hint");
    if (zh) zh.textContent = globe ? "Scroll to zoom · drag to spin" : "Scroll to zoom · drag to pan";
    const pts = [];
    for (let x = w; x <= e; x += (e - w) / 24) for (const y of [s, n]) pts.push([x, y]);
    for (let y = s; y <= n; y += (n - s) / 12) for (const x of [w, e]) pts.push([x, y]);
    const outline = { type: "MultiPoint", coordinates: pts };
    const top = screen === "menu" ? 20 : 76;
    const bottom = top; // equal margins keep the map centred, so the pan limit matches its starting position
    if (globe) {
      // Globe: orthographic, centred on the chosen area. Dragging spins it (see "globe" below).
      if (!globeView) globeView = globeSpawn = spawnGlobe(w, s, e, n);
      globeR = Math.min(W - 32, H - top - bottom) / 2;
      proj = d3.geoOrthographic().clipAngle(90).precision(0.2).rotate(globeView.rot).scale(globeR * globeView.zoom).translate([W / 2, H / 2]);
      placeSea();
    } else {
      // Flat map: Miller cylindrical (a rectangle, like Mercator but less stretched near the poles).
      proj = d3.geoProjection(millerRaw).rotate([-(w + e) / 2, 0]);
      proj.fitExtent(
        [
          [16, top],
          [W - 16, H - bottom],
        ],
        outline,
      );
    }
    if (quickFor !== U) {
      quickGeo = null;
      quickFor = U;
    }
    const hiPath = d3.geoPath(proj).digits(2);
    hdPath = d3.geoPath(proj).digits(3);
    hdCtx = null;
    const loPath = lowRes(proj, 0.5);
    const bounds = d3.geoPath(proj);
    // You start locked on the chosen map, but can zoom out and pan over the whole world.
    // Panning stops at the world's own outline (Antarctica isn't drawn, so the bottom edge stops at 58°S).
    const cx = (w + e) / 2;
    const worldPts = [];
    for (let i = 0; i <= 72; i++) for (const y of [-58, 85]) worldPts.push([cx - 179.9 + (359.8 * i) / 72, y]);
    for (let y = -58; y <= 85; y += 11) for (const x of [cx - 179.9, cx + 179.9]) worldPts.push([x, y]);
    const outlineBox = bounds.bounds({ type: "MultiPoint", coordinates: worldPts });
    const kMin = Math.min(1, (W - 32) / (outlineBox[1][0] - outlineBox[0][0]), (H - top - bottom) / (outlineBox[1][1] - outlineBox[0][1]));
    // one whole world (360°) in map pixels; the flat projection is x = λ, so it's 2π × scale
    worldW = globe ? 0 : 2 * Math.PI * proj.scale();
    worldL = globe ? 0 : proj.translate()[0] - Math.PI * proj.scale();

    const pool = new Set(currentPool());
    const onMap = unitsStates ? null : selCountrySet(); // countries outside the chosen area are quiet background
    cAnchors = null;

    const mkShape = (feat) => {
      const hiStr = hiPath(feat);
      if (!hiStr) return null;
      const bb = bounds.bounds(feat);
      return { hi: new Path2D(hiStr), lo: new Path2D(loPath(feat) || hiStr), bb: [bb[0][0], bb[0][1], bb[1][0], bb[1][1]] };
    };

    // Territories and non-country shapes: context only.
    for (const geom of ctxGeoms()) {
      const sh = mkShape({ type: "Feature", geometry: geom });
      if (sh) {
        sh.geom = geom;
        ctxShapes.push(sh);
      }
    }

    for (const c of U) {
      const g = c.geometry;
      const it = { c, hi: null, lo: null, bb: null, ax: 0, ay: 0, size: 0, lw: 0, land: 0, hd: undefined, pool: pool.has(c.id), quiet: onMap ? !onMap.has(c.id) : false, dotCapable: false, shown: null, labelOn: false, flash: null, pulse: null, tmp: null, shake: null };
      let ok = false;
      if (g) {
        const feat = { type: "Feature", geometry: g };
        const sh = mkShape(feat);
        if (sh) {
          ok = true;
          it.hi = sh.hi;
          it.lo = sh.lo;
          it.bb = sh.bb;
          it.size = Math.max(sh.bb[2] - sh.bb[0], sh.bb[3] - sh.bb[1]);
          const big = polysOf(g).reduce((a, p) => (polyInfo(p).area > polyInfo(a).area ? p : a));
          const bigFeat = { type: "Feature", geometry: { type: "Polygon", coordinates: big } };
          const bb = bounds.bounds(bigFeat);
          it.lw = bb[1][0] - bb[0][0];
          // size of the largest single island / landmass: island nations spread over lots of ocean
          // (Kiribati, Micronesia ...) are tiny on screen even though they span a wide area
          it.land = Math.max(it.lw, bb[1][1] - bb[0][1]);
          const cen = bounds.centroid(bigFeat);
          it.ax = cen[0];
          it.ay = cen[1];
        }
      }
      if (!ok) {
        // No outline (e.g. Tuvalu, or anything on the far side of the globe): place it from its coordinates.
        const ll = [c.latlng[1], c.latlng[0]];
        const p = proj(ll);
        if (!p) continue;
        it.ax = p[0];
        it.ay = p[1];
        if (globe && d3.geoDistance(ll, [-globeView.rot[0], -globeView.rot[1]]) > Math.PI / 2 - 0.02) it.hidden = true;
      }
      it.dotCapable = it.pool && !it.hidden && (!ok || it.land < DOT_PX * 6);
      items.set(c.id, it);
      if (it.pool) poolItems.push(it);
      if (it.dotCapable) dotItems.push(it);
    }

    zoomBehavior = d3
      .zoom()
      .scaleExtent([kMin, 80])
      .extent([
        [0, 0],
        [W, H],
      ])
      // Up and down stop at the edge of the map; sideways goes on forever (the world repeats).
      .translateExtent([
        [-Infinity, outlineBox[0][1]],
        [Infinity, outlineBox[1][1]],
      ])
      .clickDistance(4)
      .filter((ev) => !ev.button && ev.type !== "dblclick")
      .on("start", () => stopGlide())
      .on("end", (ev) => startGlide(ev))
      .on("zoom", (ev) => {
        transform = ev.transform;
        trackDrag(ev);
        if (ev.sourceEvent) {
          // Your own drag / scroll / pinch: slide the last drawing (cheap), redraw once you pause.
          moving = true;
          clearTimeout(settleTimer);
          settleTimer = setTimeout(() => {
            moving = false;
            request(true);
          }, 140);
          request(!!gl); // WebGL redraws every frame; the 2D canvas slides its last picture
        } else request(true); // fly-to and button zooms animate with real redraws
      });
    const sel = d3.select(topCv);
    sel.on(".zoom", null);
    transform = d3.zoomIdentity;
    if (!globe) {
      sel.call(zoomBehavior).on("dblclick.zoom", null);
      // d3 centres the map when it's smaller than the window; apply that starting position.
      sel.call(zoomBehavior.transform, d3.zoomIdentity);
    }
    moving = false;
    glBuildMd();
    warmHd();
    applyState();
    if (screen === "play" && isType()) showTarget(false);
  }
  // ids of the places in a round (before shuffling)
  const currentPool = () => (unitsStates ? U.filter((u) => u.geometry || u.latlng).map((u) => u.id) : countryPool());

  // ---------- drawing ----------
  let dirtyBase = true,
    dirtyTop = true,
    raf = 0,
    ptr = null,
    ptrDirty = false;

  function request(base) {
    if (base) dirtyBase = true;
    dirtyTop = true;
    if (!raf) raf = requestAnimationFrame(frame);
  }

  function frame(now) {
    raf = 0;
    watchFrameRate(now || performance.now());
    if (globeMoving) return; // the spinning globe draws its own quick picture
    if (ptrDirty) {
      ptrDirty = false;
      moveCursor();
    }
    if (!gl && !dirtyBase && moving && !slideBase()) dirtyBase = true;
    if (dirtyBase) {
      dirtyBase = false;
      drawBase();
    }
    drawSat();
    dirtyTop = false;
    if (drawTop(performance.now())) request(false);
  }

  // ---------- momentum: flick the flat map sideways and it keeps gliding ----------
  let dragTrail = [],
    glideRaf = 0;
  function trackDrag(ev) {
    const se = ev.sourceEvent;
    if (!se || !/move/.test(se.type)) return; // only real drags (not wheel zoom or fly-to)
    const now = performance.now();
    dragTrail.push({ t: now, x: transform.x, k: transform.k });
    while (dragTrail.length > 2 && now - dragTrail[0].t > 100) dragTrail.shift();
  }
  function stopGlide() {
    cancelAnimationFrame(glideRaf);
    glideRaf = 0;
    dragTrail = [];
  }
  function startGlide() {
    const trail = dragTrail;
    dragTrail = [];
    if (isGlobe() || !worldW || trail.length < 2) return;
    const a = trail[0],
      b = trail[trail.length - 1];
    if (a.k !== b.k || performance.now() - b.t > 60) return; // pinched, or stopped before letting go
    let v = (b.x - a.x) / Math.max(1, b.t - a.t); // px per ms
    if (Math.abs(v) < 0.25) return;
    v = Math.max(-4, Math.min(4, v));
    let last = performance.now();
    const sel = d3.select(topCv);
    const step = (now) => {
      const dt = Math.min(40, now - last);
      last = now;
      v *= Math.pow(0.95, dt / 16.7); // friction
      if (Math.abs(v) < 0.02) return (glideRaf = 0);
      zoomBehavior.translateBy(sel, (v * dt) / transform.k, 0);
      glideRaf = requestAnimationFrame(step);
    };
    glideRaf = requestAnimationFrame(step);
  }

  // ---------- endless sideways drag (flat map) ----------
  // The flat map repeats every 360° left and right, so you can keep dragging east or west forever.
  // worldW is the width of one whole world in map pixels (0 on the globe, which needs no copies);
  // ox is the screen offset of the copy currently being drawn.
  let worldW = 0,
    worldL = 0,
    ox = 0;
  // screen-x offsets of every copy of the world that's on screen now
  function copies() {
    if (!worldW) return [0];
    const k = transform.k;
    const n0 = Math.floor((-transform.x / k - worldL) / worldW),
      n1 = Math.floor(((W - transform.x) / k - worldL) / worldW);
    const out = [];
    for (let n = n0; n <= n1; n++) out.push(n * worldW * k);
    return out.length ? out : [0];
  }
  // screen x of map x `ax`, using whichever copy is closest to screen x `ref`
  function nearX(ax, ref) {
    const x = ax * transform.k + transform.x;
    if (!worldW) return x;
    const span = worldW * transform.k;
    return x + Math.round((ref - x) / span) * span;
  }
  // a map x folded back into the original copy
  const foldX = (mx) => (worldW ? worldL + ((((mx - worldL) % worldW) + worldW) % worldW) : mx);

  const onScreen = (bb, k, pad) => {
    const x0 = bb[0] * k + transform.x + ox,
      x1 = bb[2] * k + transform.x + ox,
      y0 = bb[1] * k + transform.y,
      y1 = bb[3] * k + transform.y;
    return x1 > -pad && x0 < W + pad && y1 > -pad && y0 < H + pad;
  };

  // ---------- WebGL map ----------
  // The map is drawn on the graphics card: every outline is turned into triangles once, and
  // zooming or panning only changes two numbers in the shader, so it stays smooth at any zoom,
  // with nothing left to "fill in" afterwards. Countries are filled with the stencil trick
  // (fan triangles flip a stencil bit, then a box is painted where the bit is set), which gives
  // the same even-odd result as the 2D canvas without a triangulation library. Borders are thin
  // quads, one per outline segment, drawn in a single instanced call.
  // Without WebGL2 the 2D canvas renderer below carries on as before.
  let gl = null,
    glCv = null;
  let glMd = null, // 1:50m geometry for the current projection
    glHd = null; // 1:10m, built in idle time once world-hi.js has loaded
  const GL_FILL_VS = `#version 300 es
    in vec2 p; uniform vec3 xf; uniform vec2 res;
    void main() { vec2 s = p * xf.x + xf.yz; gl_Position = vec4(s / res * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0); }`;
  const GL_LINE_VS = `#version 300 es
    in vec4 seg; in vec2 corner; uniform vec3 xf; uniform vec2 res; uniform float hw;
    void main() {
      vec2 a = seg.xy * xf.x + xf.yz, b = seg.zw * xf.x + xf.yz, d = b - a;
      float l = length(d);
      vec2 u = l > 0.0 ? d / l : vec2(1.0, 0.0), n = vec2(-u.y, u.x);
      vec2 s = mix(a, b, corner.x) + n * corner.y * hw + u * (corner.x * 2.0 - 1.0) * hw;
      gl_Position = vec4(s / res * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
    }`;
  const GL_FS = `#version 300 es
    precision mediump float; uniform vec4 color; out vec4 o;
    void main() { o = color; }`;
  let glFill = null,
    glLine = null,
    glCorner = null;

  function glProgram(vs, fs) {
    const mk = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      return sh;
    };
    const pr = gl.createProgram();
    gl.attachShader(pr, mk(gl.VERTEX_SHADER, vs));
    gl.attachShader(pr, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
    const u = (n) => gl.getUniformLocation(pr, n);
    return { pr, xf: u("xf"), res: u("res"), color: u("color"), hw: u("hw") };
  }

  function initGL() {
    try {
      glCv = document.createElement("canvas");
      glCv.id = "base-gl";
      glCv.setAttribute("aria-hidden", "true");
      gl = glCv.getContext("webgl2", { antialias: true, stencil: true, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: false });
      if (!gl) throw new Error("no webgl2");
      // Software WebGL (no usable graphics card) is slower than the 2D canvas: use that instead.
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
      if (/swiftshader|llvmpipe|software|basic render/i.test(renderer) && location.hash !== "#debug-forcegl") throw new Error("software webgl");
      glFill = glProgram(GL_FILL_VS, GL_FS);
      glLine = glProgram(GL_LINE_VS, GL_FS);
      glCorner = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, glCorner);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
      baseCv.parentNode.insertBefore(glCv, baseCv);
      baseCv.style.display = "none";
      glCv.addEventListener("webglcontextlost", (e) => {
        // fall back to the 2D canvas for the rest of the session
        e.preventDefault();
        gl = null;
        glCv.remove();
        baseCv.style.display = "";
        request(true);
      });
    } catch (e) {
      gl = null;
      glCv = null;
    }
  }


  // ---------- realistic map: satellite imagery under the outlines ----------
  // NASA Blue Marble (public domain), one equirectangular picture of the whole Earth. A shader works out, for every
  // screen pixel, which longitude / latitude is there (inverse Miller on the flat map, inverse orthographic on the
  // globe) and looks it up in the picture, so the imagery lines up exactly with the outlines at any zoom.
  let sat = null; // { cv, gl, pr, u, tex, ready, v2, key }
  const SAT_VS = `attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
  const SAT_FS_BODY = `
    uniform vec2 res; uniform float dpr, mode, k, S, rot; uniform vec2 tr, P; uniform mat3 M;
    const float PI = 3.14159265;
    void main() {
      vec2 px = vec2(gl_FragCoord.x, res.y * dpr - gl_FragCoord.y) / dpr;
      float lam, phi, shade = 1.0;
      if (mode < 0.5) {
        vec2 m = (px - tr) / k;
        lam = (m.x - P.x) / S - rot;
        float y = (P.y - m.y) / S;
        phi = 2.5 * atan(exp(0.8 * y)) - 0.625 * PI;
      } else {
        vec2 q = vec2(px.x - P.x, P.y - px.y) / S;
        float r2 = dot(q, q);
        if (r2 > 1.0) discard;
        vec3 v = vec3(sqrt(1.0 - r2), q.x, q.y);
        vec3 w = M * v;
        lam = atan(w.y, w.x);
        phi = asin(clamp(w.z, -1.0, 1.0));
        shade = mix(0.62, 1.0, pow(v.x, 0.45)); // soft darkening toward the rim
      }
      vec2 uv = vec2(lam / (2.0 * PI) + 0.5, 0.5 - phi / PI);
      vec3 c = SAMPLE;
      gl_FragColor = vec4(c * shade, 1.0);
    }`;
  function satInit() {
    if (sat) return sat;
    try {
      const cv = document.createElement("canvas");
      cv.id = "sat";
      cv.setAttribute("aria-hidden", "true");
      let g = cv.getContext("webgl2", { antialias: false, alpha: true, premultipliedAlpha: true });
      const v2 = !!g;
      if (!g) g = cv.getContext("webgl", { antialias: false, alpha: true, premultipliedAlpha: true });
      if (!g) throw new Error("no webgl");
      // WebGL2 can choose the mip level itself across the globe's date-line seam (no hairline there)
      const fs = v2
        ? `#version 300 es
          precision highp float; uniform sampler2D tex; out vec4 o;
          ${SAT_FS_BODY.replace("void main()", "vec3 samp(vec2 uv) {\n" +
            "  vec2 a = vec2(fract(uv.x), uv.y), b = vec2(fract(uv.x + 0.5) - 0.5, uv.y);\n" +
            "  float dxA = dFdx(a.x), dyA = dFdy(a.x), dxB = dFdx(b.x), dyB = dFdy(b.x);\n" +
            "  vec2 gx = vec2(abs(dxA) < abs(dxB) ? dxA : dxB, dFdx(uv.y)), gy = vec2(abs(dyA) < abs(dyB) ? dyA : dyB, dFdy(uv.y));\n" +
            "  return textureGrad(tex, a, gx, gy).rgb;\n}\nvoid main()")
            .replace("SAMPLE", "samp(uv)")
            .replace(/gl_FragColor/g, "o")}`
        : `precision highp float; uniform sampler2D tex;
          ${SAT_FS_BODY.replace("SAMPLE", "texture2D(tex, vec2(fract(uv.x), uv.y)).rgb")}`;
      const vs = v2 ? `#version 300 es\nin vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }` : SAT_VS;
      const sh = (type, src) => {
        const o = g.createShader(type);
        g.shaderSource(o, src);
        g.compileShader(o);
        if (!g.getShaderParameter(o, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(o));
        return o;
      };
      const pr = g.createProgram();
      g.attachShader(pr, sh(g.VERTEX_SHADER, vs));
      g.attachShader(pr, sh(g.FRAGMENT_SHADER, fs));
      g.linkProgram(pr);
      if (!g.getProgramParameter(pr, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(pr));
      g.useProgram(pr);
      const buf = g.createBuffer();
      g.bindBuffer(g.ARRAY_BUFFER, buf);
      g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), g.STATIC_DRAW);
      const loc = g.getAttribLocation(pr, "p");
      g.enableVertexAttribArray(loc);
      g.vertexAttribPointer(loc, 2, g.FLOAT, false, 0, 0);
      const u = {};
      for (const n of ["res", "dpr", "mode", "k", "S", "rot", "tr", "P", "M", "tex"]) u[n] = g.getUniformLocation(pr, n);
      sat = { cv, gl: g, pr, u, tex: null, ready: false, v2, key: "" };
      $("#sea").after(cv);
      sizeCanvases();
      const img = new Image();
      img.onload = () => {
        const tex = g.createTexture();
        g.bindTexture(g.TEXTURE_2D, tex);
        g.texImage2D(g.TEXTURE_2D, 0, g.RGB, g.RGB, g.UNSIGNED_BYTE, img);
        g.generateMipmap(g.TEXTURE_2D);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR_MIPMAP_LINEAR);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.REPEAT);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
        const an = g.getExtension("EXT_texture_filter_anisotropic");
        if (an) g.texParameterf(g.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, g.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
        sat.tex = tex;
        sat.ready = true;
        sat.key = "";
        stage.classList.add("sat-ready");
        drawSat();
      };
      img.src = "img/earth.jpg";
      cv.addEventListener("webglcontextlost", (e) => {
        e.preventDefault();
        sat.ready = false;
      });
    } catch (e) {
      satOk = false;
      sat = null;
    }
    return sat;
  }
  // Draw the imagery for the current view (skips the work when nothing moved).
  function drawSat() {
    if (!isReal() || !sat || !sat.ready || !proj) return;
    const g = sat.gl,
      u = sat.u;
    const globe = isGlobe();
    const sc = proj.scale(),
      tr = proj.translate(),
      r = proj.rotate();
    const key = [W, H, dpr, globe, sc, tr, r, transform.k, transform.x, transform.y].join();
    if (key === sat.key) return;
    sat.key = key;
    g.viewport(0, 0, sat.cv.width, sat.cv.height);
    g.useProgram(sat.pr);
    g.uniform2f(u.res, W, H);
    g.uniform1f(u.dpr, dpr);
    g.uniform1f(u.mode, globe ? 1 : 0);
    g.uniform1f(u.k, transform.k);
    g.uniform2f(u.tr, transform.x, transform.y);
    g.uniform1f(u.S, sc);
    g.uniform2f(u.P, tr[0], tr[1]);
    g.uniform1f(u.rot, (r[0] * Math.PI) / 180);
    // globe: columns are the world directions of the view's depth, right and up axes
    const inv = d3.geoRotation(r).invert;
    const vec = (ll) => {
      const [l, p] = inv(ll).map((d) => (d * Math.PI) / 180);
      return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
    };
    g.uniformMatrix3fv(u.M, false, new Float32Array([...vec([0, 0]), ...vec([90, 0]), ...vec([0, 90])]));
    g.activeTexture(g.TEXTURE0);
    g.bindTexture(g.TEXTURE_2D, sat.tex);
    g.uniform1i(u.tex, 0);
    g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
  }
  function setMapStyle(v) {
    if (settings.mapStyle === v) return;
    settings.mapStyle = v;
    saveSettings();
    applyMapStyle();
    renderMenu();
  }
  function applyMapStyle() {
    if (settings.mapStyle === "real") satInit();
    const real = isReal();
    stage.classList.toggle("real", real);
    if (sat) {
      sat.cv.style.display = real ? "" : "none";
      sat.key = "";
    }
    readColors();
    hover = null;
    request(true);
    drawSat();
  }

  // Projected outline rings (in map pixels at zoom 1) for one geometry.
  function ringsOf(geometry) {
    const rings = [];
    let cur = null;
    const sink = {
      moveTo(x, y) {
        cur = [x, y];
        rings.push(cur);
      },
      lineTo(x, y) {
        cur.push(x, y);
      },
      closePath() {},
      arc() {},
      rect() {},
    };
    d3.geoPath(proj, sink)({ type: "Feature", geometry });
    return rings;
  }

  // Collects shapes into one triangle buffer (fans + cover boxes) and one segment buffer.
  function glBuilder() {
    const tri = [],
      seg = [];
    return {
      add(geometry, bb) {
        const rings = ringsOf(geometry);
        if (!rings.length) return null;
        const start = tri.length / 2;
        for (const r of rings) {
          const n = r.length / 2;
          for (let i = 1; i + 1 < n; i++) tri.push(r[0], r[1], r[2 * i], r[2 * i + 1], r[2 * i + 2], r[2 * i + 3]);
          for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            if (r[2 * i] !== r[2 * j] || r[2 * i + 1] !== r[2 * j + 1]) seg.push(r[2 * i], r[2 * i + 1], r[2 * j], r[2 * j + 1]);
          }
        }
        const count = tri.length / 2 - start;
        if (!count) return null;
        const [x0, y0, x1, y1] = [bb[0] - 1, bb[1] - 1, bb[2] + 1, bb[3] + 1];
        const cover = tri.length / 2;
        tri.push(x0, y0, x1, y0, x0, y1, x0, y1, x1, y0, x1, y1);
        return { start, count, cover };
      },
      upload() {
        const L = { fillVao: gl.createVertexArray(), lineVao: gl.createVertexArray(), nSeg: seg.length / 4, bufs: [] };
        const triBuf = gl.createBuffer();
        gl.bindVertexArray(L.fillVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, triBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(tri), gl.STATIC_DRAW);
        const pLoc = gl.getAttribLocation(glFill.pr, "p");
        gl.enableVertexAttribArray(pLoc);
        gl.vertexAttribPointer(pLoc, 2, gl.FLOAT, false, 0, 0);
        const segBuf = gl.createBuffer();
        gl.bindVertexArray(L.lineVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, segBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(seg), gl.STATIC_DRAW);
        const sLoc = gl.getAttribLocation(glLine.pr, "seg");
        gl.enableVertexAttribArray(sLoc);
        gl.vertexAttribPointer(sLoc, 4, gl.FLOAT, false, 0, 0);
        gl.vertexAttribDivisor(sLoc, 1);
        gl.bindBuffer(gl.ARRAY_BUFFER, glCorner);
        const cLoc = gl.getAttribLocation(glLine.pr, "corner");
        gl.enableVertexAttribArray(cLoc);
        gl.vertexAttribPointer(cLoc, 2, gl.FLOAT, false, 0, 0);
        gl.bindVertexArray(null);
        L.bufs = [triBuf, segBuf];
        tri.length = 0;
        seg.length = 0;
        return L;
      },
    };
  }
  function glFree(L) {
    if (!L || !gl) return;
    gl.deleteVertexArray(L.fillVao);
    gl.deleteVertexArray(L.lineVao);
    L.bufs.forEach((b) => gl.deleteBuffer(b));
  }

  // 1:50m, right after the map is (re)built for a new size or map.
  function glBuildMd() {
    if (!gl) return;
    glFree(glMd);
    glFree(glHd);
    glMd = glHd = null;
    const b = glBuilder();
    const ctx = [];
    for (const sh of ctxShapes) {
      const g = sh.geom && b.add(sh.geom, sh.bb);
      if (g) ctx.push({ g, bb: sh.bb });
    }
    const its = [];
    for (const it of items.values()) {
      const g = it.hi && it.c.geometry && b.add(it.c.geometry, it.bb);
      if (g) its.push({ it, g });
    }
    glMd = { ...b.upload(), ctx, its };
    glBuildHd();
  }

  // 1:10m, a few shapes per idle slice so it never blocks the page.
  function glBuildHd() {
    if (!gl || !hdOk() || !proj || !glMd) return;
    const gen = ++glBuildHd.gen;
    const b = glBuilder();
    const ctx = [],
      its = [];
    const todo = [];
    for (const i of HD.context) todo.push(() => {
      const geom = HD.geomOf([i]);
      const bbx = d3.geoPath(proj).bounds({ type: "Feature", geometry: geom });
      const bb = [bbx[0][0], bbx[0][1], bbx[1][0], bbx[1][1]];
      if (!isFinite(bb[0])) return;
      const g = b.add(geom, bb);
      if (g) ctx.push({ g, bb });
    });
    for (const it of items.values())
      if (it.hi && HD.countries[it.c.id])
        todo.push(() => {
          const g = b.add(HD.geomOf(HD.countries[it.c.id]), it.bb);
          if (g) its.push({ it, g });
        });
    const idle = window.requestIdleCallback || ((f) => setTimeout(() => f({ timeRemaining: () => 8 }), 16));
    const step = (dl) => {
      if (gen !== glBuildHd.gen || !gl) return; // the map was rebuilt
      while (todo.length && dl.timeRemaining() > 2) todo.shift()();
      if (todo.length) return idle(step);
      glHd = { ...b.upload(), ctx, its };
      request(true);
    };
    idle(step);
  }
  glBuildHd.gen = 0;

  // CSS colour -> [r, g, b, a] (0..1), cached.
  const rgbaCache = new Map();
  const parseCtx = document.createElement("canvas").getContext("2d");
  function rgba(css) {
    let v = rgbaCache.get(css);
    if (!v) {
      parseCtx.fillStyle = "#000";
      parseCtx.fillStyle = css;
      const s = parseCtx.fillStyle;
      if (s[0] === "#") v = [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255).concat(1);
      else {
        const m = s.match(/[\d.]+/g).map(Number);
        v = [m[0] / 255, m[1] / 255, m[2] / 255, m.length > 3 ? m[3] : 1];
      }
      rgbaCache.set(css, v);
    }
    return v;
  }
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1];
  const pm = (c) => (c[3] === 1 ? c : [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]]);

  function drawGL() {
    const k = transform.k;
    const L = k >= LO_K && glHd ? glHd : glMd;
    gl.viewport(0, 0, glCv.width, glCv.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    if (!L) return;
    for (const o of copies()) {
      ox = o;
      drawGLCopy(L, k, [k, transform.x + o, transform.y]);
    }
    ox = 0;
  }
  function glLines(L, xf, col, hw) {
    gl.useProgram(glLine.pr);
    gl.uniform3fv(glLine.xf, xf);
    gl.uniform2f(glLine.res, W, H);
    gl.uniform1f(glLine.hw, hw);
    gl.uniform4fv(glLine.color, pm(col));
    gl.bindVertexArray(L.lineVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, L.nSeg);
    gl.bindVertexArray(null);
  }
  function drawGLCopy(L, k, xf) {
    if (!hint("borders") && !isReal()) glLines(L, xf, rgba(colors.land), 0.5); // fills drawn over these hide the seams between them
    gl.useProgram(glFill.pr);
    gl.uniform3fv(glFill.xf, xf);
    gl.uniform2f(glFill.res, W, H);
    gl.bindVertexArray(L.fillVao);
    gl.enable(gl.STENCIL_TEST);
    gl.stencilMask(1);
    const fill = (g, col) => {
      gl.colorMask(false, false, false, false);
      gl.stencilFunc(gl.ALWAYS, 0, 1);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.INVERT);
      gl.drawArrays(gl.TRIANGLES, g.start, g.count);
      gl.colorMask(true, true, true, true);
      gl.stencilFunc(gl.EQUAL, 1, 1);
      gl.stencilOp(gl.ZERO, gl.ZERO, gl.ZERO);
      gl.uniform4fv(glFill.color, pm(col));
      gl.drawArrays(gl.TRIANGLES, g.cover, 6);
    };
    const ctxCol = rgba(ctxColor());
    for (const s of L.ctx) if (onScreen(s.bb, k, 2)) fill(s.g, ctxCol);
    const tints = hint("tints");
    const tintA = colors.dark ? 0.07 : 0.08;
    for (const { it, g } of L.its) {
      if (!onScreen(it.bb, k, 2)) continue;
      let col = rgba(landColor(it));
      if (tints && tinted(it)) col = mix(col, rgba(tintOf(it.c.subregion)), tintA);
      fill(g, col);
    }
    gl.disable(gl.STENCIL_TEST);

    if (!hint("borders")) return;
    glLines(L, xf, rgba(colors.stroke), 0.55);
  }

  // (2D canvas fallback) While the map moves under your fingers the base canvas isn't redrawn: its last picture is
  // moved with a CSS transform, which the GPU does almost for free. Returns false when too much
  // of the screen would be left uncovered, so a real redraw is needed.
  let drawnAt = d3.zoomIdentity;
  function slideBase() {
    const s = transform.k / drawnAt.k;
    const tx = transform.x - s * drawnAt.x,
      ty = transform.y - s * drawnAt.y;
    const ox = Math.max(0, Math.min(W, tx + s * W) - Math.max(0, tx)),
      oy = Math.max(0, Math.min(H, ty + s * H) - Math.max(0, ty));
    if ((ox * oy) / (W * H) < 0.7 || s > 4) return false;
    baseCv.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    return true;
  }

  function drawBase() {
    if (gl) drawGL();
    else drawBase2D();
  }
  function drawBase2D() {
    const k = transform.k;
    drawnAt = transform;
    baseCv.style.transform = "";
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.clearRect(0, 0, baseCv.width, baseCv.height);
    for (const o of copies()) {
      ox = o;
      drawBase2DCopy(k, o);
    }
    ox = 0;
  }
  function drawBase2DCopy(k, o) {
    bctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (transform.x + o), dpr * transform.y);
    bctx.lineJoin = "round";
    bctx.lineWidth = 1.1 / k; // constant on-screen thickness
    bctx.strokeStyle = colors.stroke;
    const lo = k < LO_K;
    const hd = k >= HD_K && hdOk() && !moving;
    const tints = hint("tints");
    const borders = hint("borders");
    const real = isReal();
    let target = null;
    for (const sh of hd ? hdContext() : ctxShapes) {
      if (!onScreen(sh.bb, k, 2)) continue;
      const p = hd ? sh.hd : lo ? sh.lo : sh.hi;
      bctx.fillStyle = ctxColor();
      bctx.fill(p, "evenodd");
      if (borders) bctx.stroke(p);
      else if (!real) seam(p, colors.ctx, k);
    }
    for (const it of items.values()) {
      if (!it.hi || !onScreen(it.bb, k, 2)) continue;
      const p = pathFor(it, k);
      bctx.fillStyle = landColor(it);
      bctx.fill(p, "evenodd");
      if (tints && tinted(it)) {
        bctx.globalAlpha = colors.dark ? 0.07 : 0.08;
        bctx.fillStyle = tintOf(it.c.subregion);
        bctx.fill(p, "evenodd");
        bctx.globalAlpha = 1;
      }
      if (borders) bctx.stroke(p);
      else if (!real) seam(p, landColor(it), k);
      if (isTypeTarget(it)) target = p;
    }
    if (target) {
      bctx.save();
      bctx.lineWidth = 2.2 / k;
      bctx.strokeStyle = colors.coral;
      bctx.stroke(target);
      bctx.restore();
    }
  }
  // Plain map: neighbouring fills leave a hairline gap where they meet; a thin stroke in the shape's own colour closes it.
  function seam(p, col, k) {
    bctx.save();
    bctx.lineWidth = 1 / k;
    bctx.strokeStyle = col;
    bctx.stroke(p);
    bctx.restore();
  }

  // Countries with no outline at all (Tuvalu) are always a dot; others only when dots are switched on.
  // A country is a dot while its largest island / landmass is smaller than DOT_PX on screen.
  const isDot = (it, k) => it.dotCapable && (!it.hi || (hint("dots") && it.land * k < DOT_PX));

  function drawTop(now) {
    const k = transform.k;
    let anim = false;
    tctx.setTransform(1, 0, 0, 1, 0, 0);
    tctx.clearRect(0, 0, topCv.width, topCv.height);

    // highlights drawn in map space, on every copy of the world that's on screen
    const cps = copies();
    for (const o of cps) {
      ox = o;
      tctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (transform.x + o), dpr * transform.y);
      if (drawHighlights(now, k, o === cps[cps.length - 1])) anim = true;
    }
    ox = 0;
    return drawScreenLayer(now, k, anim);
  }
  // `last`: effects that end are only cleared after the last copy has drawn them
  function drawHighlights(now, k, last) {
    let anim = false;
    if (hover && screen === "play" && hover.hi && !hover.shown && hint("borders") && !isType()) {
      tctx.fillStyle = colors.tint;
      tctx.fill(pathFor(hover, k), "evenodd");
    }
    // menu: hovering a country you could add or remove
    if (menuHover && screen === "menu" && menuHover.geometry) {
      tctx.fillStyle = colors.tint;
      tctx.beginPath();
      d3.geoPath(proj, tctx)({ type: "Feature", geometry: menuHover.geometry });
      tctx.fill("evenodd");
    }

    // neighbour outline on the last guess
    if (hint("neighbours") && screen === "play" && game && !game.busy && game.tries > 1 && game.left === 1 && game.i < game.queue.length) {
      const t = items.get(targetId());
      tctx.lineWidth = 2 / k;
      tctx.lineJoin = "round";
      for (const nid of t.c.neighbors) {
        const n = items.get(nid);
        if (!n || !n.hi) continue;
        const p = pathFor(n, k);
        tctx.fillStyle = "rgb(255 94 58 / 16%)";
        tctx.fill(p, "evenodd");
        tctx.strokeStyle = colors.coral;
        tctx.stroke(p);
      }
    }
    for (const it of active) {
      if (it.pop) {
        const e = now - it.pop.t0;
        if (e > 380) {
          if (last) it.pop = null;
        } else if (it.hi) {
          anim = true;
          const sc = 1 + 0.16 * Math.sin((Math.PI * e) / 380);
          tctx.save();
          tctx.translate(it.ax, it.ay);
          tctx.scale(sc, sc);
          tctx.translate(-it.ax, -it.ay);
          tctx.shadowColor = "rgb(0 0 0 / 35%)";
          tctx.shadowBlur = 10;
          tctx.fillStyle = it.pop.color;
          tctx.fill(pathFor(it, k), "evenodd");
          tctx.restore();
        } else anim = true;
      }
      if (it.flash) {
        const a = 1 - (now - it.flash.t0) / it.flash.dur;
        if (a <= 0) {
          if (last) it.flash = null;
        }
        else {
          anim = true;
          if (it.hi) {
            tctx.globalAlpha = Math.min(1, a * 1.1);
            tctx.fillStyle = it.flash.color;
            tctx.fill(pathFor(it, k), "evenodd");
          }
        }
      }
      if (it.pulse) {
        const e = now - it.pulse.t0;
        if (e > it.pulse.dur) {
          if (last) it.pulse = null;
        } else {
          anim = true;
          if (it.hi) {
            tctx.globalAlpha = 0.25 + 0.75 * Math.abs(Math.sin((e / 550) * Math.PI));
            tctx.fillStyle = colors.accent;
            tctx.fill(pathFor(it, k), "evenodd");
          }
        }
      }
      tctx.globalAlpha = 1;
    }
    return anim;
  }

  function drawScreenLayer(now, k, anim) {
    const cps = copies();
    // dots, labels, pings in screen space (repeated on each copy of the world)
    tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const o of cps) {
    for (const it of dotItems) {
      if (!isDot(it, k)) continue;
      const x = it.ax * k + transform.x + o,
        y = it.ay * k + transform.y;
      if (x < -12 || x > W + 12 || y < -12 || y > H + 12) continue;
      let col = it === hover && screen === "play" ? colors.dotHover : colors.dot;
      if (it.shown) col = resultColor(it.shown);
      if (it.flash) col = it.flash.color;
      if (it.pulse && Math.sin(((now - it.pulse.t0) / 550) * Math.PI) > 0) col = colors.accent;
      let r = 3.4;
      if (it.pop) {
        const e = now - it.pop.t0;
        if (e < 380) {
          r *= 1 + 0.8 * Math.sin((Math.PI * e) / 380);
          col = it.pop.color;
        }
      }
      tctx.beginPath();
      tctx.arc(x, y, r, 0, 6.2832);
      tctx.fillStyle = col;
      tctx.fill();
      tctx.lineWidth = 1;
      tctx.strokeStyle = colors.ocean;
      tctx.stroke();
    }

    }

    // type mode: a ring marks the place to name when it's small on screen
    if (screen === "play" && isType() && game && game.i < game.queue.length) {
      const t = items.get(targetId());
      if (t && !t.hidden && (!t.hi || isDot(t, k) || t.size * k < 18)) {
        anim = true;
        const r = 11 + 2.5 * Math.sin(now / 260);
        for (const o of cps) {
          const x = t.ax * k + transform.x + o,
            y = t.ay * k + transform.y;
          tctx.beginPath();
          tctx.arc(x, y, r, 0, 6.2832);
          tctx.lineWidth = 5;
          tctx.strokeStyle = "rgb(10 10 10 / 45%)";
          tctx.stroke();
          tctx.lineWidth = 2.5;
          tctx.strokeStyle = colors.coral;
          tctx.stroke();
        }
      }
    }

    tctx.lineJoin = "round";
    tctx.textBaseline = "alphabetic";
    for (const it of poolItems) {
      if (it.shake && now - it.shake.t0 > it.shake.dur) it.shake = null;
    }
    for (const o of cps)
    for (const it of poolItems) {
      const tmp = it.tmp && it.tmp.until > now ? it.tmp : null;
      if (it.tmp && !tmp) it.tmp = null;
      if ((!it.labelOn && !tmp) || it.hidden) continue;
      let x = it.ax * k + transform.x + o,
        y = it.ay * k + transform.y;
      if (x < -80 || x > W + 80 || y < -30 || y > H + 30) continue;
      const asDot = isDot(it, k);
      const name = it.c.name;
      let fs;
      if (asDot) {
        fs = 9;
        x += 7;
        y += 3;
      } else {
        fs = Math.max(9, Math.min(14, (it.lw * k) / (name.length * 0.56)));
        y += fs * 0.35;
      }
      if (tmp && tmp.kind === "wrong") fs = Math.max(fs, 12);
      // a wrong guess: the label appears and shakes
      if (it.shake) {
        const e = now - it.shake.t0;
        {
          anim = true;
          x += Math.sin(e / 38) * 7 * (1 - e / it.shake.dur);
        }
      }
      if (tmp) anim = true;
      tctx.font = "700 " + fs + "px " + FONT;
      tctx.textAlign = asDot ? "left" : "center";
      tctx.lineWidth = 3;
      tctx.strokeStyle = tmp && tmp.kind === "wrong" ? "rgb(150 30 22 / 92%)" : "rgb(10 10 10 / 72%)";
      tctx.strokeText(name, x, y);
      tctx.fillStyle = "#fff";
      tctx.fillText(name, x, y);
    }

    if (pings.length) {
      tctx.lineWidth = 3;
      tctx.strokeStyle = colors.accent;
      pings = pings.filter((p) => now - p.t0 < 1800);
      for (const p of pings) {
        const it = items.get(p.id);
        if (!it) continue;
        anim = true;
        if (now < p.t0) continue; // starts after the fly-in
        const ph = ((now - p.t0) % 900) / 900;
        tctx.globalAlpha = 1 - ph;
        for (const o of cps) {
          tctx.beginPath();
          tctx.arc(it.ax * k + transform.x + o, it.ay * k + transform.y, 5 + ph * 34, 0, 6.2832);
          tctx.stroke();
        }
      }
      tctx.globalAlpha = 1;
    }

    // direction arrow after a wrong guess
    if (game && game.arrow && hint("arrow") && screen === "play") {
      const A = game.arrow;
      const e = now - A.t0;
      if (e > 2700) game.arrow = null;
      else {
        anim = true;
        const f = items.get(A.from),
          t = items.get(A.to);
        tctx.globalAlpha = e < 2200 ? 1 : 1 - (e - 2200) / 500;
        // from the copy of your click nearest the middle, to the copy of the answer nearest that
        const fx = nearX(f.ax, A.px != null ? A.px : W / 2);
        drawArrow(fx, f.ay * k + transform.y, nearX(t.ax, fx), t.ay * k + transform.y, A.km);
        tctx.globalAlpha = 1;
      }
    }

    // forget items whose effects ended
    for (const it of active) if (!it.flash && !it.pulse && !it.shake && !it.pop && !(it.tmp && it.tmp.until > now)) active.delete(it);
    return anim || active.size > 0;
  }

  const kmText = (km) => (km < 50 ? "next door" : Math.round(km / 10) * 10 + " km").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  function arrowHead(x, y, ux, uy, size) {
    tctx.beginPath();
    tctx.moveTo(x + ux * size, y + uy * size);
    tctx.lineTo(x - ux * size * 0.3 - uy * size * 0.8, y - uy * size * 0.3 + ux * size * 0.8);
    tctx.lineTo(x - ux * size * 0.3 + uy * size * 0.8, y - uy * size * 0.3 - ux * size * 0.8);
    tctx.closePath();
  }
  // Arrow from the country you clicked toward the answer, with the distance at its tip.
  // If the answer is off screen, a marker on the screen edge points to it as well.
  function drawArrow(fx, fy, tx, ty, km) {
    const dx = tx - fx,
      dy = ty - fy,
      d = Math.hypot(dx, dy) || 1;
    const ux = dx / d,
      uy = dy / d;
    const len = Math.max(26, Math.min(80, d - 18));
    const sx = fx + ux * 8,
      sy = fy + uy * 8,
      ex = sx + ux * len,
      ey = sy + uy * len;
    tctx.lineCap = "round";
    for (const [w, c] of [
      [7.5, "rgb(10 10 10 / 55%)"],
      [3.5, colors.coral],
    ]) {
      tctx.lineWidth = w;
      tctx.strokeStyle = c;
      tctx.beginPath();
      tctx.moveTo(sx, sy);
      tctx.lineTo(ex, ey);
      tctx.stroke();
      arrowHead(ex, ey, ux, uy, w > 4 ? 12 : 9.5);
      tctx.fillStyle = c;
      tctx.fill();
    }
    const label = kmText(km);
    tctx.font = "700 12px " + FONT;
    tctx.textAlign = "center";
    tctx.lineWidth = 3;
    tctx.strokeStyle = "rgb(10 10 10 / 75%)";
    const lx = ex + ux * 26,
      ly = ey + uy * 26 + 4;
    tctx.strokeText(label, lx, ly);
    tctx.fillStyle = "#fff";
    tctx.fillText(label, lx, ly);
    // edge marker when the answer is off screen
    const m = 26;
    if (tx < m || tx > W - m || ty < m || ty > H - m) {
      const cx = W / 2,
        cy = H / 2;
      const vx = tx - cx,
        vy = ty - cy;
      const s = Math.min(vx ? (vx > 0 ? W - m - cx : m - cx) / vx : Infinity, vy ? (vy > 0 ? H - m - cy : m - cy) / vy : Infinity);
      const px = cx + vx * s,
        py = cy + vy * s,
        vl = Math.hypot(vx, vy) || 1;
      arrowHead(px, py, vx / vl, vy / vl, 14);
      tctx.fillStyle = "rgb(10 10 10 / 55%)";
      tctx.fill();
      arrowHead(px, py, vx / vl, vy / vl, 11);
      tctx.fillStyle = colors.coral;
      tctx.fill();
    }
  }

  // Paint results (fill + labels) onto the map.
  function applyState() {
    const level = levelOf(settings.level);
    const reveal = screen === "end" || screen === "review";
    for (const it of poolItems) {
      const r = game && game.results.get(it.c.id);
      // a missed country that will be asked again stays blank until then
      const waiting = game && !reveal && game.pendingRetry.has(it.c.id);
      it.shown = r && !waiting && (level.fill || reveal) ? r : null;
      it.labelOn = !!it.shown;
    }
    request(true);
  }

  const touch = (it) => active.add(it);

  // ---------- hit testing ----------
  function hit(px, py) {
    const k = transform.k;
    let best = null,
      bd = 100; // 10px radius for dots
    for (const it of dotItems) {
      if (!isDot(it, k)) continue;
      const dx = nearX(it.ax, px) - px,
        dy = it.ay * k + transform.y - py;
      const d = dx * dx + dy * dy;
      if (d < bd) {
        bd = d;
        best = it;
      }
    }
    if (best) return best;
    const mx = foldX((px - transform.x) / k),
      my = (py - transform.y) / k;
    for (const it of poolItems) {
      if (!it.hi) continue;
      const b = it.bb;
      if (mx < b[0] || mx > b[2] || my < b[1] || my > b[3]) continue;
      if (hitCtx.isPointInPath(pathFor(it, k), mx, my, "evenodd")) return it;
    }
    // Nothing exactly under the pointer: allow a few pixels of slack so thin or tiny
    // countries (Gambia, Sao Tome ...) can still be clicked.
    const slack = 5 / k;
    hitCtx.lineWidth = slack * 2;
    let near = null,
      nearSize = Infinity;
    for (const it of poolItems) {
      if (!it.hi) continue;
      const b = it.bb;
      if (mx < b[0] - slack || mx > b[2] + slack || my < b[1] - slack || my > b[3] + slack) continue;
      if (it.size < nearSize && hitCtx.isPointInStroke(pathFor(it, k), mx, my)) {
        near = it;
        nearSize = it.size;
      }
    }
    return near;
  }

  // ---------- game ----------
  let screen = "menu"; // menu | play | end | review
  let game = null;

  const shuffle = (a) => {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const targetId = () => game.queue[game.i];
  const targetName = () => items.get(targetId()).c.name;

  function setScreen(s) {
    if (s !== "menu" && picking) setPicking(false);
    screen = s;
    stage.dataset.screen = s;
    $("#menu").hidden = s !== "menu";
    $("#end").hidden = s !== "end";
    $("#btn-results").hidden = s !== "review";
    if (s !== "play") cursorEl.hidden = true;
  }

  // ids: play just these countries (practice); otherwise the whole map
  async function startGame(ids) {
    loadHd();
    sfx.start();
    if (!(await refreshUnits())) return;
    const pool = ids || currentPool();
    if (!pool.length) return;
    const level = levelOf(settings.level);
    shownTarget = -1;
    globeView = null;
    game = {
      queue: shuffle(pool.slice()),
      total: pool.length,
      practice: !!ids,
      pendingRetry: new Set(), // missed, will be asked again
      retried: new Set(),
      streak: 0,
      bestStreak: 0,
      arrow: null,
      i: 0,
      tries: level.tries,
      left: level.tries,
      results: new Map(),
      wrong: 0,
      firstTry: 0,
      busy: false,
      t0: performance.now(),
      t1: null,
    };
    setScreen("play");
    buildMap(); // re-fit with room for the HUD
    updateHud();
  }

  function pick(it) {
    if (screen !== "play" || game.busy || !it || !it.pool || isType()) return;
    const level = levelOf(settings.level);
    if (level.fill && game.results.has(it.c.id) && !game.pendingRetry.has(it.c.id)) {
      // already filled in: its label shakes, no penalty
      it.shake = { t0: performance.now(), dur: 450 };
      touch(it);
      request(false);
      return;
    }
    if (it.c.id === targetId()) onCorrect(it);
    else onWrong(it);
  }

  function onCorrect(it) {
    const id = it.c.id;
    const tries = game.tries - game.left + 1;
    const isRetry = game.pendingRetry.has(id);
    if (isRetry) game.pendingRetry.delete(id); // score keeps the first try
    else {
      game.results.set(id, { ok: true, tries });
      if (tries === 1) game.firstTry++;
    }
    game.streak++;
    game.bestStreak = Math.max(game.bestStreak, game.streak);
    game.arrow = null;
    const col = isRetry ? colors.t1 : resultColor({ ok: true, tries });
    const now = performance.now();
    if (!levelOf(settings.level).fill || isRetry) {
      // nothing fills in on Hard/Expert, so give a brief glow to confirm
      it.flash = { color: col, t0: now, dur: 700 };
      touch(it);
    }
    it.pop = { t0: now, color: col };
    touch(it);
    sfx.right(game.streak);
    applyState();
    next();
  }

  function onWrong(it) {
    game.wrong++;
    game.left--;
    if (game.left > 0) sfx.wrong();
    const now = performance.now();
    // The label under the cursor does not change. The clicked country shows its own name and shakes.
    it.flash = { color: colors.wrong, t0: now, dur: 700 };
    it.tmp = { until: now + 1200, kind: "wrong" };
    it.shake = { t0: now, dur: 600 };
    touch(it);
    if (game.left > 0) game.arrow = { from: it.c.id, to: targetId(), t0: now, km: distanceKm(it.c.id, targetId()), px: isType() ? null : lastPx };
    if (game.left <= 0) miss(false);
    else {
      updateHud();
      request(false);
    }
  }

  function miss(skipped) {
    const it = items.get(targetId());
    const id = it.c.id;
    if (game.pendingRetry.has(id)) game.pendingRetry.delete(id);
    else game.results.set(id, { ok: false, skipped });
    game.busy = true;
    game.streak = 0;
    game.arrow = null;
    if (skipped) sfx.skip();
    else sfx.miss();
    let requeue = null;
    if (hint("retry") && !game.retried.has(id)) {
      game.retried.add(id);
      requeue = id;
    }
    const now = performance.now();
    const back = hint("fly") ? flyTo(it) : null;
    if (back) setTimeout(() => sfx.fly(true), skipped ? 120 : 380);
    const hold = back ? 2700 : 1800;
    const lead = back ? 650 : 0; // let the map arrive first
    it.pulse = { t0: now + lead, dur: hold - lead - 150 };
    it.tmp = { until: now + hold, kind: "reveal" };
    pings.push({ id, t0: now + lead });
    touch(it);
    applyState();
    updateHud();
    const g = game;
    if (back) setTimeout(() => game === g && flyBack(back), hold - 560);
    setTimeout(() => {
      if (game !== g) return; // left this round meanwhile
      game.busy = false;
      if (requeue) {
        // ask it again a few countries later
        game.queue.splice(Math.min(game.queue.length, game.i + 5), 0, requeue);
        game.pendingRetry.add(requeue);
        applyState();
      }
      next();
    }, hold);
  }

  // Zoom to a country for the reveal. Returns where to fly back to, or null if it's already in view.
  function flyTo(it) {
    if (isGlobe()) return globeFlyTo(it);
    const k0 = transform.k;
    const kMin = zoomBehavior.scaleExtent()[0];
    const shift = worldW ? (nearX(it.ax, W / 2) - (it.ax * k0 + transform.x)) / k0 : 0; // use the nearest copy
    it = { ...it, ax: it.ax + shift, bb: it.bb && [it.bb[0] + shift, it.bb[1], it.bb[2] + shift, it.bb[3]] };
    const k2 = Math.max(kMin, Math.min(5, (Math.min(W, H) * 0.3) / Math.max(it.size, 2))); // capped so you still see the surroundings
    const x = it.ax * k0 + transform.x,
      y = it.ay * k0 + transform.y;
    const inView = it.bb ? onScreen(it.bb, k0, -40) && it.bb[0] * k0 + transform.x > 40 && it.bb[2] * k0 + transform.x < W - 40 && it.bb[1] * k0 + transform.y > 40 && it.bb[3] * k0 + transform.y < H - 40 : x > 40 && x < W - 40 && y > 40 && y < H - 40;
    if (inView && k0 >= k2 * 0.6) return null;
    const back = transform;
    const t = d3.zoomIdentity.translate(W / 2 - it.ax * k2, H / 2 - it.ay * k2).scale(k2);
    d3.select(topCv).transition("fly").duration(650).call(zoomBehavior.transform, t);
    return back;
  }

  function next() {
    game.arrow = null;
    game.i++;
    if (game.i >= game.queue.length) return finish();
    game.left = game.tries;
    updateHud();
    if (isType()) {
      request(true);
      showTarget(true);
    }
  }

  function finish() {
    game.t1 = performance.now();
    clearInterval(timer);
    game.busy = true;
    setTimeout(() => {
      if (screen === "play") showEnd();
    }, 700);
  }

  // ---------- label under the cursor + HUD ----------
  let pillW = 80;
  function setPill() {
    if (game && game.i < game.queue.length && !isType()) {
      pillEl.innerHTML = `<span class="k">Find</span><b></b>`;
      pillEl.querySelector("b").textContent = targetName();
      pillW = pillEl.offsetWidth; // measured once per country, not on every mouse move
    } else pillEl.innerHTML = "";
  }
  const fmt = (ms) => {
    const t = Math.floor(ms / 1000);
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
  };
  let timer = null;
  let shownTarget = -1;
  function updateHud() {
    if (!game) return;
    const total = game.queue.length;
    const ok = [...game.results.values()].filter((r) => r.ok).length;
    $("#st-streak-n").textContent = game.streak;
    $("#st-ok").textContent = ok;
    $("#st-miss").textContent = game.results.size - ok;
    $("#st-prog").textContent = `${Math.min(game.i + 1, total)} / ${total}`;
    if (game.i < total) {
      $("#pips").innerHTML = Array.from({ length: game.tries }, (_, i) => `<i class="${i < game.left ? "" : "off"}"></i>`).join("");
      if (shownTarget !== game.i) {
        shownTarget = game.i;
        const typing = isType();
        $("#target-card").classList.toggle("typing", typing);
        $("#target-k").textContent = typing ? "Name it" : "Find";
        $("#target-name").hidden = typing;
        $("#type-form").hidden = !typing;
        $("#target-name").textContent = typing ? "" : targetName();
        if (typing) {
          typeIn.value = "";
          hideSug();
          if (!matchMedia("(pointer: coarse)").matches) setTimeout(() => typeIn.focus({ preventScroll: true }), 0);
        }
        setPill();
      }
    }
    clearInterval(timer);
    timer = setInterval(() => {
      $("#st-time").textContent = fmt((game.t1 || performance.now()) - game.t0);
    }, 250);
    $("#st-time").textContent = fmt((game.t1 || performance.now()) - game.t0);
  }

  // ---------- end screen ----------
  let lastMissed = [];
  function readBest() {
    try {
      return JSON.parse(localStorage.getItem("worldz-best") || "{}") || {};
    } catch (e) {
      return {};
    }
  }
  function showEnd() {
    const total = game.total;
    const ok = [...game.results.values()].filter((r) => r.ok).length;
    setTimeout(() => sfx.end(total ? ok / total : 0), 150);
    const ids = [...new Set(game.queue)];
    lastMissed = ids.filter((id) => !game.results.get(id).ok);
    const missed = lastMissed.map((id) => items.get(id).c).sort((a, b) => a.name.localeCompare(b.name));
    const pct = Math.round((ok / total) * 100);
    const time = game.t1 - game.t0;
    // best score per map (found first, then time), kept in this browser
    let bestLine = "",
      newBest = false;
    if (!game.practice) {
      const key = isStates() ? `states|${selectionKey()}|${settings.level}${isType() ? "|type" : ""}` : `${selectionKey()}|${settings.size}|${settings.level}${settings.places === "countries" ? "" : "|" + settings.places}${isType() ? "|type" : ""}`;
      const all = readBest();
      const prev = all[key];
      newBest = !prev || ok > prev.found || (ok === prev.found && time < prev.time);
      if (newBest) {
        all[key] = { found: ok, total, time };
        try {
          localStorage.setItem("worldz-best", JSON.stringify(all));
        } catch (e) {}
      }
      bestLine = newBest ? (prev ? `<b>New best on this map.</b> Previous: ${prev.found} / ${prev.total} in ${fmt(prev.time)}.` : "<b>First score on this map.</b>") : `Best on this map: <b>${prev.found} / ${prev.total} in ${fmt(prev.time)}</b>.`;
    }
    if (hint("streak")) bestLine += ` Longest streak: <b>${game.bestStreak}</b>.`;
    $("#end-best").innerHTML = hint("streak") ? bestLine.trim() : "";
    $("#end-score").textContent = `${ok} / ${total}`;
    $("#end-hand").textContent = hint("streak") && newBest && ok > 0 ? "new best!" : pct === 100 ? "flawless!" : pct >= 80 ? "great run" : pct >= 50 ? "not bad at all" : "keep exploring";
    const what = isStates() ? "states & provinces" : `${SIZES.find((s) => s.id === settings.size).name} ${settings.places === "countries" ? "countries" : settings.places === "territories" ? "territories" : "countries & territories"}`;
    $("#end-sub").textContent = `${game.practice ? "Practice · " : ""}${selectionName()} · ${what} · ${levelOf(settings.level).name}${isType() ? " · typed" : ""}${hint("borders") ? "" : " · no borders"}`;
    $("#end-stats").innerHTML = [
      [pct + "%", "found"],
      [Math.round((game.firstTry / total) * 100) + "%", "first try"],
      [fmt(time), "time"],
    ]
      .map(([b, s]) => `<div><b>${b}</b><span>${s}</span></div>`)
      .join("");
    $("#end-missed-wrap").hidden = !missed.length;
    const chips = $("#end-missed");
    chips.textContent = "";
    for (const c of missed) {
      const s = document.createElement("span");
      s.textContent = c.name;
      chips.appendChild(s);
    }
    $("#e-practice").textContent = `Practice ${missed.length === 1 ? "this one" : "these " + missed.length}`;
    setScreen("end");
    applyState();
  }

  // ---------- menu ----------
  function renderMenu() {
    const states = isStates();
    const sel = curSel();
    // what to learn
    segRow($("#subject-seg"), [
      ["countries", "Countries", `${D.countries.length} countries & territories`, "countries"],
      ["states", "States & provinces", `of any country · ${Object.keys(STATES_INDEX).length} countries`, "states"],
    ], settings.subject, (v) => {
      settings.subject = v;
      changed(true);
    });
    // continents (on a states map, a continent means "every country in it")
    const mg = $("#mode-grid");
    mg.innerHTML = "";
    const contCount = (list) => (states ? stateCountries({ continents: list, custom: [] }).reduce((a, id) => a + STATES_INDEX[id], 0) : poolFor(list, "all").length);
    const contSub = (list) => {
      const n = contCount(list);
      if (!states) return `${n} ${placesNoun(n)}`;
      const nc = stateCountries({ continents: list, custom: [] }).length;
      return `${nc} countries · ${n} states`;
    };
    const all = opt("World", (states ? contSub(CONTINENTS) : contSub(CONTINENTS) + " · everything"), isWorld(sel.continents), () => {
      sfx.tick();
      sel.continents = isWorld(sel.continents) && sel.custom.length ? [] : [...CONTINENTS];
      if (!states && !countryPool().length) settings.size = "all";
      changed(true);
    }, contIcon("world"));
    all.setAttribute("role", "button");
    mg.appendChild(all);
    for (const id of CONTINENTS) {
      const on = sel.continents.includes(id) && !isWorld(sel.continents);
      const b = opt(modeOf(id).name, contSub([id]), on, () => {
        let next;
        if (isWorld(sel.continents)) next = [id]; // from World, tapping a continent picks just that one
        else if (sel.continents.includes(id)) next = sel.continents.filter((x) => x !== id);
        else next = [...sel.continents, id];
        if (!next.length && !sel.custom.length) return; // keep something on the map
        sel.continents = CONTINENTS.filter((c) => next.includes(c));
        if (!states && !countryPool().length) settings.size = "all";
        if (!states && !countryPool().length) settings.places = "both";
        sfx.tick();
        changed(true);
      }, contIcon(id));
      b.setAttribute("role", "checkbox");
      mg.appendChild(b);
    }
    $("#map-h").textContent = states ? "Countries" : "Map";
    $("#mode-note").textContent = isWorld(sel.continents) ? "" : sel.continents.length > 1 ? `· ${contName(sel.continents)}` : sel.continents.length ? "· pick more to combine" : "· or just the countries below";
    // countries added by name or by clicking the map
    $("#cc-h").textContent = states ? "Countries to learn the states of" : "Add countries";
    $("#cc-note").textContent = sel.custom.length ? `· ${sel.custom.length} added` : states ? "· type, or click them on the map" : "· type, or click them on the map";
    $("#cc-in").placeholder = states ? "Type a country (e.g. Canada)…" : "Type a country…";
    renderChips();
    // Territories & dependencies (countries only)
    $("#places-wrap").hidden = states;
    $("#size-wrap").hidden = states;
    if (!states) {
      const ps = $("#places-seg");
      ps.innerHTML = "";
      const nTerr = poolFor(sel.continents, "all", "territories").length;
      for (const [v, name, sub, ic] of [
        ["countries", "Leave out", "countries only", "leaveOut"],
        ["both", "Include", `+${nTerr} with the countries`, "include"],
        ["territories", "Only", `just the ${nTerr}`, "only"],
      ]) {
        const b = document.createElement("button");
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", String(settings.places === v));
        b.disabled = v !== "countries" && nTerr === 0;
        b.innerHTML = `${icon(ic)}<span class="tx">${name}<small>${sub}</small></span>`;
        b.onclick = () => {
          settings.places = v;
          if (!countryPool().length) settings.size = "all";
          changed(true);
        };
        ps.appendChild(b);
      }
      $("#places-note").textContent = nTerr ? `· ${nTerr} on ${isWorld(sel.continents) ? "the world map" : "these maps"}` : sel.continents.length ? "· none on this map" : "· continents only";
      const sg = $("#size-seg");
      sg.innerHTML = "";
      for (const sz of SIZES) {
        const n = countryPool(sel, sz.id).length;
        const b = document.createElement("button");
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", String(settings.size === sz.id));
        b.disabled = n === 0;
        b.innerHTML = `${icon(sz.id)}<span class="tx">${sz.name}<small>${n ? n + " · " : ""}${sz.sub}</small></span>`;
        b.onclick = () => {
          settings.size = sz.id;
          changed(true);
        };
        sg.appendChild(b);
      }
      $("#size-note").textContent = sel.custom.length && settings.size !== "all" ? "· added countries always count" : "";
    }
    // how you answer
    segRow($("#answer-seg"), [
      ["click", "Click it", "find the named place", "click"],
      ["type", "Type it", "name the outlined place", "type"],
    ], settings.answer, (v) => setAnswer(v));
    // view
    segRow($("#view-seg"), [
      ["flat", "Flat map", "pan and zoom", "flat"],
      ["globe", "Globe", "drag to spin", "globe"],
    ], settings.view, (v) => {
      setView(v);
      renderMenu();
    });
    segRow($("#style-seg"), [
      ["classic", "Classic", "flat colours", "classic"],
      ["real", "Realistic", satOk ? "satellite imagery" : "needs graphics acceleration", "real"],
    ], isReal() ? "real" : "classic", (v) => setMapStyle(v));
    if (!satOk) $("#style-seg").children[1].disabled = true;
    segRow($("#borders-seg"), [
      ["on", "Borders", "outlines between places", "borders"],
      ["off", "Plain map", "no borders at all", "plain"],
    ], hint("borders") ? "on" : "off", (v) => {
      setHint("borders", v === "on");
      renderMenu();
    });
    const lg = $("#level-grid");
    lg.innerHTML = "";
    for (const l of LEVELS) {
      lg.appendChild(
        opt(l.name, l.desc + (isType() && (l.id === "easy" || l.id === "medium") ? " Name suggestions as you type." : ""), settings.level === l.id, () => {
          settings.level = l.id;
          sfx.tick();
          changed(false);
        }, icon(l.id)),
      );
    }
    const n = poolCount();
    $("#start-count").textContent = n ? `· ${n} ${placesNoun(n)}` : "· pick a country first";
    $("#btn-start").disabled = !n;
    $("#pick-n").textContent = sel.custom.length ? `${sel.custom.length} added` : "";
  }
  function segRow(el, rows, cur, onPick) {
    el.innerHTML = "";
    for (const [v, name, sub, ic] of rows) {
      const b = document.createElement("button");
      b.setAttribute("role", "radio");
      b.dataset.v = v;
      b.setAttribute("aria-checked", String(cur === v));
      b.innerHTML = `${ic ? icon(ic) : ""}<span class="tx">${name}<small>${sub}</small></span>`;
      b.onclick = () => cur !== v && onPick(v);
      el.appendChild(b);
    }
  }
  function renderChips() {
    const sel = curSel();
    const box = $("#cc-chips");
    box.textContent = "";
    for (const id of sel.custom) {
      const c = countryOf.get(id);
      const b = document.createElement("button");
      b.className = "chip";
      b.title = `Remove ${c.name}`;
      b.innerHTML = `<span></span><i aria-hidden="true">×</i>`;
      b.querySelector("span").textContent = `${c.flag ? c.flag + " " : ""}${c.name}${isStates() ? " · " + STATES_INDEX[id] : ""}`;
      b.onclick = () => toggleCustom(id);
      box.appendChild(b);
    }
    if (sel.custom.length > 1) {
      const clr = document.createElement("button");
      clr.className = "chip clear";
      clr.textContent = "Clear all";
      clr.onclick = () => {
        sel.custom = [];
        if (!sel.continents.length && !isStates()) sel.continents = [...CONTINENTS];
        changed(true);
      };
      box.appendChild(clr);
    }
  }
  // add or remove a country from the custom list
  function toggleCustom(id, forceAdd) {
    const sel = curSel();
    if (isStates() && !hasStates(id)) return flashNote(`${countryOf.get(id).name} has no states or provinces to learn`);
    if (sel.custom.includes(id)) {
      if (forceAdd) return;
      sel.custom = sel.custom.filter((x) => x !== id);
      sfx.pick(false);
    } else {
      sfx.pick(true);
      // from World, adding a country starts a list of your own
      if (isWorld(sel.continents)) sel.continents = [];
      sel.custom = [...sel.custom, id];
    }
    changed(true);
  }
  let noteTimer = 0;
  function flashNote(t) {
    const el = $("#cc-note");
    el.textContent = "· " + t;
    el.classList.add("warn");
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => {
      el.classList.remove("warn");
      renderMenu();
    }, 2200);
  }

  // ---------- menu icons (24px line icons; continents are drawn from the map data itself) ----------
  const svgI = (inner, cls = "") => `<svg class="mi ${cls}" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
  const GLOBE_I = '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.3 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.3-3.8-8.5s1.2-6.1 3.8-8.5z"/>';
  const bars = (n) => [5, 10, 15, 20].map((x, i) => `<path d="M${x} 19v-${3 + i * 4}" style="opacity:${i < n ? 1 : 0.28}"/>`).join("");
  const ICONS = {
    countries: '<path d="M5 21V4"/><path d="M5 4.5h12.5l-2.5 4 2.5 4H5"/>',
    states: '<rect x="3.5" y="4" width="17" height="16" rx="2.5"/><path d="M3.5 11.5H11V4M11 11.5V20M11 14.5h9.5"/>',
    world: GLOBE_I,
    leaveOut: '<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>',
    include: '<circle cx="12" cy="12" r="8.5"/><path d="M12 8v8M8 12h8"/>',
    only: '<path d="M3 17c3-2 6-2 9 0s6 2 9 0"/><path d="M8 14c0-3 2-6 4-6s4 3 4 6"/>',
    all: '<circle cx="7" cy="15" r="2.5"/><circle cx="16" cy="12" r="5"/><circle cx="8" cy="7" r="1.5"/>',
    small: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8.5" style="opacity:.3"/>',
    big: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3" style="opacity:.3"/>',
    click: '<path d="M6 3.5l12.5 7-5.6 1.6-1.9 5.9z"/><path d="M13 12.2l5 5.3"/>',
    type: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7.5 14h9"/>',
    flat: '<path d="M3 6.5l6-2.5 6 2.5 6-2.5v13.5l-6 2.5-6-2.5-6 2.5z"/><path d="M9 4v13.5M15 6.5V20"/>',
    globe: GLOBE_I,
    classic: '<path d="M12 3.5a8.5 8.5 0 1 0 0 17c1 0 1.6-.7 1.6-1.5 0-.5-.2-.8-.5-1.1-.2-.3-.4-.6-.4-1 0-.8.7-1.5 1.5-1.5h1.8a4.5 4.5 0 0 0 4.5-4.5c0-4.2-3.8-7.4-8.5-7.4z"/><circle cx="7.5" cy="11" r=".6"/><circle cx="11" cy="7.5" r=".6"/><circle cx="15.5" cy="8.5" r=".6"/>',
    real: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M3.5 17l5-6 4 4.5 2.5-3 5.5 5.5"/><circle cx="16" cy="9" r="1.6"/>',
    borders: '<path d="M4 5.5l6-2 4 3 6-2v14.5l-6 2-4-3-6 2z"/><path d="M10 3.5v14.5M14 6.5V21"/>',
    plain: '<path d="M4 5.5l6-2 4 3 6-2v14.5l-6 2-4-3-6 2z"/>',
    easy: bars(1),
    medium: bars(2),
    hard: bars(3),
    expert: bars(4),
    // hints
    label: '<path d="M3.5 12.5V5a1.5 1.5 0 0 1 1.5-1.5h7.5l8 8-9 9-8-8z"/><circle cx="8" cy="8" r="1.3"/>',
    arrow: '<path d="M5 19L19 5M10 5h9v9"/>',
    neighbours: '<path d="M8 3.5l4 2.3v4.6L8 12.7l-4-2.3V5.8z"/><path d="M16 9.5l4 2.3v4.6l-4 2.3-4-2.3v-4.6z"/><path d="M8 13.5l4 2.3v4.6" style="opacity:.4"/>',
    fly: '<path d="M2.5 13.5l7.5-1.5L15 4.5c.8-1 2.6-1 3 0s-.2 2.2-1 2.8l-6.5 5.2L9 20l-2-1 .5-5.5-4 .5z"/>',
    retry: '<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/>',
    tints: '<path d="M12 3.5s6 6.3 6 10.5a6 6 0 0 1-12 0c0-4.2 6-10.5 6-10.5z"/>',
    dots: '<circle cx="6" cy="12" r="1.8"/><circle cx="12" cy="7" r="1.8"/><circle cx="17.5" cy="14" r="1.8"/><circle cx="11" cy="17.5" r="1.2"/>',
    streak: '<path d="M12 21c-4 0-6.5-2.8-6.5-6.3 0-3.7 3.2-5.5 3.7-9.7 2.4 1.5 3.6 3.7 3.8 5.7 1-.8 1.6-2 1.8-3.3 2 1.6 3.7 4.4 3.7 7.3 0 3.5-2.5 6.3-6.5 6.3z"/>',
  };
  const icon = (id) => svgI(ICONS[id] || "");
  // continent silhouettes, drawn once from the country outlines
  const contIcons = new Map();
  function contIcon(id) {
    if (id === "world") return svgI(GLOBE_I);
    if (contIcons.has(id)) return contIcons.get(id);
    const [w, s, e, n] = modeOf(id).box;
    const pr = d3.geoEquirectangular().rotate([-(w + e) / 2, 0]);
    const pts = [];
    for (let x = w; x <= e; x += (e - w) / 8) for (const y of [s, n]) pts.push([x, y]);
    pr.fitExtent([[2, 2], [38, 30]], { type: "MultiPoint", coordinates: pts }).clipExtent([[0, 0], [40, 32]]);
    const path = d3.geoPath(pr).digits(1);
    let d = "";
    for (const c of D.countries) {
      if (!c.geometry || !c.continents.includes(id)) continue;
      const g = simplifyGeo(c.geometry, 0.9);
      if (g) d += path({ type: "Feature", geometry: g }) || "";
    }
    const html = `<svg class="mi cont" viewBox="0 0 40 32" aria-hidden="true"><path d="${d}"/></svg>`;
    contIcons.set(id, html);
    return html;
  }
  function opt(title, sub, checked, onclick, ic) {
    const b = document.createElement("button");
    b.className = "opt";
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(checked));
    b.innerHTML = `${ic || ""}<span class="tx"><span class="t"></span><span class="s"></span></span>`;
    if (ic) b.classList.add("has-ic");
    b.querySelector(".t").textContent = title;
    b.querySelector(".s").textContent = sub;
    b.onclick = onclick;
    return b;
  }
  function changed(rebuild) {
    saveSettings();
    if (rebuild) globeView = null;
    renderMenu();
    if (rebuild && screen === "menu") refreshUnits().then((ok) => ok && screen === "menu" && buildMap());
  }

  // ---------- input ----------
  let swallowClick = false,
    dragEndedAt = -1e9,
    lastPx = null; // where the last click landed (screen x), so the arrow starts from that copy
  topCv.addEventListener("click", (ev) => {
    if (swallowClick) {
      swallowClick = false;
      return;
    }
    if (performance.now() - dragEndedAt < 120) return;
    if (screen === "menu") {
      const r = topCv.getBoundingClientRect();
      const c = countryAt(ev.clientX - r.left, ev.clientY - r.top);
      if (c) menuClick(c);
      return;
    }
    if (screen !== "play") return;
    const r = topCv.getBoundingClientRect();
    lastPx = ev.clientX - r.left;
    pick(hit(lastPx, ev.clientY - r.top));
  });

  function moveCursor() {
    if (!ptr) return;
    if (screen === "menu" && ptr.type !== "touch") {
      if (globeMoving) return;
      const c = countryAt(ptr.x, ptr.y);
      if (c !== menuHover) {
        menuHover = c;
        setMenuPill(c);
        dirtyTop = true;
        if (!raf) raf = requestAnimationFrame(frame);
      }
      cursorEl.hidden = !c;
      const half = pillW / 2 + 8;
      const lx = Math.max(half, Math.min(stageRect.width - half, ptr.x)) - ptr.x;
      pillEl.style.transform = `translateX(calc(-50% + ${lx}px))`;
      cursorEl.style.transform = `translate3d(${ptr.x}px,${ptr.y}px,0)`;
      return;
    }
    if (screen === "play" && ptr.type !== "touch") {
      cursorEl.hidden = !hint("label") || isType();
      // keep the label on screen near the edges
      const half = pillW / 2 + 8;
      const lx = Math.max(half, Math.min(stageRect.width - half, ptr.x)) - ptr.x;
      pillEl.style.transform = `translateX(calc(-50% + ${lx}px))`;
      cursorEl.style.transform = `translate3d(${ptr.x}px,${ptr.y}px,0)`;
      if (globeMoving) return;
      const h = hit(ptr.x, ptr.y);
      if (h !== hover) {
        hover = h;
        dirtyTop = true;
        if (!raf) raf = requestAnimationFrame(frame);
      }
    }
  }
  stage.addEventListener("pointermove", (ev) => {
    if ((screen !== "play" && screen !== "menu") || ev.pointerType === "touch") return;
    // only over the map itself, not over the buttons or the Hints panel
    if (ev.target !== topCv) {
      cursorEl.hidden = true;
      ptr = null;
      if (menuHover) {
        menuHover = null;
        request(false);
      }
      return;
    }
    ptr = { x: ev.clientX - stageRect.left, y: ev.clientY - stageRect.top, type: ev.pointerType };
    ptrDirty = true;
    if (!raf) raf = requestAnimationFrame(frame);
  });
  stage.addEventListener("pointerleave", () => {
    cursorEl.hidden = true;
    if (menuHover) {
      menuHover = null;
      request(false);
    }
    if (hover) {
      hover = null;
      request(false);
    }
  });



  // ---------- sound effects (made on the fly with Web Audio, so there are no files to load) ----------
  const sfx = (() => {
    let ac = null,
      out = null,
      noiseBuf = null;
    const ready = () => {
      if (!settings.sound) return null;
      try {
        if (!ac) {
          ac = new (window.AudioContext || window.webkitAudioContext)();
          out = ac.createDynamicsCompressor();
          const g = ac.createGain();
          g.gain.value = 0.55;
          out.connect(g).connect(ac.destination);
          noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
          const d = noiseBuf.getChannelData(0);
          for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        }
        if (ac.state === "suspended") ac.resume();
        return ac;
      } catch (e) {
        return null;
      }
    };
    // one note: frequency (optionally gliding to `to`), start offset, length, wave, loudness
    function tone(f, at, dur, type = "sine", vol = 0.25, to = 0) {
      const t = ac.currentTime + at;
      const o = ac.createOscillator(),
        g = ac.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f, t);
      if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(out);
      o.start(t);
      o.stop(t + dur + 0.02);
    }
    // filtered noise: a whoosh when the filter sweeps
    function whoosh(at, dur, f0, f1, vol = 0.18) {
      const t = ac.currentTime + at;
      const src = ac.createBufferSource(),
        bp = ac.createBiquadFilter(),
        g = ac.createGain();
      src.buffer = noiseBuf;
      src.loop = true;
      bp.type = "bandpass";
      bp.Q.value = 1.4;
      bp.frequency.setValueAtTime(f0, t);
      bp.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.6);
      bp.frequency.exponentialRampToValueAtTime(f0 * 0.8, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.35);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(bp).connect(g).connect(out);
      src.start(t);
      src.stop(t + dur + 0.05);
    }
    const NOTES = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.7, 1318.5]; // C major pentatonic-ish climb
    return {
      // right answer: a bright two-note chime that climbs with your streak
      right(streak = 1) {
        if (!ready()) return;
        const i = Math.min(NOTES.length - 2, Math.max(0, streak - 1) % 6);
        tone(NOTES[i], 0, 0.16, "triangle", 0.22);
        tone(NOTES[i + 2] || NOTES[i] * 1.5, 0.07, 0.32, "triangle", 0.2);
        tone(NOTES[i + 2] * 2, 0.07, 0.25, "sine", 0.05);
      },
      wrong() {
        if (!ready()) return;
        tone(196, 0, 0.18, "square", 0.08, 140);
        tone(147, 0.09, 0.22, "square", 0.07, 104);
      },
      // ran out of guesses
      miss() {
        if (!ready()) return;
        tone(392, 0, 0.16, "triangle", 0.18);
        tone(330, 0.13, 0.16, "triangle", 0.16);
        tone(262, 0.26, 0.34, "triangle", 0.16, 247);
      },
      skip() {
        if (!ready()) return;
        tone(440, 0, 0.08, "sine", 0.12, 330);
      },
      fly(long = true) {
        if (!ready()) return;
        whoosh(0, long ? 0.7 : 0.45, 300, 1800, long ? 0.22 : 0.14);
      },
      // a country added to (or taken off) your list
      pick(on = true) {
        if (!ready()) return;
        tone(on ? 660 : 520, 0, 0.09, "sine", 0.16, on ? 990 : 390);
      },
      tick() {
        if (!ready()) return;
        tone(1400, 0, 0.03, "sine", 0.05);
      },
      start() {
        if (!ready()) return;
        whoosh(0, 0.5, 200, 1200, 0.12);
        [523.25, 659.25, 783.99].forEach((f, i) => tone(f, 0.05 + i * 0.07, 0.22, "triangle", 0.14));
      },
      // end of a round: a short fanfare, grander for a better score
      end(frac) {
        if (!ready()) return;
        const seq = frac >= 0.9 ? [523.25, 659.25, 783.99, 1046.5, 1318.5] : frac >= 0.6 ? [523.25, 659.25, 783.99, 1046.5] : [392, 523.25, 659.25];
        seq.forEach((f, i) => tone(f, i * 0.11, i === seq.length - 1 ? 0.6 : 0.18, "triangle", 0.18));
        if (frac >= 0.9) seq.forEach((f, i) => tone(f * 2, 0.55 + i * 0.05, 0.25, "sine", 0.04));
      },
    };
  })();
  function setSound(on) {
    settings.sound = on;
    saveSettings();
    renderSound();
    if (on) sfx.pick(true);
  }
  function renderSound() {
    for (const b of document.querySelectorAll(".btn-sound")) {
      b.setAttribute("aria-pressed", String(settings.sound));
      b.title = settings.sound ? "Sound on: click to mute (M)" : "Sound off: click to turn on (M)";
      b.querySelector(".snd-waves").style.display = settings.sound ? "" : "none";
      b.querySelector(".snd-x").style.display = settings.sound ? "none" : "";
    }
  }
  for (const b of document.querySelectorAll(".btn-sound")) b.onclick = () => setSound(!settings.sound);

  // ---------- picking countries on the menu map ----------
  let menuHover = null, // country under the pointer on the menu map
    cAnchors = null, // projected centres of small countries (for clicking them near-miss)
    picking = false;
  const cBounds = new Map();
  // the country under a screen point, from the real outlines (works whatever's drawn: countries or states)
  function countryAt(px, py) {
    if (!proj) return null;
    const k = transform.k;
    const mx = foldX((px - transform.x) / k),
      my = (py - transform.y) / k;
    const ll = proj.invert ? proj.invert([mx, my]) : null;
    const front = (p) => !isGlobe() || d3.geoDistance(p, [-globeView.rot[0], -globeView.rot[1]]) < Math.PI / 2 - 0.01;
    if (ll && isFinite(ll[0]) && isFinite(ll[1]) && front(ll)) {
      let best = null;
      for (const c of D.countries) {
        if (!c.geometry) continue;
        let b = cBounds.get(c.id);
        if (!b) cBounds.set(c.id, (b = d3.geoBounds({ type: "Feature", geometry: c.geometry })));
        const [[w, s], [e, n]] = b;
        if (ll[1] < s || ll[1] > n) continue;
        if (w <= e ? ll[0] < w || ll[0] > e : ll[0] < w && ll[0] > e) continue;
        if ((!best || c.area < best.area) && d3.geoContains({ type: "Feature", geometry: c.geometry }, ll)) best = c;
      }
      if (best) return best;
    }
    // tiny countries: the nearest one within a few pixels
    if (!cAnchors) cAnchors = D.countries.filter((c) => c.area < 30000 || !c.geometry).map((c) => ({ c, ll: anchorOf(c), p: proj(anchorOf(c)) })).filter((a) => a.p);
    let near = null,
      bd = 12 * 12;
    for (const a of cAnchors) {
      if (!front(a.ll)) continue;
      const dx = nearX(a.p[0], px) - px,
        dy = a.p[1] * k + transform.y - py,
        d = dx * dx + dy * dy;
      if (d < bd) {
        bd = d;
        near = a.c;
      }
    }
    return near;
  }
  // already on the map because its whole continent is
  const viaContinent = (c) => {
    const sel = curSel();
    // from World, clicking a country starts a list of your own instead
    return sel.continents.length > 0 && !isWorld(sel.continents) && inConts(c, sel.continents) && (!isStates() || hasStates(c.id));
  };
  function setMenuPill(c) {
    if (!c) return;
    const sel = curSel();
    const k = isStates() && !hasStates(c.id) ? "no states" : sel.custom.includes(c.id) ? "remove" : viaContinent(c) ? "already in" : "add";
    pillEl.innerHTML = `<span class="k"></span><b></b>`;
    pillEl.querySelector(".k").textContent = k;
    pillEl.querySelector("b").textContent = c.name;
    pillW = pillEl.offsetWidth;
  }
  function menuClick(c) {
    const sel = curSel();
    if (!sel.custom.includes(c.id) && viaContinent(c)) return flashNote(`${c.name} is already in ${contName(sel.continents.filter((x) => c.continents.includes(x)))}`);
    toggleCustom(c.id);
    if (menuHover === c) setMenuPill(c);
  }
  function setPicking(on) {
    picking = on;
    stage.classList.toggle("picking", on);
    $("#pick-bar").hidden = !on;
    renderMenu();
  }
  $("#cc-pick").onclick = () => setPicking(true);
  $("#pick-done").onclick = () => setPicking(false);

  // ---------- names: loose matching for typed answers ----------
  const COUNTRY_ALIASES = {
    USA: ["United States of America", "USA", "US", "America"], GBR: ["UK", "Great Britain", "Britain"], CZE: ["Czech Republic"], COD: ["Democratic Republic of the Congo", "DRC", "Congo-Kinshasa"], COG: ["Congo", "Congo-Brazzaville"],
    CIV: ["Cote d'Ivoire"], SWZ: ["Swaziland"], MKD: ["Macedonia"], MMR: ["Burma"], TLS: ["East Timor"], CPV: ["Cabo Verde"], KOR: ["Korea", "Republic of Korea"], PRK: ["DPRK"], VAT: ["Holy See", "Vatican"],
    ARE: ["UAE", "Emirates"], TUR: ["Turkey"], NLD: ["Holland"], RUS: ["Russian Federation"], BIH: ["Bosnia"], FSM: ["Federated States of Micronesia"], KNA: ["St Kitts"], VCT: ["St Vincent"], LCA: ["St Lucia"],
    STP: ["Sao Tome"], GMB: ["The Gambia"], BHS: ["The Bahamas"], PSE: ["Palestinian Territories"], FLK: ["Falklands", "Malvinas"], SGS: ["South Georgia and the South Sandwich Islands"], MAC: ["Macao"],
    VIR: ["US Virgin Islands"], VGB: ["BVI"], CAF: ["CAR"], TWN: ["Republic of China"], IRN: ["Persia"], VNM: ["Viet Nam"], BRN: ["Brunei Darussalam"], SHN: ["Saint Helena", "St Helena"], ATG: ["Antigua"], TTO: ["Trinidad"],
  };
  const SUFFIX = /\s(province|prefecture|state|region|county|governorate|department|oblast|district|territory|parish|canton|municipality|islands?)$/;
  const norm = (t) =>
    String(t)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/\bsaint\b|\bste?\b\.?/g, "st")
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .replace(/^the\s/, "");
  const keysOf = (t) => {
    const n = norm(t);
    const out = [n.replace(/ /g, "")];
    const m = n.replace(SUFFIX, "");
    if (m !== n && m.length > 2) out.push(m.replace(/ /g, ""));
    return out;
  };
  const keyCache = new WeakMap();
  function nameKeys(c) {
    let k = keyCache.get(c);
    if (!k) {
      k = new Set();
      for (const t of [c.name, c.base, ...(c.aliases || []), ...(COUNTRY_ALIASES[c.id] || [])]) if (t) keysOf(t).forEach((x) => x && k.add(x));
      keyCache.set(c, k);
    }
    return k;
  }
  function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      let rowMin = i;
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        rowMin = Math.min(rowMin, cur[j]);
      }
      if (rowMin > max) return max + 1;
      prev = cur;
    }
    return prev[b.length];
  }
  // 2 = exact (ignoring case, accents, punctuation, "province" etc.), 1 = a small typo, 0 = no
  function nameMatch(c, text) {
    const qs = keysOf(text);
    const keys = nameKeys(c);
    if (qs.some((q) => keys.has(q))) return 2;
    for (const q of qs)
      for (const key of keys) {
        if (key.length < 5) continue;
        if (lev(q, key, key.length >= 10 ? 2 : 1) <= (key.length >= 10 ? 2 : 1)) return 1;
      }
    return 0;
  }

  // ---------- type mode ----------
  const typeIn = $("#type-in");
  const typeForm = $("#type-form");
  function submitTyped(text) {
    if (screen !== "play" || !game || game.busy || !isType() || game.i >= game.queue.length) return;
    if (!norm(text)) return;
    hideSug();
    const t = items.get(targetId());
    if (nameMatch(t.c, text)) {
      typeIn.value = "";
      return onCorrect(t);
    }
    // did they name another place on the map? show them where that one is
    let other = null;
    for (const it of poolItems) if (it !== t && nameMatch(it.c, text) === 2) other = it;
    if (!other) for (const it of poolItems) if (it !== t && nameMatch(it.c, text) === 1) other = it;
    typeIn.value = "";
    typeForm.classList.remove("shake");
    void typeForm.offsetWidth;
    typeForm.classList.add("shake");
    if (other) return onWrong(other);
    game.wrong++;
    game.left--;
    if (game.left > 0) sfx.wrong();
    if (game.left <= 0) miss(false);
    else updateHud();
  }
  // Bring the place to name into view (zooming in on small ones).
  function showTarget(animate) {
    if (!game || game.i >= game.queue.length || !proj) return;
    const it = items.get(targetId());
    if (!it) return;
    if (isGlobe()) {
      if (!animate) return;
      const g = anchorOf(it.c);
      const centre = [-globeView.rot[0], -globeView.rot[1]];
      if (!it.hidden && d3.geoDistance(g, centre) < 0.9 && (it.size > 14 || isDot(it, 1))) return;
      animateGlobe({ rot: [-g[0], -clampN(g[1], -75, 75)], zoom: clampN(Math.max(globeView.zoom, it.c.area < 50000 ? 3 : it.c.area < 300000 ? 1.8 : 1), 1, 12) }, 650);
      sfx.fly(false);
      return;
    }
    const k0 = transform.k;
    const shift = worldW ? (nearX(it.ax, W / 2) - (it.ax * k0 + transform.x)) / k0 : 0;
    const ax = it.ax + shift;
    const bb = it.bb && [it.bb[0] + shift, it.bb[1], it.bb[2] + shift, it.bb[3]];
    const top = 96, m = 50;
    const inView = bb ? bb[0] * k0 + transform.x > m && bb[2] * k0 + transform.x < W - m && bb[1] * k0 + transform.y > top && bb[3] * k0 + transform.y < H - m : ax * k0 + transform.x > m && ax * k0 + transform.x < W - m && it.ay * k0 + transform.y > top && it.ay * k0 + transform.y < H - m;
    const bigEnough = !it.hi || it.size * k0 >= 16 || isDot(it, k0);
    if (inView && bigEnough) return;
    const kMin = zoomBehavior.scaleExtent()[0];
    let k2 = k0;
    if (!bigEnough) k2 = Math.min(40, 40 / Math.max(it.size, 0.2));
    if (bb && it.size * k2 > Math.min(W, H - top) * 0.75) k2 = Math.max(kMin, (Math.min(W, H - top) * 0.6) / it.size);
    const t = d3.zoomIdentity.translate(W / 2 - ax * k2, (H + top - m) / 2 - it.ay * k2).scale(k2);
    const sel = d3.select(topCv);
    if (animate) {
      sel.transition("fly").duration(600).call(zoomBehavior.transform, t);
      sfx.fly(false);
    }
    else sel.call(zoomBehavior.transform, t);
  }
  function setAnswer(v) {
    if (settings.answer === v) return;
    settings.answer = v;
    saveSettings();
    renderAnswer();
    renderMenu();
    if (screen === "play" && game) {
      shownTarget = -1;
      hover = null;
      cursorEl.hidden = true;
      hideSug();
      if (!isType()) typeIn.blur();
      updateHud();
      if (isType()) showTarget(true);
      request(true);
    }
  }
  function renderAnswer() {
    const b = $("#btn-answer");
    b.textContent = isType() ? "Click it" : "Type it";
    b.title = isType() ? "Switch to clicking the place you're asked for (T)" : "Switch to typing the name of the outlined place (T)";
  }
  $("#btn-answer").onclick = () => setAnswer(isType() ? "click" : "type");

  // ---------- suggestion lists (adding countries, and naming places on Easy / Medium) ----------
  function suggester(input, list, getItems, choose) {
    let rows = [],
      active = -1;
    const draw = () => {
      list.innerHTML = "";
      rows.forEach((r, i) => {
        const li = document.createElement("li");
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", String(i === active));
        li.innerHTML = `<span></span><small></small>`;
        li.querySelector("span").textContent = r.label;
        li.querySelector("small").textContent = r.sub || "";
        li.onpointerdown = (e) => {
          e.preventDefault();
          choose(r.value);
        };
        list.appendChild(li);
      });
      list.hidden = !rows.length;
    };
    const update = () => {
      rows = getItems(input.value);
      active = rows.length ? 0 : -1;
      draw();
    };
    input.addEventListener("input", update);
    input.addEventListener("focus", () => input.value && update());
    input.addEventListener("blur", () => setTimeout(() => (list.hidden = true), 100));
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!rows.length) return;
        e.preventDefault();
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
        draw();
      } else if (e.key === "Escape") {
        rows = [];
        draw();
      }
    });
    return {
      current: () => (!list.hidden && active >= 0 ? rows[active] : null),
      hide: () => {
        rows = [];
        draw();
      },
    };
  }
  // ranks names for a typed prefix: starts-with first, then contains
  function rankNames(entries, q) {
    const n = norm(q).replace(/ /g, "");
    if (!n) return [];
    const out = [];
    for (const e of entries) {
      let best = 9;
      for (const key of e.keys) {
        if (key.startsWith(n)) best = Math.min(best, key === n ? 0 : 1);
        else if (key.includes(n)) best = Math.min(best, 2);
      }
      if (best < 9) out.push([best, e]);
    }
    return out.sort((a, b) => a[0] - b[0] || a[1].label.localeCompare(b[1].label)).map((x) => x[1]);
  }
  const ccIn = $("#cc-in");
  const ccSug = suggester(
    ccIn,
    $("#cc-sug"),
    (q) => {
      const sel = curSel();
      const entries = D.countries.filter((c) => !isStates() || hasStates(c.id)).map((c) => ({ label: `${c.flag ? c.flag + " " : ""}${c.name}`, sub: sel.custom.includes(c.id) ? "added ✓" : isStates() ? `${STATES_INDEX[c.id]} states / provinces` : c.continents[0], value: c.id, keys: nameKeys(c) }));
      return rankNames(entries, q).slice(0, 8);
    },
    (id) => {
      ccIn.value = "";
      ccSug.hide();
      toggleCustom(id, true);
      ccIn.focus();
    },
  );
  ccIn.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const r = ccSug.current();
    if (r) {
      ccIn.value = "";
      ccSug.hide();
      toggleCustom(r.value, true);
    }
  });
  const typeSug = suggester(
    typeIn,
    $("#type-sug"),
    (q) => {
      if (!game || !(settings.level === "easy" || settings.level === "medium")) return [];
      const seen = new Set();
      const entries = [];
      for (const it of poolItems) {
        if (seen.has(it.c.name)) continue;
        seen.add(it.c.name);
        entries.push({ label: it.c.name, value: it.c.name, keys: [norm(it.c.name).replace(/ /g, ""), ...(it.c.base ? [norm(it.c.base).replace(/ /g, "")] : [])] });
      }
      return norm(q).length < 2 ? [] : rankNames(entries, q).slice(0, 6);
    },
    (name) => submitTyped(name),
  );
  const hideSug = () => typeSug.hide();
  typeForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const r = typeSug.current();
    submitTyped(r ? r.value : typeIn.value);
  });
  typeForm.addEventListener("animationend", () => typeForm.classList.remove("shake"));

  // borders on / off (also in Hints)
  $("#btn-borders").onclick = () => setHint("borders", !hint("borders"));

  function flyBack(back) {
    if (isGlobe()) animateGlobe(back, 550);
    else d3.select(topCv).transition("fly").duration(550).call(zoomBehavior.transform, back);
  }
  const zoomBy = (f) => (isGlobe() ? animateGlobe({ rot: globeView.rot.slice(), zoom: clampN(globeView.zoom * f, 0.8, 40) }, 220) : d3.select(topCv).transition().duration(220).call(zoomBehavior.scaleBy, f));
  $("#z-in").onclick = () => zoomBy(1.7);
  $("#z-out").onclick = () => zoomBy(1 / 1.7);
  $("#z-reset").onclick = () => {
    if (isGlobe()) return animateGlobe(globeSpawn, 400);
    // after lots of sideways dragging, hop to the copy of the start view that's nearest first
    const span = worldW * transform.k;
    if (span) {
      const nx = transform.x - Math.round(transform.x / span) * span;
      if (nx !== transform.x) d3.select(topCv).call(zoomBehavior.transform, d3.zoomIdentity.translate(nx, transform.y).scale(transform.k));
    }
    d3.select(topCv).transition().duration(300).call(zoomBehavior.transform, d3.zoomIdentity);
  };

  // ---------- globe: drag to spin, scroll to zoom ----------
  // While it moves, a quick picture is drawn from lighter outlines; when it stops, the full map
  // (detailed outlines, labels, dots, clicks) is rebuilt for the new angle.
  let quickGeo = null,
    quickFor = null;
  function simplifyGeo(g, tol) {
    const polys = (g.type === "Polygon" ? [g.coordinates] : g.coordinates)
      .map((poly) =>
        poly
          .map((ring) => {
            const out = [ring[0]];
            for (let i = 1; i < ring.length - 1; i++) {
              const a = out[out.length - 1],
                b = ring[i];
              if (Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]) >= tol) out.push(b);
            }
            out.push(ring[ring.length - 1]);
            return out;
          })
          .filter((r) => r.length >= 4),
      )
      .filter((p) => p.length);
    return polys.length ? fixWinding({ type: "MultiPolygon", coordinates: polys }) : null;
  }
  function quickShapes() {
    if (!quickGeo) {
      quickGeo = [];
      for (const geom of ctxGeoms()) {
        const g = simplifyGeo(geom, 0.3);
        if (g) quickGeo.push({ id: null, f: { type: "Feature", geometry: g } });
      }
      for (const c of U)
        if (c.geometry) {
          const g = simplifyGeo(c.geometry, 0.3);
          if (g) quickGeo.push({ id: c.id, f: { type: "Feature", geometry: g } });
        }
    }
    return quickGeo;
  }
  function globeQuick() {
    globeMoving = true;
    proj.rotate(globeView.rot).scale(globeR * globeView.zoom);
    placeSea();
    drawSat();
    if (glCv) glCv.style.visibility = "hidden";
    baseCv.style.display = "";
    baseCv.style.transform = "";
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.clearRect(0, 0, baseCv.width, baseCv.height);
    tctx.setTransform(1, 0, 0, 1, 0, 0);
    tctx.clearRect(0, 0, topCv.width, topCv.height);
    bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bctx.lineWidth = 0.8;
    bctx.lineJoin = "round";
    bctx.strokeStyle = colors.stroke;
    const path = d3.geoPath(proj, bctx);
    const borders = hint("borders");
    for (const q of quickShapes()) {
      const it = q.id && items.get(q.id);
      bctx.beginPath();
      path(q.f);
      bctx.fillStyle = !q.id ? ctxColor() : it ? landColor(it) : colors.land;
      bctx.fill("evenodd");
      if (borders) bctx.stroke();
      else if (!isReal()) {
        bctx.strokeStyle = bctx.fillStyle;
        bctx.stroke();
        bctx.strokeStyle = colors.stroke;
      }
    }
  }
  let settleTimerG = 0;
  function globeSettleSoon() {
    clearTimeout(settleTimerG);
    settleTimerG = setTimeout(globeSettle, 160);
  }
  // Rebuild the full map for the new angle, keeping any flashes / labels that are still running.
  function globeSettle() {
    clearTimeout(settleTimerG);
    if (!isGlobe()) return;
    const old = items,
      keepPings = pings;
    globeMoving = false;
    buildMap();
    for (const [id, it] of old) {
      const nu = items.get(id);
      if (!nu) continue;
      let any = false;
      for (const f of ["flash", "pulse", "tmp", "shake", "pop"])
        if (it[f]) {
          nu[f] = it[f];
          any = true;
        }
      if (any) active.add(nu);
    }
    pings = keepPings;
    if (glCv) glCv.style.visibility = "";
    if (gl) baseCv.style.display = "none";
    request(true);
  }
  let globeAnim = 0;
  function animateGlobe(to, dur) {
    if (!to) return;
    cancelAnimationFrame(globeAnim);
    const from = { rot: globeView.rot.slice(), zoom: globeView.zoom };
    const dl = ((((to.rot[0] - from.rot[0] + 540) % 360) + 360) % 360) - 180; // the short way round
    const t0 = performance.now();
    const step = (now) => {
      const e = Math.min(1, (now - t0) / dur),
        q = d3.easeCubicInOut(e);
      globeView = { rot: [from.rot[0] + dl * q, from.rot[1] + (to.rot[1] - from.rot[1]) * q], zoom: from.zoom * Math.pow(to.zoom / from.zoom, q) };
      globeQuick();
      if (e < 1) globeAnim = requestAnimationFrame(step);
      else globeSettle();
    };
    globeAnim = requestAnimationFrame(step);
  }
  function globeFlyTo(it) {
    const g = anchorOf(it.c);
    const centre = [-globeView.rot[0], -globeView.rot[1]];
    if (!it.hidden && d3.geoDistance(g, centre) < 0.5 && it.size > 24) return null; // already in front of you
    const back = { rot: globeView.rot.slice(), zoom: globeView.zoom };
    const zoom = clampN(Math.max(globeView.zoom, it.c.area < 200000 ? 2.4 : 1.4), 1, 5);
    animateGlobe({ rot: [-g[0], -clampN(g[1], -75, 75)], zoom }, 650);
    return back;
  }
  let gDrag = null;
  topCv.addEventListener("pointerdown", (ev) => {
    if (!isGlobe() || ev.button) return;
    cancelAnimationFrame(globeAnim);
    gDrag = { x: ev.clientX, y: ev.clientY, rot: globeView.rot.slice(), moved: false, id: ev.pointerId };
  });
  topCv.addEventListener("pointermove", (ev) => {
    if (!gDrag || ev.pointerId !== gDrag.id) return;
    const dx = ev.clientX - gDrag.x,
      dy = ev.clientY - gDrag.y;
    if (!gDrag.moved && dx * dx + dy * dy < 16) return;
    if (!gDrag.moved) {
      gDrag.moved = true;
      try {
        topCv.setPointerCapture(ev.pointerId);
      } catch (e) {}
    }
    const f = 180 / Math.PI / (globeR * globeView.zoom); // degrees per pixel at the globe's surface
    globeView = { rot: [gDrag.rot[0] + dx * f, clampN(gDrag.rot[1] - dy * f, -80, 80)], zoom: globeView.zoom };
    globeQuick();
  });
  const endDrag = () => {
    if (!gDrag) return;
    if (gDrag.moved) {
      dragEndedAt = performance.now(); // a drag isn't a guess (the click it may produce is ignored)
      globeSettleSoon();
    }
    gDrag = null;
  };
  topCv.addEventListener("pointerup", endDrag);
  topCv.addEventListener("pointercancel", endDrag);
  topCv.addEventListener(
    "wheel",
    (ev) => {
      if (!isGlobe()) return;
      ev.preventDefault();
      cancelAnimationFrame(globeAnim);
      globeView = { rot: globeView.rot.slice(), zoom: clampN(globeView.zoom * Math.exp(-ev.deltaY * 0.0015), 0.8, 40) };
      globeQuick();
      globeSettleSoon();
    },
    { passive: false },
  );

  // flat map or globe
  function setView(v) {
    if (settings.view === v) return;
    settings.view = v;
    saveSettings();
    globeView = null;
    cancelAnimationFrame(globeAnim);
    globeMoving = false;
    buildMap();
    if (glCv) glCv.style.visibility = "";
    if (gl) baseCv.style.display = "none";
    renderView();
  }
  function renderView() {
    const g = isGlobe();
    $("#btn-view").setAttribute("aria-pressed", String(g));
    $("#btn-view").title = g ? "Switch to the flat map (G)" : "Switch to the globe (G)";
    document.querySelectorAll("#view-seg button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.v === settings.view)));
  }
  $("#btn-view").onclick = () => setView(isGlobe() ? "flat" : "globe");

  function toMenu() {
    clearInterval(timer);
    game = null;
    shownTarget = -1;
    globeView = null;
    setScreen("menu");
    buildMap();
    renderMenu();
  }
  $("#btn-menu").onclick = toMenu;
  $("#e-menu").onclick = toMenu;
  $("#btn-start").onclick = () => startGame();
  $("#e-again").onclick = () => startGame();
  $("#e-practice").onclick = () => startGame(lastMissed.slice());
  $("#e-map").onclick = () => {
    setScreen("review");
    applyState();
  };
  $("#btn-results").onclick = () => setScreen("end");
  $("#btn-skip").onclick = () => {
    if (screen === "play" && !game.busy) miss(true);
  };

  // ---------- Hints dropdown (same switches in the menu and in the game) ----------
  const hintPanels = [$("#m-hints"), $("#g-hints")];
  function buildHintPanels() {
    for (const dd of hintPanels) {
      const panel = dd.querySelector(".hints-panel");
      panel.textContent = "";
      for (const h of HINTS) {
        if (h.group) {
          const g = document.createElement("h3");
          g.textContent = h.group;
          panel.appendChild(g);
          continue;
        }
        const b = document.createElement("button");
        b.className = "switch-row";
        b.setAttribute("role", "switch");
        b.dataset.hint = h.id;
        b.innerHTML = `${icon(h.id)}<span><b></b><small></small></span><i class="switch" aria-hidden="true"></i>`;
        b.querySelector("b").textContent = h.t;
        b.querySelector("small").textContent = h.s;
        b.onclick = () => setHint(h.id, !hint(h.id));
        panel.appendChild(b);
      }
    }
    renderHints();
  }
  function renderHints() {
    const on = HINTS.filter((h) => h.id && hint(h.id)).length;
    const total = HINTS.filter((h) => h.id).length;
    for (const dd of hintPanels) {
      dd.querySelector(".hd-n").textContent = `${on} of ${total} on`;
      dd.querySelectorAll("[data-hint]").forEach((b) => b.setAttribute("aria-checked", String(hint(b.dataset.hint))));
    }
    const bb = $("#btn-borders");
    bb.setAttribute("aria-pressed", String(hint("borders")));
    bb.title = hint("borders") ? "Borders on: switch to a plain map (B)" : "Plain map: switch borders back on (B)";
    if (!hint("label")) cursorEl.hidden = true;
    $("#st-streak").hidden = !hint("streak");
  }
  function setHint(id, on) {
    settings.hints[id] = on;
    saveSettings();
    renderHints();
    if (id === "borders" && screen === "menu") renderMenu();
    hover = null;
    request(true);
  }
  const toggleDots = () => setHint("dots", !hint("dots"));
  buildHintPanels();
  // Close the in-game dropdown when you click elsewhere (and don't count that click as a guess).
  document.addEventListener(
    "pointerdown",
    (ev) => {
      const dd = $("#g-hints");
      if (dd.open && !dd.contains(ev.target)) {
        dd.open = false;
        if (ev.target === topCv) swallowClick = true;
      }
    },
    true,
  );

  // theme
  function toggleTheme() {
    const dark = document.documentElement.classList.toggle("dark");
    try {
      localStorage.setItem("worldz-theme", dark ? "dark" : "light");
    } catch (e) {}
    readColors();
    request(true);
  }
  $("#btn-theme").onclick = toggleTheme;
  $("#m-theme").onclick = toggleTheme;

  // full screen
  const root = document.documentElement;
  const reqFs = root.requestFullscreen || root.webkitRequestFullscreen;
  function toggleFs() {
    if (!reqFs) return;
    try {
      if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else {
        const r = reqFs.call(root);
        if (r && r.catch) r.catch(() => {});
      }
    } catch (e) {}
  }
  if (!reqFs) for (const b of ["#btn-fs", "#m-fs"]) $(b).hidden = true;
  $("#btn-fs").onclick = toggleFs;
  $("#m-fs").onclick = toggleFs;

  window.addEventListener("keydown", (ev) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.key === "Escape" && picking) return setPicking(false);
    if (ev.target && /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)) return; // typing a name, not a shortcut
    if (ev.key === "b" || ev.key === "B") return setHint("borders", !hint("borders"));
    if (ev.key === "m" || ev.key === "M") return setSound(!settings.sound);
    if ((ev.key === "t" || ev.key === "T") && screen === "play") return setAnswer(isType() ? "click" : "type");
    if (ev.key === "Enter" && screen === "play" && isType()) return typeIn.focus();
    if (ev.key === "f" || ev.key === "F") toggleFs();
    else if ((ev.key === "s" || ev.key === "S") && screen === "play" && !game.busy) miss(true);
    else if (ev.key === "d" || ev.key === "D") toggleDots();
    else if (ev.key === "g" || ev.key === "G") setView(isGlobe() ? "flat" : "globe");
  });

  // re-fit the map when the window (or full screen) changes size
  let rt = null;
  new ResizeObserver(() => {
    clearTimeout(rt);
    rt = setTimeout(() => {
      const r = topCv.getBoundingClientRect();
      stageRect = { left: r.left, top: r.top, width: r.width, height: r.height };
      if (Math.abs(r.width - W) > 1 || Math.abs(r.height - H) > 1) buildMap();
    }, 120);
  }).observe(stage);

  // Test hook, only present when the page is opened with #debug.
  if (location.hash.startsWith("#debug")) {
    window.__worldz = {
      // client coordinates of a point that really hits the country
      screenPoint(id) {
        const it = items.get(id);
        if (!it) return null;
        const k = transform.k;
        const tryPt = (x, y) => (x > 2 && y > 2 && x < W - 2 && y < H - 2 && hit(x, y) === it && document.elementFromPoint(x + stageRect.left, y + stageRect.top) === topCv ? [x + stageRect.left, y + stageRect.top] : null);
        const sh = nearX(it.ax, W / 2) - (it.ax * k + transform.x);
        let r = tryPt(nearX(it.ax, W / 2), it.ay * k + transform.y);
        if (r || !it.bb) return r;
        for (let a = 0; a <= 20 && !r; a++) for (let b = 0; b <= 20 && !r; b++) r = tryPt((it.bb[0] + ((it.bb[2] - it.bb[0]) * a) / 20) * k + transform.x + sh, (it.bb[1] + ((it.bb[3] - it.bb[1]) * b) / 20) * k + transform.y);
        return r;
      },
      target: () => (game ? targetId() : null),
      name: (id) => items.get(id).c.name,
      dots: () => dotItems.filter((it) => isDot(it, transform.k)).map((it) => it.c.id),
      // average ms to draw one full frame (map + overlay) at zoom k, in software rendering
      bench(k, n = 40) {
        const save = transform;
        transform = d3.zoomIdentity.translate(W / 2 - (W / 2) * k, H / 2 - (H / 2) * k).scale(k);
        const t0 = performance.now();
        for (let i = 0; i < n; i++) {
          drawBase();
          drawTop(performance.now());
          bctx.getImageData(0, 0, 1, 1); // force each frame to really render
          tctx.getImageData(0, 0, 1, 1);
        }
        const ms = (performance.now() - t0) / n;
        transform = save;
        request(true);
        return ms;
      },
      hitAt(cx, cy) {
        const r = topCv.getBoundingClientRect();
        const h = hit(cx - r.left, cy - r.top);
        return h ? h.c.id : null;
      },
    };
  }

  renderView();
  renderAnswer();
  renderSound();
  // ---------- go ----------
  initGL();
  if (settings.mapStyle === "real") applyMapStyle();
  readColors();
  renderMenu();
  buildMap();
  // a states map needs its data first
  if (isStates()) refreshUnits().then((ok) => ok && buildMap());
})();
