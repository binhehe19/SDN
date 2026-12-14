// tool-out/patterns.js
// Pattern library derived from real SDN302 PE exam answers.
// Each pattern: detect(spec) -> boolean, generate(spec, modelName) -> string
//
// Real exam patterns observed:
//   Q1: POST /api/movie/create          → create_with_validation
//   Q2: GET  /api/movie/list            → find_all_populate
//   Q3: GET  /api/movie/by-star/:starId → find_by_ref_in_array
//   Q4: GET  /api/movie/count-by-director/:directorName → count_by_ref_name
//   Q5: PUT  /api/movie/:movieId/add-stars → add_to_array_no_dup
//   test1: GET /books                   → find_all_populate
//   test1: GET /borrowRecords/user/:userId → find_by_param
//   test1: GET /borrowrecords/:recordId → find_by_id_populate
//   test1: POST /borrowRecords/create   → create_with_validation

// ─── Helpers ───
  
function populateChain(spec) { 
  if (!spec.populate || spec.populate.length === 0) return "";
  return spec.populate
    .map(p => `\n      .populate("${p.field}", "${p.select}")`)
    .join("");
}

function extractParams(url) {
  const matches = url.match(/:(\w+)/g);
  return matches ? matches.map(m => m.slice(1)) : [];
}

function stripApiPrefix(url) {
  return url.replace(/^\/api/, "") || "/";
}

function errCatch() {
  return `  } catch (error) {\n    res.status(500).json({ error: { status: 500, message: error.message } });\n  }`;
}

function check404(varName, message) {
  // Escape quotes in message
  const escaped = (message || "Not found").replace(/"/g, '\\"');
  return `    if (!${varName}) return res.status(404).json({ error: { status: 404, message: "${escaped}" } });`;
}

// ─── Patterns (ordered most-specific first — first match wins) ───

const PATTERNS = {

  // ── Count by ref name ──
  // Real exam Q4: GET /api/movie/count-by-director/:directorName
  // → findOne Director by fullname → 404 if not found → countDocuments → {director, numberOfMovies}
  count_by_ref_name: {
    detect(spec) {
      return spec.method === "GET" &&
        (spec.logic?.type === "count" || spec.url?.includes("count"));
    },
    generate(spec, modelName) {
      const url = stripApiPrefix(spec.url);
      const params = extractParams(spec.url);
      const paramName = params[0] || "name";
      const responseKey = paramName.replace(/Name$/i, "");

      const err404 = (spec.errors || []).find(e => e.status === 404);
      const errMsg = err404?.message || `This ${responseKey} name does not exist`;

      // Infer ref model from URL "count-by-X"
      const byMatch = spec.url.match(/count-by-(\w+)/);
      const refName = byMatch ? byMatch[1].replace(/-/g, "") : responseKey;
      const refModel = refName.charAt(0).toUpperCase() + refName.slice(1);
      const refField = refName.toLowerCase();

      // Name field in ref model (e.g. "fullname" for Director, "name" for Producer)
      const nameField = spec.logic?.groupByField
        ? spec.logic.groupByField.split(" ").slice(1).join(" ") || "fullname"
        : "fullname";
      const countField = spec.logic?.countField || `numberOf${modelName}s`;

      return `ApiRouter.get("${url}", async (req, res, next) => {
  try {
    const { ${paramName} } = req.params;
    const ref = await db.${refModel}.findOne({ ${nameField}: ${paramName} });
${check404("ref", errMsg)}
    const ${countField} = await db.${modelName}.countDocuments({ ${refField}: ref._id });
    res.status(200).json({ ${responseKey}: ${paramName}, ${countField} });
${errCatch()}
});`;
    }
  },

  // ── Add to array without duplicates ──
  // Real exam Q5: PUT /api/movie/:movieId/add-stars
  // → findById → filter existing → push new → save → return updated doc
  add_to_array_no_dup: {
    detect(spec) {
      return (spec.method === "PUT" || spec.method === "PATCH") &&
        (spec.logic?.type === "addToArray" || spec.logic?.noduplicates === true ||
         spec.url?.includes("add-"));
    },
    generate(spec, modelName) {
      const url = stripApiPrefix(spec.url);
      const params = extractParams(spec.url);
      const idParam = params[0] || "id";

      // Array field from URL: "add-stars" → "stars"
      const addMatch = spec.url.match(/add-(\w+)/);
      const arrayField = addMatch ? addMatch[1] : (spec.logic?.arrayField || "items");

      const err404 = (spec.errors || []).find(e => e.status === 404);
      const errMsg = err404?.message || `${modelName} not found`;

      return `ApiRouter.put("${url}", async (req, res, next) => {
  try {
    const { ${idParam} } = req.params;
    const newItems = req.body;
    const doc = await db.${modelName}.findById(${idParam});
${check404("doc", errMsg)}
    const existing = doc.${arrayField}.map(id => id.toString());
    newItems.forEach(itemId => {
      if (!existing.includes(itemId.toString())) {
        doc.${arrayField}.push(itemId);
      }
    });
    await doc.save();
    res.status(200).json(doc);
${errCatch()}
});`;
    }
  },

  // ── Find by ref in array ──
  // Real exam Q3: GET /api/movie/by-star/:starId
  // → check Star exists (404) → find where stars array contains param → populate → return
  find_by_ref_in_array: {
    detect(spec) {
      return spec.method === "GET" &&
        spec.url?.includes(":") &&
        (spec.url?.includes("by-") ||
         (spec.logic?.filter && /contains|in\b/i.test(spec.logic.filter)));
    },
    generate(spec, modelName) {
      const url = stripApiPrefix(spec.url);
      const params = extractParams(spec.url);
      const paramName = params[0] || "refId";

      const err404 = (spec.errors || []).find(e => e.status === 404);
      const errMsg = err404?.message || "Not found";

      // From URL: "by-star" → "star" → "Star"
      const byMatch = spec.url.match(/by-(\w+)/);
      const refName = byMatch ? byMatch[1].replace(/-/g, "") : paramName.replace(/Id$/i, "");
      const refModel = refName.charAt(0).toUpperCase() + refName.slice(1);

      // Filter field: parse from spec.logic.filter or pluralize ref name
      const filterMatch = spec.logic?.filter?.match(/^(\w+)/);
      const filterField = filterMatch ? filterMatch[1] : refName + "s";

      const popChain = populateChain(spec);

      return `ApiRouter.get("${url}", async (req, res, next) => {
  try {
    const { ${paramName} } = req.params;
    const ref = await db.${refModel}.findById(${paramName});
${check404("ref", errMsg)}
    const data = await db.${modelName}.find({ ${filterField}: ${paramName} })${popChain};
    res.status(200).json(data);
${errCatch()}
});`;
    }
  },

  // ── Find single by ID with populate ──
  // test1: GET /borrowrecords/:recordId
  find_by_id_populate: {
    detect(spec) {
      return spec.method === "GET" &&
        spec.url?.includes(":") &&
        !spec.url?.includes("by-") &&
        !spec.url?.includes("count") &&
        (spec.logic?.type === "findById" || spec.logic?.type === "findOne") &&
        spec.populate?.length > 0;
    },
    generate(spec, modelName) {
      const url = stripApiPrefix(spec.url);
      const params = extractParams(spec.url);
      const idParam = params[0] || "id";

      const err404 = (spec.errors || []).find(e => e.status === 404);
      const errMsg = err404?.message || `${modelName} not found`;
      const popChain = populateChain(spec);

      return `ApiRouter.get("${url}", async (req, res, next) => {
  try {
    const { ${idParam} } = req.params;
    const data = await db.${modelName}.findById(${idParam})${popChain};
${check404("data", errMsg)}
    res.status(200).json(data);
${errCatch()}
});`;
    }
  },

  // ── Find by param (filter by field value) ──
  // test1: GET /borrowRecords/user/:userId
  find_by_param: {
    detect(spec) {
      return spec.method === "GET" &&
        spec.url?.includes(":") &&
        !spec.url?.includes("by-") &&
        !spec.url?.includes("count");
    },
    generate(spec, modelName) {
      const url = stripApiPrefix(spec.url);
      const params = extractParams(spec.url);
      const paramName = params[0] || "id";
      const filterField = paramName;
      const popChain = populateChain(spec);

      return `ApiRouter.get("${url}", async (req, res, next) => {
  try {
    const { ${paramName} } = req.params;
    const data = await db.${modelName}.find({ ${filterField}: ${paramName} })${popChain};
    res.status(200).json(data);
${errCatch()}
});`;
    }
  },

  // ── Find all with populate ──
  // Real exam Q2: GET /api/movie/list
  // test1: GET /books
  find_all_populate: {
    detect(spec) {
      return spec.method === "GET" &&
        !spec.url?.includes(":") &&
        spec.populate?.length > 0;
    },
    generate(spec, modelName) {
      const url = stripApiPrefix(spec.url);
      const popChain = populateChain(spec);

      return `ApiRouter.get("${url}", async (req, res, next) => {
  try {
    const data = await db.${modelName}.find()${popChain};
    res.status(200).json(data);
${errCatch()}
});`;
    }
  },

  // ── Find all simple (no populate) ──
  find_all_simple: {
    detect(spec) {
      return spec.method === "GET" && !spec.url?.includes(":");
    },
    generate(spec, modelName) {
      const url = stripApiPrefix(spec.url);

      return `ApiRouter.get("${url}", async (req, res, next) => {
  try {
    const data = await db.${modelName}.find();
    res.status(200).json(data);
${errCatch()}
});`;
    }
  },

  // ── Create with validation ──
  // Real exam Q1: POST /api/movie/create → 201, mongoose validation → 500
  // test1: POST /borrowRecords/create → 201
  create_with_validation: {
    detect(spec) {
      return spec.method === "POST";
    },
    generate(spec, modelName) {
      const url = stripApiPrefix(spec.url);
      const status = spec.output?.successStatus || 201;

      return `ApiRouter.post("${url}", async (req, res, next) => {
  try {
    const doc = new db.${modelName}(req.body);
    await doc.save();
    res.status(${status}).json(doc);
${errCatch()}
});`;
    }
  },

  // ── Update by ID ──
  update_by_id: {
    detect(spec) {
      return (spec.method === "PUT" || spec.method === "PATCH") &&
        spec.url?.includes(":");
    },
    generate(spec, modelName) {
      const url = stripApiPrefix(spec.url);
      const params = extractParams(spec.url);
      const idParam = params[0] || "id";
      const method = spec.method.toLowerCase();

      const err404 = (spec.errors || []).find(e => e.status === 404);
      const errMsg = err404?.message || `${modelName} not found`;
      const popChain = populateChain(spec);

      return `ApiRouter.${method}("${url}", async (req, res, next) => {
  try {
    const { ${idParam} } = req.params;
    const updated = await db.${modelName}.findByIdAndUpdate(${idParam}, req.body, { new: true })${popChain};
${check404("updated", errMsg)}
    res.status(200).json(updated);
${errCatch()}
});`;
    }
  },

  // ── Delete by ID ──
  delete_by_id: {
    detect(spec) {
      return spec.method === "DELETE";
    },
    generate(spec, modelName) {
      const url = stripApiPrefix(spec.url);
      const params = extractParams(spec.url);
      const idParam = params[0] || "id";

      const err404 = (spec.errors || []).find(e => e.status === 404);
      const errMsg = err404?.message || `${modelName} not found`;

      return `ApiRouter.delete("${url}", async (req, res, next) => {
  try {
    const { ${idParam} } = req.params;
    const deleted = await db.${modelName}.findByIdAndDelete(${idParam});
${check404("deleted", errMsg)}
    res.status(200).json(deleted);
${errCatch()}
});`;
    }
  }
};

module.exports = { PATTERNS, populateChain, extractParams, stripApiPrefix };
