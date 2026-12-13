import { randomUUID } from "node:crypto";
import { kv } from "@vercel/kv";
import { getStripe } from "../admin/stripe-mode.js";
import { requireAdminFromHeaders } from "../admin/security.js";
import { calculateProcessingFeeCents } from "../admin/checkout-pricing.js";
import { isInternationalOrder, computeInternationalFeeCents, buildInternationalFeeLineItem } from "../admin/fees.js";
import { scope, recordsKey, pendingKey, isSubmissionId, isTestSession, saveRainbowPayment } from "./payment.js";

const sizesThrough2XL = ["XS", "S", "M", "L", "XL", "2XL"];
const sizesThrough4XL = [...sizesThrough2XL, "3XL", "4XL"];
const retiredSampleIds = new Set(["shirt", "pin", "tote"]);
const defaults = [
  { id: "sweatpants", name: "Sweatpants", cents: 2000, options: sizesThrough4XL },
  { id: "state-polo", name: "State Polo Shirts", cents: 2500, options: sizesThrough2XL },
  { id: "white-hoodies", name: "White Hooded Sweatshirts", detail: "Choose a zip-up or pullover.", cents: 2500,
    options: ["Zip-up", "Pullover"].flatMap(style => sizesThrough2XL.map(size => style + " · " + size)) },
  { id: "quarter-zip", name: "Quarter Zip Shirts", cents: 2000, options: sizesThrough4XL.slice(1) },
  { id: "crew-socks", name: "Rainbow Logo Crew Socks", cents: 1000, options: ["One size fits all"] },
].map(entry => ({
  type: "shop", active: true, detail: "", ...entry,
  imagePath: "/assets/rainbow/merchandise/" + entry.id + (["crew-socks","quarter-zip","sweatpants","state-polo"].includes(entry.id) ? ".jpeg" : ".webp"),
  imageIllustrative: !["crew-socks","quarter-zip","sweatpants","state-polo"].includes(entry.id),
}));
defaults.push({ id: "lunch", name: "Annual Session lunch", detail: "Sample banquet", cents: 1500, type: "banquet", active: true });
defaults.push({
  id: "dinner-banquet", name: "Dinner Banquet", detail: "Sample menu and price for test orders.",
  cents: 2500, type: "banquet", active: true, mealOptions: ["Chicken", "Beef", "Vegetarian"],
});
const catalogKey = "rainbow:ordering:v1:catalog";
const registrationCents = 1000;
const membershipLabels = {
  parent: "Parent", youth: "Youth", youth_leader: "Youth Leader",
  voting: "Voting", non_voting: "Non-Voting",
};

const pages = { store: "/rainbow/store.html", session: "/rainbow/annual-session.html", cart: "/rainbow/cart.html" };
const contactFields = [
  ["name", "full name"], ["title", "title"], ["email", "email"], ["phone", "phone"],
  ["address1", "address line 1"], ["address2", "address line 2"], ["city", "city"],
  ["state", "state or province"], ["postal", "postal code"], ["country", "country"],
];

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function invalid(message) {
  throw Object.assign(new Error(message), { input: true });
}

function field(value, label, max = 80, required = true) {
  const clean = typeof value === "string" ? value.trim() : "";
  if ((required && !clean) || clean.length > max) invalid("Check " + label + ".");
  return clean;
}

async function readBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
    invalid("Send a JSON request.");
  }
  let body = req.body;
  if (body == null) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 16000) invalid("Submission is too large.");
      chunks.push(Buffer.from(chunk));
    }
    body = Buffer.concat(chunks);
  }
  if (Buffer.isBuffer(body)) body = body.toString("utf8");
  if (typeof body === "string") {
    if (Buffer.byteLength(body) > 16000) invalid("Submission is too large.");
    try { body = JSON.parse(body); } catch { invalid("Invalid request."); }
  }
  if (!body || Array.isArray(body) || typeof body !== "object") invalid("Invalid request.");
  return body;
}

function contactInfo(input) {
  const contact = Object.fromEntries(contactFields.map(([key, label]) =>
    [key, field(input?.[key], "the sample " + label, 120, key !== "address2")]));
  contact.email = contact.email.toLowerCase();
  if (!/^[a-z0-9._+-]+@example\.(com|org|net)$/.test(contact.email)) {
    invalid("Use a sample email such as tester@example.com.");
  }
  contact.country = contact.country.toUpperCase();
  if (/^(USA|U\.S\.A?\.?|UNITED STATES(?: OF AMERICA)?)$/.test(contact.country)) contact.country = "US";
  if (!/^[A-Z]{2}$/.test(contact.country)) invalid("Use a two-letter country code, such as US or CA.");
  return contact;
}

async function loadCatalog(store) {
  const entries = new Map(defaults.map(entry => [entry.id, entry]));
  for (const value of Object.values(await store.hgetall(catalogKey) || {})) {
    const entry = typeof value === "string" ? JSON.parse(value) : value;
    if (entry.type !== "shop" || !retiredSampleIds.has(entry.id)) entries.set(entry.id, entry);
  }
  return [...entries.values()].map(entry => ["crew-socks","quarter-zip","sweatpants","state-polo"].includes(entry.id) && entry.type === "shop" && entry.imagePath === "/assets/rainbow/merchandise/" + entry.id + ".webp" ? {...entry, imagePath: "/assets/rainbow/merchandise/" + entry.id + ".jpeg", imageIllustrative: false} : entry);
}

function catalogEntry(body, existing) {
  const { type, active, cents } = body;
  if (!["shop", "banquet", "event"].includes(type) || typeof active !== "boolean" ||
      !Number.isInteger(cents) || cents < (type === "shop" ? 50 : 0) || cents > 100000) {
    invalid("Check the category, visibility, and price. Shop items must cost at least $0.50.");
  }
  if (existing && existing.type !== type) invalid("The category of an existing item cannot be changed.");
  const name = field(body.name, "the item name");
  const detail = field(body.detail, "the description", 240, false);
  const options = type === "shop" && Array.isArray(body.options) && body.options.length
    ? [...new Set(body.options.map(option => field(option, "each option", 30)))] : ["Standard"];
  if (options.length > 12) invalid("Enter up to 12 options.");
  const mealOptions = type === "banquet" && Array.isArray(body.mealOptions)
    ? [...new Set(body.mealOptions.map(option => field(option, "each meal choice", 60)))]
    : existing?.mealOptions || [];
  if (mealOptions.length > 12) invalid("Enter up to 12 meal choices.");
  const imagePath = type === "shop"
    ? field(body.imagePath ?? existing?.imagePath, "the merchandise image path", 200, false) : "";
  if (imagePath && !/^\/assets\/rainbow\/merchandise\/[a-z0-9_-]+\.(?:jpe?g|png|webp)$/i.test(imagePath)) {
    invalid("Use a JPG, PNG, or WebP path such as /assets/rainbow/merchandise/tshirt.jpg.");
  }
  const imageIllustrative = Boolean(imagePath && imagePath === existing?.imagePath && existing?.imageIllustrative);
  return { id: existing?.id || randomUUID(), type, active, cents, name, detail, options, mealOptions, imagePath, imageIllustrative };
}

function packagePrice(a) {
 const full=a.attendance==="Section A — Full time", part=a.attendance==="Section B — Part time";
 if(!full&&!part) throw Error("Choose full-time or part-time attendance.");
 if(full){const prices={"A — Tuesday arrival ($315)":31500,"B — Wednesday arrival ($300)":30000,"C — Out-of-state Grand Officers Wed–Sun ($250)":25000,"D — Supreme Family Wed–Sun (Complimentary)":0};if(!Object.hasOwn(prices,a.package))throw Error("Choose a full-time package.");if(a.fullVolunteerDinner==="Yes ($15)"&&(a.package!=="A — Tuesday arrival ($315)"||a.classification==="Rainbow Girl"))throw Error("Volunteer dinner supplement is for Tuesday-arriving adults.");return prices[a.package]+(a.fullVolunteerDinner==="Yes ($15)"?1500:0)}
 const count=Number(a.sessionCount||0), nights=Number(a.nights||0), rate=Number(a.lodging||0);
 if(!a.arrival||!a.departure||a.departure<=a.arrival||!Number.isInteger(count)||count<0||count>3||!Number.isInteger(nights)||nights<0||nights>7||![0,140,70,47,35].includes(rate)||(nights>0)!==(rate>0))throw Error("Check part-time dates, sessions and lodging.");
 return [1500,1500,3500,2500,3500].reduce((n,v,i)=>n+(a["partEvent"+i]==="Yes"?v:0),0)+count*1200+nights*rate*100;
}

function buildSubmission(body, catalog) {
  const id = field(body.id, "the confirmation ID", 36);
  if (!isSubmissionId(id)) invalid("Invalid confirmation ID.");
  const purchaser = contactInfo(body.purchaser);
  if (!Object.hasOwn(pages, body.kind)) invalid("Choose a submission type.");

  const base = { id, kind: body.kind, purchaser };
  if (body.kind === "cart" && (!Array.isArray(body.items) || !Array.isArray(body.attendees))) {
    invalid("Check your shared cart selections.");
  }
  const hasItems = body.kind === "store" || (body.kind === "cart" && body.items?.length);
  const hasAttendees = body.kind === "session" || (body.kind === "cart" && body.attendees?.length);
  if (!hasItems && !hasAttendees) invalid("Add merchandise or attendees to your cart.");
  let items = [];
  if (hasItems) {
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 40) invalid("Add sample merchandise to your cart.");
    const seen = new Set();
    items = body.items.map((item) => {
      const { id: productId, option, quantity } = item || {};
      const product = catalog.find(entry => entry.type === "shop" && entry.active && entry.id === productId);
      if (!product || !product.options.includes(option) || !Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
        invalid("Check the item, size, and quantity.");
      }
      const variant = productId + ":" + option;
      if (seen.has(variant)) invalid("Combine quantities for matching items.");
      seen.add(variant);
      return { name: product.name, option, quantity, cents: product.cents };
    });
  }

  if (hasAttendees && (!Array.isArray(body.attendees) || !body.attendees.length || body.attendees.length > 6)) {
    invalid("Enter one to six sample attendees.");
  }
  const attendees = (hasAttendees ? body.attendees : []).map((attendee) => {
    const contact = contactInfo(attendee);
    const assembly = field(attendee.assembly, "the sample assembly name");
    const assemblyNumber = field(attendee.assemblyNumber, "the sample assembly number", 30);
    if (!["parent", "youth", "youth_leader"].includes(attendee.memberType)) {
      invalid("Check each attendee’s registration options.");
    }
    const notes = field(attendee.notes, "attendee notes", 300, false);
    const selected = attendee.events ?? (attendee.lunch === true ? ["lunch"] : []);
    if (!Array.isArray(selected) || selected.length > 40 || new Set(selected).size !== selected.length) {
      invalid("Check the selected Annual Session events.");
    }
    const events = selected.map(id => {
      const entry = catalog.find(item => item.id === id && item.type !== "shop" && item.active);
      if (!entry) invalid("An event is no longer available. Reload the page to see current choices.");
      const meal = attendee.eventMeals?.[id];
      if (entry.mealOptions?.length && !entry.mealOptions.includes(meal)) {
        invalid("Choose a meal for " + entry.name + ".");
      }
      const name = entry.mealOptions?.length ? entry.name + " (" + meal + ")" : entry.name;
      return { id, name, type: entry.type, cents: entry.cents };
    });
    const details=Object.fromEntries(["rainbowAge","classification","highestTitle","roommate1","roommateType1","roommate2","roommateType2","roommate3","roommateType3","attendance","package","fullVolunteerDinner","arrival","departure","partEvent0","partEvent1","partEvent2","partEvent3","partEvent4","sessionCount","lodging","nights"].map(k=>[k,field(attendee[k],k,120,false)]));if(!["Grand Officer","Grand Rep/Page","Grand Deputy","Supreme","Rainbow Girl","Mother Advisor","Adult (21 years or older)"].includes(details.classification))invalid("Choose registration classification.");let packageCents;try{packageCents=packagePrice(details)}catch(e){invalid(e.message)}return { ...contact, assembly, assemblyNumber, memberType: attendee.memberType, notes, events, ...details, packageCents };
  });
  return {
    ...base,
    ...(hasItems ? { items } : {}),
    ...(hasAttendees ? { attendees } : {}),
    totalCents: items.reduce((sum, item) => sum + item.cents * item.quantity, 0) +
      attendees.reduce((sum, attendee) => sum + attendee.packageCents + attendee.events.reduce((total, event) => total + event.cents, 0), 0),
  };
}

function lineItems(submission) {
  const price = (name, cents, quantity) => ({
    price_data: { currency: "usd", unit_amount: cents, product_data: { name } },
    quantity,
  });
  const lines = (submission.items || []).map(item => price(item.name + " (" + item.option + ")", item.cents, item.quantity));
  if (!submission.attendees?.length) return lines;
  const events = new Map();
  for (const attendee of submission.attendees) {
    for (const event of attendee.events) {
      if (event.cents === 0) continue;
      const key = JSON.stringify([event.id, event.name]);
      const item = events.get(key) || { ...event, quantity: 0 };
      item.quantity += 1;
      events.set(key, item);
    }
  }
  return [...lines, ...submission.attendees.filter(a=>a.packageCents>0).map(a=>price("Annual Session — "+a.name+" — "+a.attendance,a.packageCents,1)),
    ...[...events.values()].map(event => price(event.name, event.cents, event.quantity))];
}

function withFees(submission, env) {
  const subtotalCents = submission.totalCents;
  const processingFee = calculateProcessingFeeCents(
    subtotalCents, Number(env.STRIPE_FEE_PERCENT || 2.9), Number(env.STRIPE_FEE_FLAT || 0.30));
  const accountCountry = (env.STRIPE_ACCOUNT_COUNTRY || "US").trim();
  const internationalFee = isInternationalOrder(submission.purchaser.country, accountCountry)
    ? computeInternationalFeeCents(subtotalCents) : 0;
  return { ...submission, subtotalCents, processingFee, internationalFee,
    totalCents: subtotalCents + processingFee + internationalFee };
}

function returnPage(req, env) {
  const hosts = [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL]
    .filter(host => /^[a-z0-9.-]+\.vercel\.app$/i.test(host || ""));
  if (env.SITE_BASE_URL) {
    try {
      const site = new URL(env.SITE_BASE_URL);
      if (site.protocol === "https:") hosts.push(site.host);
    } catch {}
  }
  const host = hosts.includes(req.headers.host) ? req.headers.host : hosts[0];
  return host ? "https://" + host : "";
}

function csv(records, reportKind) {
  const cell = (value) => {
    const text = String(value ?? "");
    const safe = /^[\s]*[=+\-@]|^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const row = (values) => values.map(cell).join(",");
  const rows = [row(["Confirmation", "Type", "Submitted UTC", "Test result", "Details",
    ...contactFields.map(([, label]) => "Purchaser " + label), "Subtotal USD", "Processing fee USD",
    "International fee USD", "Payment total USD", ...contactFields.map(([, label]) => "Attendee " + label),
    "Assembly", "Assembly #", "Membership", "Banquets and events", "Dietary notes", ...["rainbowAge","classification","highestTitle","roommate1","roommateType1","roommate2","roommateType2","roommate3","roommateType3","attendance","package","fullVolunteerDinner","arrival","departure","partEvent0","partEvent1","partEvent2","partEvent3","partEvent4","sessionCount","lodging","nights"], "Package subtotal USD"])];
  const amount = cents => (cents / 100).toFixed(2);
  for (const record of records) {
    const details = reportKind === "store"
      ? record.items.map(item => item.quantity + " × " + item.name + " (" + item.option + ")").join(" | ")
      : "Annual Session";
    const order = [record.id, record.kind, record.createdAt, record.status, details,
      ...contactFields.map(([key]) => record.purchaser[key]), amount(record.subtotalCents),
      amount(record.processingFee), amount(record.internationalFee), amount(record.totalCents)];
    for (const attendee of (reportKind === "session" ? record.attendees : [{}])) {
      rows.push(row([...order, ...contactFields.map(([key]) => attendee[key]), attendee.assembly,
        attendee.assemblyNumber, membershipLabels[attendee.memberType] ?? attendee.memberType, attendee.events?.map(event => event.name).join(" | ") ?? (attendee.lunch ? "Annual Session lunch" : ""), attendee.notes, ...["rainbowAge","classification","highestTitle","roommate1","roommateType1","roommate2","roommateType2","roommate3","roommateType3","attendance","package","fullVolunteerDinner","arrival","departure","partEvent0","partEvent1","partEvent2","partEvent3","partEvent4","sessionCount","lodging","nights"].map(k=>attendee[k]), attendee.packageCents==null?"":amount(attendee.packageCents)]));
    }
  }
  return rows.join("\r\n") + "\r\n";
}

export function createHandler({
  store = kv, env = process.env, getTestStripe = () => getStripe("test"),
  authorize = requireAdminFromHeaders,
} = {}) {
  return async function rainbow(req, res) {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("Referrer-Policy", "no-referrer");
    const url = new URL(req.url, "http://localhost");
    const action = url.searchParams.get("action");
    const reportKind = url.searchParams.get("kind");
    try {
      if (req.method === "GET" && action === "catalog") {
        const entries = (await loadCatalog(store)).filter(entry => entry.active);
        return json(res, 200, { products: entries.filter(entry => entry.type === "shop"),
          events: entries.filter(entry => entry.type !== "shop"), registrationCents,
          checkoutEnabled: env.RAINBOW_TEST_ENABLED === "1" });
      }
      if (action === "manage-catalog" && ["GET", "POST"].includes(req.method)) {
        if (!(await authorize(req.headers)).ok) return json(res, 401, { error: "Sign in with your Grand admin password." });
        const entries = await loadCatalog(store);
        if (req.method === "GET") return json(res, 200, entries);
        const body = await readBody(req);
        const existing = entries.find(entry => entry.id === body.id);
        if (body.id && !existing) return json(res, 404, { error: "This catalog item could not be found." });
        if (!existing && entries.length >= 80) invalid("The catalog can hold up to 80 entries.");
        const entry = catalogEntry(body, existing);
        await store.hset(catalogKey, { [entry.id]: JSON.stringify(entry) });
        return json(res, 200, entry);
      }
      if (req.method === "POST" && ["checkout", "confirm"].includes(action)) {
        const body = await readBody(req);
        if (!/^(sk|rk)_test_/.test((env.STRIPE_SECRET_KEY_TEST || "").trim())) {
          return json(res, 503, { error: "Grand’s Stripe test key is missing from this Vercel preview." });
        }
        const stripe = await getTestStripe();
        if (action === "confirm") {
          if (!isTestSession(body.sessionId)) invalid("Invalid Stripe test session.");
          const session = await stripe.checkout.sessions.retrieve(body.sessionId);
          const record = await saveRainbowPayment(session, store);
          if (!record) return json(res, 409, { error: "No paid Rainbow test submission matches this checkout." });
          return json(res, 200, { id: record.id, totalCents: record.totalCents });
        }
        if (env.RAINBOW_TEST_ENABLED !== "1") {
          return json(res, 503, { error: "Rainbow test checkout is turned off." });
        }
        if (!isSubmissionId(body.id)) invalid("Invalid confirmation ID.");
        const draftKey = pendingKey(body.id);
        const origin = returnPage(req, env);
        if (!origin) return json(res, 503, { error: "Open Rainbow on its Grand site URL to test Stripe." });
        const signature = JSON.stringify(body);
        let saved = await store.get(draftKey);
        if (!saved) {
          const submission = withFees(buildSubmission(body, await loadCatalog(store)), env);
          if (body.expectedSubtotal != null && body.expectedSubtotal !== submission.subtotalCents) {
            return json(res, 409, { error: "Prices have changed. Reload the page before checking out." });
          }
          const draft = { submission, signature, base: origin + pages[submission.kind], startedAt: Date.now() };
          const claimed = await store.set(draftKey, draft, { nx: true, ex: 7 * 24 * 60 * 60 });
          saved = claimed ? draft : await store.get(draftKey);
        }
        if (!saved || saved.signature !== signature || Date.now() - saved.startedAt > 23 * 60 * 60 * 1000) {
          return json(res, 409, { error: "Start a new Rainbow checkout to continue." });
        }
        const { submission } = saved;
        const metadata = { site_scope: scope, rainbow_submission: submission.id };
        const lines = lineItems(submission);
        if (submission.processingFee > 0) lines.push({
          price_data: { currency: "usd", unit_amount: submission.processingFee,
            product_data: { name: "Online Processing Fee" } }, quantity: 1,
        });
        if (submission.internationalFee > 0) lines.push(buildInternationalFeeLineItem(submission.internationalFee));
        const session = await stripe.checkout.sessions.create({
          mode: "payment",
          payment_method_types: ["card"],
          client_reference_id: submission.id,
          customer_email: submission.purchaser.email,
          line_items: lines,
          success_url: saved.base + "?stripe_session={CHECKOUT_SESSION_ID}",
          cancel_url: saved.base + "?stripe_cancel=" + submission.kind,
          metadata,
          payment_intent_data: { metadata },
        }, { idempotencyKey: scope + ":" + submission.id });
        if (session.livemode !== false || !isTestSession(session.id) ||
            !session.url?.startsWith("https://checkout.stripe.com/")) {
          return json(res, 409, { error: "This test checkout is unavailable. Start a new checkout." });
        }
        return json(res, 200, { url: session.url });
      }
      if (req.method === "GET" && ["report", "csv"].includes(action)) {
        if (!(await authorize(req.headers)).ok) {
          return json(res, 401, { error: "Sign in with your Grand admin password." });
        }
        if (!["store", "session"].includes(reportKind)) return json(res, 400, { error: "Choose a Rainbow report." });
        const entries = Object.values(await store.hgetall(recordsKey) || {});
        const records = entries.map(value => typeof value === "string" ? JSON.parse(value) : value)
          .filter(record => record.kind === reportKind ||
            (record.kind === "cart" && (reportKind === "store" ? record.items?.length : record.attendees?.length)))
          .sort((first, second) => second.createdAt.localeCompare(first.createdAt));
        if (action === "report") return json(res, 200, records);
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", 'attachment; filename="rainbow-' + (reportKind === "store" ? "orders" : "registrations") + '.csv"');
        return res.end(csv(records, reportKind));
      }
      return json(res, 404, { error: "Page not found." });
    } catch (error) {
      if (error.input) return json(res, 400, { error: error.message });
      console.error("Rainbow preview operation failed:", error.name);
      return json(res, 503, { error: "Rainbow could not reach Stripe or test storage. Try again shortly." });
    }
  };
}

export default createHandler();
