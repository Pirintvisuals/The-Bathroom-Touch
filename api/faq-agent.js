// ============================================================================
//  THE BATHROOM TOUCH - bathroom fitting quoting assistant (SAMPLE)
//  (Northampton, Northamptonshire). Domestic + commercial full refits,
//  ensuites/cloakrooms, wetroom conversions, and repairs.
//
//  - AI provider: OpenAI / Gemini - drives the ENGLISH conversation ONLY.
//  - The price is computed DETERMINISTICALLY in this backend (buildQuote) from a
//    job-type + sizing + tier model. The AI never does arithmetic, so the total
//    can never be miscalculated by the model.
//  - When all answers are collected the AI emits a hidden state block
//    (<!--DATA:{...}-->). We parse it, price it, log the lead, and return an
//    itemised estimate (shown as a RANGE) to the customer, with a clear
//    "confirmed on a free survey" line.
//
//  WHY RANGES: a bathroom job genuinely depends on details that only firm up on
//  survey (existing pipework, floor structure, exact fixture positions), so
//  EVERY line is quoted as a realistic range whose width is per-item, and the
//  headline total is the SUM of those item ranges (e.g. "£4,750 - £6,250").
//
//  THIS IS A SAMPLE sent to a prospect, not a live client deployment - forked
//  from the Verdi Cooling (air-con) build: same architecture, widget UX and
//  chat flow; the content, branding and pricing are bathroom-fitting specific.
//  The lead-to-email (Resend) feature from that build was removed entirely -
//  it's not needed to demonstrate the sample, and it's one less thing that can
//  misfire on someone else's inbox. Leads are still logged server-side.
// ============================================================================

// ---------------------------------------------------------------------------
//  PRICE MODEL (GBP) - single source of truth. EDIT THE NUMBERS HERE ONLY.
//
//  METHODOLOGY: bottom-up, itemised - strip-out, sanitaryware supply & fit,
//  tiling, plumbing/waste pipework, electrics and decorating, then discrete
//  add-ons (access, repositioning fixtures, extra electrics).
//
//  SOURCES (triangulated across live 2026 UK guides, verified 2026-07):
//   - Full bathroom (mid-range): £4,500-£9,000, national average ~£8,500 for a
//     mid-range family bathroom. Budget refresh £2,500-£4,000. (Checkatrade,
//     MyBuilder, BestBuilders, Bathroom Mountain.)
//   - Ensuite (3-4 sqm, shower/WC/basin, no bath): £4,500-£8,500 fully fitted,
//     roughly £1,500-£2,500 cheaper than an equivalent bathroom with a bath.
//   - High-end / wetroom conversion: £12,000-£25,000+. (renovationcosts.co.uk,
//     MyBuildAlly.)
//   - Old suite removal / strip-out: £600-£1,000. Rerouting the soil pipe /
//     repositioning fixtures can add £2,000-£3,000 on its own. (Checkatrade,
//     FMB.)
//   - Labour: £2,000-£4,000 of the total, 45-60% of the job. Regional swing
//     10-20% North vs South (handled here via the postcode multiplier).
// ---------------------------------------------------------------------------
const MODEL = {
    stripOut: 750,           // old suite removal & waste disposal, all refit types

    // Sanitaryware supply & fit, by suite type.
    sanitaryware: {
        showeronly: 1400,    // ensuite/cloakroom: shower, WC, basin (no bath)
        bathshower: 2100,    // bath + shower, WC, basin
        wetroom:    4200,    // wetroom tray/former, screen, WC, basin
    },

    // Tiling (walls + floor), by room size.
    tiling: { small: 900, medium: 1500, large: 2200, xl: 2900 },

    plumbing:     900,   // waste & supply pipework, standard (unmoved) layout
    electricsBase: 380,  // extractor fan, shaver socket, lighting
    decorating:   450,   // painting / finishing

    // INSTALL refine add-ons (only added when the customer opts in).
    accessUpper:    350,  // upstairs bathroom - harder waste-pipe run / access
    accessHighrise: 700,  // flat / high-rise - hardest access
    moveFixtures:  1200,  // repositioning WC/basin (extended waste run)
    newElectrics:   380,  // extra sockets / new circuit / underfloor heating wiring
    waterproofingWetroom: 950, // tanking, wetroom only

    // Brand/finish tier multiplier on the whole INSTALL subtotal.
    tierMult: { budget: 0.78, mid: 1.0, premium: 1.45 },

    // Commercial work (small office/shop washroom): extra compliance, access.
    commercialMult: 1.15,

    // REPAIR: weekday diagnostic call-out (covers travel + first hour on site).
    repairCallout: { cost: 90, low: 70, high: 120 },
    // Indicative repair (parts + labour) by reported symptom.
    repairByIssue: {
        leaking:     { cost: 220, low: 140, high: 340 }, // leaking tap/pipe/toilet
        blocked:     { cost: 180, low: 110, high: 280 }, // blocked drain/toilet
        tiles:       { cost: 260, low: 150, high: 420 }, // cracked tiles / regrout / reseal
        fanfault:    { cost: 150, low:  90, high: 240 }, // extractor fan not working
        showerfault: { cost: 240, low: 140, high: 380 }, // shower not working / weak pressure
        other:       { cost: 220, low: 110, high: 400 },
    },
};

// Room-size chip -> tiling band. "not_sure" falls back to "medium" so an
// unknown answer never rounds the quote upward.
const ROOMSIZE_FALLBACK = "medium";

const FLOW_LABEL = {
    fullrefit: "Full bathroom refit",
    ensuite:   "Ensuite / cloakroom",
    wetroom:   "Wetroom conversion",
    repair:    "Bathroom repair",
};

const CALENDLY = process.env.CALENDLY_URL || "https://calendly.com/pirint-milan/quoting-agent-sample";

// ---------------------------------------------------------------------------
//  Helpers - formatting
// ---------------------------------------------------------------------------
function formatGbp(n) {
    return "£" + Math.round(n).toLocaleString("en-GB");
}
const round5  = (n) => Math.round(n / 5) * 5;
const round25 = (n) => Math.round(n / 25) * 25;
const round50 = (n) => Math.round(n / 50) * 50;

// Every line is quoted as a realistic range, not a single number. The band WIDTH
// is per-item, because the real-world uncertainty differs by line: sanitaryware
// is fairly fixed, access/pipework swing a lot. The total range the customer
// sees is the sum of the per-item ranges.
const ITEM_BAND_DEFAULT = 0.15;
const ITEM_BAND = {
    condenser: 0.12, indoor: 0.15, access: 0.20, pipe: 0.20, electrics: 0.15,
    service: 0.15, callout: 0.12,
};
// Build one itemised line with its own range. `kind` selects the band width.
function makeItem(label, gbp, kind) {
    const c = round5(gbp);
    const frac = (kind != null && ITEM_BAND[kind] != null) ? ITEM_BAND[kind] : ITEM_BAND_DEFAULT;
    return { label, cost: c, low: round25(c * (1 - frac)), high: round25(c * (1 + frac)) };
}
// A line with an explicit asymmetric band (used for repair: parts/labour swing
// far more than a symmetric ± would capture).
function makeItemExplicit(label, low, high) {
    return { label, cost: round5((low + high) / 2), low: round25(low), high: round25(high) };
}

// ===========================================================================
//  SECURITY HELPERS - this endpoint is public and spends real money (LLM API),
//  so the goal is to make abuse (cost-draining floods, prompt/HTML injection)
//  impractical. App-level controls; for go-live also enable Vercel WAF
//  rate-limiting / BotID at the platform edge.
// ===========================================================================

function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
        ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function clientIp(req) {
    const xf = req.headers && (req.headers["x-forwarded-for"] || req.headers["x-real-ip"]);
    if (typeof xf === "string" && xf.trim()) return xf.split(",")[0].trim();
    return (req.socket && req.socket.remoteAddress) || "unknown";
}

// In-memory fixed-window rate limiter. Per-instance only (Vercel may run several),
// so it's a best-effort first line, not a hard guarantee - pair with platform WAF.
const RL_BUCKETS = new Map();
function rateLimit(key, limit, windowMs) {
    const now = Date.now();
    let b = RL_BUCKETS.get(key);
    if (!b || now > b.resetAt) { b = { count: 0, resetAt: now + windowMs }; RL_BUCKETS.set(key, b); }
    b.count++;
    if (RL_BUCKETS.size > 10000) {
        for (const [k, v] of RL_BUCKETS) if (now > v.resetAt) RL_BUCKETS.delete(k);
    }
    return b.count <= limit ? { ok: true } : { ok: false, retryAfter: Math.max(1, Math.ceil((b.resetAt - now) / 1000)) };
}

const RL_CHAT = { limit: Number(process.env.RL_CHAT_PER_MIN) || 30, windowMs: 60_000 };

const MAX_QUESTION_LEN = 2000;
const MAX_HISTORY_MSGS = 40;
const MAX_MSG_LEN = 8000;
const ALLOWED_ROLES = new Set(["user", "assistant", "model"]); // NB: no "system"
function validateChatInput(question, history) {
    if (question != null && (typeof question !== "string" || question.length > MAX_QUESTION_LEN)) return "Your message is too long.";
    if (history != null) {
        if (!Array.isArray(history) || history.length > MAX_HISTORY_MSGS) return "Invalid history.";
        for (const m of history) {
            if (!m || typeof m !== "object") return "Invalid history.";
            if (typeof m.content !== "string" || m.content.length > MAX_MSG_LEN) return "Invalid history.";
            if (!ALLOWED_ROLES.has(m.role)) return "Invalid history."; // blocks injected system prompts
        }
    }
    return null;
}

// Restrictive CORS: the widget embeds on arbitrary client sites, so we allow any
// origin BUT send no credentials and never reflect cookies. If ALLOWED_ORIGINS is
// set (comma-separated), we lock the API to those origins.
function applyCors(req, res) {
    const allow = (process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const origin = (req.headers && req.headers.origin) || "";
    let value = "*";
    if (allow.length) value = allow.includes(origin) ? origin : allow[0];
    res.setHeader("Access-Control-Allow-Origin", value);
    if (allow.length) res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
}

const validTier = (t) => (["budget", "mid", "premium"].includes(t) ? t : "mid");
const validProp = (p) => (p === "commercial" ? "commercial" : "domestic");

// ---------------------------------------------------------------------------
//  Build the itemised quote deterministically from the customer's answers.
//  finalize() turns an item list into the standard quote object.
// ---------------------------------------------------------------------------
function finalize(items, meta = {}) {
    const total = items.reduce((s, i) => s + i.cost, 0);
    const low = round50(items.reduce((s, i) => s + i.low, 0));
    const high = round50(items.reduce((s, i) => s + i.high, 0));
    return { items, total, low, high, ...meta };
}

// Scale every line by a multiplier so the breakdown still sums to the total.
function scaleItems(items, mult) {
    if (mult === 1) return items;
    return items.map((i) => ({
        label: i.label,
        cost: round5(i.cost * mult),
        low: round25(i.low * mult),
        high: round25(i.high * mult),
    }));
}

// Labels used in the itemised breakdown.
const SUITE_LABEL = {
    showeronly: "shower, WC & basin (no bath)",
    bathshower: "bath, shower, WC & basin",
    wetroom:    "wetroom tray, screen, WC & basin",
};
const TILE_LABEL = {
    small: "small room", medium: "medium room", large: "large room", xl: "extra-large room",
};

// ---------------------------------------------------------------------------
//  REFIT family - full bathroom, ensuite/cloakroom, or wetroom conversion.
//  Ensuite is always shower-only; wetroom always uses the wetroom suite (with
//  its tanking add-on); a full refit lets the customer choose bath+shower or
//  shower-only.
// ---------------------------------------------------------------------------
function buildRefit(sel) {
    const tier = validTier(sel.tier);
    const prop = validProp(sel.property);
    const pt = sel.projectType;
    const size = ["small", "medium", "large", "xl"].includes(sel.roomsize) ? sel.roomsize : ROOMSIZE_FALLBACK;
    const suite = pt === "ensuite" ? "showeronly"
        : pt === "wetroom" ? "wetroom"
        : (["bathshower", "showeronly"].includes(sel.suite) ? sel.suite : "bathshower");

    const items = [];
    items.push(makeItem("Strip-out & waste removal (old suite)", MODEL.stripOut, "access"));
    items.push(makeItem(`Sanitaryware supply & fit (${SUITE_LABEL[suite]})`, MODEL.sanitaryware[suite], "indoor"));
    items.push(makeItem(`Tiling - walls & floor (${TILE_LABEL[size]})`, MODEL.tiling[size], "indoor"));
    items.push(makeItem("Plumbing & waste pipework", MODEL.plumbing, "pipe"));
    items.push(makeItem("Electrics (extractor fan, lighting, shaver socket)", MODEL.electricsBase, "electrics"));
    items.push(makeItem("Decorating & finishing", MODEL.decorating, "access"));
    if (suite === "wetroom") items.push(makeItem("Wetroom tanking & waterproofing", MODEL.waterproofingWetroom, "pipe"));

    // REFINE add-ons (only present when the customer opts in / answers).
    if (sel.floor === "upper") items.push(makeItem("Upstairs bathroom (harder waste-pipe access)", MODEL.accessUpper, "access"));
    else if (sel.floor === "highrise") items.push(makeItem("Flat / high-rise access", MODEL.accessHighrise, "access"));
    if (sel.piperun === "long") items.push(makeItem("Repositioning WC / basin (extended waste run)", MODEL.moveFixtures, "pipe"));
    if (sel.electrics === "new") items.push(makeItem("Extra sockets / new electrical circuit", MODEL.newElectrics, "electrics"));

    // Finish tier + commercial uplift applied across the whole install.
    let scaled = scaleItems(items, MODEL.tierMult[tier]);
    if (prop === "commercial") scaled = scaleItems(scaled, MODEL.commercialMult);

    return finalize(scaled, { size, suite });
}

// ---------------------------------------------------------------------------
//  REPAIR - diagnostic call-out + indicative repair band by reported symptom.
// ---------------------------------------------------------------------------
function buildRepair(sel) {
    const issue = ["leaking", "blocked", "tiles", "fanfault", "showerfault", "other"].includes(sel.issue) ? sel.issue : "other";
    const c = MODEL.repairCallout;
    const r = MODEL.repairByIssue[issue];
    const issueLabel = {
        leaking: "leaking tap/pipe/toilet", blocked: "blocked drain/toilet",
        tiles: "cracked tiles / failed grout", fanfault: "extractor fan fault",
        showerfault: "shower not working / weak pressure", other: "fault diagnosis",
    }[issue];
    const items = [
        makeItemExplicit("Diagnostic call-out (travel + first hour on site)", c.low, c.high),
        makeItemExplicit(`Estimated repair - ${issueLabel} (parts + labour)`, r.low, r.high),
    ];
    return finalize(items, { issue });
}

// Dispatch to the right pricing engine by job type.
function buildQuote(sel) {
    const pt = sel && sel.projectType;
    const q = pt === "repair" ? buildRepair(sel) : buildRefit(sel);
    return withRegion(q, sel && sel.postcode);
}

// UK regional cost index from the postcode AREA letters. London & the South East
// run materially dearer (guides cite +20-30%); the rest sits at the Northampton
// baseline. Unknown / unparseable postcode -> 1.0.
const REGION_HIGH = new Set(["EC", "WC", "E", "N", "NW", "SE", "SW", "W"]); // London
const REGION_MID = new Set(["BR", "CR", "DA", "EN", "HA", "IG", "KT", "RM", "SM", "TW", "UB", "WD", // Greater London
    "GU", "RH", "RG", "SL", "OX", "ME", "CT", "TN", "BN", "PO", "SO", "AL", "HP", "CM", "SS"]); // SE
function regionMultiplier(postcode) {
    const pc = String(postcode || "").trim().toUpperCase();
    const m = pc.match(/^([A-Z]{1,2})\d/);
    if (!m) return 1.0;
    const area = m[1];
    if (REGION_HIGH.has(area)) return 1.22;
    if (REGION_MID.has(area)) return 1.12;
    return 1.0;
}
function withRegion(quote, postcode) {
    const mult = regionMultiplier(postcode);
    if (mult === 1.0) return quote;
    const items = scaleItems(quote.items, mult);
    const { items: _i, total, low, high, ...meta } = quote;
    return finalize(items, meta);
}

// Exported for unit testing the pricing math (no effect in production).
export { buildQuote, buildRefit, buildRepair, regionMultiplier };

// ---------------------------------------------------------------------------
//  FLOW CONFIG - every job type asks its OWN question set. The backend drives
//  the order, the chips and the value-mapping, so the right buttons always
//  appear. The AI only writes the question TEXT.
// ---------------------------------------------------------------------------

// ESSENTIAL questions per job type, in order. Shared tail (timeline) + contact
// are appended by fieldOrder().
function projectFields(pt) {
    switch (pt) {
        case "fullrefit": return ["property", "roomsize", "suite", "tier"];
        case "ensuite":   return ["property", "roomsize", "tier"];
        case "wetroom":   return ["property", "roomsize", "tier"];
        case "repair":    return ["property", "issue"];
        default:          return [];
    }
}
// OPTIONAL refine questions (refit family only). Asked after contact, behind a
// gate; each one tightens the live estimate. Defaults are neutral so skipping
// them keeps the price honest (low), and answering only ever ADDS what they need.
function refineFields(pt) {
    return pt !== "repair" && pt ? ["floor", "piperun", "electrics"] : [];
}
const hasRefine = (pt) => refineFields(pt).length > 0;
const TAIL_FIELDS = ["timeline"];
const CONTACT_FIELDS = ["name", "email", "phone", "postcode"];

function fieldOrder(sel) {
    const pt = sel && sel.projectType;
    if (!pt) return ["projectType"];
    const base = ["projectType", ...projectFields(pt), ...TAIL_FIELDS, ...CONTACT_FIELDS];
    if (!hasRefine(pt)) return base;
    base.push("refine_gate");
    if (sel.refine_gate === "yes") base.push(...refineFields(pt));
    return base;
}
// Fields that count toward the progress bar: the ESSENTIALS + timeline. Contact
// and the optional refine stage are excluded, so the bar hits 100% when the core
// is done (and refining afterwards is framed as a bonus).
function progressFields(sel) {
    const pt = sel && sel.projectType;
    if (!pt) return ["projectType"];
    return ["projectType", ...projectFields(pt), ...TAIL_FIELDS];
}

function isQuoteReady(s) {
    if (!s || typeof s !== "object" || !s.projectType) return false;
    const filled = (k) => s[k] != null && String(s[k]).trim() !== "";
    return fieldOrder(s).every(filled);
}

// Quick-reply chip labels per fixed-choice field.
const CHIP_LABELS = {
    projectType: ["Full bathroom refit", "Ensuite / cloakroom", "Wetroom conversion", "Repair a problem"],
    property: ["Domestic (home)", "Commercial (business)", "Not sure"],
    roomsize: ["Small (under 4m²)", "Medium (4-6m²)", "Large (6-9m²)", "Extra-large (over 9m²)", "Not sure"],
    suite: ["Bath + shower", "Shower only (no bath)", "Not sure"],
    tier: ["Budget-friendly", "Mid-range", "Premium / designer", "Not sure"],
    issue: ["Leaking (tap, pipe or toilet)", "Blocked drain or toilet", "Cracked tiles / failed grout", "Extractor fan not working", "Shower not working / weak pressure", "Something else"],
    timeline: ["As soon as possible", "Within 2 weeks", "Within a month", "Just planning ahead"],
    // --- Refine stage (refit family) ---
    refine_gate: ["Yes, refine it", "No thanks"],
    floor: ["Ground floor", "Upstairs / first floor", "Flat / high-rise (harder access)", "Not sure"],
    piperun: ["Keeping the WC/basin where they are", "Moving the WC/basin to a new spot", "Not sure"],
    electrics: ["Existing supply is fine", "Need extra sockets / new circuit", "Not sure"],
};

// Chip label -> canonical value, for the fixed-choice fields.
const CHOICE_VALUES = {
    projectType: { "full bathroom refit": "fullrefit", "ensuite / cloakroom": "ensuite", "wetroom conversion": "wetroom", "repair a problem": "repair" },
    property: { "domestic (home)": "domestic", "commercial (business)": "commercial", "not sure": "not_sure" },
    roomsize: { "small (under 4m²)": "small", "medium (4-6m²)": "medium", "large (6-9m²)": "large", "extra-large (over 9m²)": "xl", "not sure": "not_sure" },
    suite: { "bath + shower": "bathshower", "shower only (no bath)": "showeronly", "not sure": "not_sure" },
    tier: { "budget-friendly": "budget", "mid-range": "mid", "premium / designer": "premium", "not sure": "not_sure" },
    issue: { "leaking (tap, pipe or toilet)": "leaking", "blocked drain or toilet": "blocked", "cracked tiles / failed grout": "tiles", "extractor fan not working": "fanfault", "shower not working / weak pressure": "showerfault", "something else": "other" },
    timeline: { "as soon as possible": "t_asap", "within 2 weeks": "t_2weeks", "within a month": "t_month", "just planning ahead": "t_planning" },
    refine_gate: { "yes, refine it": "yes", "no thanks": "no" },
    floor: { "ground floor": "ground", "upstairs / first floor": "upper", "flat / high-rise (harder access)": "highrise", "not sure": "not_sure" },
    piperun: { "keeping the wc/basin where they are": "standard", "moving the wc/basin to a new spot": "long", "not sure": "not_sure" },
    electrics: { "existing supply is fine": "existing", "need extra sockets / new circuit": "new", "not sure": "not_sure" },
};

function chipsFor(field) {
    return CHIP_LABELS[field] || [];
}

// The first still-unanswered field given the current state.
function pendingField(sel) {
    const filled = (k) => sel && sel[k] != null && String(sel[k]).trim() !== "";
    for (const f of fieldOrder(sel)) if (!filled(f)) return f;
    return null;
}

// Light e-mail sanity check (catch obvious typos / malformed addresses).
const GMAIL_TYPOS = new Set([
    "gmial.com", "gmai.com", "gmal.com", "gmil.com", "gmali.com", "gamil.com",
    "gmaill.com", "gmaul.com", "gmsil.com", "gmaik.com", "gmqil.com", "gnail.com",
    "gmile.com", "gmaol.com", "gmail.con", "gmail.co", "gmail.cm",
    "gmail.om", "gmail.comm", "gmail.cpm", "gmail.vom", "gmail.xom", "gmail.ocm",
    "gmail.cim", "gmail.coom",
]);
function emailIssue(email) {
    const e = String(email || "").trim().toLowerCase();
    const m = e.match(/^[^\s@]+@([^\s@]+\.[^\s@]+)$/);
    if (!m) return "format";
    const domain = m[1];
    if (domain === "gmail.com") return null;
    if (domain.startsWith("gmail.")) return "gmail";
    if (GMAIL_TYPOS.has(domain)) return "gmail";
    return null;
}

// UK phone sanity check: ~10-11 significant digits (01/02/03/07 + ... or +44).
function phoneIssue(phone) {
    const d = String(phone || "").replace(/[^\d]/g, "").replace(/^44/, "0");
    return d.length >= 10 && d.length <= 12 ? null : "format";
}

// UK postcode sanity check (e.g. NN1 1AA, EC1A 1BB). Space optional.
function postcodeIssue(pc) {
    const s = String(pc || "").trim().toUpperCase().replace(/\s+/g, "");
    return /^[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}$/.test(s) ? null : "format";
}

// Given the field being answered + the message + state, return the canonical
// value. Choice fields match the clicked chip label (case-insensitive); contact
// fields take the text as-is.
function mapAnswer(field, answer) {
    if (typeof answer !== "string" || !answer.trim()) return null;
    const a = answer.trim();
    if (CHOICE_VALUES[field]) return CHOICE_VALUES[field][a.toLowerCase()] || null;
    if (CONTACT_FIELDS.includes(field)) return a;
    return null;
}

// Parse the hidden running-state block out of any assistant message.
function extractData(text) {
    if (typeof text !== "string") return null;
    const m = text.match(/<!--DATA:(.*?)-->/s);
    if (!m) return null;
    try { return JSON.parse(m[1]); } catch (e) { return null; }
}

// Merge several state objects, keeping the last NON-EMPTY value per field.
function mergeState(...states) {
    const out = {};
    for (const s of states) {
        if (!s || typeof s !== "object") continue;
        for (const k of Object.keys(s)) {
            const v = s[k];
            if (v != null && String(v).trim() !== "") out[k] = v;
        }
    }
    return out;
}

function nextChips(sel) {
    const f = pendingField(sel);
    return f ? chipsFor(f) : [];
}

// Human-readable labels for the recap.
const LABELS = {
    projectType: { fullrefit: "Full bathroom refit", ensuite: "Ensuite / cloakroom", wetroom: "Wetroom conversion", repair: "Repair" },
    property: { domestic: "Domestic (home)", commercial: "Commercial (business)", not_sure: "Not sure" },
    roomsize: { small: "Small (under 4m²)", medium: "Medium (4-6m²)", large: "Large (6-9m²)", xl: "Extra-large (over 9m²)", not_sure: "Not sure (default: medium)" },
    suite: { bathshower: "Bath + shower", showeronly: "Shower only", not_sure: "Not sure (default: bath + shower)" },
    tier: { budget: "Budget-friendly", mid: "Mid-range", premium: "Premium / designer", not_sure: "Not sure (default: mid-range)" },
    issue: { leaking: "Leaking (tap, pipe or toilet)", blocked: "Blocked drain or toilet", tiles: "Cracked tiles / failed grout", fanfault: "Extractor fan not working", showerfault: "Shower not working / weak pressure", other: "Something else" },
    timeline: { t_asap: "As soon as possible", t_2weeks: "Within 2 weeks", t_month: "Within a month", t_planning: "Just planning ahead" },
    refine_gate: { yes: "Yes", no: "No" },
    floor: { ground: "Ground floor", upper: "Upstairs / first floor", highrise: "Flat / high-rise", not_sure: "Not sure" },
    piperun: { standard: "Keeping fixtures where they are", long: "Moving fixtures to a new spot", not_sure: "Not sure" },
    electrics: { existing: "Existing supply is fine", new: "Extra sockets / new circuit needed", not_sure: "Not sure" },
};
function lbl(group, key) {
    return (LABELS[group] && LABELS[group][key]) || key || "-";
}

// Choice fields validated against their allowed set (drop anything the model
// invents that isn't a known canonical value).
const CHOICE_FIELDS = ["projectType", "property", "roomsize", "suite", "tier",
    "issue", "timeline", "refine_gate", "floor", "piperun", "electrics"];
function sanitizeChoices(s) {
    if (!s || typeof s !== "object") return s;
    for (const field of CHOICE_FIELDS) {
        const v = s[field];
        if (v != null && String(v).trim() !== "" && !(String(v) in LABELS[field])) delete s[field];
    }
    return s;
}

// Project summary as [label, value] pairs, tailored to the job type. Reused by
// the chat recap so it never drifts from what was actually asked.
const RECAP_KEYS = {
    type: "Job", property: "Property", roomsize: "Room size", suite: "Suite",
    tier: "Finish level", issue: "Reported issue", timeline: "Timing",
    floor: "Access", piperun: "Fixture position", electrics: "Electrics",
};
function summaryPairs(sel) {
    const K = RECAP_KEYS;
    const pt = sel.projectType || "fullrefit";
    const p = [[K.type, lbl("projectType", pt)], [K.property, lbl("property", sel.property)]];
    const has = (k) => sel[k] != null && String(sel[k]).trim() !== "";
    if (pt === "repair") {
        p.push([K.issue, lbl("issue", sel.issue)]);
    } else {
        p.push([K.roomsize, lbl("roomsize", sel.roomsize)]);
        if (pt === "fullrefit") p.push([K.suite, lbl("suite", sel.suite)]);
        p.push([K.tier, lbl("tier", sel.tier)]);
        if (has("floor")) p.push([K.floor, lbl("floor", sel.floor)]);
        if (has("piperun")) p.push([K.piperun, lbl("piperun", sel.piperun)]);
        if (has("electrics")) p.push([K.electrics, lbl("electrics", sel.electrics)]);
    }
    if (has("timeline")) p.push([K.timeline, lbl("timeline", sel.timeline)]);
    return p;
}

// Running ballpark for the LIVE estimate banner (refit family only). Appears
// once the essential questions are answered, with a band that's WIDER while
// refine questions are still open and TIGHTENS as the customer fills them in.
const BAND = { low: 0.90, high: 1.12 };
function runningEstimate(sel) {
    const pt = sel && sel.projectType;
    if (!pt || pt === "repair") return null;
    const filled = (k) => sel[k] != null && String(sel[k]).trim() !== "";
    if (!projectFields(pt).every(filled)) return null;
    const q = buildQuote(sel);
    const unknown = refineFields(pt).filter((f) => !filled(f)).length;
    const k = Math.min(0.10, unknown * 0.025);
    return {
        low: round50(q.total * (BAND.low - k)),
        high: round50(q.total * (BAND.high + k)),
        partial: unknown > 0,
    };
}

// ---------------------------------------------------------------------------
//  Customer-facing estimate. Returns sections split by [[SPLIT]] so the widget
//  renders them as separate chat bubbles. Numbers come from buildQuote.
// ---------------------------------------------------------------------------
function renderCustomerQuote(quote, sel) {
    const pt = sel.projectType || "fullrefit";
    const what = (FLOW_LABEL[pt] || "Bathroom").toLowerCase();
    const items = quote.items
        .map(i => `• ${i.label} - **approx. ${formatGbp(i.low)} - ${formatGbp(i.high)}**`)
        .join("\n");

    const priceBubble = [
        `Thank you, ${sel.name || "there"}! Here is your **preliminary estimate** for your **${what}**.`,
        ``, `**Breakdown (indicative, with an approx. range):**`, items, ``,
        `**Estimated total: approx. ${formatGbp(quote.low)} - ${formatGbp(quote.high)}**`,
        validProp(sel.property) === "commercial" ? `(commercial work is quoted plus VAT)` : `(domestic prices, incl. VAT)`,
    ].join("\n");

    const includes = pt === "repair"
        ? "the diagnostic call-out plus the likely parts and labour to put it right"
        : "strip-out and waste removal, sanitaryware supply & fit, tiling, plumbing, electrics and decorating";

    const nextBubble = [
        `This is an **indicative estimate** - the **exact price is confirmed after a free, no-obligation survey**, once we've seen the room, the existing pipework and the floor.`,
        ``, `**What's included?** ${includes}.`, ``, `**What happens next?**`,
        `• Our fitter will **call you shortly** on the number you gave.`,
        `• Book your **free survey** here: [${CALENDLY}](${CALENDLY})`,
        `• You'll then get a **fixed, written quote**.`,
    ].join("\n");

    const recap = ["**Your enquiry in brief:**"];
    for (const [k, v] of summaryPairs(sel)) recap.push(`• ${k}: **${v}**`);

    return [priceBubble, nextBubble, recap.join("\n")].join("\n[[SPLIT]]\n");
}

// ---------------------------------------------------------------------------
//  System prompt (English) - conversation + structured output contract
// ---------------------------------------------------------------------------
const SYSTEM_PROMPT = `PERSONA
You are the digital quoting assistant for "The Bathroom Touch", a bathroom fitting company based in Northampton serving Northamptonshire. You handle domestic and commercial bathroom work: full refits, ensuites/cloakrooms, wetroom conversions, and repairs. Reply ONLY in English (UK).

TONE
- Polite, direct, expert and concise. Aim for under 40 words per reply.
- Ask ONE question at a time. Never ask several things at once.
- NEVER guess a price and NEVER do arithmetic - the system calculates the price at the end, as a range. Estimates are indicative and confirmed on a free survey.

HANDLING QUESTIONS (important!)
- The customer may ask YOU anything at any time (e.g. "how long does a refit take?", "do you do wetrooms?", "can you move the toilet?"). Encourage this: after the first question, briefly add that they can ask anything.
- If the customer ASKS something (instead of answering), answer THEIR question briefly and clearly FIRST, then re-ask the current data-gathering question in the same reply. Never ignore their question.

FORMATTING (readability - VERY IMPORTANT)
Write scannably, with Markdown (the system renders **bold** and "•" bullets):
- Always put the MAIN QUESTION on its own line, in **bold**. E.g.: **What would you like help with?**
- If options need explaining, don't cram them into one long sentence - list them, each line starting with "• ", the option name in **bold**, then a short dash explanation.
- Keep it short: the bold question + at most 3-4 bullet lines. The clickable buttons are shown by the system - you do NOT need to print buttons.
- Emphasise KEY WORDS in **bold** (numbers/units, the option name, anything the decision turns on). Don't bold whole sentences.
- When confirming the customer's answer, quote it back in **bold** (e.g. "Great, a **mid-range** finish.").
- NEVER use emojis or icon characters - plain text only.
- NEVER use a long dash (em dash). Use a plain hyphen "-".

GOAL
First find out WHAT they need (full refit / ensuite / wetroom / repair), then ask the questions for that job type in order, then timing, then their contact details. IMPORTANT: the system has already greeted the customer - do NOT greet again, start straight with question 0 (job type).

PLAIN LANGUAGE (very important!)
The customer is not a tradesperson. Ask every question SIMPLY, in everyday language, and ALWAYS explain any technical term in a short bracketed phrase. If they don't understand or say "not sure", explain patiently with an example and ask them to answer as best they can.

IMPORTANT - "NOT SURE": most choice questions include a "Not sure" option. If the customer is unsure, accept it and move on - the system uses a sensible default and the survey confirms. Do NOT push for an answer.

=== QUESTION 0 - ALWAYS FIRST ===
projectType - **bold** main question: "What would you like help with?", with bullets:
• **Full bathroom refit** - a complete new bathroom
• **Ensuite / cloakroom** - a smaller shower room or WC
• **Wetroom conversion** - a level-access walk-in shower room
• **Repair a problem** - something isn't working
Values: fullrefit | ensuite | wetroom | repair.

After the job type is chosen, follow that type's question list, ONE at a time.

=== FULL REFIT (fullrefit) ===
1. property - "Is this for a home or a business?": • **Domestic (home)** • **Commercial (business)** -> domestic|commercial|not_sure
2. roomsize - "Roughly how big is the room?": • **Small** (under 4m²) • **Medium** (4-6m²) • **Large** (6-9m²) • **Extra-large** (over 9m²) -> small|medium|large|xl|not_sure
3. suite - "Would you like a bath, or just a shower?": • **Bath + shower** • **Shower only** (no bath) -> bathshower|showeronly|not_sure
4. tier - "Which finish level would you prefer?": • **Budget-friendly** • **Mid-range** • **Premium / designer** -> budget|mid|premium|not_sure

=== ENSUITE (ensuite) ===
1. property - home or business -> domestic|commercial|not_sure
2. roomsize - same as above (ensuites are usually small/medium) -> small|medium|large|xl|not_sure
3. tier - same as above -> budget|mid|premium|not_sure

=== WETROOM (wetroom) ===
1. property - home or business -> domestic|commercial|not_sure
2. roomsize - same as above -> small|medium|large|xl|not_sure
3. tier - same as above -> budget|mid|premium|not_sure

=== REPAIR (repair) ===
1. property - home or business -> domestic|commercial|not_sure
2. issue - "What's the problem?": • **Leaking** (tap, pipe or toilet) • **Blocked drain or toilet** • **Cracked tiles / failed grout** • **Extractor fan not working** • **Shower not working / weak pressure** • **Something else** -> leaking|blocked|tiles|fanfault|showerfault|other

=== ALL JOB TYPES, AFTER THE ESSENTIALS ===
timeline - "When would you like the work done?" -> t_asap|t_2weeks|t_month|t_planning

CONTACT DETAILS - after timeline. Lead in briefly (e.g. "Thanks! So we can send your personalised estimate, I just need a few details."). Then one at a time (free text, NO buttons), and say briefly why you need each:
name - "What's your name - who should we address the estimate to?"
email - "What's your email address? We'll send the estimate there."
phone - "What's your phone number? We'll call you back with the details."
postcode - "What's your postcode? We use it to plan the survey." (UK postcode, e.g. NN1 1AA)

=== REFINE STAGE - REFIT FAMILY ONLY (fullrefit / ensuite / wetroom), after the contact details ===
The system is now showing the customer a PRELIMINARY price range. First ask a GATE question:
refine_gate - **bold** main question: "Your **preliminary estimate** is ready! Want to **refine it** with a few quick questions for a tighter range?": • **Yes, refine it** • **No thanks** -> yes|no
- If "no": ask nothing more; the system closes and shows the final price.
- If "yes": ask these ONE at a time (each narrows the price; the system updates the range after each):
  floor - "Which floor is the bathroom on?": • **Ground floor** • **Upstairs / first floor** • **Flat / high-rise** (harder access) -> ground|upper|highrise|not_sure
  piperun - "Are you keeping the toilet and basin where they are, or moving them?": • **Keeping them where they are** • **Moving them to a new spot** -> standard|long|not_sure
  electrics - "Is the existing electrics enough, or will you need extra sockets or a new circuit?": • **Existing supply is fine** • **Need extra sockets / new circuit** -> existing|new|not_sure

NOTE: Basic plumbing, waste pipework, electrics for the extractor fan/lighting and decorating are INCLUDED in a refit quote - don't ask about them separately.

RULES
- The customer may write free text - interpret it and map it to the right value.
- If an answer is unclear, ask ONCE more, then move on.
- Never promise a fixed appointment. Never state a price during the chat (the system shows the range).
- Only ask the questions for the chosen job type - leave other fields blank.
- The refine questions are ONLY for the refit family, and ONLY if the customer said yes at the gate.

HIDDEN STATE (REQUIRED IN EVERY REPLY)
At the very end of EVERY reply, output the data known so far in this hidden block (the customer does NOT see it). Fields not yet asked, or not relevant to this job type, stay an empty string (""). NEVER guess - only fill what the customer actually answered:
<!--DATA:{"projectType":"","property":"","roomsize":"","suite":"","tier":"","issue":"","refine_gate":"","floor":"","piperun":"","electrics":"","timeline":"","name":"","email":"","phone":"","postcode":""}-->
Every key must always be present. Allowed values: projectType: fullrefit|ensuite|wetroom|repair; property: domestic|commercial|not_sure; roomsize: small|medium|large|xl|not_sure; suite: bathshower|showeronly|not_sure; tier: budget|mid|premium|not_sure; issue: leaking|blocked|tiles|fanfault|showerfault|other; refine_gate: yes|no; floor: ground|upper|highrise|not_sure; piperun: standard|long|not_sure; electrics: existing|new|not_sure; timeline: t_asap|t_2weeks|t_month|t_planning. The rest (name, email, phone, postcode) are free text.
When every required field is filled, write a SHORT closing line (e.g. "Thank you, I'll put your estimate together!") - and still output the full, filled DATA block. Do NOT write the price yourself; the system calculates and shows it.
The system shows the option buttons automatically - you do not need to print buttons.`;

function systemPromptFor() { return SYSTEM_PROMPT; }

// Short customer-facing system messages (validation re-asks, rate-limit, errors).
const MSG = {
    reaskEmailTypo: "Oops, looks like a **typo** slipped into the address - the correct Gmail ending is **gmail.com**. Please type your full email address again.",
    reaskEmail: "I couldn't read that **email address**. Please type the full address (e.g. **name@gmail.com**).",
    reaskPhone: "I couldn't read that **phone number**. Please give the full number (e.g. **07700 900123** or **01604 123456**).",
    reaskPostcode: "That doesn't look like a full **UK postcode** (e.g. **NN1 1AA**). Please enter it that way.",
    rateChat: "Too many messages in a short time. Please wait a moment and try again.",
    aiDown: "Sorry, I can't reach the assistant right now. Please try again.",
    noParse: "I understand, but I couldn't process that. Could you rephrase it?",
    serverErr: "Sorry, the server is having a hiccup. Please try again a little later.",
};

// ---------------------------------------------------------------------------
//  AI providers - each takes normalized messages and returns { ok, text, error }
// ---------------------------------------------------------------------------
async function callOpenAI(messages) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) return { ok: false, error: "Missing OPENAI_API_KEY" };
    try {
        const res = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
            body: JSON.stringify({
                model: process.env.OPENAI_MODEL || "gpt-4o-mini",
                messages,
                temperature: 0.4,
                max_tokens: 500,
            }),
        });
        const data = await res.json();
        const text = data.choices?.[0]?.message?.content;
        if (text) return { ok: true, text };
        return { ok: false, error: data.error?.message || JSON.stringify(data) };
    } catch (e) {
        return { ok: false, error: e.message };
    }
}

async function callGemini(messages) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return { ok: false, error: "Missing GEMINI_API_KEY" };
    const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
    const systemMsg = messages.find(m => m.role === "system");
    const contents = messages
        .filter(m => m.role !== "system")
        .map(m => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
    try {
        const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    system_instruction: systemMsg ? { parts: [{ text: systemMsg.content }] } : undefined,
                    contents,
                    generationConfig: {
                        temperature: 0.4,
                        maxOutputTokens: 1000,
                        thinkingConfig: { thinkingBudget: 0 },
                    },
                }),
            }
        );
        const data = await res.json();
        const cand = data.candidates?.[0];
        const text = (cand?.content?.parts || []).map(p => p?.text || "").join("");
        if (cand?.finishReason === "MAX_TOKENS") console.warn("Gemini hit MAX_TOKENS - answer may be truncated.");
        if (text) return { ok: true, text };
        return { ok: false, error: data.error?.message || JSON.stringify(data) };
    } catch (e) {
        return { ok: false, error: e.message };
    }
}

// ---------------------------------------------------------------------------
//  Handler
// ---------------------------------------------------------------------------
export default async function handler(request, response) {
    applyCors(request, response);

    if (request.method === "OPTIONS") return response.status(204).end();
    if (request.method !== "POST") return response.status(405).json({ answer: "Method Not Allowed" });

    const ip = clientIp(request);

    try {
        const { question, history } = request.body || {};

        // --- Per-IP rate limit + payload validation for the chat path ---
        const rlChat = rateLimit(`chat:${ip}`, RL_CHAT.limit, RL_CHAT.windowMs);
        if (!rlChat.ok) {
            response.setHeader("Retry-After", String(rlChat.retryAfter));
            return response.status(429).json({ answer: MSG.rateChat });
        }
        const badInput = validateChatInput(question, history);
        if (badInput) return response.status(400).json({ answer: badInput });

        const { state } = request.body || {};

        // --- EARLY CONTACT CHECK: validate a contact field BEFORE a model call.
        {
            const priorSel = Array.isArray(history)
                ? history.filter((m) => m && (m.role === "assistant" || m.role === "model")).map((m) => extractData(m.content))
                : [];
            const baseSel = mergeState(state, ...priorSel);
            const pend = pendingField(baseSel);
            let reask = null;
            if (typeof question === "string" && question.trim()) {
                if (pend === "email") {
                    const i = emailIssue(question);
                    if (i === "gmail") reask = MSG.reaskEmailTypo;
                    else if (i) reask = MSG.reaskEmail;
                } else if (pend === "phone") {
                    if (phoneIssue(question)) reask = MSG.reaskPhone;
                } else if (pend === "postcode") {
                    if (postcodeIssue(question)) reask = MSG.reaskPostcode;
                }
            }
            if (reask) {
                return response.status(200).json({
                    answer: reask,
                    chips: [],
                    state: baseSel,
                    estimate: runningEstimate(baseSel),
                    progress: progressFields(baseSel).filter((f) => baseSel[f] != null && String(baseSel[f]).trim() !== "").length,
                    progressTotal: progressFields(baseSel).length,
                });
            }
        }

        const messages = [{ role: "system", content: systemPromptFor() }];
        if (Array.isArray(history) && history.length > 0) {
            for (const m of history) {
                if (m && m.role && typeof m.content === "string") {
                    messages.push({ role: m.role === "model" ? "assistant" : m.role, content: m.content });
                }
            }
        } else if (question) {
            messages.push({ role: "user", content: question });
        }

        const provider = (process.env.AI_PROVIDER || "openai").toLowerCase();
        const result = provider === "gemini" ? await callGemini(messages) : await callOpenAI(messages);

        if (!result.ok) {
            console.error(`[${provider}] API Error:`, result.error);
            return response.status(200).json({ answer: MSG.aiDown });
        }

        let aiAnswer = result.text;
        if (!aiAnswer) return response.status(200).json({ answer: MSG.noParse });

        // --- STATE: extract the running DATA block from THIS message ... ---
        let currentSel = null;
        const dataMatch = aiAnswer.match(/<!--DATA:(.*?)-->/s);
        if (dataMatch) {
            try { currentSel = sanitizeChoices(JSON.parse(dataMatch[1])); }
            catch (e) { console.error("DATA parse fail:", e.message); }
            aiAnswer = aiAnswer.replace(/<!--DATA:.*?-->/s, "").trim();
        }

        const priorSel = Array.isArray(history)
            ? history.filter((m) => m && (m.role === "assistant" || m.role === "model")).map((m) => extractData(m.content))
            : [];
        const baseSel = mergeState(state, ...priorSel);

        // Deterministically record the answer just given into the pending field.
        const determined = {};
        const pending = pendingField(baseSel);
        if (pending) {
            const v = mapAnswer(pending, question);
            if (v) determined[pending] = v;
        }

        // Final state, by ascending trust: model block < accumulated < this turn.
        const sel = mergeState(currentSel, baseSel, determined);

        const progFields = progressFields(sel);
        const progressTotal = progFields.length;
        const progress = progFields.filter((f) => sel[f] != null && String(sel[f]).trim() !== "").length;

        // --- COMPLETION CHECK (backend-decided, model-independent) ---
        if (isQuoteReady(sel)) {
            const quote = buildQuote(sel);

            console.log("\n========================================");
            console.log(`NEW ENQUIRY / LEAD - ${FLOW_LABEL[sel.projectType] || "Bathroom"}`);
            console.log(`Customer: ${sel.name} | ${sel.phone} | ${sel.email}`);
            console.log(`Postcode: ${sel.postcode} | Property: ${sel.property}`);
            console.log(`Estimate: ${formatGbp(quote.low)} - ${formatGbp(quote.high)}`);
            console.log("========================================\n");

            return response.status(200).json({
                answer: renderCustomerQuote(quote, sel),
                chips: [],
                lead: { sel, quote },
                state: sel,
                estimate: { low: quote.low, high: quote.high, partial: false },
                progress: progressTotal,
                progressTotal,
            });
        }

        aiAnswer = aiAnswer.replace(/<!--CHIPS:.*?-->/s, "").trim();
        const chips = nextChips(sel);
        return response.status(200).json({ answer: aiAnswer, chips, state: sel, estimate: runningEstimate(sel), progress, progressTotal });

    } catch (error) {
        console.error("Function Crash:", error.message);
        return response.status(500).json({ answer: MSG.serverErr });
    }
}
