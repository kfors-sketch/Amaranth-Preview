// /api/admin/yoy-router.js
import {
  kvGetSafe,
  kvSmembersSafe,
  REQ_OK,
  REQ_ERR,
} from "./core.js";

import {
  listIndexedYears,
  getYearSummary,
  getMultiYearSummary,
} from "./yearly-reports.js";

// Keep these local so router.js does not need to own year-over-year catalog helpers.
const CATALOG_CATEGORIES_KEY = "catalog:categories";

function normalizeCat(catRaw) {
  const cat = String(catRaw || "catalog").trim().toLowerCase();
  const safe = cat.replace(/[^a-z0-9_-]/g, "");
  return safe || "catalog";
}

function catalogItemsKeyForCat(catRaw) {
  const cat = normalizeCat(catRaw);
  if (!cat || cat === "catalog") return "products";
  return `products:${cat}`;
}

async function getCatalogCategoriesSafe() {
  const list = (await kvGetSafe(CATALOG_CATEGORIES_KEY, [])) || [];
  const out = Array.isArray(list) ? list.slice() : [];

  const ensure = (cat, title) => {
    const c = String(cat || "").trim().toLowerCase();
    if (!c) return;
    const has = out.some((x) => String(x?.cat || "").trim().toLowerCase() === c);
    if (!has) out.push({ cat: c, title });
  };

  ensure("catalog", "Product Catalog");
  ensure("supplies", "Supplies");
  ensure("charity", "Charity");

  out.sort((a, b) => {
    const ac = String(a?.cat || "").toLowerCase();
    const bc = String(b?.cat || "").toLowerCase();
    if (ac === "catalog" && bc !== "catalog") return -1;
    if (bc === "catalog" && ac !== "catalog") return 1;
    return String(a?.title || ac).localeCompare(String(b?.title || bc));
  });

  return out;
}


const text = v => String(v ?? "").trim();
function yearOf(v) {
  if (!v) return null;
  if (/^20\d{2}$/.test(String(v))) return Number(v);
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d.getUTCFullYear() : null;
}
async function yoyCatalog() {
  const sources = [["banquets","banquet"],["addons","addon"],["tours","tour"],["products","catalog"]];
  for (const c of await getCatalogCategoriesSafe()) {
    const cat = normalizeCat(c.cat);
    if (cat !== "catalog") sources.push([catalogItemsKeyForCat(cat), "catalog:"+cat]);
  }
  const out = [];
  for (const [key, category] of sources) {
    const items = await kvGetSafe(key, []);
    for (const item of Array.isArray(items) ? items : []) {
      const id = text(item.id);
      if (!id) continue;
      const slotKey = text(item.slotKey || item.slot || id);
      const slotLabel = text(item.slotLabel || item.name || id);
      const idYear = id.match(/(?:^|[-_])(20\d{2})(?:$|[-_])/);
      const year = yearOf(item.sessionYear || item.eventYear || item.eventAt || item.tourDateTime || item.datetime || (idYear && idYear[1]) || item.publishEnd || item.publishStart);
      out.push({id, category, slotKey, slotLabel, year});
    }
  }
  return out;
}
async function yoyOrders() {
  const orders = [];
  for (const id of (await kvSmembersSafe("orders:index") || [])) {
    const o = await kvGetSafe("order:"+id, null);
    if (!o || !Array.isArray(o.lines)) continue;
    const mode = text(o.mode || o.channel).toLowerCase();
    if (mode ? mode !== "live" : !String(o.id || id).startsWith("cs_live_")) continue;
    if (["refunded","cancelled","canceled","unpaid","failed"].includes(text(o.status).toLowerCase())) continue;
    orders.push(o);
  }
  return orders;
}
function aggregateYoy(orders, catalog, years, category, slot) {
  const buckets = new Map(), totals = new Map();
  const make = () => ({amount:0,items:0,orderSet:new Set(),buyerSet:new Set()});
  const add = (b,o,l) => {
    const cents = l.gross ?? l.amount_cents ?? l.total_cents ??
      (l.unit_price_cents != null ? Number(l.unit_price_cents) * Number(l.qty || 1) : null) ??
      Number(l.unitPrice || 0) * Number(l.qty || 1);
    b.amount += Number(cents) / 100;
    b.items += Number(l.qty || 1);
    b.orderSet.add(o.id);
    const buyer = text(o.purchaser?.email || o.customer_email).toLowerCase();
    if (buyer) b.buyerSet.add(buyer);
  };
  const finish = b => ({amount:b.amount,items:b.items,orders:b.orderSet.size,purchasers:b.buyerSet.size});
  let unmatched = 0, partialRefunds = 0;
  for (const o of orders) {
    if (Number(o.refunded_cents || 0)>0) partialRefunds++;
    for (const l of o.lines) {
      const id = text(l.itemId), cat = text(l.category).toLowerCase();
      if (/^(fee|shipping)$/.test(cat) || /^(processing-fee|intl-fee|shipping)$/.test(id) || /processing fee/i.test(l.itemName || "")) continue;
      const matches = catalog.filter(x=>x.id===id && (x.category===cat || (cat==="catalog" && x.category.startsWith("catalog:"))));
      const fallback = catalog.filter(x=>x.id===id);
      const item = matches.length===1 ? matches[0] : fallback.length===1 ? fallback[0] : null;
      const year = yearOf(l.meta?.sessionYear || o.sessionYear) || item?.year || yearOf(o.created || o.createdAt || o.created_at);
      const key = item?.slotKey || id || text(l.itemName) || "unknown";
      const label = item?.slotLabel || text(l.itemName) || key;
      const kind = item?.category || cat || "other";
      if (!item || !item.year) unmatched++;
      if (!years.includes(year) || (category && kind!==category && !kind.startsWith(category+":")) || (slot && slot!=="all" && key!==slot)) continue;
      const k = JSON.stringify([year,kind,key]);
      if (!buckets.has(k)) buckets.set(k,{year,category:kind,slotKey:key,slotLabel:label,b:make()});
      add(buckets.get(k).b,o,l);
      if (!totals.has(year)) totals.set(year,make());
      add(totals.get(year),o,l);
    }
  }
  return {rows:[...buckets.values()].map(({b,...r})=>({...r,...finish(b)})),summaryByYear:Object.fromEntries(years.map(y=>[y,finish(totals.get(y)||make())])),unmatched,partialRefunds};
}

export async function handleYoyRoute(req, res, ctx = {}) {
  const { url, type, requestId, requireAdminAuth } = ctx;
  if (req.method !== "GET") return false;

  const protectedTypes = new Set([
    "year_index",
    "years_index",
    "year_summary",
    "year_multi",
    "catalog_items_yoy",
  ]);

  if (protectedTypes.has(type)) {
    if (typeof requireAdminAuth !== "function" || !(await requireAdminAuth(req, res))) {
      return true;
    }
  }

  if (type === "year_index") {
    const catalog = await yoyCatalog();
    const orders = await yoyOrders();
    const years = [...new Set([...catalog.map(x=>x.year),...orders.map(o=>yearOf(o.created || o.createdAt))].filter(Boolean))].sort((a,b)=>a-b);
    const slots = [...new Map(catalog.map(x=>[x.slotKey,{key:x.slotKey,label:x.slotLabel,category:x.category}])).values()];
    return REQ_OK(res, {requestId,years,slots});
  }

  if (type === "years_index") {
    const years = await listIndexedYears();
    return REQ_OK(res, { requestId, years });
  }

  if (type === "year_summary") {
    const yParam = url.searchParams.get("year");
    const year = Number(yParam);
    if (!Number.isFinite(year)) {
      return REQ_ERR(res, 400, "invalid-year", { requestId, year: yParam });
    }
    const summary = await getYearSummary(year);
    return REQ_OK(res, { requestId, ...summary });
  }

  if (type === "year_multi") {
    const p = url.searchParams;
    const base = Number(p.get("baseYear")), compare = Number(p.get("compareYear"));
    const years = [...new Set([...p.getAll("year"),...(p.get("years")||"").split(","),base,compare].map(Number).filter(y=>Number.isInteger(y)&&y>=2000&&y<=2100))].sort((a,b)=>a-b);
    const data = aggregateYoy(await yoyOrders(),await yoyCatalog(),years,p.get("category"),p.get("slot"));
    return REQ_OK(res,{requestId,years,...data,summary:{base:data.summaryByYear[base || years[0]],compare:data.summaryByYear[compare || years.at(-1)]}});
  }

  if (type === "catalog_items_yoy") {
    const cat = normalizeCat(url.searchParams.get("cat") || "catalog");

    let yearsParams = url.searchParams.getAll("year");
    if (!yearsParams.length) {
      const csv = url.searchParams.get("years") || "";
      if (csv) {
        yearsParams = csv
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }

    const years = yearsParams
      .map((s) => Number(s))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);

    const useYears = years.length ? years : await listIndexedYears();

    const key = catalogItemsKeyForCat(cat);
    const items = (await kvGetSafe(key, [])) || [];

    const byYear = {};
    for (const y of useYears) byYear[String(y)] = items;

    return REQ_OK(res, { requestId, cat, years: useYears, byYear });
  }

  return false;
}
