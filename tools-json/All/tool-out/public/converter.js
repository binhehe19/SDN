/**
 * JSON to Mongoose Schema Converter
 * Fixed copy for tool-out integration
 * Fixes: required detection, enum detection, explicit model names, filename key extraction, generalized schema graph & reverse populates
 */

class JsonToSchemaConverter {
  constructor() {
    this.collections = {};
  }

  /**
   * Extract collection key from filename
   * SDN301_SU24_B1.movies.json -> "movies"
   */
  static extractKeyFromFilename(filename) {
    if (!filename) return "";
    const match = filename.match(/\.(\w+)\.json$/i);
    if (match) return match[1];
    return filename.replace(/\.json$/i, "");
  }

  registerCollection(name, jsonData) {
    const cleanName = name.replace(/\.json$/i, "").trim().toLowerCase();
    const ids = new Set();

    if (Array.isArray(jsonData)) {
      jsonData.forEach((doc) => {
        if (doc && doc._id) {
          const id = doc._id.$oid || doc._id;
          if (typeof id === "string") ids.add(id);
        }
      });
    }

    this.collections[cleanName] = {
      name: cleanName,
      data: Array.isArray(jsonData) ? jsonData : [jsonData],
      ids: ids,
    };
  }

  findCollectionByOid(oid) {
    if (!oid) return null;
    for (const [collName, coll] of Object.entries(this.collections)) {
      if (coll.ids.has(oid)) {
        return collName;
      }
    }
    return null;
  }

  /**
   * Generalized Singularize function (prevents movies -> Movy)
   */
  singularizeWord(word) {
    if (!word) return "";
    const lower = word.toLowerCase();

    const explicitMap = {
      directors: "director",
      producers: "producer",
      stars: "star",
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
      courses: "course",
      houses: "house",
      purchases: "purchase",
      licenses: "license",
      expenses: "expense",
      responses: "response",
    };

    if (explicitMap[lower]) return explicitMap[lower];

    let singular = lower;
    if (singular.endsWith("vies")) return singular.slice(0, -1);
    if (singular.endsWith("kies")) return singular.slice(0, -1);

    if (singular.endsWith("ies") && singular.length > 3) {
      singular = singular.slice(0, -3) + "y";
    } else if (
      (singular.endsWith("sses") ||
        singular.endsWith("asses") ||
        singular.endsWith("isses") ||
        singular.endsWith("osses") ||
        singular.endsWith("usses")) &&
      singular.length > 4
    ) {
      singular = singular.slice(0, -2);
    } else if (
      ((singular.endsWith("ses") && /[^o]uses$/.test(singular)) ||
        singular.endsWith("xes") ||
        singular.endsWith("ches") ||
        singular.endsWith("shes")) &&
      !singular.endsWith("sses")
    ) {
      singular = singular.slice(0, -2);
    } else if (
      singular.endsWith("s") &&
      !singular.endsWith("ss") &&
      singular.length > 1
    ) {
      singular = singular.slice(0, -1);
    }

    return singular;
  }

  /**
   * Generalized Model Name derivation
   */
  toModelName(collectionName) {
    if (!collectionName) return "";
    const cleanName = collectionName.replace(/\.json$/i, "").trim();

    const parts = cleanName.split(/[-_]/);
    const singularizedParts = parts.map((part, idx) => {
      if (idx === parts.length - 1 || parts.length === 1) {
        return this.singularizeWord(part);
      }
      return part;
    });

    return singularizedParts
      .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
      .join("");
  }

  /**
   * Find collection/model ref by field name (e.g. movieId -> movies/Movie)
   */
  findCollectionByFieldName(fieldName) {
    if (!fieldName) return null;

    let base = fieldName.replace(/(_id|Id|ID)$/, "").toLowerCase();
    const singularBase = this.singularizeWord(base);

    for (const [collName] of Object.entries(this.collections)) {
      const collSingular = this.singularizeWord(collName.toLowerCase());
      const collModel = this.toModelName(collName).toLowerCase();

      if (
        collName.toLowerCase() === base ||
        collSingular === singularBase ||
        collModel === singularBase ||
        collModel === base
      ) {
        return {
          collectionName: collName,
          modelName: this.toModelName(collName),
        };
      }
    }
    return null;
  }

  guessRefFromFieldName(fieldName) {
    if (!fieldName) return null;
    let base = fieldName.replace(/(_id|Id|ID)$/, "");
    if (!base) return null;
    const singular = this.singularizeWord(base);
    return singular.charAt(0).toUpperCase() + singular.slice(1);
  }

  detectType(value, fieldName) {
    if (value === null || value === undefined) {
      return { type: "mongoose.Schema.Types.Mixed" };
    }

    if (
      typeof value === "object" &&
      value !== null &&
      value.$oid !== undefined
    ) {
      return { type: "mongoose.Schema.Types.ObjectId", isObjectId: true, oid: value.$oid };
    }

    if (
      typeof value === "object" &&
      value !== null &&
      value.$date !== undefined
    ) {
      return { type: "Date" };
    }

    if (typeof value === "string") {
      if (/^[0-9a-fA-F]{24}$/.test(value) && (fieldName.endsWith("Id") || fieldName.endsWith("_id") || fieldName === "id")) {
        return { type: "mongoose.Schema.Types.ObjectId", isObjectId: true, oid: value };
      }
      if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
        return { type: "Date" };
      }
      return { type: "String" };
    }

    if (typeof value === "number") {
      return { type: "Number" };
    }

    if (typeof value === "boolean") {
      return { type: "Boolean" };
    }

    if (Array.isArray(value)) {
      return { type: "Array", items: value };
    }

    if (typeof value === "object") {
      return { type: "Object", value: value };
    }

    return { type: "mongoose.Schema.Types.Mixed" };
  }

  analyzeDocument(doc, collectionName) {
    const fields = {};

    for (const [key, value] of Object.entries(doc)) {
      if (["_id", "__v", "createdAt", "updatedAt"].includes(key)) continue;

      const detected = this.detectType(value, key);

      if (detected.isObjectId) {
        const refColl = this.findCollectionByOid(detected.oid);
        if (refColl) {
          fields[key] = {
            type: "mongoose.Schema.Types.ObjectId",
            ref: this.toModelName(refColl),
            refCollection: refColl,
          };
        } else {
          const fieldRefInfo = this.findCollectionByFieldName(key);
          if (fieldRefInfo) {
            fields[key] = {
              type: "mongoose.Schema.Types.ObjectId",
              ref: fieldRefInfo.modelName,
              refCollection: fieldRefInfo.collectionName,
            };
          } else {
            const guessedRef = this.guessRefFromFieldName(key);
            fields[key] = {
              type: "mongoose.Schema.Types.ObjectId",
              ref: guessedRef || null,
            };
          }
        }
      } else if (detected.type === "Array" && detected.items.length > 0) {
        const firstItem = detected.items[0];
        if (typeof firstItem === "object" && firstItem !== null && !firstItem.$oid && !firstItem.$date) {
          let subFields = this.analyzeDocument(firstItem, collectionName);
          // embedded entries with their own text id (seats: [{ _id: "A1", type: "VIP" }]):
          // without _id: String, Mongoose casts "A1" to ObjectId and the code is lost
          if (typeof firstItem._id === "string") subFields = { _id: { type: "String" }, ...subFields };
          fields[key] = { type: "ArrayOfObjects", subSchema: subFields };
        } else {
          const itemType = this.detectType(firstItem, key);
          if (itemType.isObjectId) {
            const refColl = this.findCollectionByOid(itemType.oid);
            const fieldRefInfo = refColl
              ? { collectionName: refColl, modelName: this.toModelName(refColl) }
              : this.findCollectionByFieldName(key);

            fields[key] = {
              type: "ArrayOfObjectId",
              ref: fieldRefInfo ? fieldRefInfo.modelName : this.guessRefFromFieldName(key),
              refCollection: fieldRefInfo ? fieldRefInfo.collectionName : null,
            };
          } else {
            fields[key] = { type: "ArrayOf", itemType: itemType.type };
          }
        }
      } else if (detected.type === "Object" && detected.value) {
        const subFields = this.analyzeDocument(detected.value, collectionName);
        fields[key] = { type: "NestedObject", subSchema: subFields };
      } else {
        fields[key] = { type: detected.type };
      }
    }

    return fields;
  }

  mergeAnalysis(docs, collectionName) {
    const mergedFields = {};
    const fieldCounts = {};
    const stringArrayValues = {};
    const totalDocs = docs.length;

    docs.forEach((doc) => {
      const fields = this.analyzeDocument(doc, collectionName);
      for (const [key, fieldDef] of Object.entries(fields)) {
        // a null value (manager: null) says nothing about the type and makes the field optional
        if (!mergedFields[key] || (mergedFields[key].fromNull && doc[key] != null)) {
          mergedFields[key] = { ...fieldDef, fromNull: doc[key] == null };
        }
        if (doc[key] != null) fieldCounts[key] = (fieldCounts[key] || 0) + 1;

        if (fieldDef.type === "ArrayOf" && fieldDef.itemType === "String") {
          if (!stringArrayValues[key]) stringArrayValues[key] = new Set();
          const rawVal = doc[key];
          if (Array.isArray(rawVal)) {
            rawVal.forEach((v) => {
              if (typeof v === "string") stringArrayValues[key].add(v);
            });
          }
        }
      }
    });

    for (const key of Object.keys(mergedFields)) {
      mergedFields[key].required = fieldCounts[key] === totalDocs;
    }

    for (const [key, values] of Object.entries(stringArrayValues)) {
      if (values.size > 0 && values.size <= 8 && mergedFields[key]) {
        mergedFields[key].enumValues = Array.from(values).sort();
      }
    }

    return mergedFields;
  }

  /**
   * Build complete relationship graph across all registered collections
   */
  getSchemaGraph() {
    const graph = {};

    for (const [collName, coll] of Object.entries(this.collections)) {
      const modelName = this.toModelName(collName);
      const fields = this.mergeAnalysis(coll.data, collName);

      const directRefs = {};
      for (const [field, def] of Object.entries(fields)) {
        if (def.type === "mongoose.Schema.Types.ObjectId" && def.ref) {
          directRefs[field] = {
            refModel: def.ref,
            refCollection: def.refCollection || null,
          };
        } else if (def.type === "ArrayOfObjects" && def.subSchema) {
          for (const [subField, subDef] of Object.entries(def.subSchema)) {
            if (subDef.type === "mongoose.Schema.Types.ObjectId" && subDef.ref) {
              directRefs[`${field}.${subField}`] = {
                refModel: subDef.ref,
                refCollection: subDef.refCollection || null,
              };
            }
          }
        } else if (def.type === "ArrayOfObjectId" && def.ref) {
          directRefs[field] = {
            refModel: def.ref,
            refCollection: def.refCollection || null,
          };
        }
      }

      graph[collName] = {
        collectionName: collName,
        modelName: modelName,
        fields: fields,
        directRefs: directRefs,
        reverseRefs: [],
      };
    }

    for (const [childCollName, childNode] of Object.entries(graph)) {
      for (const [fkField, refInfo] of Object.entries(childNode.directRefs)) {
        const parentModel = refInfo.refModel;
        for (const [parentCollName, parentNode] of Object.entries(graph)) {
          if (parentNode.modelName === parentModel && parentCollName !== childCollName) {
            const childOtherRefs = [];
            for (const [otherFk, otherRefInfo] of Object.entries(childNode.directRefs)) {
              if (otherFk !== fkField) {
                childOtherRefs.push({
                  field: otherFk,
                  refModel: otherRefInfo.refModel,
                  refCollection: otherRefInfo.refCollection,
                });
              }
            }

            parentNode.reverseRefs.push({
              childCollection: childCollName,
              childModel: childNode.modelName,
              foreignKey: fkField,
              childOtherRefs: childOtherRefs,
            });
          }
        }
      }
    }

    return graph;
  }

  generateFieldCode(fieldDef, indent = "    ") {
    if (fieldDef.type === "mongoose.Schema.Types.ObjectId") {
      let code = `{ type: mongoose.Schema.Types.ObjectId`;
      if (fieldDef.ref) {
        code += `, ref: "${fieldDef.ref}"`;
      }
      if (fieldDef.required) {
        code += `, required: true`;
      }
      code += ` }`;
      return code;
    }

    if (fieldDef.type === "ArrayOfObjects") {
      let code = `[\n`;
      code += `${indent}  {\n`;
      for (const [subKey, subDef] of Object.entries(fieldDef.subSchema)) {
        code += `${indent}    ${subKey}: ${this.generateFieldCode(subDef, indent + "    ")},\n`;
      }
      code += `${indent}  },\n`;
      code += `${indent}]`;
      return code;
    }

    if (fieldDef.type === "ArrayOfObjectId") {
      if (fieldDef.ref) {
        return `[{ type: mongoose.Schema.Types.ObjectId, ref: "${fieldDef.ref}" }]`;
      }
      return `[{ type: mongoose.Schema.Types.ObjectId }]`;
    }

    if (fieldDef.type === "ArrayOf") {
      if (fieldDef.enumValues) {
        return `[{ type: ${fieldDef.itemType}, enum: ${JSON.stringify(fieldDef.enumValues)} }]`;
      }
      return `[{ type: ${fieldDef.itemType} }]`;
    }

    if (fieldDef.type === "NestedObject") {
      let code = `{\n`;
      for (const [subKey, subDef] of Object.entries(fieldDef.subSchema)) {
        code += `${indent}  ${subKey}: ${this.generateFieldCode(subDef, indent + "  ")},\n`;
      }
      code += `${indent}}`;
      return code;
    }

    let code = `{ type: ${fieldDef.type}`;
    if (fieldDef.required) {
      code += `, required: true`;
    }
    code += ` }`;
    return code;
  }

  generateSchemaCode(collectionName) {
    const coll = this.collections[collectionName];
    if (!coll || coll.data.length === 0) return null;

    const modelName = this.toModelName(collectionName);
    const schemaVarName = collectionName.replace(/s$/, "") + "Schema";
    const fields = this.mergeAnalysis(coll.data, collectionName);

    const graph = this.getSchemaGraph();
    const nodeInfo = graph[collectionName];

    let code = `const mongoose = require("mongoose");\n`;
    code += `const Schema = mongoose.Schema;\n\n`;
    code += `const ${schemaVarName} = new Schema(\n`;
    code += `  {\n`;

    for (const [key, fieldDef] of Object.entries(fields)) {
      code += `    ${key}: ${this.generateFieldCode(fieldDef, "    ")},\n`;
    }

    code += `  },\n`;

    if (nodeInfo && nodeInfo.reverseRefs && nodeInfo.reverseRefs.length > 0) {
      code += `  {\n`;
      code += `    timestamps: true,\n`;
      code += `    toJSON: { virtuals: true },\n`;
      code += `    toObject: { virtuals: true },\n`;
      code += `  }\n`;
    } else {
      code += `  { timestamps: true }\n`;
    }
    code += `);\n\n`;

    if (nodeInfo && nodeInfo.reverseRefs && nodeInfo.reverseRefs.length > 0) {
      const virtualNames = new Set();
      for (const rev of nodeInfo.reverseRefs) {
        // Same child linked twice (e.g. author and comments.author): keep the first one only.
        if (!fields[rev.childCollection] && !virtualNames.has(rev.childCollection)) {
          virtualNames.add(rev.childCollection);
          code += `// Virtual populate child collection: ${rev.childModel}\n`;
          code += `${schemaVarName}.virtual("${rev.childCollection}", {\n`;
          code += `  ref: "${rev.childModel}",\n`;
          code += `  localField: "_id",\n`;
          code += `  foreignField: "${rev.foreignKey}",\n`;
          code += `});\n\n`;
        }
      }
    }

    code += `const ${modelName} = mongoose.model("${modelName}", ${schemaVarName});\n\n`;
    code += `module.exports = ${modelName};\n`;

    return { code, modelName, fileName: `${collectionName}.js` };
  }

  generateIndexCode() {
    const collNames = Object.keys(this.collections);
    if (collNames.length === 0) return null;

    let code = `const mongoose = require("mongoose");\n\n`;

    for (const collName of collNames) {
      const modelName = this.toModelName(collName);
      code += `const ${modelName} = require("./${collName}");\n`;
    }

    code += `\nconst db = {};\n\n`;

    for (const collName of collNames) {
      const modelName = this.toModelName(collName);
      code += `db.${modelName} = ${modelName};\n`;
    }

    code += `\nmodule.exports = db;\n`;

    return {
      code,
      fileName: "index.js",
      modelName: "index",
    };
  }

  convertAll() {
    const results = [];
    for (const collName of Object.keys(this.collections)) {
      const result = this.generateSchemaCode(collName);
      if (result) {
        results.push(result);
      }
    }
    return results;
  }

  reset() {
    this.collections = {};
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = JsonToSchemaConverter;
}
