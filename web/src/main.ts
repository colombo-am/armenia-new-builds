import { loadData } from "./data.ts";
import { createMap } from "./map.ts";
import { renderList, renderListError, scrollToItem } from "./list.ts";
import { renderDetails, createLightbox } from "./details.ts";
import {
  initFilterOptions, refreshFacets, markChangedFilters, readFilters, applyFilters, sortProjects,
  activeFilterCount, resetFilters, setDeveloperFilter, filterFields, setFilterValues, FILTER_IDS,
} from "./filters.ts";
import { esc, debounce, state } from "./util.ts";
import { initI18n, t, tv, langTag, lang } from "./i18n.ts";
import { parseHash, buildHash } from "./urlstate.ts";
import type { UrlState, View, Currency } from "./urlstate.ts";
import { createSearch } from "./search.ts";
import { enhanceLongSelects } from "./combobox.ts";
import { validateLocation } from "./placecheck.ts";
import type { DeveloperInfo, Project } from "./types.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const app = {
  projects: [] as Project[],
  developers: [] as DeveloperInfo[],
  visible: [] as Project[],
  selectedId: null as string | null,
  mapApi: null as unknown as ReturnType<typeof createMap>,
};

function legend() {
  const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("#legend-list li[data-dev]")?.dataset.dev;
  const f = readFilters();
  const shown = new Set(app.visible.map((p) => p.developer_group));
  const named = app.developers.filter((d) => !d.inferred || d.count > 1);
  const others = app.developers.length - named.length;
  $("legend-list").innerHTML = named.map((d) => `
    <li class="${shown.has(d.name) ? "" : "dim"} ${f.dev === d.name ? "on" : ""}" role="button" tabindex="0" aria-pressed="${f.dev === d.name}" data-dev="${esc(d.name)}" title="${esc(t("map.legend_filter", { name: d.name }))}">
      <span class="dot" style="background:${d.color}"></span><span class="name">${esc(d.name)}</span><span class="n">${d.count}</span>
    </li>`).join("") + (others ? `<li class="muted small">${esc(t("map.legend_others", { n: others }))}</li>` : "");
  if (focused) [...$("legend-list").querySelectorAll<HTMLElement>("li[data-dev]")].find((li) => li.dataset.dev === focused)?.focus();
}

const isMobile = () => matchMedia("(max-width: 900px)").matches;
let applyingUrl = false;

function currentView(): View {
  return isMobile() && document.body.classList.contains("left-open") ? "list" : "map";
}

/**
 * Write filters, selection, view and currency into the URL: replaceState while the reader types or
 * adjusts filters, pushState when a step should be reachable with the Back button.
 */
function syncUrl(mode: "replace" | "push") {
  if (applyingUrl) return;
  const urlState: UrlState = { p: app.selectedId, view: currentView(), cur: state.currency as Currency, fields: filterFields() };
  const url = new URL(location.href);
  url.hash = buildHash(urlState);
  url.searchParams.set("lang", lang);
  if (url.href === location.href) return;
  history[mode === "push" ? "pushState" : "replaceState"](null, "", url);
}

/** Show the map or the project list; on wide screens both are always visible, so this only matters on phones. */
function setView(view: View, { url = true }: { url?: boolean } = {}) {
  const list = view === "list" && isMobile();
  document.body.classList.toggle("left-open", list);
  $("viewbar").querySelectorAll("button[data-view]").forEach((b) => b.setAttribute("aria-pressed", String((b as HTMLElement).dataset.view === (list ? "list" : "map"))));
  if (url) syncUrl("push");
}

function setCurrency(cur: Currency) {
  state.currency = cur;
  $("currency").querySelectorAll("button").forEach((x) => {
    x.classList.toggle("on", x.dataset.cur === cur);
    x.setAttribute("aria-pressed", String(x.dataset.cur === cur));
  });
}

/** Apply a URL's state to the page (first load and Back/Forward); it never writes the URL back. */
function applyUrlState(s: UrlState) {
  applyingUrl = true;
  try {
    const changed = JSON.stringify(filterFields()) !== JSON.stringify(s.fields);
    setCurrency(s.cur);
    setFilterValues(s.fields);
    update({ fit: changed });
    if (s.p && app.projects.some((p) => p.id === s.p)) select(s.p, { url: false });
    else if (app.selectedId) closeDetails({ url: false });
    // Without a map the list is the main view on phones, unless a project is open over the error.
    setView(document.body.classList.contains("map-failed") && !s.p ? "list" : s.view, { url: false });
  } finally {
    applyingUrl = false;
  }
}

function select(id: string, { fly = true, focus = false, url = true }: { fly?: boolean; focus?: boolean; url?: boolean } = {}) {
  const p = app.projects.find((x) => x.id === id);
  if (!p) return;
  const same = app.selectedId === id;
  app.selectedId = id;
  $("right").hidden = false;
  if (!same) $("right").classList.remove("expanded");
  $("sheet-grip").setAttribute("aria-expanded", String($("right").classList.contains("expanded")));
  document.body.classList.add("has-right");
  renderDetails($("details"), p, openLightbox, (dev) => { setDeveloperFilter(dev); update({ fit: true }); });
  checkPlace(p);
  app.mapApi.select(id, { fly });
  $("list").querySelectorAll(".item.selected").forEach((el) => { el.classList.remove("selected"); el.setAttribute("aria-selected", "false"); });
  $("list").querySelectorAll(".item[tabindex='0']").forEach((el) => el.setAttribute("tabindex", "-1"));
  const li = $("list").querySelector(`.item[data-id="${CSS.escape(id)}"]`);
  if (li) { li.classList.add("selected"); li.setAttribute("aria-selected", "true"); li.setAttribute("tabindex", "0"); scrollToItem($("list"), id); }
  if (isMobile() && !document.body.classList.contains("map-failed")) setView("map", { url: false });
  if (focus) {
    const heading = $("details").querySelector<HTMLElement>("h2");
    heading?.setAttribute("tabindex", "-1");
    heading?.focus({ preventScroll: true });
  }
  if (url) syncUrl(same ? "replace" : "push");
}

/** Validate the selected project's address with Google and show the precise place (pin + Places UI Kit card). */
async function checkPlace(p: Project) {
  const box = $("details").querySelector<HTMLElement>("#gplace");
  if (!box) return;
  box.innerHTML = `<p class="muted small">${esc(t("place.checking"))}</p>`;
  try {
    await app.mapApi.ready;
    const best = await validateLocation(p);
    if (app.selectedId !== p.id) return;
    if (!best) {
      box.innerHTML = `<p class="muted small">${esc(t("place.none"))}</p>`;
      app.mapApi.clearPlace();
      return;
    }
    const verdict = best.distance_m <= 150 ? "good" : best.distance_m <= 600 ? "ok" : "high";
    box.innerHTML = `
      <dl class="kvs"><div class="kv"><dt>${esc(t("place.match"))}</dt><dd>${esc(best.name ? `${best.name} - ` : "")}${esc(best.address || "")}</b></div>
      <div class="kv"><dt>${esc(t("place.precision"))}</dt><dd>${esc(tv("place_precision", best.precision))} <span class="muted small">(${esc(t(best.source === "place" ? "place.places_api" : "place.geocoder"))})</span></dd></div>
      <div class="kv"><dt>${esc(t("place.distance"))}</dt><dd><span class="badge ${verdict}">${esc(t("place.distance_value", { m: best.distance_m, verdict: t(`place.${verdict}`) }))}</span></dd></div></dl>
      <div class="row"><button class="chip" id="gplace-go">${esc(t("place.show"))}</button>
      <a class="chip" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${best.location.lat},${best.location.lng}${best.placeId ? `&query_place_id=${encodeURIComponent(best.placeId)}` : ""}&hl=${langTag()}">${esc(t("place.open_gmaps"))}</a></div>
      ${best.source === "place" && best.placeId ? `<gmp-place-details-compact orientation="horizontal"><gmp-place-details-place-request place="${esc(best.placeId)}"></gmp-place-details-place-request><gmp-place-standard-content></gmp-place-standard-content></gmp-place-details-compact>` : ""}`;
    app.mapApi.showPlace(best, p);
    box.querySelector<HTMLElement>("#gplace-go")!.onclick = () => app.mapApi.focusPlace(best);
    if (box.querySelector("gmp-place-details-compact")) await google.maps.importLibrary("places");
  } catch (err) {
    console.warn(err);
    box.innerHTML = `<p class="muted small">${esc(t("place.unavailable", { error: (err as Error).message }))}</p>`;
  }
}

/** Close the details; when the keyboard focus was inside them it goes back to the project's row in the list. */
function closeDetails({ url = true }: { url?: boolean } = {}) {
  const hadFocus = $("right").contains(document.activeElement);
  const id = app.selectedId;
  app.mapApi.clearPlace();
  app.selectedId = null;
  $("right").hidden = true;
  $("right").classList.remove("expanded");
  document.body.classList.remove("has-right");
  app.mapApi.select(null, { fly: false });
  $("list").querySelectorAll(".item.selected").forEach((el) => { el.classList.remove("selected"); el.setAttribute("aria-selected", "false"); });
  if (hadFocus) ($("list").querySelector<HTMLElement>(`.item[data-id="${CSS.escape(id ?? "")}"]`) ?? $("q")).focus();
  if (url) syncUrl("push");
}

function update({ fit = false, pinsOnly = false }: { fit?: boolean; pinsOnly?: boolean } = {}) {
  const f = readFilters();
  const base = applyFilters(app.projects, { ...f, inView: false }, null);
  app.visible = sortProjects(f.inView ? applyFilters(base, f, app.mapApi.bounds()) : base, f.sort);
  if (!pinsOnly) {
    app.mapApi.setProjects(base).then(() => {
      if (app.selectedId && base.some((p) => p.id === app.selectedId)) app.mapApi.select(app.selectedId, { fly: false });
      if (fit) app.mapApi.fitTo(base);
    });
  }
  renderList($("list"), app.visible, app.selectedId, (id) => select(id, { focus: true }), () => { resetFilters(); update({ fit: true }); });
  const n = activeFilterCount(f);
  for (const id of ["active-filters", "filters-toggle-count"]) {
    $(id).hidden = n === 0;
    $(id).textContent = String(n);
  }
  const total = app.projects.length;
  $("count").textContent = app.visible.length === total ? t("common.projects", { n: total }) : t("list.showing", { n: app.visible.length, total });
  $("viewbar-count").textContent = String(app.visible.length);
  $("reset").hidden = n === 0 && !f.q;
  refreshFacets(app.projects, f, f.inView ? app.mapApi.bounds() : null);
  markChangedFilters(f, () => update({ fit: true }), $("active-chips"));
  legend();
  syncUrl("replace");
}

function bindControls() {
  const onChange = () => update();
  $(FILTER_IDS.q).addEventListener("input", debounce(onChange, 120));
  $(FILTER_IDS.region).addEventListener("change", () => {
    const f = readFilters();
    if (f.district && !app.projects.some((p) => p.region === f.region && p.district === f.district)) $<HTMLInputElement>(FILTER_IDS.district).value = "";
    update({ fit: true });
  });
  for (const k of ["district", "dev"] as const) $(FILTER_IDS[k]).addEventListener("change", () => update({ fit: true }));
  for (const k of ["kind", "status", "year", "deal", "priced", "tax", "inView", "sort", "info", "source", "hideSold", "precise", "grade", "clean"] as const) $(FILTER_IDS[k]).addEventListener("change", onChange);
  for (const k of ["pmin", "pmax", "budget"] as const) $(FILTER_IDS[k]).addEventListener("input", debounce(onChange, 250));
  $("reset").addEventListener("click", () => { resetFilters(); update({ fit: true }); });

  $("currency").addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("button[data-cur]");
    if (!b) return;
    setCurrency(b.dataset.cur as Currency);
    update({ pinsOnly: true });
    if (app.selectedId) select(app.selectedId, { fly: false });
  });
  $("viewmode").addEventListener("click", async (e) => {
    const b = (e.target as Element).closest<HTMLElement>("button[data-mode]");
    if (!b) return;
    $("viewmode").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    await app.mapApi.setView(b.dataset.mode!);
    $("ctrl3d").hidden = b.dataset.mode !== "photo";
  });
  $("ctrl3d").addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("button[data-cam]");
    if (b) app.mapApi.camera3d(b.dataset.cam!);
  });
  const toggleDeveloper = (li: HTMLElement | null) => {
    if (!li) return;
    setDeveloperFilter(readFilters().dev === li.dataset.dev ? "" : li.dataset.dev!);
    update({ fit: true });
  };
  $("legend-list").addEventListener("click", (e) => toggleDeveloper((e.target as Element).closest<HTMLElement>("li[data-dev]")));
  $("legend-list").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    toggleDeveloper((e.target as Element).closest<HTMLElement>("li[data-dev]"));
  });
  $("legend-toggle").addEventListener("click", () => {
    const collapsed = $("legend").classList.toggle("collapsed");
    $("legend-toggle").setAttribute("aria-expanded", String(!collapsed));
  });
  $("close-right").addEventListener("click", () => closeDetails());
  $("sheet-grip").addEventListener("click", () => {
    $("sheet-grip").setAttribute("aria-expanded", String($("right").classList.toggle("expanded")));
  });
  $("filters-toggle").addEventListener("click", () => {
    $("filters-toggle").setAttribute("aria-expanded", String($("left").classList.toggle("filters-open")));
  });
  $("viewbar").addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("button[data-view]");
    if (b) setView(b.dataset.view as View);
  });
  document.querySelector(".skip-link")!.addEventListener("click", (e) => { e.preventDefault(); $("list").focus(); });
  window.addEventListener("popstate", () => applyUrlState(parseHash(location.hash)));
  $("toggle-left").addEventListener("click", () => {
    $("toggle-left").setAttribute("aria-expanded", String(document.body.classList.toggle("left-collapsed") === false));
    setTimeout(() => app.mapApi.map && google.maps.event.trigger(app.mapApi.map, "resize"), 220);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.defaultPrevented && $("lightbox").hidden && !$("right").hidden) closeDetails();
    if (e.key === "/" && document.activeElement?.tagName !== "INPUT") { e.preventDefault(); $("q").focus(); }
  });
}

/**
 * Replace the map with a message that says what failed and how to carry on: the list, filters and
 * details keep working without the map. Google's own failure screen only says "Oops! Something went
 * wrong", so the key case also names the URL that has to be allowed on the key.
 */
function showMapError(kind: "key" | "load", { url, detail }: { url?: string; detail?: string } = {}) {
  if ($("map-error")) return;
  const box = document.createElement("div");
  box.id = "map-error";
  box.className = "map-error";
  box.setAttribute("role", "alert");
  box.innerHTML = kind === "key" ? `
    <h2>${esc(t("map.key_error_title"))}</h2>
    <p>${t("map.key_error_why")}</p>
    <p>${t("map.key_error_fix")}</p>
    <p><code>${esc(new URL(url || location.href).origin)}/*</code></p>
    <p class="muted small">${esc(t("map.key_error_note"))}</p>` : `
    <h2>${esc(t("map.error_load_title"))}</h2>
    <p>${esc(detail || "")}</p>
    <p class="muted small">${esc(t("map.error_load_why"))}</p>`;
  box.insertAdjacentHTML("beforeend", `<div class="row"><button type="button" class="btn" data-retry>${esc(t("common.retry"))}</button><button type="button" class="btn secondary" data-show-list>${esc(t("map.error_list"))}</button></div>`);
  box.querySelector("[data-retry]")!.addEventListener("click", () => location.reload());
  box.querySelector("[data-show-list]")!.addEventListener("click", () => { setView("list"); $("list").focus(); });
  $("map").append(box);
  $("meta-line").textContent = t(kind === "key" ? "map.key_error_meta" : "map.error_load_title");
  document.body.classList.remove("left-collapsed");
  document.body.classList.add("map-failed");
  const inView = $<HTMLInputElement>(FILTER_IDS.inView);
  inView.disabled = true;
  if (inView.checked) { inView.checked = false; update(); }
  if (isMobile() && !app.selectedId) setView("list", { url: false });
}

/**
 * A rejected key does not always reach gm_authFailure — with the vector renderer Maps sometimes only
 * paints its own error screen — so watch for that screen appearing inside the map.
 */
function watchForAuthError() {
  const host = $("map");
  const seen = () => host.querySelector(".gm-err-container");
  const watch = new MutationObserver(() => { if (seen()) { watch.disconnect(); showMapError("key"); } });
  watch.observe(host, { childList: true, subtree: true });
  if (seen()) { watch.disconnect(); showMapError("key"); return; }
  // A rejected key does not always paint that screen: sometimes the map just stays empty, so also
  // treat "no tiles at all" as a failure. Hidden tabs never draw tiles, hence the visibility check.
  app.mapApi.ready.then(() => {
    let loaded = false;
    google.maps.event.addListenerOnce(app.mapApi.map, "tilesloaded", () => { loaded = true; });
    setTimeout(() => { if (!loaded && document.visibilityState === "visible" && !seen()) showMapError("key"); }, 12000);
  }).catch(() => {});
}

let openLightbox: (images: string[] | undefined, start?: number) => void = () => {};

/** Yerevan's centre, and a 2D zoom whose 3D camera range (about 36 km) frames the whole city. */
const YEREVAN = { lat: 40.1792, lng: 44.5133 };
const YEREVAN_ZOOM = 14;

/** Opens the map in the view whose button the page marks as on (Photo 3D by default), centred on Yerevan unless a project is selected. */
async function initialMapView() {
  const mode = $("viewmode").querySelector<HTMLElement>("button.on")?.dataset.mode ?? "2d";
  if (mode === "2d" || !(await app.mapApi.ready.then(() => true, () => false))) return;
  if (mode === "photo" && !app.selectedId) app.mapApi.map.moveCamera({ center: YEREVAN, zoom: YEREVAN_ZOOM });
  await app.mapApi.setView(mode);
  $("ctrl3d").hidden = mode !== "photo" || document.body.classList.contains("map-failed");
}

async function main() {
  const initial = parseHash(location.hash); // before anything rewrites the URL
  // The data needs no dictionary, so it downloads while the translations load.
  const data = loadData();
  data.catch(() => {});  // awaited below; this only keeps an early failure from being reported as unhandled
  await initI18n();
  $("zoomlvl").textContent = t("map.zoom", { z: "-" });
  openLightbox = createLightbox($("lightbox"));
  app.mapApi = createMap($("map"), {
    onSelect: (id) => select(id, { fly: false }),
    onMove: () => { if (readFilters().inView) update({ pinsOnly: true }); },
    onZoom: (z) => { $("zoomlvl").textContent = t("map.zoom", { z: Number.isFinite(z) ? Math.round(z * 10) / 10 : "-" }); },
  });
  try {
    const { meta, projects, developers } = await data;
    Object.assign(app, { projects, developers });
    state.rate = meta.amd_per_usd || state.rate;
    $("meta-line").textContent = t("map.meta", { projects: t("common.projects", { n: projects.length }), developers: developers.length, date: meta.generated, rate: meta.amd_per_usd });
    initFilterOptions(projects);
    bindControls();
    app.mapApi.ready.then(() => createSearch($("q"), {
      projects: () => app.projects,
      onProject: (id) => select(id),
      onPlace: (place) => { app.mapApi.showPlace(place); app.mapApi.focusPlace(place); },
      bias: () => app.mapApi.map?.getBounds() || null,
    })).catch((err: Error) => { $("meta-line").textContent = err.message; });
    app.mapApi.ready.catch((err: Error) => showMapError("load", { detail: err.message }));
    window.addEventListener("gmaps-auth-failed", (e) => showMapError("key", { url: e.detail?.url }));
    watchForAuthError();
    update();
    enhanceLongSelects();
    applyUrlState(initial);
    syncUrl("replace");
    void initialMapView();
  } catch (err) {
    console.error(err);
    $("meta-line").textContent = t("common.load_failed", { error: (err as Error).message });
    $("count").textContent = "";
    renderListError($("list"), (err as Error).message, () => location.reload());
  }
}

main();
