// Deterministic SDN302 controller generator.
// It handles common CRUD, embedded-reference reads, and unembedded schema-graph reads without asking an LLM.

function singular(value) {
  const word = String(value || "").replace(/[^a-zA-Z0-9]/g, "");
  const lower = word.toLowerCase();
  const explicitMap = {
    movies: "movie",
    cookies: "cookie",
    zombies: "zombie",
    categories: "category",
    entities: "entity",
    cities: "city",
    accessories: "accessory",
    children: "child",
    people: "person",
    attendances: "attendance",
    showtimes: "showtime",
    orderdetails: "orderDetail",
    enrollments: "enrollment",
    students: "student",
    classes: "class",
    buses: "bus",
    statuses: "status",
    boxes: "box",
    tickets: "ticket",
    rooms: "room",
    products: "product",
    orders: "order",
    customers: "customer",
  };
  if (explicitMap[lower]) return explicitMap[lower];

  if (/vies$/i.test(word)) return word.slice(0, -1);
  if (/kies$/i.test(word)) return word.slice(0, -1);
  if (/ies$/i.test(word) && word.length > 3) return word.slice(0, -3) + "y";
  if (/sses$/i.test(word)) return word.slice(0, -2);
  if (/s$/i.test(word) && !/ss$/i.test(word)) return word.slice(0, -1);
  return word;
}

function pascal(value) {
  const word = singular(value);
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function firstDocument(value) {
  return Array.isArray(value) ? value[0] : value;
}

function buildSchemaGraph(sampleJsons) {
  const collections = {};
  for (const [collection, values] of Object.entries(sampleJsons || {})) {
    const document = firstDocument(values) || {};
    const arrays = {};
    for (const [field, value] of Object.entries(document)) {
      if (Array.isArray(value) && value[0] && typeof value[0] === "object") {
        arrays[field] = { fields: Object.keys(value[0]), sample: value[0] };
      }
    }
    const references = [];
    for (const field of Object.keys(document)) {
      if (field !== "_id" && /Id$/i.test(field)) {
        const rawTarget = field.replace(/(_id|Id|ID)$/i, "");
        references.push({ path: field, targetModel: pascal(rawTarget) });
      }
    }
    for (const [arrayField, arrayInfo] of Object.entries(arrays)) {
      for (const field of arrayInfo.fields) {
        if (field !== "_id" && /Id$/i.test(field)) {
          const rawTarget = field.replace(/(_id|Id|ID)$/i, "");
          references.push({ path: `${arrayField}.${field}`, targetModel: pascal(rawTarget) });
        }
      }
    }
    collections[collection] = {
      model: pascal(collection),
      fields: Object.keys(document),
      arrays,
      references,
      reverseReferences: [],
    };
  }

  // Populate reverseReferences (child collections pointing to parent model)
  for (const [childCollectionName, childNode] of Object.entries(collections)) {
    for (const ref of childNode.references) {
      for (const [parentCollectionName, parentNode] of Object.entries(collections)) {
        if (parentNode.model === ref.targetModel && parentCollectionName !== childCollectionName) {
          parentNode.reverseReferences.push({
            childCollection: childCollectionName,
            childModel: childNode.model,
            foreignKeyPath: ref.path,
            childOtherReferences: childNode.references.filter(r => r.path !== ref.path),
          });
        }
      }
    }
  }

  return { collections };
}

function endpointParts(endpoint) {
  return String(endpoint || "").split("?")[0].split("/").filter(Boolean).filter(part => part !== "api");
}

function jsString(value) {
  return JSON.stringify(String(value || ""));
}

function errorFor(contract, matcher, fallback) {
  const found = (contract.expectedErrors || []).find(item => matcher.test(item.message || ""));
  return found?.message || fallback;
}

function dynamicMessage(message, names) {
  let result = String(message || "");
  if (/^Invalid\s+[^:]+:\s*/i.test(result) && names.length) {
    result = result.replace(/^(Invalid\s+[^:]+:)\s*.*$/i, `$1 \${${names[names.length - 1]}}`);
  }
  for (const name of names) {
    result = result.replace(new RegExp(`\\b[0-9a-f]{20,26}\\b`, "i"), `\${${name}}`);
  }
  return result.includes("${") ? `\`${result}\`` : jsString(result);
}

function routeCode(method, routePath, controllerBase, handlerName) {
  return `const ${controllerBase}Controller = require("../controllers/${controllerBase}.controller");\n\nApiRouter.${method.toLowerCase()}("${routePath}", ${controllerBase}Controller.${handlerName});`;
}

function wrapController(handlerName, body) {
  return `const mongoose = require("mongoose");
const db = require("../models");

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

function generateEmbeddedReferenceRead(q, contract, graph) {
  if (contract.method !== "GET") return null;
  const unsupportedRule = (contract.rules || []).find(rule =>
    !/ObjectId|not\s+found|valid\s+\w+\s+values?|only\s+accept|missing|output\s+fields?/i.test(rule)
  );
  if (unsupportedRule) return null;
  const parts = endpointParts(contract.endpoint);
  const parentCollection = parts[0];
  const paramPart = parts[1];
  const childCollection = parts[2];
  if (!parentCollection || !/^:\w+$/.test(paramPart || "") || !childCollection) return null;
  const parent = graph.collections[parentCollection];
  if (!parent) return null;
  const childModel = pascal(childCollection);
  const outputFields = contract.success.fields || [];
  const embeddedEntry = Object.entries(parent.arrays).find(([, info]) =>
    info.fields.some(field => field.toLowerCase() === `${singular(childCollection).toLowerCase()}id`)
  );
  if (!embeddedEntry || !outputFields.length) return null;

  const [arrayField, arrayInfo] = embeddedEntry;
  const refField = arrayInfo.fields.find(field => field.toLowerCase() === `${singular(childCollection).toLowerCase()}id`);
  const statusField = arrayInfo.fields.find(field => field.toLowerCase() === "status");
  const paramName = paramPart.slice(1);
  const controllerBase = singular(parentCollection).toLowerCase();
  const handlerName = `get${childModel}sBy${pascal(parentCollection)}Id`;
  const invalidMessage = errorFor(contract, /invalid.*(?:id|classId)/i, `Invalid ${paramName}: \${${paramName}}`);
  const notFoundMessage = errorFor(contract, /not found/i, `${pascal(parentCollection)} with id = \${${paramName}} not found`);
  const selected = outputFields.filter(field => !["id", "_id"].includes(field)).join(" ");
  const queryName = contract.query[0];
  const allowed = contract.allowedValues?.[queryName] || [];
  const required = contract.requiredQuery.includes(queryName);

  const lines = [
    `      const { ${paramName} } = req.params;`,
    ...(queryName ? [`      const { ${queryName} } = req.query;`] : []),
    "",
    `      if (!mongoose.Types.ObjectId.isValid(${paramName})) {`,
    `        return res.status(400).json({ error: ${dynamicMessage(invalidMessage, [paramName])} });`,
    "      }",
    "",
    `      const data = await db.${parent.model}.findById(${paramName})`,
    `        .populate("${arrayField}.${refField}", "${selected}")`,
    "        .lean();",
    "",
    "      if (!data) {",
    `        return res.status(404).json({ error: ${dynamicMessage(notFoundMessage, [paramName])} });`,
    "      }",
  ];
  if (queryName) {
    const condition = allowed.length
      ? `${required ? `!${queryName} || ` : ""}![${allowed.map(jsString).join(", ")}].includes(${queryName})`
      : required ? `!${queryName}` : null;
    if (condition) {
      const invalidQuery = errorFor(contract, new RegExp(`invalid\\s+${queryName}`, "i"), `Invalid ${queryName}: \${${queryName}}`);
      lines.push("", `      if (${condition}) {`,
        `        return res.status(400).json({ error: ${dynamicMessage(invalidQuery, [queryName])} });`, "      }");
    }
  }
  const mapFields = outputFields.map(field => {
    if (field === "id") return `          id: ${refField}._id.toString()`;
    return `          ${field}: ${refField}.${field}`;
  }).join(",\n");
  lines.push("", `      const result = data.${arrayField}`,
    `        .filter((entry) => ${statusField && queryName ? `entry.${statusField} === ${queryName} && ` : ""}entry.${refField})`,
    `        .map(({ ${refField} }) => ({`, mapFields, "        }));", "",
    `      return res.status(${contract.success.status || 200}).json(result);`);

  return {
    questionId: q.id,
    controllerFilename: `${controllerBase}.controller.js`,
    controllerName: `${controllerBase}Controller`,
    handlerName,
    controllerCode: wrapController(handlerName, lines.join("\n")),
    routeCode: routeCode(contract.method, contract.routePath, controllerBase, handlerName),
    generator: "deterministic-embedded-reference",
  };
}

function generateUnembeddedReferenceRead(q, contract, graph) {
  if (contract.method !== "GET") return null;
  const unsupportedRule = (contract.rules || []).find(rule =>
    !/ObjectId|not\s+found|valid\s+\w+\s+values?|only\s+accept|missing|output\s+fields?/i.test(rule)
  );
  if (unsupportedRule) return null;
  const parts = endpointParts(contract.endpoint);
  const parentCollection = parts[0];
  const paramPart = parts[1];
  const childCollection = parts[2];
  if (!parentCollection || !/^:\w+$/.test(paramPart || "") || !childCollection) return null;

  const parentNode = graph.collections[parentCollection];
  const childNode = graph.collections[childCollection];
  if (!parentNode || !childNode) return null;

  // Check if parent already embeds child array
  const embeddedEntry = Object.entries(parentNode.arrays).find(([field]) =>
    field.toLowerCase() === childCollection.toLowerCase() ||
    singular(field).toLowerCase() === singular(childCollection).toLowerCase()
  );
  if (embeddedEntry) return null;

  // Find reverse reference in child pointing to parent
  const foreignKey = childNode.references.find(r => r.targetModel === parentNode.model);
  if (!foreignKey) return null;

  const paramName = paramPart.slice(1);
  const controllerBase = singular(parentCollection).toLowerCase();
  const handlerName = `get${childNode.model}sBy${pascal(parentCollection)}Id`;

  const invalidMessage = errorFor(contract, /invalid.*(?:id|movieId|studentId|classId|orderId|ticketId)/i, `Invalid ${paramName}: \${${paramName}}`);
  const notFoundMessage = errorFor(contract, /not found/i, `${parentNode.model} with id = \${${paramName}} not found`);

  // Build populate chain for child's other references (e.g. roomId -> Room)
  let populateChainStr = "";
  const otherRefs = childNode.references.filter(r => r.targetModel !== parentNode.model);
  if (otherRefs.length > 0) {
    populateChainStr = otherRefs.map(r => `\n        .populate("${r.path}")`).join("");
  }

  const lines = [
    `      const { ${paramName} } = req.params;`,
    "",
    `      if (!mongoose.Types.ObjectId.isValid(${paramName})) {`,
    `        return res.status(400).json({ error: ${dynamicMessage(invalidMessage, [paramName])} });`,
    "      }",
    "",
    `      const parentDoc = await db.${parentNode.model}.findById(${paramName}).lean();`,
    "      if (!parentDoc) {",
    `        return res.status(404).json({ error: ${dynamicMessage(notFoundMessage, [paramName])} });`,
    "      }",
    "",
    `      const data = await db.${childNode.model}.find({ ${foreignKey.path}: ${paramName} })${populateChainStr}`,
    "        .lean();",
    "",
    `      return res.status(${contract.success.status || 200}).json(data);`,
  ];

  return {
    questionId: q.id,
    controllerFilename: `${controllerBase}.controller.js`,
    controllerName: `${controllerBase}Controller`,
    handlerName,
    controllerCode: wrapController(handlerName, lines.join("\n")),
    routeCode: routeCode(contract.method, contract.routePath, controllerBase, handlerName),
    generator: "deterministic-unembedded-reference",
  };
}

function generateCrudSolution(q, contract, graph) {
  const parts = endpointParts(contract.endpoint);
  const collection = parts[0];
  const info = graph.collections[collection];
  if (!collection || !info) return null;
  const controllerBase = singular(collection).toLowerCase();
  const model = info.model;
  const paramName = contract.params[0];
  const hasId = Boolean(paramName);
  const method = contract.method;
  const unsupportedRule = (contract.rules || []).find(rule =>
    !/ObjectId|not\s+found|output\s+fields?|return\s+(?:the\s+)?(?:list|record|document)/i.test(rule)
  );
  if (unsupportedRule) return null;
  const action = method === "POST" ? "create" : method === "DELETE" ? "delete" :
    method === "PUT" || method === "PATCH" ? "update" : hasId ? "get" : "list";
  const handlerName = `${action}${model}${action === "list" ? "s" : ""}`;
  const lines = [];

  if (hasId) {
    lines.push(`      const { ${paramName} } = req.params;`, "",
      `      if (!mongoose.Types.ObjectId.isValid(${paramName})) {`,
      `        return res.status(400).json({ error: ${dynamicMessage(errorFor(contract, /invalid.*id/i, `Invalid ${paramName}: \${${paramName}}`), [paramName])} });`,
      "      }", "");
  }

  const notFound = dynamicMessage(errorFor(contract, /not found/i, `${model} with id = \${${paramName || "id"}} not found`), [paramName || "id"]);
  if (method === "GET" && !hasId) {
    lines.push(`      const data = await db.${model}.find().lean();`, "",
      `      return res.status(${contract.success.status || 200}).json(data);`);
  } else if (method === "GET") {
    lines.push(`      const data = await db.${model}.findById(${paramName}).lean();`, "",
      "      if (!data) {", `        return res.status(404).json({ error: ${notFound} });`, "      }", "",
      `      return res.status(${contract.success.status || 200}).json(data);`);
  } else if (method === "POST") {
    lines.push(`      const data = new db.${model}(req.body);`, "      await data.save();", "",
      `      return res.status(${contract.success.status || 201}).json(data);`);
  } else if (method === "PUT" || method === "PATCH") {
    lines.push(`      const data = await db.${model}.findByIdAndUpdate(`,
      `        ${paramName},`, "        req.body,", "        { new: true, runValidators: true },", "      );", "",
      "      if (!data) {", `        return res.status(404).json({ error: ${notFound} });`, "      }", "",
      `      return res.status(${contract.success.status || 200}).json(data);`);
  } else if (method === "DELETE") {
    lines.push(`      const data = await db.${model}.findByIdAndDelete(${paramName});`, "",
      "      if (!data) {", `        return res.status(404).json({ error: ${notFound} });`, "      }", "",
      `      return res.status(${contract.success.status || 200}).json(data);`);
  } else {
    return null;
  }

  return {
    questionId: q.id,
    controllerFilename: `${controllerBase}.controller.js`,
    controllerName: `${controllerBase}Controller`,
    handlerName,
    controllerCode: wrapController(handlerName, lines.join("\n")),
    routeCode: routeCode(method, contract.routePath, controllerBase, handlerName),
    generator: "deterministic-crud",
  };
}

function generateDeterministicSolution(q, contract, sampleJsons) {
  const graph = buildSchemaGraph(sampleJsons);
  // Added: reads whose Output/sample lists nested data go first (they copy the paper's shape exactly).
  return require("./fa-generators").earlySolution(q, contract, sampleJsons) ||
    require("./fa-generators").outputShapeRead(q, contract, sampleJsons) ||
    generateEmbeddedReferenceRead(q, contract, graph) ||
    generateUnembeddedReferenceRead(q, contract, graph) ||
    // Added: GET whose "Output:" asks for populated/renamed data (SP25). Returns null otherwise,
    // so plain CRUD questions still reach the original generator below.
    require("./fa-generators").outputShapeRead(q, contract, sampleJsons) ||
    // Added: creates/updates with business rules (totals, stock, links, seats) - before plain CRUD.
    require("./fa-generators").preCrudSolution(q, contract, sampleJsons) ||
    generateCrudSolution(q, contract, graph) ||
    // Added: extra no-AI shapes (FA26). Runs only when everything above returned null.
    require("./fa-generators").generateExtraSolution(q, contract, sampleJsons);
}

module.exports = {
  buildSchemaGraph,
  generateDeterministicSolution,
  singular,
  pascal,
};
