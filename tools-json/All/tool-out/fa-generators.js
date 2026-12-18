// Extra deterministic (no-AI) generators for SDN302 exam shapes seen in FA26 papers.
// Called only AFTER the original generators in sdn-generator.js return null,
// so questions the tool already handled keep producing the same code.
//
// Shapes handled:
//   G1 queryListFilter      GET  /coll?minX=..            (count of embedded entries by status)
//                           GET  /coll?minF=..&maxF=..    (numeric range on a field)
//   G2 childSummary         GET  /parent/:pid/<anything>  (children referencing parent, counts / rate / warning)
//   G3 entryStatusPatch     PATCH /parent/:pid/<array>/:cid  body { status }
//   G4 bulkAddToArray       POST /parent/:pid/<array>     body { xIds: [] }
//   G5 bulkChildStatus      PATCH /parent/:pid/<children>/status  body { childIds: [], status }
//   G6 groupByQuery         GET  /coll/<suffix>?param=..  (exact, case-insensitive match + totals)
//
// Every generator returns null when it cannot resolve a part of the question,
// so the tool never pretends to have solved a question it did not understand.

// ─── naming helpers (kept local so this file does not depend on sdn-generator internals) ───
const IRREGULAR = { classes: "class", statuses: "status", categories: "category", people: "person", children: "child", attendances: "attendance", enrollments: "enrollment" };
function singular(word) {
  const w = String(word || "").replace(/[^a-zA-Z0-9]/g, "");
  if (IRREGULAR[w.toLowerCase()]) return IRREGULAR[w.toLowerCase()];
  if (/(?:vies|kies|bies)$/i.test(w)) return w.slice(0, -1); // movies, cookies, zombies
  if (/ies$/i.test(w) && w.length > 3) return w.slice(0, -3) + "y";
  if (/sses$/i.test(w)) return w.slice(0, -2);
  if (/s$/i.test(w) && !/ss$/i.test(w)) return w.slice(0, -1);
  return w;
}
const pascal = w => { const s = singular(w); return s.charAt(0).toUpperCase() + s.slice(1); };
const camel = w => { const s = singular(w); return s.charAt(0).toLowerCase() + s.slice(1); };
const RESERVED = new Set(["class", "function", "new", "delete", "default", "switch", "case", "return", "var", "let", "const", "import", "export", "package", "public", "private", "interface", "enum", "static", "yield", "await", "in", "of", "do", "if", "for", "while", "with", "try", "catch", "finally", "throw", "this", "void", "typeof", "instanceof", "super", "extends"]);
// variable name for a document of a collection: classes -> classDoc, students -> student
const docVar = w => { const c = camel(w); return RESERVED.has(c) ? c + "Doc" : c; };
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const lc = s => String(s || "").toLowerCase();
const js = v => JSON.stringify(v);
const parts = endpoint => String(endpoint || "").split("?")[0].split("/").filter(Boolean).filter(p => p !== "api");

function wrapController(handlerName, body, helpers = "") {
  return `const mongoose = require("mongoose");
const db = require("../models");
${helpers}
module.exports = {
  ${handlerName}: async (req, res, next) => {
    try {
${body}
    } catch (error) {
      next(error);
    }
  },
};`;
}
function routeCode(method, routePath, base, handler) {
  return `const ${base}Controller = require("../controllers/${base}.controller");\n\nApiRouter.${method.toLowerCase()}("${routePath}", ${base}Controller.${handler});`;
}
function solution(q, contract, base, handler, body, generator, helpers) {
  return {
    questionId: q.id,
    controllerFilename: `${base}.controller.js`,
    controllerName: `${base}Controller`,
    handlerName: handler,
    controllerCode: wrapController(handler, body.join("\n"), helpers),
    routeCode: routeCode(contract.method, contract.routePath, base, handler),
    generator,
  };
}
const COUNT_HELPER = `
const countByStatus = (entries, status) => (entries || []).filter((entry) => entry.status === status).length;
`;

// ─── data index built from the uploaded JSON collections ───
function oid(v) { return v && typeof v === "object" && v.$oid ? v.$oid : null; }
function buildData(sampleJsons) {
  const cols = {};
  for (const [name, docs] of Object.entries(sampleJsons || {})) {
    const list = Array.isArray(docs) ? docs : [docs];
    const first = list[0] || {};
    const arrays = {};
    const refs = {};
    for (const [k, v] of Object.entries(first)) {
      if (k === "_id") continue;
      if (oid(v) || /Id$/.test(k)) refs[k] = k.replace(/Id$/, "");
      if (Array.isArray(v) && v[0] && typeof v[0] === "object") {
        const sub = {};
        for (const [sk, sv] of Object.entries(v[0])) if (oid(sv) || /Id$/.test(sk)) sub[sk] = sk.replace(/Id$/, "");
        const statuses = [...new Set(list.flatMap(d => (d[k] || []).map(e => e.status)).filter(s => typeof s === "string"))];
        arrays[k] = { fields: Object.keys(v[0]), refs: sub, statuses };
      }
    }
    cols[name] = {
      name, model: pascal(name), docs: list, fields: Object.keys(first).filter(k => k !== "_id"),
      arrays, refs, idPrefix: (oid(first._id) || "").slice(0, 4),
      statuses: [...new Set(list.map(d => d.status).filter(s => typeof s === "string"))],
    };
  }
  // value -> where it lives (used to turn example error messages into templates)
  const values = [];
  for (const c of Object.values(cols)) {
    for (const d of c.docs) {
      for (const [k, v] of Object.entries(d)) {
        if (typeof v === "string" && v.length >= 2) values.push({ value: v, key: c.name, field: k });
        if (Array.isArray(v)) for (const e of v) if (e && typeof e === "object") {
          for (const [sk, sv] of Object.entries(e)) if (typeof sv === "string" && sv.length >= 2) values.push({ value: sv, key: `${c.name}.${k}`, field: sk });
        }
      }
    }
  }
  values.sort((a, b) => b.value.length - a.value.length);
  return { cols, values };
}
const colByModel = (data, base) => Object.values(data.cols).find(c => lc(c.model) === lc(pascal(base)) || lc(c.name) === lc(base));

// ─── question text helpers ───
function errors(q) {
  const raw = q.rawQuestion || "";
  const out = [];
  for (const m of raw.matchAll(/["']error["']\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
    const before = raw.slice(Math.max(0, m.index - 200), m.index);
    const st = [...before.matchAll(/\b(400|401|403|404|409|422)\b/g)];
    out.push({ status: st.length ? Number(st[st.length - 1][1]) : 400, message: m[1].replace(/\\"/g, '"'), label: before.split("\n").filter(Boolean).slice(-2).join(" ") });
  }
  return out;
}
function pickError(list, status, re) {
  return list.find(e => (status == null || e.status === status) && re.test(e.message + " " + e.label));
}
function parseJsonAt(text, start) {
  const open = text[start], close = open === "[" ? "]" : "}";
  let depth = 0, inStr = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) { if (ch === "\\") i++; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") { depth--; if (depth === 0) {
      let body = text.slice(start, i + 1).replace(/^\s*(?:…|\.{2,})[.,…]*\s*$/gm, "").replace(/:\s*(?:\.{3,}|…)/g, ": null").replace(/\.{3,},?/g, "").replace(/,(\s*[}\]])/g, "$1");
      try { return JSON.parse(body); } catch { return null; }
    } }
  }
  return null;
}
function successSample(q) {
  const raw = q.rawQuestion || "";
  const m = raw.match(/\b(200|201)\s*\((?:OK|Created)\)/i) || raw.match(/\b(200|201)\s+(?:OK|Created)\b/i);
  if (!m) return null;
  const at = raw.slice(m.index).search(/[[{]/);
  if (at < 0) return null;
  const json = parseJsonAt(raw, m.index + at);
  return json == null ? null : { status: Number(m[1]), json };
}
function requestBody(q) {
  const raw = q.rawQuestion || "";
  const m = raw.match(/Request\s+Body\s*:?/i);
  if (!m) return null;
  const at = raw.slice(m.index).search(/[{[]/);
  return at < 0 ? null : parseJsonAt(raw, m.index + at);
}
const rules = q => ((q.rawQuestion || "").match(/Business\s+Rules([\s\S]*?)(?:Expected\s+Response|$)/i)?.[1] || "");
function allowedValues(q, name) {
  const r = rules(q).split("\n").find(l => new RegExp(`\\b${name}\\b`, "i").test(l) && /(?:values?|accept)\s*:?/i.test(l));
  const t = r?.match(/values?\s*:?\s*([^.]+?)(?:\.|\s+Return\b|$)/i)?.[1];
  if (!t) return null;
  const vals = t.split(/\s*(?:,|\bor\b|\|)\s*/i).map(v => v.replace(/["'`]/g, "").trim()).filter(v => /^[A-Za-z][\w-]*$/.test(v));
  return vals.length ? vals : null;
}

// Turn an example message ("Class SE1704 is closed ...") into a JS template
// literal using variables that hold the same kind of data at runtime.
//   binds.docs:   { "<collection>" | "<collection>.<array>": "<js expr of that doc>" }
//   binds.ids:    { "<collection>": "<js expr of that id>" }   matched by ObjectId prefix
//   binds.input:  "<js expr>" for user input words (quoted text, value after "Invalid x:")
function template(message, data, binds) {
  if (!message) return null;
  let msg = message;
  const slots = [];
  const put = expr => { slots.push(expr); return `\u0000${slots.length - 1}\u0000`; };
  // "Invalid name: whatever" -> input value of that name
  msg = msg.replace(/^(Invalid\s+(\w+)\s*:\s*)(.+)$/i, (all, head, name, rest) =>
    binds.named && binds.named[name] ? head + put(binds.named[name]) : all);
  // quoted user input
  if (binds.input) msg = msg.replace(/"[^"]*"/g, () => `"${put(binds.input)}"`);
  // ObjectId-looking tokens
  msg = msg.replace(/\b[0-9a-f]{20,26}\b/gi, tok => {
    const pre = tok.slice(0, 4).toLowerCase();
    const hit = Object.entries(binds.ids || {}).find(([col]) => data.cols[col]?.idPrefix === pre);
    const expr = hit ? hit[1] : Object.values(binds.ids || {})[0];
    return expr ? put(expr) : tok;
  });
  // values found in the data
  for (const v of data.values) {
    const docExpr = binds.docs?.[v.key];
    if (!docExpr) continue;
    const esc = v.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    msg = msg.replace(new RegExp(`(?<![\\w\\u0000])${esc}(?![\\w])`, "g"), () => put(`${docExpr}.${v.field}`));
  }
  if (!slots.length) return js(message);
  const body = msg.replace(/[`\\]/g, m => "\\" + m).replace(/\$\{/g, "\\${")
    .replace(/\u0000(\d+)\u0000/g, (all, i) => "${" + slots[Number(i)] + "}");
  return "`" + body + "`";
}
const ret = (status, expr) => `        return res.status(${status}).json({ error: ${expr} });`;
function guard(cond, status, expr, indent = "      ") {
  return [`${indent}if (${cond}) {`, ret(status, expr).replace(/^ {8}/, indent + "  "), `${indent}}`];
}

// Resolve one output key of an item built from document `doc` of collection `col`.
// Returns a JS expression or null.
function resolveKey(key, ctx) {
  const { doc, col, data, extra = {} } = ctx;
  if (extra[key]) return extra[key];
  if (key === "id" || key === "_id" || lc(key) === lc(camel(col.name) + "Id")) return `${doc}._id.toString()`;
  if (col.fields.includes(key) && !col.refs[key]) return `${doc}.${key}`;
  // <status>Count from an embedded array that has a status field
  const cm = key.match(/^(\w+?)Count$/);
  if (cm) {
    for (const [arr, info] of Object.entries(col.arrays)) {
      const st = info.statuses.find(s => lc(s) === lc(cm[1]));
      if (st) return `countByStatus(${doc}.${arr}, ${js(st)})`;
    }
  }
  // <ref><Field> from a populated reference (subjectName -> subjectId.name)
  for (const [refField, refBase] of Object.entries(col.refs)) {
    if (key.startsWith(refBase) && key.length > refBase.length) {
      const f = key.slice(refBase.length); const f1 = f.charAt(0).toLowerCase() + f.slice(1);
      const target = colByModel(data, refBase);
      if (target && target.fields.includes(f1)) return `${doc}.${refField}?.${f1}`;
    }
  }
  return null;
}
// computed keys described in the rules: rate formula, warning flag, sums
function computedKeys(q) {
  const r = rules(q);
  const out = {};
  const rate = r.match(/(\w+)\s*(?:\(%\))?\s*:\s*(\w+)\s*\/\s*\(\s*(\w+)\s*\+\s*(\w+)\s*\)\s*\*\s*100(.*)/i);
  if (rate) {
    const [, k, a, b, c, tail] = rate;
    const dec = Number(tail.match(/(\d+)\s*decimal/i)?.[1] ?? NaN);
    const f = Number.isFinite(dec) ? 10 ** dec : null;
    const raw = `(${a} / (${b} + ${c})) * 100`;
    out[k] = `(${b} + ${c}) === 0 ? 0 : ${f ? `Math.round(${raw} * ${f}) / ${f}` : raw}`;
  }
  const rate2 = !rate && r.match(/(\w+)\s*(?:\(%\))?\s*:\s*\(\s*(\w+)\s*\/\s*(\w+)\s*\)\s*\*\s*100(.*)/i);
  if (rate2) {
    const [, k, a, b, tail] = rate2;
    const dec = Number(tail.match(/(\d+)\s*decimal/i)?.[1] ?? NaN);
    const f = Number.isFinite(dec) ? 10 ** dec : null;
    const raw = `(${a} / ${b}) * 100`;
    out[k] = `${b} === 0 ? 0 : ${f ? `Math.round(${raw} * ${f}) / ${f}` : raw}`;
  }
  for (const m of r.matchAll(/(\w+)\s*:\s*true\s+if\s+(\w+)\s*(<=|>=|<|>|===?)\s*(\d+(?:\.\d+)?)\s*%?/gi)) out[m[1]] = `${m[2]} ${m[3]} ${m[4]}`;
  return out;
}
// Build `const` lines + object literal for one output item.
function buildItem(keys, ctx, q, indent) {
  const comp = computedKeys(q);
  const pre = [], props = [];
  for (const key of keys) {
    if (comp[key]) { pre.push(`${indent}const ${key} = ${comp[key]};`); props.push(key); continue; }
    const expr = resolveKey(key, ctx);
    if (!expr) return null;
    if (/^countByStatus/.test(expr) || Object.values(comp).some(e => new RegExp(`\\b${key}\\b`).test(e))) {
      pre.unshift(`${indent}const ${key} = ${expr};`); props.push(key);
    } else props.push(`${key}: ${expr}`);
  }
  return { pre, props };
}
function objectLiteral(props, indent) {
  return `{\n${props.map(p => `${indent}  ${p},`).join("\n")}\n${indent}}`;
}

// ─── G1: GET /coll?query filters ───
function queryListFilter(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 1 || !contract.query.length) return null;
  const col = data.cols[p[0]];
  const sample = successSample(q);
  if (!col || !sample || !Array.isArray(sample.json) || !sample.json[0]) return null;
  const keys = Object.keys(sample.json[0]);
  const errs = errors(q);
  const r = rules(q);
  const d = "doc";
  const lines = [];
  const handler = `get${col.model}s`;

  const min = contract.query.find(x => /^min/i.test(x));
  const max = contract.query.find(x => /^max/i.test(x));
  const range = min && max && min.slice(3).toLowerCase() === max.slice(3).toLowerCase()
    ? col.fields.find(f => lc(f) === lc(min.slice(3))) : null;
  if (contract.query.length > 2) return null;

  if (range) {
    const positive = /positive|>=\s*1/i.test(r);
    const eReq = pickError(errs, 400, /required|missing|non-?numeric/i) || errs[0];
    // each check gets its own message: never reuse one already picked
    const rest = errs.filter(e => e !== eReq);
    const eOrder = pickError(rest, 400, /less than|greater than|must not exceed/i);
    const ePos = pickError(rest.filter(e => e !== eOrder), 400, /positive|zero|negative/i);
    const tmpl = e => template(e?.message, data, { named: { [min]: min, [max]: max } }) || js("Invalid query");
    lines.push(`      const { ${min}, ${max} } = req.query;`,
      `      const isInteger = (value) => /^-?\\d+$/.test(String(value ?? "").trim());`, "",
      ...guard(`!isInteger(${min}) || !isInteger(${max})`, 400, tmpl(eReq)), "",
      `      const minValue = Number(${min});`, `      const maxValue = Number(${max});`, "");
    if (positive && ePos && ePos !== eReq) lines.push(...guard(`minValue < 1 || maxValue < 1`, 400, tmpl(ePos)), "");
    else if (/non-?negative/i.test(r)) lines.push(...guard(`minValue < 0 || maxValue < 0`, 400, tmpl(eReq)), "");
    if (eOrder) lines.push(...guard(`minValue > maxValue`, 400, tmpl(eOrder)), "");
    const item = buildItem(keys, { doc: d, col, data }, q, "          ");
    if (!item) return null;
    lines.push(`      const docs = await db.${col.model}.find({ ${range}: { $gte: minValue, $lte: maxValue } }).lean();`, "",
      `      const result = docs.map((${d}) => {`, ...item.pre, `        return ${objectLiteral(item.props, "        ")};`, "      });", "",
      `      return res.status(${sample.status}).json(result);`);
    return solution(q, contract, camel(col.name).toLowerCase(), handler, lines, "fa-query-range", COUNT_HELPER);
  }

  if (min && contract.query.length === 1) {
    // minEnrolled -> count of embedded entries whose status is "enrolled"
    const word = min.slice(3);
    let arr = null, status = null;
    const ruleStatus = r.match(/status\s*=\s*["'](\w+)["']/i)?.[1];
    for (const [a, info] of Object.entries(col.arrays)) {
      const st = info.statuses.find(s => lc(s) === lc(ruleStatus)) || info.statuses.find(s => lc(s).startsWith(lc(word)));
      if (st) { arr = a; status = st; break; }
    }
    if (!arr) return null;
    const countKey = keys.find(k => /Count$/.test(k) && lc(k).startsWith(lc(status).slice(0, 4))) || `${status}Count`;
    const nonNeg = !/positive/i.test(r) || /non-?negative/i.test(r);
    const eBad = pickError(errs, 400, new RegExp(min, "i")) || errs[0];
    const msg = template(eBad?.message || `Invalid ${min}: x`, data, { named: { [min]: min } });
    const item = buildItem(keys, { doc: d, col, data, extra: { [countKey]: `countByStatus(${d}.${arr}, ${js(status)})` } }, q, "          ");
    if (!item) return null;
    lines.push(`      const { ${min} } = req.query;`, "",
      ...guard(`${min} === undefined || !/^\\d+$/.test(String(${min}).trim())${nonNeg ? "" : ` || Number(${min}) < 1`}`, 400, msg), "",
      `      const minimum = Number(${min});`,
      `      const docs = await db.${col.model}.find().lean();`, "",
      `      const result = docs`,
      `        .filter((${d}) => countByStatus(${d}.${arr}, ${js(status)}) >= minimum)`,
      `        .map((${d}) => {`, ...item.pre, `          return ${objectLiteral(item.props, "          ")};`, "        });", "",
      `      return res.status(${sample.status}).json(result);`);
    return solution(q, contract, camel(col.name).toLowerCase(), handler, lines, "fa-query-min-count", COUNT_HELPER);
  }
  return null;
}

// common: validate :pid, load parent, 404
function parentPrelude(q, data, parent, pid, errs, { lean = true } = {}) {
  const v = docVar(parent.name);
  const invalid = pickError(errs, 400, new RegExp(`Invalid\\s+${pid}`, "i")) || pickError(errs, 400, /Invalid\s+(?:ObjectId|id)\b/i);
  const notFound = pickError(errs, 404, new RegExp(`${parent.model}|not found`, "i"));
  const binds = { named: { [pid]: pid, ObjectId: pid, id: pid }, ids: { [parent.name]: pid } };
  return {
    v,
    lines: [
      ...guard(`!mongoose.Types.ObjectId.isValid(${pid})`, 400, template(invalid?.message || `Invalid ${pid}: x`, data, binds)), "",
      `      const ${v} = await db.${parent.model}.findById(${pid})${lean ? ".lean()" : ""};`,
      ...guard(`!${v}`, 404, template(notFound?.message || `${parent.model} with id = 000000000000000000000000 not found`, data, binds)),
    ],
  };
}
// child collection that references parent and holds an embedded array with status
function childOf(data, parent) {
  for (const c of Object.values(data.cols)) {
    const fk = Object.entries(c.refs).find(([, base]) => lc(pascal(base)) === lc(parent.model));
    if (fk && c !== parent) return { child: c, fk: fk[0] };
  }
  return null;
}

// ─── G2: GET /parent/:pid/<suffix> summary of children ───
function childSummary(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^:\w+$/.test(p[1]) || p[2].startsWith(":")) return null;
  const parent = data.cols[p[0]];
  if (!parent) return null;
  const link = childOf(data, parent);
  const sample = successSample(q);
  if (!link || !sample) return null;
  const { child, fk } = link;
  const pid = p[1].slice(1);
  const errs = errors(q);
  const pre = parentPrelude(q, data, parent, pid, errs);
  const c = docVar(child.name);
  const lines = [`      const { ${pid} } = req.params;`, "", ...pre.lines, "",
    `      const ${c}List = await db.${child.model}.find({ ${fk}: ${pid} }).lean();`, ""];

  let itemKeys, wrap = null;
  if (Array.isArray(sample.json)) itemKeys = Object.keys(sample.json[0] || {});
  else {
    const arrKey = Object.keys(sample.json).find(k => Array.isArray(sample.json[k]));
    if (!arrKey) return null;
    itemKeys = Object.keys(sample.json[arrKey][0] || {});
    wrap = { arrKey, keys: Object.keys(sample.json) };
  }
  const item = buildItem(itemKeys, { doc: c, col: child, data }, q, "        ");
  if (!item || !itemKeys.length) return null;
  lines.push(`      const items = ${c}List.map((${c}) => {`, ...item.pre, `        return ${objectLiteral(item.props, "        ")};`, "      });", "");
  if (!wrap) lines.push(`      return res.status(${sample.status}).json(items);`);
  else {
    const props = [];
    for (const k of wrap.keys) {
      if (k === wrap.arrKey) { props.push(`${k}: items`); continue; }
      const e = resolveKey(k, { doc: pre.v, col: parent, data });
      if (!e) return null;
      props.push(`${k}: ${e}`);
    }
    lines.push(`      return res.status(${sample.status}).json(${objectLiteral(props, "      ")});`);
  }
  const handler = `get${cap(p[2].replace(/-(\w)/g, (m, x) => x.toUpperCase()))}`;
  return solution(q, contract, camel(parent.name).toLowerCase(), handler, lines, "fa-child-summary", COUNT_HELPER);
}

// ─── G3: PATCH /parent/:pid/<array>/:cid  { status } ───
function entryStatusPatch(q, contract, data) {
  const p = parts(contract.endpoint);
  if (!["PATCH", "PUT"].includes(contract.method) || p.length !== 4 || !/^:\w+$/.test(p[1]) || !/^:\w+$/.test(p[3])) return null;
  const parent = data.cols[p[0]];
  const arr = parent?.arrays[p[2]];
  if (!arr || !arr.fields.includes("status")) return null;
  const pid = p[1].slice(1), cid = p[3].slice(1);
  const refField = Object.keys(arr.refs).find(f => lc(f) === lc(cid)) || Object.keys(arr.refs)[0];
  const target = colByModel(data, arr.refs[refField]);
  const sample = successSample(q);
  if (!refField || !target || !sample) return null;
  const errs = errors(q);
  const r = rules(q);
  const allowed = allowedValues(q, "status") || arr.statuses;
  const v = docVar(parent.name), t = docVar(target.name);
  const ids = { [parent.name]: pid, [target.name]: cid };
  const docs = { [parent.name]: v, [`${parent.name}.${p[2]}`]: "entry", [target.name]: t };
  const T = (re, status, fb) => template(pickError(errs, status, re)?.message || fb, data, { named: { [pid]: pid, [cid]: cid, status: "status" }, ids, docs });

  const lines = [`      const { ${pid}, ${cid} } = req.params;`, `      const { status } = req.body;`, "",
    ...guard(`!mongoose.Types.ObjectId.isValid(${pid})`, 400, T(new RegExp(`Invalid\\s+${pid}`, "i"), 400, `Invalid ${pid}: x`)),
    ...guard(`!mongoose.Types.ObjectId.isValid(${cid})`, 400, T(new RegExp(`Invalid\\s+${cid}`, "i"), 400, `Invalid ${cid}: x`)), "",
    `      const ${v} = await db.${parent.model}.findById(${pid});`,
    ...guard(`!${v}`, 404, T(new RegExp(`${parent.model}\\s+with\\s+id|${parent.model}.*not found`, "i"), 404, `${parent.model} not found`)), "",
    `      const entry = ${v}.${p[2]}.find((item) => item.${refField}.toString() === ${cid});`,
    ...guard(`!entry`, 404, T(/no\s+\w+\s+record|not\s+enrolled|has\s+no/i, 404, "Entry not found")), "",
    ...guard(`!${js(allowed)}.includes(status)`, 400, T(/Invalid\s+status/i, 400, "Invalid status: x")), "",
  ];
  const closedVal = (parent.statuses.find(s => /closed|inactive|locked/i.test(s)));
  if (closedVal && new RegExp(closedVal, "i").test(r)) lines.push(...guard(`${v}.status === ${js(closedVal)}`, 400, T(/closed|cannot be modified|inactive/i, 400, "Closed")), "");
  lines.push(`      const ${t} = await db.${target.model}.findById(${cid}).lean();`);
  if (/equals|already|same|change/i.test(r)) lines.push(...guard(`entry.status === status`, 400, T(/already/i, 400, "No change")), "");
  lines.push(`      entry.status = status;`, `      await ${v}.save();`, "");
  const props = [];
  for (const k of Object.keys(sample.json)) {
    if (lc(k) === lc(camel(parent.name) + "Id")) props.push(`${k}: ${v}._id.toString()`);
    else if (lc(k) === lc(cid)) props.push(`${k}: ${cid}`);
    else if (arr.fields.includes(k)) props.push(`${k}: entry.${k}`);
    else if (target.fields.includes(k)) props.push(`${k}: ${t}?.${k}`);
    else return null;
  }
  lines.push(`      return res.status(${sample.status}).json(${objectLiteral(props, "      ")});`);
  return solution(q, contract, camel(parent.name).toLowerCase(), `update${pascal(p[2])}Status`, lines, "fa-entry-status-patch");
}

// ─── G4: POST /parent/:pid/<array>  { xIds: [] } ───
function bulkAddToArray(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || p.length !== 3 || !/^:\w+$/.test(p[1])) return null;
  const parent = data.cols[p[0]];
  const arr = parent?.arrays[p[2]];
  const body = requestBody(q);
  const sample = successSample(q);
  if (!arr || !body || !sample || Array.isArray(sample.json)) return null;
  const listKey = Object.keys(body).find(k => Array.isArray(body[k]) && /Ids$/.test(k));
  if (!listKey) return null;
  const refField = Object.keys(arr.refs).find(f => lc(f) === lc(listKey.replace(/s$/, ""))) || Object.keys(arr.refs)[0];
  const target = colByModel(data, arr.refs[refField]);
  if (!refField || !target) return null;
  const pid = p[1].slice(1);
  const errs = errors(q);
  const r = rules(q);
  const v = docVar(parent.name), t = docVar(target.name);
  const idVar = refField;
  const keys = Object.keys(sample.json);
  // status of new entries: the status named in a "new<Status>Count" key, else first status
  const countKey = keys.find(k => /Count$/.test(k) && arr.statuses.some(s => lc(k).includes(lc(s))));
  const newStatus = arr.statuses.find(s => countKey && lc(countKey).includes(lc(s))) || arr.statuses[0];
  const docs = { [parent.name]: v, [`${parent.name}.${p[2]}`]: "existing", [target.name]: t };
  const T = (re, status, fb, extraIds = {}) => template(pickError(errs, status, re)?.message || fb, data,
    { named: { [pid]: pid, [idVar]: idVar }, ids: { [parent.name]: pid, ...extraIds }, docs });

  const lines = [`      const { ${pid} } = req.params;`, `      const { ${listKey} } = req.body;`, "",
    ...guard(`!mongoose.Types.ObjectId.isValid(${pid})`, 400, T(new RegExp(`Invalid\\s+${pid}`, "i"), 400, `Invalid ${pid}: x`)), "",
    `      const ${v} = await db.${parent.model}.findById(${pid});`,
    ...guard(`!${v}`, 404, T(/not found/i, 404, `${parent.model} not found`)), ""];
  const closedVal = parent.statuses.find(s => /closed|inactive|locked/i.test(s));
  if (closedVal && new RegExp(closedVal, "i").test(r)) lines.push(...guard(`${v}.status === ${js(closedVal)}`, 400, T(/closed|cannot accept/i, 400, "Closed")), "");
  lines.push(...guard(`!Array.isArray(${listKey}) || ${listKey}.length === 0`, 400, T(new RegExp(`${listKey}|required|empty`, "i"), 400, `${listKey} is required`)), "",
    `      // validate everything first, write nothing until all ids pass`,
    `      for (const ${idVar} of ${listKey}) {`,
    ...guard(`!mongoose.Types.ObjectId.isValid(${idVar})`, 400, T(new RegExp(`Invalid\\s+${idVar}`, "i"), 400, `Invalid ${idVar}: x`), "        "),
    "      }", "",
    `      const ${t}List = await db.${target.model}.find({ _id: { $in: ${listKey} } }).lean();`,
    `      for (const ${idVar} of ${listKey}) {`,
    ...guard(`!${t}List.some((item) => item._id.toString() === ${idVar})`, 400, T(/does not exist|not exist/i, 400, "Not exist", { [target.name]: idVar }), "        "),
    "      }", "",
    `      for (const ${idVar} of ${listKey}) {`,
    `        const existing = ${v}.${p[2]}.find((item) => item.${refField}.toString() === ${idVar});`,
    `        if (existing) {`,
    `          const ${t} = ${t}List.find((item) => item._id.toString() === ${idVar});`);
  const dup = errs.filter(e => e.status === 409);
  const byStatus = arr.statuses.map(s => [s, dup.find(e => new RegExp(`\\b${s}\\b`, "i").test(e.message))]).filter(([, e]) => e);
  if (byStatus.length) {
    const tm = template(byStatus[0][1].message, data, { ids: { [parent.name]: pid, [target.name]: idVar }, docs });
    lines.push(`          return res.status(409).json({ error: ${tm} });`);
  } else lines.push(`          return res.status(409).json({ error: ${js(dup[0]?.message || "Duplicate")} });`);
  lines.push("        }", "      }", "",
    `      ${listKey}.forEach((${idVar}) => ${v}.${p[2]}.push({ ${refField}: ${idVar}, status: ${js(newStatus)} }));`,
    `      await ${v}.save();`, "");
  const props = [];
  for (const k of keys) {
    const val = sample.json[k];
    if (typeof val === "string") props.push(`${k}: ${js(val)}`);
    else if (Array.isArray(val)) {
      const ik = Object.keys(val[0] || {});
      if (!ik.every(x => target.fields.includes(x))) return null;
      props.push(`${k}: ${listKey}.map((id) => ${t}List.find((item) => item._id.toString() === id)).map((${t}) => ({ ${ik.map(x => `${x}: ${t}.${x}`).join(", ")} }))`);
    } else if (k === countKey) props.push(`${k}: ${v}.${p[2]}.filter((item) => item.status === ${js(newStatus)}).length`);
    else if (/total|added|count/i.test(k)) props.push(`${k}: ${listKey}.length`);
    else return null;
  }
  lines.push(`      return res.status(${sample.status}).json(${objectLiteral(props, "      ")});`);
  return solution(q, contract, camel(parent.name).toLowerCase(), `add${pascal(p[2])}s`, lines, "fa-bulk-add-array");
}

// ─── G5: PATCH /parent/:pid/<children>/status  { childIds, status } ───
function bulkChildStatus(q, contract, data) {
  const p = parts(contract.endpoint);
  if (!["PATCH", "PUT"].includes(contract.method) || p.length !== 4 || !/^:\w+$/.test(p[1]) || p[3] !== "status") return null;
  const parent = data.cols[p[0]], child = data.cols[p[2]];
  const body = requestBody(q);
  const sample = successSample(q);
  if (!parent || !child || !body || !sample) return null;
  const fk = Object.entries(child.refs).find(([, b]) => lc(pascal(b)) === lc(parent.model))?.[0];
  const listKey = Object.keys(body).find(k => Array.isArray(body[k]));
  if (!fk || !listKey) return null;
  const pid = p[1].slice(1);
  const idVar = listKey.replace(/s$/, "");
  const errs = errors(q);
  const r = rules(q);
  const allowed = allowedValues(q, "status") || child.statuses;
  const v = docVar(parent.name), c = docVar(child.name);
  const docs = { [parent.name]: v, [child.name]: c };
  const T = (re, status, fb, ids = {}) => template(pickError(errs, status, re)?.message || fb, data,
    { named: { [pid]: pid, [idVar]: idVar, status: "status" }, ids: { [parent.name]: pid, ...ids }, docs });

  const pre = parentPrelude(q, data, parent, pid, errs);
  const lines = [`      const { ${pid} } = req.params;`, `      const { ${listKey}, status } = req.body;`, "", ...pre.lines, "",
    ...guard(`!Array.isArray(${listKey}) || ${listKey}.length === 0`, 400, T(new RegExp(`${listKey}|required|empty`, "i"), 400, `${listKey} is required`)),
    ...guard(`!${js(allowed)}.includes(status)`, 400, T(/Invalid\s+status/i, 400, "Invalid status: x")), ""];
  const inactive = parent.statuses.find(s => /inactive|closed|locked/i.test(s));
  if (inactive && new RegExp(inactive).test(r)) lines.push(...guard(`${v}.status === ${js(inactive)}`, 400, T(new RegExp(inactive), 400, "Inactive")), "");
  lines.push(`      for (const ${idVar} of ${listKey}) {`,
    ...guard(`!mongoose.Types.ObjectId.isValid(${idVar})`, 400, T(new RegExp(`Invalid\\s+${idVar}`, "i"), 400, `Invalid ${idVar}: x`), "        "),
    "      }", "",
    `      const ${c}List = await db.${child.model}.find({ _id: { $in: ${listKey} } }).lean();`,
    `      for (const ${idVar} of ${listKey}) {`,
    `        const ${c} = ${c}List.find((item) => item._id.toString() === ${idVar});`,
    ...guard(`!${c}`, 400, T(/not found/i, 400, "Not found", { [child.name]: idVar }), "        "),
    ...guard(`${c}.${fk}.toString() !== ${pid}`, 400, T(/not belong|different/i, 400, "Does not belong", { [child.name]: idVar }), "        "),
    "      }", "",
    `      const changed = ${c}List.filter((item) => item.status !== status);`,
    `      await db.${child.model}.updateMany({ _id: { $in: changed.map((item) => item._id) } }, { $set: { status } });`, "");
  const props = [];
  for (const k of Object.keys(sample.json)) {
    const val = sample.json[k];
    if (typeof val === "string") props.push(`${k}: ${js(val)}`);
    else if (/^updated\w*Count$/i.test(k)) props.push(`${k}: changed.length`);
    else if (/^skipped\w*Count$/i.test(k)) props.push(`${k}: ${c}List.length - changed.length`);
    else if (Array.isArray(val)) {
      const ik = Object.keys(val[0] || {});
      const parts2 = ik.map(x => /^previous/i.test(x) ? `${x}: item.status` : /^new/i.test(x) ? `${x}: status` : child.fields.includes(x) ? `${x}: item.${x}` : x === "id" ? `id: item._id.toString()` : null);
      if (parts2.includes(null)) return null;
      props.push(`${k}: changed.map((item) => ({ ${parts2.join(", ")} }))`);
    } else return null;
  }
  lines.push(`      return res.status(${sample.status}).json(${objectLiteral(props, "      ")});`);
  return solution(q, contract, camel(parent.name).toLowerCase(), `update${child.model}Status`, lines, "fa-bulk-child-status");
}

// ─── G6: GET /coll/<suffix>?param  grouped summary ───
function groupByQuery(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 2 || p[1].startsWith(":") || contract.query.length !== 1) return null;
  const col = data.cols[p[0]];
  const sample = successSample(q);
  if (!col || !sample || Array.isArray(sample.json)) return null;
  const param = contract.query[0];
  const field = col.fields.find(f => lc(f) === lc(param)) || col.fields.find(f => lc(f).startsWith(lc(param)));
  const arrKey = Object.keys(sample.json).find(k => Array.isArray(sample.json[k]));
  if (!field || !arrKey) return null;
  const errs = errors(q);
  const d = "doc";
  const refs = Object.entries(col.refs).filter(([, b]) => colByModel(sampleColsShim(data), b));
  const itemKeys = Object.keys(sample.json[arrKey][0] || {});
  const item = buildItem(itemKeys, { doc: d, col, data }, q, "        ");
  if (!item) return null;
  const T = (re, status, fb) => template(pickError(errs, status, re)?.message || fb, data, { input: "value", named: { [param]: "value" } });
  const lines = [`      const value = String(req.query.${param} ?? "").trim();`, "",
    ...guard(`!value`, 400, T(new RegExp(`${param}|required`, "i"), 400, `Query param ${param} is required`)), "",
    `      const escaped = value.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&");`,
    `      const docs = await db.${col.model}.find({ ${field}: { $regex: \`^\\\\s*\${escaped}\\\\s*$\`, $options: "i" } })`,
    ...refs.map(([f]) => `        .populate("${f}")`), `        .lean();`, "",
    ...guard(`docs.length === 0`, 404, T(/not found|no /i, 404, "Not found")), "",
    `      const items = docs.map((${d}) => {`, ...item.pre, `        return ${objectLiteral(item.props, "        ")};`, "      });", ""];
  const r = rules(q);
  const props = [];
  for (const k of Object.keys(sample.json)) {
    if (k === arrKey) { props.push(`${k}: items`); continue; }
    if (k === field) { props.push(`${k}: docs[0].${field}`); continue; }
    const sum = r.match(new RegExp(`${k}\\s*\\(\\s*sum of (\\w+)`, "i"))?.[1];
    if (sum && itemKeys.includes(sum)) { props.push(`${k}: items.reduce((total, item) => total + (item.${sum} || 0), 0)`); continue; }
    if (/^total/i.test(k)) { props.push(`${k}: items.length`); continue; }
    return null;
  }
  lines.push(`      return res.status(${sample.status}).json(${objectLiteral(props, "      ")});`);
  const handler = `get${cap(p[1].replace(/-(\w)/g, (m, x) => x.toUpperCase()))}`;
  return solution(q, contract, camel(col.name).toLowerCase(), handler, lines, "fa-group-by-query", COUNT_HELPER);
}
const sampleColsShim = data => data;

// ═══ SU26-style papers: "URL: .../api/movie/..." + Postman figures ═══
// Error bodies look like { "error": { "status": 404, "message": "..." } }.

// every example body that contains "error" (flat string or nested object)
function errorBodies(q) {
  const raw = q.rawQuestion || "";
  const out = [];
  for (const m of raw.matchAll(/\{\s*"error"\s*:/g)) {
    const body = parseJsonAt(raw, m.index);
    if (!body) continue;
    if (typeof body.error === "string") out.push({ status: null, message: body.error, nested: false });
    else if (body.error && typeof body.error === "object") out.push({ status: body.error.status, message: body.error.message, nested: true });
  }
  return out;
}
// JS for `return res.status(N).json(<error body in the paper's shape>)`
function errReturn(e, status, msgExpr, indent = "        ") {
  const s = e?.status || status;
  return e?.nested
    ? `${indent}return res.status(${s}).json({ error: { status: ${s}, message: ${msgExpr} } });`
    : `${indent}return res.status(${s}).json({ error: ${msgExpr} });`;
}
// collection for an endpoint segment: "movie" -> "movies"
const colForSegment = (data, seg) => Object.values(data.cols).find(c => lc(singular(c.name)) === lc(singular(seg)))
  || (lc(seg).length >= 3 ? Object.values(data.cols).find(c => c.fields.some(f => lc(f) === lc(seg) + "name")) : null);
// reference fields of a collection, single ObjectId or array of ObjectIds
// short names (depId, empId, managerId): find the collection by name prefix, then by ObjectId prefix
function colByIdValue(data, value, key) {
  const base = lc(String(key || "").replace(/Id$/, ""));
  if (base.length >= 3) {
    const byPrefix = Object.values(data.cols).filter(c => lc(c.name).startsWith(base) || c.fields.some(f => lc(f) === base + "name"));
    if (byPrefix.length === 1) return byPrefix[0];
  }
  const id = oid(value);
  if (!id) return null;
  const hits = Object.values(data.cols).filter(c => c.docs.some(d => oid(d._id) === id));
  return hits.length === 1 ? hits[0] : null;
}
function refFields(data, col) {
  const first = col.docs[0] || {};
  const out = [];
  for (const [k, v] of Object.entries(first)) {
    if (k === "_id") continue;
    const many = Array.isArray(v) && v.length && oid(v[0]);
    if (!oid(v) && !many) continue;
    const target = colForSegment(data, k.replace(/Id$/, "")) || colForSegment(data, k) || colByIdValue(data, many ? v[0] : v, k);
    if (!target) continue;
    // field shown instead of the id: first text field of the target (name, fullname, title...)
    const display = target.fields.find(f => typeof (target.docs[0] || {})[f] === "string");
    out.push({ field: k, many: Boolean(many), target, display });
  }
  return out;
}
// "Display correct information of fields: director and producer" -> show names instead of ids
function listWithRefs(data, col, docVarName) {
  const refs = refFields(data, col);
  const hidden = new Set(["createdAt", "updatedAt", "__v"]);
  const populate = refs.map(r => `        .populate("${r.field}", "${r.display}")`);
  const props = ["_id"].concat(col.fields.filter(f => !hidden.has(f))).map(f => {
    const r = refs.find(x => x.field === f);
    if (!r) return `${f}: ${docVarName}.${f}`;
    return r.many
      ? `${f}: (${docVarName}.${f} || []).map((item) => item?.${r.display})`
      : `${f}: ${docVarName}.${f}?.${r.display}`;
  });
  return { populate, props };
}

// SU-1: POST /x/create with required + enum checks, messages copied from the paper
function suCreate(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || !p.length || p.some(x => x.startsWith(":"))) return null;
  if (p.length === 2 && !/^(create|add|new)$/i.test(p[1])) return null;
  const col = colForSegment(data, p[0]);
  if (!col) return null;
  const raw = q.rawQuestion || "";
  const errs = errorBodies(q);
  const v = docVar(col.name);
  const lines = [`      const body = req.body || {};`, `      const errors = [];`, ""];
  let prefix = null, status = 500, nested = true;
  // required: "title: The movie title is required"
  const required = [];
  for (const e of errs) {
    const m = e.message?.match(/^(.*?validation failed:\s*)(\w+):\s*([^,]+?is required)\s*$/i);
    if (m && col.fields.includes(m[2])) { prefix = m[1]; required.push({ field: m[2], text: m[3] }); status = e.status || status; nested = e.nested; }
  }
  // enum: "genres only accept values including: "Action, Drama, Comedy, Cartoon""
  let enumRule = null;
  const em = raw.match(/(\w+)\s+only\s+accepts?\s+values?\s*(?:including)?\s*:?\s*"([^"]+)"/i);
  if (em) {
    const field = col.fields.find(f => lc(f) === lc(em[1]));
    const values = em[2].split(/\s*,\s*|\s+or\s+/).map(x => x.trim()).filter(Boolean);
    const ex = errs.find(e => /is not supported|not supported|invalid/i.test(e.message || ""));
    const tm = ex?.message.match(/(?:validation failed:\s*)?(\w+)\.\d+:\s*.+?\s+(is not supported|is invalid|not supported)/i);
    if (field && values.length) {
      enumRule = { field, values, tail: tm ? tm[2] : "is not supported", many: Array.isArray((col.docs[0] || {})[field]) };
      if (ex) { prefix = prefix || ex.message.match(/^(.*?validation failed:\s*)/i)?.[1]; status = ex.status || status; nested = ex.nested; }
    }
  }
  if (!required.length && !enumRule) return null;
  // mongoose reports errors in schema field order, joined by ", "
  for (const f of col.fields) {
    const r = required.find(x => x.field === f);
    if (r) lines.push(`      if (body.${f} === undefined || body.${f} === null || body.${f} === "") errors.push(${js(`${f}: ${r.text}`)});`);
    if (enumRule && enumRule.field === f) {
      lines.push(`      const allowed${cap(f)} = ${js(enumRule.values)};`);
      lines.push(enumRule.many
        ? `      (Array.isArray(body.${f}) ? body.${f} : []).forEach((value, index) => {\n        if (!allowed${cap(f)}.includes(value)) errors.push(\`${f}.\${index}: \${value} ${enumRule.tail}\`);\n      });`
        : `      if (body.${f} !== undefined && !allowed${cap(f)}.includes(body.${f})) errors.push(\`${f}: \${body.${f}} ${enumRule.tail}\`);`);
    }
  }
  const msg = `${js(prefix || `${singular(col.name)} validation failed: `)} + errors.join(", ")`;
  lines.push("", `      if (errors.length) {`, errReturn({ status, nested }, status, msg), "      }", "",
    `      const ${v} = new db.${col.model}(body);`, `      await ${v}.save();`, "",
    `      return res.status(201).json(${v});`);
  return solution(q, contract, camel(col.name).toLowerCase(), `create${col.model}`, lines, "fa-su-create");
}

// SU-2: GET /x/list -> all docs, references shown by name
function suList(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length < 1 || p.length > 2 || contract.params.length || contract.query.length) return null;
  if (p.length === 2 && !/^(list|all|get-all)$/i.test(p[1])) return null;
  const col = colForSegment(data, p[0]);
  if (!col || !refFields(data, col).length) return null;
  const v = docVar(col.name);
  const l = listWithRefs(data, col, v);
  const lines = [`      const ${v}List = await db.${col.model}.find()`, ...l.populate, `        .lean();`, "",
    `      const result = ${v}List.map((${v}) => (${objectLiteral(l.props, "      ")}));`, "",
    `      return res.status(200).json(result);`];
  return solution(q, contract, camel(col.name).toLowerCase(), `list${col.model}s`, lines, "fa-su-list");
}

// SU-3: GET /x/by-<ref>/:refId -> docs whose <ref> field (single or array) contains refId
function suByRef(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^by-/i.test(p[1]) || !/^:\w+$/.test(p[2])) return null;
  const col = colForSegment(data, p[0]);
  if (!col) return null;
  const refName = p[1].slice(3);
  const ref = refFields(data, col).find(r => lc(singular(r.field)) === lc(singular(refName)) || r.target === colForSegment(data, refName));
  if (!ref) return null;
  const id = p[2].slice(1);
  const e = errorBodies(q).find(x => x.status === 404 || /not exist|not found/i.test(x.message || ""));
  const v = docVar(col.name), t = docVar(ref.target.name);
  const notFound = js(e?.message || `${ref.target.model} not found`);
  const l = listWithRefs(data, col, v);
  const lines = [`      const { ${id} } = req.params;`, "",
    `      const ${t} = mongoose.Types.ObjectId.isValid(${id}) ? await db.${ref.target.model}.findById(${id}).lean() : null;`,
    `      if (!${t}) {`, errReturn(e || { status: 404, nested: true }, 404, notFound), "      }", "",
    `      const ${v}List = await db.${col.model}.find({ ${ref.field}: ${id} })`, ...l.populate, `        .lean();`, "",
    `      const result = ${v}List.map((${v}) => (${objectLiteral(l.props, "      ")}));`, "",
    `      return res.status(200).json(result);`];
  return solution(q, contract, camel(col.name).toLowerCase(), `get${col.model}sBy${pascal(refName)}`, lines, "fa-su-by-ref");
}

// SU-4: GET /x/count-by-<ref>/:refName -> { <ref>: name, numberOfXs: n }
function suCountByRefName(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^count-by-/i.test(p[1]) || !/^:\w+$/.test(p[2])) return null;
  const col = colForSegment(data, p[0]);
  if (!col) return null;
  const refName = p[1].slice("count-by-".length);
  const ref = refFields(data, col).find(r => lc(singular(r.field)) === lc(singular(refName)) || r.target === colForSegment(data, refName));
  if (!ref) return null;
  const param = p[2].slice(1);
  const raw = q.rawQuestion || "";
  // success shape: first JSON object without "error"
  let sampleObj = null;
  for (const m of raw.matchAll(/\{/g)) {
    const o = parseJsonAt(raw, m.index);
    if (o && typeof o === "object" && !Array.isArray(o) && !("error" in o)) { sampleObj = o; break; }
  }
  const keys = sampleObj ? Object.keys(sampleObj) : [refName, `numberOf${pascal(col.name)}s`];
  const nameKey = keys.find(k => typeof sampleObj?.[k] === "string") || keys[0];
  const countKey = keys.find(k => k !== nameKey) || `numberOf${pascal(col.name)}s`;
  const e = errorBodies(q).find(x => x.status === 404 || /not exist|not found/i.test(x.message || ""));
  const t = docVar(ref.target.name);
  const lines = [`      const { ${param} } = req.params;`, "",
    `      const ${t} = await db.${ref.target.model}.findOne({ ${ref.display}: ${param} }).lean();`,
    `      if (!${t}) {`, errReturn(e || { status: 404, nested: true }, 404, js(e?.message || `${ref.target.model} not found`)), "      }", "",
    `      const count = await db.${col.model}.countDocuments({ ${ref.field}: ${t}._id });`, "",
    `      return res.status(200).json({`, `        ${nameKey}: ${t}.${ref.display},`, `        ${countKey}: count,`, `      });`];
  return solution(q, contract, camel(col.name).toLowerCase(), `count${col.model}sBy${pascal(refName)}`, lines, "fa-su-count-by-ref-name");
}

// SU-5: PUT /x/:id/add-<refs>  body = [ids] -> add only ids not already present
function suAddRefs(q, contract, data) {
  const p = parts(contract.endpoint);
  if (!["PUT", "PATCH", "POST"].includes(contract.method) || p.length !== 3 || !/^:\w+$/.test(p[1]) || !/^add-/i.test(p[2])) return null;
  const col = colForSegment(data, p[0]);
  if (!col) return null;
  const refName = p[2].slice(4);
  const ref = refFields(data, col).find(r => r.many && (lc(r.field) === lc(refName) || lc(singular(r.field)) === lc(singular(refName))));
  if (!ref) return null;
  const id = p[1].slice(1);
  const v = docVar(col.name);
  const e = errorBodies(q).find(x => x.status === 404);
  const lines = [`      const { ${id} } = req.params;`,
    `      // the paper sends a plain array; also accept { ${ref.field}: [...] }`,
    `      const ids = Array.isArray(req.body) ? req.body : req.body?.${ref.field} || [];`, "",
    `      const ${v} = await db.${col.model}.findByIdAndUpdate(`,
    `        ${id},`, `        { $addToSet: { ${ref.field}: { $each: ids } } },`, `        { new: true },`, `      );`,
    `      if (!${v}) {`, errReturn(e || { status: 404, nested: true }, 404, js(e?.message || `${col.model} not found`)), "      }", "",
    `      return res.status(200).json(${v});`];
  return solution(q, contract, camel(col.name).toLowerCase(), `add${pascal(refName)}s`, lines, "fa-su-add-refs");
}

// ═══ SP25-style papers: "URI: ... / Method: ... / Output: ◦ _id, title ◦ category: Category information (_id, name, description)" ═══

// Read the "Output:" bullet list.  Returns { scalars: [...], nested: [{ key, sub: [...] }] }.
function parseOutputSpec(q) {
  const raw = String(q.rawQuestion || "");
  const m = raw.match(/\bOutput\s*:/i);
  let block = m ? raw.slice(m.index + m[0].length) : "";
  const end = block.search(/\n\s*(?:Sample\s+(?:Input|Output)|Request\s+Body|Response\s*\(|Question\s+\d|\d+\.\s+\w[\w ]*API\b|[•·◦.\-*]?\s*(?:URI|URL|Method|Header)\s*:)/i);
  if (end >= 0) block = block.slice(0, end);
  const scalars = [], nested = [];
  for (let line of block.split("\n")) {
    line = line.replace(/^[\s•·◦▪■\-*.]+/, "").replace(/^[oO]\s+(?=[_A-Za-z])/, "").replace(/\b_\s+id\b/g, "_id").trim();
    if (!line) continue;
    const n = line.match(/^(\w+)\s*:\s*[^()]*\(([^)]*)\)/);
    if (n) { nested.push({ key: n[1], sub: n[2].split(",").map(x => x.trim().replace(/^_\s*id$/, "_id")).filter(Boolean) }); continue; }
    const tokens = line.split(",").map(x => x.trim());
    if (tokens.length && tokens.every(t => /^_?\w+$/.test(t))) scalars.push(...tokens);
  }
  // Output written as a sentence: take the shape from "Sample Output" JSON instead
  if (!nested.length) {
    const sm = raw.match(/Sample\s+Output/i) || raw.match(/\bResponse\b[^\n{[]*:?[^\n{[]*\n?\s*(?=[[{])/i);
    const at = sm ? raw.slice(sm.index).search(/[[{]/) : -1;
    let json = at >= 0 ? parseJsonAt(raw, sm.index + at) : null;
    if (Array.isArray(json)) json = json[0];
    if (json && typeof json === "object") {
      scalars.length = 0;
      for (const [k, v] of Object.entries(json)) {
        if (Array.isArray(v) && v[0] && typeof v[0] === "object") nested.push({ key: k, sub: Object.keys(v[0]) });
        else if (v && typeof v === "object") nested.push({ key: k, sub: Object.keys(v) });
        else scalars.push(k);
      }
    }
  }
  return scalars.length || nested.length ? { scalars, nested } : null;
}

// Field name as written in the paper -> real field name, tolerating OCR damage.
const ocrKey = name => lc(name).replace(/l/g, "i");
function matchField(name, fields) {
  if (fields.includes(name)) return name;
  if (/^_?id$/i.test(name)) return fields.includes("id") ? "id" : "_id";
  return fields.find(f => lc(f) === lc(name)) || fields.find(f => ocrKey(f) === ocrKey(name)) || null;
}

// GET reads whose Output asks for referenced data: populate + rename + keep only listed fields.
//   GET /books                      -> all
//   GET /borrowRecords/:recordId    -> one by id
//   GET /borrowRecords/user/:userId -> filter by userId
function outputShapeRead(q, contract, sampleJsons) {
  if (contract.method !== "GET") return null;
  const spec = parseOutputSpec(q);
  if (!spec || !spec.nested.length) return null;   // plain reads stay with the original CRUD generator
  const data = buildData(sampleJsons);
  const p = parts(contract.endpoint);
  const col = colForSegment(data, p[0]);
  if (!col) return null;
  let mode, param, filterField;
  if (p.length === 1) mode = "all";
  else if (p.length === 2 && /^:\w+$/.test(p[1])) { mode = "one"; param = p[1].slice(1); }
  else if (p.length === 3 && /^:\w+$/.test(p[2])) {
    mode = "filter"; param = p[2].slice(1);
    filterField = matchField(param, col.fields) || matchField(p[1] + "Id", col.fields) || matchField(p[1], col.fields) || matchField(param.replace(/Id$/, ""), col.fields);
    if (!filterField) return null;
  } else return null;

  const refs = refFields(data, col);
  const populate = [], props = [];
  const d = docVar(col.name);
  for (const raw of spec.scalars) {
    const s = matchField(raw, ["_id", ...col.fields]);
    if (!s) return null;
    props.push(`${s}: ${d}.${s}`);
  }
  for (const { key, sub: rawSub } of spec.nested) {
    const sub = rawSub.map(x => /^_?id$/i.test(x) ? "_id" : x);
    const ref = refs.find(r => !r.many && (lc(r.field) === lc(key) || lc(r.field) === lc(key + "Id")));
    if (ref) {
      const fields = sub.filter(x => x !== "_id");
      if (!fields.every(x => ref.target.fields.includes(x))) return null;
      populate.push(`        .populate("${ref.field}", "${fields.join(" ")}${sub.includes("_id") ? "" : " -_id"}")`);
      props.push(`${key}: ${d}.${ref.field}`);
      continue;
    }
    // array of ids (comments: [ObjectId]) -> populate with the listed fields
    const many = refs.find(r => r.many && lc(r.field) === lc(key));
    if (many) {
      const fields = sub.filter(x => x !== "_id");
      if (!fields.every(x => many.target.fields.includes(x))) return null;
      populate.push(`        .populate("${many.field}", "${fields.join(" ")}${sub.includes("_id") ? "" : " -_id"}")`);
      props.push(`${key}: ${d}.${many.field}`);
      continue;
    }
    const arr = col.arrays[key];
    // embedded array without references (images: [{ _id, url, caption }]) -> keep the listed keys
    if (arr && !Object.keys(arr.refs).filter(k => k !== "_id").length && sub.every(x => arr.fields.includes(x))) {
      props.push(`${key}: (${d}.${key} || []).map((item) => ({ ${sub.map(x => `${x}: item.${x}`).join(", ")} }))`);
      continue;
    }
    const refField = arr && Object.keys(arr.refs)[0];
    const target = refField && colForSegment(data, arr.refs[refField]);
    if (!target) return null;
    const fromTarget = sub.filter(x => x !== "_id" && !arr.fields.includes(x));
    if (!fromTarget.every(x => target.fields.includes(x))) return null;
    populate.push(`        .populate("${key}.${refField}", "${fromTarget.join(" ")}")`);
    const item = sub.map(x => x === "_id" ? `_id: item.${refField}._id`
      : arr.fields.includes(x) ? `${x}: item.${x}` : `${x}: item.${refField}.${x}`).join(", ");
    props.push(`${key}: (${d}.${key} || []).filter((item) => item.${refField}).map((item) => ({ ${item} }))`);
  }
  const shape = objectLiteral(props, "      ");
  const lines = [];
  if (mode === "one") {
    lines.push(`      const { ${param} } = req.params;`, "",
      `      const ${d} = mongoose.Types.ObjectId.isValid(${param})`,
      `        ? await db.${col.model}.findById(${param})`, ...populate.map(x => "  " + x), `          .lean()`, `        : null;`,
      `      if (!${d}) {`, `        return res.status(404).json({ error: ${js(`${col.model} not found`)} });`, "      }", "",
      `      return res.status(200).json(${shape});`);
  } else {
    const filter = mode === "filter" ? `{ ${filterField}: ${param} }` : "";
    if (mode === "filter") lines.push(`      const { ${param} } = req.params;`, "");
    lines.push(`      const ${d}List = await db.${col.model}.find(${filter})`, ...populate, `        .lean();`, "",
      `      const result = ${d}List.map((${d}) => (${shape}));`, "",
      `      return res.status(200).json(result);`);
  }
  const handler = mode === "one" ? `get${col.model}ById` : mode === "filter" ? `get${col.model}sBy${cap(filterField)}` : `list${col.model}s`;
  return solution(q, contract, camel(col.name).toLowerCase(), handler, lines, "fa-output-shape-read");
}

// POST /x/create (or POST /x) without validation rules: save the body, fill Date fields the body leaves out.
// POST create where a total is computed from referenced prices (orders: totalPrice = sum(price * quantity))
function createWithTotal(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || !p.length || p.length > 2 || p.some(x => x.startsWith(":"))) return null;
  if (p.length === 2 && !/^(create|add|new)$/i.test(p[1])) return null;
  const col = colForSegment(data, p[0]);
  if (!col) return null;
  const first = col.docs[0] || {};
  const totalField = col.fields.find(f => /^total/i.test(f) && typeof first[f] === "number");
  if (!totalField) return null;
  let arr, refKey, target;
  for (const [a, info] of Object.entries(col.arrays)) for (const sub of info.fields) {
    const t = /Id$/.test(sub) && colForSegment(data, sub.replace(/Id$/, ""));
    if (t && t.fields.includes("price")) { arr = a; refKey = sub; target = t; }
  }
  if (!arr) return null;
  const qtyKey = col.arrays[arr].fields.find(f => /quantity|qty/i.test(f)) || "quantity";
  const dateFields = col.fields.filter(f => first[f] && typeof first[f] === "object" && first[f].$date);
  const status = Number((q.rawQuestion || "").match(/Response\s*\(\s*(20[01])/i)?.[1] || 201);
  const rm = (q.rawQuestion || "").match(/Response\s*\(\s*20[01][^)]*\)\s*:?/i);
  const at = rm ? (q.rawQuestion || "").slice(rm.index).search(/[{[]/) : -1;
  const sample = at >= 0 ? parseJsonAt(q.rawQuestion, rm.index + at) : null;
  const v = docVar(col.name), t = docVar(target.name);
  const lines = [`      const items = req.body.${arr} || [];`,
    `      const ${t}List = await db.${target.model}.find({ _id: { $in: items.map((item) => item.${refKey}) } }).lean();`,
    `      const ${t}ById = new Map(${t}List.map((item) => [String(item._id), item]));`, "",
    `      // ${totalField} is calculated on the server: sum of price * ${qtyKey}`,
    `      const ${totalField} = items.reduce((sum, item) => sum + (${t}ById.get(String(item.${refKey}))?.price || 0) * item.${qtyKey}, 0);`, "",
    `      const ${v} = await db.${col.model}.create({`, `        ...req.body,`,
    ...dateFields.map(f => `        ${f}: new Date(),`), `        ${totalField},`, `      });`, ""];
  if (sample && typeof sample === "object" && !Array.isArray(sample)) {
    const props = Object.entries(sample).map(([k, val]) => {
      if (k === arr && Array.isArray(val) && val[0]) {
        const sub = Object.keys(val[0]).map(sk => /^_?id$/i.test(sk) ? `${sk}: item.${refKey}` : col.arrays[arr].fields.includes(sk) ? `${sk}: item.${sk}` : `${sk}: ${t}ById.get(String(item.${refKey}))?.${sk}`);
        return `${k}: ${v}.${arr}.map((item) => ({ ${sub.join(", ")} }))`;
      }
      return `${k}: ${v}.${k}`;
    });
    lines.push(`      return res.status(${status}).json(${objectLiteral(props, "      ")});`);
  } else lines.push(`      return res.status(${status}).json(${v});`);
  return solution(q, contract, camel(col.name).toLowerCase(), `create${col.model}`, lines, "fa-create-with-total");
}
function suCreatePlain(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || !p.length || p.length > 2 || p.some(x => x.startsWith(":"))) return null;
  if (p.length === 2 && !/^(create|add|new)$/i.test(p[1])) return null;
  const col = colForSegment(data, p[0]);
  if (!col) return null;
  const first = col.docs[0] || {};
  const dateFields = col.fields.filter(f => first[f] && typeof first[f] === "object" && first[f].$date);
  const status = Number((q.rawQuestion || "").match(/Response\s*\(\s*(20[01])/i)?.[1] || 201);
  const v = docVar(col.name);
  const lines = [`      const ${v} = new db.${col.model}(req.body);`,
    ...dateFields.map(f => `      if (!${v}.${f}) ${v}.${f} = new Date();`),
    `      await ${v}.save();`, "", `      return res.status(${status}).json(${v});`];
  return solution(q, contract, camel(col.name).toLowerCase(), `create${col.model}`, lines, "fa-create-plain");
}

// POST /users/login (+ GET /users/profile with "Authorization: Bearer <token>" in the same question)
function suAuth(q, contract, data) {
  const p = parts(contract.endpoint);
  const raw = String(q.rawQuestion || "");
  const isLogin = contract.method === "POST" && /login/i.test(p[p.length - 1] || "");
  const isProfile = contract.method === "GET" && /profile|me$/i.test(p[p.length - 1] || "") && /Bearer/i.test(raw);
  if (!isLogin && !isProfile) return null;
  const col = colForSegment(data, p[0]) || Object.values(data.cols).find(c => c.fields.includes("email") && c.fields.includes("password"));
  if (!col || !col.fields.includes("password")) return null;
  const loginField = col.fields.includes("email") ? "email" : col.fields.find(f => /user(name)?|account/i.test(f)) || "email";
  const hashed = /^\$2[aby]\$/.test(String((col.docs[0] || {}).password || ""));
  const expires = raw.match(/expiresIn\s*:?\s*['"]?(\w+)['"]?/i)?.[1] || "1h";
  const v = docVar(col.name);
  // profile endpoint: this question's own URL, or a second URI line after the login one
  const profileUrl = isProfile ? contract.endpoint
    : raw.slice(raw.search(/login/i)).match(/\bUR[LI]\s*:\s*(?:https?:\/\/[^\s/]+)?(\/api\/[^\s"'<>]*profile[^\s"'<>]*)/i)?.[1];
  const mount = r => r.replace(/^\/api/, "");
  const handlers = [], routes = [];
  if (isLogin) {
    handlers.push(`  login: async (req, res, next) => {
    try {
      const { ${loginField}, password } = req.body;
      const ${v} = await db.${col.model}.findOne({ ${loginField} });
      const ok = ${v} && ${hashed ? `(await bcrypt.compare(String(password), ${v}.password))` : `${v}.password === password`};
      if (!ok) {
        return res.status(401).json({ error: ${js(((q.rawQuestion || "").match(/["“](Invalid (?:credentials|email or password|[\w ]{0,30}password))["”]/i) || [])[1] || `Invalid ${loginField} or password`)} });
      }
      const token = jwt.sign({ id: ${v}._id }, process.env.JWT_SECRET, { expiresIn: "${expires}" });
      return res.status(200).json({ token });
    } catch (error) {
      next(error);
    }
  },`);
    routes.push(`ApiRouter.post("${mount(contract.endpoint.split("?")[0])}", authController.login);`);
  }
  if (profileUrl) {
    handlers.push(`  getProfile: async (req, res, next) => {
    try {
      const header = req.headers.authorization || "";
      const token = header.startsWith("Bearer ") ? header.slice(7) : null;
      if (!token) {
        return res.status(401).json({ error: "No token provided" });
      }
      let decoded;
      try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
      } catch (err) {
        return res.status(401).json({ error: "Invalid token" });
      }
      const ${v} = await db.${col.model}.findById(decoded.id).select("-password -__v").lean();
      if (!${v}) {
        return res.status(404).json({ error: "${col.model} not found" });
      }
      return res.status(200).json(${v});
    } catch (error) {
      next(error);
    }
  },`);
    routes.push(`ApiRouter.get("${mount(profileUrl.split("?")[0])}", authController.getProfile);`);
  }
  return {
    questionId: q.id,
    controllerFilename: "auth.controller.js",
    controllerName: "authController",
    handlerName: isLogin ? "login" : "getProfile",
    controllerCode: `const jwt = require("jsonwebtoken");\n${hashed ? 'const bcrypt = require("bcryptjs");\n' : ""}const db = require("../models");\n\nmodule.exports = {\n${handlers.join("\n")}\n};`,
    routeCode: `const authController = require("../controllers/auth.controller");\n\n${routes.join("\n")}`,
    generator: "fa-auth-jwt",
  };
}

// ═══ SU26 Trial-style papers (cinema): sorted list with computed fields, detail + children,
//     create with overlap check, revenue report. Admin access_key middleware is attached by server.js. ═══

// Lines under "Return:" in Business Rules ("◦ id", "◦ vipCount (number of VIP seats)")
function returnKeys(q) {
  const r = rules(q);
  const m = r.match(/Return\s*:?\s*\n([\s\S]*)/i);
  if (!m) return null;
  const keys = [];
  for (const line of m[1].split("\n")) {
    const t = line.replace(/^[\s•·◦▪■\-*.oO]+(?=\w)/, "").trim();
    const k = t.match(/^(\w+)\s*(?:\(.*\))?$/);
    if (!k) { if (keys.length) break; continue; }
    keys.push(k[1]);
  }
  return keys.length ? keys : null;
}
// one output key of a document, with computed array helpers
function listKeyExpr(key, col, d) {
  if (/^_?id$/i.test(key)) return `${d}._id.toString()`;
  const direct = matchField(key, col.fields);
  if (direct && direct !== "_id") return `${d}.${direct}`;
  if (/^name$/i.test(key)) {
    const nameField = col.fields.find(f => /name$/i.test(f)) || col.fields.find(f => /title/i.test(f));
    if (nameField) return `${d}.${nameField}`;
  }
  for (const [arr, info] of Object.entries(col.arrays)) {
    if (lc(key) === lc("total" + arr) || lc(key) === lc(arr + "Count") || lc(key) === lc(singular(arr) + "Count")) return `(${d}.${arr} || []).length`;
    const cm = key.match(/^(\w+?)Count$/);
    if (cm) {
      // value of some sub-field: vipCount -> entries whose type === "VIP"
      for (const sub of info.fields) {
        const vals = [...new Set(col.docs.flatMap(doc => (doc[arr] || []).map(e => e[sub])).filter(v => typeof v === "string"))];
        const hit = vals.find(v => lc(v) === lc(cm[1]));
        if (hit) return `(${d}.${arr} || []).filter((item) => item.${sub} === ${js(hit)}).length`;
      }
    }
  }
  return null;
}

// GET /coll  with "Sort ... by <field> in ascending/descending order" and a Return list
function sortedComputedList(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 1 || contract.query.length) return null;
  const col = colForSegment(data, p[0]);
  if (!col) return null;
  const r = rules(q);
  const sm = r.match(/sort\w*\s+(?:\w+\s+)*?by\s+(\w+)\s+(?:in\s+)?(asc|desc)\w*/i);
  const sample = successSample(q);
  const keys = returnKeys(q) || (Array.isArray(sample?.json) && sample.json[0] ? Object.keys(sample.json[0]) : null);
  if (!keys || (!sm && !keys.some(k => !col.fields.includes(k) && k !== "id"))) return null;
  const sortField = sm ? matchField(sm[1], col.fields) : null;
  if (sm && !sortField) return null;
  const d = docVar(col.name);
  const props = [];
  for (const k of keys) {
    const e = listKeyExpr(k, col, d);
    if (!e) return null;
    props.push(`${k}: ${e}`);
  }
  const lines = [`      const ${d}List = await db.${col.model}.find()${sortField ? `.sort({ ${sortField}: ${/desc/i.test(sm[2]) ? -1 : 1} })` : ""}.lean();`, "",
    `      const result = ${d}List.map((${d}) => (${objectLiteral(props, "      ")}));`, "",
    `      return res.status(200).json(result);`];
  return solution(q, contract, camel(col.name).toLowerCase(), `list${col.model}s`, lines, "fa-sorted-computed-list");
}

// GET /coll/:id  -> parent fields + array of children from another collection (with child refs populated)
function detailWithChildren(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 2 || !/^:\w+$/.test(p[1])) return null;
  const parent = colForSegment(data, p[0]);
  const sample = successSample(q);
  if (!parent || !sample || Array.isArray(sample.json)) return null;
  const arrKey = Object.keys(sample.json).find(k => Array.isArray(sample.json[k]) && colForSegment(data, k));
  if (!arrKey) return null;
  const child = colForSegment(data, arrKey);
  const fk = refFields(data, child).find(rf => rf.target === parent);
  if (!fk) return null;
  const pid = p[1].slice(1);
  const errs = errors(q);
  const pre = parentPrelude(q, data, parent, pid, errs);
  const v = pre.v, c = docVar(child.name);
  const childRefs = refFields(data, child);
  const itemKeys = Object.keys(sample.json[arrKey][0] || {});
  const populate = {}, itemProps = [];
  for (const k of itemKeys) {
    if (/^_?id$/i.test(k)) { itemProps.push(`${k}: ${c}._id`); continue; }
    const f = matchField(k, child.fields);
    if (f && !childRefs.some(rf => rf.field === f)) { itemProps.push(`${k}: ${c}.${f}`); continue; }
    const rf = childRefs.find(x => x.target !== parent && x.target.fields.includes(k));
    if (!rf) return null;
    (populate[rf.field] = populate[rf.field] || []).push(k);
    itemProps.push(`${k}: ${c}.${rf.field}?.${k}`);
  }
  const topProps = [];
  for (const k of Object.keys(sample.json)) {
    if (k === arrKey) { topProps.push(`${k}: items`); continue; }
    const e = resolveKey(k, { doc: v, col: parent, data });
    if (!e) return null;
    topProps.push(`${k}: ${e}`);
  }
  const lines = [`      const { ${pid} } = req.params;`, "", ...pre.lines, "",
    `      const ${c}List = await db.${child.model}.find({ ${fk.field}: ${pid} })`,
    ...Object.entries(populate).map(([f, ks]) => `        .populate("${f}", "${ks.join(" ")}")`), `        .lean();`, "",
    `      const items = ${c}List.map((${c}) => (${objectLiteral(itemProps, "      ")}));`, "",
    `      return res.status(200).json(${objectLiteral(topProps, "      ")});`];
  return solution(q, contract, camel(parent.name).toLowerCase(), `get${parent.model}Detail`, lines, "fa-detail-with-children", COUNT_HELPER);
}

// POST /coll  with required list, "<Ref> must exist (and status = X)", "endTime = startTime + <ref>.duration", overlap 409
function createWithOverlap(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || p.length !== 1) return null;
  const col = colForSegment(data, p[0]);
  const r = rules(q);
  const calc = r.match(/(\w+)\s*=\s*(\w+)\s*\+\s*(\w+)\.(\w+)/);         // endTime = startTime + movie.duration
  if (!col || !calc || !/overlap/i.test(r)) return null;
  const [, endField, startField, refBase, durField] = calc;
  const refs = refFields(data, col);
  const durRef = refs.find(x => lc(singular(x.target.name)) === lc(refBase));
  const errs = errors(q);
  const eReq = pickError(errs, 400, /required/i);
  const eOverlap = pickError(errs, 409, /overlap|conflict/i) || pickError(errs, null, /overlap/i);
  if (!durRef || !eReq) return null;
  const required = (eReq.message.match(/^(.*?)\s+(?:are\s+|is\s+)?required/i)?.[1] || "").split(/\s*,\s*|\s+and\s+/).map(x => matchField(x.trim(), col.fields)).filter(Boolean);
  if (!required.length) return null;
  // the ref used to detect overlap: "Reject if showtime overlaps in same room"
  const sameRef = refs.find(x => new RegExp(`same\\s+${singular(x.target.name)}`, "i").test(r));
  const v = docVar(col.name);
  const lines = [`      const { ${required.join(", ")} } = req.body;`, "",
    ...guard(required.map(f => `${f} === undefined || ${f} === null || ${f} === ""`).join(" || "), 400, js(eReq.message)), ""];
  for (const ref of refs) {
    const name = singular(ref.target.name);
    const m = r.match(new RegExp(`${name}\\s+must\\s+exist(?:\\s+and\\s+(\\w+)\\s*=\\s*["']?(\\w+))?`, "i"));
    if (!m) continue;
    const t = docVar(ref.target.name);
    lines.push(`      const ${t} = mongoose.Types.ObjectId.isValid(${ref.field}) ? await db.${ref.target.model}.findById(${ref.field}).lean() : null;`,
      ...guard(`!${t}`, 404, js(`${ref.target.model} not found`)));
    if (m[1]) lines.push(...guard(`${t}.${m[1]} !== ${js(m[2])}`, 400, js(`${ref.target.model} ${m[1]} must be ${m[2]}`)));
    lines.push("");
  }
  const durVar = docVar(durRef.target.name);
  if (!lines.some(l => l.includes(`const ${durVar} =`))) {
    lines.push(`      const ${durVar} = await db.${durRef.target.model}.findById(${durRef.field}).lean();`,
      ...guard(`!${durVar}`, 404, js(`${durRef.target.model} not found`)), "");
  }
  lines.push(`      const start = new Date(${startField});`,
    `      // ${endField} = ${startField} + ${refBase}.${durField} (minutes)`,
    `      const end = new Date(start.getTime() + Number(${durVar}.${durField}) * 60 * 1000);`, "");
  if (sameRef) {
    lines.push(`      // overlap in the same ${singular(sameRef.target.name)}: existing.${startField} < new ${endField} AND existing.${endField} > new ${startField}`,
      `      // times may be stored as strings (JSON import) or Dates, so compare in JS`,
      `      const sameList = await db.${col.model}.find({ ${sameRef.field}: ${sameRef.field} }).lean();`,
      `      const overlap = sameList.some((item) => new Date(item.${startField}) < end && new Date(item.${endField}) > start);`,
      ...guard(`overlap`, eOverlap?.status || 409, js(eOverlap?.message || "Overlap")), "");
  }
  const sample = successSample(q);
  const outKeys = sample && !Array.isArray(sample.json) ? Object.keys(sample.json) : ["_id", ...required, endField];
  lines.push(`      const ${v} = await db.${col.model}.create({`,
    ...required.filter(f => f !== startField).map(f => `        ${f},`),
    `        ${startField}: start.toISOString(),`, `        ${endField}: end.toISOString(),`, `      });`, "",
    `      return res.status(${sample?.status || 201}).json({`,
    ...outKeys.map(k => `        ${k}: ${k === startField ? "start.toISOString()" : k === endField ? "end.toISOString()" : `${v}.${k}`},`),
    `      });`);
  return solution(q, contract, camel(col.name).toLowerCase(), `create${col.model}`, lines, "fa-create-with-overlap");
}

// GET /reports/... "Only aggregate <coll> with status = "x"", "Group results by <target>", count + sum
function groupedReport(q, contract, data) {
  if (contract.method !== "GET" || contract.params.length) return null;
  const r = rules(q);
  const am = r.match(/aggregate\s+(\w+)\s+with\s+(\w+)\s*=\s*["']?(\w+)/i);
  const gm = r.match(/group\s+(?:results\s+)?by\s+(\w+)/i);
  const sample = successSample(q);
  if (!am || !gm || !sample || !Array.isArray(sample.json) || !sample.json[0]) return null;
  const src = colForSegment(data, am[1]), target = colForSegment(data, gm[1]);
  if (!src || !target) return null;
  const srcRefs = refFields(data, src);
  // path from source to target: direct, or one hop through another collection
  let direct = srcRefs.find(x => x.target === target), hop = null;
  if (!direct) for (const x of srcRefs) {
    const second = refFields(data, x.target).find(y => y.target === target);
    if (second) { hop = { first: x, second }; break; }
  }
  if (!direct && !hop) return null;
  const sumField = src.fields.find(f => /^(price|amount|total|cost)$/i.test(f) && typeof (src.docs[0] || {})[f] === "number");
  const keys = Object.keys(sample.json[0]);
  const tname = singular(target.name);
  const props = [];
  for (const k of keys) {
    if (k.toLowerCase().startsWith(lc(tname)) && k.length > tname.length) {
      const f = matchField(k.slice(tname.length), target.fields);
      if (!f) return null;
      props.push(`${k}: ${docVar(target.name)}?.${f}`);
    } else if (/count$/i.test(k)) props.push(`${k}: group.count`);
    else if (sumField) props.push(`${k}: group.sum`);
    else return null;
  }
  const s = docVar(src.name), t = docVar(target.name);
  const lines = [`      const ${s}List = await db.${src.model}.find({ ${am[2]}: ${js(am[3])} }).lean();`, ""];
  let keyExpr;
  if (direct) keyExpr = `String(${s}.${direct.field})`;
  else {
    const mid = docVar(hop.first.target.name);
    lines.push(`      const ${mid}List = await db.${hop.first.target.model}.find({ _id: { $in: ${s}List.map((item) => item.${hop.first.field}) } }).lean();`,
      `      const ${mid}ById = new Map(${mid}List.map((item) => [String(item._id), item]));`, "");
    keyExpr = `String(${mid}ById.get(String(${s}.${hop.first.field}))?.${hop.second.field})`;
  }
  lines.push(`      // group by ${tname}: count + sum of ${sumField || "-"}`,
    `      const groups = new Map();`,
    `      for (const ${s} of ${s}List) {`,
    `        const key = ${keyExpr};`,
    `        const group = groups.get(key) || { count: 0, sum: 0 };`,
    `        group.count += 1;`,
    sumField ? `        group.sum += Number(${s}.${sumField}) || 0;` : "",
    `        groups.set(key, group);`, `      }`, "",
    `      const ${t}List = await db.${target.model}.find({ _id: { $in: [...groups.keys()] } }).lean();`,
    `      const ${t}ById = new Map(${t}List.map((item) => [String(item._id), item]));`, "",
    `      const result = [...groups.entries()]`,
    `        .map(([key, group]) => {`, `          const ${t} = ${t}ById.get(key);`,
    `          return ${objectLiteral(props, "          ")};`, `        })`,
    `        .sort((a, b) => b.${keys.find(k => /revenue|total|sum/i.test(k)) || keys[keys.length - 1]} - a.${keys.find(k => /revenue|total|sum/i.test(k)) || keys[keys.length - 1]});`, "",
    `      return res.status(200).json(result);`);
  const base = parts(contract.endpoint)[0] || "report";
  return solution(q, contract, camel(base).toLowerCase(), `get${cap((parts(contract.endpoint).pop() || "report").replace(/-(\w)/g, (m, x) => x.toUpperCase()))}Report`, lines.filter(l => l !== ""), "fa-grouped-report");
}

// ═══ SU26 B2-style papers (attendance): per-member summary, history across parents, bulk upsert by date ═══

// parent array of members: classes.enrollments[].studentId -> students
function memberArray(data, parent) {
  for (const [arr, info] of Object.entries(parent.arrays)) {
    for (const sub of info.fields) {
      if (!/Id$/.test(sub)) continue;
      const target = colForSegment(data, sub.replace(/Id$/, ""));
      if (target && target !== parent) return { arr, sub, member: target, statuses: info.statuses };
    }
  }
  return null;
}
// collection referencing both the parent and the member (attendances: classId + studentId)
function linkCol(data, parent, member) {
  for (const c of Object.values(data.cols)) {
    if (c === parent || c === member) continue;
    const refs = refFields(data, c);
    const pf = refs.find(r => r.target === parent), mf = refs.find(r => r.target === member);
    if (pf && mf) return { col: c, parentField: pf.field, memberField: mf.field };
  }
  return null;
}
// "For each student enrolled" -> only entries whose status is "enrolled"
function memberFilter(q, ma) {
  const st = (ma.statuses || []).find(v => new RegExp(`\\b${v}\\b`, "i").test(rules(q)) && /enrolled|active|joined/i.test(v));
  return st ? `.filter((entry) => entry.status === ${js(st)})` : "";
}

// GET /parents/:pid/<summary>  -> one row per member with counts by status + computed rate/warning
function memberSummary(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^:\w+$/.test(p[1]) || p[2].startsWith(":")) return null;
  const parent = colForSegment(data, p[0]);
  if (!parent) return null;
  const ma = memberArray(data, parent);
  const link = ma && linkCol(data, parent, ma.member);
  const sample = successSample(q);
  if (!link || !sample || !Array.isArray(sample.json) || !sample.json[0]) return null;
  const statuses = link.col.statuses;
  if (!statuses.length) return null;
  const keys = Object.keys(sample.json[0]);
  const comp = computedKeys(q);
  const m = docVar(ma.member.name);
  const pre = [], post = [], props = [];
  for (const k of keys) {
    const st = statuses.find(v => lc(v) === lc(k));
    if (comp[k]) { post.push(`        const ${k} = ${comp[k]};`); props.push(k); continue; }
    if (st) { pre.push(`        const ${k} = records.filter((item) => item.status === ${js(st)}).length;`); props.push(k); continue; }
    if (/^total/i.test(k)) { pre.unshift(`        const ${k} = records.length;`); props.push(k); continue; }
    const f = matchField(k, ma.member.fields);
    if (!f) return null;
    props.push(`${k}: ${m}.${f}`);
  }
  pre.push(...post);
  const pid = p[1].slice(1);
  const pv = docVar(parent.name);
  const pre0 = parentPrelude(q, data, parent, pid, errors(q));
  const l = docVar(link.col.name);
  const lines = [`      const { ${pid} } = req.params;`, "", ...pre0.lines, "",
    `      const memberIds = (${pv}.${ma.arr} || [])${memberFilter(q, ma)}.map((entry) => entry.${ma.sub});`,
    `      const ${m}List = await db.${ma.member.model}.find({ _id: { $in: memberIds } }).lean();`,
    `      const ${l}List = await db.${link.col.model}.find({ ${link.parentField}: ${pid} }).lean();`, "",
    `      const result = ${m}List.map((${m}) => {`,
    `        const records = ${l}List.filter((item) => String(item.${link.memberField}) === String(${m}._id));`,
    ...pre, `        return ${objectLiteral(props, "        ")};`, `      });`, "",
    `      return res.status(200).json(result);`];
  const handler = `get${cap(p[2].replace(/-(\w)/g, (x, c) => c.toUpperCase()))}`;
  return solution(q, contract, camel(parent.name).toLowerCase(), handler, lines, "fa-member-summary");
}

// GET /members/:mid/<links>  -> link records of one member, with fields from refs (1 or 2 hops), sorted
function historyByMember(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^:\w+$/.test(p[1])) return null;
  const member = colForSegment(data, p[0]), col = colForSegment(data, p[2]);
  const sample = successSample(q);
  if (!member || !col || !sample || !Array.isArray(sample.json) || !sample.json[0]) return null;
  const mref = refFields(data, col).find(r => r.target === member);
  if (!mref) return null;
  const c = docVar(col.name);
  const paths = {}, props = [];
  const findIn = (target, k) => target.fields.includes(k) ? k : (k.startsWith(singular(target.name)) ? matchField(lc(k.slice(singular(target.name).length)), target.fields) : null);
  for (const k of Object.keys(sample.json[0])) {
    if (/^_?id$/i.test(k)) { props.push(`${k}: ${c}._id`); continue; }
    if (col.fields.includes(k) && !refFields(data, col).some(r => r.field === k)) { props.push(`${k}: ${c}.${k}`); continue; }
    let done = false;
    for (const r1 of refFields(data, col)) {
      if (r1.target === member) continue;
      const f1 = findIn(r1.target, k);
      if (f1) { (paths[r1.field] = paths[r1.field] || { sel: new Set(), sub: {} }).sel.add(f1); props.push(`${k}: ${c}.${r1.field}?.${f1}`); done = true; break; }
      for (const r2 of refFields(data, r1.target)) {
        const f2 = findIn(r2.target, k);
        if (!f2) continue;
        const node = (paths[r1.field] = paths[r1.field] || { sel: new Set(), sub: {} });
        node.sel.add(r2.field);
        (node.sub[r2.field] = node.sub[r2.field] || new Set()).add(f2);
        props.push(`${k}: ${c}.${r1.field}?.${r2.field}?.${f2}`); done = true; break;
      }
      if (done) break;
    }
    if (!done) return null;
  }
  const sm = rules(q).match(/sort\w*\s+(?:\w+\s+)*?by\s+(\w+)\s+(asc|desc)/i);
  const sortField = sm && matchField(sm[1], col.fields);
  const pops = Object.entries(paths).map(([f, n]) => {
    const subs = Object.entries(n.sub).map(([sf, set]) => `{ path: "${sf}", select: "${[...set].join(" ")}" }`);
    return subs.length
      ? `        .populate({ path: "${f}", select: "${[...n.sel].join(" ")}", populate: ${subs.length === 1 ? subs[0] : `[${subs.join(", ")}]`} })`
      : `        .populate("${f}", "${[...n.sel].join(" ")}")`;
  });
  const mid = p[1].slice(1);
  const pre = parentPrelude(q, data, member, mid, errors(q));
  const lines = [`      const { ${mid} } = req.params;`, "", ...pre.lines, "",
    `      const ${c}List = await db.${col.model}.find({ ${mref.field}: ${mid} })`, ...pops,
    sortField ? `        .sort({ ${sortField}: ${/desc/i.test(sm[2]) ? -1 : 1} })` : "", `        .lean();`, "",
    `      const result = ${c}List.map((${c}) => (${objectLiteral(props, "      ")}));`, "",
    `      return res.status(200).json(result);`].filter(x => x !== "");
  return solution(q, contract, camel(member.name).toLowerCase(), `get${cap(camel(member.name))}${cap(p[2])}`, lines, "fa-history-by-member");
}

// POST /parents/:pid/<links>  body { date, records: [{ <member>Id, status }] } -> replace that day's records
function bulkUpsertByDate(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || p.length !== 3 || !/^:\w+$/.test(p[1])) return null;
  const parent = colForSegment(data, p[0]), col = colForSegment(data, p[2]);
  const body = requestBody(q);
  if (!parent || !col || !body || typeof body !== "object") return null;
  const listKey = Object.keys(body).find(k => Array.isArray(body[k]));
  const dateKey = Object.keys(body).find(k => /date/i.test(k));
  const ma = memberArray(data, parent);
  const link = ma && linkCol(data, parent, ma.member);
  if (!listKey || !dateKey || !link || link.col !== col || !/overwrite|upsert/i.test(rules(q))) return null;
  const idKey = Object.keys(body[listKey][0] || {}).find(k => /Id$/.test(k)) || link.memberField;
  const statuses = allowedValues(q, "status") || col.statuses;
  const errs = errors(q);
  const pid = p[1].slice(1), pv = docVar(parent.name), mv = docVar(ma.member.name);
  const pre = parentPrelude(q, data, parent, pid, errs);
  const eFuture = pickError(errs, 400, /future/i);
  const eMissing = pickError(errs, 400, /missing/i);
  const eNotMember = pickError(errs, 400, /belong|member/i);
  const sample = successSample(q);
  const nameField = ma.member.fields.find(f => /name/i.test(f));
  let missingMsg = template(eMissing?.message || "Missing record for SE000", data, { docs: { [ma.member.name]: mv } });
  if (nameField) missingMsg = missingMsg.replace(/\(([^()$]+)\)/, () => `(\${${mv}.${nameField}})`);
  if (!missingMsg.startsWith("`")) missingMsg = "`" + missingMsg.slice(1, -1) + "`";
  const notMemberMsg = template(eNotMember?.message || "Student 000000000000000000000000 does not belong to class", data, { ids: { [ma.member.name]: `item.${idKey}` } });
  const counts = statuses.map(st => `      const ${lc(st)} = ${listKey}.filter((item) => item.status === ${js(st)}).length;`);
  const outProps = sample && !Array.isArray(sample.json) ? Object.keys(sample.json).map(k => {
    if (k === "message") return `message: ${js(sample.json.message)}`;
    if (/^total/i.test(k)) return `${k}: ${listKey}.length`;
    if (statuses.some(st => lc(st) === lc(k))) return `${k}: ${lc(k)}`;
    if (/updated|overwritten/i.test(k)) return `${k}: deleted.deletedCount`;
    return `${k}: null`;
  }) : ["message: \"OK\""];
  const lines = [`      const { ${pid} } = req.params;`, `      const { ${dateKey}, ${listKey} } = req.body;`, "", ...pre.lines, "",
    ...guard(`!${dateKey}`, 400, js(`${dateKey} is required`)),
    `      const day = new Date(${dateKey});`,
    ...guard(`isNaN(day.getTime()) || day > new Date()`, 400, js(eFuture?.message || "Invalid date")), "",
    ...guard(`!Array.isArray(${listKey}) || ${listKey}.length === 0`, 400, js(`${listKey} is required`)), "",
    `      for (const item of ${listKey}) {`,
    ...guard(`!${js(statuses)}.includes(item.status)`, 400, "`Invalid status: ${item.status}`", "        "), `      }`, "",
    `      // members of the ${singular(parent.name)}${memberFilter(q, ma) ? " (enrolled only)" : ""}`,
    `      const memberIds = (${pv}.${ma.arr} || [])${memberFilter(q, ma)}.map((entry) => String(entry.${ma.sub}));`,
    `      for (const item of ${listKey}) {`,
    ...guard(`!memberIds.includes(String(item.${idKey}))`, 400, notMemberMsg, "        "), `      }`, "",
    `      // every member must be in the list`,
    `      const sentIds = ${listKey}.map((item) => String(item.${idKey}));`,
    `      const ${mv}List = await db.${ma.member.model}.find({ _id: { $in: memberIds } }).lean();`,
    `      const missing = ${mv}List.find((${mv}) => !sentIds.includes(String(${mv}._id)));`,
    `      if (missing) {`, `        const ${mv} = missing;`, `        return res.status(400).json({ error: ${missingMsg} });`, `      }`, "",
    `      // overwrite the records of that day`,
    `      const start = new Date(day); start.setUTCHours(0, 0, 0, 0);`,
    `      const end = new Date(start); end.setUTCDate(end.getUTCDate() + 1);`,
    `      const deleted = await db.${col.model}.deleteMany({ ${link.parentField}: ${pid}, ${dateKey}: { $gte: start, $lt: end } });`,
    `      await db.${col.model}.insertMany(${listKey}.map((item) => ({`,
    `        ${link.memberField}: item.${idKey},`, `        ${link.parentField}: ${pid},`, `        ${dateKey}: start,`, `        status: item.status,`, `      })));`, "",
    ...counts, "",
    `      return res.status(${sample?.status || 201}).json(${objectLiteral(outProps, "      ")});`];
  return solution(q, contract, camel(parent.name).toLowerCase(), `record${cap(camel(col.name))}s`, lines, "fa-bulk-upsert-by-date");
}

// ═══ SP26 B5-style papers (projects/employees/worksOns): short field names, link collection ═══
const displayOf = col => col.fields.find(f => /name$/i.test(f) && typeof (col.docs[0] || {})[f] === "string")
  || col.fields.find(f => typeof (col.docs[0] || {})[f] === "string");
// sample key -> field of col ("project" -> proName, "projectName" -> proName, "empSalary" -> empSalary)
function keyOnCol(key, col) {
  const direct = matchField(key, col.fields);
  if (direct) return direct;
  const nm = lc(singular(col.name));
  if (lc(key) === nm || lc(key) === nm + "name") return displayOf(col);
  return null;
}

// GET /children/<parent>/:pid -> { parentName, <ref>: name, children: [...] }
function childrenByParent(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^:\w+$/.test(p[2])) return null;
  const child = colForSegment(data, p[0]), parent = colForSegment(data, p[1]);
  const sample = successSample(q);
  if (!child || !parent || child === parent || !sample || Array.isArray(sample.json)) return null;
  const fk = refFields(data, child).find(r => r.target === parent);
  const arrKey = Object.keys(sample.json).find(k => Array.isArray(sample.json[k]) && colForSegment(data, k) === child);
  if (!fk || !arrKey) return null;
  const pid = p[2].slice(1), pv = docVar(parent.name), cv = docVar(child.name);
  const pops = [], top = [];
  for (const k of Object.keys(sample.json)) {
    if (k === arrKey) { top.push(`${k}: items`); continue; }
    const f = keyOnCol(k, parent);
    if (f) { top.push(`${k}: ${pv}.${f}`); continue; }
    const r = refFields(data, parent).find(x => lc(x.field).startsWith(lc(k)));
    if (!r) return null;
    pops.push(`.populate("${r.field}", "${r.display}")`);
    top.push(`${k}: ${pv}.${r.field}?.${r.display} || ""`);
  }
  const items = [];
  for (const k of Object.keys(sample.json[arrKey][0] || {})) {
    const f = keyOnCol(k, child);
    if (f) items.push(`${k}: ${cv}.${f}`);
    else if (/^_?id$/i.test(k) || /Id$/.test(k)) items.push(`${k}: ${cv}._id`);
    else return null;
  }
  const errs = errors(q);
  const pre = parentPrelude(q, data, parent, pid, errs);
  pre.lines = pre.lines.map(l => l.replace(`findById(${pid})`, `findById(${pid})${pops.join("")}`));
  const lines = [`      const { ${pid} } = req.params;`, "", ...pre.lines, "",
    `      const ${cv}List = await db.${child.model}.find({ ${fk.field}: ${pid} }).lean();`,
    `      const items = ${cv}List.map((${cv}) => (${objectLiteral(items, "      ")}));`, "",
    `      return res.status(200).json(${objectLiteral(top, "      ")});`];
  return solution(q, contract, camel(child.name).toLowerCase(), `get${child.model}sBy${parent.model}`, lines, "fa-children-by-parent");
}

// GET /parents/:pid/<members>  via a link collection (worksOns: proId + empId + workHours)
function membersViaLink(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^:\w+$/.test(p[1]) || p[2].startsWith(":")) return null;
  const parent = colForSegment(data, p[0]), member = colForSegment(data, p[2]);
  const sample = successSample(q);
  if (!parent || !member || parent === member || !sample) return null;
  const link = linkCol(data, parent, member);
  if (!link) return null;
  const json = sample.json;
  const arrKey = Array.isArray(json) ? null : Object.keys(json).find(k => Array.isArray(json[k]));
  const itemSample = Array.isArray(json) ? json[0] : json[arrKey]?.[0];
  if (!itemSample) return null;
  const pid = p[1].slice(1), pv = docVar(parent.name), lv = docVar(link.col.name);
  const sel = [], items = [];
  for (const k of Object.keys(itemSample)) {
    const mf = keyOnCol(k, member);
    if (mf) { sel.push(mf); items.push(`${k}: ${lv}.${link.memberField}?.${mf}`); continue; }
    const lf = matchField(k, link.col.fields);
    if (lf) { items.push(`${k}: ${lv}.${lf}`); continue; }
    return null;
  }
  const pre = parentPrelude(q, data, parent, pid, errors(q));
  const lines = [`      const { ${pid} } = req.params;`, "", ...pre.lines, "",
    `      const ${lv}List = await db.${link.col.model}.find({ ${link.parentField}: ${pid} })`,
    `        .populate("${link.memberField}", "${sel.join(" ")}")`, `        .lean();`,
    `      const items = ${lv}List.map((${lv}) => (${objectLiteral(items, "      ")}));`, ""];
  if (!arrKey) lines.push(`      return res.status(200).json(items);`);
  else {
    const top = [];
    for (const k of Object.keys(json)) {
      if (k === arrKey) { top.push(`${k}: items`); continue; }
      const f = keyOnCol(k, parent);
      if (!f) return null;
      top.push(`${k}: ${pv}.${f}`);
    }
    lines.push(`      return res.status(200).json(${objectLiteral(top, "      ")});`);
  }
  return solution(q, contract, camel(parent.name).toLowerCase(), `get${cap(camel(p[2]))}By${parent.model}`, lines, "fa-members-via-link");
}

// GET report: "Group by <refField>" on a link collection, sum + count, names joined from refs (aggregation pipeline)
function linkGroupReport(q, contract, data) {
  if (contract.method !== "GET" || contract.params.length) return null;
  const gm = rules(q).match(/group\s+(?:results\s+)?by\s+(\w+)/i);
  const sample = successSample(q);
  if (!gm || !sample || !Array.isArray(sample.json) || !sample.json[0]) return null;
  let src, ref;
  for (const c of Object.values(data.cols)) {
    const r = refFields(data, c).find(x => lc(x.field) === lc(gm[1]));
    if (r) { src = c; ref = r; break; }
  }
  if (!src) return null;
  const target = ref.target;
  const numField = src.fields.find(f => typeof (src.docs[0] || {})[f] === "number");
  const otherRef = refFields(data, src).find(x => x !== ref);
  const group = {}, project = { _id: 0 }, lookups = [];
  const keys = Object.keys(sample.json[0]);
  for (const k of keys) {
    if (/^total/i.test(k) && numField && new RegExp(numField.replace(/s$/, ""), "i").test(k)) { group[k] = `{ $sum: "$${numField}" }`; project[k] = 1; continue; }
    if (/^total/i.test(k) && otherRef && new RegExp(singular(otherRef.target.name).slice(0, 3), "i").test(k)) {
      group[k] = `{ $addToSet: "$${otherRef.field}" }`; project[k] = `{ $size: "$${k}" }`; continue;
    }
    if (/^(total|count)/i.test(k)) { group[k] = `{ $sum: 1 }`; project[k] = 1; continue; }
    const tf = keyOnCol(k, target);
    if (tf) { project[k] = `"$target.${tf}"`; continue; }
    const r2 = refFields(data, target).find(x => lc(k).startsWith(lc(singular(x.target.name))));
    if (!r2) return null;
    if (!lookups.some(l => l.field === r2.field)) lookups.push({ field: r2.field, col: r2.target });
    project[k] = `"$${camel(r2.target.name)}.${keyOnCol(k, r2.target) || r2.display}"`;
  }
  const sortKey = keys.find(k => group[k] && /\$sum: "\$/.test(group[k]));
  const fmt = o => `{ ${Object.entries(o).map(([k, v]) => `${k}: ${v}`).join(", ")} }`;
  const lines = [`      const result = await db.${src.model}.aggregate([`,
    `        { $group: { _id: "$${ref.field}", ${Object.entries(group).map(([k, v]) => `${k}: ${v}`).join(", ")} } },`,
    `        { $lookup: { from: db.${target.model}.collection.name, localField: "_id", foreignField: "_id", as: "target" } },`,
    `        { $unwind: "$target" },`,
    ...lookups.flatMap(l => [
      `        { $lookup: { from: db.${l.col.model}.collection.name, localField: "target.${l.field}", foreignField: "_id", as: "${camel(l.col.name)}" } },`,
      `        { $unwind: { path: "$${camel(l.col.name)}", preserveNullAndEmptyArrays: true } },`]),
    `        { $project: ${fmt(project)} },`,
    sortKey ? `        { $sort: { ${sortKey}: -1 } },` : "",
    `      ]);`, "", `      return res.status(200).json(result);`].filter(Boolean);
  const name = (parts(contract.endpoint).pop() || "report").replace(/-(\w)/g, (x, c) => c.toUpperCase());
  return solution(q, contract, "report", `get${cap(name)}Report`, lines, "fa-link-group-report");
}

// POST /parents with an array of members -> create parent, validate members, insert link records
function createWithLinks(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || p.length !== 1) return null;
  const parent = colForSegment(data, p[0]);
  const body = requestBody(q);
  if (!parent || !body) return null;
  // the body array whose members are joined to the parent through a link collection
  const arrKey = Object.keys(body).find(k => Array.isArray(body[k]) && colForSegment(data, k) && colForSegment(data, k) !== parent
    && linkCol(data, parent, colForSegment(data, k)));
  if (!arrKey) return null;
  const member = colForSegment(data, arrKey);
  const link = linkCol(data, parent, member);
  const idKey = Object.keys(body[arrKey][0] || {}).find(k => /Id$/.test(k));
  const extra = Object.keys(body[arrKey][0] || {}).filter(k => k !== idKey && link.col.fields.includes(k));
  const raw = q.rawQuestion || "";
  const errs = errors(q);
  const invalidListKey = raw.match(/"error"\s*:\s*"[^"]*"\s*,\s*"(\w+)"\s*:\s*\[/)?.[1];
  const eInvalid = pickError(errs, 400, /not exist|invalid/i);
  const samples = [...raw.matchAll(/201\s*\(Created\)/gi)].map(m => parseJsonAt(raw, m.index + raw.slice(m.index).search(/[{[]/))).filter(Boolean);
  const full = samples.sort((a, b) => JSON.stringify(b).length - JSON.stringify(a).length)[0];
  if (!full) return null;
  const wrapKey = Object.keys(full).find(k => full[k] && typeof full[k] === "object" && !Array.isArray(full[k]));
  const pv = docVar(parent.name), lv = docVar(link.col.name), mv = docVar(member.name);
  const lines = [`      const { ${arrKey}, ...${pv}Data } = req.body;`, ""];
  // "<Ref> exists" checks for the parent's own references (department)
  for (const r of refFields(data, parent)) {
    if (!new RegExp(`${singular(r.target.name)}\\s+exist`, "i").test(rules(q))) continue;
    const e = pickError(errs, 404, new RegExp(r.target.model, "i"));
    const tv = docVar(r.target.name);
    lines.push(`      const ${tv} = mongoose.Types.ObjectId.isValid(${pv}Data.${r.field}) ? await db.${r.target.model}.findById(${pv}Data.${r.field}).lean() : null;`,
      ...guard(`!${tv}`, 404, template(e?.message || `${r.target.model} not found`, data, { ids: { [r.target.name]: `${pv}Data.${r.field}` } })), "");
  }
  lines.push(`      const list = Array.isArray(${arrKey}) ? ${arrKey} : [];`,
    `      if (list.length) {`,
    `        const ids = list.map((item) => String(item.${idKey}));`,
    `        const ${mv}List = await db.${member.model}.find({ _id: { $in: ids.filter((id) => mongoose.Types.ObjectId.isValid(id)) } }).lean();`,
    `        const found = ${mv}List.map((item) => String(item._id));`,
    `        const invalid = ids.filter((id) => !found.includes(id));`,
    `        if (invalid.length) {`,
    `          return res.status(400).json({ error: ${js(eInvalid?.message || "Some items do not exist")}${invalidListKey ? `, ${invalidListKey}: invalid` : ""} });`,
    `        }`, `      }`, "",
    `      const ${pv} = await db.${parent.model}.create(${pv}Data);`, "");
  const inner = wrapKey ? full[wrapKey] : full;
  const listOut = Object.keys(inner).find(k => Array.isArray(inner[k]));
  const props = [];
  for (const k of Object.keys(inner)) {
    if (k === listOut) continue;
    if (/Id$/.test(k) && !parent.fields.includes(k)) { props.push(`${k}: ${pv}._id`); continue; }
    const f = keyOnCol(k, parent);
    props.push(`${k}: ${f ? `${pv}.${f}` : `${pv}.${k}`}`);
  }
  lines.push(`      const result = ${objectLiteral(props, "      ")};`, "",
    `      if (list.length) {`,
    `        const ${lv}List = await db.${link.col.model}.insertMany(list.map((item) => ({`,
    `          ${link.parentField}: ${pv}._id,`, `          ${link.memberField}: item.${idKey},`,
    ...extra.map(k => `          ${k}: item.${k},`), `        })));`);
  if (listOut) {
    const lk = Object.keys(inner[listOut][0] || {});
    lines.push(`        result.${listOut} = ${lv}List.map((item) => ({ ${lk.map(k => `${k}: item.${k}`).join(", ")} }));`);
  }
  lines.push(`      }`, "",
    `      return res.status(201).json(${wrapKey ? `{ ${Object.keys(full).map(k => k === wrapKey ? `${k}: result` : `${k}: ${js(full[k])}`).join(", ")} }` : "result"});`);
  return solution(q, contract, camel(parent.name).toLowerCase(), `create${parent.model}`, lines, "fa-create-with-links");
}

// ═══ SP26 PE1-style papers (cinema): ?status filter, seat availability, book seats ═══

// GET /coll?<field>=VALUE  -> 400 "Invalid <field>: x" when missing/not one of the data values
function enumQueryList(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 1 || contract.query.length !== 1) return null;
  const col = colForSegment(data, p[0]);
  const field = contract.query[0];
  const sample = successSample(q);
  if (!col || !col.fields.includes(field) || !sample || !Array.isArray(sample.json) || !sample.json[0]) return null;
  const values = [...new Set(col.docs.map(d => d[field]).filter(v => typeof v === "string"))];
  if (!values.length) return null;
  const e = pickError(errors(q), 400, new RegExp(`Invalid\\s+${field}`, "i"));
  const d = docVar(col.name);
  const props = [];
  for (const k of Object.keys(sample.json[0])) {
    const f = /^_?id$/i.test(k) ? "_id" : matchField(k, col.fields);
    if (!f) return null;
    props.push(`${k}: ${d}.${f}`);
  }
  const lines = [`      const { ${field} } = req.query;`,
    `      const allowed = ${js(values)};`,
    ...guard(`!${field} || !allowed.includes(${field})`, 400, template(e?.message || `Invalid ${field}: x`, data, { named: { [field]: field } })), "",
    `      const ${d}List = await db.${col.model}.find({ ${field} }).lean();`,
    `      const result = ${d}List.map((${d}) => (${objectLiteral(props, "      ")}));`, "",
    `      return res.status(200).json(result);`];
  return solution(q, contract, camel(col.name).toLowerCase(), `get${col.model}s`, lines, "fa-enum-query-list");
}

// seats of the showtime's room + the tickets of that showtime
function seatContext(data, parent) {
  const roomRef = refFields(data, parent).find(r => Object.values(r.target.arrays).some(a => a.fields.includes("_id")));
  if (!roomRef) return null;
  const seatArr = Object.entries(roomRef.target.arrays).find(([, a]) => a.fields.includes("_id"));
  for (const c of Object.values(data.cols)) {
    const fk = refFields(data, c).find(r => r.target === parent);
    const seatField = fk && c.fields.find(f => /seat/i.test(f) && typeof (c.docs[0] || {})[f] === "string");
    if (seatField) return { roomRef, seatArr: seatArr[0], seatInfo: seatArr[1], tickets: c, fk: fk.field, seatField };
  }
  return null;
}

// GET /showtimes/:id/seats -> [{ code, type, status: BOOKED|AVAILABLE }]
function seatAvailability(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^:\w+$/.test(p[1]) || !/seat/i.test(p[2])) return null;
  const parent = colForSegment(data, p[0]);
  const sample = successSample(q);
  const ctx = parent && seatContext(data, parent);
  if (!ctx || !sample || !Array.isArray(sample.json) || !sample.json[0]) return null;
  const r = rules(q);
  const booked = r.match(/(\w+)\s*(?:->|→)\s*if\s+ticket/i)?.[1] || "BOOKED";
  const free = r.match(/(\w+)\s*(?:->|→)\s*otherwise/i)?.[1] || "AVAILABLE";
  const notStatus = r.match(/status\s*(?:≠|!=|is\s+not)\s*(\w+)/i)?.[1];
  const pid = p[1].slice(1), pv = docVar(parent.name), rv = docVar(ctx.roomRef.target.name);
  const props = Object.keys(sample.json[0]).map(k => {
    if (/status/i.test(k)) return `${k}: takenSeats.includes(seat._id) ? ${js(booked)} : ${js(free)}`;
    if (ctx.seatInfo.fields.includes(k)) return `${k}: seat.${k}`;
    return `${k}: seat._id`;
  });
  const pre = parentPrelude(q, data, parent, pid, errors(q));
  const lines = [`      const { ${pid} } = req.params;`, "", ...pre.lines, "",
    `      const ${rv} = await db.${ctx.roomRef.target.model}.findById(${pv}.${ctx.roomRef.field}).lean();`,
    `      const ${docVar(ctx.tickets.name)}List = await db.${ctx.tickets.model}.find({ ${ctx.fk}: ${pid}${notStatus ? `, status: { $ne: ${js(notStatus)} }` : ""} }).lean();`,
    `      const takenSeats = ${docVar(ctx.tickets.name)}List.map((item) => item.${ctx.seatField});`, "",
    `      const result = ((${rv} && ${rv}.${ctx.seatArr}) || []).map((seat) => (${objectLiteral(props, "      ")}));`, "",
    `      return res.status(200).json(result);`];
  return solution(q, contract, camel(parent.name).toLowerCase(), `get${cap(camel(p[2]))}`, lines, "fa-seat-availability");
}

// POST /tickets { showtimeId, seats: [codes] } -> one ticket per seat, VIP surcharge, conflict if booked
function bookSeats(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || p.length !== 1) return null;
  const tickets = colForSegment(data, p[0]);
  const body = requestBody(q);
  if (!tickets || !body) return null;
  const idKey = Object.keys(body).find(k => /Id$/i.test(k));
  const seatsKey = Object.keys(body).find(k => Array.isArray(body[k]));
  if (!idKey || !seatsKey) return null;
  const parent = colForSegment(data, idKey.replace(/Id$/i, ""));
  const ctx = parent && seatContext(data, parent);
  if (!ctx || ctx.tickets !== tickets) return null;
  const errs = errors(q);
  const r = rules(q);
  const eReq = pickError(errs, 400, /required/i);
  const eBooked = pickError(errs, 409, /booked|taken/i);
  const surcharge = r.match(/(\w+)\s+seats?\s+cost\s+(\d+)\s*%\s+more/i);
  // response object after "201 (Created)" (skip arrays in the example line before it)
  const raw = q.rawQuestion || "";
  const cm = raw.match(/\b201\s*\(Created\)/i);
  const ob = cm ? raw.indexOf("{", cm.index) : -1;
  const sampleObj = ob >= 0 ? parseJsonAt(raw, ob) : null;
  const sample = sampleObj ? { status: 201, json: sampleObj } : successSample(q);
  const userRef = refFields(data, tickets).find(x => /user/i.test(x.field));
  const priceField = tickets.fields.find(f => /price|amount/i.test(f));
  const first = tickets.docs[0] || {};
  const statusVal = tickets.statuses.find(s => /^booked$/i.test(s)) || tickets.statuses[0];
  const dateField = tickets.fields.find(f => /At$|date/i.test(f) && typeof first[f] === "string");
  const pv = docVar(parent.name), rv = docVar(ctx.roomRef.target.name);
  const bookedMsg = (eBooked?.message || "Seat A1 already booked").replace(/\b[A-Z]\d+\b/, "${code}");
  const lines = [`      const { ${idKey}, ${seatsKey} } = req.body;`, "",
    ...guard(`!${idKey} || !Array.isArray(${seatsKey}) || ${seatsKey}.length === 0`, 400, js(eReq?.message || `${idKey} and ${seatsKey} required`)),
    ...guard(`!mongoose.Types.ObjectId.isValid(${idKey})`, 400, `\`Invalid ${idKey}: \${${idKey}}\``), "",
    `      const ${pv} = await db.${parent.model}.findById(${idKey}).lean();`,
    ...guard(`!${pv}`, 404, `\`${parent.model} with id = \${${idKey}} not found\``),
    `      const ${rv} = await db.${ctx.roomRef.target.model}.findById(${pv}.${ctx.roomRef.field}).lean();`,
    `      const roomSeats = (${rv} && ${rv}.${ctx.seatArr}) || [];`, "",
    `      // seats must belong to the room`,
    `      for (const code of ${seatsKey}) {`,
    ...guard(`!roomSeats.some((seat) => seat._id === code)`, 400, "`Seat ${code} does not belong to the room`", "        "), `      }`, "",
    `      // reject seats already booked (canceled tickets do not count)`,
    `      const taken = await db.${tickets.model}.find({ ${ctx.fk}: ${idKey}, ${ctx.seatField}: { $in: ${seatsKey} }, status: { $ne: "canceled" } }).lean();`,
    `      if (taken.length) {`, `        const code = taken[0].${ctx.seatField};`,
    `        return res.status(${eBooked?.status || 409}).json({ error: \`${bookedMsg}\` });`, `      }`, "",
    `      const base = ${pv}.price;`,
    `      const items = ${seatsKey}.map((code) => {`,
    `        const seat = roomSeats.find((item) => item._id === code);`,
    surcharge ? `        // ${surcharge[1]} seats cost ${surcharge[2]}% more than base price`
      + `\n        const price = seat.type === ${js(surcharge[1])} ? Math.round(base * ${1 + Number(surcharge[2]) / 100} * 100) / 100 : base;`
      : `        const price = base;`,
    `        return {`, `          ${ctx.fk}: ${idKey},`, `          ${ctx.seatField}: code,`,
    userRef ? `          ${userRef.field}: req.accessUser?._id,` : "",
    priceField ? `          ${priceField}: price,` : "",
    statusVal ? `          status: ${js(statusVal)},` : "",
    dateField ? `          ${dateField}: new Date().toISOString(),` : "",
    ...tickets.fields.filter(f => f === "paymentMethod").map(f => `          ${f}: req.body.${f} || ${js(first[f])},`),
    `        };`, `      });`,
    `      await db.${tickets.model}.insertMany(items);`, "",
    `      const totalAmount = items.reduce((sum, item) => sum + item.${priceField || "price"}, 0);`];
  const out = sample && !Array.isArray(sample.json) ? Object.keys(sample.json).map(k =>
    k === "message" ? `message: ${js(sample.json.message)}` : /count/i.test(k) ? `${k}: items.length` : /total|amount/i.test(k) ? `${k}: totalAmount` : `${k}: null`) : ["count: items.length", "totalAmount"];
  lines.push("", `      return res.status(${sample?.status || 201}).json(${objectLiteral(out, "      ")});`);
  return solution(q, contract, camel(tickets.name).toLowerCase(), `create${tickets.model}s`, lines.filter(l => l !== ""), "fa-book-seats");
}

// ═══ SU25 B1-style: create a booking and decrease the referenced stock (availableTickets) ═══
function createWithStock(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || !p.length || p.length > 2 || p.some(x => x.startsWith(":"))) return null;
  if (p.length === 2 && !/^(create|add|new)$/i.test(p[1])) return null;
  const col = colForSegment(data, p[0]);
  const raw = q.rawQuestion || "";
  const im = raw.match(/\b(?:Input|Request\s+Body)\b[^\n{]*\n?\s*(?=\{)/i);
  const body = im ? parseJsonAt(raw, im.index + im[0].length) : null;
  if (!col || !body || typeof body !== "object") return null;
  const qtyKey = Object.keys(body).find(k => /quantity|qty/i.test(k));
  if (!qtyKey) return null;
  // body key -> stored field (eventId -> event)
  const fieldOf = k => matchField(k, col.fields) || matchField(k.replace(/Id$/, ""), col.fields);
  let stockRef, stockField, refKey;
  for (const k of Object.keys(body)) {
    const f = fieldOf(k);
    const r = f && refFields(data, col).find(x => x.field === f);
    const sf = r && r.target.fields.find(x => /available|stock|remaining/i.test(x) && typeof (r.target.docs[0] || {})[x] === "number");
    if (sf) { stockRef = r; stockField = sf; refKey = k; }
  }
  if (!stockRef || !/decrease|update|subtract|reduce/i.test(raw)) return null;
  const msgAfter = re => (raw.match(re) || [])[1];
  const notFound = msgAfter(new RegExp(`${refKey}[^\\n]*?(?:not\\s+exist|not\\s+found)[^\\n]*?["“]([^"”]+)["”]`, "i")) || `${stockRef.target.model} not found`;
  const notEnough = msgAfter(/(?:greater\s+than|exceeds?|more\s+than)[^\n]*?["“]([^"”]+)["”]/i) || "Not enough stock";
  const t = docVar(stockRef.target.name), v = docVar(col.name);
  const keys = Object.keys(body);
  const lines = [`      const { ${keys.join(", ")} } = req.body;`, "",
    `      const ${t} = mongoose.Types.ObjectId.isValid(${refKey}) ? await db.${stockRef.target.model}.findById(${refKey}) : null;`,
    ...guard(`!${t}`, 404, js(notFound)),
    ...guard(`Number(${qtyKey}) > ${t}.${stockField}`, 400, js(notEnough)), "",
    `      const ${v} = await db.${col.model}.create({`,
    ...keys.map(k => `        ${fieldOf(k) || k}: ${k},`), `      });`, "",
    `      // decrease ${stockField} of the ${singular(stockRef.target.name)} by the booked ${qtyKey}`,
    `      ${t}.${stockField} -= Number(${qtyKey});`, `      await ${t}.save();`, "",
    `      return res.status(201).json(${v});`];
  return solution(q, contract, camel(col.name).toLowerCase(), `create${col.model}`, lines, "fa-create-with-stock");
}

// ═══ FA25-style papers (orders + items + product stock, snake_case fields) ═══
// order collection: embedded items that reference a product with price + stock
function orderCtx(data, col) {
  if (!col) return null;
  for (const [arr, info] of Object.entries(col.arrays)) {
    const item0 = ((col.docs[0] || {})[arr] || [])[0] || {};
    for (const sub of info.fields) {
      if (sub === "_id" || !/(?:_id|Id)$/.test(sub)) continue;
      const target = colByIdValue(data, item0[sub], sub.replace(/_id$/, "Id"));
      const stock = target && target.fields.find(f => /stock|quantity|available/i.test(f) && typeof (target.docs[0] || {})[f] === "number");
      const price = target && target.fields.find(f => /price/i.test(f) && typeof (target.docs[0] || {})[f] === "number");
      if (!target || !stock || !price) continue;
      const qty = info.fields.find(f => /quantity|qty/i.test(f)) || "quantity";
      const first = col.docs[0] || {};
      return {
        arr, sub, target, stock, price, qty,
        itemPrice: info.fields.find(f => f !== qty && /price/i.test(f)),
        itemTotal: info.fields.find(f => /total|amount|subtotal/i.test(f)),
        total: col.fields.find(f => /total|amount/i.test(f) && typeof first[f] === "number"),
        date: col.fields.find(f => /date|At$/.test(f) && first[f] && typeof first[f] === "object"),
        owner: refFields(data, col)[0],
        name: displayOf(target),
      };
    }
  }
  return null;
}
const orderCols = data => Object.values(data.cols).map(c => ({ c, ctx: orderCtx(data, c) })).filter(x => x.ctx);

// GET /owners/:id/orders -> orders with items shown as { product: name, quantity, total }
function ownerOrders(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^:\w+$/.test(p[1])) return null;
  const col = colForSegment(data, p[2]);
  const ctx = orderCtx(data, col);
  const sample = successSample(q) || (() => { const raw = q.rawQuestion || ""; const m = raw.match(/\b200\b[^\n]*\n?/); const at = m ? raw.indexOf("[", m.index) : -1; const j = at >= 0 ? parseJsonAt(raw, at) : null; return j ? { status: 200, json: j } : null; })();
  if (!ctx || !ctx.owner || !sample || !Array.isArray(sample.json) || !sample.json[0]) return null;
  const o = docVar(col.name), pid = p[1].slice(1);
  const props = [];
  for (const [k, v] of Object.entries(sample.json[0])) {
    if (k === ctx.arr && Array.isArray(v) && v[0]) {
      const sub = Object.keys(v[0]).map(sk => ctx.target && lc(sk) === lc(singular(ctx.target.name)) ? `${sk}: item.${ctx.sub}?.${ctx.name}` : `${sk}: item.${matchField(sk, col.arrays[ctx.arr].fields) || sk}`);
      props.push(`${k}: (${o}.${k} || []).map((item) => ({ ${sub.join(", ")} }))`);
    } else props.push(`${k}: ${o}.${matchField(k, ["_id", ...col.fields]) || k}`);
  }
  const eEmpty = pickError(errors(q), 404, /no .*found|not found/i);
  const lines = [`      const { ${pid} } = req.params;`, "",
    `      const ${o}List = mongoose.Types.ObjectId.isValid(${pid})`,
    `        ? await db.${col.model}.find({ ${ctx.owner.field}: ${pid} }).populate("${ctx.arr}.${ctx.sub}", "${ctx.name}").lean()`,
    `        : [];`,
    ...guard(`${o}List.length === 0`, 404, js(eEmpty?.message || "Not found")), "",
    `      const result = ${o}List.map((${o}) => (${objectLiteral(props, "      ")}));`, "",
    `      return res.status(200).json(result);`];
  return solution(q, contract, camel(col.name).toLowerCase(), `get${col.model}sBy${cap(camel(p[0]))}`, lines, "fa-owner-orders");
}

// GET report: total quantity sold per product across all orders, sorted desc
function itemSalesReport(q, contract, data) {
  if (contract.method !== "GET" || contract.params.length || !/report|sales|ranking/i.test(contract.endpoint)) return null;
  const raw = q.rawQuestion || "";
  const m = raw.match(/\b200\b[^\n]*/);
  const at = m ? raw.indexOf("[", m.index) : -1;
  const json = at >= 0 ? parseJsonAt(raw, at) : null;
  const found = orderCols(data)[0];
  if (!found || !Array.isArray(json) || !json[0]) return null;
  const { c, ctx } = found;
  const project = { _id: 0 };
  for (const k of Object.keys(json[0])) {
    if (/quantity|sold|total/i.test(k)) project[k] = "$total";
    else if (lc(k).startsWith(lc(singular(ctx.target.name))) || /name/i.test(k)) project[k] = `$product.${ctx.name}`;
    else return null;
  }
  const sortKey = Object.keys(project).find(k => project[k] === "$total");
  const lines = [`      const result = await db.${c.model}.aggregate([`,
    `        { $unwind: "$${ctx.arr}" },`,
    `        { $group: { _id: "$${ctx.arr}.${ctx.sub}", total: { $sum: "$${ctx.arr}.${ctx.qty}" } } },`,
    `        { $lookup: { from: db.${ctx.target.model}.collection.name, localField: "_id", foreignField: "_id", as: "product" } },`,
    `        { $unwind: "$product" },`,
    `        { $project: { ${Object.entries(project).map(([k, v]) => `${k}: ${v === 0 ? 0 : js(v)}`).join(", ")} } },`,
    `        { $sort: { ${sortKey}: -1 } },`, `      ]);`, "",
    `      return res.status(200).json(result);`];
  const name = (parts(contract.endpoint).pop() || "report").replace(/-(\w)/g, (x, ch) => ch.toUpperCase());
  return solution(q, contract, "report", `get${cap(name)}Report`, lines, "fa-item-sales-report");
}

// shared checks for order items: product exists + enough stock
function itemChecks(ctx, errs, indent = "      ") {
  // match on the message itself (labels like "items (product_id, quantity)" would mislead)
  const byMsg = (st, re) => errs.find(e => e.status === st && re.test(e.message));
  const eProd = byMsg(404, new RegExp(singular(ctx.target.name), "i")) || byMsg(404, /product|item/i);
  const eStock = byMsg(400, /insufficient|stock|not enough|exceed/i);
  const t = docVar(ctx.target.name);
  return [`${indent}const ${t}ById = new Map();`,
    `${indent}for (const item of items) {`,
    `${indent}  const ${t} = mongoose.Types.ObjectId.isValid(item.${ctx.sub}) ? await db.${ctx.target.model}.findById(item.${ctx.sub}) : null;`,
    ...guard(`!${t}`, 404, js(eProd?.message || "Product not found"), indent + "  "),
    ...guard(`${t}.${ctx.stock} < Number(item.${ctx.qty})`, 400, js(eStock?.message || "Insufficient stock"), indent + "  "),
    `${indent}  ${t}ById.set(String(item.${ctx.sub}), ${t});`, `${indent}}`];
}
function orderItemsBuild(ctx, indent = "      ") {
  const t = docVar(ctx.target.name);
  return [`${indent}const orderItems = items.map((item) => {`,
    `${indent}  const ${t} = ${t}ById.get(String(item.${ctx.sub}));`,
    `${indent}  return {`, `${indent}    ${ctx.sub}: item.${ctx.sub},`, `${indent}    ${ctx.qty}: Number(item.${ctx.qty}),`,
    ctx.itemPrice ? `${indent}    ${ctx.itemPrice}: ${t}.${ctx.price},` : "",
    ctx.itemTotal ? `${indent}    ${ctx.itemTotal}: ${t}.${ctx.price} * Number(item.${ctx.qty}),` : "",
    `${indent}  };`, `${indent}});`,
    `${indent}const ${ctx.total || "totalAmount"} = orderItems.reduce((sum, item) => sum + ${ctx.itemTotal ? `item.${ctx.itemTotal}` : `${t}ById.get(String(item.${ctx.sub})).${ctx.price} * item.${ctx.qty}`}, 0);`].filter(Boolean);
}

// POST /orders -> check owner, items, stock; save prices + total; decrease stock
function createOrderWithStock(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || !p.length || p.length > 2 || p.some(x => x.startsWith(":"))) return null;
  const col = colForSegment(data, p[0]);
  const ctx = orderCtx(data, col);
  const body = requestBody(q);
  if (!ctx || !body || !Array.isArray(body[ctx.arr]) || !/stock/i.test(q.rawQuestion || "")) return null;
  const errs = errors(q);
  const raw = q.rawQuestion || "";
  const cm = raw.match(/\b201\b[^\n]*/);
  const ob = cm ? raw.indexOf("{", cm.index) : -1;
  const sample = ob >= 0 ? parseJsonAt(raw, ob) : null;
  const eOwner = ctx.owner && pickError(errs, 404, new RegExp(ctx.owner.target.model, "i"));
  const eItems = pickError(errs, 400, /items?\s+required|required/i);
  const o = docVar(col.name), t = docVar(ctx.target.name), ow = ctx.owner && docVar(ctx.owner.target.name);
  const others = Object.keys(body).filter(k => k !== ctx.arr && (!ctx.owner || k !== ctx.owner.field));
  const pending = col.statuses.find(s => /pending|new/i.test(s));
  const lines = [`      const { ${[ctx.owner?.field, `${ctx.arr}: bodyItems`, ...others].filter(Boolean).join(", ")} } = req.body;`, ""];
  if (ctx.owner) lines.push(`      const ${ow} = mongoose.Types.ObjectId.isValid(${ctx.owner.field}) ? await db.${ctx.owner.target.model}.findById(${ctx.owner.field}).lean() : null;`,
    ...guard(`!${ow}`, 404, js(eOwner?.message || `${ctx.owner.target.model} not found`)), "");
  lines.push(`      const items = Array.isArray(bodyItems) ? bodyItems : [];`,
    ...guard(`items.length === 0 || items.some((item) => !item.${ctx.sub} || !item.${ctx.qty})`, 400, js(eItems?.message || "Items required")), "",
    ...itemChecks(ctx, errs), "", ...orderItemsBuild(ctx), "",
    `      const ${o} = await db.${col.model}.create({`,
    ctx.owner ? `        ${ctx.owner.field},` : "", `        ${ctx.arr}: orderItems,`, `        ${ctx.total || "totalAmount"},`,
    ...others.map(k => `        ${k},`), pending ? `        status: ${js(pending)},` : "", ctx.date ? `        ${ctx.date}: new Date(),` : "", `      });`, "",
    `      // decrease stock`, `      const updated = [];`,
    `      for (const item of orderItems) {`, `        const ${t} = ${t}ById.get(String(item.${ctx.sub}));`,
    `        ${t}.${ctx.stock} -= item.${ctx.qty};`, `        await ${t}.save();`, `        updated.push(${t});`, `      }`, "");
  const props = sample ? Object.entries(sample).map(([k, v]) => {
    if (k === "message") return `message: ${js(v)}`;
    if (/_?id$/i.test(k)) return `${k}: ${o}._id`;
    if (Array.isArray(v) && v[0]) return `${k}: updated.map((item) => ({ ${Object.keys(v[0]).map(sk => `${sk}: item.${sk}`).join(", ")} }))`;
    if (/total|amount/i.test(k)) return `${k}: ${ctx.total || "totalAmount"}`;
    return `${k}: ${o}.${k}`;
  }) : [`${col.name.replace(/s$/, "")}: ${o}`];
  lines.push(`      return res.status(201).json(${objectLiteral(props, "      ")});`);
  return solution(q, contract, camel(col.name).toLowerCase(), `create${col.model}`, lines.filter(l => l !== ""), "fa-create-order-stock");
}

// PUT /orders/:id { items } only while status is Pending: restore old stock, check, subtract, recalc total
function updateOrderItems(q, contract, data) {
  const p = parts(contract.endpoint);
  if (!["PUT", "PATCH"].includes(contract.method) || p.length !== 2 || !/^:\w+$/.test(p[1])) return null;
  const col = colForSegment(data, p[0]);
  const ctx = orderCtx(data, col);
  if (!ctx) return null;
  const errs = errors(q);
  const raw = q.rawQuestion || "";
  const allowed = raw.match(/status\s*={2,3}\s*["']([^"']+)["']/)?.[1] || col.statuses.find(s => /pending/i.test(s));
  if (!allowed) return null;
  const eNF = pickError(errs, 404, /not found/i), eItems = pickError(errs, 400, /required/i), eStatus = pickError(errs, 409, /status|denied/i);
  const m = raw.match(/\b200\b[^\n]*/);
  const ob = m ? raw.indexOf("{", m.index) : -1;
  const sample = ob >= 0 ? parseJsonAt(raw, ob) : null;
  const id = p[1].slice(1), o = docVar(col.name), t = docVar(ctx.target.name);
  const lines = [`      const { ${id} } = req.params;`, `      const items = Array.isArray(req.body.${ctx.arr}) ? req.body.${ctx.arr} : [];`, "",
    `      const ${o} = mongoose.Types.ObjectId.isValid(${id}) ? await db.${col.model}.findById(${id}) : null;`,
    ...guard(`!${o}`, 404, js(eNF?.message || "Not found")),
    ...guard(`items.length === 0 || items.some((item) => !item.${ctx.sub} || !item.${ctx.qty})`, 400, js(eItems?.message || "Items required")),
    ...guard(`${o}.status !== ${js(allowed)}`, eStatus?.status || 409, js(eStatus?.message || "Update denied")), "",
    `      // give back the stock of the old items`,
    `      for (const old of ${o}.${ctx.arr}) {`,
    `        await db.${ctx.target.model}.updateOne({ _id: old.${ctx.sub} }, { $inc: { ${ctx.stock}: old.${ctx.qty} } });`, `      }`, "",
    ...itemChecks(ctx, errs).map(l => l.replace(/return res\.status\((\d+)\)/, "await restoreOld(); return res.status($1)")), "",
    ...orderItemsBuild(ctx), "",
    `      for (const item of orderItems) {`, `        const ${t} = ${t}ById.get(String(item.${ctx.sub}));`,
    `        ${t}.${ctx.stock} -= item.${ctx.qty};`, `        await ${t}.save();`, `      }`,
    `      ${o}.${ctx.arr} = orderItems;`, `      ${o}.${ctx.total || "totalAmount"} = ${ctx.total || "totalAmount"};`, `      await ${o}.save();`, "",
    `      return res.status(200).json(${sample ? `{ ${Object.entries(sample).map(([k, v]) => k === "message" ? `message: ${js(v)}` : `${k}: ${ctx.total || "totalAmount"}`).join(", ")} }` : o});`];
  // if a check fails after restoring, take the old stock back again
  const restore = [`      const restoreOld = async () => {`,
    `        for (const old of ${o}.${ctx.arr}) {`,
    `          await db.${ctx.target.model}.updateOne({ _id: old.${ctx.sub} }, { $inc: { ${ctx.stock}: -old.${ctx.qty} } });`, `        }`, `      };`];
  const at = lines.findIndex(l => l.includes("// give back the stock"));
  lines.splice(at, 0, ...restore, "");
  return solution(q, contract, camel(col.name).toLowerCase(), `update${col.model}Items`, lines, "fa-update-order-items");
}

// ═══ SU25 B5-style papers: type-only samples ("String", "ObjectId"), DD/MM/YYYY HH:mm dates, seats inside showtimes ═══
const DATE_FMT_HELPER = `
// DD/MM/YYYY HH:mm
const formatDate = (value) => {
  const d = new Date(value);
  const pad = (n) => String(n).padStart(2, "0");
  return \`\${pad(d.getDate())}/\${pad(d.getMonth() + 1)}/\${d.getFullYear()} \${pad(d.getHours())}:\${pad(d.getMinutes())}\`;
};
`;
// the JSON block after "Body:" (or the first one after "Response")
function bodySample(q, after = /Response/i) {
  const raw = q.rawQuestion || "";
  const m = raw.match(after);
  if (!m) return null;
  const b = raw.slice(m.index).match(/Body\s*:?/i);
  const from = m.index + (b ? b.index : 0);
  const at = raw.slice(from).search(/[[{]/);
  // type words (Number, ObjectId) become strings so the sample parses; replace only inside the block
  return at < 0 ? null : parseJsonAt(raw.slice(from + at).replace(/:\s*(Number|Boolean|ObjectId)\b/g, ': "$1"'), 0);
}
const DATE_FMT_UTC = DATE_FMT_HELPER.replace("// DD/MM/YYYY HH:mm", "// DD/MM/YYYY HH:mm (UTC, as the paper says)").replace(/get(Date|Month|FullYear|Hours|Minutes)\(\)/g, "getUTC$1()");
const dateHelper = q => /\bUTC\b/.test(q.rawQuestion || "") ? DATE_FMT_UTC : DATE_FMT_HELPER;
const isDateFmt = v => typeof v === "string" && /DD\/MM\/YYYY/i.test(v);
// embedded array items of a doc -> only the sample's keys, optionally only "available" ones
function seatList(expr, arrSample, q, info) {
  const keys = Object.keys(arrSample || {});
  const onlyAvail = /only\s+the\s+["“]?available/i.test(q.rawQuestion || "");
  const st = info && info.statuses.find(s => /available/i.test(s));
  return `(${expr} || [])${onlyAvail && st ? `.filter((seat) => seat.status === ${js(st)})` : ""}.map((seat) => ({ ${keys.map(k => `${k}: seat.${k}`).join(", ")} }))`;
}

// GET /showtimes/:movieId  (param is a reference field, not the collection's own id)
function listByRefParam(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 2 || !/^:\w+$/.test(p[1])) return null;
  const col = colForSegment(data, p[0]);
  const param = p[1].slice(1);
  if (!col || !col.fields.includes(param) || !refFields(data, col).some(r => r.field === param)) return null;
  const sample = bodySample(q);
  if (!Array.isArray(sample) || !sample[0]) return null;
  const v = docVar(col.name);
  const pops = [], props = [];
  for (const [k, val] of Object.entries(sample[0])) {
    if (Array.isArray(val) && col.arrays[k]) { props.push(`${k}: ${seatList(`${v}.${k}`, val[0], q, col.arrays[k])}`); continue; }
    if (isDateFmt(val) && col.fields.includes(k)) { props.push(`${k}: formatDate(${v}.${k})`); continue; }
    if (k === "_id" || col.fields.includes(k)) { props.push(`${k}: ${v}.${k}`); continue; }
    const r = refFields(data, col).find(x => lc(k).startsWith(lc(singular(x.target.name))) && x.target.fields.includes(lc(k.slice(singular(x.target.name).length))));
    if (!r) return null;
    const f = lc(k.slice(singular(r.target.name).length));
    pops.push(`.populate("${r.field}", "${f}")`);
    props.push(`${k}: ${v}.${r.field}?.${f}`);
  }
  const notFound = (q.rawQuestion || "").match(/404[^:\n]*:\s*([^\n]+)/)?.[1]?.trim().replace(/\.$/, "") || "Not found";
  const lines = [`      const { ${param} } = req.params;`, "",
    ...(/400[^\n]*(?:valid|ObjectId)/i.test(q.rawQuestion || "")
      ? [...guard(`!mongoose.Types.ObjectId.isValid(${param})`, 400, js(`Invalid ${param}`)), "",
        `      const ${v}List = await db.${col.model}.find({ ${param} })${pops.join("")}.lean();`]
      : [`      const ${v}List = mongoose.Types.ObjectId.isValid(${param})`,
        `        ? await db.${col.model}.find({ ${param} })${pops.join("")}.lean()`, `        : [];`]),
    ...guard(`${v}List.length === 0`, 404, js(notFound)), "",
    `      const result = ${v}List.map((${v}) => (${objectLiteral(props, "      ")}));`, "",
    `      return res.status(200).json(result);`];
  return solution(q, contract, camel(col.name).toLowerCase(), `get${col.model}sBy${cap(param)}`, lines, "fa-list-by-ref-param", dateHelper(q));
}

// GET /ticket/:userId -> { userId, ticketInfo: [...from ticket, showtime, movie], totalAmount }
function ownerSummary(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 2 || !/^:\w+$/.test(p[1])) return null;
  const col = colForSegment(data, p[0]);
  const param = p[1].slice(1);
  const sample = bodySample(q);
  if (!col || !col.fields.includes(param) || !sample || Array.isArray(sample)) return null;
  const arrKey = Object.keys(sample).find(k => Array.isArray(sample[k]));
  const sumKey = Object.keys(sample).find(k => /total|amount|sum/i.test(k) && !Array.isArray(sample[k]));
  if (!arrKey || !sample[arrKey][0]) return null;
  const v = docVar(col.name);
  const refs = refFields(data, col);
  const sumField = col.fields.find(f => /total|price|amount/i.test(f) && typeof (col.docs[0] || {})[f] === "number");
  const pops = {}, items = [];
  for (const k of Object.keys(sample[arrKey][0])) {
    if (col.fields.includes(k)) {
      const r = refs.find(x => x.field === k);
      items.push(`${k}: ${r ? `${v}.${k}?._id || ${v}.${k}` : `${v}.${k}`}`); continue;
    }
    // one hop further: showtimeId.movieId / movie title
    let done = false;
    for (const r1 of refs) {
      if (r1.field === param) continue;
      const r2s = refFields(data, r1.target);
      const r2 = r2s.find(x => x.field === k) || r2s.find(x => lc(k).startsWith(lc(singular(x.target.name))));
      if (!r2) continue;
      const tf = r2.field === k ? null : lc(k.slice(singular(r2.target.name).length));
      if (tf && !r2.target.fields.includes(tf)) continue;
      const node = (pops[r1.field] = pops[r1.field] || new Set());
      node.add(`${r2.field}${tf ? ":" + tf : ""}`);
      items.push(`${k}: ${tf ? `${v}.${r1.field}?.${r2.field}?.${tf}` : `${v}.${r1.field}?.${r2.field}?._id || ${v}.${r1.field}?.${r2.field}`}`);
      done = true; break;
    }
    if (!done) return null;
  }
  const popLines = Object.entries(pops).map(([f, set]) => {
    const sub = [...set].map(x => x.split(":"));
    const nested = sub.filter(x => x[1]);
    return nested.length
      ? `        .populate({ path: "${f}", populate: { path: "${nested[0][0]}", select: "${nested.map(x => x[1]).join(" ")}" } })`
      : `        .populate("${f}")`;
  });
  const notFound = (q.rawQuestion || "").match(/404[^:\n]*:\s*([^\n]+)/)?.[1]?.trim().replace(/\.$/, "") || "Not found";
  const top = Object.keys(sample).map(k => k === arrKey ? `${k}: items` : k === sumKey ? `${k}: items.reduce((sum, item) => sum + (item.${sumField} || 0), 0)` : `${k}: ${param}`);
  const lines = [`      const { ${param} } = req.params;`, "",
    `      const ${v}List = mongoose.Types.ObjectId.isValid(${param})`, `        ? await db.${col.model}.find({ ${param} })`, ...popLines, `          .lean()`, `        : [];`,
    ...guard(`${v}List.length === 0`, 404, js(notFound)), "",
    `      const items = ${v}List.map((${v}) => (${objectLiteral(items, "      ")}));`, "",
    `      return res.status(200).json(${objectLiteral(top, "      ")});`];
  return solution(q, contract, camel(col.name).toLowerCase(), `get${col.model}sBy${cap(param)}`, lines, "fa-owner-summary");
}

// GET /theaters -> each theater with its showtimes (array of ids) populated + movie of each showtime
function listWithRefArray(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 1) return null;
  const col = colForSegment(data, p[0]);
  const sample = bodySample(q);
  if (!col || !Array.isArray(sample) || !sample[0]) return null;
  const arrKey = Object.keys(sample[0]).find(k => Array.isArray(sample[0][k]) && refFields(data, col).some(r => r.field === k && r.many));
  if (!arrKey) return null;
  const ref = refFields(data, col).find(r => r.field === arrKey);
  const child = ref.target, c = docVar(child.name), v = docVar(col.name);
  const subRefs = refFields(data, child);
  let subPop = null;
  const childProps = [];
  for (const [k, val] of Object.entries(sample[0][arrKey][0] || {})) {
    if (/Id$/.test(k) && lc(k) === lc(singular(child.name) + "Id")) { childProps.push(`${k}: ${c}._id`); continue; }
    if (Array.isArray(val) && child.arrays[k]) { childProps.push(`${k}: ${seatList(`${c}.${k}`, val[0], q, child.arrays[k])}`); continue; }
    if (isDateFmt(val) && child.fields.includes(k)) { childProps.push(`${k}: formatDate(${c}.${k})`); continue; }
    if (child.fields.includes(k)) { childProps.push(`${k}: ${c}.${k}`); continue; }
    // field of the child's reference (movie title / duration)
    const r = subRefs.find(x => x.target.fields.includes(k) || x.target.fields.some(f => lc(k).endsWith(lc(f))));
    if (!r) return null;
    const f = r.target.fields.includes(k) ? k : r.target.fields.find(ff => lc(k).endsWith(lc(ff)));
    subPop = subPop || { path: r.field, sel: new Set() };
    subPop.sel.add(f);
    childProps.push(`${k}: ${c}.${r.field}?.${f}`);
  }
  const props = [];
  for (const [k, val] of Object.entries(sample[0])) {
    if (k === arrKey) { props.push(`${k}: (${v}.${k} || []).filter(Boolean).map((${c}) => (${objectLiteral(childProps, "        ")}))`); continue; }
    if (k === "_id" || col.fields.includes(k)) { props.push(`${k}: ${v}.${k}`); continue; }
    // "address, city" -> join sub-fields of an embedded object
    const obj = col.fields.find(f => (col.docs[0] || {})[f] && typeof col.docs[0][f] === "object" && !Array.isArray(col.docs[0][f]) && !oid(col.docs[0][f]));
    const subs = typeof val === "string" ? val.split(/\s*,\s*/) : [];
    if (obj && subs.length > 1 && subs.every(sname => (col.docs[0][obj] || {})[sname] !== undefined)) {
      props.push(`${k}: [${subs.map(sname => `${v}.${obj}?.${sname}`).join(", ")}].filter(Boolean).join(", ")`); continue;
    }
    return null;
  }
  const lines = [`      const ${v}List = await db.${col.model}.find()`,
    `        .populate({ path: "${arrKey}"${subPop ? `, populate: { path: "${subPop.path}", select: "${[...subPop.sel].join(" ")}" }` : ""} })`,
    `        .lean();`, "",
    `      const result = ${v}List.map((${v}) => (${objectLiteral(props, "      ")}));`, "",
    `      return res.status(200).json(result);`];
  return solution(q, contract, camel(col.name).toLowerCase(), `get${col.model}s`, lines, "fa-list-with-ref-array", dateHelper(q));
}

// POST /tickets { userId, showtimeId, seats: [{ seatNumber, type, price, discount }] } -> book seats inside the showtime
function bookEmbeddedSeats(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || p.length !== 1) return null;
  const col = colForSegment(data, p[0]);
  const raw = q.rawQuestion || "";
  const rb = raw.match(/Request\s+Body\s*:?/i);
  const body = rb ? parseJsonAt(raw.slice(rb.index + raw.slice(rb.index).search(/[{[]/)).replace(/:\s*(Number|Boolean|ObjectId)\b/g, ': "$1"'), 0) : null;
  if (!col || !body) return null;
  const seatsKey = Object.keys(body).find(k => Array.isArray(body[k]));
  const refs = refFields(data, col).filter(r => Object.keys(body).includes(r.field));
  const show = refs.find(r => r.target.arrays[seatsKey]);
  if (!seatsKey || !show || !/seat|spot/i.test(seatsKey)) return null;
  const seatInfo = show.target.arrays[seatsKey];
  const avail = seatInfo.statuses.find(s => /available/i.test(s)) || "available";
  const bookedSt = seatInfo.statuses.find(s => /booked/i.test(s)) || "booked";
  const types = (raw.match(/type\s*:\s*Either\s+(\w+)\s+or\s+(\w+)/i) || []).slice(1);
  const seatKeys = Object.keys(body[seatsKey][0] || {});
  const numKey = seatKeys.find(k => /seat|spot/i.test(k)) || "seatNumber";
  const unit = cap(singular(seatsKey));
  const totalField = col.fields.find(f => /total/i.test(f)) || "totalPrice";
  const timeField = col.fields.find(f => /(?:Time|Date|At)$/.test(f) && !/Id$/.test(f));
  const respKey = (raw.match(/"message"\s*:\s*"[^"]*"\s*,\s*"(\w+)"/) || [])[1] || singular(col.name);
  const message = (raw.match(/"message"\s*:\s*"([^"]+)"/) || [])[1] || "Created";
  const v = docVar(col.name), sv = docVar(show.target.name);
  const ids = refs.map(r => r.field);
  const lines = [`      const { ${[...ids, seatsKey].join(", ")} } = req.body;`, "",
    `      // input validation`,
    ...guard(ids.map(f => `!mongoose.Types.ObjectId.isValid(${f})`).join(" || "), 400, js("Invalid input: invalid " + ids.join(" or "))),
    ...guard(`!Array.isArray(${seatsKey}) || ${seatsKey}.length === 0`, 400, js(`Invalid input: ${seatsKey} must be a non-empty array`)),
    `      for (const seat of ${seatsKey}) {`,
    ...guard(`typeof seat.${numKey} !== "string" || seat.${numKey}.trim() === ""`, 400, js(`Invalid seat data: ${numKey} is required`), "        "),
    types.length ? guard(`!${js(types)}.includes(seat.type)`, 400, js(`Invalid seat data: type must be ${types.join(" or ")}`), "        ").join("\n") : "",
    ...guard(`typeof seat.price !== "number" || seat.price <= 0`, 400, js("Invalid seat data: price must be a positive number"), "        "),
    ...guard(`seat.discount !== undefined && (typeof seat.discount !== "number" || seat.discount < 0)`, 400, js("Invalid seat data: discount must be a non-negative number"), "        "),
    `      }`, ""];
  for (const r of refs) {
    const t = docVar(r.target.name);
    lines.push(`      const ${t} = await db.${r.target.model}.findById(${r.field});`,
      ...guard(`!${t}`, 404, js(`${r.target.model} not found`)));
  }
  lines.push("", `      // every requested seat must exist and be ${avail}`,
    `      for (const seat of ${seatsKey}) {`,
    `        const found = ${sv}.${seatsKey}.find((item) => item.${numKey} === seat.${numKey});`,
    ...guard(`!found || found.status !== ${js(avail)}`, 409, `\`${unit} \${seat.${numKey}} is already booked or invalid\``, "        "), `      }`, "",
    `      const formattedSeats = ${seatsKey}.map((seat) => ({`,
    `        ${numKey}: seat.${numKey},`, `        price: seat.price,`,
    `        details: { type: seat.type, discount: seat.discount ?? 0 },`, `      }));`,
    `      // ${totalField} = sum of (price - discount)`,
    `      const ${totalField} = formattedSeats.reduce((sum, seat) => sum + seat.price - seat.details.discount, 0);`, "",
    `      const ${v} = await db.${col.model}.create({`, ...ids.map(f => `        ${f},`), `        ${seatsKey}: formattedSeats,`, `        ${totalField},`,
    timeField ? `        ${timeField}: new Date(),` : "", `      });`, "",
    `      // mark the seats as ${bookedSt} in the showtime`,
    `      for (const seat of ${seatsKey}) {`,
    `        const found = ${sv}.${seatsKey}.find((item) => item.${numKey} === seat.${numKey});`,
    `        found.status = ${js(bookedSt)};`, `      }`, `      await ${sv}.save();`, "",
    `      return res.status(201).json({ message: ${js(message)}, ${respKey}: ${v} });`);
  return solution(q, contract, camel(col.name).toLowerCase(), `create${col.model}`, lines.filter(l => l !== ""), "fa-book-embedded-seats");
}

// ═══ Gym (đề tự ôn 3) = SU25 B5 with other names: owner summary under /<col>/<owner>/:ownerId,
//     parent list with children found through the child's reference, cancel a booking ═══

// item key -> expression on child doc c: own field, "<arr>Count", or a field one / two references away
function hopKey(k, col, data, c, pops) {
  if (lc(k) === lc(singular(col.name) + "Id") || k === "_id") return `${c}._id`;
  const r0 = refFields(data, col).find(r => r.field === k);
  if (r0) return `${c}.${k}?._id || ${c}.${k}`;
  if (col.fields.includes(k)) return `${c}.${k}`;
  const cnt = k.match(/^(\w+?)Count$/);
  const arr = cnt && Object.keys(col.arrays).find(a => lc(singular(a)) === lc(cnt[1]) || lc(a) === lc(cnt[1]));
  if (arr) return `(${c}.${arr} || []).length`;
  const avail = k.match(/^available(\w+)$/i);
  const arr2 = avail && Object.keys(col.arrays).find(a => lc(a) === lc(avail[1]));
  if (arr2) {
    const st = col.arrays[arr2].statuses.find(x => /available/i.test(x)) || "available";
    return `(${c}.${arr2} || []).filter((item) => item.status === ${js(st)}).length`;
  }
  // courseTitle / category / duration: a field of a referenced doc, one or two hops away
  for (const r1 of refFields(data, col)) {
    if (r1.many) continue;
    const pre = lc(singular(r1.target.name));
    const f = r1.target.fields.find(x => x === k) || (lc(k).startsWith(pre) && r1.target.fields.find(x => lc(x) === lc(k).slice(pre.length)));
    if (f) { (pops[r1.field] = pops[r1.field] || { sel: new Set(), sub: {} }).sel.add(f); return `${c}.${r1.field}?.${f}`; }
    for (const r2 of refFields(data, r1.target)) {
      if (r2.many) continue;
      const pre2 = lc(singular(r2.target.name));
      const f2 = r2.target.fields.find(x => x === k) || (lc(k).startsWith(pre2) && r2.target.fields.find(x => lc(x) === lc(k).slice(pre2.length)));
      if (!f2) continue;
      const node = (pops[r1.field] = pops[r1.field] || { sel: new Set(), sub: {} });
      node.sel.add(r2.field);
      (node.sub[r2.field] = node.sub[r2.field] || new Set()).add(f2);
      return `${c}.${r1.field}?.${r2.field}?.${f2}`;
    }
  }
  return null;
}
const hopPopulate = (pops, indent = "        ") => Object.entries(pops).map(([f, p]) => {
  const subs = Object.entries(p.sub);
  return subs.length
    ? `${indent}.populate({ path: "${f}", select: "${[...p.sel].join(" ")}", populate: [${subs.map(([f2, s2]) => `{ path: "${f2}", select: "${[...s2].join(" ")}" }`).join(", ")}] })`
    : `${indent}.populate("${f}", "${[...p.sel].join(" ")}")`;
});

// GET /enrollments/member/:memberId -> { memberId, memberName, enrollments: [...], totalAmount }
function ownerSummaryNested(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^:\w+$/.test(p[2])) return null;
  const col = colForSegment(data, p[0]);
  const param = p[2].slice(1);
  if (!col || lc(p[1] + "Id") !== lc(param) || !col.fields.includes(param)) return null;
  const ownerRef = refFields(data, col).find(r => r.field === param);
  const sample = bodySample(q);
  if (!ownerRef || !sample || Array.isArray(sample)) return null;
  const arrKey = Object.keys(sample).find(k => Array.isArray(sample[k]));
  if (!arrKey || !sample[arrKey][0]) return null;
  const owner = ownerRef.target, ov = docVar(owner.name), c = docVar(col.name);
  const sumField = col.fields.find(f => /total|price|amount/i.test(f) && typeof (col.docs[0] || {})[f] === "number");
  const pops = {}, items = [];
  for (const k of Object.keys(sample[arrKey][0])) {
    const e = hopKey(k, col, data, c, pops);
    if (!e) return null;
    items.push(`${k}: ${e}`);
  }
  const top = [];
  for (const k of Object.keys(sample)) {
    if (k === arrKey) { top.push(`${k}: items`); continue; }
    if (k === param) { top.push(`${k}: ${ov}._id`); continue; }
    if (/total|amount|sum/i.test(k) && sumField) { top.push(`${k}: ${c}List.reduce((sum, ${c}) => sum + (${c}.${sumField} || 0), 0)`); continue; }
    const pre = lc(singular(owner.name));
    const f = lc(k).startsWith(pre) && owner.fields.find(x => lc(x) === lc(k).slice(pre.length));
    if (!f) return null;
    top.push(`${k}: ${ov}.${f}`);
  }
  const raw = String(q.rawQuestion || "");
  const ownerMsg = raw.match(new RegExp(`404[^:\\n]*:\\s*(${owner.model}[^\\n.(]*not found)`, "i"))?.[1]?.trim() || `${owner.model} not found`;
  const emptyMsg = raw.match(/404[^:\n]*:\s*(No [^\n.(]+)/i)?.[1]?.trim();
  const lines = [`      const { ${param} } = req.params;`, "",
    `      const ${ov} = mongoose.Types.ObjectId.isValid(${param}) ? await db.${owner.model}.findById(${param}).lean() : null;`,
    ...guard(`!${ov}`, 404, js(ownerMsg)), "",
    `      const ${c}List = await db.${col.model}.find({ ${param} })`, ...hopPopulate(pops), `        .lean();`,
    ...(emptyMsg ? guard(`${c}List.length === 0`, 404, js(emptyMsg)) : []), "",
    `      const items = ${c}List.map((${c}) => (${objectLiteral(items, "      ")}));`, "",
    `      return res.status(200).json(${objectLiteral(top, "      ")});`];
  return solution(q, contract, camel(col.name).toLowerCase(), `get${col.model}sOf${owner.model}`, lines, "fa-owner-summary-nested");
}

// GET /studios -> each studio with its classes (classes.studioId = studio._id), "address, city", counts, sort
function listWithChildren(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 1) return null;
  const col = colForSegment(data, p[0]);
  const sample = bodySample(q);
  if (!col || !Array.isArray(sample) || !sample[0]) return null;
  const arrKey = Object.keys(sample[0]).find(k => Array.isArray(sample[0][k]) && sample[0][k][0] && typeof sample[0][k][0] === "object");
  const child = arrKey && colForSegment(data, arrKey);
  const link = child && refFields(data, child).find(r => r.target === col && !r.many);
  if (!link) return null;
  const v = docVar(col.name), c = docVar(child.name), pops = {}, childProps = [];
  for (const [k, val] of Object.entries(sample[0][arrKey][0])) {
    if (isDateFmt(val) && child.fields.includes(k)) { childProps.push(`${k}: formatDate(${c}.${k})`); continue; }
    const e = hopKey(k, child, data, c, pops);
    if (!e) return null;
    childProps.push(`${k}: ${e}`);
  }
  const props = [];
  for (const [k, val] of Object.entries(sample[0])) {
    if (k === arrKey) { props.push(`${k}: ${c}List.filter((${c}) => String(${c}.${link.field}) === String(${v}._id)).map((${c}) => (${objectLiteral(childProps, "        ")}))`); continue; }
    if (k === "_id" || col.fields.includes(k)) { props.push(`${k}: ${v}.${k}`); continue; }
    // "address, city" -> fields of the document joined with ", "
    const subs = typeof val === "string" ? val.split(/\s*,\s*/) : [];
    if (subs.length > 1 && subs.every(x => col.fields.includes(x))) { props.push(`${k}: [${subs.map(x => `${v}.${x}`).join(", ")}].filter(Boolean).join(", ")`); continue; }
    return null;
  }
  const sm = String(q.rawQuestion || "").match(new RegExp(`${arrKey}[^\\n]*sorted\\s+by\\s+(\\w+)\\s*(asc|desc)?`, "i"));
  const sort = sm && child.fields.includes(sm[1]) ? `        .sort({ ${sm[1]}: ${/desc/i.test(sm[2] || "") ? -1 : 1} })` : "";
  const lines = [`      const ${v}List = await db.${col.model}.find().lean();`,
    `      const ${c}List = await db.${child.model}.find()`, ...hopPopulate(pops), ...(sort ? [sort] : []), `        .lean();`, "",
    `      const result = ${v}List.map((${v}) => (${objectLiteral(props, "      ")}));`, "",
    `      return res.status(200).json(result);`];
  return solution(q, contract, camel(col.name).toLowerCase(), `get${col.model}sWith${cap(arrKey)}`, lines, "fa-list-with-children", dateHelper(q));
}

// POST /enrollments/cancel { enrollmentId, memberId } -> owner check, spots back to "available", delete
function cancelEmbeddedBooking(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" && contract.method !== "PUT" && contract.method !== "PATCH" || !/cancel/i.test(p[p.length - 1] || "")) return null;
  const col = colForSegment(data, p[0]);
  const raw = String(q.rawQuestion || "");
  const rb = raw.match(/Request\s+Body\s*:?/i);
  const body = rb ? parseJsonAt(raw.slice(rb.index + raw.slice(rb.index).search(/[{[]/)).replace(/:\s*(Number|Boolean|ObjectId)\b/g, ': "$1"'), 0) : null;
  if (!col || !body) return null;
  const idKey = Object.keys(body).find(k => lc(k) === lc(singular(col.name) + "Id"));
  const ownerKey = Object.keys(body).find(k => k !== idKey && refFields(data, col).some(r => r.field === k));
  const arr = Object.keys(col.arrays).find(a => refFields(data, col).some(r => r.target.arrays[a]));
  const parentRef = arr && refFields(data, col).find(r => r.target.arrays[arr]);
  if (!idKey || !arr || !parentRef) return null;
  const numKey = col.arrays[arr].fields.find(f => /number|code|seat|spot/i.test(f)) || col.arrays[arr].fields[0];
  const info = parentRef.target.arrays[arr];
  const avail = info.statuses.find(x => /available/i.test(x)) || "available";
  const out = bodySample(q);
  const message = (raw.match(/"message"\s*:\s*"([^"]+)"/) || [])[1] || "Cancelled successfully";
  const listKey = out && Object.keys(out).find(k => Array.isArray(out[k]));
  const v = docVar(col.name), pv = docVar(parentRef.target.name);
  const del = /delete|remove/i.test(raw);
  const lines = [`      const { ${[idKey, ownerKey].filter(Boolean).join(", ")} } = req.body;`, "",
    ...guard([idKey, ownerKey].filter(Boolean).map(f => `!mongoose.Types.ObjectId.isValid(${f})`).join(" || "), 400, js(`Invalid ${[idKey, ownerKey].filter(Boolean).join(" or ")}`)), "",
    `      const ${v} = await db.${col.model}.findById(${idKey});`,
    ...guard(`!${v}`, 404, js(`${col.model} not found`)),
    ...(ownerKey ? guard(`String(${v}.${ownerKey}) !== String(${ownerKey})`, 403, js(`This ${singular(col.name)} does not belong to this ${ownerKey.replace(/Id$/, "")}`)) : []), "",
    `      // give the ${arr} back to the ${singular(parentRef.target.name)}`,
    `      const released = ${v}.${arr}.map((item) => item.${numKey});`,
    `      const ${pv} = await db.${parentRef.target.model}.findById(${v}.${parentRef.field});`,
    `      if (${pv}) {`,
    `        ${pv}.${arr}.forEach((item) => {`,
    `          if (released.includes(item.${numKey})) item.status = ${js(avail)};`,
    `        });`,
    `        await ${pv}.save();`,
    `      }`, "",
    del ? `      await db.${col.model}.deleteOne({ _id: ${v}._id });` : `      ${v}.status = "cancelled";\n      await ${v}.save();`, "",
    `      return res.status(200).json({ message: ${js(message)}${listKey ? `, ${listKey}: released` : ""} });`];
  return solution(q, contract, camel(col.name).toLowerCase(), `cancel${col.model}`, lines, "fa-cancel-embedded-booking");
}

// ═══ FA24 B5-style: sub-list from an array of references, create with embedded copies saved elsewhere ═══
// GET /parents/:id/<refArray> -> the referenced documents (tutorial.comments)
function refArrayOfParent(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^:\w+$/.test(p[1])) return null;
  const parent = colForSegment(data, p[0]);
  const ref = parent && refFields(data, parent).find(r => r.many && lc(r.field) === lc(p[2]));
  if (!ref) return null;
  const id = p[1].slice(1), v = docVar(parent.name);
  const lines = [`      const { ${id} } = req.params;`, "",
    `      const ${v} = mongoose.Types.ObjectId.isValid(${id})`,
    `        ? await db.${parent.model}.findById(${id}).populate("${ref.field}", "-__v").lean()`, `        : null;`,
    ...guard(`!${v}`, 404, js(`${parent.model} not found`)), "",
    `      return res.status(200).json(${v}.${ref.field} || []);`];
  return solution(q, contract, camel(parent.name).toLowerCase(), `get${cap(p[2])}Of${parent.model}`, lines, "fa-ref-array-of-parent");
}

// POST create where an embedded array is "saved to the <X> collection" and copied (_id, url, caption) into the new doc
function createWithSavedEmbeds(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || !p.length || p.length > 2 || p.some(x => x.startsWith(":"))) return null;
  const col = colForSegment(data, p[0]);
  const raw = q.rawQuestion || "";
  const sm = raw.match(/(?:list\s+of\s+)?(\w+)\s+(?:is|are)\s+saved\s+(?:to|in)\s+the\s+(\w+)\s+collection/i);
  if (!col || !sm) return null;
  const arr = Object.keys(col.arrays).find(a => lc(a) === lc(sm[1]));
  const target = colForSegment(data, sm[2]);
  if (!arr || !target) return null;
  const keep = col.arrays[arr].fields;   // fields stored inside the parent (_id, url, caption)
  const v = docVar(col.name), t = docVar(target.name);
  const status = Number(raw.match(/\b(20[01])\s*Created|\b(201)\b/)?.[1] || 201);
  const lines = [`      const { ${arr} = [], ...rest } = req.body;`, "",
    `      // save every item to the ${target.name} collection first`,
    `      const saved = await db.${target.model}.insertMany(${arr}.map((item) => ({ ...item${target.fields.includes("createAt") ? ", createAt: new Date()" : ""} })));`, "",
    `      const ${v} = await db.${col.model}.create({`, `        ...rest,`,
    `        ${arr}: saved.map((item) => ({ ${keep.map(k => `${k}: item.${k}`).join(", ")} })),`, `      });`, "",
    `      return res.status(${status}).json(${v});`];
  return solution(q, contract, camel(col.name).toLowerCase(), `create${col.model}`, lines, "fa-create-with-saved-embeds");
}

// ═══ Hotel-style (đề tự ôn): query list with fields from a referenced collection,
//     parent -> child through a bridge collection, report with no collection in the URL,
//     create with a date range (nights, price from the referenced doc, overlap, blocked state) ═══

// "Sort the result by price in ascending order" -> { price: 1 }
function sortRule(q) {
  const m = rules(q).match(/sort(?:ed)?\s+(?:the\s+result\s+|them\s+)?by\s+(\w+)\s*(?:in\s+)?(asc|desc)?\w*/i);
  return m ? { field: m[1], dir: /^desc/i.test(m[2] || "") ? -1 : 1 } : null;
}

// "must be one of: A, B, C" -> ["A","B","C"]
function oneOfValues(q) {
  const m = rules(q).match(/one\s+of\s*:?\s*([A-Za-z0-9_]+(?:\s*,\s*[A-Za-z0-9_]+)+)/i);
  return m ? m[1].split(/\s*,\s*/) : null;
}

// "Invalid hotelId: 123" / "Hotel with id = 66a1... not found" -> template literal with ${param}
function paramMessage(message, param) {
  if (!message) return null;
  let m = message.replace(new RegExp(`^(Invalid\\s+${param}\\s*:\\s*).+$`, "i"), "$1\u0000")
    .replace(/\b[0-9a-f]{24}\b/i, "\u0000");
  if (!m.includes("\u0000")) return js(message);
  return "`" + m.replace(/[`\\]/g, x => "\\" + x).replace(/\$\{/g, "\\${").replace(/\u0000/g, "${" + param + "}") + "`";
}

// one output key -> expression, looking in the doc itself, then in its populated references
function keyExpr(key, col, refs, d) {
  if (/^_?id$/i.test(key)) return `${d}._id`;
  const own = matchField(key, col.fields);
  if (own) return `${d}.${own}`;
  for (const r of refs) {
    const f = keyOnCol(key, r.target) || (lc(key).startsWith(lc(singular(r.target.name))) ? matchField(key.slice(singular(r.target.name).length).replace(/^./, c => c.toLowerCase()), r.target.fields) : null);
    if (f) return { ref: r, field: f, expr: `${d}.${r.field}?.${f}` };
  }
  return null;
}

// GET /rooms?type=X - allowed values, populate the field taken from another collection, sort
function queryListWithRef(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 1 || contract.query.length !== 1) return null;
  const col = colForSegment(data, p[0]);
  const field = contract.query[0];
  const sample = successSample(q);
  if (!col || !col.fields.includes(field) || !sample || !Array.isArray(sample.json) || !sample.json[0]) return null;
  const values = oneOfValues(q) || [...new Set(col.docs.map(x => x[field]).filter(v => typeof v === "string"))];
  const refs = refFields(data, col);
  const d = docVar(col.name), props = [], populate = new Map();
  for (const k of Object.keys(sample.json[0])) {
    const e = keyExpr(k, col, refs, d);
    if (!e) return null;
    if (typeof e === "string") props.push(`${k}: ${e}`);
    else { props.push(`${k}: ${e.expr}`); populate.set(e.ref.field, [...(populate.get(e.ref.field) || []), e.field]); }
  }
  if (!populate.size) return null;          // plain lists stay with enumQueryList
  const e = pickError(errors(q), 400, new RegExp(`Invalid\\s+${field}`, "i"));
  const sort = sortRule(q);
  const lines = [`      const { ${field} } = req.query;`,
    `      const allowed = ${js(values)};`,
    ...guard(`!${field} || !allowed.includes(${field})`, 400, paramMessage(e?.message || `Invalid ${field}: x`, field)), "",
    `      const ${d}List = await db.${col.model}.find({ ${field} })`,
    ...[...populate].map(([f, sel]) => `        .populate("${f}", "${sel.join(" ")}")`),
    sort ? `        .sort({ ${sort.field}: ${sort.dir} })` : "",
    `        .lean();`, "",
    `      const result = ${d}List.map((${d}) => (${objectLiteral(props, "      ")}));`, "",
    `      return res.status(200).json(result);`].filter(x => x !== "");
  return solution(q, contract, camel(col.name).toLowerCase(), `get${col.model}s`, lines, "fa-query-list-with-ref");
}

// GET /hotels/:hotelId/bookings where bookings reach hotels through rooms (bookings.roomId -> rooms.hotelId)
function bridgeChildList(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^:\w+$/.test(p[1])) return null;
  const parent = colForSegment(data, p[0]), child = colForSegment(data, p[2]);
  if (!parent || !child) return null;
  const childRefs = refFields(data, child);
  if (childRefs.some(r => r.target === parent)) return null;               // direct link: other templates
  const bridgeRef = childRefs.find(r => refFields(data, r.target).some(x => x.target === parent));
  if (!bridgeRef) return null;
  const bridge = bridgeRef.target;
  const bridgeToParent = refFields(data, bridge).find(x => x.target === parent);
  const sample = successSample(q);
  if (!sample || Array.isArray(sample.json)) return null;
  const pid = p[1].slice(1), pv = docVar(parent.name), cv = docVar(child.name);
  const errs = errors(q);
  const e400 = pickError(errs, 400, /invalid/i), e404 = pickError(errs, 404, /not\s+found/i);
  const listKey = Object.keys(sample.json).find(k => Array.isArray(sample.json[k]));
  if (!listKey || !sample.json[listKey][0]) return null;
  const excl = rules(q).match(/status\s+(\w+)\s+(?:are|is)\s+not\s+included|exclud\w*\s+(?:\w+\s+)*?status\s+(\w+)/i);
  const exclude = excl && (excl[1] || excl[2]);
  const sort = sortRule(q);
  const populate = new Map(), itemProps = [];
  for (const k of Object.keys(sample.json[listKey][0])) {
    const ex = keyExpr(k, child, childRefs, "item");
    if (!ex) return null;
    if (typeof ex === "string") itemProps.push(`${k}: ${ex}`);
    else { itemProps.push(`${k}: ${ex.expr}`); populate.set(ex.ref.field, [...(populate.get(ex.ref.field) || []), ex.field]); }
  }
  const outer = [];
  for (const k of Object.keys(sample.json)) {
    if (k === listKey) outer.push(`${k}: list.map((item) => (${objectLiteral(itemProps, "        ")}))`);
    else if (/^(total|count)/i.test(k)) outer.push(`${k}: list.length`);
    else { const f = keyOnCol(k, parent); if (!f) return null; outer.push(`${k}: ${pv}.${f}`); }
  }
  const lines = [`      const { ${pid} } = req.params;`, "",
    ...guard(`!mongoose.Types.ObjectId.isValid(${pid})`, 400, paramMessage(e400?.message || `Invalid ${pid}: x`, pid)), "",
    `      const ${pv} = await db.${parent.model}.findById(${pid}).lean();`,
    ...guard(`!${pv}`, 404, paramMessage(e404?.message || `${parent.model} not found`, pid)), "",
    `      // ${child.name} link to ${parent.name} through ${bridge.name}: ${child.name}.${bridgeRef.field} -> ${bridge.name}.${bridgeToParent.field}`,
    `      const ${docVar(bridge.name)}Ids = await db.${bridge.model}.find({ ${bridgeToParent.field}: ${pid} }).distinct("_id");`, "",
    `      const list = await db.${child.model}.find({ ${bridgeRef.field}: { $in: ${docVar(bridge.name)}Ids }${exclude ? `, status: { $ne: ${js(exclude)} }` : ""} })`,
    ...[...populate].map(([f, sel]) => `        .populate("${f}", "${sel.join(" ")}")`),
    sort ? `        .sort({ ${sort.field}: ${sort.dir} })` : "",
    `        .lean();`, "",
    `      return res.status(200).json(${objectLiteral(outer, "      ")});`].filter(x => x !== "");
  return solution(q, contract, camel(parent.name).toLowerCase(), `get${cap(p[2])}Of${parent.model}`, lines, "fa-bridge-child-list");
}

// shortest chain of references from one collection to another (booking -> room -> hotel)
function refPath(data, from, to, depth = 3) {
  if (from === to) return [];
  if (!depth) return null;
  for (const r of refFields(data, from)) {
    if (r.many) continue;
    const rest = refPath(data, r.target, to, depth - 1);
    if (rest) return [r, ...rest];
  }
  return null;
}

// GET /reports/... : "Only <col> with status X", "Group by <target>", "<a> is the sum of <f>", "<b> is the number of ..."
function chainGroupReport(q, contract, data) {
  if (contract.method !== "GET" || contract.params.length) return null;
  const r = rules(q);
  const gm = r.match(/group\s+(?:\w+\s+)?by\s+(\w+)/i);
  const sample = successSample(q);
  if (!gm || !sample || !Array.isArray(sample.json) || !sample.json[0]) return null;
  if (parts(contract.endpoint).some(seg => colForSegment(data, seg))) return null;   // URL names a collection: other templates
  const target = colForSegment(data, gm[1]);
  const sm = r.match(/only\s+(\w+)\s+with\s+status\s+"?(\w+)"?/i);
  const keys = Object.keys(sample.json[0]);
  const sumM = [...r.matchAll(/(\w+)\s+is\s+the\s+(?:sum|total)\s+of\s+(\w+)/gi)];
  // source: the collection named in "Only X with status", else the one holding the summed field
  const src = (sm && colForSegment(data, sm[1])) || Object.values(data.cols).find(c => sumM.some(m => c.fields.includes(m[2])));
  if (!target || !src || src === target) return null;
  const chain = refPath(data, src, target);
  if (!chain || !chain.length) return null;
  const group = {}, project = { _id: 0 };
  for (const k of keys) {
    const s = sumM.find(m => m[1] === k);
    if (s && src.fields.includes(s[2])) { group[k] = `{ $sum: "$${s[2]}" }`; project[k] = 1; continue; }
    if (new RegExp(`${k}\\s+is\\s+the\\s+number\\s+of`, "i").test(r) || /^(count|total|number)/i.test(k) || lc(k).includes(lc(singular(src.name)))) {
      group[k] = `{ $sum: 1 }`; project[k] = 1; continue;
    }
    const tf = keyOnCol(k, target);
    if (!tf) return null;
    project[k] = `"$target.${tf}"`;
  }
  const lines = [`      const result = await db.${src.model}.aggregate([`];
  if (sm) lines.push(`        { $match: { status: ${js(sm[2])} } },`);
  // walk the references: ${src.name} -> ... -> ${target.name}
  let path = "";
  chain.slice(0, -1).forEach((ref, i) => {
    const as = `hop${i}`;
    lines.push(`        { $lookup: { from: db.${ref.target.model}.collection.name, localField: "${path}${ref.field}", foreignField: "_id", as: "${as}" } },`,
      `        { $unwind: "$${as}" },`);
    path = `${as}.`;
  });
  const last = chain[chain.length - 1];
  const sortKey = keys.find(k => new RegExp(`sort\\w*\\s+(?:\\w+\\s+)*?by\\s+${k}`, "i").test(r)) || keys.find(k => /\$sum: "\$/.test(group[k] || ""));
  const dir = /desc/i.test(r.match(new RegExp(`by\\s+${sortKey}[^\\n]*`, "i"))?.[0] || "desc") ? -1 : 1;
  const fmt = o => `{ ${Object.entries(o).map(([k, v]) => `${k}: ${v}`).join(", ")} }`;
  lines.push(`        { $group: { _id: "$${path}${last.field}", ${Object.entries(group).map(([k, v]) => `${k}: ${v}`).join(", ")} } },`,
    `        { $lookup: { from: db.${target.model}.collection.name, localField: "_id", foreignField: "_id", as: "target" } },`,
    `        { $unwind: "$target" },`,
    `        { $project: ${fmt(project)} },`,
    sortKey ? `        { $sort: { ${sortKey}: ${dir} } },` : "",
    `      ]);`, "", `      return res.status(200).json(result);`);
  const name = (parts(contract.endpoint).pop() || "report").replace(/-(\w)/g, (x, c) => c.toUpperCase());
  return solution(q, contract, "report", `get${cap(name)}Report`, lines.filter(Boolean), "fa-chain-group-report");
}

// POST create with a date range: required fields, end after start, ref must exist, blocked state,
// overlap with existing (not cancelled), count of days, total = days x ref price, owner from access key
function createWithDateRange(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || p.length !== 1) return null;
  const col = colForSegment(data, p[0]);
  const r = rules(q);
  const after = r.match(/(\w+)\s+(?:is\s+not|must\s+be)\s+after\s+(\w+)/i);
  if (!col || !after) return null;
  const [, endF, startF] = after;
  if (!col.fields.includes(endF) || !col.fields.includes(startF)) return null;
  const errs = errors(q);
  const eReq = pickError(errs, 400, /required/i);
  const eAfter = pickError(errs, 400, /after/i);
  const eNF = pickError(errs, 404, /not\s+found/i);
  const eOverlap = pickError(errs, 409, /already|overlap|booked/i);
  const eState = errs.find(e => e.status === 409 && e !== eOverlap);
  if (!eReq || !eAfter) return null;
  const required = eReq.message.replace(/\s+(?:are\s+|is\s+)?required.*$/i, "").split(/\s*,\s*|\s+and\s+/).map(x => matchField(x.trim(), col.fields)).filter(Boolean);
  const refs = refFields(data, col);
  const ref = refs.find(x => required.includes(x.field));
  if (!ref) return null;
  const t = docVar(ref.target.name), v = docVar(col.name);
  const lines = [`      const { ${required.join(", ")} } = req.body;`, "",
    ...guard(required.map(f => `!${f}`).join(" || "), 400, js(eReq.message)), "",
    `      const start = new Date(${startF});`, `      const end = new Date(${endF});`,
    ...guard(`!(end > start)`, 400, js(eAfter.message)), "",
    `      const ${t} = mongoose.Types.ObjectId.isValid(${ref.field}) ? await db.${ref.target.model}.findById(${ref.field}).lean() : null;`,
    ...guard(`!${t}`, 404, js(eNF?.message || `${ref.target.model} not found`)), ""];
  const state = r.match(/status\s+is\s+"?([A-Z_]{3,})"?/);
  if (state && eState) lines.push(...guard(`${t}.status === ${js(state[1])}`, eState.status, js(eState.message)), "");
  const notM = r.match(/\(not\s+"?([A-Z_]+)"?\)/i) || r.match(/not\s+"?(CANCEL\w*)"?/i);
  if (eOverlap) lines.push(
    `      // overlap: existing.${startF} < new ${endF} AND existing.${endF} > new ${startF} (compared in JS: dates may be strings after import)`,
    `      const sameList = await db.${col.model}.find({ ${ref.field}${notM ? `, status: { $ne: ${js(notM[1])} }` : ""} }).lean();`,
    `      const overlap = sameList.some((item) => new Date(item.${startF}) < end && new Date(item.${endF}) > start);`,
    ...guard(`overlap`, eOverlap.status, js(eOverlap.message)), "");
  // "totalPrice = nights x room price"
  const calc = r.match(/(\w+)\s*=\s*(\w+)\s*[x×*]\s*(?:\w+\s+)?(\w+)/i);
  const daysF = calc && col.fields.includes(calc[2]) ? calc[2] : col.fields.find(f => /nights|days/i.test(f));
  const doc = {};
  for (const f of required) doc[f] = f === startF ? "start" : f === endF ? "end" : f;
  if (daysF) { lines.push(`      const ${daysF} = Math.round((end - start) / (24 * 60 * 60 * 1000));`); doc[daysF] = daysF; }
  if (calc && col.fields.includes(calc[1]) && ref.target.fields.includes(calc[3])) doc[calc[1]] = `${calc[2] === daysF ? daysF : calc[2]} * ${t}.${calc[3]}`;
  // owner = the user of the access key: the ref field pointing to the collection with access_key
  const owner = refs.find(x => x !== ref && x.target.fields.includes("access_key"));
  if (owner) doc[owner.field] = "req.accessUser._id";
  const st = r.match(/status\s*=\s*"(\w+)"/);
  if (st && col.fields.includes("status")) doc.status = js(st[1]);
  lines.push(`      const ${v} = await db.${col.model}.create(${objectLiteral(Object.entries(doc).map(([k, e]) => k === e ? k : `${k}: ${e}`), "      ")});`, "");
  const sample = successSample(q);
  const outExpr = obj => objectLiteral(Object.keys(obj).map(k => {
    if (/^_?id$/i.test(k)) return `${k}: ${v}._id`;
    const own = matchField(k, col.fields);
    if (own) return `${k}: ${v}.${own}`;
    const tf = keyOnCol(k, ref.target);
    return tf ? `${k}: ${t}.${tf}` : null;
  }).filter(Boolean), "        ");
  let body = v;
  if (sample && !Array.isArray(sample.json)) {
    const props = Object.entries(sample.json).map(([k, val]) =>
      val && typeof val === "object" && !Array.isArray(val) ? `${k}: ${outExpr(val)}` : typeof val === "string" && !/^_?id$/i.test(k) && !col.fields.includes(k) ? `${k}: ${js(val)}` : `${k}: ${v}.${matchField(k, col.fields) || "_id"}`);
    body = objectLiteral(props, "      ");
  }
  lines.push(`      return res.status(${sample?.status || 201}).json(${body});`);
  return solution(q, contract, camel(col.name).toLowerCase(), `create${col.model}`, lines, "fa-create-with-date-range");
}

// ═══ Clinic-style (đề tự ôn 2): filter by the NAME of a referenced doc, child list with two-level populate,
//     monthly report with per-status counts, PUT action on own document (access key owner) ═══

// key -> expression through one or two references (appointment.doctorId.departmentId.name)
function deepKeyExpr(key, col, data, d) {
  const one = keyExpr(key, col, refFields(data, col), d);
  if (one) return one;
  for (const r of refFields(data, col)) {
    if (r.many) continue;
    for (const r2 of refFields(data, r.target)) {
      if (r2.many) continue;
      const f = keyOnCol(key, r2.target);
      if (f) return { ref: r, ref2: r2, field: f, expr: `${d}.${r.field}?.${r2.field}?.${f}` };
    }
  }
  return null;
}

// populate list from resolved keys: Map(field -> { select:Set, nested: Map(field2 -> Set) })
function addPopulate(map, e) {
  if (!map.has(e.ref.field)) map.set(e.ref.field, { select: new Set(), nested: new Map() });
  const p = map.get(e.ref.field);
  if (e.ref2) {
    p.select.add(e.ref2.field);
    if (!p.nested.has(e.ref2.field)) p.nested.set(e.ref2.field, new Set());
    p.nested.get(e.ref2.field).add(e.field);
  } else p.select.add(e.field);
}
function populateLines(map, indent = "        ") {
  return [...map].map(([f, p]) => p.nested.size
    ? `${indent}.populate({ path: "${f}", select: "${[...p.select].join(" ")}", populate: [${[...p.nested].map(([f2, s]) => `{ path: "${f2}", select: "${[...s].join(" ")}" }`).join(", ")}] })`
    : `${indent}.populate("${f}", "${[...p.select].join(" ")}")`);
}

// GET /doctors?department=Pediatrics : the query is the name of a referenced document
function queryByRefName(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 1 || contract.query.length !== 1) return null;
  const col = colForSegment(data, p[0]);
  const qp = contract.query[0];
  if (!col || col.fields.includes(qp)) return null;
  const ref = refFields(data, col).find(r => !r.many && (lc(r.field) === lc(qp + "Id") || lc(singular(r.target.name)) === lc(singular(qp))));
  const sample = successSample(q);
  if (!ref || !sample || !Array.isArray(sample.json) || !sample.json[0]) return null;
  const nameField = ref.target.fields.find(f => /^name$/i.test(f)) || ref.display;
  const errs = errors(q);
  const e400 = pickError(errs, 400, /./), e404 = pickError(errs, 404, /not\s+found/i);
  const d = docVar(col.name), props = [], pop = new Map();
  // the query name may equal the doc variable (department / department): rename the doc
  const t = docVar(ref.target.name) === qp ? docVar(ref.target.name) + "Doc" : docVar(ref.target.name);
  for (const k of Object.keys(sample.json[0])) {
    const e = deepKeyExpr(k, col, data, d);
    if (!e) return null;
    if (typeof e === "string") props.push(`${k}: ${e}`); else { props.push(`${k}: ${e.expr}`); addPopulate(pop, e); }
  }
  // 404 message: the sample name in the message becomes the query value
  const sampleName = e404 && (e404.message.match(new RegExp(`${ref.target.model}\\s+(\\S+)`, "i")) || [])[1];
  const msg404 = e404 ? (sampleName ? "`" + e404.message.replace(sampleName, "${" + qp + "}") + "`" : js(e404.message)) : "`" + `${ref.target.model} \${${qp}} not found` + "`";
  const sort = sortRule(q);
  const lines = [`      const { ${qp} } = req.query;`,
    ...guard(`!${qp}`, 400, paramMessage(e400?.message || `${qp} is required`, qp)), "",
    `      // find the ${singular(ref.target.name)} by its ${nameField} first, then filter by its _id`,
    `      const ${t} = await db.${ref.target.model}.findOne({ ${nameField}: ${qp} }).lean();`,
    ...guard(`!${t}`, 404, msg404), "",
    `      const ${d}List = await db.${col.model}.find({ ${ref.field}: ${t}._id })`,
    ...populateLines(pop),
    sort ? `        .sort({ ${sort.field}: ${sort.dir} })` : "",
    `        .lean();`, "",
    `      const result = ${d}List.map((${d}) => (${objectLiteral(props, "      ")}));`, "",
    `      return res.status(200).json(result);`].filter(x => x !== "");
  return solution(q, contract, camel(col.name).toLowerCase(), `get${col.model}sBy${cap(qp)}`, lines, "fa-query-by-ref-name");
}

// GET /patients/:patientId/appointments : direct child list, fields up to two references away, counters
function childListDeep(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^:\w+$/.test(p[1])) return null;
  const parent = colForSegment(data, p[0]), child = colForSegment(data, p[2]);
  if (!parent || !child) return null;
  const link = refFields(data, child).find(r => r.target === parent && !r.many);
  const sample = successSample(q);
  if (!link || !sample || Array.isArray(sample.json)) return null;
  const listKey = Object.keys(sample.json).find(k => Array.isArray(sample.json[k]));
  if (!listKey || !sample.json[listKey][0]) return null;
  const r = rules(q);
  const pid = p[1].slice(1), pv = docVar(parent.name);
  const pop = new Map(), itemProps = [];
  for (const k of Object.keys(sample.json[listKey][0])) {
    const e = deepKeyExpr(k, child, data, "item");
    if (!e) return null;
    if (typeof e === "string") itemProps.push(`${k}: ${e}`); else { itemProps.push(`${k}: ${e.expr}`); addPopulate(pop, e); }
  }
  if (![...pop.values()].some(x => x.nested.size)) return null;      // one level only: older templates
  const outer = [];
  for (const k of Object.keys(sample.json)) {
    if (k === listKey) { outer.push(`${k}: list.map((item) => (${objectLiteral(itemProps, "        ")}))`); continue; }
    const cnt = r.match(new RegExp(`${k}\\s+is\\s+the\\s+number\\s+of\\s+\\w+(?:\\s+with\\s+status)?\\s+"?([A-Z_]+)"?`, "i"));
    if (cnt) { outer.push(`${k}: list.filter((item) => item.status === ${js(cnt[1])}).length`); continue; }
    if (/^(total|count)/i.test(k)) { outer.push(`${k}: list.length`); continue; }
    const f = keyOnCol(k, parent);
    if (!f) return null;
    outer.push(`${k}: ${pv}.${f}`);
  }
  const errs = errors(q);
  const e400 = pickError(errs, 400, /invalid/i), e404 = pickError(errs, 404, /not\s+found/i);
  const sort = sortRule(q);
  const lines = [`      const { ${pid} } = req.params;`, "",
    ...guard(`!mongoose.Types.ObjectId.isValid(${pid})`, 400, paramMessage(e400?.message || `Invalid ${pid}: x`, pid)), "",
    `      const ${pv} = await db.${parent.model}.findById(${pid}).lean();`,
    ...guard(`!${pv}`, 404, paramMessage(e404?.message || `${parent.model} not found`, pid)), "",
    `      const list = await db.${child.model}.find({ ${link.field}: ${pid} })`,
    ...populateLines(pop),
    sort ? `        .sort({ ${sort.field}: ${sort.dir} })` : "",
    `        .lean();`, "",
    `      return res.status(200).json(${objectLiteral(outer, "      ")});`].filter(x => x !== "");
  return solution(q, contract, camel(parent.name).toLowerCase(), `get${cap(p[2])}Of${parent.model}`, lines, "fa-child-list-deep");
}

// GET /reports/...?month=YYYY-MM : group one collection by a reference, count per status, computed column, two-key sort
function monthlyStatusReport(q, contract, data) {
  if (contract.method !== "GET" || contract.params.length || contract.query.length !== 1) return null;
  const r = rules(q);
  const qp = contract.query[0];
  if (!/YYYY-MM/.test(r)) return null;
  const gm = r.match(/group\s+(?:\w+\s+)?by\s+(\w+)/i);
  const sample = successSample(q);
  if (!gm || !sample || !Array.isArray(sample.json) || !sample.json[0]) return null;
  const target = colForSegment(data, gm[1]);
  // source: a collection with a reference to the target and a date field
  const src = Object.values(data.cols).find(c => c !== target && refFields(data, c).some(x => x.target === target && !x.many)
    && c.fields.some(f => /Date$|At$|^date$/i.test(f)));
  if (!target || !src) return null;
  const ref = refFields(data, src).find(x => x.target === target && !x.many);
  const dateF = (src.fields.find(f => new RegExp(f, "i").test(r) && /Date$|At$|^date$/i.test(f)) || src.fields.find(f => /Date$|At$|^date$/i.test(f)));
  const keys = Object.keys(sample.json[0]);
  const group = {}, project = { _id: 0 };
  const calc = r.match(/(\w+)\s*=\s*(\w+)\s*[x×*]\s*(\w+)/);
  for (const k of keys) {
    const cnt = r.match(new RegExp(`${k}\\s+is\\s+the\\s+number\\s+of\\s+"?([A-Z_]+)"?`, "i"));
    if (cnt) { group[k] = `{ $sum: { $cond: [{ $eq: ["$status", ${js(cnt[1])}] }, 1, 0] } }`; project[k] = 1; continue; }
    if (calc && calc[1] === k && keys.includes(calc[2]) && target.fields.includes(calc[3])) { project[k] = `{ $multiply: ["$${calc[2]}", "$target.${calc[3]}"] }`; continue; }
    const tf = keyOnCol(k, target);
    if (!tf) return null;
    project[k] = `"$target.${tf}"`;
  }
  const sorts = [...r.matchAll(/sort\s+by\s+(\w+)\s+in\s+(asc|desc)\w*/gi)].filter(m => keys.includes(m[1]));
  const errs = errors(q);
  const e400 = pickError(errs, 400, /./);
  const fmt = o => `{ ${Object.entries(o).map(([k, v]) => `${k}: ${v}`).join(", ")} }`;
  const lines = [`      const { ${qp} } = req.query;`,
    ...guard(`!${qp} || !/^\\d{4}-(0[1-9]|1[0-2])$/.test(${qp})`, 400, js(e400?.message || `${qp} must have the format YYYY-MM`)), "",
    `      // first day of the month .. first day of the next month (UTC)`,
    `      const start = new Date(\`\${${qp}}-01T00:00:00.000Z\`);`,
    `      const end = new Date(start);`,
    `      end.setUTCMonth(end.getUTCMonth() + 1);`, "",
    `      const result = await db.${src.model}.aggregate([`,
    `        { $match: { ${dateF}: { $gte: start, $lt: end } } },`,
    `        { $group: { _id: "$${ref.field}", ${Object.entries(group).map(([k, v]) => `${k}: ${v}`).join(", ")} } },`,
    `        { $lookup: { from: db.${target.model}.collection.name, localField: "_id", foreignField: "_id", as: "target" } },`,
    `        { $unwind: "$target" },`,
    `        { $project: ${fmt(project)} },`,
    sorts.length ? `        { $sort: { ${sorts.map(m => `${m[1]}: ${/^desc/i.test(m[2]) ? -1 : 1}`).join(", ")} } },` : "",
    `      ]);`, "", `      return res.status(200).json(result);`].filter(x => x !== "");
  const name = (parts(contract.endpoint).pop() || "report").replace(/-(\w)/g, (x, c) => c.toUpperCase());
  return solution(q, contract, "report", `get${cap(name)}Report`, lines, "fa-monthly-status-report");
}

// PUT /appointments/:id/cancel : action on a document that must belong to the user of the access key
function ownStatusAction(q, contract, data) {
  const p = parts(contract.endpoint);
  if (!["PUT", "PATCH"].includes(contract.method) || p.length !== 3 || !/^:\w+$/.test(p[1]) || /^:/.test(p[2])) return null;
  const col = colForSegment(data, p[0]);
  const r = rules(q);
  const setM = r.match(/set\s+status\s*=\s*"?(\w+)"?/i);
  if (!col || !setM || !col.fields.includes("status")) return null;
  const owner = refFields(data, col).find(x => !x.many && x.target.fields.includes("access_key"));
  if (!owner) return null;
  const id = p[1].slice(1), v = docVar(col.name);
  const errs = errors(q);
  const e404 = pickError(errs, 404, /not\s+found/i), eOwn = pickError(errs, 403, /own|belong/i);
  const eState = errs.find(e => e.status === 409);
  const notM = r.match(/status\s+is\s+not\s+"?([A-Z_]+)"?/);
  const body = requestBody(q) || {};
  const bodyFields = Object.keys(body).filter(k => col.fields.includes(k));
  const lines = [`      const { ${id} } = req.params;`,
    ...(bodyFields.length ? [`      const { ${bodyFields.join(", ")} } = req.body || {};`] : []), "",
    `      const ${v} = mongoose.Types.ObjectId.isValid(${id}) ? await db.${col.model}.findById(${id}) : null;`,
    ...guard(`!${v}`, 404, js(e404?.message || `${col.model} not found`)), "",
    `      // only the owner (user of the access key) may do this`,
    ...guard(`String(${v}.${owner.field}) !== String(req.accessUser._id)`, eOwn?.status || 403, js(eOwn?.message || "Forbidden")), ""];
  if (notM) lines.push(...guard(`${v}.status !== ${js(notM[1])}`, eState?.status || 409, js(eState?.message || `Status must be ${notM[1]}`)), "");
  lines.push(`      ${v}.status = ${js(setM[1])};`,
    ...bodyFields.map(f => `      ${v}.${f} = ${f} ?? "";`),
    `      await ${v}.save();`, "");
  const sample = successSample(q);
  let out = v;
  if (sample && !Array.isArray(sample.json)) {
    out = objectLiteral(Object.entries(sample.json).map(([k, val]) => {
      if (val && typeof val === "object" && !Array.isArray(val))
        return `${k}: ${objectLiteral(Object.keys(val).map(x => `${x}: ${v}.${/^_?id$/i.test(x) ? "_id" : x}`), "        ")}`;
      return /^_?id$/i.test(k) ? `${k}: ${v}._id` : col.fields.includes(k) ? `${k}: ${v}.${k}` : `${k}: ${js(val)}`;
    }), "      ");
  }
  lines.push(`      return res.status(${sample?.status || 200}).json(${out});`);
  return solution(q, contract, camel(col.name).toLowerCase(), `${p[2].replace(/-(\w)/g, (x, c) => c.toUpperCase())}${col.model}`, lines, "fa-own-status-action");
}

// ═══ SP25 Block 5 (library): GET /books/by-genre?name=, register + login, borrow / return with JWT ═══

// first JSON block after a label ("Response Example", "Request Example"), inside `text` (default: whole question)
function exampleJson(q, label, text) {
  const raw = text || q.rawQuestion || "";
  const m = raw.match(label);
  if (!m) return null;
  const at = raw.slice(m.index).search(/[[{]/);
  return at < 0 ? null : parseJsonAt(raw, m.index + at);
}
const responseSample = q => successSample(q)?.json ?? exampleJson(q, /Response\s+Example\s*:?/i);
const sortAny = q => sortRule(q) || (() => {
  const m = String(q.rawQuestion || "").match(/sort\s+(?:\w+\s+)?by\s+(\w+)\s+(?:in\s+)?(asc|desc)\w*/i);
  return m ? { field: m[1], dir: /^desc/i.test(m[2]) ? -1 : 1 } : null;
})();
const userCol = data => Object.values(data.cols).find(c => c.fields.some(f => /^password(hash)?$/i.test(f)));
const JWT_HELPER = `
// JWT: id of the logged-in user from "Authorization: Bearer <token>" (null if missing / invalid)
const userIdFromToken = (req) => {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return null;
  try {
    return jwt.verify(header.slice(7), process.env.JWT_SECRET).id;
  } catch (err) {
    return null;
  }
};`;
const jwtHelpers = `const jwt = require("jsonwebtoken");\n${JWT_HELPER}\n`;
const tokenGuard = () => [`      const userId = userIdFromToken(req);`, ...guard("!userId", 401, js("Unauthorized: missing or invalid token"))];

// GET /books/by-genre?name=Fantasy : the path names a reference (array or single), the query is its name
function queryByRefNameSegment(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 2 || !/^by-/i.test(p[1]) || contract.query.length !== 1) return null;
  const col = colForSegment(data, p[0]);
  const seg = p[1].slice(3), qp = contract.query[0];
  const ref = col && refFields(data, col).find(r => lc(singular(r.target.name)) === lc(singular(seg)) || lc(singular(r.field)) === lc(singular(seg)));
  if (!ref) return null;
  const nameField = matchField(qp, ref.target.fields) || ref.target.fields.find(f => /^name$/i.test(f));
  const sample = responseSample(q);
  const item = Array.isArray(sample) ? sample[0] : null;
  if (!nameField || !item) return null;
  const d = docVar(col.name);
  const t = docVar(ref.target.name) === qp ? docVar(ref.target.name) + "Doc" : docVar(ref.target.name);
  const keys = Object.keys(item).filter(k => !/^_?id$/.test(k));
  if (keys.some(k => !col.fields.includes(k))) return null;
  // populate every reference the sample shows as a document (object / array of objects), only the sample's keys
  const pops = refFields(data, col).map(r => {
    const v = Array.isArray(item[r.field]) ? item[r.field][0] : item[r.field];
    if (!v || typeof v !== "object") return null;
    const sel = Object.keys(v).filter(k => !/^_?id$/.test(k));
    return `        .populate("${r.field}", "${sel.join(" ")}")`;
  }).filter(Boolean);
  const sort = sortAny(q);
  const e404 = pickError(errors(q), 404, /./);
  const lines = [`      const { ${qp} } = req.query;`, "",
    `      // find the ${singular(ref.target.name)} by its ${nameField} first, then the ${col.name} that contain its _id`,
    `      const ${t} = ${qp} ? await db.${ref.target.model}.findOne({ ${nameField}: ${qp} }).lean() : null;`,
    ...(e404 ? guard(`!${t}`, 404, paramMessage(e404.message, qp)) : [`      if (!${t}) {`, `        return res.status(200).json([]);`, `      }`]), "",
    `      const ${d}List = await db.${col.model}.find({ ${ref.field}: ${t}._id })`,
    `        .select("${keys.join(" ")}")`,
    ...pops,
    sort ? `        .sort({ ${sort.field}: ${sort.dir} })` : "",
    `        .lean();`, "",
    `      return res.status(200).json(${d}List);`].filter(x => x !== "");
  return solution(q, contract, camel(col.name).toLowerCase(), `get${col.model}sBy${cap(singular(seg))}`, lines, "fa-query-by-ref-name-segment");
}

// POST /users/register (+ POST /users/login written in the same question)
function registerLogin(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || !/register|signup/i.test(p[p.length - 1] || "")) return null;
  const raw = String(q.rawQuestion || "");
  const col = colForSegment(data, p[0]) || userCol(data);
  const pw = col && col.fields.find(f => /^password(hash)?$/i.test(f));
  if (!pw) return null;
  const loginAt = raw.search(/\bLogin\b[\s\S]{0,80}?(?:Endpoint|UR[LI])\s*:/i);
  const regText = loginAt > 0 ? raw.slice(0, loginAt) : raw;
  const body = exampleJson(q, /Request\s+(?:Example|Body)\s*:?/i, regText);
  const out = exampleJson(q, /Response\s+Example\s*:?|\b201\b/i, regText);
  if (!body || typeof body !== "object" || !("password" in body)) return null;
  const loginField = col.fields.includes("email") ? "email" : col.fields.find(f => /user(name)?|account/i.test(f));
  if (!loginField || !(loginField in body)) return null;
  const inFields = Object.keys(body).filter(k => k !== "password" && col.fields.includes(k));
  // required fields the request does not send: use the value every given document has (e.g. role)
  const fixed = col.fields.filter(f => !inFields.includes(f) && f !== pw && !/^(_id|__v|createdAt|updatedAt)$/.test(f))
    .map(f => {
      const vals = [...new Set(col.docs.map(x => x[f]))];
      if (vals.some(x => typeof x !== "string")) return null;
      // a role-like field: the ordinary-user value (student / user / customer / member), else the only value
      const plain = /role|type/i.test(f) && vals.find(x => /^(user|student|customer|member|guest|patient)$/i.test(x));
      return plain ? [f, plain] : vals.length === 1 ? [f, vals[0]] : null;
    })
    .filter(Boolean);
  const v = docVar(col.name);
  const outKeys = out && typeof out === "object" && !Array.isArray(out) ? Object.keys(out) : ["_id", ...inFields];
  const dup = pickError(errors(q), null, /exist|taken|unique|already/i)?.message || `${cap(loginField)} already exists`;
  const loginUrl = raw.slice(Math.max(loginAt, 0)).match(/(?:Endpoint|UR[LI])\s*:\s*(?:POST\s+)?(?:https?:\/\/[^\s/]+)?(\/api\/\S*login\S*)/i)?.[1];
  const expires = raw.match(/expiresIn\s*:?\s*['"]?(\w+)['"]?/i)?.[1] || "1h";
  const handlers = [`  register: async (req, res, next) => {
    try {
      const { ${[...inFields, "password"].join(", ")} } = req.body;

      // ${loginField} must be unique
      const existing = await db.${col.model}.findOne({ ${loginField} }).lean();
      if (existing) {
        return res.status(400).json({ error: ${js(dup)} });
      }

      const ${pw} = await bcrypt.hash(String(password), 10);
      const ${v} = await db.${col.model}.create({ ${[...inFields, pw].join(", ")}${fixed.map(([f, val]) => `, ${f}: ${js(val)}`).join("")} });

      return res.status(201).json(${objectLiteral(outKeys.map(k => `${k}: ${v}.${/^_?id$/.test(k) ? "_id" : k}`), "      ")});
    } catch (error) {
      next(error);
    }
  },`];
  const routes = [`ApiRouter.post("${contract.routePath}", authController.register);`];
  if (loginUrl) {
    handlers.push(`  login: async (req, res, next) => {
    try {
      const { ${loginField}, password } = req.body;
      const ${v} = await db.${col.model}.findOne({ ${loginField} });
      const ok = ${v} && (await bcrypt.compare(String(password), ${v}.${pw}));
      if (!ok) {
        return res.status(401).json({ error: "Invalid ${loginField} or password" });
      }
      const token = jwt.sign({ id: ${v}._id }, process.env.JWT_SECRET, { expiresIn: "${expires}" });
      return res.status(200).json({ token });
    } catch (error) {
      next(error);
    }
  },`);
    routes.push(`ApiRouter.post("${loginUrl.replace(/^\/api/, "").split("?")[0]}", authController.login);`);
  }
  return {
    questionId: q.id, controllerFilename: "auth.controller.js", controllerName: "authController", handlerName: "register",
    controllerCode: `const jwt = require("jsonwebtoken");\nconst bcrypt = require("bcryptjs");\nconst db = require("../models");\n\nmodule.exports = {\n${handlers.join("\n")}\n};`,
    routeCode: `const authController = require("../controllers/auth.controller");\n\n${routes.join("\n")}`,
    generator: "fa-register-login",
  };
}

// "Reduce availableCopies by 1" / "Increase book.availableCopies by 1" -> { field, delta }
function stockRule(q) {
  const m = String(q.rawQuestion || "").match(/\b(reduce|decrease|decrement|increase|increment)\s+(?:the\s+)?(?:\w+(?:'s)?[.\s])?(\w+)\s+by\s+1/i);
  return m ? { field: m[2], delta: /^(reduce|decrease|decrement)/i.test(m[1]) ? -1 : 1 } : null;
}

// POST /borrow/borrow (Bearer token) : create a record for the logged-in user, take one unit from the referenced doc
function jwtCreateWithStock(q, contract, data) {
  const raw = String(q.rawQuestion || "");
  if (contract.method !== "POST" || contract.params.length || !/Bearer|JWT/i.test(raw)) return null;
  const st = stockRule(q);
  if (!st || st.delta !== -1) return null;
  const p = parts(contract.endpoint);
  const col = colForSegment(data, p[0]);
  const body = exampleJson(q, /Request\s+(?:Example|Body)\s*:?/i);
  const out = exampleJson(q, /Response\s+Example\s*:?|\b201\b/i);
  if (!col || !body || !out || Array.isArray(out)) return null;
  const idKey = Object.keys(body).find(k => /Id$/.test(k) && colForSegment(data, k.replace(/Id$/, "")));
  const item = idKey && colForSegment(data, idKey.replace(/Id$/, ""));
  if (!item || !item.fields.includes(st.field)) return null;
  const users = userCol(data);
  const iv = docVar(item.name), v = docVar(col.name);
  const props = [];
  for (const [k, val] of Object.entries(out)) {
    if (/^_?id$/.test(k)) continue;
    if (users && lc(singular(k)) === lc(singular(users.name)) || /^user(Id)?$/i.test(k)) props.push(`${k}: userId`);
    else if (lc(k + "Id") === lc(idKey) || k === idKey) props.push(`${k}: ${idKey}`);
    else if (k in body) props.push(`${k}: ${k}`);
    else if (/date|at$/i.test(k)) props.push(`${k}: new Date()`);
    else if (typeof val === "boolean" || typeof val === "number") props.push(`${k}: ${js(val)}`);
    else return null;
  }
  const missingInSchema = props.map(x => x.split(":")[0]).filter(k => !col.fields.includes(k));
  const lines = [...tokenGuard(), "",
    `      const { ${Object.keys(body).join(", ")} } = req.body;`,
    ...guard(`!mongoose.Types.ObjectId.isValid(${idKey})`, 400, "`" + `Invalid ${idKey}: \${${idKey}}` + "`"), "",
    `      const ${iv} = await db.${item.model}.findById(${idKey});`,
    ...guard(`!${iv}`, 404, js(`${item.model} not found`)),
    ...guard(`${iv}.${st.field} <= 0`, 400, js(`${item.model} is not available`)), "",
    `      ${iv}.${st.field} -= 1;`,
    `      await ${iv}.save();`, "",
    missingInSchema.length ? `      // ${missingInSchema.join(", ")} is not in the given data: strict:false keeps it (or add it to the model)` : "",
    `      const ${v} = new db.${col.model}(${objectLiteral(props, "      ")}${missingInSchema.length ? ", null, { strict: false }" : ""});`,
    `      await ${v}.save();`, "",
    `      return res.status(201).json(${v});`].filter(x => x !== "");
  return solution(q, contract, camel(col.name).toLowerCase(), `create${col.model}`, lines, "fa-jwt-create-with-stock", jwtHelpers);
}

// POST /borrow/return/:id (Bearer token) : the record must belong to the user; mark it, give the unit back
function jwtReturnWithStock(q, contract, data) {
  const raw = String(q.rawQuestion || "");
  if (!/POST|PUT|PATCH/.test(contract.method) || contract.params.length !== 1 || !/Bearer|JWT/i.test(raw)) return null;
  const st = stockRule(q);
  if (!st || st.delta !== 1) return null;
  const col = colForSegment(data, parts(contract.endpoint)[0]);
  const link = col && refFields(data, col).find(r => r.target.fields.includes(st.field) && !r.many);
  if (!link) return null;
  // "Update the borrow record with returned: true and returnDate: new Date()"
  const upd = raw.match(/with\s+((?:\w+\s*:\s*[^,\n]+?(?:,\s*|\s+and\s+)?)+)\.?\s*\n/i)?.[1] || "";
  const sets = [...upd.matchAll(/(\w+)\s*:\s*(true|false|new Date\(\)|\d+)/g)].map(m => [m[1], m[2]]);
  if (!sets.length) return null;
  const out = exampleJson(q, /Response\s+Example\s*:?|\b200\b/i);
  const id = contract.params[0], v = docVar(col.name);
  const owner = /belong/i.test(raw) ? (col.fields.find(f => /^user(Id)?$/i.test(f)) || "user") : null;
  const flag = sets.find(([, val]) => val === "true");
  const outProps = out && typeof out === "object" && !Array.isArray(out) ? Object.entries(out).map(([k, val]) =>
    sets.some(([f]) => f === k) ? `${k}: ${v}.${k}` : `${k}: ${js(val)}`) : null;
  const lines = [...tokenGuard(), "",
    `      const { ${id} } = req.params;`,
    ...guard(`!mongoose.Types.ObjectId.isValid(${id})`, 400, "`" + `Invalid ${id}: \${${id}}` + "`"), "",
    `      const ${v} = await db.${col.model}.findById(${id}).lean();`,
    ...guard(`!${v}`, 404, js(`${col.model} record not found`)),
    ...(owner ? ["", `      // the record must belong to the logged-in user`, ...guard(`String(${v}.${owner}) !== String(userId)`, 403, js(`This ${singular(col.name)} record does not belong to you`))] : []),
    ...(flag ? guard(`${v}.${flag[0]} === true`, 400, js(`${cap(singular(col.name))} record is already ${flag[0]}`)) : []), "",
    ...sets.map(([f, val]) => `      ${v}.${f} = ${val};`),
    `      await db.${col.model}.updateOne({ _id: ${id} }, { $set: { ${sets.map(([f]) => `${f}: ${v}.${f}`).join(", ")} } }, { strict: false });`,
    `      await db.${link.target.model}.findByIdAndUpdate(${v}.${link.field}, { $inc: { ${st.field}: 1 } });`, "",
    `      return res.status(200).json(${outProps ? objectLiteral(outProps, "      ") : v});`];
  return solution(q, contract, camel(col.name).toLowerCase(), `return${col.model}`, lines, "fa-jwt-return-with-stock", jwtHelpers);
}

// ═══ FA24 (employees): output keys renamed / joined from nested fields, department + its employees,
//     create a parent with its children in one request (model validation) ═══

// sample after "Example:" (FA24 has no "200 OK" label); the first JSON block after it that is not a request body
function fa24Sample(q) {
  const raw = String(q.rawQuestion || "");
  const res = raw.match(/Response\s*\((?:200|201)[^)]*\)\s*:?/i);
  if (res) return { status: /201/.test(res[0]) ? 201 : 200, json: exampleJson(q, new RegExp(res[0].replace(/[()]/g, "\\$&"))) };
  const at = raw.search(/\bExample\s*:/i);
  if (at < 0 || /Request\s+body/i.test(raw)) return null;
  const json = exampleJson(q, /\bExample\s*:/i);
  return json ? { status: 200, json } : null;
}
// object field with first/last name parts -> expression of the full name
function fullNameExpr(col, d) {
  const first = col.docs[0] || {};
  for (const f of col.fields) {
    const v = first[f];
    if (!v || typeof v !== "object" || Array.isArray(v) || oid(v)) continue;
    const ks = Object.keys(v);
    const fn = ks.find(k => /^first/i.test(k)), ln = ks.find(k => /^last/i.test(k)), mn = ks.find(k => /^middle/i.test(k));
    if (fn && ln) return `[${d}.${f}?.${fn}, ${mn ? `${d}.${f}?.${mn}, ` : ""}${d}.${f}?.${ln}].filter(Boolean).join(" ")`;
  }
  return null;
}
// one sample key -> expression on document d of col; refs to populate are added to pop (field -> display)
function exampleKey(key, val, col, data, d, pop) {
  const first = col.docs[0] || {};
  if (/^_?id$/i.test(key) || lc(key) === lc(camel(col.name) + "Id")) return `${d}._id`;
  const ref = refFields(data, col).find(r => lc(r.field) === lc(key) || lc(r.field) === lc(key + "Id"));
  if (ref && !ref.many && typeof val === "string") { pop.set(ref.field, ref.display); return `${d}.${ref.field}?.${ref.display} ?? ""`; }
  const direct = col.fields.find(f => f === key);
  if (direct && !(first[direct] && typeof first[direct] === "object")) return val === "" ? `${d}.${direct} || ""` : `${d}.${direct}`;
  if (/^(full)?name$/i.test(key)) { const e = fullNameExpr(col, d); if (e) return e; }
  if (/^dob$/i.test(key)) { const f = col.fields.find(x => /birth/i.test(x)); if (f) return `${d}.${f}`; }
  // embedded array with renamed keys: dependents [{ name <- fullName, relation }]
  const arr = col.fields.find(f => f === key && Array.isArray(first[f]));
  if (arr) {
    const subs = [...new Set(col.docs.flatMap(x => (x[arr] || []).flatMap(e => e && typeof e === "object" ? Object.keys(e) : [])))];
    const item = Array.isArray(val) && val[0] && typeof val[0] === "object" ? val[0] : null;
    if (!item) return `${d}.${arr}`;
    const props = [];
    for (const k of Object.keys(item)) {
      const s = subs.find(x => x === k) || subs.find(x => lc(x).endsWith(lc(k)));
      if (!s) return null;
      props.push(`${k}: entry.${s}`);
    }
    return `(${d}.${arr} || []).map((entry) => ({ ${props.join(", ")} }))`;
  }
  // a key inside an embedded object: email -> account.email
  for (const f of col.fields) {
    const v = first[f];
    if (v && typeof v === "object" && !Array.isArray(v) && !oid(v) && key in v) return `${d}.${f}?.${key}`;
  }
  return null;
}

// GET /employee/list : every document, keys from the Example (renamed / joined / nested / populated)
function listFromExample(q, contract, data) {
  if (contract.method !== "GET" || contract.params.length || contract.query.length) return null;
  const s = fa24Sample(q);
  if (!s || !Array.isArray(s.json) || !s.json[0] || typeof s.json[0] !== "object") return null;
  const col = colForSegment(data, parts(contract.endpoint)[0]);
  if (!col) return null;
  const d = docVar(col.name), pop = new Map(), props = [];
  for (const k of Object.keys(s.json[0])) {
    // value of this key in the first sample item that has a non-empty one (dependents: [] in the first item)
    const v = (s.json.find(x => x && x[k] != null && !(Array.isArray(x[k]) && !x[k].length)) || s.json[0])[k];
    const e = exampleKey(k, v, col, data, d, pop);
    if (!e) return null;
    props.push(`${k}: ${e}`);
  }
  // only papers whose output is reshaped (joined name, nested or renamed fields): plain lists stay with older generators
  if (!props.some(p => /\.join\(" "\)|\.map\(\(entry\)/.test(p))) return null;
  const lines = [`      const ${d}List = await db.${col.model}.find()`,
    ...[...pop].map(([f, sel]) => `        .populate("${f}", "${sel}")`),
    `        .lean();`, "",
    `      const result = ${d}List.map((${d}) => (${objectLiteral(props, "      ")}));`, "",
    `      return res.status(200).json(result);`];
  return solution(q, contract, camel(col.name).toLowerCase(), `list${col.model}s`, lines, "fa-list-from-example");
}

// GET /department/:departmentId : { department, manager, employees: [{ id, fullName }] }
function parentWithChildrenExample(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 2 || !/^:\w+$/.test(p[1])) return null;
  const parent = colForSegment(data, p[0]);
  const s = fa24Sample(q);
  if (!parent || !s || Array.isArray(s.json) || typeof s.json !== "object") return null;
  const listKey = Object.keys(s.json).find(k => Array.isArray(s.json[k]));
  const child = listKey && colForSegment(data, listKey);
  const link = child && refFields(data, child).find(r => r.target === parent && !r.many);
  if (!link || !s.json[listKey][0]) return null;
  const id = p[1].slice(1), pv = docVar(parent.name), cv = docVar(child.name);
  const itemProps = [];
  for (const [k, v] of Object.entries(s.json[listKey][0])) {
    const e = exampleKey(k, v, child, data, cv, new Map());
    if (!e) return null;
    itemProps.push(`${k}: ${e}`);
  }
  const nameOf = fullNameExpr(child, "x");
  const outer = [], pre = [];
  let filter = "";
  for (const k of Object.keys(s.json)) {
    if (k === listKey) continue;
    if (lc(singular(k)) === lc(singular(parent.name))) { outer.push(`${k}: ${pv}.${parent.fields.find(f => /name|title/i.test(f)) || "_id"}`); continue; }
    // "manager": the child field of that name; the person without one is the manager, the others are listed
    if (child.fields.includes(k) && nameOf) {
      pre.push(`      // the ${singular(child.name)} without a ${k} is the ${k}; the others are listed under ${listKey}`,
        `      const head = list.find((x) => !x.${k});`);
      outer.push(`${k}: head ? ${nameOf.replace(/\bx\b/g, "head")} : ""`);
      filter = `.filter((x) => x.${k})`;
      continue;
    }
    return null;
  }
  outer.push(`${listKey}: list${filter}.map((${cv}) => (${objectLiteral(itemProps, "        ")}))`);
  const e404 = pickError(errors(q), 404, /./);
  const lines = [`      const { ${id} } = req.params;`, "",
    ...guard(`!mongoose.Types.ObjectId.isValid(${id})`, 400, "`" + `Invalid ${id}: \${${id}}` + "`"), "",
    `      const ${pv} = await db.${parent.model}.findById(${id}).lean();`,
    ...guard(`!${pv}`, 404, e404 ? paramMessage(e404.message, id) : js(`${parent.model} not found`)), "",
    `      const list = await db.${child.model}.find({ ${link.field}: ${id} }).lean();`,
    ...pre, "",
    `      return res.status(200).json(${objectLiteral(outer, "      ")});`];
  return solution(q, contract, camel(parent.name).toLowerCase(), `get${parent.model}With${cap(listKey)}`, lines, "fa-parent-with-children-example");
}

// "employee validation failed: name.middleName: MiddleName is required, gender: other1 is not supported"
// -> the schema options the model needs (shown as a comment: the tool's models come from the JSON only)
function validatorHints(q) {
  const raw = String(q.rawQuestion || "");
  const out = [];
  for (const m of raw.matchAll(/(\w+)\s+validation\s+failed:\s*([^"]+)"/gi)) {
    for (const part of m[2].split(/,\s*(?=[\w.]+:\s)/)) {
      const [path, msg] = [part.slice(0, part.indexOf(":")).trim(), part.slice(part.indexOf(":") + 1).trim()];
      let opt;
      if (/is required$/i.test(msg)) opt = `required: [true, ${js(msg)}]`;
      else if (/not supported/i.test(msg)) opt = `enum: { values: [/* allowed values from the paper */], message: "{VALUE} is not supported" }`;
      else if (/valid email/i.test(msg)) opt = `validate: { validator: (v) => /^\\S+@\\S+\\.\\S+$/.test(v), message: (props) => \`\${props.value} is not a valid email\` }`;
      else if (/strong/i.test(msg)) opt = `validate: { validator: (v) => /^(?=.*[a-z])(?=.*[A-Z])(?=.*[^A-Za-z0-9]).{8,}$/.test(v), message: ${js(msg)} }`;
      else opt = `validate: { validator: (v) => true /* rule from the paper */, message: ${js(msg)} }`;
      out.push(`      //   ${m[1]}.${path}: { ${opt} }`);
    }
  }
  const dup = raw.match(/E11000[^"]*?index:\s*(\w+?)_1/);
  if (dup) out.push(`      //   ${dup[1]}: { unique: true }   (duplicate value -> E11000 error)`);
  return out.length ? [`      // Model validation (put these options in the models - the 500 errors come from them):`, ...out, ""] : [];
}

// POST /department/create : save the parent, then each child with the parent's _id
function createParentWithChildren(q, contract, data) {
  if (contract.method !== "POST" || contract.params.length) return null;
  const parent = colForSegment(data, parts(contract.endpoint)[0]);
  const body = exampleJson(q, /Request\s+body[^:\n]*:?/i);
  const s = fa24Sample(q);
  if (!parent || !body || !s || !s.json || Array.isArray(s.json)) return null;
  const listKey = Object.keys(body).find(k => Array.isArray(body[k]));
  const child = listKey && colForSegment(data, listKey);
  const link = child && refFields(data, child).find(r => r.target === parent && !r.many);
  if (!link) return null;
  const pv = docVar(parent.name), cv = docVar(child.name);
  const nameOf = fullNameExpr(child, "x");
  const build = (obj) => objectLiteral(Object.entries(obj).map(([k, v]) => {
    if (v && typeof v === "object" && !Array.isArray(v)) return `${k}: ${build(v)}`;
    if (Array.isArray(v)) {
      const it = v[0] && typeof v[0] === "object" ? v[0] : {};
      const props = Object.keys(it).map(x => /name/i.test(x) && nameOf ? `${x}: ${nameOf}` : `${x}: x.${x}`);
      return `${k}: ${listKey}Created.map((x) => ({ ${props.join(", ")} }))`;
    }
    if (lc(k) === lc(camel(parent.name) + "Id")) return `${k}: ${pv}._id`;
    const m = k.match(new RegExp(`^${camel(parent.name)}(\\w+)$`, "i"));
    if (m && parent.fields.find(f => lc(f) === lc(m[1]))) return `${k}: ${pv}.${parent.fields.find(f => lc(f) === lc(m[1]))}`;
    if (parent.fields.includes(k)) return `${k}: ${pv}.${k}`;
    return `${k}: ${js(v)}`;
  }), "      ");
  const lines = [...validatorHints(q),
    `      const { ${listKey}, ...${pv}Data } = req.body;`, "",
    `      // save() runs the model validation; a failure goes to catch -> 500 { error: { status, message } }`,
    `      const ${pv} = new db.${parent.model}(${pv}Data);`,
    `      await ${pv}.save();`, "",
    `      const ${listKey}Created = [];`,
    `      for (const item of ${listKey} || []) {`,
    `        const ${cv} = new db.${child.model}({ ...item, ${link.field}: ${pv}._id });`,
    `        await ${cv}.save();`,
    `        ${listKey}Created.push(${cv});`,
    `      }`, "",
    `      return res.status(${s.status || 201}).json(${build(s.json)});`];
  return solution(q, contract, camel(parent.name).toLowerCase(), `create${parent.model}With${cap(listKey)}`, lines, "fa-create-parent-with-children");
}

function generateExtraSolution(q, contract, sampleJsons) {
  const data = buildData(sampleJsons);
  const viaShape = outputShapeRead(q, contract, sampleJsons);
  if (viaShape) return viaShape;
  for (const gen of [ownerSummaryNested, listWithChildren, cancelEmbeddedBooking, queryByRefNameSegment, registerLogin, jwtCreateWithStock, jwtReturnWithStock,
    queryByRefName, childListDeep, monthlyStatusReport, ownStatusAction,
    queryListWithRef, bridgeChildList, chainGroupReport,
    queryListFilter, groupByQuery, childSummary, entryStatusPatch, bulkAddToArray, bulkChildStatus,
    refArrayOfParent,
    listByRefParam, ownerSummary, listWithRefArray,
    ownerOrders, itemSalesReport, updateOrderItems,
    enumQueryList, seatAvailability,
    childrenByParent, membersViaLink, linkGroupReport,
    memberSummary, historyByMember, bulkUpsertByDate,
    sortedComputedList, detailWithChildren, createWithOverlap, groupedReport,
    suCreate, suList, suByRef, suCountByRefName, suAddRefs, createWithTotal, suCreatePlain, suAuth]) {
    try {
      const out = gen(q, contract, data);
      if (out) return out;
    } catch (err) {
      console.warn(`[fa-generators] ${gen.name} skipped: ${err.message}`);
    }
  }
  return null;
}

const withData = fn => (q, contract, sampleJsons) => fn(q, contract, buildData(sampleJsons));
// shapes that must run before the original CRUD generator (it would answer them with a plain save/find)
function preCrudSolution(q, contract, sampleJsons) {
  const data = buildData(sampleJsons);
  for (const gen of [ownerSummaryNested, listWithChildren, cancelEmbeddedBooking, queryByRefNameSegment, jwtCreateWithStock, jwtReturnWithStock, queryByRefName, childListDeep, monthlyStatusReport, ownStatusAction, queryListWithRef, bridgeChildList, chainGroupReport, createWithDateRange, createWithSavedEmbeds, refArrayOfParent, listByRefParam, ownerSummary, listWithRefArray, bookEmbeddedSeats,
    createWithTotal, createWithLinks, bookSeats, createWithStock, createOrderWithStock, updateOrderItems, itemSalesReport]) {
    try {
      const out = gen(q, contract, data);
      if (out) return out;
    } catch (error) { if (process.env.FA_DEBUG) console.warn(`[fa-generators] ${gen.name}: ${error.message}`); }
  }
  return null;
}
// FA24 shapes (Example without a 200 label): before every other generator, strictly gated
function earlySolution(q, contract, sampleJsons) {
  const data = buildData(sampleJsons);
  for (const gen of [labList, labParentChildren, labDeleteEntries, optionalEnumList, parentChildStats, createOrderChecked, listFromExample, parentWithChildrenExample, createParentWithChildren]) {
    try {
      const out = gen(q, contract, data);
      if (out) return out;
    } catch (error) { if (process.env.FA_DEBUG) console.warn(`[fa-generators] ${gen.name}: ${error.message}`); }
  }
  return null;
}

// ═══ Lab12 / Lab34-style papers ═══
// Lab12: "+ URI: /api/videos" with a loose body shape "{ videoId, name, authorName, comments: [ {authorName, content} ] }"
// Lab34: optional ?category filter, customer order statistics, create order with stock checks
// The generated code is kept beginner-simple: find / findById / for-loops / save.
const BT = "`";

// loose shape "{ a, b: [ {c, d} ], msg: 'text' }" -> object (bare keys become null, strings become { __str, quote })
function looseShape(text, start) {
  let i = start;
  const ws = () => { while (i < text.length && /[\s.]/.test(text[i]) && !(text[i] === "." && /\w/.test(text[i + 1] || ""))) i++; };
  function value() {
    ws();
    const ch = text[i];
    if (ch === "{") {
      i++; const o = {};
      for (;;) {
        ws();
        if (i >= text.length) return undefined;
        if (text[i] === "}") { i++; return o; }
        if (text[i] === ",") { i++; continue; }
        const m = text.slice(i).match(/^["']?(\w+)["']?/);
        if (!m) return undefined;
        i += m[0].length; ws();
        if (text[i] === ":") { i++; const v = value(); if (v === undefined) return undefined; o[m[1]] = v; } else o[m[1]] = null;
      }
    }
    if (ch === "[") {
      i++; const a = [];
      for (;;) {
        ws();
        if (i >= text.length) return undefined;
        if (text[i] === "]") { i++; return a; }
        if (text[i] === ",") { i++; continue; }
        const v = value(); if (v === undefined) return undefined; a.push(v);
      }
    }
    if (ch === "'" || ch === '"' || ch === BT) {
      const end = text.indexOf(ch, i + 1);
      if (end < 0) return undefined;
      const s = text.slice(i + 1, end); i = end + 1; return { __str: s, quote: ch };
    }
    const m = text.slice(i).match(/^[\w.-]+/);
    if (!m) return undefined;
    i += m[0].length; return m[0];
  }
  const out = value();
  return out === undefined ? null : out;
}
// "Status: 404 . Body: {...}" blocks (Lab12 cases) and the plain "Status: 200 + Body: ..." success
function labCases(q) {
  const raw = String(q.rawQuestion || "");
  const out = [];
  for (const m of raw.matchAll(/Status\s*:\s*(\d{3})[\s.+]*Body\s*:/gi)) {
    const at = raw.slice(m.index + m[0].length).search(/[{[]/);
    if (at < 0) continue;
    const shape = looseShape(raw, m.index + m[0].length + at);
    if (shape) out.push({ status: Number(m[1]), shape });
  }
  return out;
}
const isLab = q => /\+\s*URI\s*:/i.test(String(q.rawQuestion || ""));
// error body {message: `Author with ${id} not found`} -> [key, js expr]
function labError(shape) {
  const [key, v] = Object.entries(shape || {})[0] || [];
  if (!key || !v || !v.__str) return null;
  return [key, v.quote === BT ? BT + v.__str + BT : js(v.__str)];
}
// reference fields inside embedded entries: comments[].author -> authors
function subRefs(data, col, arr) {
  const first = ((col.docs.find(d => (d[arr] || []).length) || {})[arr] || [])[0] || {};
  const out = {};
  for (const [k, v] of Object.entries(first)) {
    if (!oid(v)) continue;
    const target = colForSegment(data, k.replace(/Id$/, "")) || colByIdValue(data, v, k);
    if (target) out[k] = target;
  }
  return out;
}
const textField = col => col.fields.find(f => /^(name|fullname|title)$/i.test(f)) || col.fields.find(f => typeof (col.docs[0] || {})[f] === "string");
// "<ref><Field>" key -> field of the referenced collection (authorName -> name, productName -> name, sku -> sku)
function refPart(key, refKey, target) {
  const base = refKey.replace(/Id$/, "");
  if (lc(key).startsWith(lc(base)) && key.length > base.length) {
    return matchField(key.slice(base.length), target.fields) || (/name$/i.test(key) ? textField(target) : null);
  }
  return null;
}
const addPop = (pop, path, f) => { const cur = pop.get(path); if (!cur || !cur.split(" ").includes(f)) pop.set(path, cur ? cur + " " + f : f); };
// output key -> expression on doc d; populate paths collected into pop (path -> fields)
function labKey(key, col, data, d, pop) {
  if (/^_?id$/i.test(key) || lc(key) === lc(camel(col.name) + "Id")) return d + "._id";
  if (col.fields.includes(key) && !oid((col.docs[0] || {})[key])) return d + "." + key;
  // <own name><Field>: authorName on authors -> name
  const own = camel(col.name);
  if (lc(key).startsWith(lc(own)) && key.length > own.length) {
    const f = matchField(key.slice(own.length), col.fields) || (/name$/i.test(key) ? textField(col) : null);
    if (f) return d + "." + f;
  }
  // count<Array>: countComments -> comments.length
  const cnt = key.match(/^count(\w+)$/i);
  if (cnt) { const a = col.fields.find(f => lc(f) === lc(cnt[1])); if (a) return d + "." + a + ".length"; }
  for (const r of refFields(data, col)) {
    if (r.many) continue;
    const f = refPart(key, r.field, r.target);
    if (f) { addPop(pop, r.field, f); return d + "." + r.field + "." + f; }
  }
  // "name" of a collection that only has a title
  if (/^name$/i.test(key)) { const t = textField(col); if (t) return d + "." + t; }
  return null;
}
// key of an embedded entry (authorName -> c.author.name, content -> c.content)
function labSubKey(key, col, data, arr, e, pop) {
  const first = ((col.docs.find(x => (x[arr] || []).length) || {})[arr] || [])[0] || {};
  if (key in first && !oid(first[key])) return e + "." + key;
  for (const [k, target] of Object.entries(subRefs(data, col, arr))) {
    const f = refPart(key, k, target) || (key in target.docs[0] ? matchField(key, target.fields) : null);
    if (f) { addPop(pop, arr + "." + k, f); return e + "." + k + "." + f; }
  }
  return null;
}
// properties of one document from a loose shape (embedded arrays mapped)
function labProps(shape, col, data, d, pop, indent) {
  const props = [];
  for (const [k, v] of Object.entries(shape)) {
    if (Array.isArray(v) && v[0] && typeof v[0] === "object" && col.fields.includes(k)) {
      const e = singular(k).charAt(0);
      const sub = [];
      for (const sk of Object.keys(v[0])) { const ex = labSubKey(sk, col, data, k, e, pop); if (!ex) return null; sub.push(sk + ": " + ex); }
      props.push(k + ": " + d + "." + k + ".map((" + e + ") => (" + objectLiteral(sub, indent + "  ") + "))");
      continue;
    }
    if (v && v.__str) { props.push(k + ": " + js(v.__str)); continue; }
    const ex = labKey(k, col, data, d, pop);
    if (!ex) return null;
    props.push(k + ": " + ex);
  }
  return props;
}
const popLines = (pop, indent) => [...pop].map(([p, f]) => indent + '.populate("' + p + '", "' + f + '")');
// query chain: "await db.X.find(...)" + populate/sort lines, ending with ";"
function chain(head, extra, indent) {
  if (!extra.length) return [head + ";"];
  return [head, ...extra.slice(0, -1).map(l => indent + l), indent + extra[extra.length - 1] + ";"];
}

// LAB-1: GET /videos -> every document, populated names, embedded entries mapped
function labList(q, contract, data) {
  const p = parts(contract.endpoint);
  if (!isLab(q) || contract.method !== "GET" || p.length !== 1 || contract.query.length) return null;
  const col = colForSegment(data, p[0]);
  const ok = labCases(q).find(c => c.status === 200);
  if (!col || !ok || !Array.isArray(ok.shape) || !ok.shape[0] || typeof ok.shape[0] !== "object") return null;
  const d = docVar(col.name), pop = new Map();
  const props = labProps(ok.shape[0], col, data, d, pop, "      ");
  if (!props) return null;
  const list = d + "s";
  const lines = [
    "      // lấy tất cả, populate để có tên thay cho id",
    ...chain("      const " + list + " = await db." + col.model + ".find()", popLines(pop, ""), "        "), "",
    "      // đổi mỗi phần tử sang đúng dạng đề yêu cầu",
    "      const result = " + list + ".map((" + d + ") => (" + objectLiteral(props, "      ") + "));", "",
    "      return res.status(200).json(result);"];
  return solution(q, contract, camel(col.name).toLowerCase(), "list" + col.model + "s", lines, "fa-lab-list");
}

// LAB-2: GET /author/:id/videos -> 400 bad id, 404 parent not found, parent + its children
function labParentChildren(q, contract, data) {
  const p = parts(contract.endpoint);
  if (!isLab(q) || contract.method !== "GET" || p.length !== 3 || !/^:\w+$/.test(p[1])) return null;
  const parent = colForSegment(data, p[0]), child = colForSegment(data, p[2]);
  if (!parent || !child || parent === child) return null;
  const link = refFields(data, child).find(r => r.target === parent && !r.many);
  const cases = labCases(q), ok = cases.find(c => c.status === 200);
  if (!link || !ok || Array.isArray(ok.shape) || typeof ok.shape !== "object") return null;
  const id = p[1].slice(1), pv = docVar(parent.name), cv = docVar(child.name);
  const listKey = Object.keys(ok.shape).find(k => Array.isArray(ok.shape[k]));
  if (!listKey || !ok.shape[listKey][0]) return null;
  const pop = new Map();
  const itemProps = labProps(ok.shape[listKey][0], child, data, cv, pop, "        ");
  if (!itemProps) return null;
  const outer = [];
  for (const k of Object.keys(ok.shape)) {
    if (k === listKey) { outer.push(k + ": " + cv + "s.map((" + cv + ") => (" + objectLiteral(itemProps, "        ") + "))"); continue; }
    const ex = labKey(k, parent, data, pv, new Map());
    if (!ex) return null;
    outer.push(k + ": " + ex);
  }
  const e400 = labError(cases.find(c => c.status === 400)?.shape), e404 = labError(cases.find(c => c.status === 404)?.shape);
  const lines = ["      const { " + id + " } = req.params;", ""];
  if (e400) lines.push("      // id sai định dạng -> 400", "      if (!mongoose.Types.ObjectId.isValid(" + id + ")) {", "        return res.status(400).json({ " + e400[0] + ": " + e400[1] + " });", "      }", "");
  lines.push("      const " + pv + " = await db." + parent.model + ".findById(" + id + ");");
  if (e404) lines.push("      // không tìm thấy -> 404", "      if (!" + pv + ") {", "        return res.status(404).json({ " + e404[0] + ": " + e404[1] + " });", "      }");
  lines.push("", "      // các " + child.name + " có " + link.field + " = id này",
    ...chain("      const " + cv + "s = await db." + child.model + ".find({ " + link.field + ": " + id + " })", popLines(pop, ""), "        "), "",
    "      return res.status(200).json(" + objectLiteral(outer, "      ") + ");");
  return solution(q, contract, camel(parent.name).toLowerCase(), "get" + parent.model + cap(child.name), lines, "fa-lab-parent-children");
}

// LAB-3: DELETE /videos/:videoId/comments/:authorId -> remove every embedded entry of that ref, save
function labDeleteEntries(q, contract, data) {
  const p = parts(contract.endpoint);
  if (!isLab(q) || contract.method !== "DELETE" || p.length !== 4 || !/^:\w+$/.test(p[1]) || !/^:\w+$/.test(p[3])) return null;
  const col = colForSegment(data, p[0]);
  const arr = col && col.fields.find(f => lc(f) === lc(p[2]));
  if (!arr) return null;
  const refKey = Object.keys(subRefs(data, col, arr)).find(k => lc(p[3].slice(1)).startsWith(lc(k.replace(/Id$/, ""))));
  const ok = labCases(q).find(c => c.status === 200);
  if (!refKey || !ok || Array.isArray(ok.shape) || typeof ok.shape !== "object") return null;
  const id1 = p[1].slice(1), id2 = p[3].slice(1), d = docVar(col.name), e = singular(arr).charAt(0);
  const outer = [];
  for (const [k, v] of Object.entries(ok.shape)) {
    if (v && v.__str) { outer.push(k + ": " + js(v.__str)); continue; }
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const inner = [];
      for (const sk of Object.keys(v)) { const ex = labKey(sk, col, data, d, new Map()); if (!ex) return null; inner.push(sk + ": " + ex); }
      outer.push(k + ": " + objectLiteral(inner, "      "));
      continue;
    }
    return null;
  }
  const lines = [
    "      const { " + id1 + ", " + id2 + " } = req.params;", "",
    "      const " + d + " = await db." + col.model + ".findById(" + id1 + ");", "",
    "      // giữ lại các " + arr + " KHÔNG phải của " + refKey + " này = xóa hết " + arr + " của " + refKey + " đó",
    "      " + d + "." + arr + " = " + d + "." + arr + ".filter((" + e + ") => " + e + "." + refKey + ".toString() !== " + id2 + ");",
    "      await " + d + ".save();", "",
    "      return res.status(200).json(" + objectLiteral(outer, "      ") + ");"];
  return solution(q, contract, camel(col.name).toLowerCase(), "delete" + cap(singular(arr)) + "s", lines, "fa-lab-delete-entries");
}

// LAB34-1: GET /products?category=X - optional, must be one of the listed values, sorted
function optionalEnumList(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 1 || contract.query.length !== 1) return null;
  const col = colForSegment(data, p[0]), field = contract.query[0];
  const r = rules(q);
  if (!col || !col.fields.includes(field) || !new RegExp("\\b" + field + "\\b[^\\n]*optional", "i").test(r)) return null;
  const vm = r.match(/must\s+be\s+(?:one\s+of\s*:?\s*)?([A-Za-z]\w*(?:\s*,\s*[A-Za-z]\w*)*\s*,?\s*or\s+[A-Za-z]\w*)/i);
  const values = vm ? vm[1].split(/\s*(?:,|\bor\b)\s*/i).map(s => s.trim()).filter(Boolean)
    : [...new Set(col.docs.map(d => d[field]).filter(v => typeof v === "string"))];
  const sample = successSample(q);
  if (!sample || !Array.isArray(sample.json) || !sample.json[0]) return null;
  const d = docVar(col.name), props = [];
  for (const k of Object.keys(sample.json[0])) {
    const f = /^_?id$/i.test(k) ? "_id" : matchField(k, col.fields);
    if (!f) return null;
    props.push(k + ": " + d + "." + f);
  }
  const s = sortAny(q);
  const sort = s ? ".sort({ " + s.field + ": " + s.dir + " })" : "";
  const e = pickError(errors(q), 400, new RegExp("Invalid\\s+" + field, "i"));
  const msg = e ? paramMessage(e.message, field) : BT + "Invalid " + field + ": ${" + field + "}" + BT;
  const list = d + "s";
  const lines = [
    "      const { " + field + " } = req.query;", "",
    "      // có truyền " + field + " mà không nằm trong danh sách cho phép -> 400",
    "      const allowed = " + js(values) + ";",
    "      if (" + field + " && !allowed.includes(" + field + ")) {",
    "        return res.status(400).json({ error: " + msg + " });", "      }", "",
    "      // có " + field + " thì lọc, không có thì lấy hết" + (s ? "; sắp xếp " + s.field + (s.dir < 0 ? " giảm dần" : " tăng dần") : ""),
    "      let " + list + ";",
    "      if (" + field + ") {",
    "        " + list + " = await db." + col.model + ".find({ " + field + ": " + field + " })" + sort + ";",
    "      } else {",
    "        " + list + " = await db." + col.model + ".find()" + sort + ";",
    "      }", "",
    "      const result = " + list + ".map((" + d + ") => (" + objectLiteral(props, "      ") + "));", "",
    "      return res.status(200).json(result);"];
  return solution(q, contract, camel(col.name).toLowerCase(), "list" + col.model + "s", lines, "fa-lab-optional-enum-list");
}

// LAB34-2: GET /customers/:customerId/orders -> parent fields, total<Children>, sum where status is NOT X, children sorted with items
function parentChildStats(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "GET" || p.length !== 3 || !/^:\w+$/.test(p[1])) return null;
  const parent = colForSegment(data, p[0]), child = colForSegment(data, p[2]);
  const sample = successSample(q);
  if (!parent || !child || parent === child || !sample || Array.isArray(sample.json) || typeof sample.json !== "object") return null;
  const link = refFields(data, child).find(r => r.target === parent && !r.many);
  const listKey = Object.keys(sample.json).find(k => Array.isArray(sample.json[k]) && lc(k) === lc(p[2]));
  if (!link || !listKey || !sample.json[listKey][0]) return null;
  const r = rules(q);
  const sum = r.match(/(\w+)\s*:\s*sum\s+of\s+(\w+)[^\n]*?status\s+is\s+NOT\s+([A-Z_]+)/i);
  const countKey = Object.keys(sample.json).find(k => /^total/i.test(k) && lc(k).includes(lc(singular(p[2]))));
  if (!sum || !countKey || !child.fields.includes(sum[2])) return null;
  const id = p[1].slice(1), pv = docVar(parent.name), cv = docVar(child.name), list = cv + "s";
  const childItem = sample.json[listKey][0];
  const arrKey = Object.keys(childItem).find(k => Array.isArray(childItem[k]) && child.fields.includes(k));
  const pop = new Map(), cProps = [];
  for (const k of Object.keys(childItem)) {
    if (k === arrKey) continue;
    const f = matchField(k, child.fields);
    if (!f) return null;
    cProps.push(k + ": " + cv + "." + f);
  }
  if (arrKey) {
    const refs = Object.entries(subRefs(data, child, arrKey));
    const first = ((child.docs.find(x => (x[arrKey] || []).length) || {})[arrKey] || [])[0] || {};
    const formula = r.match(/(\w+)\s*=\s*(\w+)\s*[x×*]\s*(\w+)/i);
    const sub = [];
    for (const k of Object.keys((childItem[arrKey] || [])[0] || {})) {
      if (k in first && !oid(first[k])) { sub.push(k + ": i." + k); continue; }
      if (formula && formula[1] === k) { sub.push(k + ": i." + formula[2] + " * i." + formula[3]); continue; }
      let done = false;
      for (const [rk, target] of refs) {
        const f = matchField(k, target.fields) || refPart(k, rk, target);
        if (f) { addPop(pop, arrKey + "." + rk, f); sub.push(k + ": i." + rk + "." + f); done = true; break; }
      }
      if (!done) return null;
    }
    cProps.push(arrKey + ": " + cv + "." + arrKey + ".map((i) => (" + objectLiteral(sub, "          ") + "))");
  }
  const outer = [];
  for (const k of Object.keys(sample.json)) {
    if (k === listKey) { outer.push(k + ": " + list + ".map((" + cv + ") => (" + objectLiteral(cProps, "        ") + "))"); continue; }
    if (k === countKey) { outer.push(k + ": " + list + ".length"); continue; }
    if (k === sum[1]) { outer.push(k + ": " + k); continue; }
    const f = matchField(k, parent.fields);
    if (!f) return null;
    outer.push(k + ": " + pv + "." + f);
  }
  const sm = r.match(/sorted\s+by\s+(\w+)\s+(asc|desc)/i);
  const s = sm ? { field: sm[1], dir: /^desc/i.test(sm[2]) ? -1 : 1 } : sortAny(q);
  const e400 = pickError(errors(q), 400, /Invalid/i), e404 = pickError(errors(q), 404, /./);
  const extra = [...popLines(pop, ""), ...(s ? [".sort({ " + s.field + ": " + s.dir + " })"] : [])];
  const lines = [
    "      const { " + id + " } = req.params;", "",
    "      if (!mongoose.Types.ObjectId.isValid(" + id + ")) {",
    "        return res.status(400).json({ error: " + (e400 ? paramMessage(e400.message, id) : js("Invalid " + id)) + " });", "      }", "",
    "      const " + pv + " = await db." + parent.model + ".findById(" + id + ");",
    "      if (!" + pv + ") {",
    "        return res.status(404).json({ error: " + (e404 ? paramMessage(e404.message, id) : js(parent.model + " not found")) + " });", "      }", "",
    "      // các " + child.name + " của " + singular(parent.name) + " này" + (s ? ", sắp xếp " + s.field + (s.dir < 0 ? " giảm dần (mới nhất trước)" : " tăng dần") : ""),
    ...chain("      const " + list + " = await db." + child.model + ".find({ " + link.field + ": " + id + " })", extra, "        "), "",
    "      // cộng " + sum[2] + " của các " + child.name + " KHÔNG bị " + sum[3],
    "      let " + sum[1] + " = 0;",
    "      for (const " + cv + " of " + list + ") {",
    "        if (" + cv + ".status !== " + js(sum[3]) + ") {",
    "          " + sum[1] + " = " + sum[1] + " + " + cv + "." + sum[2] + ";", "        }", "      }", "",
    "      return res.status(200).json(" + objectLiteral(outer, "      ") + ");"];
  return solution(q, contract, camel(parent.name).toLowerCase(), "get" + parent.model + "Stats", lines, "fa-lab-parent-child-stats");
}

// LAB34-3: POST /orders { customerId, items: [{ productId, quantity }] } -> every check first, then create + decrease stock
function createOrderChecked(q, contract, data) {
  const p = parts(contract.endpoint);
  if (contract.method !== "POST" || p.length !== 1) return null;
  const order = colForSegment(data, p[0]), body = requestBody(q), sample = successSample(q);
  if (!order || !body || !sample || sample.status !== 201 || Array.isArray(sample.json)) return null;
  const parentKey = Object.keys(body).find(k => /Id$/.test(k) && typeof body[k] === "string");
  const arrKey = Object.keys(body).find(k => Array.isArray(body[k]) && body[k][0] && typeof body[k][0] === "object");
  if (!parentKey || !arrKey || !order.arrays[arrKey]) return null;
  const itemRefKey = Object.keys(body[arrKey][0]).find(k => /Id$/.test(k));
  const qtyKey = Object.keys(body[arrKey][0]).find(k => k !== itemRefKey && typeof body[arrKey][0][k] === "number");
  const parent = colForSegment(data, parentKey.replace(/Id$/, "")), prod = itemRefKey && colForSegment(data, itemRefKey.replace(/Id$/, ""));
  if (!parent || !prod || !qtyKey) return null;
  const stockF = prod.fields.find(f => /stock|available/i.test(f)), priceF = prod.fields.find(f => /price/i.test(f));
  const unitF = order.arrays[arrKey].fields.find(f => /price/i.test(f));
  const codeF = order.fields.find(f => /code$/i.test(f)), dateF = order.fields.find(f => /date/i.test(f)), totalF = order.fields.find(f => /total/i.test(f));
  if (!stockF || !priceF || !unitF || !totalF) return null;
  const r = rules(q), errs = errors(q);
  const pre = r.match(/=\s*"(\w+)"\s*\+\s*\(number\s+of\s+existing\s+\w+\s*\+\s*1\)\s*padded\s+to\s+(\d+)/i);
  const status = r.match(/status\s*=\s*"(\w+)"/i)?.[1];
  const blocked = r.match(/status\s+is\s+([A-Z_]{3,})/)?.[1];
  const E = (st, re, fb) => { const e = pickError(errs, st, re); return e ? e.message : fb; };
  const pv = docVar(parent.name), rv = docVar(prod.name), ov = docVar(order.name);
  const esc = m => m.replace(/[`\\]/g, x => "\\" + x);
  const idMsg = (m, expr) => BT + esc(m).replace(/\b[0-9a-f]{24}\b/i, "${" + expr + "}") + BT;
  const codeOf = c => c.fields.find(f => /code$|^sku$/i.test(f));
  const pc = codeOf(parent), rc = codeOf(prod);
  if (!rc) return null;
  const blockedExpr = BT + esc(E(400, /blocked/i, parent.model + " is " + blocked)).replace(/\b[A-Z]+\d{2,}\b/, "${" + pv + "." + pc + "}") + BT;
  const stockExpr = BT + esc(E(400, /stock/i, "Not enough " + stockF + " for P000: available 0, requested 0"))
    .replace(/\b[A-Z]+\d{2,}\b/, "${" + rv + "." + rc + "}")
    .replace(/(available\s+)\d+/i, "$1${" + rv + "." + stockF + "}")
    .replace(/(requested\s+)\d+/i, "$1${item." + qtyKey + "}") + BT;
  // response: { message, order: {...}, updatedStock: [...] }
  const sj = sample.json;
  const okKey = Object.keys(sj).find(k => sj[k] && typeof sj[k] === "object" && !Array.isArray(sj[k]));
  const stockKey = Object.keys(sj).find(k => Array.isArray(sj[k]));
  if (!okKey) return null;
  const oProps = [];
  for (const k of Object.keys(sj[okKey])) {
    if (/^_?id$/i.test(k)) { oProps.push(k + ": " + ov + "._id"); continue; }
    if (k === arrKey) {
      const sub = [];
      for (const sk of Object.keys((sj[okKey][k] || [])[0] || {})) {
        if (sk === qtyKey) sub.push(sk + ": " + arrKey + "[i]." + qtyKey);
        else if (sk === unitF) sub.push(sk + ": products[i]." + priceF);
        else if (/^sub\s*total$/i.test(sk)) sub.push(sk + ": " + arrKey + "[i]." + qtyKey + " * products[i]." + priceF);
        else {
          const f = matchField(sk, prod.fields) || refPart(sk, itemRefKey, prod);
          if (!f) return null;
          sub.push(sk + ": products[i]." + f);
        }
      }
      oProps.push(k + ": " + arrKey + ".map((item, i) => (" + objectLiteral(sub, "          ") + "))");
      continue;
    }
    if (order.fields.includes(k)) { oProps.push(k + ": " + ov + "." + k); continue; }
    const f = matchField(k, parent.fields);
    if (!f) return null;
    oProps.push(k + ": " + pv + "." + f);
  }
  const outer = [];
  for (const [k, v] of Object.entries(sj)) {
    if (k === okKey) outer.push(k + ": " + objectLiteral(oProps, "        "));
    else if (k === stockKey) outer.push(k + ": products.map((" + rv + ") => ({ " + rc + ": " + rv + "." + rc + ", " + stockF + ": " + rv + "." + stockF + " }))");
    else if (typeof v === "string") outer.push(k + ": " + js(v));
    else return null;
  }
  const g = (cond, st, msg, ind = "      ") => [ind + "if (" + cond + ") {", ind + "  return res.status(" + st + ").json({ error: " + msg + " });", ind + "}"];
  const lines = [
    "      const { " + parentKey + ", " + arrKey + " } = req.body;", "",
    "      // 1. thiếu dữ liệu",
    ...g("!" + parentKey + " || !Array.isArray(" + arrKey + ") || " + arrKey + ".length === 0", 400, js(E(400, /required/i, parentKey + " and " + arrKey + " are required"))), "",
    "      // 2. " + parentKey + " sai định dạng",
    ...g("!mongoose.Types.ObjectId.isValid(" + parentKey + ")", 400, BT + "Invalid " + parentKey + ": ${" + parentKey + "}" + BT), "",
    "      // 3. từng item: " + itemRefKey + " hợp lệ, " + qtyKey + " là số nguyên dương",
    "      for (const item of " + arrKey + ") {",
    ...g("!mongoose.Types.ObjectId.isValid(item." + itemRefKey + ")", 400, BT + "Invalid " + itemRefKey + ": ${item." + itemRefKey + "}" + BT, "        "),
    ...g("typeof item." + qtyKey + " !== \"number\" || !Number.isInteger(item." + qtyKey + ") || item." + qtyKey + " <= 0", 400, js(E(400, new RegExp(qtyKey, "i"), qtyKey + " must be a positive integer")), "        "),
    "      }", "",
    "      // 4. trùng " + itemRefKey,
    "      const seen = [];",
    "      for (const item of " + arrKey + ") {",
    ...g("seen.includes(String(item." + itemRefKey + "))", 400, BT + "Duplicate " + itemRefKey + ": ${item." + itemRefKey + "}" + BT, "        "),
    "        seen.push(String(item." + itemRefKey + "));",
    "      }", "",
    "      // 5. " + singular(parent.name) + " không tồn tại" + (blocked ? " / bị " + blocked : ""),
    "      const " + pv + " = await db." + parent.model + ".findById(" + parentKey + ");",
    ...g("!" + pv, 404, idMsg(E(404, new RegExp(parent.model, "i"), parent.model + " with id = 000000000000000000000000 not found"), parentKey)),
    ...(blocked && pc ? g(pv + ".status === " + js(blocked), 400, blockedExpr) : []), "",
    "      // 6. từng " + singular(prod.name) + ": phải tồn tại và đủ " + stockF + " (chưa ghi gì vào DB)",
    "      const products = [];",
    "      for (const item of " + arrKey + ") {",
    "        const " + rv + " = await db." + prod.model + ".findById(item." + itemRefKey + ");",
    ...g("!" + rv, 404, idMsg(E(404, new RegExp(prod.model, "i"), prod.model + " with id = 000000000000000000000000 not found"), "item." + itemRefKey), "        "),
    ...g(rv + "." + stockF + " < item." + qtyKey, 400, stockExpr, "        "),
    "        products.push(" + rv + ");",
    "      }", "",
    "      // 7. tạo " + singular(order.name) + ": giá lấy từ " + singular(prod.name) + ", tổng = cộng " + qtyKey + " x giá",
    "      const orderItems = [];",
    "      let " + totalF + " = 0;",
    "      for (let i = 0; i < " + arrKey + ".length; i++) {",
    "        orderItems.push({ " + itemRefKey + ": products[i]._id, " + qtyKey + ": " + arrKey + "[i]." + qtyKey + ", " + unitF + ": products[i]." + priceF + " });",
    "        " + totalF + " = " + totalF + " + " + arrKey + "[i]." + qtyKey + " * products[i]." + priceF + ";",
    "      }",
    ...(pre && codeF ? ["      const count = await db." + order.model + ".countDocuments();",
      "      const " + codeF + " = " + js(pre[1]) + " + String(count + 1).padStart(" + pre[2] + ", \"0\");"] : []),
    "      const " + ov + " = await db." + order.model + ".create({",
    ...(pre && codeF ? ["        " + codeF + ": " + codeF + ","] : []),
    "        " + parentKey + ": " + parentKey + ",",
    ...(dateF ? ["        " + dateF + ": new Date(),"] : []),
    ...(status ? ["        status: " + js(status) + ","] : []),
    "        " + arrKey + ": orderItems,",
    "        " + totalF + ": " + totalF + ",",
    "      });", "",
    "      // 8. trừ " + stockF + " của từng " + singular(prod.name),
    "      for (let i = 0; i < products.length; i++) {",
    "        products[i]." + stockF + " = products[i]." + stockF + " - " + arrKey + "[i]." + qtyKey + ";",
    "        await products[i].save();",
    "      }", "",
    "      return res.status(201).json(" + objectLiteral(outer, "      ") + ");"];
  return solution(q, contract, camel(order.name).toLowerCase(), "create" + order.model, lines, "fa-lab-create-order-checked");
}

module.exports = { generateExtraSolution, outputShapeRead, preCrudSolution, earlySolution };
