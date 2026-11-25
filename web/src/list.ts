import { esc, money, compactMoney, quarter, stageLabel, displayTitle, placeText, flagText } from "./util.ts";
import { t, tv } from "./i18n.ts";
import type { Project } from "./types.ts";

function dealBadge(p: Project) {
  if (p.discount_pct == null) return "";
  if (Math.abs(p.discount_pct) < 1) return `<span class="badge ok" title="${esc(t("list.median_near_title"))}">${esc(t("list.median_near"))}</span>`;
  const cls = p.discount_pct >= 10 ? "good" : p.discount_pct > 0 ? "ok" : "high";
  const sign = p.discount_pct > 0 ? "−" : "+";
  const where = tv("district", p.bench_scope === "district" ? p.district : p.region);
  return `<span class="badge ${cls}" title="${esc(t("list.deal_title", { n: p.bench_n!, where }))}">${esc(t("list.deal", { sign, pct: Math.abs(p.discount_pct), where }))}</span>`;
}

/** Developer reputation grade chip (A–E); "?" suffix when based on limited research data. */
export function gradeBadge(p: Project) {
  const r = p.developer_rep;
  if (!r) return "";
  const warn = (r.flags || []).some((x: string) => /bankruptcy|criminal|lawsuit|negative news/.test(x));
  const title = `${t("list.grade_title", { score: r.score })}${r.data === "limited" ? t("list.grade_limited") : ""}${r.flags?.length ? ` - ${r.flags.map(flagText).join("; ")}` : ""}`;
  return ` <span class="grade grade-${esc(r.grade)}" title="${esc(title)}">${esc(r.grade)}${r.data === "limited" ? "?" : ""}${warn ? " ⚠" : ""}</span>`;
}

function itemHtml(p: Project, selectedId: string | null, tabbable: boolean) {
  const img = p.images?.[0];
  return `<li class="item${p.id === selectedId ? " selected" : ""}" data-id="${esc(p.id)}" role="option" tabindex="${tabbable ? 0 : -1}" aria-selected="${p.id === selectedId}">
    <div class="thumb" style="--c:${p.color}">${img ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(img)}" data-pid="${esc(p.id)}" data-try="0" alt="">` : ""}</div>
    <div class="body">
      <div class="title">${esc(displayTitle(p))}${p.sold_out ? ` <span class="badge high">${esc(t("list.sold_out"))}</span>` : ""}${p.unverified ? ` <span class="badge ok" title="${esc(t("details.unverified"))}">${esc(t("list.unverified"))}</span>` : ""}</div>
      <div class="sub"><span class="dot" style="background:${p.color}"></span>${esc(p.developer_group)}${gradeBadge(p)}</div>
      <div class="sub muted">${esc(placeText(p.district, p.region))} · <span class="stage stage-${esc((p.stage || "unknown").replace(" ", "-"))}">${esc(stageLabel(p))}</span>${p.stage !== "finished" && p.completion ? ` · ${esc(quarter(p.completion))}` : ""}</div>
      <div class="prices">
        <strong${p.price_confidence === "low" ? ` class="uncertain" title="${esc(t("list.price_uncertain"))}"` : ""}>${money(p.usd_m2_min, p.amd_m2_min, t("common.per_m2"))}${p.price_confidence === "low" ? "?" : ""}</strong>
        ${p.usd_from != null ? `<span class="muted">${esc(t("list.from", { price: compactMoney(p.usd_from, p.amd_from) }))}</span>` : ""}
        ${dealBadge(p)}
        <span class="info-meter" title="${esc(t("list.info_meter", { pct: p.info_score }))}"><i style="width:${p.info_score}%"></i></span>
      </div>
    </div>
  </li>`;
}

/**
 * Render the project list; clicking or pressing Enter on an item calls onSelect(id). The list is one tab
 * stop (the selected item, else the first); Arrow keys, Home and End move between items.
 * @param el
 * @param projects
 * @param selectedId
 * @param onSelect
 * @param onReset shown as a "Reset filters" button when nothing matches
 */
export function renderList(el: HTMLElement, projects: Project[], selectedId: string | null, onSelect: (id: string) => void, onReset?: () => void) {
  const stop = projects.some((p) => p.id === selectedId) ? selectedId : projects[0]?.id;
  el.innerHTML = projects.length
    ? projects.map((p) => itemHtml(p, selectedId, p.id === stop)).join("")
    : `<li class="state-box" role="presentation"><h3>${esc(t("list.empty_title"))}</h3><p>${esc(t("list.empty_hint"))}</p>${onReset ? `<button type="button" class="btn" data-reset>${esc(t("filters.clear_all"))}</button>` : ""}</li>`;
  el.removeAttribute("aria-busy");
  el.querySelector<HTMLElement>("[data-reset]")?.addEventListener("click", () => onReset!());
  el.querySelectorAll<HTMLImageElement>(".thumb img").forEach((img) => img.addEventListener("error", () => nextImage(img, projects)));
  el.onclick = (e) => {
    const li = (e.target as Element).closest<HTMLElement>(".item");
    if (li) onSelect(li.dataset.id!);
  };
  el.onkeydown = (e) => {
    const li = (e.target as Element).closest<HTMLElement>(".item");
    if (!li) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(li.dataset.id!); return; }
    const items = [...el.querySelectorAll<HTMLElement>(".item")];
    const i = items.indexOf(li);
    const to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : -1;
    const next = items[to];
    if (!next) return;
    e.preventDefault();
    li.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  };
}

/** Try the project's next image when one fails (dead link / hotlink block); hide the <img> when none work. */
function nextImage(img: HTMLImageElement, projects: Project[]) {
  const p = projects.find((x) => x.id === img.dataset.pid);
  const i = Number(img.dataset.try) + 1;
  if (p && i < Math.min(p.images.length, 4)) {
    img.dataset.try = String(i);
    img.src = p.images[i]!;
  } else {
    img.remove();
  }
}

export function scrollToItem(el: HTMLElement, id: string) {
  const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  el.querySelector(`.item[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", behavior });
}

/** Replace the list with an error message and a retry button (the dataset could not be loaded). */
export function renderListError(el: HTMLElement, message: string, onRetry: () => void) {
  el.innerHTML = `<li class="state-box" role="presentation"><h3>${esc(t("list.error_title"))}</h3><p>${esc(message)}</p><button type="button" class="btn" data-retry>${esc(t("common.retry"))}</button></li>`;
  el.removeAttribute("aria-busy");
  el.querySelector<HTMLElement>("[data-retry]")!.addEventListener("click", onRetry);
}

export { dealBadge };
