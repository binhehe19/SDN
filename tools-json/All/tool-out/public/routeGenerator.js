/**
 * Express Route Generator
 * Sinh Express API routes từ schema đã phân tích + JSON response mẫu
 * Hỗ trợ tự động populate quan hệ trực tiếp và quan hệ con (reverseRefs/schema graph)
 */

class ExpressRouteGenerator {
  constructor(converter) {
    // converter là instance của JsonToSchemaConverter đã registerCollection
    this.converter = converter;
  }

  /**
   * Phân tích JSON response mẫu và Schema Graph để tìm các trường cần populate
   */
  analyzePopulates(sampleResponse, schemaFields, collectionName) {
    const populates = [];
    const graph = this.converter.getSchemaGraph();
    const nodeInfo = graph[collectionName];

    const sample = Array.isArray(sampleResponse)
      ? sampleResponse[0]
      : sampleResponse;

    if (sample && typeof sample === "object") {
      // 1. Phân tích dựa trên JSON response mẫu được cung cấp
      for (const [key, value] of Object.entries(sample)) {
        if (["_id", "__v", "createdAt", "updatedAt"].includes(key)) continue;

        const fieldDef = schemaFields[key];

        if (fieldDef) {
          // Trường hợp 1.1: Direct ObjectId ref
          if (
            fieldDef.type === "mongoose.Schema.Types.ObjectId" &&
            fieldDef.ref &&
            typeof value === "object" &&
            value !== null &&
            !value.$oid
          ) {
            const selectFields = Object.keys(value)
              .filter((k) => !["_id", "__v", "createdAt", "updatedAt"].includes(k))
              .join(" ");
            populates.push({
              path: key,
              select: selectFields || null,
              ref: fieldDef.ref,
            });
          }

          // Trường hợp 1.2: Embedded Array of Objects với ObjectId ref
          if (fieldDef.type === "ArrayOfObjects" && fieldDef.subSchema) {
            if (Array.isArray(value) && value.length > 0) {
              const firstItem = value[0];
              for (const [subKey, subValue] of Object.entries(firstItem)) {
                const subFieldDef = fieldDef.subSchema[subKey];
                if (
                  subFieldDef &&
                  subFieldDef.type === "mongoose.Schema.Types.ObjectId" &&
                  subFieldDef.ref &&
                  typeof subValue === "object" &&
                  subValue !== null &&
                  !subValue.$oid
                ) {
                  const subSelectFields = Object.keys(subValue)
                    .filter((k) => !["_id", "__v", "createdAt", "updatedAt"].includes(k))
                    .join(" ");
                  populates.push({
                    path: `${key}.${subKey}`,
                    select: subSelectFields || null,
                    ref: subFieldDef.ref,
                  });
                }
              }
            }
          }

          // Trường hợp 1.3: ArrayOfObjectId ref
          if (
            fieldDef.type === "ArrayOfObjectId" &&
            fieldDef.ref &&
            Array.isArray(value) &&
            value.length > 0 &&
            typeof value[0] === "object" &&
            !value[0].$oid
          ) {
            const selectFields = Object.keys(value[0])
              .filter((k) => !["_id", "__v", "createdAt", "updatedAt"].includes(k))
              .join(" ");
            populates.push({
              path: key,
              select: selectFields || null,
              ref: fieldDef.ref,
            });
          }
        } else {
          // Key không có trong schemaFields -> Kiểm tra nếu là collection con trong Schema Graph (Reverse Ref)
          if (nodeInfo && nodeInfo.reverseRefs) {
            const revMatch = nodeInfo.reverseRefs.find(
              (r) => r.childCollection === key
            );
            if (revMatch && Array.isArray(value) && value.length > 0) {
              const childSample = value[0];
              const nestedPopulates = [];
              for (const childRef of revMatch.childOtherRefs) {
                const childVal = childSample[childRef.field];
                if (
                  childVal &&
                  typeof childVal === "object" &&
                  !childVal.$oid
                ) {
                  const selectFields = Object.keys(childVal)
                    .filter((k) => !["_id", "__v", "createdAt", "updatedAt"].includes(k))
                    .join(" ");
                  nestedPopulates.push({
                    path: childRef.field,
                    select: selectFields || null,
                    ref: childRef.refModel,
                  });
                }
              }

              populates.push({
                path: key,
                isReverse: true,
                childModel: revMatch.childModel,
                nested: nestedPopulates,
              });
            }
          }
        }
      }
    }

    // 2. Nếu chưa có populate từ sample response, tự suy từ Schema Graph
    if (populates.length === 0 && nodeInfo) {
      // 2.1 Direct refs
      for (const [field, refInfo] of Object.entries(nodeInfo.directRefs)) {
        const targetNode = Object.values(graph).find(
          (n) => n.modelName === refInfo.refModel
        );
        if (targetNode && Object.keys(targetNode.directRefs).length > 0) {
          const nestedPopulates = Object.entries(targetNode.directRefs).map(
            ([tField, tRef]) => ({
              path: tField,
              select: null,
              ref: tRef.refModel,
            })
          );
          populates.push({
            path: field,
            ref: refInfo.refModel,
            nested: nestedPopulates,
          });
        } else {
          populates.push({
            path: field,
            ref: refInfo.refModel,
          });
        }
      }

      // 2.2 Reverse child refs (vd: Movie -> Showtimes -> Room)
      for (const rev of nodeInfo.reverseRefs) {
        if (!schemaFields[rev.childCollection]) {
          const nestedPopulates = rev.childOtherRefs.map((other) => ({
            path: other.field,
            ref: other.refModel,
          }));
          populates.push({
            path: rev.childCollection,
            isReverse: true,
            childModel: rev.childModel,
            nested: nestedPopulates,
          });
        }
      }
    }

    return populates;
  }

  /**
   * Tạo req.body mẫu cho POST/PUT từ schema fields
   */
  generateReqBody(schemaFields, collectionName) {
    const body = {};
    for (const [key, fieldDef] of Object.entries(schemaFields)) {
      if (["_id", "__v", "createdAt", "updatedAt"].includes(key)) continue;

      if (fieldDef.type === "mongoose.Schema.Types.ObjectId") {
        body[key] = "ObjectId string";
      } else if (fieldDef.type === "String") {
        body[key] = "string value";
      } else if (fieldDef.type === "Number") {
        body[key] = 0;
      } else if (fieldDef.type === "Boolean") {
        body[key] = true;
      } else if (fieldDef.type === "Date") {
        body[key] = "2025-01-01T00:00:00.000Z";
      } else if (fieldDef.type === "ArrayOfObjects" && fieldDef.subSchema) {
        const subBody = {};
        for (const [subKey, subDef] of Object.entries(fieldDef.subSchema)) {
          if (subDef.type === "mongoose.Schema.Types.ObjectId") {
            subBody[subKey] = "ObjectId string";
          } else if (subDef.type === "String") {
            subBody[subKey] = "string value";
          } else if (subDef.type === "Number") {
            subBody[subKey] = 0;
          } else if (subDef.type === "Boolean") {
            subBody[subKey] = true;
          } else {
            subBody[subKey] = "value";
          }
        }
        body[key] = [subBody];
      } else if (fieldDef.type === "ArrayOfObjectId") {
        body[key] = ["ObjectId string"];
      } else if (fieldDef.type === "ArrayOf") {
        body[key] = ["value"];
      } else {
        body[key] = "value";
      }
    }
    return body;
  }

  /**
   * Sinh code chain `.populate(...)`
   */
  generatePopulateCode(populates) {
    if (!populates || populates.length === 0) return "";

    let code = "";
    for (const pop of populates) {
      if (pop.nested && pop.nested.length > 0) {
        const nestedCodeList = pop.nested.map((n) => {
          if (n.select) {
            return `{ path: "${n.path}", select: "${n.select}" }`;
          }
          return `{ path: "${n.path}" }`;
        });

        const nestedStr =
          nestedCodeList.length === 1
            ? nestedCodeList[0]
            : `[${nestedCodeList.join(", ")}]`;

        if (pop.select) {
          code += `\n      .populate({\n        path: "${pop.path}",\n        select: "${pop.select}",\n        populate: ${nestedStr}\n      })`;
        } else {
          code += `\n      .populate({\n        path: "${pop.path}",\n        populate: ${nestedStr}\n      })`;
        }
      } else if (pop.select) {
        code += `\n      .populate({ path: "${pop.path}", select: "${pop.select}" })`;
      } else {
        code += `\n      .populate("${pop.path}")`;
      }
    }
    return code;
  }

  /**
   * Thu thập tất cả Models liên quan cần require ở file Route
   */
  collectModelsToRequire(collectionName, populates) {
    const mainModel = this.converter.toModelName(collectionName);
    const models = new Map();
    models.set(mainModel, collectionName);

    const graph = this.converter.getSchemaGraph();

    for (const pop of populates) {
      if (pop.ref) {
        const refNode = Object.values(graph).find((n) => n.modelName === pop.ref);
        if (refNode) {
          models.set(pop.ref, refNode.collectionName);
        }
      }
      if (pop.childModel) {
        const childNode = Object.values(graph).find((n) => n.modelName === pop.childModel);
        if (childNode) {
          models.set(pop.childModel, childNode.collectionName);
        }
      }
      if (pop.nested) {
        for (const n of pop.nested) {
          if (n.ref) {
            const nNode = Object.values(graph).find((node) => node.modelName === n.ref);
            if (nNode) {
              models.set(n.ref, nNode.collectionName);
            }
          }
        }
      }
    }

    return Array.from(models.entries()).map(([mName, cName]) => ({
      modelName: mName,
      collectionName: cName,
    }));
  }

  /**
   * Sinh Express route code cho 1 collection
   */
  generateRouteCode(collectionName, sampleResponse = null, customReqBody = null) {
    const coll = this.converter.collections[collectionName];
    if (!coll || coll.data.length === 0) return null;

    const modelName = this.converter.toModelName(collectionName);
    const modelVarName = modelName.charAt(0).toLowerCase() + modelName.slice(1);
    const routePath = collectionName;
    const fields = this.converter.mergeAnalysis(coll.data, collectionName);

    const populates = this.analyzePopulates(sampleResponse, fields, collectionName);
    const populateCode = this.generatePopulateCode(populates);

    const requiredModels = this.collectModelsToRequire(collectionName, populates);

    const defaultReqBody = this.generateReqBody(fields, collectionName);
    const reqBody = customReqBody || defaultReqBody;
    const reqBodyComment = JSON.stringify(reqBody, null, "  ")
      .split("\n")
      .map((line) => `  // ${line}`)
      .join("\n");

    const assignFields = Object.keys(fields);

    let code = "";
    code += `const express = require("express");\n`;
    code += `const router = express.Router();\n`;

    for (const m of requiredModels) {
      code += `const ${m.modelName} = require("../models/${m.collectionName}");\n`;
    }
    code += `\n`;

    // ========== GET ALL ==========
    code += `// GET ALL - Lấy tất cả ${collectionName}\n`;
    code += `router.get("/", async (req, res) => {\n`;
    code += `  try {\n`;
    code += `    const data = await ${modelName}.find()${populateCode};\n`;
    code += `    res.status(200).json(data);\n`;
    code += `  } catch (error) {\n`;
    code += `    res.status(500).json({ message: error.message });\n`;
    code += `  }\n`;
    code += `});\n\n`;

    // ========== GET BY ID ==========
    code += `// GET BY ID - Lấy ${modelVarName} theo ID\n`;
    code += `router.get("/:id", async (req, res) => {\n`;
    code += `  try {\n`;
    code += `    const data = await ${modelName}.findById(req.params.id)${populateCode};\n`;
    code += `    if (!data) {\n`;
    code += `      return res.status(404).json({ message: "${modelName} not found" });\n`;
    code += `    }\n`;
    code += `    res.status(200).json(data);\n`;
    code += `  } catch (error) {\n`;
    code += `    res.status(500).json({ message: error.message });\n`;
    code += `  }\n`;
    code += `});\n\n`;

    // ========== POST ==========
    code += `// POST - Tạo mới ${modelVarName}\n`;
    code += `// req.body mẫu:\n`;
    code += `${reqBodyComment}\n`;
    code += `router.post("/", async (req, res) => {\n`;
    code += `  try {\n`;
    code += `    const new${modelName} = new ${modelName}({\n`;
    for (const field of assignFields) {
      code += `      ${field}: req.body.${field},\n`;
    }
    code += `    });\n`;
    code += `    const saved = await new${modelName}.save();\n`;
    code += `    res.status(201).json(saved);\n`;
    code += `  } catch (error) {\n`;
    code += `    res.status(400).json({ message: error.message });\n`;
    code += `  }\n`;
    code += `});\n\n`;

    // ========== PUT ==========
    code += `// PUT - Cập nhật ${modelVarName} theo ID\n`;
    code += `// req.body mẫu:\n`;
    code += `${reqBodyComment}\n`;
    code += `router.put("/:id", async (req, res) => {\n`;
    code += `  try {\n`;
    code += `    const updated = await ${modelName}.findByIdAndUpdate(\n`;
    code += `      req.params.id,\n`;
    code += `      {\n`;
    for (const field of assignFields) {
      code += `        ${field}: req.body.${field},\n`;
    }
    code += `      },\n`;
    code += `      { new: true }\n`;
    code += `    );\n`;
    code += `    if (!updated) {\n`;
    code += `      return res.status(404).json({ message: "${modelName} not found" });\n`;
    code += `    }\n`;
    code += `    res.status(200).json(updated);\n`;
    code += `  } catch (error) {\n`;
    code += `    res.status(400).json({ message: error.message });\n`;
    code += `  }\n`;
    code += `});\n\n`;

    // ========== DELETE ==========
    code += `// DELETE - Xóa ${modelVarName} theo ID\n`;
    code += `router.delete("/:id", async (req, res) => {\n`;
    code += `  try {\n`;
    code += `    const deleted = await ${modelName}.findByIdAndDelete(req.params.id);\n`;
    code += `    if (!deleted) {\n`;
    code += `      return res.status(404).json({ message: "${modelName} not found" });\n`;
    code += `    }\n`;
    code += `    res.status(200).json({ message: "${modelName} deleted successfully" });\n`;
    code += `  } catch (error) {\n`;
    code += `    res.status(500).json({ message: error.message });\n`;
    code += `  }\n`;
    code += `});\n\n`;

    code += `module.exports = router;\n`;

    return {
      code,
      fileName: `${collectionName}Route.js`,
      routeName: routePath,
      modelName,
    };
  }

  /**
   * Sinh app.js (server entry point) code
   */
  generateServerCode(routeResults) {
    let code = `const express = require("express");\n`;
    code += `const mongoose = require("mongoose");\n`;
    code += `const app = express();\n\n`;
    code += `// Middleware\n`;
    code += `app.use(express.json());\n`;
    code += `app.use(express.urlencoded({ extended: true }));\n\n`;
    code += `// Connect MongoDB\n`;
    code += `mongoose\n`;
    code += `  .connect("mongodb://localhost:27017/your_database_name")\n`;
    code += `  .then(() => console.log("Connected to MongoDB"))\n`;
    code += `  .catch((err) => console.error("MongoDB connection error:", err));\n\n`;
    code += `// Routes\n`;

    for (const r of routeResults) {
      code += `const ${r.routeName}Route = require("./routes/${r.fileName.replace(".js", "")}");\n`;
    }
    code += `\n`;
    for (const r of routeResults) {
      code += `app.use("/${r.routeName}", ${r.routeName}Route);\n`;
    }

    code += `\n// Start server\n`;
    code += `const PORT = process.env.PORT || 9999;\n`;
    code += `app.listen(PORT, () => {\n`;
    code += `  console.log(\`Server running on http://localhost:\${PORT}\`);\n`;
    code += `});\n`;

    return { code, fileName: "server.js" };
  }

  generateAll(sampleResponses = {}, customReqBodies = {}) {
    const results = [];
    for (const collName of Object.keys(this.converter.collections)) {
      const result = this.generateRouteCode(
        collName,
        sampleResponses[collName] || null,
        customReqBodies[collName] || null
      );
      if (result) {
        results.push(result);
      }
    }

    const serverCode = this.generateServerCode(results);
    return { routes: results, server: serverCode };
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = ExpressRouteGenerator;
}
