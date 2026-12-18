require("dotenv").config();
const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");

const app = express();
app.use(cors());
app.use(express.json({ limit: "50mb" }));
app.use(express.static(path.join(__dirname, "public")));

const OLLAMA = process.env.OLLAMA_HOST || "http://localhost:11434";
const OCR_MODEL = process.env.OCR_MODEL || "glm-ocr";
const CODE_MODEL = process.env.CODE_MODEL || "qwen2.5-coder:7b";
const PORT = process.env.PORT || 4000;
const QUESTION_DIR = path.resolve(__dirname, process.env.QUESTION_DIR || "../question");
const JSON_DIR = path.resolve(__dirname, process.env.JSON_DIR || "../");
const RESOURCE_DIR = path.resolve(__dirname, process.env.RESOURCE_DIR || "../resource");
const GENERATOR_VERSION = "sdn302-v29";
const AUTO_REPAIR = process.env.AUTO_REPAIR === "true";
// No-AI mode (default). Set AI_ENABLED=true in .env only if AI is allowed.
const AI_ENABLED = process.env.AI_ENABLED === "true";
const NO_AI_MESSAGE = "AI is disabled (no-AI mode)";

const JsonToSchemaConverter = require("./public/converter");
const { PATTERNS, stripApiPrefix } = require("./patterns");
const { buildSchemaGraph, generateDeterministicSolution } = require("./sdn-generator");

// ─── Helper: safe parse JSON with multiple strategies ───
function safeParseJson(raw) {
  // Strategy 1: clean markdown fences and parse directly
  const cleaned = raw.replace(/```json\s*/g, "").replace(/```\s*/g, "").trim();
  try { return JSON.parse(cleaned); } catch { }

  // Strategy 2: find first { to last }
  try {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end !== -1) {
      return JSON.parse(cleaned.substring(start, end + 1));
    }
  } catch { }

  // Strategy 3: find first [ to last ]
  try {
    const start = cleaned.indexOf('[');
    const end = cleaned.lastIndexOf(']');
    if (start !== -1 && end !== -1) {
      return JSON.parse(cleaned.substring(start, end + 1));
    }
  } catch { }

  return null;
}

function normalizeExamText(text) {
  return String(text || "")
    .replace(/&#x20;|&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, "&")
    .replace(/\\([_@-])/g, "$1")
    .replace(/\r\n/g, "\n");
}

function extractRequestLine(text) {
  const normalized = normalizeExamText(text);
  const match = normalized.match(/\b(GET|POST|PUT|PATCH|DELETE)\s+(?:https?:\/\/[^\s/]+)?(\/api(?:\/[^\s"'<>]*)?)/i);
  if (!match) {
    // Added: papers that write the endpoint as two lines
    //   "URL: http://localhost:9999/api/movie/create"  +  "Method: POST"
    const url = normalized.match(/\bUR[LI]\s*:\s*(?:https?:\/\/[^\s/]+)?(\/api(?:\/[^\s"'<>]*)?)/i);
    const method = normalized.match(/\bMethod\s*:\s*(GET|POST|PUT|PATCH|DELETE)\b/i);
    if (!url || !method) {
      // Added: papers without the /api prefix ("GET: http://localhost:9999/tutorials").
      // The route is generated under /api; mount the router at "/" in that project.
      const bare = normalized.match(/\b(GET|POST|PUT|PATCH|DELETE)\s*:?\s+https?:\/\/[^\s/]+(\/[^\s"'<>]*)/i);
      if (!bare) {
        // "URI: http://localhost:9999/employee/list" + "Method: GET" (no /api prefix, FA24)
        const bareUrl = normalized.match(/\bUR[LI]\s*:\s*https?:\/\/[^\s/]+(\/[^\s"'<>]*)/i);
        if (!bareUrl || !method) return null;
        return { method: method[1].toUpperCase(), url: "/api" + bareUrl[1].replace(/[),.;]+$/, "").replace(/\{(\w+)\}/g, ":$1") };
      }
      return { method: bare[1].toUpperCase(), url: "/api" + bare[2].replace(/[),.;]+$/, "").replace(/\{(\w+)\}/g, ":$1") };
    }
    return { method: method[1].toUpperCase(), url: url[1].replace(/[),.;]+$/, "").replace(/\{(\w+)\}/g, ":$1") };
  }
  return {
    method: match[1].toUpperCase(),
    // "{customerId}" placeholders become Express ":customerId"
    url: match[2].replace(/[),.;]+$/, "").replace(/\{(\w+)\}/g, ":$1"),
  };
}

function extractQuestionMarks(text) {
  const match = normalizeExamText(text).match(/Question\s+\d+\s*\(\s*(\d+(?:\.\d+)?)\s*(?:marks?|points?)\s*\)/i);
  return match ? Number(match[1]) : null;
}

function assertKnownEndpoints(examJson) {
  const invalid = (examJson?.questions || []).filter(q => !q.url || /\/api\/unknown\b/i.test(q.url));
  if (invalid.length) {
    throw new Error(`Cannot detect endpoint for question(s): ${invalid.map(q => q.id).join(", ")}`);
  }
}

// ─── Helper: fallback exam parser from raw OCR text ───
function fallbackParseExam(text) {
  text = normalizeExamText(text);
  const questions = [];
  const blocks = text.split(/(?=Question\s+\d+[\.\:]?)/i);

  blocks.forEach(block => {
    const qNumMatch = block.match(/Question\s+(\d+)/i);
    if (!qNumMatch) return;

    const id = parseInt(qNumMatch[1]);

    const requestLine = extractRequestLine(block);
    const url = requestLine?.url || '/api/unknown';
    const method = requestLine?.method || 'GET';

    // Extract marks
    const marksMatches = [...block.matchAll(/\((\d+(?:\.\d+)?)\s*(?:marks?|points?)\)/gi)];
    const totalMarks = marksMatches.reduce((sum, m) => sum + parseFloat(m[1]), 0);
    const marks = totalMarks || 1;

    // Extract description
    const descMatch = block.match(/Question\s+\d+[\.\:]?\s*\n?(.*?)(?:\n|URL:|Method:|$)/si);
    const description = descMatch ? descMatch[1].trim().substring(0, 200) : 'Question ' + id;

    questions.push({
      id, method, url, description, marks,
      rawQuestion: block.trim(), fallback: true,
      requirements: marksMatches.map(m => ({ text: 'Requirement', mark: parseFloat(m[1]) })),
      populate: [], transformations: [], validations: [], errorCases: [],
      outputSpec: {}
    });
  });

  if (questions.length === 0) {
    questions.push({
      id: 1, method: 'GET', url: '/api/unknown',
      description: 'See exam text', marks: 1,
      requirements: [], populate: [], transformations: [], validations: [], errorCases: [],
      outputSpec: {}
    });
  }

  return { questions, collections: [] };
}

// ─── Helper: split OCR text into per-question blocks ───
function splitIntoQuestions(ocrText) {
  ocrText = normalizeExamText(ocrText);
  const blocks = [];
  const parts = ocrText.split(/(?=Question\s+\d+[\.\s])/i);
  parts.forEach(part => {
    const numMatch = part.match(/Question\s+(\d+)/i);
    if (numMatch) {
      blocks.push({ questionNum: parseInt(numMatch[1]), rawText: part.trim() });
    }
  });
  if (blocks.length) return blocks;
  // Lab-style papers: "1. Get all videos" ... "+ URI: /api/videos" (no "Question N" headings)
  for (const part of ocrText.split(/(?=^[ \t]*\d+\.\s+[A-Za-z])/m)) {
    const numMatch = part.match(/^[ \t]*(\d+)\.\s+/);
    if (numMatch && /\bUR[LI]\s*:/i.test(part)) blocks.push({ questionNum: parseInt(numMatch[1]), rawText: part.trim() });
  }
  return blocks;
}

// ─── Helper: fallback spec for a single question block ───
function fallbackSingleQuestion(block) {
  const text = normalizeExamText(block.rawText);
  const id = block.questionNum;

  const requestLine = extractRequestLine(text);
  const url = requestLine?.url || '/api/unknown';
  const method = requestLine?.method || 'GET';

  const marksMatches = [...text.matchAll(/\((\d+(?:\.\d+)?)\s*(?:marks?|points?)\)/gi)];
  const totalMarks = marksMatches.reduce((sum, m) => sum + parseFloat(m[1]), 0);
  const marks = totalMarks || 1;

  const descMatch = text.match(/Question\s+\d+[\.\:]?\s*\n?(.*?)(?:\n|URL:|Method:|$)/si);
  const description = descMatch ? descMatch[1].trim().substring(0, 200) : 'Question ' + id;

  return {
    id, method, url, description, marks,
    rawQuestion: text, fallback: true,
    requirements: marksMatches.map(m => ({ text: 'Requirement', mark: parseFloat(m[1]) })),
    populate: [], transformations: [], validations: [], errorCases: [],
    input: {}, output: { shape: 'single' }, transforms: [], logic: {},
    errors: [], outputSpec: {}
  };
}

function deterministicQuestionSpec(block) {
  const question = fallbackSingleQuestion(block);
  if (!extractRequestLine(question.rawQuestion)) return null;
  const contract = buildRequirementContract(question);
  const hasStructuredRules = contract.rules.length > 0 || contract.expectedErrors.length > 0 || contract.success.fields.length > 0;
  if (!hasStructuredRules) return null;
  question.fallback = false;
  question.deterministic = true;
  question.input = {
    params: Object.fromEntries(contract.params.map(field => [field, /id$/i.test(field) ? "ObjectId" : "string"])),
    query: Object.fromEntries(contract.query.map(field => [field, "string"])),
    body: {},
  };
  question.output = {
    successStatus: contract.success.status,
    shape: /\[\s*\{/m.test(question.rawQuestion) ? "array" : contract.success.shape,
    fields: contract.success.fields,
  };
  question.errors = contract.expectedErrors;
  question.validations = [];
  if (/ObjectId/i.test(question.rawQuestion)) {
    for (const field of contract.params.filter(name => /id$/i.test(name))) {
      question.validations.push({ field, type: "ObjectId", rule: "valid ObjectId" });
    }
  }
  for (const field of contract.requiredQuery) {
    question.validations.push({ field, rule: "required" });
  }
  return question;
}

// ─── Helper: extract model name from URL ───
function modelNameFromUrl(url) {
  // /api/movie/create → "Movie", /api/stars/:id → "Star"
  const seg = (url || '').split('/')[2];
  if (!seg) return null;
  let name = seg.replace(/-/g, '');
  if (name.toLowerCase() === 'classes') name = 'class';
  else if (name.endsWith('ies')) name = name.slice(0, -3) + 'y';
  else if (name.endsWith('s') && !name.endsWith('ss')) name = name.slice(0, -1);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

// ─── Helper: check if we can build route deterministically ───
function canBuildFromSpec(q) {
  return q.outputSpec && q.outputSpec.bodyShape && modelNameFromUrl(q.url) !== null;
}

// ─── Helper: infer model name from spec + sampleJsons ───
function inferModelName(spec, sampleJsons) {
  const url = spec.url || '';
  const segments = url.split('/').filter(Boolean);
  const seg = segments[1] || segments[0]; // after "api"
  if (!seg) return modelNameFromUrl(url);

  const keys = Object.keys(sampleJsons || {});
  let matched = keys.find(k => k.toLowerCase() === seg.toLowerCase());
  if (!matched) matched = keys.find(k => k.toLowerCase() === seg.toLowerCase() + 's');
  if (!matched) matched = keys.find(k => k.toLowerCase().startsWith(seg.toLowerCase()));

  if (matched) {
    let name = matched;
    if (name.toLowerCase() === 'classes') name = 'class';
    else if (name.endsWith('ies')) name = name.slice(0, -3) + 'y';
    else if (name.endsWith('s') && !name.endsWith('ss')) name = name.slice(0, -1);
    return name.charAt(0).toUpperCase() + name.slice(1);
  }

  return modelNameFromUrl(url);
}

// ─── Helper: check if route is auth-related (skip generation) ───
function isAuthRoute(spec) {
  return /login|logout|register|protect|verify|\/auth(?:\/|$)/i.test(spec.url || '');
}

// ─── Helper: generate route code from pattern library ───
function generateFromPatterns(spec, sampleJsons) {
  const modelName = inferModelName(spec, sampleJsons);
  if (!modelName) return null;

  for (const [name, pattern] of Object.entries(PATTERNS)) {
    if (pattern.detect(spec)) {
      console.log(`[Q${spec.id}] Matched pattern: ${name}`);
      return pattern.generate(spec, modelName);
    }
  }

  return null;
}

// Complex exam requirements must not be reduced to a generic CRUD pattern.
function needsControllerGeneration(spec) {
  // SDN302 submissions use the model-controller-route template. Keep all
  // business logic in controllers, including otherwise-simple CRUD questions.
  return Boolean(spec);
}

function cleanEndpointUrl(url) {
  return stripApiPrefix((url || "/").split("?")[0]) || "/";
}

function getApiMountPath() {
  try {
    const targetServer = fs.readFileSync(path.join(RESOURCE_DIR, "server.js"), "utf8");
    const match = targetServer.match(/app\.use\(\s*["']([^"']+)["']\s*,\s*ApiRouter\s*\)/);
    if (match) return match[1].replace(/\/$/, "") || "/";
  } catch { }
  return "/api";
}

function routePathForEndpoint(url) {
  const endpointPath = String(url || "/").split("?")[0] || "/";
  const mountPath = getApiMountPath();
  if (mountPath !== "/" && endpointPath.startsWith(`${mountPath}/`)) {
    return endpointPath.slice(mountPath.length) || "/";
  }
  return endpointPath;
}

function controllerBaseName(url) {
  const first = cleanEndpointUrl(url).split("/").filter(Boolean)[0] || "api";
  const singular = first.toLowerCase() === "classes" ? "class" : first.endsWith("ies")
    ? first.slice(0, -3) + "y"
    : first.endsWith("s") ? first.slice(0, -1) : first;
  return singular.replace(/[^a-zA-Z0-9_-]/g, "").toLowerCase() || "api";
}

function stripMarkdownFences(code) {
  return String(code || "")
    .replace(/^\s*```(?:javascript|js)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .replace(/```(?:javascript|js)?/gi, "")
    .replace(/```/g, "")
    .trim();
}

// access_key middleware: role and messages come from the question ("Role must be \"admin\"" / "customer")
function accessKeyRole(q) {
  const raw = q.rawQuestion || "";
  if (!/access_key/i.test(raw)) return null;
  const m = raw.match(/role\s+must\s+be\s*["'`“]?(\w+)/i);
  if (m) return m[1].toLowerCase();
  return /admin\s+only|admin\s+access/i.test(raw) ? "admin" : null;
}
function requiresAdminAccessKey(q) {
  return Boolean(accessKeyRole(q));
}

function attachAccessKeyMiddleware(q, solution) {
  const role = accessKeyRole(q);
  if (!role || !solution) return solution;
  const Role = role.charAt(0).toUpperCase() + role.slice(1);
  const raw = q.rawQuestion || "";
  const msg = (re, fallback) => {
    for (const m of raw.matchAll(/["']error["']\s*:\s*"((?:[^"\\]|\\.)*)"/g)) if (re.test(m[1])) return m[1];
    return fallback;
  };
  const noKey = msg(/no\s+access\s+key/i, "No access key");
  const badKey = msg(/invalid.*access\s+key|unauthorized/i, "Invalid or unauthorized access key");
  const badRole = msg(new RegExp(`${role}.*required|${role}\\s+access`, "i"), `${Role} access required`);
  const middlewareName = `require${Role}AccessKey`;
  const middlewareFilename = `${middlewareName}.js`;
  const middlewareCode = `const db = require("../models");

module.exports = async (req, res, next) => {
  try {
    const accessKey = req.get("access_key");

    if (!accessKey) {
      return res.status(403).json({ error: ${JSON.stringify(noKey)} });
    }

    const user = await db.User.findOne({ access_key: accessKey }).lean();

    if (!user) {
      return res.status(403).json({ error: ${JSON.stringify(badKey)} });
    }

    if (user.role !== ${JSON.stringify(role)}) {
      return res.status(403).json({ error: ${JSON.stringify(badRole)} });
    }

    req.accessUser = user;
    return next();
  } catch (error) {
    next(error);
  }
};`;
  let routeCode = stripMarkdownFences(solution.routeCode || "");
  if (!routeCode.includes(`require("../middlewares/${middlewareName}")`)) {
    routeCode = `const ${middlewareName} = require("../middlewares/${middlewareName}");\n${routeCode}`;
  }
  routeCode = routeCode.replace(
    /(ApiRouter\.\w+\s*\(\s*["'][^"']+["']\s*,\s*)(?!require\w*AccessKey\s*,)/,
    `$1${middlewareName}, `,
  );
  return { ...solution, routeCode, middlewareFilename, middlewareCode };
}

function normalizeAggregationObjectIds(code) {
  let result = String(code || "");
  // Merge a prematurely awaited Model.find() back into its subsequent query
  // chain. Model.find() resolves to an array; populate/sort belong to Query.
  result = result.replace(
    /const\s+(\w+)\s*=\s*await\s+(db\.\w+\.find\s*\([^;]*\))\s*;([\s\S]{0,320}?)const\s+(\w+)\s*=\s*await\s+\1(\s*\.populate\s*\([\s\S]*?\)\s*(?:\.sort\s*\([^;]*\))?(?:\s*\.select\s*\([^;]*\))?(?:\s*\.lean\s*\(\s*\))?)\s*;/g,
    (whole, source, query, between, target, chain) =>
      `${between}const ${target} = await ${query}${chain};`,
  );
  // Normalize strict comparisons between a stringified MongoDB id and an id
  // variable. Calling toString() on both sides works whether the variable was
  // obtained from a document or from a validated request string.
  result = result.replace(
    /(\b\w+(?:\.\w+)*\._id\.toString\s*\(\s*\)\s*===\s*)(\w+Id)\b(?!\s*\.toString)/g,
    "$1$2.toString()",
  );
  result = result.replace(
    /(\b\w+Id)\b(?!\s*\.toString)(\s*===\s*\w+(?:\.\w+)*\._id\.toString\s*\(\s*\))/g,
    "$1.toString()$2",
  );
  // If an embedded reference is mapped immediately after a simple status
  // filter, guard that optional reference in the same predicate.
  result = result.replace(
    /\.filter\(\s*\(?(\w+)\)?\s*=>\s*(\1\.status\s*===\s*["'][^"']+["'])\s*\)(\s*\.map\(\s*\(?\1\)?\s*=>\s*\1\.studentId\b)/g,
    ".filter(($1) => $2 && $1.studentId)$3",
  );
  // Preserve ObjectIds taken from Mongoose documents. Aggregation does not
  // cast strings, so converting them to strings and converting them back is
  // both risky and unnecessary.
  result = result.replace(
    /(\.map\s*\(\s*(\w+)\s*=>\s*\2\.studentId)\.toString\s*\(\s*\)(\s*\))/g,
    "$1$3",
  );
  const aliases = [];
  result = result.replace(
    /\s*(?:const|let)\s+(\w+)\s*=\s*(\w+)\.map\s*\(\s*\w+\s*=>\s*(?:new\s+)?mongoose\.Types\.ObjectId\s*\(\s*\w+\s*\)\s*\)\s*;?/g,
    (line, alias, source) => {
      aliases.push([alias, source]);
      return "";
    },
  );
  for (const [alias, source] of aliases) {
    result = result.replace(new RegExp(`\\b${alias}\\b`, "g"), source);
  }
  if (/const\s+classDoc\s*=\s*await\s+db\.Class\.findById/.test(result)) {
    result = result.replace(/(?<!new\s)mongoose\.Types\.ObjectId\s*\(\s*classId\s*\)/g, "classDoc._id");
  }
  const membershipPairs = [...result.matchAll(
    /\b(\w+)\.filter\s*\(\s*\(?\w+\)?\s*=>\s*!\s*(\w+)\.includes\s*\(/g,
  )];
  for (const pair of membershipPairs) {
    for (const variable of [pair[1], pair[2]]) {
      const declaration = new RegExp(
        `((?:const|let)\\s+${variable}\\s*=\\s*[\\s\\S]{0,500}?\\.map\\s*\\(\\s*\\(?(\\w+)\\)?\\s*=>\\s*\\2\\.studentId)(?!\\.toString)(\\s*\\)\\s*;)`,
      );
      result = result.replace(declaration, "$1.toString()$3");
    }
  }
  const bulkResult = result.match(/(?:const|let)\s+(\w+)\s*=\s*await\s+db\.\w+\.bulkWrite\s*\(/)?.[1];
  if (bulkResult && /(?:const|let)\s+updatedCount\s*=/.test(result)) {
    result = result.replace(
      /((?:const|let)\s+updatedCount\s*=)[^;]+;/,
      `$1 ${bulkResult}.matchedCount ?? ${bulkResult}.nMatched ?? 0;`,
    );
  }
  return result;
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null || value === "") return [];
  return [value];
}

function fieldNames(value) {
  if (Array.isArray(value)) {
    return value.map(field => typeof field === "string" ? field : field?.name || field?.field).filter(Boolean);
  }
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") return Object.keys(value);
  return [];
}

function buildRequirementContract(q) {
  const rawQuestion = normalizeExamText(q.rawQuestion || "");
  const endpoint = String(q.url || "");
  const endpointPath = endpoint.split("?")[0];
  const queryText = endpoint.split("?")[1] || "";
  const params = [...endpointPath.matchAll(/:(\w+)/g)].map(match => match[1]);
  const query = queryText.split("&").map(pair => pair.split("=")[0]).filter(Boolean);
  const rulesBlock = rawQuestion.match(/Business\s+Rules([\s\S]*?)(?:Expected\s+Response|$)/i)?.[1] || "";
  // Fix: "Business Rules:" left a ":" line here that made every deterministic generator give up.
  const rules = rulesBlock.split(/\n/).map(line => line.replace(/^\s*[-*•▪■]\s*/, "").trim()).filter(line => /\w/.test(line));
  const expectedErrors = [];
  for (const match of rawQuestion.matchAll(/["']error["']\s*:\s*["']([^"']+)["']/gi)) {
    const preceding = rawQuestion.slice(Math.max(0, match.index - 180), match.index);
    const statuses = [...preceding.matchAll(/\b(400|401|403|404|409|422)\b/g)];
    expectedErrors.push({
      status: statuses.length ? Number(statuses[statuses.length - 1][1]) : null,
      message: match[1],
    });
  }
  const outputLine = rawQuestion.match(/Output\s+fields?\s*:\s*([^\n]+)/i)?.[1] || "";
  const outputFields = fieldNames(q.output?.fields).length
    ? fieldNames(q.output?.fields)
    : outputLine.split(",").map(field => field.replace(/\([^)]*\)/g, "").replace(/[.;:]+$/, "").trim()).filter(Boolean);
  const requiredQuery = query.filter(field => {
    const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return rules.some(rule =>
      new RegExp(`\\b${escaped}\\b`, "i").test(rule) && /\b(?:missing|required)\b/i.test(rule)
    );
  });
  const allowedValues = {};
  for (const field of query) {
    const rule = rules.find(item => new RegExp(`\\b${field}\\b`, "i").test(item) && /valid|accept|one of|enum/i.test(item));
    const valueText = rule?.match(/(?:values?|one\s+of)\s*:?\s*([^.;]+?)(?=\.\s*Return\b|\s+Return\b|$)/i)?.[1];
    if (valueText) {
      const values = valueText.split(/\s*(?:,|\bor\b|\|)\s*/i)
        .map(value => value.replace(/["'`]/g, "").trim())
        .filter(value => /^[a-z][\w-]*$/i.test(value));
      if (values.length) allowedValues[field] = [...new Set(values)];
    }
  }

  return {
    questionId: q.id,
    method: String(q.method || "GET").toUpperCase(),
    endpoint,
    routePath: routePathForEndpoint(endpoint),
    params,
    query,
    requiredQuery,
    allowedValues,
    rules,
    expectedErrors,
    success: {
      status: Number(q.output?.successStatus || 200),
      shape: q.output?.shape || "unknown",
      fields: outputFields,
      renameId: /renamed?\s+from\s+_id|_id\s*(?:to|→)\s*id/i.test(rawQuestion),
    },
  };
}

function semanticReviewWarnings(q, solution, contract) {
  const code = String(solution?.controllerCode || "");
  const warnings = [];
  if (/Object\.assign\s*\(/.test(code)) warnings.push("Object.assign may leak fields not listed in the expected response");
  if (/\b(?:studentCode|fullName|email|name|code)\s*:\s*null\b/.test(code)) warnings.push("Response construction contains null placeholders");
  if (/Promise\.all\s*\([\s\S]*?\.map\s*\([\s\S]*?\.findById\s*\(/.test(code)) warnings.push("N+1 findById queries detected; verify ordering and missing references");
  if (/\.toFixed\s*\([^)]*\)[\s\S]{0,240}?parseFloat\s*\(/.test(code) ||
      /parseFloat\s*\([\s\S]{0,160}?\.toFixed\s*\(/.test(code)) {
    warnings.push("toFixed creates a string before converting it back to Number; prefer Number(value.toFixed(1)) or numeric rounding");
  }
  if (contract.success.renameId && !/\bid\s*:[^,}\n]*\.toString\s*\(/.test(code)) warnings.push("Cannot prove that renamed id is returned as a string");
  if (contract.success.fields.length && !/\.map\s*\(|\.select\s*\(|populate\s*\(/.test(code)) {
    warnings.push("Cannot prove that the response is restricted to the required output fields");
  }
  const relationshipQuestion = /populate|enrollment|reference|studentId|\bref\b/i.test(q.rawQuestion || "");
  if (relationshipQuestion && !/\.populate\s*\(|db\.\w+\.(?:find|findById)/.test(code)) {
    warnings.push("Cannot prove that referenced data is resolved from the related model");
  }
  return [...new Set(warnings)];
}

function validateControllerSolution(q, solution, sampleJsons) {
  const issues = [];
  const controller = solution?.controllerCode || "";
  const route = solution?.routeCode || "";
  const middleware = solution?.middlewareCode || "";
  const allCode = `${controller}\n${route}\n${middleware}`;

  if (!controller || !route) issues.push("Missing controllerCode or routeCode");
  if (/```/.test(allCode)) issues.push("Markdown code fences are forbidden");
  if (!/require\(["']\.\.\/models["']\)/.test(controller)) issues.push("Controller must require ../models");
  if (!/module\.exports\s*=/.test(controller)) issues.push("Controller must export a handler");
  if (!/async\s*(?:\w+\s*)?\(\s*req\s*,\s*res\s*,\s*next\s*\)/.test(controller)) {
    issues.push("Controller handler must use the SDN302 signature (req, res, next)");
  }
  if (!/catch\s*\(\s*error\s*\)\s*\{[\s\S]*?next\s*\(\s*error\s*\)/.test(controller)) {
    issues.push("Controller catch block must delegate with next(error)");
  }
  const awaitedFindArrays = [...controller.matchAll(
    /(?:const|let)\s+(\w+)\s*=\s*await\s+db\.\w+\.find\s*\(/g,
  )].map(match => match[1]);
  for (const variable of awaitedFindArrays) {
    if (new RegExp(`(?:await\\s+)?${variable}\\s*\\.(?:populate|sort|select|lean)\\s*\\(`).test(controller)) {
      issues.push(`Cannot call query methods on ${variable} after awaiting Model.find(); chain them before await`);
    }
  }
  if (!/ApiRouter\.(get|post|put|patch|delete)\s*\(/i.test(route)) issues.push("Route must call ApiRouter with an HTTP method");
  if (/ApiRouter\.[^(]+\([^,]*\?/.test(route)) issues.push("Express route path must not contain a query string");
  if (/ApiRouter\.[^(]+\([^,]*\/api\//.test(route)) issues.push("Route path must be relative to its /api mount path");
  const expectedRoutePath = routePathForEndpoint(q.url);
  if (!route.includes(`"${expectedRoutePath}"`) && !route.includes(`'${expectedRoutePath}'`)) {
    issues.push(`Route path must be ${expectedRoutePath} for mount ${getApiMountPath()}`);
  }
  if (requiresAdminAccessKey(q)) {
    if (!middleware) issues.push("[ACCESS_KEY_MIDDLEWARE] Protected admin route requires a separate access-key middleware file");
    if (!/req\.(?:get\s*\(\s*["']access_key["']|headers\s*\[?\s*["']access_key["'])/.test(middleware)) {
      issues.push("[ACCESS_KEY_HEADER] Middleware must read access_key from request headers");
    }
    if (!/db\.User\.findOne\s*\(\s*\{\s*access_key\s*:/.test(middleware)) {
      issues.push("[ACCESS_KEY_USER] Middleware must find the user by access_key");
    }
    const role = accessKeyRole(q);
    if (!new RegExp(`role\\s*!==?\\s*["']${role}["']`).test(middleware)) issues.push(`[ROLE] Middleware must reject users whose role is not ${role}`);
    if (!/res\.status\(\s*403\s*\)/.test(middleware)) issues.push("[HTTP 403][ACCESS_KEY] Middleware must answer 403 for authorization failures");
    if (!/ApiRouter\.\w+\s*\([^,]+,\s*require\w*AccessKey\s*,/.test(route)) {
      issues.push("[PROTECTED_ROUTE] Route must place the access-key middleware before the controller handler");
    }
  }

  const validations = asArray(q.validations);
  if (validations.some(v => /object\s*id/i.test(`${v.rule || ""} ${v.type || ""} ${v.message || ""}`)) &&
      !/ObjectId\.isValid/.test(controller)) {
    issues.push("Missing mongoose ObjectId validation");
  }
  for (const validation of validations) {
    const field = validation.field;
    if (field && /required/i.test(validation.rule || "") &&
        !new RegExp(`!${field}\\b|${field}\\s*==+\\s*null`).test(controller)) {
      issues.push(`Missing required-value validation for ${field}`);
    }
  }

  const input = q.input || {};
  const paramFields = fieldNames(input.params);
  const inputQueryFields = fieldNames(input.query);
  if (paramFields.length && !/req\.params/.test(controller)) issues.push("Missing req.params handling");
  if (inputQueryFields.length && !/req\.query/.test(controller)) issues.push("Missing req.query handling");
  if (input.body && Object.keys(input.body).length && !/req\.body/.test(controller)) issues.push("Missing req.body handling");

  const contract = buildRequirementContract(q);
  for (const field of contract.requiredQuery) {
    const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const hasMissingCheck = new RegExp(
      `!\\s*${escaped}\\b|${escaped}\\s*==={0,1}\\s*(?:undefined|null)|typeof\\s+${escaped}\\s*===?\\s*["']undefined["']`,
    ).test(controller);
    if (!hasMissingCheck) issues.push(`Missing required-value validation for query ${field}`);
  }

  // Reject property paths that contradict the uploaded document structure.
  // Example: an enrollment sample has studentId/status, so enrollment.student
  // is not a valid source for studentCode/fullName/email.
  for (const values of Object.values(sampleJsons || {})) {
    const first = Array.isArray(values) ? values[0] : values;
    if (!first || typeof first !== "object") continue;
    for (const [arrayName, nestedValues] of Object.entries(first)) {
      if (!Array.isArray(nestedValues) || !nestedValues[0] || typeof nestedValues[0] !== "object") continue;
      const nestedKeys = Object.keys(nestedValues[0]);
      const callbackVariables = [];
      const escapedArray = arrayName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const callbackPattern = new RegExp(
        `\\.${escapedArray}[\\s\\S]{0,500}?\\.(?:filter|map|find|forEach)\\s*\\(\\s*\\(?(\\w+)\\)?\\s*=>`,
        "g",
      );
      for (const callback of controller.matchAll(callbackPattern)) callbackVariables.push(callback[1]);
      for (const variable of [...new Set(callbackVariables)]) {
        const propertyPattern = new RegExp(`\\b${variable}\\.(\\w+)`, "g");
        for (const match of controller.matchAll(propertyPattern)) {
          const property = match[1];
          if (!nestedKeys.includes(property)) {
            issues.push(`Unknown nested field ${arrayName}.${property}; available: ${nestedKeys.join(", ")}`);
          }
        }
      }
    }
  }

  const rawForRelations = q.rawQuestion || "";
  const needsStudentDetails = /studentCode|fullName|email/i.test(rawForRelations) && /studentId/i.test(rawForRelations + controller);
  const resolvesStudent = /\.populate\s*\(\s*["']enrollments\.studentId["']/.test(controller) ||
    /db\.Student\.(?:find|findOne|findById)\s*\(/.test(controller);
  if (needsStudentDetails && !resolvesStudent) {
    issues.push("Student details must be resolved through populate(enrollments.studentId) or db.Student");
  }

  function canonicalErrorText(message) {
    let text = String(message || "")
      .replace(/\$\{[^}]+\}/g, "")
      .replace(/:\w+\b/g, "")
      .replace(/\b[0-9a-f]{20,26}\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    // Values after "Invalid field:" in expected responses are examples;
    // generated code must interpolate the actual request value instead.
    text = text.replace(/^(Invalid\s+[^:]+:).*$/i, "$1");
    // Values in expected-response examples are fixtures. Missing-member
    // errors must interpolate the actual related document at runtime.
    text = text.replace(/^(Missing\s+(?:attendance|record|entry)\s+for\s+\w+).*$/i, "$1");
    return text;
  }

  const analyzedErrorCases = [...validations, ...asArray(q.errors)];
  const rawErrorCases = [];
  // Expected-response JSON in the original question is the strongest source
  // of truth when the analysis model paraphrases an error message.
  const rawQuestion = String(q.rawQuestion || "");
  for (const match of rawQuestion.matchAll(/["']error["']\s*:\s*["']([^"']+)["']/gi)) {
    const precedingText = rawQuestion.slice(Math.max(0, match.index - 180), match.index);
    const statuses = [...precedingText.matchAll(/\b(400|401|403|404|409|422)\b/g)];
    rawErrorCases.push({
      message: match[1],
      status: statuses.length ? Number(statuses[statuses.length - 1][1]) : undefined,
    });
  }
  const errorCases = rawErrorCases.length ? rawErrorCases : analyzedErrorCases;
  const canonicalController = canonicalErrorText(controller);

  for (const errorCase of errorCases) {
    const message = String(errorCase.message || "");
    const stableText = canonicalErrorText(message);
    if (stableText && !canonicalController.includes(stableText)) {
      issues.push(`Missing exact error message: ${message}`);
    }
    if (errorCase.status && stableText) {
      const statusPattern = new RegExp(`res\\.status\\(\\s*${Number(errorCase.status)}\\s*\\)`, "g");
      const statusMatches = [...controller.matchAll(statusPattern)];
      const linkedResponse = statusMatches.some(match => {
        // A business-rule branch may first locate/populate a related document
        // before constructing its dynamic error message.
        const branch = controller.slice(match.index, match.index + 1400);
        return canonicalErrorText(branch).includes(stableText);
      });
      if (!linkedResponse) {
        const ruleCode = /^Missing\s+attendance\s+for\s+student/i.test(message)
          ? "MISSING_ENROLLED_STUDENT"
          : /^Student\s+/i.test(message) && /does not belong/i.test(message)
            ? "STUDENT_NOT_IN_CLASS"
            : /^Date cannot be in the future/i.test(message)
              ? "FUTURE_DATE"
              : "EXPECTED_ERROR";
        issues.push(`[HTTP ${errorCase.status}][${ruleCode}] Required response { error: "${message}" } must be returned by its matching business-rule condition`);
      }
    }
  }
  if (/Missing\s+attendance\s+for\s+student\s+\S+\s*\([^)]+\)/i.test(rawQuestion)) {
    const dynamicMissingMessage = /Missing\s+attendance\s+for\s+student[\s\S]{0,180}?studentCode[\s\S]{0,180}?fullName/i.test(controller);
    if (!dynamicMissingMessage) {
      issues.push("Missing-attendance error must interpolate the actual student's studentCode and fullName");
    }
  }

  if (/not\s+found/i.test(rawQuestion) && !/if\s*\(\s*!\s*\w+\s*\)[\s\S]{0,220}?res\.status\(\s*404\s*\)/.test(controller)) {
    issues.push("Missing not-found condition that returns status 404");
  }
  if (/only\s+accept|valid\s+status|one\s+of/i.test(rawQuestion)) {
    const enumValues = [...rawQuestion.matchAll(/\b(enrolled|dropped|active|inactive|pending|approved|rejected|present|absent)\b/gi)]
      .map(match => match[1].toLowerCase());
    const allowedValues = [...new Set(enumValues)].filter(value => !new RegExp(`Invalid status:\\s*${value}`, "i").test(rawQuestion));
    for (const value of allowedValues) {
      if (!new RegExp(`["']${value}["']`, "i").test(controller)) issues.push(`Missing allowed status value ${value}`);
    }
    if (!/\.includes\s*\(|===|!==/.test(controller)) issues.push("Missing status-value validation condition");
  }

  for (const name of fieldNames(q.output?.fields)) {
    if (name && !new RegExp(`\\b${name}\\s*:`).test(controller)) issues.push(`Missing output field ${name}`);
  }
  const lookupIndex = controller.search(/\.find(?:ById|One)\s*\(/);
  const queryFields = [...inputQueryFields];
  const queryText = String(q.url || "").split("?")[1] || "";
  for (const pair of queryText.split("&")) {
    const name = pair.split("=")[0];
    if (name && !queryFields.includes(name)) queryFields.push(name);
  }
  const queryValidationIndexes = queryFields.map(field =>
    controller.search(new RegExp(`Invalid\\s+${field}\\s*:`, "i"))
  ).filter(index => index >= 0);
  const queryValidationIndex = queryValidationIndexes.length ? Math.min(...queryValidationIndexes) : -1;
  const requires404 = asArray(q.errors).some(error => Number(error?.status) === 404) || /\b404\b/.test(q.rawQuestion || "");
  const hasQueryInput = inputQueryFields.length > 0 || String(q.url || "").includes("?");
  if (hasQueryInput && lookupIndex >= 0 && queryValidationIndex >= 0 && queryValidationIndex < lookupIndex && requires404) {
    issues.push("Query validation occurs before the required resource lookup/404 check");
  }
  if (/\bid\s*:\s*\w+\._id\s*[,}]/.test(controller)) {
    issues.push("Output id renamed from _id must be converted to a string");
  }

  const requiresEveryMember = /for each student enrolled|all students (?:enrolled|in)|every enrolled student/i
    .test(q.rawQuestion || "");
  const aggregateVariables = [...controller.matchAll(
    /(?:const|let)\s+(\w+)\s*=\s*await\s+db\.\w+\.aggregate\s*\(/g,
  )].map(match => match[1]);
  if (requiresEveryMember && aggregateVariables.some(variable =>
    new RegExp(`\\b${variable}\\.map\\s*\\(`).test(controller)
  )) {
    issues.push("[RESULT_ALL_ENROLLED] Build result by mapping the enrolled-student ID list; aggregate rows omit students with zero records");
  }

  const relatedFindVariables = [...controller.matchAll(
    /(?:const|let)\s+(\w+)\s*=\s*await\s+db\.\w+\.find\s*\(\s*\{[\s\S]{0,300}?\$in\s*:/g,
  )].map(match => match[1]);
  if (String(q.method || "GET").toUpperCase() === "GET" && requiresEveryMember && relatedFindVariables.some(variable =>
      new RegExp(`\\b${variable}\\.map\\s*\\(`).test(controller)
    )) {
    issues.push("[RESULT_ORDER] Map the enrolled-student ID list and use lookup maps; MongoDB aggregate/find with $in does not preserve that order");
  }

  // Calling toString() on an optional embedded reference can throw. Require a
  // truthy filter/guard before mapping reference IDs.
  if (/\.enrollments[\s\S]{0,500}?\.map\s*\([\s\S]{0,180}?\.studentId(?:\.|\b)/.test(controller) &&
      !/\.enrollments[\s\S]{0,300}?\.filter\s*\([\s\S]{0,180}?(?:&&|\?)\s*\w+\.studentId\b/.test(controller)) {
    issues.push("Filter or guard missing enrollment.studentId before mapping the reference");
  }

  const lookupVariables = [...controller.matchAll(
    /(?:const|let)\s+(\w+)\s*=\s*\w*(?:Map|By\w+)\s*\[[^\]]+\]\s*;/g,
  )].map(match => match[1]);
  for (const variable of lookupVariables) {
    const assignmentIndex = controller.search(new RegExp(`(?:const|let)\\s+${variable}\\s*=`));
    const tail = assignmentIndex >= 0 ? controller.slice(assignmentIndex) : "";
    const dereferences = new RegExp(`\\b${variable}\\.\\w+`).test(tail);
    const guarded = new RegExp(`if\\s*\\(\\s*!\\s*${variable}\\s*\\)|${variable}\\?\\.`).test(tail);
    if (dereferences && !guarded) issues.push(`Missing not-found guard before dereferencing lookup value ${variable}`);
  }

  const findResultVariables = [...controller.matchAll(
    /(?:const|let)\s+(\w+)\s*=\s*\w+\.find\s*\(/g,
  )].map(match => match[1]);
  for (const variable of findResultVariables) {
    const assignmentIndex = controller.search(new RegExp(`(?:const|let)\\s+${variable}\\s*=`));
    const tail = assignmentIndex >= 0 ? controller.slice(assignmentIndex) : "";
    const dereferences = new RegExp(`\\b${variable}\\.\\w+`).test(tail);
    const guarded = new RegExp(`if\\s*\\(\\s*!?\\s*${variable}\\s*\\)|${variable}\\?\\.`).test(tail);
    if (dereferences && !guarded) issues.push(`Missing not-found guard before dereferencing find() result ${variable}`);
  }

  if (/\._id\.toString\s*\(\s*\)\s*===\s*\w+Id\b(?!\s*\.toString)|\b\w+Id\b(?!\s*\.toString)\s*===\s*\w+(?:\.\w+)*\._id\.toString\s*\(\s*\)/.test(controller)) {
    issues.push("Strict ID comparison must normalize both ObjectId and string operands");
  }

  if (/totalSessions\s*=\s*present\s*\+\s*absent/.test(controller) &&
      /total number of attendance sessions recorded/i.test(q.rawQuestion || "")) {
    issues.push("totalSessions must count all attendance records, not only present + absent records");
  }

  const requiresUpsert = /\bupsert\b|overwrite\s+(?:them|existing|records)|already\s+exist[\s\S]{0,100}?overwrite/i
    .test(q.rawQuestion || "");
  if (requiresUpsert) {
    if (/\.insertMany\s*\([\s\S]{0,500}?\bupsert\s*:\s*true/.test(controller)) {
      issues.push("[BULK_UPSERT_API] insertMany does not perform per-record upserts; use bulkWrite with updateOne and upsert: true");
    }
    if (!/\.bulkWrite\s*\(|\.updateOne\s*\([\s\S]{0,300}?\bupsert\s*:\s*true/.test(controller)) {
      issues.push("[BULK_UPSERT_REQUIRED] Overwrite behavior requires bulkWrite/updateOne operations with upsert: true");
    }
    if (/updatedCount\s*=\s*\w+\.length/.test(controller)) {
      issues.push("[UPDATED_COUNT] updatedCount must use bulk result matchedCount (or nMatched), not the submitted/result array length");
    }
    if (/\bupdatedCount\b/.test(q.rawQuestion || "") && !/matchedCount|nMatched/.test(controller)) {
      issues.push("[UPDATED_COUNT_SOURCE] Derive updatedCount from bulkWrite matchedCount (or nMatched for older Mongoose)");
    }
  }

  const rawLower = rawQuestion.toLowerCase();
  if (/sort(?:ed| results)?[\s\S]{0,80}roomname[\s\S]{0,40}desc/i.test(rawQuestion)) {
    if (!/\.sort\s*\(\s*\{\s*roomName\s*:\s*-1\s*\}\s*\)/.test(controller)) {
      issues.push("[ROOM_SORT] Sort rooms with .sort({ roomName: -1 })");
    }
  }
  if (/\bvipCount\b/i.test(rawQuestion) &&
      !/vipCount\s*:[\s\S]{0,180}?\.filter\s*\([\s\S]{0,120}?(?:type|seatType)[\s\S]{0,60}?["']VIP["'][\s\S]{0,80}?\.length/i.test(controller)) {
    issues.push("[VIP_COUNT] vipCount must count VIP seats from the room seats array");
  }
  if (/\btotalSeats\b/i.test(rawQuestion) && !/totalSeats\s*:\s*\w+\.seats\.length/.test(controller)) {
    issues.push("[TOTAL_SEATS] totalSeats must be derived from room.seats.length");
  }

  if (/showtimes?\s+for\s+(?:the\s+)?movie|movie[\s\S]{0,100}?showtimes?/i.test(rawQuestion)) {
    if (!/db\.Showtime\.find\s*\(\s*\{[\s\S]{0,160}?movieId\s*:/.test(controller)) {
      issues.push("[SHOWTIME_LOOKUP] Query db.Showtime by movieId");
    }
    if (/roomName/i.test(rawQuestion) &&
        !/\.populate\s*\(\s*(?:["']roomId["']\s*,\s*["'][^"']*roomName|\{[\s\S]{0,160}?path\s*:\s*["']roomId["'][\s\S]{0,160}?roomName)/.test(controller)) {
      issues.push("[SHOWTIME_ROOM] Populate roomId and select roomName");
    }
  }

  if (/endTime[\s\S]{0,100}?startTime[\s\S]{0,100}?duration|startTime[\s\S]{0,100}?duration[\s\S]{0,100}?endTime/i.test(rawQuestion)) {
    const computesEnd = /new\s+Date\s*\([\s\S]{0,180}?(?:getTime\s*\(\s*\)|startTime)[\s\S]{0,180}?duration[\s\S]{0,100}?(?:60000|60\s*\*\s*1000)/.test(controller);
    if (!computesEnd) issues.push("[END_TIME] Compute endTime from startTime plus movie.duration in minutes");
  }
  if (/overlap|overlapping/i.test(rawQuestion)) {
    const hasOverlapQuery = /roomId\s*:[\s\S]{0,260}?startTime\s*:\s*\{\s*\$lt\s*:[^}]+\}[\s\S]{0,180}?endTime\s*:\s*\{\s*\$gt\s*:/m.test(controller) ||
      /roomId\s*:[\s\S]{0,260}?endTime\s*:\s*\{\s*\$gt\s*:[^}]+\}[\s\S]{0,180}?startTime\s*:\s*\{\s*\$lt\s*:/m.test(controller);
    if (!hasOverlapQuery) issues.push("[OVERLAP] Detect same-room overlap with existing.startTime < newEndTime and existing.endTime > newStartTime");
    if (!/res\.status\(\s*409\s*\)/.test(controller)) issues.push("[OVERLAP_STATUS] Overlap must return HTTP 409");
  }

  if (/reports?\/revenue|revenue\s+report/i.test(`${q.url || ""} ${rawLower}`)) {
    if (!/\$match\s*:\s*\{[\s\S]{0,100}?status\s*:\s*["']paid["']/.test(controller)) {
      issues.push("[REVENUE_PAID_ONLY] Revenue aggregation must match only paid tickets");
    }
    const lookups = [...controller.matchAll(/\$lookup\s*:\s*\{[\s\S]{0,220}?from\s*:\s*["'](showtimes|movies)["']/gi)].map(m => m[1].toLowerCase());
    if (!lookups.includes("showtimes") || !lookups.includes("movies")) {
      issues.push("[REVENUE_LOOKUPS] Revenue report must join tickets to showtimes and movies");
    }
    if (!/ticketCount\s*:\s*\{\s*\$sum\s*:\s*1\s*\}/.test(controller) ||
        !/revenue\s*:\s*\{\s*\$sum\s*:\s*["']\$price["']\s*\}/.test(controller)) {
      issues.push("[REVENUE_GROUP] Group ticketCount with $sum: 1 and revenue with $sum: \"$price\"");
    }
  }

  const idArrayKinds = new Map();
  for (const match of controller.matchAll(
    /(?:const|let)\s+(\w+)\s*=\s*[^;]{0,500}?\.map\s*\(\s*\(?(\w+)\)?\s*=>\s*\2\.studentId(\.toString\s*\(\s*\))?\s*\)\s*;/g,
  )) {
    idArrayKinds.set(match[1], match[3] ? "string" : "objectId");
  }
  for (const match of controller.matchAll(
    /\b(\w+)\.filter\s*\(\s*\(?(\w+)\)?\s*=>\s*!\s*(\w+)\.includes\s*\(\s*\2\s*\)\s*\)/g,
  )) {
    const leftKind = idArrayKinds.get(match[1]);
    const rightKind = idArrayKinds.get(match[3]);
    if (leftKind && rightKind && (leftKind !== "string" || rightKind !== "string")) {
      issues.push(`[ID_SET_COMPARISON] ${match[1]} contains ${leftKind} values and ${match[3]} contains ${rightKind} values; normalize both to strings before includes()`);
    }
  }

  for (const match of controller.matchAll(
    /\.enrollments[\s\S]{0,120}?\.filter\s*\(\s*\(?(\w+)\)?\s*=>\s*([\s\S]{0,220}?)\s*\)\s*\.map\s*\(\s*\(?\1\)?\s*=>\s*\1\.studentId\.toString\s*\(/g,
  )) {
    const variable = match[1];
    const predicate = match[2];
    if (!new RegExp(`\\b${variable}\\.studentId\\b`).test(predicate)) {
      issues.push(`[OPTIONAL_REFERENCE_GUARD] Add ${variable}.studentId to the filter condition before calling toString()`);
    }
  }

  // Mongoose 7+ ObjectId is a class. isValid() is fine, but converting a
  // request value must use `new` (or, preferably, an ObjectId already read
  // from MongoDB such as classDoc._id).
  if (/(?<!new\s)mongoose\.Types\.ObjectId\s*\((?!\s*\w+\s*\)\s*\.isValid)/.test(controller)) {
    issues.push("mongoose.Types.ObjectId(value) must use new, or reuse an existing document ObjectId");
  }

  // Aggregation does not apply Mongoose query casting. A list converted with
  // toString() and then supplied to $in will not match ObjectId fields.
  for (const match of controller.matchAll(/(?:const|let)\s+(\w*[Ii]ds)\s*=\s*[\s\S]{0,500}?\.map\s*\([\s\S]{0,240}?\.toString\s*\(\s*\)[\s\S]{0,40}?[;\n]/g)) {
    const variable = match[1];
    if (new RegExp(`\\$in\\s*:\\s*${variable}\\b`).test(controller) && /\.aggregate\s*\(/.test(controller)) {
      issues.push(`Aggregation $in must receive ObjectIds; ${variable} was converted to strings`);
    }
  }

  const knownModels = Object.keys(sampleJsons || {}).map(key => modelNameFromUrl(`/api/${key}`)).filter(Boolean);
  for (const match of controller.matchAll(/\bdb\.(\w+)/g)) {
    if (knownModels.length && !knownModels.includes(match[1])) issues.push(`Unknown model db.${match[1]}; available: ${knownModels.join(", ")}`);
  }

  try { new Function(controller); } catch (error) { issues.push(`Controller syntax error: ${error.message}`); }
  try { new Function(route); } catch (error) { issues.push(`Route syntax error: ${error.message}`); }
  return [...new Set(issues)];
}

// ─── Helper: build route code deterministically from outputSpec ───
function buildRouteFromSpec(q) {
  const spec = q.outputSpec;
  const model = modelNameFromUrl(q.url);
  const method = (q.method || 'GET').toLowerCase();
  const url = q.url || '/api/unknown';
  const status = spec.successStatus || 200;
  const errMsg = spec.errorIfNotFound || `${model} not found`;

  // Build populate chain
  function populateChain(varName) {
    if (!spec.populateFields || !Object.keys(spec.populateFields).length) return '';
    return Object.entries(spec.populateFields)
      .map(([field, select]) => `.populate('${field}', '${select}')`)
      .join('');
  }

  // Build transform map function body
  function transformMap(varName) {
    if (!spec.transformFields || !Object.keys(spec.transformFields).length) return '';
    const transforms = Object.entries(spec.transformFields).map(([field, rule]) => {
      // Parse rules like "true→'Nam' false→'Nữ'"
      const mappings = rule.split(/\s+/).filter(Boolean);
      let cond = '';
      for (const mapping of mappings) {
        const [val, result] = mapping.split('→');
        if (val && result) {
          cond += cond ? ` : item.${field} === ${val === 'true' || val === 'false' ? val : `'${val}'`} ? ${result}` : `item.${field} === ${val === 'true' || val === 'false' ? val : `'${val}'`} ? ${result}`;
        }
      }
      if (cond) cond += ` : item.${field}`;
      return `        ${field}: ${cond}`;
    });
    return `.map(item => ({
      ...item.toObject ? item.toObject() : item,
${transforms.join(',\n')}
    }))`;
  }

  // Build filter object
  function filterObj() {
    if (!spec.filterBy || !Object.keys(spec.filterBy).length) return '{}';
    return JSON.stringify(spec.filterBy);
  }

  let body = '';

  if (spec.bodyShape === 'array') {
    const filter = filterObj();
    body = `    const data = await db.${model}.find(${filter})${populateChain('data')};`;
    const mapStr = transformMap('data');
    if (mapStr) {
      body += `\n    const result = data${mapStr};`;
      body += `\n    res.status(${status}).json(result);`;
    } else {
      body += `\n    res.status(${status}).json(data);`;
    }
  } else if (spec.bodyShape === 'count') {
    const filter = filterObj();
    const countField = spec.countField || 'count';
    body = `    const ${countField} = await db.${model}.countDocuments(${filter});`;
    body += `\n    res.status(${status}).json({ ${countField} });`;
  } else if (spec.bodyShape === 'single' || !spec.bodyShape) {
    if (method === 'post') {
      body = `    const newDoc = new db.${model}(req.body);`;
      body += `\n    const saved = await newDoc.save();`;
      if (populateChain('saved')) {
        body += `\n    const result = await db.${model}.findById(saved._id)${populateChain('result')};`;
        body += `\n    res.status(${status}).json(result);`;
      } else {
        body += `\n    res.status(${status}).json(saved);`;
      }
    } else if (method === 'put' || method === 'patch') {
      body = `    const updated = await db.${model}.findByIdAndUpdate(req.params.id, req.body, { new: true })${populateChain('updated')};`;
      body += `\n    if (!updated) return res.status(404).json({ error: { status: 404, message: '${errMsg}' } });`;
      body += `\n    res.status(${status}).json(updated);`;
    } else if (method === 'delete') {
      body = `    const deleted = await db.${model}.findByIdAndDelete(req.params.id);`;
      body += `\n    if (!deleted) return res.status(404).json({ error: { status: 404, message: '${errMsg}' } });`;
      body += `\n    res.status(${status}).json(deleted);`;
    } else {
      // GET single
      body = `    const data = await db.${model}.findById(req.params.id)${populateChain('data')};`;
      body += `\n    if (!data) return res.status(404).json({ error: { status: 404, message: '${errMsg}' } });`;
      const mapStr = transformMap('data');
      if (mapStr) {
        body += `\n    const result = [data]${mapStr};`;
        body += `\n    res.status(${status}).json(result[0]);`;
      } else {
        body += `\n    res.status(${status}).json(data);`;
      }
    }
  } else if (spec.bodyShape === 'custom') {
    // Fall through — caller should use AI fallback
    return null;
  }

  // Wrap in try/catch with route handler
  const code = `ApiRouter.${method}('${url}', async (req, res) => {
  try {
${body}
  } catch (error) {
    res.status(500).json({ error: { status: 500, message: error.message } });
  }
});`;

  return code;
}

// ─── Helper: load full JSON files from disk ───
function loadFullJsons() {
  const files = fs.readdirSync(JSON_DIR).filter((f) => f.endsWith(".json") && !f.includes("package"));
  const result = {};
  for (const f of files) {
    const key = JsonToSchemaConverter.extractKeyFromFilename(f) || f.replace(".json", "");
    result[key] = JSON.parse(fs.readFileSync(path.join(JSON_DIR, f), "utf8"));
  }
  return result;
}

// ─── Helper: generate models using converter (no AI) ───
function generateModelsFromJson(jsonData) {
  const converter = new JsonToSchemaConverter();
  for (const [key, data] of Object.entries(jsonData)) {
    converter.registerCollection(key, data);
  }
  const schemas = converter.convertAll();

  // Use .model.js filename convention for resource/ compatibility
  const models = schemas.map((s) => ({
    filename: s.fileName.replace(".js", ".model.js"),
    code: s.code,
    modelName: s.modelName,
  }));

  // Build index.js with matching require paths
  const collNames = Object.keys(converter.collections);
  let indexCode = 'const mongoose = require("mongoose");\n\n';
  for (const collName of collNames) {
    const modelName = converter.toModelName(collName);
    indexCode += `const ${modelName} = require("./${collName}.model");\n`;
  }
  indexCode += "\nconst db = {};\n\n";
  for (const collName of collNames) {
    const modelName = converter.toModelName(collName);
    indexCode += `db.${modelName} = ${modelName};\n`;
  }
  indexCode += "\nmodule.exports = db;\n";

  return { models, modelsIndex: indexCode };
}

// ─── Helper: call Ollama ───
const OLLAMA_TIMEOUT = 900000;
const OCR_PROMPT = `Text Recognition: Extract ALL text from this exam image.
Pay special attention to:
- Question numbers and marks
- HTTP methods (GET/POST/PUT/DELETE)
- URLs (http://localhost:PORT/api/...)
- JSON examples shown in screenshots
- Requirement bullet points with mark values
- Error messages shown in response examples
- Field names in JSON responses
Return complete raw text preserving all details.`;

async function ollamaGenerate(model, prompt, images) {
  if (!AI_ENABLED) throw new Error(`${NO_AI_MESSAGE}: OCR needs AI, paste the question text into Manual Text instead`);
  const body = { model, prompt, stream: false };
  if (images && images.length) body.images = images;
  const resp = await fetch(`${OLLAMA}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(OLLAMA_TIMEOUT),
  });
  if (!resp.ok) throw new Error(`Ollama ${resp.status}: ${await resp.text()}`);
  const data = await resp.json();
  return data.response;
}

async function ollamaChat({ model, system, user, json, timeout = OLLAMA_TIMEOUT }) {
  if (!AI_ENABLED) throw new Error(NO_AI_MESSAGE);
  const body = {
    model,
    // Qwen 3 otherwise spends a large part of the token/RAM budget on a
    // hidden thinking trace.  Exam generation needs the final JSON directly.
    think: false,
    keep_alive: "10m",
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    // Return headers immediately so a slow local 14B generation does not hit
    // Node/undici's headers timeout while Ollama is still working.
    stream: true,
    options: {
      temperature: 0.1,
      num_predict: 2048,
      top_p: 0.9,
    },
  };
  if (json) body.format = "json";
  let resp;
  try {
    resp = await fetch(`${OLLAMA}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    const cause = error?.cause?.message || error?.cause?.code;
    throw new Error(
      `Cannot reach Ollama model ${model}: ${error.message}${cause ? ` (${cause})` : ""}`,
    );
  }
  if (!resp.ok) throw new Error(`Ollama ${resp.status}: ${await resp.text()}`);
  const decoder = new TextDecoder();
  let pending = "";
  let content = "";
  for await (const chunk of resp.body) {
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const data = JSON.parse(line);
      if (data.error) throw new Error(`Ollama: ${data.error}`);
      content += data.message?.content || "";
    }
  }
  pending += decoder.decode();
  if (pending.trim()) {
    const data = JSON.parse(pending);
    if (data.error) throw new Error(`Ollama: ${data.error}`);
    content += data.message?.content || "";
  }
  return content;
}

// ─── Stage B: extract structured spec from one question block via AI ───
async function extractQuestionSpec(block, sampleJsons) {
  const sampleFields = Object.entries(sampleJsons || {}).map(([k, v]) =>
    `${k}: ${Object.keys((Array.isArray(v) ? v[0] : v) || {}).join(', ')}`
  ).join('\n');

  const system = "You analyze exam API questions. Return JSON only. Be precise.";
  const user = `Analyze this exam question and extract the API specification.

EXAMPLE (for reference):
Question: "List all movies, GET http://localhost:9999/api/movie/list, populate director producer stars (2 marks)"
Correct extraction:
{"id":2,"method":"GET","url":"/api/movie/list","description":"List all movies","marks":2,"input":{},"output":{"successStatus":200,"shape":"array"},"populate":[{"field":"director","ref":"Director","select":"fullname"},{"field":"producer","ref":"Producer","select":"name"},{"field":"stars","ref":"Star","select":"fullname"}],"transforms":[],"validations":[],"logic":{"type":"find"},"errors":[],"requirements":[{"text":"Return all movies","mark":1},{"text":"Populate director and producer","mark":0.5},{"text":"Populate stars","mark":0.5}]}

NOW ANALYZE THIS QUESTION:
---
${block.rawText}
---

COLLECTIONS: ${Object.keys(sampleJsons || {}).join(', ')}
FIELDS: ${sampleFields}

Return JSON with these keys: id, method, url, description, marks, input, output, populate, transforms, validations, logic, errors, requirements.

logic.type must be one of: find, findById, create, update, delete, count, addToArray, custom
For count questions: set logic.countField and logic.groupByField
For add-to-array: set logic.type="addToArray", logic.noduplicates=true
For filter-by-ref: set logic.filter="fieldName contains :param"
For populate: include ref model name and selected field`;

  const raw = await ollamaChat({ model: CODE_MODEL, system, user, json: true, timeout: 900000 });
  return safeParseJson(raw);
}

// ─── Two-stage analyzeExam: split then extract per question ───
async function analyzeExam(rawText, sampleJsons) {
  const blocks = splitIntoQuestions(rawText);
  console.log(`[SPLIT] Found ${blocks.length} question blocks`);

  if (blocks.length === 0) {
    console.log("[SPLIT] No blocks found, using full fallback");
    return fallbackParseExam(rawText);
  }

  const questions = [];
  for (const block of blocks) {
    const deterministic = deterministicQuestionSpec(block);
    if (deterministic) {
      questions.push(deterministic);
      continue;
    }
    console.log(`[Q${block.questionNum}] Analyzing spec...`);
    try {
      const spec = await extractQuestionSpec(block, sampleJsons);
      if (spec && spec.method) {
        const requestLine = extractRequestLine(block.rawText);
        const detectedMarks = extractQuestionMarks(block.rawText);
        spec.id = block.questionNum;
        spec.rawQuestion = normalizeExamText(block.rawText);
        // The literal request line in the question is authoritative. Do not
        // let an LLM paraphrase it into /api/unknown or move params/query.
        if (requestLine) {
          spec.method = requestLine.method;
          spec.url = requestLine.url;
        }
        if (detectedMarks !== null) spec.marks = detectedMarks;
        // Backfill outputSpec from the new output/populate/transforms/errors/logic fields
        if (!spec.outputSpec) {
          spec.outputSpec = {
            successStatus: spec.output?.successStatus || 200,
            bodyShape: spec.output?.shape || 'single',
            populateFields: {},
            transformFields: {},
            errorIfNotFound: null
          };
          for (const p of spec.populate || []) {
            spec.outputSpec.populateFields[p.field] = p.select;
          }
          for (const t of spec.transforms || []) {
            const field = t.field;
            const vals = Object.entries(t).filter(([k]) => k !== 'field');
            spec.outputSpec.transformFields[field] = vals.map(([k, v]) => `${k}→'${v}'`).join(' ');
          }
          const errEntry = (spec.errors || []).find(e => e.status === 404);
          if (errEntry) spec.outputSpec.errorIfNotFound = errEntry.message;
          if (spec.logic?.countField) spec.outputSpec.countField = spec.logic.countField;
          if (spec.logic?.filter) spec.outputSpec.filterBy = spec.logic.filter;
        }
        console.log(`[Q${block.questionNum}] Spec extracted: ${spec.method} ${spec.url} (${spec.logic?.type || 'unknown'})`);
        questions.push(spec);
      } else {
        throw new Error("AI returned no method");
      }
    } catch (err) {
      console.warn(`[Q${block.questionNum}] Extract failed: ${err.message}, using fallback`);
      questions.push(fallbackSingleQuestion(block));
    }
  }

  const result = { questions, collections: Object.keys(sampleJsons || {}) };
  assertKnownEndpoints(result);
  return result;
}

// ─── AI route generation with full spec context ───

// Added: when no template fits, explain why instead of a bare "write it yourself".
// Added: the access_key middleware reads db.User; say so when the paper keeps keys in another collection.
function middlewareWarning(code, jsonData) {
  if (!code) return code;
  // Added: the access_key may live in another collection (guests, customers...): read that model instead of db.User
  const keyCols = Object.entries(jsonData || {}).filter(([, d]) => Array.isArray(d) && d[0] && "access_key" in d[0])
    .map(([n]) => String(n).replace(/\.json$/i, "").split(".").pop());
  if (!keyCols.length || keyCols.some(n => n.toLowerCase() === "users")) return code;
  const model = keyCols[0].replace(/(^|[_-])(\w)/g, (x, s, c) => c.toUpperCase()).replace(/ies$/, "y").replace(/s$/, "");
  return code.replace(/db\.User\b/g, "db." + model);
}

function explainNoTemplate(q, jsonData) {
  const out = [];
  const raw = String(q.rawQuestion || "");
  const cols = {};
  for (const [name, docs] of Object.entries(jsonData || {})) {
    const key = String(name).replace(/\.json$/i, "").split(".").pop().toLowerCase();
    const first = Array.isArray(docs) ? docs[0] : null;
    if (first && typeof first === "object") cols[key] = Object.keys(first);
  }
  const names = Object.keys(cols);
  if (!q.method || !q.url) {
    out.push("Không đọc được endpoint. Hãy viết trên 1 dòng, ví dụ \"Endpoint: GET /api/rooms\" (không có dấu ` hay ** bao quanh).");
    return out;
  }
  out.push(`Endpoint đọc được: ${q.method} ${q.url}`);
  if (!names.length) out.push("Chưa nạp file JSON nào: hãy tải các file JSON của đề lên trước.");
  const [pathPart, queryPart] = q.url.split("?");
  const segs = pathPart.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const params = segs.filter(x => x.startsWith(":")).map(x => x.slice(1));
  const query = queryPart ? queryPart.split("&").map(x => x.split("=")[0]) : [];
  if (params.length) out.push(`Tham số trên URL: ${params.join(", ")}`);
  if (query.length) out.push(`Tham số query: ${query.join(", ")}`);
  const statics = segs.filter(x => !x.startsWith(":"));
  const matched = statics.map(seg => {
    const key = names.find(n => n === seg.toLowerCase() || n === seg.toLowerCase() + "s" || n.replace(/s$/, "") === seg.toLowerCase().replace(/s$/, ""));
    return { seg, key };
  });
  for (const m of matched) {
    if (m.key) out.push(`"${m.seg}" -> collection ${m.key} (các trường: ${cols[m.key].join(", ")})`);
    else out.push(`"${m.seg}" không khớp collection nào (các collection: ${names.join(", ") || "không có"})`);
  }
  if (!matched.some(m => m.key)) out.push("Không đoạn nào trên URL là tên collection, nên tool không biết câu này đọc dữ liệu nào.");
  // output fields that the main collection does not have -> come from another collection or are computed
  const main = matched.filter(m => m.key).map(m => m.key).pop();
  const listed = (raw.match(/(?:contains?|fields?|includes?|output)\s*:\s*([^\n]+)/i) || [])[1];
  const outFields = listed ? listed.split(/[,.]/).map(x => x.trim()).filter(x => /^\w+$/.test(x)) : [];
  if (main && outFields.length) {
    const foreign = outFields.filter(f => f !== "id" && !cols[main].includes(f));
    for (const f of foreign) {
      const owner = names.find(n => n !== main && cols[n].includes(f));
      out.push(owner ? `Trường "${f}" ở kết quả không có trong ${main}; nó nằm ở ${owner}` : `Trường "${f}" ở kết quả không có trong collection nào, tức là phải tự tính`);
    }
  }
  const kinds = [];
  if (/aggregate|group by|\bgroup\b|report|revenue/i.test(raw + q.url)) kinds.push("gom nhóm/báo cáo");
  // parent/child path (/hotels/:id/bookings): say how the child links to the parent
  const pathCols = matched.filter(m => m.key).map(m => m.key);
  if (pathCols.length === 2) {
    const [parent, child] = pathCols;
    const fk = parent.replace(/s$/, "") + "Id";
    if (!cols[child].includes(fk)) {
      const bridge = names.find(n => n !== parent && n !== child && cols[n].includes(fk) && cols[child].includes(n.replace(/s$/, "") + "Id"));
      out.push(bridge ? `${child} không có ${fk}; nó nối tới ${parent} qua ${bridge} (${child}.${bridge.replace(/s$/, "")}Id -> ${bridge}.${fk})`
        : `${child} không có ${fk} và không collection nào nối nó tới ${parent}`);
    }
  }
  if (/sort/i.test(raw)) kinds.push("sắp xếp");
  if (query.length) kinds.push("lọc theo query");
  if (/overlap|already booked|conflict/i.test(raw)) kinds.push("kiểm tra trùng");
  if (/access_key|token|authorization/i.test(raw)) kinds.push("xác thực");
  out.push(`Dạng câu hỏi: ${q.method} ${kinds.join(" + ") || "cơ bản"}${params.length ? " theo tham số URL" : ""}`);
  for (const note of q._toolNotes || []) out.push(note);
  out.push("Tool chưa có mẫu nào khớp kiểu kết hợp này - hãy tự viết, hoặc thêm dạng câu này vào tool.");
  return out;
}

async function generateRouteFromSpecAI(q, sampleJsons) {
  const modelNames = Object.keys(sampleJsons || {}).map(k => {
    const name = modelNameFromUrl('/api/' + k);
    return name ? `db.${name}` : null;
  }).filter(Boolean).join(', ');

  const collectionSamples = Object.entries(sampleJsons || {}).map(([name, value]) =>
    `${name}: ${JSON.stringify((Array.isArray(value) ? value[0] : value) || {})}`
  ).join("\n");
  const baseName = controllerBaseName(q.url);
  const apiMountPath = getApiMountPath();
  const expectedRoutePath = routePathForEndpoint(q.url);
  const requirementContract = buildRequirementContract(q);

  // Prefer a deterministic template when the endpoint and uploaded JSON prove
  // the data path. This is faster and prevents an LLM from inventing fields.
  const deterministic = attachAccessKeyMiddleware(
    q,
    generateDeterministicSolution(q, requirementContract, sampleJsons),
  );
  if (deterministic) {
    let deterministicIssues = validateControllerSolution(q, deterministic, sampleJsons);
    let deterministicWarnings = semanticReviewWarnings(q, deterministic, requirementContract);
    // fa-* generators (fa-generators.js) build error messages from runtime data,
    // which the text heuristics above (written for LLM output) cannot see.
    // Keep only syntax/structure checks for them.
    if (/^fa-/.test(deterministic.generator || "")) {
      deterministicIssues = deterministicIssues.filter(issue =>
        /syntax error|Route path|Route must|must require|must export|SDN302 signature|next\(error\)|code fences|query string|relative to/i.test(issue));
      deterministicWarnings = [];
    }
    if (!deterministicIssues.length && !deterministicWarnings.length) {
      deterministic.requirementContract = requirementContract;
      deterministic.validationIssues = [];
      deterministic.reviewWarnings = [];
      deterministic.validationStatus = "passed";
      return deterministic;
    }
    console.warn(`[Q${q.id}] Deterministic template was not provably valid: ${[...deterministicIssues, ...deterministicWarnings].join("; ")}`);
    q._toolNotes = [...(q._toolNotes || []), `Đã thử mẫu "${deterministic.generator || "crud"}" nhưng không qua kiểm tra: ${[...deterministicIssues, ...deterministicWarnings].join("; ")}`];
  }

  // Added: an original template answered but failed its checks -> try the fa-* shapes before giving up.
  if (!deterministic || !/^fa-/.test(deterministic.generator || "")) {
    let extra = null;
    try { extra = attachAccessKeyMiddleware(q, require("./fa-generators").generateExtraSolution(q, requirementContract, sampleJsons)); } catch { extra = null; }
    if (extra) {
      const issues = validateControllerSolution(q, extra, sampleJsons).filter(issue =>
        /syntax error|Route path|Route must|must require|must export|SDN302 signature|next\(error\)|code fences|query string|relative to/i.test(issue));
      if (!issues.length) {
        extra.requirementContract = requirementContract;
        extra.validationIssues = [];
        extra.reviewWarnings = [];
        extra.validationStatus = "passed";
        return extra;
      }
      console.warn(`[Q${q.id}] fa template also failed: ${issues.join("; ")}`);
      q._toolNotes = [...(q._toolNotes || []), `Đã thử mẫu "${extra.generator}" nhưng lỗi: ${issues.join("; ")}`];
    }
  }

  const system = `You write production Express.js controllers and routes for MongoDB/Mongoose exam APIs.
Return JSON only. Preserve every validation, exact error message, query parameter, populate, and output-field rename.`;

  const user = `Write ONE Express route handler based on this specification:

ORIGINAL EXAM QUESTION:
${q.rawQuestion || q.description || "not available"}

DETERMINISTIC REQUIREMENT CONTRACT (this overrides incomplete AI analysis):
${JSON.stringify(requirementContract, null, 2)}

METHOD: ${q.method}
URL: ${q.url}
LOGIC TYPE: ${q.logic?.type || 'unknown'}
FILTER: ${q.logic?.filter || 'none'}
NO DUPLICATES: ${q.logic?.noduplicates || false}

INPUT PARAMS: ${JSON.stringify(q.input?.params || [])}
INPUT BODY FIELDS: ${JSON.stringify(q.input?.body || {})}

OUTPUT SHAPE: ${q.output?.shape || 'single'}
OUTPUT FIELDS: ${JSON.stringify(q.output?.fields || [])}

POPULATE: ${JSON.stringify(q.populate || [])}
TRANSFORMS: ${JSON.stringify(q.transforms || [])}
VALIDATIONS: ${JSON.stringify(q.validations || [])}
ERRORS: ${JSON.stringify(q.errors || [])}

AVAILABLE MODELS: ${modelNames || 'db.ModelName'}
SAMPLE DOCUMENTS (infer actual nesting and references from these):
${collectionSamples || 'none'}

STRICT RULES:
1. Controller starts with const mongoose = require("mongoose"); and const db = require("../models");
2. Export an object containing a named async handler: handlerName: async (req, res, next) => { ... }.
3. Use mongoose.Types.ObjectId.isValid for every ObjectId validation requested.
4. Use req.params, req.query and req.body correctly. Never put a query string in an Express route path.
5. Every requested 4xx response must be exactly { error: "message" }, never { message: "message" } and never a nested error object. Preserve exact status codes and interpolate request values.
6. Infer whether data is embedded or in a separate collection from SAMPLE DOCUMENTS.
7. Apply populate/select and map the result to exactly OUTPUT FIELDS, including _id -> id.
8. Wrap the complete handler logic in try/catch. The catch block must only call next(error); centralized middleware handles 500 errors.
9. Route file contains only imports and ApiRouter.<method>(path, optionalMiddleware, controller.handler). No business logic.
10. The target server mounts ApiRouter at ${apiMountPath}. Therefore the route path must be exactly ${expectedRoutePath}; do not include the mount prefix or query string.
11. Only use model property names listed in AVAILABLE MODELS. Never invent pluralized/singularized variants (for example use db.Class, never db.Classe).
12. Preserve business-rule order. For an ID resource plus query filter: validate ObjectId, query the resource, return 404, then validate the query filter.
13. Use normal SDN302 Mongoose techniques as required: find/findOne/findById, populate including nested paths, lean, select, create/save, updates, array operations, countDocuments, or aggregate.
14. Do not add requirements not present in the original question. Do not omit any stated business rule or expected response.
15. Keep code readable for an SDN302 student: one declaration per line, two-space indentation, blank lines between validation/query/transform/response phases, and short comments explaining the business-rule order.
16. Error text alone is never sufficient. For every 4xx expected response, implement the real triggering condition from the business rule, and return that status/message inside the same condition branch.
17. Derive validation logic from the current question only: required checks, ObjectId checks, enum membership, duplicate checks, ranges, existence checks, and relationship checks must appear only when requested.
18. Prefer the familiar SDN302 populate syntax .populate("path", "selected fields"). Use object-form populate only when match, options, model override, or deeper nested populate makes it necessary.
19. Every field in requirementContract.requiredQuery must reject both a missing value and a value outside its allowed set.
20. Never invent a sibling reference property. If SAMPLE DOCUMENTS contain enrollments.studentId, resolve that exact path with populate("enrollments.studentId", "...") and read the populated fields from enrollment.studentId.
21. For summaries required for every enrolled member, build the final result from the enrolled-member list, not from aggregate rows; members with no records must receive zero counts.
22. Aggregation $match values for ObjectId fields must remain ObjectIds. Do not convert IDs to strings and back, and reuse a fetched document's _id when possible.
23. Guard optional reference IDs before toString() or property access.
24. A MongoDB find with $in does not preserve input order. If output must follow a source membership/enrollment list, build a lookup map and map the source ID list.
25. If totalSessions means all recorded sessions, increment it for every attendance record independently of status; do not assume present + absent covers every status.
26. In strict ID comparisons, normalize both operands (for example a._id.toString() === id.toString()).
27. Array.find() can return undefined; guard its result before dereferencing it.
28. Chain Mongoose query methods before awaiting: await Model.find(...).populate(...).sort(...).lean(). Never await Model.find() and then call Query methods on the resulting array.
29. Bulk upsert must use bulkWrite with updateOne operations and upsert: true. insertMany does not provide per-record upsert semantics.
30. For updatedCount, use bulkWrite matchedCount (or nMatched on older Mongoose), never the number of submitted/result records.
31. Normalize ObjectIds to strings before includes/Set membership comparisons, and guard optional reference IDs before toString().
32. If the question requires an access_key admin role, do not duplicate authorization inside the controller; the tool attaches a separate requireAdminAccessKey middleware to the route.

MANDATORY CONTROLLER STYLE:
const mongoose = require("mongoose");
const db = require("../models");

module.exports = {
  handlerName: async (req, res, next) => {
    try {
      // 1. Read input
      // 2. Validate identifiers
      // 3. Query and check not found
      // 4. Validate remaining business rules in the question's order
      // 5. Transform exact output fields
      // 6. Return exact success response
    } catch (error) {
      next(error);
    }
  },
};

Return exactly this JSON shape:
{"questionId":${q.id},"controllerFilename":"${baseName}.controller.js","controllerName":"${baseName}Controller","handlerName":"descriptiveHandler","controllerCode":"complete CommonJS controller file","routeCode":"const ${baseName}Controller = require(\"../controllers/${baseName}.controller\");\\n\\nApiRouter.${(q.method || 'get').toLowerCase()}(\"${expectedRoutePath}\", ${baseName}Controller.descriptiveHandler);"}`;

  const raw = await ollamaChat({ model: CODE_MODEL, system, user, json: true, timeout: 900000 });
  let parsed = safeParseJson(raw);
  if (parsed?.controllerCode && !parsed.routeCode) {
    const handlerMatch = parsed.controllerCode.match(/(?:module\.exports\s*=\s*\{[\s\S]*?)\b(\w+)\s*:\s*async\s*\(/) ||
      parsed.controllerCode.match(/async\s+(\w+)\s*\(/);
    const handlerName = parsed.handlerName || handlerMatch?.[1];
    if (handlerName) {
      const relativePath = routePathForEndpoint(q.url);
      parsed.controllerFilename = parsed.controllerFilename || `${baseName}.controller.js`;
      parsed.controllerName = parsed.controllerName || `${baseName}Controller`;
      parsed.handlerName = handlerName;
      parsed.routeCode = `const ${parsed.controllerName} = require("../controllers/${parsed.controllerFilename.replace(/\.js$/, "")}");\n\nApiRouter.${(q.method || "GET").toLowerCase()}("${relativePath}", ${parsed.controllerName}.${handlerName});`;
    }
  }
  if (!parsed?.controllerCode || !parsed?.routeCode) {
    throw new Error(`AI returned an incomplete controller solution (${raw.slice(0, 240).replace(/\s+/g, " ")})`);
  }
  parsed.controllerCode = stripMarkdownFences(parsed.controllerCode);
  parsed.controllerCode = normalizeAggregationObjectIds(parsed.controllerCode);
  parsed.routeCode = stripMarkdownFences(parsed.routeCode);
  parsed = attachAccessKeyMiddleware(q, parsed);
  // Correct a common LLM pluralization error (classes -> Classe) using the
  // deterministic model name inferred from the uploaded collections.
  const expectedModel = inferModelName(q, sampleJsons);
  if (expectedModel) {
    const wrongModel = new RegExp(`\\bdb\\.${expectedModel}e\\b`, "g");
    parsed.controllerCode = parsed.controllerCode.replace(wrongModel, `db.${expectedModel}`);
  }

  let issues = validateControllerSolution(q, parsed, sampleJsons);
  if (AUTO_REPAIR && issues.length) {
    console.log(`[Q${q.id}] Reviewing ${issues.length} code issue(s)...`);
    try {
      const repairRaw = await ollamaChat({
        model: CODE_MODEL,
        system: "You repair SDN302 Express/Mongoose controller and route code. Every controller handler uses (req, res, next), wraps logic in try/catch, and catch calls next(error). Return JSON only in the requested shape.",
        user: `Repair this generated solution so every issue is resolved and every exam requirement is preserved.

ORIGINAL QUESTION:
${q.rawQuestion || q.description || "not available"}

STRUCTURED SPEC:
${JSON.stringify(q)}

AVAILABLE MODELS AND SAMPLE DOCUMENTS:
${collectionSamples}

VALIDATION ISSUES:
${issues.map((issue, index) => `${index + 1}. ${issue}`).join("\n")}

CURRENT SOLUTION:
${JSON.stringify(parsed)}

Return the same JSON keys: questionId, controllerFilename, controllerName, handlerName, controllerCode, routeCode. No markdown fences.`,
        json: true,
        timeout: 900000,
      });
      const repaired = safeParseJson(repairRaw);
      if (repaired?.controllerCode && repaired?.routeCode) {
        repaired.controllerCode = stripMarkdownFences(repaired.controllerCode);
        repaired.controllerCode = normalizeAggregationObjectIds(repaired.controllerCode);
        repaired.routeCode = stripMarkdownFences(repaired.routeCode);
        Object.assign(repaired, attachAccessKeyMiddleware(q, repaired));
        if (expectedModel) {
          const wrongModel = new RegExp(`\\bdb\\.${expectedModel}e\\b`, "g");
          repaired.controllerCode = repaired.controllerCode.replace(wrongModel, `db.${expectedModel}`);
        }
        parsed = repaired;
        issues = validateControllerSolution(q, parsed, sampleJsons);
      }
    } catch (repairError) {
      console.warn(`[Q${q.id}] Auto-repair failed: ${repairError.message}; keeping the original generated controller`);
      issues.push(`Auto-repair failed: ${repairError.message}`);
    }
  }
  const reviewWarnings = semanticReviewWarnings(q, parsed, requirementContract);
  parsed.requirementContract = requirementContract;
  parsed.validationIssues = [...new Set(issues)];
  parsed.reviewWarnings = reviewWarnings;
  parsed.validationStatus = parsed.validationIssues.length
    ? "failed"
    : reviewWarnings.length ? "review" : "passed";
  return parsed;
}

async function fixGeneratedSolution(q, currentController, currentRoute, sampleJsons) {
  const contract = buildRequirementContract(q);
  const current = {
    questionId: q.id,
    controllerFilename: currentController.filename,
    controllerName: currentController.name,
    controllerCode: currentController.code,
    routeCode: currentRoute.code,
    middlewareFilename: currentController.middlewareFilename,
    middlewareCode: currentController.middlewareCode,
  };
  const locallyRepaired = attachAccessKeyMiddleware(q, {
    ...current,
    controllerCode: normalizeAggregationObjectIds(stripMarkdownFences(current.controllerCode)),
    routeCode: stripMarkdownFences(current.routeCode),
  });
  const localIssues = validateControllerSolution(q, locallyRepaired, sampleJsons);
  const localWarnings = semanticReviewWarnings(q, locallyRepaired, contract);
  if (!localIssues.length && !localWarnings.length && locallyRepaired.controllerCode !== current.controllerCode) {
    return {
      controller: {
        questionId: q.id,
        filename: locallyRepaired.controllerFilename,
        name: locallyRepaired.controllerName,
        code: locallyRepaired.controllerCode,
        validationIssues: [],
        reviewWarnings: [],
        validationStatus: "passed",
        requirementContract: contract,
        middlewareFilename: locallyRepaired.middlewareFilename,
        middlewareCode: locallyRepaired.middlewareCode,
      },
      route: {
        questionId: q.id,
        method: q.method,
        url: q.url,
        description: q.description,
        code: locallyRepaired.routeCode,
      },
      fixedLocally: true,
    };
  }
  const reportedProblems = [
    ...localIssues,
    ...localWarnings,
  ];
  const samples = Object.entries(sampleJsons || {}).map(([name, value]) =>
    `${name}: ${JSON.stringify((Array.isArray(value) ? value[0] : value) || {})}`
  ).join("\n");
  const raw = await ollamaChat({
    model: CODE_MODEL,
    system: "Repair one SDN302 Express/Mongoose controller and its route. Return JSON only. Do not explain.",
    user: `Fix this solution in ONE attempt.

ORIGINAL QUESTION:
${q.rawQuestion || q.description || "not available"}

REQUIREMENT CONTRACT:
${JSON.stringify(contract, null, 2)}

SAMPLE DOCUMENTS:
${samples || "none"}

CURRENT PROBLEMS:
${reportedProblems.length ? reportedProblems.map((problem, index) => `${index + 1}. ${problem}`).join("\n") : "User requested a manual regeneration"}

CURRENT SOLUTION:
${JSON.stringify(locallyRepaired)}

MANDATORY:
- Keep business logic in a controller handler (req, res, next).
- Use try/catch and next(error).
- Route path must be exactly ${contract.routePath}.
- Implement every rule in the contract with its real condition/status/body.
- Return only the required success fields; do not leak _id or use null placeholders.
- Prefer .populate("path", "fields") for simple SDN302 references.
- In aggregation, keep ObjectId values as ObjectIds and reuse fetchedDocument._id when available.
- If the question says every/all enrolled member, map the enrolled-member list so zero-record members are retained.
- Guard missing references, preserve source-list order instead of relying on $in result order, and count total records independently when requested.
- Normalize both sides of strict ID comparisons and guard array.find() results before property access.
- Chain populate/sort/select/lean on the Mongoose Query before awaiting Model.find().
- For bulk overwrite/upsert, use bulkWrite updateOne operations, derive updatedCount from matchedCount, and normalize ID sets before membership checks.
- No markdown fences.

Return exactly: {"questionId":${q.id},"controllerFilename":"...","controllerName":"...","handlerName":"...","controllerCode":"...","routeCode":"..."}`,
    json: true,
    timeout: 900000,
  });
  const fixed = safeParseJson(raw);
  if (!fixed?.controllerCode || !fixed?.routeCode) {
    throw new Error("14B returned an incomplete fix; the previous code was kept");
  }
  fixed.controllerCode = stripMarkdownFences(fixed.controllerCode);
  fixed.controllerCode = normalizeAggregationObjectIds(fixed.controllerCode);
  fixed.routeCode = stripMarkdownFences(fixed.routeCode);
  Object.assign(fixed, attachAccessKeyMiddleware(q, fixed));
  const validationIssues = validateControllerSolution(q, fixed, sampleJsons);
  const reviewWarnings = semanticReviewWarnings(q, fixed, contract);
  return {
    controller: {
      questionId: q.id,
      filename: fixed.controllerFilename || currentController.filename,
      name: fixed.controllerName || currentController.name,
      code: fixed.controllerCode,
      validationIssues,
      reviewWarnings,
      validationStatus: validationIssues.length ? "failed" : reviewWarnings.length ? "review" : "passed",
      requirementContract: contract,
      middlewareFilename: fixed.middlewareFilename,
      middlewareCode: fixed.middlewareCode,
    },
    route: {
      questionId: q.id,
      method: q.method,
      url: q.url,
      description: q.description,
      code: fixed.routeCode,
    },
  };
}

// ─── GET /api/health ───
app.get("/api/health", async (req, res) => {
  if (!AI_ENABLED) {
    return res.json({ status: "no-ai", models: [], missing: [], generatorVersion: GENERATOR_VERSION, apiMountPath: getApiMountPath(), autoRepair: false });
  }
  try {
    const resp = await fetch(`${OLLAMA}/api/tags`);
    if (!resp.ok) return res.json({ status: "offline" });
    const data = await resp.json();
    const names = (data.models || []).map((m) => m.name);
    const hasOcr = names.some((n) => n.startsWith(OCR_MODEL));
    const hasCode = names.some((n) => n.startsWith(CODE_MODEL));
    const missing = [];
    if (!hasOcr) missing.push(OCR_MODEL);
    if (!hasCode) missing.push(CODE_MODEL);
    res.json({
      status: missing.length === 0 ? "ready" : "partial",
      models: names,
      missing,
      generatorVersion: GENERATOR_VERSION,
      apiMountPath: getApiMountPath(),
      autoRepair: AUTO_REPAIR,
    });
  } catch {
    res.json({ status: "offline", models: [], missing: [OCR_MODEL, CODE_MODEL], generatorVersion: GENERATOR_VERSION, apiMountPath: getApiMountPath(), autoRepair: AUTO_REPAIR });
  }
});

// ─── GET /api/scan-questions ───
app.get("/api/scan-questions", (req, res) => {
  try {
    if (!fs.existsSync(QUESTION_DIR)) return res.json([]);
    const files = fs.readdirSync(QUESTION_DIR).filter((f) => /\.(jpg|jpeg|png|webp)$/i.test(f));
    const result = files.map((f) => {
      const full = path.join(QUESTION_DIR, f);
      const stat = fs.statSync(full);
      return { filename: f, path: full, size: stat.size };
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── GET /api/scan-json ───
app.get("/api/scan-json", (req, res) => {
  try {
    const files = fs.readdirSync(JSON_DIR).filter((f) => f.endsWith(".json") && !f.includes("package"));
    const sampleJsons = {};
    const loaded = [];
    for (const f of files) {
      const match = f.match(/\.(\w+)\.json$/);
      const key = match ? match[1] : f.replace(".json", "");
      const content = JSON.parse(fs.readFileSync(path.join(JSON_DIR, f), "utf8"));
      sampleJsons[key] = content;
      loaded.push({ filename: f, key, count: Array.isArray(content) ? content.length : 1 });
    }
    res.json({ sampleJsons, loaded });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/ocr ───
app.post("/api/ocr", async (req, res) => {
  try {
    const { images } = req.body; // array of file paths
    if (!images || !images.length) return res.status(400).json({ error: "No images provided" });
    const results = [];
    for (const imgPath of images) {
      const absPath = path.isAbsolute(imgPath) ? imgPath : path.resolve(QUESTION_DIR, imgPath);
      const buf = fs.readFileSync(absPath);
      const b64 = buf.toString("base64");
      const text = await ollamaGenerate(OCR_MODEL, OCR_PROMPT, [b64]);
      results.push({ file: path.basename(absPath), text });
    }
    res.json({ results, combinedText: results.map((r) => `--- ${r.file} ---\n${r.text}`).join("\n\n") });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/analyze ───
app.post("/api/analyze", async (req, res) => {
  try {
    const { rawText, sampleJsons } = req.body;
    if (!rawText) return res.status(400).json({ error: "rawText required" });

    const trimmedText = rawText.substring(0, 3000);
    let examJson;
    let fallback = false;
    try {
      examJson = await analyzeExam(trimmedText, sampleJsons || {});
      if (!examJson || !examJson.questions || examJson.questions.length === 0) {
        throw new Error("Empty result");
      }
    } catch (err) {
      console.warn(`[analyze] Failed: ${err.message}, using full fallback`);
      examJson = fallbackParseExam(trimmedText);
      fallback = true;
    }

    assertKnownEndpoints(examJson);
    fallback = fallback || examJson.questions.some(q => q.fallback === true);
    res.json({ examJson, fallback });
  } catch (err) {
    res.status(422).json({ error: err.message, step: "analyze" });
  }
});

// ─── POST /api/generate-models (converter, no AI) ───
app.post("/api/generate-models", (req, res) => {
  try {
    const { sampleJsons } = req.body;
    if (!sampleJsons || !Object.keys(sampleJsons).length) {
      return res.status(400).json({ error: "sampleJsons required" });
    }
    const result = generateModelsFromJson(sampleJsons);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/codegen ───
app.post("/api/codegen", async (req, res) => {
  try {
    const { examJson, sampleJsons } = req.body;
    if (!examJson) return res.status(400).json({ error: "examJson required" });
    assertKnownEndpoints(examJson);

    // Step A: Models from converter (no AI, instant)
    let models = [];
    let modelsIndex = "";
    const jsonData = sampleJsons || loadFullJsons();
    if (Object.keys(jsonData).length) {
      const modelResult = generateModelsFromJson(jsonData);
      models = modelResult.models;
      modelsIndex = modelResult.modelsIndex;
      console.log(`[MODELS] Generated ${models.length} models from converter`);
    }

    // Step B: Routes — patterns first, then AI fallback
    const routes = [];
    const controllers = [];
    for (const q of examJson.questions || []) {
      // Skip auth routes
      if (isAuthRoute(q)) {
        // Added: try the no-AI login/JWT generator before skipping the question.
        const authSolution = require("./fa-generators").generateExtraSolution(q, buildRequirementContract(q), jsonData);
        if (authSolution) {
          console.log(`[Q${q.id}] Auth route — ${authSolution.generator}`);
          controllers.push({
            questionId: q.id, filename: authSolution.controllerFilename, name: authSolution.controllerName,
            code: authSolution.controllerCode, validationIssues: [], reviewWarnings: [], validationStatus: "passed",
            requirementContract: buildRequirementContract(q),
          });
          routes.push({ questionId: q.id, method: q.method, url: q.url, description: q.description, code: authSolution.routeCode });
          continue;
        }
        console.log(`[Q${q.id}] Auth route — skipped`);
        routes.push({ questionId: q.id, method: q.method, url: q.url, description: q.description, code: `// Q${q.id}: Auth route — implement manually` });
        continue;
      }

      console.log(`[Q${q.id}] Generating route code...`);
      let code;

      // 1. Try pattern library (most reliable)
      code = needsControllerGeneration(q) ? null : generateFromPatterns(q, jsonData);

      // 2. Fallback: deterministic from outputSpec
      if (!code && !needsControllerGeneration(q) && canBuildFromSpec(q)) {
        code = buildRouteFromSpec(q);
        if (code) console.log(`[Q${q.id}] Built from outputSpec`);
      }

      // 3. Fallback: AI codegen
      if (!code) {
        console.log(`[Q${q.id}] ${AI_ENABLED ? "Using AI codegen..." : "Trying no-AI templates..."}`);
        try {
          const solution = await generateRouteFromSpecAI(q, jsonData);
          code = solution.routeCode;
          controllers.push({
            questionId: q.id,
            filename: solution.controllerFilename,
            name: solution.controllerName,
            code: solution.controllerCode,
            validationIssues: solution.validationIssues || [],
            reviewWarnings: solution.reviewWarnings || [],
            validationStatus: solution.validationStatus || "review",
            requirementContract: solution.requirementContract || buildRequirementContract(q),
            middlewareFilename: solution.middlewareFilename,
            middlewareCode: middlewareWarning(solution.middlewareCode, jsonData),
          });
        } catch (err) {
          if (AI_ENABLED) {
            console.warn(`[Q${q.id}] AI codegen failed: ${err.message}`);
            throw new Error(`Q${q.id} controller generation failed: ${err.message}`);
          }
          const why = explainNoTemplate(q, jsonData);
          console.warn(`[Q${q.id}] No template for this question (no-AI mode):\n  - ${why.join("\n  - ")}`);
          code = `// Q${q.id} ${q.method} ${q.url}\n// Tool chưa có mẫu cho dạng câu này - bạn tự viết (write it yourself).\n// Lý do:\n${why.map(x => "//  - " + x).join("\n")}`;
        }
      }

      console.log(`[Q${q.id}] Route done`);
      routes.push({ questionId: q.id, method: q.method, url: q.url, description: q.description, code });
    }

    const layout = detectLayout(examJson.questions);
    res.json({ models, modelsIndex, controllers, routes, layout, inlineRouteFile: layout === "inline" ? buildInlineRouteFile(controllers, routes, examJson.questions) : null });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/pipeline ───
app.post("/api/pipeline", async (req, res) => {
  try {
    const { images, manualText, sampleJsons } = req.body;

    // Step 1: OCR images → raw text
    let combinedText = manualText || "";
    if (images && images.length) {
      const ocrResults = [];
      for (const imgPath of images) {
        const absPath = path.isAbsolute(imgPath) ? imgPath : path.resolve(QUESTION_DIR, imgPath);
        const buf = fs.readFileSync(absPath);
        const b64 = buf.toString("base64");
        const text = await ollamaGenerate(OCR_MODEL, OCR_PROMPT, [b64]);
        ocrResults.push({ file: path.basename(absPath), text });
      }
      combinedText = ocrResults.map((r) => `--- ${r.file} ---\n${r.text}`).join("\n\n") + (manualText ? `\n\n--- Manual Input ---\n${manualText}` : "");
    }

    if (!combinedText || combinedText.trim().length < 20) {
      if (manualText && manualText.trim()) {
        combinedText = manualText;
      } else {
        return res.status(400).json({ error: "OCR returned no text. Try manual text input instead.", step: "ocr" });
      }
    }
    console.log(`[OCR] Extracted ${combinedText.length} chars`);

    // Step 2: Split into question blocks (no AI)
    const blocks = splitIntoQuestions(combinedText);
    console.log(`[SPLIT] Found ${blocks.length} question blocks`);

    // Step 3: Generate models from JSON → converter (no AI, instant)
    let models = [];
    let modelsIndex = "";
    const jsonData = sampleJsons || loadFullJsons();
    if (Object.keys(jsonData).length) {
      const modelResult = generateModelsFromJson(jsonData);
      models = modelResult.models;
      modelsIndex = modelResult.modelsIndex;
      console.log(`[MODELS] Generated ${models.length} models from converter`);
    }

    // Step 4: For each block → extractQuestionSpec (two-stage analyze)
    let examJson;
    let usedFallback = false;
    try {
      examJson = await analyzeExam(combinedText, jsonData);
      if (!examJson || !examJson.questions || examJson.questions.length === 0) {
        throw new Error("Empty result");
      }
    } catch (err) {
      console.warn(`[pipeline] Analyze failed: ${err.message}, using full fallback`);
      examJson = fallbackParseExam(combinedText);
      usedFallback = true;
    }
    assertKnownEndpoints(examJson);

    // Step 5: For each question → generate route code
    const routes = [];
    const controllers = [];
    for (const q of examJson.questions || []) {
      // Skip auth routes
      if (isAuthRoute(q)) {
        // Added: try the no-AI login/JWT generator before skipping the question.
        const authSolution = require("./fa-generators").generateExtraSolution(q, buildRequirementContract(q), jsonData);
        if (authSolution) {
          console.log(`[Q${q.id}] Auth route — ${authSolution.generator}`);
          controllers.push({
            questionId: q.id, filename: authSolution.controllerFilename, name: authSolution.controllerName,
            code: authSolution.controllerCode, validationIssues: [], reviewWarnings: [], validationStatus: "passed",
            requirementContract: buildRequirementContract(q),
          });
          routes.push({ questionId: q.id, method: q.method, url: q.url, description: q.description, code: authSolution.routeCode });
          continue;
        }
        console.log(`[Q${q.id}] Auth route — skipped`);
        routes.push({ questionId: q.id, method: q.method, url: q.url, description: q.description, code: `// Q${q.id}: Auth route — implement manually` });
        continue;
      }

      console.log(`[Q${q.id}] Generating route code...`);
      let code;

      // 1. Try pattern library (most reliable)
      code = needsControllerGeneration(q) ? null : generateFromPatterns(q, jsonData);

      // 2. Fallback: deterministic from outputSpec
      if (!code && !needsControllerGeneration(q) && canBuildFromSpec(q)) {
        code = buildRouteFromSpec(q);
        if (code) console.log(`[Q${q.id}] Built from outputSpec`);
      }

      // 3. Fallback: AI codegen
      if (!code) {
        console.log(`[Q${q.id}] ${AI_ENABLED ? "Using AI codegen..." : "Trying no-AI templates..."}`);
        try {
          const solution = await generateRouteFromSpecAI(q, jsonData);
          code = solution.routeCode;
          controllers.push({
            questionId: q.id,
            filename: solution.controllerFilename,
            name: solution.controllerName,
            code: solution.controllerCode,
            validationIssues: solution.validationIssues || [],
            reviewWarnings: solution.reviewWarnings || [],
            validationStatus: solution.validationStatus || "review",
            requirementContract: solution.requirementContract || buildRequirementContract(q),
            middlewareFilename: solution.middlewareFilename,
            middlewareCode: middlewareWarning(solution.middlewareCode, jsonData),
          });
        } catch (err) {
          if (AI_ENABLED) {
            console.warn(`[Q${q.id}] AI codegen failed: ${err.message}`);
            throw new Error(`Q${q.id} controller generation failed: ${err.message}`);
          }
          const why = explainNoTemplate(q, jsonData);
          console.warn(`[Q${q.id}] No template for this question (no-AI mode):\n  - ${why.join("\n  - ")}`);
          code = `// Q${q.id} ${q.method} ${q.url}\n// Tool chưa có mẫu cho dạng câu này - bạn tự viết (write it yourself).\n// Lý do:\n${why.map(x => "//  - " + x).join("\n")}`;
        }
      }

      console.log(`[Q${q.id}] Route done`);
      routes.push({ questionId: q.id, method: q.method, url: q.url, description: q.description, code });
    }

    // Step 6: Return everything
    console.log("[DONE] Pipeline complete");
    const layout = detectLayout(examJson.questions);
    res.json({ ocrText: combinedText, examJson, models, modelsIndex, controllers, routes, fallback: usedFallback, layout, inlineRouteFile: layout === "inline" ? buildInlineRouteFile(controllers, routes, examJson.questions) : null });
  } catch (err) {
    res.status(500).json({ error: err.message, step: "pipeline" });
  }
});

// ─── POST /api/fix-code (one user-triggered AI call) ───
app.post("/api/fix-code", async (req, res) => {
  try {
    const { question, controller, route, sampleJsons } = req.body;
    if (!question || !controller || !route) {
      return res.status(400).json({ error: "question, controller and route are required" });
    }
    const result = await fixGeneratedSolution(question, controller, route, sampleJsons || {});
    res.json(result);
  } catch (error) {
    res.status(502).json({ error: error.message, step: "fix-code" });
  }
});


// ─── Output layout (added) ───
// Always the no-JWT template (template-pe-sdn302): every handler is written inside routes/api.route.js.
// Papers with JWT get their login / token code in the same file (needs jsonwebtoken, maybe bcryptjs).
function detectLayout() {
  return "inline";
}
function usesJwt(questions) {
  const text = (questions || []).map(q => `${q.url || ""}\n${q.rawQuestion || ""}`).join("\n");
  return /\bjwt\b|jsonwebtoken|bearer|\/login\b|\/register\b/i.test(text);
}

// one handler of a controller: "name: async (req, res, next) => { try { BODY } catch (error) {"
function handlerBody(code, name) {
  const src = stripMarkdownFences(String(code || ""));
  const start = src.search(new RegExp(`(^|\\n)\\s*${name}\\s*:\\s*async`));
  if (start < 0) return null;
  const tryAt = src.indexOf("try {", start);
  // the handler's own catch: first "} catch (error)" whose indent is 4 spaces (inner try/catch use other names/indent)
  const re = /\n {4}\} catch \(error\) \{/g;
  re.lastIndex = tryAt;
  const m = re.exec(src);
  if (tryAt < 0 || !m) return null;
  return src.slice(tryAt + 5, m.index + 1).replace(/^\n/, "").replace(/\s+$/, "");
}

// helper functions / extra requires written above module.exports in a controller
function controllerHead(code) {
  const src = stripMarkdownFences(String(code || ""));
  const exp = src.indexOf("module.exports");
  const head = exp < 0 ? "" : src.slice(0, exp);
  const imports = [], helpers = [];
  for (const line of head.split("\n")) {
    if (/require\(\s*["'](?:mongoose|\.\.\/models)["']\s*\)/.test(line)) continue;
    if (/^const\s+\w+\s*=\s*require\(/.test(line.trim())) imports.push(line.trim().replace(/;?$/, ";"));
    else helpers.push(line);
  }
  return { imports, helpers: helpers.join("\n").trim() };
}

// one question (one or more ApiRouter lines) -> template-style inline routes
function inlineRoute(route, controller) {
  const code = stripMarkdownFences(String(route.code || ""));
  const imports = [];
  for (const m of code.matchAll(/^const\s+(\w+)\s*=\s*require\(["']([^"']+)["']\);?\s*$/gm)) {
    if (!/controllers\//.test(m[2])) imports.push(m[0].trim().replace(/;?$/, ";"));
  }
  const head = controller ? controllerHead(controller.code) : { imports: [], helpers: "" };
  const blocks = [];
  for (const call of code.matchAll(/ApiRouter\.(get|post|put|patch|delete)\(\s*["']([^"']+)["']\s*,([^\n]*)\);/gi)) {
    const args = call[3].split(",").map(x => x.trim()).filter(Boolean);
    const handler = (args[args.length - 1] || "").split(".").pop();
    const body = controller && handlerBody(controller.code, handler);
    if (!body) return null;
    const middlewares = args.slice(0, -1);
    // controller bodies sit at 6 spaces; the template puts them at 8 (inside try)
    const inner = body.split("\n").map(l => l.replace(/^ {6}/, "        ")).join("\n");
    blocks.push([
      `ApiRouter.${call[1].toLowerCase()}("${call[2]}", ${middlewares.map(m => m + ", ").join("")}async (req, res, next) => {`,
      `    try {`, inner,
      `    } catch (error) {`,
      `        res.status(500).json({`,
      `            error: {`, `                status: 500,`, `                message: error.message`, `            }`, `        });`,
      `    }`, `});`].join("\n"));
  }
  if (!blocks.length) return null;
  return { imports: [...imports, ...head.imports], helpers: head.helpers, code: `// Question ${route.questionId}: ${route.method} ${route.url}\n${blocks.join("\n\n")}` };
}

// full routes/api.route.js in the style of template-pe-sdn302
function buildInlineRouteFile(controllers, routes, questions) {
  const imports = new Set(), helpers = new Set(), blocks = [];
  for (const r of routes || []) {
    const c = (controllers || []).find(x => x.questionId === r.questionId);
    const one = inlineRoute(r, c);
    if (!one) {
      // no code for this question (no template): keep the tool's comment / reason
      const note = `// Question ${r.questionId}: ${r.method} ${r.url}\n${String(r.code || "").replace(/^const\s+[^;]+require\([^;]+;\s*$/gm, "").trim()}`;
      blocks.push(note); r.inlineCode = note; continue;
    }
    one.imports.forEach(i => imports.add(i));
    // one helper per name: two questions may bring different bodies of the same helper (formatDate local / UTC)
    if (one.helpers) {
      const names = [...one.helpers.matchAll(/^const\s+(\w+)\s*=/gm)].map(m => m[1]);
      const taken = [...helpers].some(h => names.some(n => new RegExp(`^const\\s+${n}\\s*=`, "m").test(h)));
      if (!taken) helpers.add(one.helpers);
    }
    blocks.push(one.code);
    r.inlineCode = one.code;   // shown in the Q<n> tab
  }
  const jwt = usesJwt(questions) || [...imports].some(i => /jsonwebtoken/.test(i));
  const notes = jwt ? [
    "// JWT: npm install jsonwebtoken" + ([...imports].some(i => /bcrypt/.test(i)) ? " bcryptjs" : "") + "   and add JWT_SECRET=... to .env", ""] : [];
  return [...notes,
    'const express = require("express");',
    'const mongoose = require("mongoose");',
    'const db = require("../models");',
    ...imports, "",
    "const ApiRouter = express.Router();", "",
    ...[...helpers].flatMap(h => [h, ""]),
    blocks.join("\n\n"), "",
    "module.exports = ApiRouter;", ""].join("\n");
}

// ─── POST /api/write-files ───
app.post("/api/write-files", (req, res) => {
  try {
    const { models, modelsIndex, controllers, routes, layout } = req.body;
    const written = [];
    const inline = layout === "inline";

    const invalidControllers = (controllers || []).filter(c => (c.validationIssues || []).length > 0);
    if (invalidControllers.length) {
      return res.status(400).json({
        error: "Generated code did not pass SDN302 validation. Regenerate or fix the reported issues before writing files.",
        validationIssues: invalidControllers.map(c => ({ filename: c.filename, issues: c.validationIssues })),
      });
    }

    // Ensure directories exist
    const modelsDir = path.join(RESOURCE_DIR, "models");
    const routesDir = path.join(RESOURCE_DIR, "routes");
    const controllersDir = path.join(RESOURCE_DIR, "controllers");
    const middlewaresDir = path.join(RESOURCE_DIR, "middlewares");
    if (!fs.existsSync(modelsDir)) fs.mkdirSync(modelsDir, { recursive: true });
    if (!fs.existsSync(routesDir)) fs.mkdirSync(routesDir, { recursive: true });
    if (!inline && !fs.existsSync(controllersDir)) fs.mkdirSync(controllersDir, { recursive: true });
    if (!fs.existsSync(middlewaresDir)) fs.mkdirSync(middlewaresDir, { recursive: true });

    // Merge handlers that target the same controller file. Exam questions
    // commonly add several endpoints to class.controller.js/cinema.controller.js;
    // writing each question separately would overwrite the previous handler.
    if (!inline && controllers && controllers.length) {
      const controllerGroups = new Map();
      for (const controller of controllers) {
        const safeName = path.basename(controller.filename || `question-${controller.questionId}.controller.js`);
        if (!controllerGroups.has(safeName)) controllerGroups.set(safeName, []);
        controllerGroups.get(safeName).push(stripMarkdownFences(controller.code));
      }
      for (const [safeName, codes] of controllerGroups) {
        let mergedCode = codes[0];
        if (codes.length > 1) {
          const imports = new Set();
          const handlers = [];
          for (const code of codes) {
            for (const match of code.matchAll(/^const\s+[^;]+require\([^;]+;\s*$/gm)) imports.add(match[0].trim());
            const exportMatch = code.match(/module\.exports\s*=\s*\{([\s\S]*)\}\s*;\s*$/);
            if (!exportMatch) throw new Error(`Cannot merge generated handlers in ${safeName}`);
            handlers.push(exportMatch[1].trim().replace(/,\s*$/, ""));
          }
          mergedCode = `${[...imports].join("\n")}\n\nmodule.exports = {\n${handlers.join(",\n\n")}\n};\n`;
          try { new Function(mergedCode); } catch (error) {
            throw new Error(`Merged controller ${safeName} is invalid: ${error.message}`);
          }
        }
        const fp = path.join(controllersDir, safeName);
        fs.writeFileSync(fp, mergedCode, "utf8");
        written.push({ file: `controllers/${safeName}`, status: codes.length > 1 ? "merged" : "created" });
      }
    }

    // Write generated reusable middleware files once, even when several
    // protected questions share the same middleware.
    const writtenMiddleware = new Set();
    for (const controller of controllers || []) {
      if (!controller.middlewareCode || !controller.middlewareFilename) continue;
      const safeName = path.basename(controller.middlewareFilename);
      if (writtenMiddleware.has(safeName)) continue;
      fs.writeFileSync(path.join(middlewaresDir, safeName), controller.middlewareCode, "utf8");
      writtenMiddleware.add(safeName);
      written.push({ file: `middlewares/${safeName}`, status: "created" });
    }

    // Write model files
    if (models && models.length) {
      for (const m of models) {
        const fp = path.join(modelsDir, m.filename);
        fs.writeFileSync(fp, m.code, "utf8");
        written.push({ file: `models/${m.filename}`, status: "created" });
      }
    }

    // Write models/index.js
    if (modelsIndex) {
      const fp = path.join(modelsDir, "index.js");
      fs.writeFileSync(fp, modelsIndex, "utf8");
      written.push({ file: "models/index.js", status: "updated" });
    }

    // no-JWT template: the whole routes/api.route.js with handlers written inline
    if (inline && routes && routes.length) {
      const final = buildInlineRouteFile(controllers, routes, req.body.examJson?.questions);
      try { new Function(final); } catch (error) {
        throw new Error(`routes/api.route.js is invalid: ${error.message}`);
      }
      fs.writeFileSync(path.join(routesDir, "api.route.js"), final, "utf8");
      written.push({ file: "routes/api.route.js", status: "created (inline template)" });
    }

    // Append routes to routes/api.route.js
    if (!inline && routes && routes.length) {
      const routeFile = path.join(routesDir, "api.route.js");
      let existing = "";
      if (fs.existsSync(routeFile)) {
        existing = fs.readFileSync(routeFile, "utf8");
      }

      // Remove the module.exports line so we can append before it
      const exportLine = "module.exports = ApiRouter;";
      let base = existing;
      if (existing.includes(exportLine)) {
        base = existing.replace(exportLine, "").trimEnd();
      }

      const newImports = new Set();
      const routeBodies = routes.map((r) => {
        const clean = stripMarkdownFences(r.code);
        const body = clean.replace(/^const\s+[^;]+require\([^;]+;\s*$/gm, match => {
          if (!base.includes(match.trim())) newImports.add(match.trim());
          return "";
        }).trim();
        return `\n// Question ${r.questionId}: ${r.method} ${r.url} - ${r.description}\n${body}\n`;
      }).join("\n");
      const final = base + "\n" + [...newImports].join("\n") + "\n" + routeBodies + "\n" + exportLine + "\n";
      try { new Function(final); } catch (error) {
        throw new Error(`Merged routes/api.route.js is invalid: ${error.message}`);
      }
      fs.writeFileSync(routeFile, final, "utf8");
      written.push({ file: "routes/api.route.js", status: "appended" });
    }

    res.json({ success: true, written });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── GET /api/image-proxy ───
app.get("/api/image-proxy", (req, res) => {
  try {
    const imgPath = req.query.path;
    if (!imgPath || !fs.existsSync(imgPath)) return res.status(404).send("Not found");
    // Only serve images from the question directory
    const resolved = path.resolve(imgPath);
    if (!resolved.startsWith(path.resolve(QUESTION_DIR))) return res.status(403).send("Forbidden");
    res.sendFile(resolved);
  } catch {
    res.status(500).send("Error");
  }
});

// ─── Serve frontend ───
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Exam Helper running at http://localhost:${PORT}`);
  });
}

module.exports = {
  app,
  buildRequirementContract,
  validateControllerSolution,
  semanticReviewWarnings,
  routePathForEndpoint,
  deterministicQuestionSpec,
  analyzeExam,
  normalizeAggregationObjectIds,
  attachAccessKeyMiddleware,
};
