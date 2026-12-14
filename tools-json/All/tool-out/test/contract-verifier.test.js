const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildRequirementContract,
  validateControllerSolution,
  semanticReviewWarnings,
  routePathForEndpoint,
  deterministicQuestionSpec,
  analyzeExam,
  normalizeAggregationObjectIds,
  attachAccessKeyMiddleware,
} = require("../server");
const { buildSchemaGraph, generateDeterministicSolution } = require("../sdn-generator");

const question = {
  id: 1,
  method: "GET",
  url: "/api/classes/:classId/students?status=enrolled",
  input: { params: { classId: "ObjectId" }, query: { status: "string" } },
  output: { successStatus: 200, shape: "array", fields: ["id", "studentCode", "fullName", "email"] },
  validations: [],
  errors: [],
  rawQuestion: `Question 1 (1.5 points): Retrieve Students by Class
Business Rules
- Validate classId as a valid ObjectId. Return 400 if invalid.
- Return 404 if class is not found.
- Only accept valid status values: enrolled or dropped. Return 400 if missing or invalid.
- Output fields: id (renamed from _id), studentCode, fullName, email.
Expected Response
400 { "error": "Invalid classId: 65bb00000000000000000000" }
404 { "error": "Class with id = 65bb00000000000000000099 not found" }
400 { "error": "Invalid status: active" }`,
};

test("builds a contract and route path from the literal endpoint", () => {
  const contract = buildRequirementContract(question);
  assert.equal(contract.routePath, "/classes/:classId/students");
  assert.deepEqual(contract.params, ["classId"]);
  assert.deepEqual(contract.query, ["status"]);
  assert.deepEqual(contract.success.fields, ["id", "studentCode", "fullName", "email"]);
  assert.deepEqual(contract.requiredQuery, ["status"]);
  assert.deepEqual(contract.allowedValues.status, ["enrolled", "dropped"]);
  assert.equal(routePathForEndpoint(question.url), "/classes/:classId/students");
});

test("analyzes a structured exam question without an Ollama call", async () => {
  const block = { questionNum: 1, rawText: question.rawQuestion.replace("Business Rules", "Endpoint:\nGET /api/classes/:classId/students?status=enrolled\nBusiness Rules") };
  const parsed = deterministicQuestionSpec(block);
  assert.equal(parsed.deterministic, true);
  assert.deepEqual(parsed.input.params, { classId: "ObjectId" });
  assert.deepEqual(parsed.input.query, { status: "string" });
  assert.deepEqual(parsed.output.fields, ["id", "studentCode", "fullName", "email"]);
  const exam = await analyzeExam(block.rawText, {});
  assert.equal(exam.questions[0].deterministic, true);
});

test("generates the embedded-reference controller from contract and JSON without AI", () => {
  const samples = {
    classes: [{ _id: "65bb00000000000000000001", enrollments: [{ studentId: "65dd00000000000000000001", status: "enrolled" }] }],
    students: [{ _id: "65dd00000000000000000001", studentCode: "SE001", fullName: "Nguyen Van A", email: "a@example.com" }],
  };
  const contract = buildRequirementContract(question);
  const graph = buildSchemaGraph(samples);
  assert.deepEqual(graph.collections.classes.arrays.enrollments.fields, ["studentId", "status"]);
  assert.deepEqual(graph.collections.classes.references, [
    { path: "enrollments.studentId", targetModel: "Student" },
  ]);
  const solution = generateDeterministicSolution(question, contract, samples);
  assert.ok(solution);
  assert.match(solution.controllerCode, /populate\("enrollments\.studentId", "studentCode fullName email"\)/);
  assert.match(solution.controllerCode, /!status \|\| !\["enrolled", "dropped"\]\.includes\(status\)/);
  assert.match(solution.controllerCode, /Invalid status: \$\{status\}/);
  assert.doesNotMatch(solution.controllerCode, /enrollment\.student\b/);
  assert.deepEqual(validateControllerSolution(question, solution, samples), []);
});

test("generates separate controller and route templates for basic CRUD", () => {
  const samples = { subjects: [{ _id: "65aa00000000000000000001", code: "SDN302", name: "Server-side Development" }] };
  const cases = [
    ["POST", "/api/subjects", /new db\.Subject\(req\.body\)/, /ApiRouter\.post/],
    ["PUT", "/api/subjects/:subjectId", /findByIdAndUpdate/, /ApiRouter\.put/],
    ["DELETE", "/api/subjects/:subjectId", /findByIdAndDelete/, /ApiRouter\.delete/],
  ];
  for (const [method, url, controllerPattern, routePattern] of cases) {
    const q = { id: 2, method, url, rawQuestion: `${method} ${url}`, input: {}, output: { successStatus: method === "POST" ? 201 : 200 } };
    const contract = buildRequirementContract(q);
    const solution = generateDeterministicSolution(q, contract, samples);
    assert.ok(solution);
    assert.match(solution.controllerCode, controllerPattern);
    assert.match(solution.routeCode, routePattern);
    assert.doesNotMatch(solution.routeCode, /\/api\//);
    assert.match(solution.controllerCode, /catch \(error\)[\s\S]*next\(error\)/);
  }
});

test("accepts object-shaped input.query without crashing", () => {
  const controllerCode = `const mongoose = require("mongoose");
const db = require("../models");
module.exports = { getStudentsByClass: async (req, res, next) => { try {
const { classId } = req.params; const { status } = req.query;
if (!mongoose.Types.ObjectId.isValid(classId)) return res.status(400).json({ error: \`Invalid classId: \${classId}\` });
const data = await db.Class.findById(classId).populate("enrollments.studentId", "studentCode fullName email").lean();
if (!data) return res.status(404).json({ error: \`Class with id = \${classId} not found\` });
if (!status || !["enrolled", "dropped"].includes(status)) return res.status(400).json({ error: \`Invalid status: \${status}\` });
const students = data.enrollments.filter(e => e.status === status && e.studentId).map(({ studentId }) => ({ id: studentId._id.toString(), studentCode: studentId.studentCode, fullName: studentId.fullName, email: studentId.email }));
return res.status(200).json(students);
} catch (error) { next(error); } } };`;
  const routeCode = `const classController = require("../controllers/class.controller");
ApiRouter.get("/classes/:classId/students", classController.getStudentsByClass);`;
  const issues = validateControllerSolution(question, { controllerCode, routeCode }, { classes: [], students: [] });
  assert.deepEqual(issues, []);
});

test("marks risky response construction for review", () => {
  const contract = buildRequirementContract(question);
  const warnings = semanticReviewWarnings(question, {
    controllerCode: `const result = rows.map(row => ({ id: row._id, studentCode: null, fullName: null, email: null })); Object.assign(result[0], detail);`,
  }, contract);
  assert.ok(warnings.some(warning => warning.includes("Object.assign")));
  assert.ok(warnings.some(warning => warning.includes("null placeholders")));
  assert.ok(warnings.some(warning => warning.includes("renamed id")));
});

test("rejects missing required status and an unresolved invalid enrollment.student path", () => {
  const controllerCode = `const mongoose = require("mongoose");
const db = require("../models");
module.exports = { getStudents: async (req, res, next) => { try {
const { classId } = req.params; const { status } = req.query;
if (!mongoose.Types.ObjectId.isValid(classId)) return res.status(400).json({ error: \`Invalid classId: \${classId}\` });
const classDoc = await db.Class.findById(classId);
if (!classDoc) return res.status(404).json({ error: \`Class with id = \${classId} not found\` });
if (status && !["enrolled", "dropped"].includes(status)) return res.status(400).json({ error: \`Invalid status: \${status}\` });
const students = classDoc.enrollments.filter(enrollment => enrollment.status === status).map(enrollment => ({ id: enrollment.studentId.toString(), studentCode: enrollment.student.studentCode, fullName: enrollment.student.fullName, email: enrollment.student.email }));
return res.status(200).json(students);
} catch (error) { next(error); } } };`;
  const routeCode = `const classController = require("../controllers/class.controller");
ApiRouter.get("/classes/:classId/students", classController.getStudents);`;
  const samples = {
    classes: [{ enrollments: [{ studentId: "65dd00000000000000000001", status: "enrolled" }] }],
    students: [{ _id: "65dd00000000000000000001", studentCode: "SE001", fullName: "Nguyen Van A", email: "a@example.com" }],
  };
  const issues = validateControllerSolution(question, { controllerCode, routeCode }, samples);
  assert.ok(issues.some(issue => issue.includes("required-value validation for query status")));
  assert.ok(issues.some(issue => issue.includes("Unknown nested field enrollments.student")));
  assert.ok(issues.some(issue => issue.includes("Student details must be resolved")));
});

test("rejects string ids and ObjectId calls that break aggregation matching", () => {
  const attendanceQuestion = {
    id: 2,
    method: "GET",
    url: "/api/classes/:classId/attendance-summary",
    input: { params: { classId: "ObjectId" } },
    output: { successStatus: 200, fields: [] },
    validations: [{ field: "classId", type: "ObjectId" }],
    errors: [],
    rawQuestion: "Validate classId as ObjectId. Return 404 if class is not found.",
  };
  const badController = `const mongoose = require("mongoose");
const db = require("../models");
module.exports = { summary: async (req, res, next) => { try {
const { classId } = req.params;
if (!mongoose.Types.ObjectId.isValid(classId)) return res.status(400).json({ error: "invalid" });
const classDoc = await db.Class.findById(classId); if (!classDoc) return res.status(404).json({ error: "not found" });
const studentIds = classDoc.enrollments.map(e => e.studentId.toString());
const rows = await db.Attendance.aggregate([{ $match: { classId: mongoose.Types.ObjectId(classId), studentId: { $in: studentIds } } }]);
return res.status(200).json(rows);
} catch (error) { next(error); } } };`;
  const routeCode = `const classController = require("../controllers/class.controller"); ApiRouter.get("/classes/:classId/attendance-summary", classController.summary);`;
  const issues = validateControllerSolution(attendanceQuestion, { controllerCode: badController, routeCode }, { classes: [], attendances: [] });
  assert.ok(issues.some(issue => issue.includes("must use new")));
  assert.ok(issues.some(issue => issue.includes("converted to strings")));
});

test("requires attendance summaries to retain enrolled students with zero records", () => {
  const q = {
    id: 2,
    method: "GET",
    url: "/api/classes/:classId/attendance-summary",
    input: { params: { classId: "ObjectId" } },
    output: { successStatus: 200, fields: [] },
    validations: [], errors: [],
    rawQuestion: "For each student enrolled in the class, calculate attendance statistics. Return 404 if class is not found.",
  };
  const controllerCode = `const mongoose = require("mongoose"); const db = require("../models");
module.exports = { summary: async (req,res,next) => { try { const { classId } = req.params;
const classDoc = await db.Class.findById(classId); if (!classDoc) return res.status(404).json({error:"not found"});
const attendanceSummary = await db.Attendance.aggregate([]);
const result = attendanceSummary.map(summary => summary); return res.status(200).json(result);
} catch (error) { next(error); } } };`;
  const routeCode = `const c = require("../controllers/class.controller"); ApiRouter.get("/classes/:classId/attendance-summary", c.summary);`;
  const issues = validateControllerSolution(q, { controllerCode, routeCode }, { classes: [], attendances: [] });
  assert.ok(issues.some(issue => issue.includes("RESULT_ALL_ENROLLED")));
});

test("checks optional references, source ordering and total-record semantics", () => {
  const q = {
    id: 2, method: "GET", url: "/api/classes/:classId/attendance-summary",
    input: {}, output: {}, validations: [], errors: [],
    rawQuestion: "For each student enrolled in the class, totalSessions is the total number of attendance sessions recorded.",
  };
  const controllerCode = `const mongoose = require("mongoose"); const db = require("../models");
module.exports = { summary: async (req,res,next) => { try {
const classDoc = await db.Class.findById(req.params.classId); if (!classDoc) return res.status(404).json({error:"not found"});
const enrolledStudentIds = classDoc.enrollments.map(e => e.studentId.toString());
const studentDocs = await db.Student.find({_id: {$in: enrolledStudentIds}});
const result = studentDocs.map(student => { const present = 1; const absent = 1; const totalSessions = present + absent; return student; });
return res.status(200).json(result); } catch (error) { next(error); } } };`;
  const routeCode = `const c = require("../controllers/class.controller"); ApiRouter.get("/classes/:classId/attendance-summary", c.summary);`;
  const issues = validateControllerSolution(q, { controllerCode, routeCode }, { classes: [], students: [] });
  assert.ok(issues.some(issue => issue.includes("RESULT_ORDER")));
  assert.ok(issues.some(issue => issue.includes("studentId before mapping")));
  assert.ok(issues.some(issue => issue.includes("count all attendance records")));
});

test("tracks aggregate and related-find result variables regardless of their names", () => {
  const q = {
    id: 2, method: "GET", url: "/api/classes/:classId/attendance-summary",
    input: {}, output: {}, validations: [], errors: [],
    rawQuestion: "Return attendance summary for each student enrolled in the class.",
  };
  const controllerCode = `const mongoose = require("mongoose"); const db = require("../models");
module.exports = { run: async (req,res,next) => { try {
const classDoc = await db.Class.findById(req.params.classId); if (!classDoc) return res.status(404).json({error:"not found"});
const memberIds = classDoc.enrollments.filter(e => e.status === "enrolled").map(e => e.studentId);
const attendanceStats = await db.Attendance.aggregate([]);
const studentData = await db.Student.find({_id: {$in: memberIds}});
const studentMap = studentData.reduce((m,s) => { m[s._id] = s; return m; }, {});
const result = attendanceStats.map(stat => { const student = studentMap[stat._id]; return { fullName: student.fullName }; });
return res.status(200).json(result); } catch (error) { next(error); } } };`;
  const routeCode = `const c = require("../controllers/class.controller"); ApiRouter.get("/classes/:classId/attendance-summary", c.run);`;
  const issues = validateControllerSolution(q, { controllerCode, routeCode }, { classes: [], students: [], attendances: [] });
  assert.ok(issues.some(issue => issue.includes("RESULT_ALL_ENROLLED")));
  assert.ok(issues.some(issue => issue.includes("lookup value student")));
  assert.ok(issues.some(issue => issue.includes("studentId before mapping")));
});

test("locally guards an optional studentId without another AI call", () => {
  const source = `const ids = classDoc.enrollments
    .filter(enrollment => enrollment.status === "enrolled")
    .map(enrollment => enrollment.studentId);`;
  const repaired = normalizeAggregationObjectIds(source);
  assert.match(repaired, /enrollment\.status === "enrolled" && enrollment\.studentId/);
});

test("does not confuse aggregate row._id with an enrollments field", () => {
  const q = {
    id: 2, method: "GET", url: "/api/classes/:classId/attendance-summary",
    input: {}, output: {}, validations: [], errors: [], rawQuestion: "attendance summary",
  };
  const controllerCode = `const mongoose = require("mongoose"); const db = require("../models");
module.exports = { run: async (req,res,next) => { try {
const classDoc = await db.Class.findById(req.params.classId);
const studentIds = classDoc.enrollments.filter(enrollment => enrollment.status === "enrolled" && enrollment.studentId).map(enrollment => enrollment.studentId);
const rows = await db.Attendance.aggregate([]);
const map = rows.reduce((acc, row) => { acc[row._id.toString()] = row; return acc; }, {});
return res.status(200).json(map); } catch (error) { next(error); } } };`;
  const routeCode = `const c = require("../controllers/class.controller"); ApiRouter.get("/classes/:classId/attendance-summary", c.run);`;
  const issues = validateControllerSolution(q, { controllerCode, routeCode }, {
    classes: [{ enrollments: [{ studentId: "65dd00000000000000000001", status: "enrolled" }] }],
    attendances: [{ studentId: "65dd00000000000000000001", status: "PRESENT" }],
  });
  assert.ok(!issues.some(issue => issue.includes("enrollments._id")));
});

test("normalizes strict ObjectId comparisons and requires a find-result guard", () => {
  const source = `const student = students.find(s => s._id.toString() === studentId); return student.studentCode;`;
  const repaired = normalizeAggregationObjectIds(source);
  assert.match(repaired, /s\._id\.toString\(\) === studentId\.toString\(\)/);

  const q = { id: 3, method: "GET", url: "/api/students", input: {}, output: {}, validations: [], errors: [], rawQuestion: "list" };
  const controllerCode = `const mongoose = require("mongoose"); const db = require("../models"); module.exports = { run: async (req,res,next) => { try { ${source} } catch (error) { next(error); } } };`;
  const routeCode = `const c = require("../controllers/student.controller"); ApiRouter.get("/students", c.run);`;
  const issues = validateControllerSolution(q, { controllerCode, routeCode }, { students: [] });
  assert.ok(issues.some(issue => issue.includes("Strict ID comparison")));
  assert.ok(issues.some(issue => issue.includes("find() result student")));
});

test("detects and locally repairs query methods called after awaiting Model.find", () => {
  const source = `const attendances = await db.Attendance.find({ studentId });

  // Populate related data
  const populatedAttendances = await attendances
    .populate({ path: "classId", populate: { path: "subjectId" } })
    .sort({ date: -1 });`;
  const repaired = normalizeAggregationObjectIds(source);
  assert.doesNotMatch(repaired, /await\s+attendances\.populate/);
  assert.match(repaired, /await db\.Attendance\.find\(\{ studentId \}\)[\s\S]*\.populate\([\s\S]*\.sort\(\{ date: -1 \}\)/);

  const q = { id: 3, method: "GET", url: "/api/students/:studentId/attendances", input: {}, output: {}, validations: [], errors: [], rawQuestion: "history" };
  const controllerCode = `const mongoose = require("mongoose"); const db = require("../models"); module.exports = { run: async (req,res,next) => { try { ${source}; return res.status(200).json(populatedAttendances); } catch (error) { next(error); } } };`;
  const routeCode = `const c = require("../controllers/student.controller"); ApiRouter.get("/students/:studentId/attendances", c.run);`;
  const issues = validateControllerSolution(q, { controllerCode, routeCode }, { attendances: [], students: [] });
  assert.ok(issues.some(issue => issue.includes("after awaiting Model.find")));
});

test("accepts dynamic fixture error text and a truthy find-result guard", () => {
  const q = {
    id: 4, method: "POST", url: "/api/classes/:classId/attendances",
    input: { body: { records: "array" } }, output: {}, validations: [], errors: [],
    rawQuestion: `Expected Response 400 { "error": "Missing attendance for student SE003 (Nguyen Van C)" }`,
  };
  const controllerCode = `const mongoose = require("mongoose"); const db = require("../models");
module.exports = { run: async (req,res,next) => { try { const records = req.body.records;
const missingStudent = records.find(record => !record.studentId);
if (missingStudent) return res.status(400).json({ error: \`Missing attendance for student \${missingStudent.studentCode} (\${missingStudent.fullName})\` });
return res.status(201).json({}); } catch (error) { next(error); } } };`;
  const routeCode = `const c = require("../controllers/class.controller"); ApiRouter.post("/classes/:classId/attendances", c.run);`;
  const issues = validateControllerSolution(q, { controllerCode, routeCode }, { classes: [] });
  assert.ok(!issues.some(issue => issue.includes("Missing exact error message")));
  assert.ok(!issues.some(issue => issue.includes("Error logic must link")));
  assert.ok(!issues.some(issue => issue.includes("find() result missingStudent")));
});

test("rejects fake insertMany upsert, incorrect updatedCount and raw ObjectId membership", () => {
  const q = {
    id: 4, method: "POST", url: "/api/classes/:classId/attendances",
    input: { body: { date: "date", records: "array" } }, output: {}, validations: [], errors: [],
    rawQuestion: "If records already exist, overwrite them with upsert behavior. Return updatedCount number of records overwritten.",
  };
  const controllerCode = `const mongoose = require("mongoose"); const db = require("../models");
module.exports = { run: async (req,res,next) => { try { const {date,records}=req.body;
const classDoc = await db.Class.findById(req.params.classId);
const enrolledIds = classDoc.enrollments.map(e => e.studentId);
const recordIds = records.map(r => r.studentId);
const missing = enrolledIds.filter(id => !recordIds.includes(id));
const saved = await db.Attendance.insertMany(records, { upsert: true });
const updatedCount = saved.length; return res.status(201).json({updatedCount});
} catch (error) { next(error); } } };`;
  const routeCode = `const c = require("../controllers/class.controller"); ApiRouter.post("/classes/:classId/attendances", c.run);`;
  const issues = validateControllerSolution(q, { controllerCode, routeCode }, { classes: [], attendances: [] });
  assert.ok(issues.some(issue => issue.includes("BULK_UPSERT_API")));
  assert.ok(issues.some(issue => issue.includes("BULK_UPSERT_REQUIRED")));
  assert.ok(issues.some(issue => issue.includes("UPDATED_COUNT")));
  assert.ok(issues.some(issue => issue.includes("ID_SET_COMPARISON")));
});

test("accepts the core bulkWrite upsert and matched-count pattern", () => {
  const q = {
    id: 4, method: "POST", url: "/api/classes/:classId/attendances",
    input: { body: { records: "array" } }, output: {}, validations: [], errors: [],
    rawQuestion: "Overwrite existing records using upsert and return updatedCount.",
  };
  const controllerCode = `const mongoose = require("mongoose"); const db = require("../models");
module.exports = { run: async (req,res,next) => { try { const {records}=req.body;
const ids = records.map(r => r.studentId.toString()); const idSet = new Set(ids);
const operations = records.map(r => ({updateOne:{filter:{studentId:r.studentId},update:{$set:{status:r.status}},upsert:true}}));
const result = await db.Attendance.bulkWrite(operations); const updatedCount = result.matchedCount ?? result.nMatched ?? 0;
return res.status(201).json({updatedCount}); } catch (error) { next(error); } } };`;
  const routeCode = `const c = require("../controllers/class.controller"); ApiRouter.post("/classes/:classId/attendances", c.run);`;
  const issues = validateControllerSolution(q, { controllerCode, routeCode }, { attendances: [] });
  assert.ok(!issues.some(issue => /BULK_UPSERT|UPDATED_COUNT/.test(issue)));
});

test("does not report ID/guard errors when the compared arrays are normalized", () => {
  const q = { id: 4, method: "POST", url: "/api/classes/:classId/attendances", input: {}, output: {}, validations: [], errors: [], rawQuestion: "bulk records" };
  const controllerCode = `const mongoose = require("mongoose"); const db = require("../models");
module.exports = { run: async (req,res,next) => { try {
const enrolledIds = classDoc.enrollments.filter(e => e.status === "enrolled" && e.studentId).map(e => e.studentId.toString());
const recordIds = records.map(r => r.studentId.toString());
const missing = enrolledIds.filter(id => !recordIds.includes(id));
const operations = records.map(record => ({ updateOne: { filter: { studentId: record.studentId }, update: {$set: record}, upsert: true } }));
return res.status(201).json({missing,operations}); } catch (error) { next(error); } } };`;
  const routeCode = `const c = require("../controllers/class.controller"); ApiRouter.post("/classes/:classId/attendances", c.run);`;
  const issues = validateControllerSolution(q, { controllerCode, routeCode }, { classes: [], attendances: [] });
  assert.ok(!issues.some(issue => issue.includes("ID_SET_COMPARISON")));
  assert.ok(!issues.some(issue => issue.includes("OPTIONAL_REFERENCE_GUARD")));
});

test("attaches reusable access-key admin middleware to protected routes", () => {
  const q = {
    id: 3, method: "POST", url: "/api/showtimes", input: {}, output: {}, validations: [], errors: [],
    rawQuestion: `Admin only. Read access_key from header. Role must be "admin".
403 { "error": "No access key" }
403 { "error": "Invalid or unauthorized access key" }
403 { "error": "Admin access required" }`,
  };
  const solution = attachAccessKeyMiddleware(q, {
    controllerCode: `const mongoose=require("mongoose"); const db=require("../models"); module.exports={run:async(req,res,next)=>{try{return res.status(201).json({});}catch(error){next(error);}}};`,
    routeCode: `const c = require("../controllers/showtime.controller"); ApiRouter.post("/showtimes", c.run);`,
  });
  assert.equal(solution.middlewareFilename, "requireAdminAccessKey.js");
  assert.match(solution.routeCode, /ApiRouter\.post\("\/showtimes", requireAdminAccessKey, c\.run\)/);
  assert.match(solution.middlewareCode, /db\.User\.findOne\(\{ access_key: accessKey \}\)/);
  assert.ok(!validateControllerSolution(q, solution, { users: [] }).some(issue => issue.includes("ACCESS_KEY")));
});

test("checks cinema room, showtime overlap, and revenue contracts", () => {
  const roomQ = { id: 1, method: "GET", url: "/api/rooms", input: {}, output: {}, validations: [], errors: [], rawQuestion: "Sort results by roomName descending. Output totalSeats and vipCount." };
  const baseRoute = `const c=require("../controllers/cinema.controller"); ApiRouter.get("/rooms",c.run);`;
  const badRoom = `const mongoose=require("mongoose"); const db=require("../models"); module.exports={run:async(req,res,next)=>{try{const rooms=await db.Room.find({});return res.json(rooms.map(room=>({totalSeats:0,vipCount:0})));}catch(error){next(error);}}};`;
  const roomIssues = validateControllerSolution(roomQ, { controllerCode: badRoom, routeCode: baseRoute }, { rooms: [] });
  assert.ok(roomIssues.some(issue => issue.includes("ROOM_SORT")));
  assert.ok(roomIssues.some(issue => issue.includes("VIP_COUNT")));
  assert.ok(roomIssues.some(issue => issue.includes("TOTAL_SEATS")));

  const overlapQ = { id: 3, method: "POST", url: "/api/showtimes", input: {}, output: {}, validations: [], errors: [], rawQuestion: "endTime = startTime + movie.duration. Reject overlapping showtime." };
  const overlapIssues = validateControllerSolution(overlapQ, { controllerCode: badRoom, routeCode: `const c=require("../controllers/cinema.controller"); ApiRouter.post("/showtimes",c.run);` }, { rooms: [], movies: [], showtimes: [] });
  assert.ok(overlapIssues.some(issue => issue.includes("END_TIME")));
  assert.ok(overlapIssues.some(issue => issue.includes("OVERLAP")));

  const revenueQ = { id: 4, method: "GET", url: "/api/reports/revenue", input: {}, output: {}, validations: [], errors: [], rawQuestion: "Revenue report for paid tickets" };
  const revenueIssues = validateControllerSolution(revenueQ, { controllerCode: badRoom, routeCode: `const c=require("../controllers/cinema.controller"); ApiRouter.get("/reports/revenue",c.run);` }, { tickets: [], showtimes: [], movies: [] });
  assert.ok(revenueIssues.some(issue => issue.includes("REVENUE_PAID_ONLY")));
  assert.ok(revenueIssues.some(issue => issue.includes("REVENUE_LOOKUPS")));
  assert.ok(revenueIssues.some(issue => issue.includes("REVENUE_GROUP")));
});

test("locally repairs bulk membership IDs and updatedCount", () => {
  const source = `
const enrolledStudentIds = classDoc.enrollments.map(enrollment => enrollment.studentId);
const recordStudentIds = records.map(record => record.studentId);
const missing = enrolledStudentIds.filter(id => !recordStudentIds.includes(id));
const bulkResult = await db.Attendance.bulkWrite(operations);
const updatedCount = operations.length;`;
  const repaired = normalizeAggregationObjectIds(source);
  assert.match(repaired, /enrollment\.studentId\.toString\(\)/);
  assert.match(repaired, /record\.studentId\.toString\(\)/);
  assert.match(repaired, /updatedCount\s*=\s*bulkResult\.matchedCount\s*\?\?\s*bulkResult\.nMatched\s*\?\?\s*0/);
});
