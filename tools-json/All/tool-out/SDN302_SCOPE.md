# SDN302 quick scope for this tool

This checklist is inferred from the supplied FPT exam templates, `MongoModel.md`,
`MongoQuery.md`, and the trial papers. It is not a replacement for the current
official course syllabus.

## Core exam scope

- Express REST: router, controller `(req, res, next)`, middleware, status codes,
  params/query/body, centralized error handling.
- Mongoose models: primitive fields, required/default/enum validation,
  timestamps, embedded documents, arrays, ObjectId references, model index.
- CRUD/query: `find`, `findOne`, `findById`, create/save, update/delete,
  operators, `select`, `lean`, `sort`, `skip`, `limit`, `countDocuments`.
- Relations: simple and nested `populate`, mapping `_id` to `id`, guarding
  missing/optional references.
- Aggregation: `$match`, `$lookup`, `$unwind`, `$group`, `$project`, `$sort`,
  `$addFields`, `$count`, numeric totals/rates.
- Business rules: exact validation order/messages, existence and membership,
  date/range checks, duplicate detection, complete-list submissions, time
  overlap, bulk upsert and accurate inserted/updated counts.
- Security: JWT verification, login/token creation, role authorization, and
  custom header access keys when the paper explicitly requires them.

## Current helper coverage

- Strong local checks: ObjectId and required/enum validation, exact 4xx
  contracts, route mount/path, populate/reference guards, summary rows with zero
  records, ordering, numeric rounding, `bulkWrite` upsert, access-key admin
  middleware, showtime overlap, and multi-collection revenue aggregation.
- Generated automatically from JSON: common Mongoose schemas and model index.
- Still model-dependent: unfamiliar custom business algorithms, transactions,
  complex dynamic aggregation, JWT login/refresh flows, and unusual schema
  validation. These require reviewing the generated controller and running the
  supplied test cases.

## Exam workflow

1. Load every supplied JSON collection before generating code.
2. Paste one complete question at a time, unchanged.
3. Run Pipeline; do not write files while a tab says `FAIL` or `REVIEW`.
4. Use Fix once for the reported issue, then inspect controller, middleware,
   route, and exact response messages.
5. Write to resource and test success plus every stated 4xx/409 case.

