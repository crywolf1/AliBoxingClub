const crypto = require("node:crypto");
const Module = require("node:module");
const path = require("node:path");

// Some shared-host Node launchers do not inherit NODE_PATH from the activated
// shell. Add the configured selector path (and this app's standard nodevenv
// path) to CommonJS lookup before requiring packages.
const nodeModulePaths = [
  ...(process.env.NODE_PATH || "").split(path.delimiter).filter(Boolean),
  path.join(
    process.env.HOME || "/home/zeiasakc",
    "nodevenv",
    "aliboxingclub",
    process.versions.node.split(".")[0],
    "lib",
    "node_modules",
  ),
];
for (const modulePath of nodeModulePaths) {
  if (!Module.globalPaths.includes(modulePath)) Module.globalPaths.unshift(modulePath);
}

const { Pool } = require("pg");

function valueAt(value, path) {
  return String(path).split(".").reduce((current, key) => current == null ? undefined : current[key], value);
}

function jsonEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function compare(left, right) {
  const dateLike = (value) => value instanceof Date ? value.getTime() : typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN;
  const leftDate = dateLike(left);
  const rightDate = dateLike(right);
  if (Number.isFinite(leftDate) && Number.isFinite(rightDate)) return leftDate === rightDate ? 0 : leftDate < rightDate ? -1 : 1;
  if (typeof left === "string" && typeof right === "string") return left.localeCompare(right);
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function matchesValue(actual, expected, exists = actual !== undefined) {
  if (expected instanceof RegExp) return typeof actual === "string" && expected.test(actual);
  if (expected && typeof expected === "object" && !Array.isArray(expected) && !(expected instanceof Date)) {
    return Object.entries(expected).every(([operator, value]) => {
      switch (operator) {
        case "$exists": return Boolean(value) === exists;
        case "$type": return value === "string" ? typeof actual === "string" : value === "number" ? typeof actual === "number" : value === "date" ? actual instanceof Date || (typeof actual === "string" && Number.isFinite(Date.parse(actual))) : false;
        case "$gt": return exists && compare(actual, value) > 0;
        case "$gte": return exists && compare(actual, value) >= 0;
        case "$lt": return exists && compare(actual, value) < 0;
        case "$lte": return exists && compare(actual, value) <= 0;
        case "$ne": return !exists || !matchesValue(actual, value, exists);
        case "$in": return Array.isArray(value) && value.some((entry) => matchesValue(actual, entry, exists));
        case "$nin": return Array.isArray(value) && !value.some((entry) => matchesValue(actual, entry, exists));
        default: return false;
      }
    });
  }
  if (Array.isArray(actual) && !Array.isArray(expected)) return actual.some((entry) => jsonEqual(entry, expected));
  return exists && jsonEqual(actual, expected);
}

function matchesDocument(document, filter = {}) {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === "$or") return Array.isArray(expected) && expected.some((part) => matchesDocument(document, part));
    if (key === "$and") return Array.isArray(expected) && expected.every((part) => matchesDocument(document, part));
    const actual = valueAt(document, key);
    return matchesValue(actual, expected, actual !== undefined);
  });
}

function compileFilter(filter, values = []) {
  const clauses = [];
  const parameter = (value) => {
    values.push(value instanceof Date ? value.toISOString() : value);
    return `$${values.length}`;
  };
  const field = (path) => {
    const pathParameter = parameter(String(path).split("."));
    return { json: `(document #> ${pathParameter}::text[])`, text: `(document #>> ${pathParameter}::text[])` };
  };
  for (const [key, expected] of Object.entries(filter || {})) {
    if (key === "$or" || key === "$and") {
      const parts = (expected || []).map((part) => `(${compileFilter(part, values)})`);
      clauses.push(parts.length ? parts.join(key === "$or" ? " OR " : " AND ") : key === "$or" ? "FALSE" : "TRUE");
      continue;
    }
    const column = field(key);
    if (expected && typeof expected === "object" && !Array.isArray(expected) && !(expected instanceof Date)) {
      for (const [operator, value] of Object.entries(expected)) {
        if (operator === "$exists") clauses.push(`${column.json} IS ${value ? "NOT " : ""}NULL`);
        else if (operator === "$type") clauses.push(`jsonb_typeof(${column.json}) = ${parameter(value === "number" ? "number" : value === "string" ? "string" : "null")}`);
        else if (["$gt", "$gte", "$lt", "$lte"].includes(operator)) {
          const compareText = typeof value === "number" ? `(${column.text})::numeric` : column.text;
          const compareValue = typeof value === "number" ? parameter(value) : parameter(value instanceof Date ? value.toISOString() : String(value));
          clauses.push(`${column.json} IS NOT NULL AND ${compareText} ${({ "$gt": ">", "$gte": ">=", "$lt": "<", "$lte": "<=" })[operator]} ${compareValue}`);
        } else if (operator === "$ne") {
          clauses.push(`(${column.json} IS NULL OR ${column.json} <> ${parameter(JSON.stringify(value))}::jsonb)`);
        } else if (operator === "$in" || operator === "$nin") {
          const choices = Array.isArray(value) ? value : [];
          const equals = choices.map((choice) => `${column.json} = ${parameter(JSON.stringify(choice instanceof Date ? choice.toISOString() : choice))}::jsonb`);
          const any = equals.length ? `(${equals.join(" OR ")})` : "FALSE";
          clauses.push(operator === "$in" ? any : `(${column.json} IS NULL OR NOT ${any})`);
        }
      }
    } else {
      clauses.push(`${column.json} = ${parameter(JSON.stringify(expected instanceof Date ? expected.toISOString() : expected))}::jsonb`);
    }
  }
  return clauses.length ? clauses.join(" AND ") : "TRUE";
}

function projection(document, fields) {
  if (!fields) return document;
  const entries = Object.entries(fields);
  const inclusion = entries.some(([key, enabled]) => key !== "_id" && Boolean(enabled));
  if (!inclusion) {
    const result = structuredClone(document);
    for (const [key, enabled] of entries) if (!enabled) delete result[key];
    return result;
  }
  const result = {};
  for (const [key, enabled] of entries) {
    if (!enabled) continue;
    const value = valueAt(document, key);
    if (value !== undefined) result[key] = value;
  }
  if (fields._id !== 0 && document._id !== undefined) result._id = document._id;
  return result;
}

function sortDocuments(documents, spec = {}) {
  const entries = Object.entries(spec);
  if (!entries.length) return documents;
  return documents.sort((left, right) => {
    for (const [key, direction] of entries) {
      const compared = compare(valueAt(left, key), valueAt(right, key));
      if (compared) return compared * (Number(direction) < 0 ? -1 : 1);
    }
    return 0;
  });
}

function setPath(target, path, value) {
  const keys = path.split(".");
  let node = target;
  for (const key of keys.slice(0, -1)) node = node[key] ||= {};
  node[keys.at(-1)] = value;
}

function unsetPath(target, path) {
  const keys = path.split(".");
  const node = keys.slice(0, -1).reduce((current, key) => current?.[key], target);
  if (node) delete node[keys.at(-1)];
}

function applyUpdate(document, update) {
  if (!Object.keys(update).some((key) => key.startsWith("$"))) {
    const id = document._id;
    for (const key of Object.keys(document)) delete document[key];
    Object.assign(document, update, { _id: update._id ?? id });
    return;
  }
  for (const [path, value] of Object.entries(update.$set || {})) setPath(document, path, value);
  for (const path of Object.keys(update.$unset || {})) unsetPath(document, path);
  for (const [path, amount] of Object.entries(update.$inc || {})) setPath(document, path, Number(valueAt(document, path) || 0) + Number(amount));
}

function expressionValue(document, expression) {
  if (typeof expression === "string" && expression.startsWith("$")) return valueAt(document, expression.slice(1));
  return expression;
}

class Cursor {
  constructor(load) {
    this.load = load;
    this.sortSpec = null;
    this.projectionSpec = null;
    this.pipeline = null;
  }

  sort(spec) { this.sortSpec = spec; return this; }
  project(spec) { this.projectionSpec = spec; return this; }

  async toArray() {
    let rows = await this.load();
    if (this.pipeline) rows = await runPipeline(rows, this.pipeline, this.load.database);
    if (this.sortSpec) sortDocuments(rows, this.sortSpec);
    if (this.projectionSpec) rows = rows.map((row) => projection(row, this.projectionSpec));
    return rows;
  }

  async hasNext() { return (await this.toArray()).length > 0; }
}

async function runPipeline(rows, pipeline, database) {
  for (const stage of pipeline) {
    if (stage.$match) rows = rows.filter((row) => matchesDocument(row, stage.$match));
    else if (stage.$sort) sortDocuments(rows, stage.$sort);
    else if (stage.$limit !== undefined) rows = rows.slice(0, stage.$limit);
    else if (stage.$lookup) {
      const { from, localField, foreignField, as } = stage.$lookup;
      const foreign = await database.collection(from).find().toArray();
      rows = rows.map((row) => ({ ...row, [as]: foreign.filter((item) => jsonEqual(valueAt(item, foreignField), valueAt(row, localField))) }));
    } else if (stage.$unwind) {
      const config = typeof stage.$unwind === "string" ? { path: stage.$unwind } : stage.$unwind;
      const key = config.path.replace(/^\$/, "");
      const expanded = [];
      for (const row of rows) {
        const values = valueAt(row, key);
        if (Array.isArray(values) && values.length) for (const value of values) {
          const copy = structuredClone(row); setPath(copy, key, value); expanded.push(copy);
        }
        else if (config.preserveNullAndEmptyArrays) expanded.push(row);
      }
      rows = expanded;
    } else if (stage.$group) {
      const { _id: idExpression, ...accumulators } = stage.$group;
      const groups = new Map();
      for (const row of rows) {
        const id = expressionValue(row, idExpression);
        const key = JSON.stringify(id);
        if (!groups.has(key)) groups.set(key, { _id: id, __first: new Set() });
        const group = groups.get(key);
        for (const [name, accumulator] of Object.entries(accumulators)) {
          if (accumulator.$sum !== undefined) group[name] = (group[name] || 0) + (typeof accumulator.$sum === "number" ? accumulator.$sum : Number(expressionValue(row, accumulator.$sum) || 0));
          else if (accumulator.$first !== undefined && !group.__first.has(name)) {
            group[name] = expressionValue(row, accumulator.$first); group.__first.add(name);
          }
        }
      }
      rows = [...groups.values()].map(({ __first, ...group }) => group);
    } else if (stage.$project) {
      rows = rows.map((row) => {
        const result = {};
        for (const [key, expression] of Object.entries(stage.$project)) {
          if (expression === 1) { const value = valueAt(row, key); if (value !== undefined) result[key] = value; }
          else if (expression !== 0) { const value = expressionValue(row, expression); if (value !== undefined) result[key] = value; }
        }
        return result;
      });
    }
  }
  return rows;
}

class Collection {
  constructor(database, name) { this.database = database; this.name = name; }

  find(filter = {}) {
    const cursor = new Cursor(async () => this.database.select(this.name, filter));
    cursor.load.database = this.database;
    return cursor;
  }

  aggregate(pipeline = []) {
    const cursor = new Cursor(async () => this.database.select(this.name, {}));
    cursor.load.database = this.database;
    cursor.pipeline = pipeline;
    return cursor;
  }

  async findOne(filter = {}, options = {}) {
    let rows = await this.database.select(this.name, filter);
    if (options.sort) sortDocuments(rows, options.sort);
    return rows.length ? projection(rows[0], options.projection) : null;
  }

  async estimatedDocumentCount() {
    const { rows } = await this.database.pool.query("SELECT count(*)::int AS count FROM app_documents WHERE collection = $1", [this.name]);
    return rows[0].count;
  }

  async insertOne(document) {
    const value = structuredClone(document);
    value._id ||= crypto.randomUUID();
    try {
      await this.database.pool.query("INSERT INTO app_documents (collection, id, document) VALUES ($1, $2, $3::jsonb)", [this.name, String(value._id), JSON.stringify(value)]);
    } catch (error) {
      if (error.code === "23505") error.code = 11000;
      throw error;
    }
    return { acknowledged: true, insertedId: value._id };
  }

  async insertMany(documents) {
    const insertedIds = {};
    for (const [index, document] of documents.entries()) {
      const result = await this.insertOne(document);
      insertedIds[index] = result.insertedId;
    }
    return { acknowledged: true, insertedCount: documents.length, insertedIds };
  }

  async updateOne(filter, update) { return this.database.update(this.name, filter, update, false); }
  async updateMany(filter, update) { return this.database.update(this.name, filter, update, true); }
  async deleteOne(filter) { return this.database.remove(this.name, filter, false); }
  async deleteMany(filter) { return this.database.remove(this.name, filter, true); }

  async createIndex(keys, options = {}) {
    const indexName = `idx_${crypto.createHash("sha1").update(`${this.name}:${JSON.stringify(keys)}:${JSON.stringify(options)}`).digest("hex").slice(0, 16)}`;
    const expressions = Object.keys(keys).map((field) => `(document #>> '{${field.split(".").join(",")}}')`);
    const unique = options.unique ? "UNIQUE " : "";
    const partial = Object.entries(options.partialFilterExpression || {}).map(([field, value]) => `AND document->>'${field.replaceAll("'", "''")}' = '${String(value).replaceAll("'", "''")}'`).join(" ");
    await this.database.pool.query(`CREATE ${unique}INDEX IF NOT EXISTS ${indexName} ON app_documents (collection, ${expressions.join(", ")}) WHERE collection = '${this.name.replaceAll("'", "''")}' ${partial}`);
    return indexName;
  }
}

class PostgresDatabase {
  constructor(connectionString) {
      this.pool = new Pool({ connectionString, max: 10, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000, ssl: process.env.PGSSLMODE === "require" ? { rejectUnauthorized: false } : undefined });
  }

  async initialize() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS app_documents (
        collection text NOT NULL,
        id text NOT NULL,
        document jsonb NOT NULL,
        PRIMARY KEY (collection, id)
      )
    `);
    await this.pool.query("CREATE INDEX IF NOT EXISTS app_documents_collection_idx ON app_documents (collection)");
  }

  collection(name) { return new Collection(this, name); }
  async command() { await this.pool.query("SELECT 1"); return { ok: 1 }; }
  async close() { await this.pool.end(); }

  async select(collection, filter) {
    const values = [collection];
    const predicate = compileFilter(filter, values);
    const result = await this.pool.query(`SELECT document FROM app_documents WHERE collection = $1 AND (${predicate})`, values);
    return result.rows.map((row) => row.document);
  }

  async update(collection, filter, update, many) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const values = [collection];
      const predicate = compileFilter(filter, values);
      const result = await client.query(`SELECT id, document FROM app_documents WHERE collection = $1 AND (${predicate}) FOR UPDATE`, values);
      const matched = result.rows;
      const selected = many ? matched : matched.slice(0, 1);
      for (const row of selected) {
        const next = structuredClone(row.document);
        applyUpdate(next, update);
        await client.query("UPDATE app_documents SET id = $3, document = $4::jsonb WHERE collection = $1 AND id = $2", [collection, row.id, String(next._id), JSON.stringify(next)]);
      }
      await client.query("COMMIT");
      return { acknowledged: true, matchedCount: selected.length, modifiedCount: selected.length };
    } catch (error) {
      await client.query("ROLLBACK");
      if (error.code === "23505") error.code = 11000;
      throw error;
    } finally { client.release(); }
  }

  async remove(collection, filter, many) {
    const values = [collection];
    const predicate = compileFilter(filter, values);
    if (many) {
      const result = await this.pool.query(`DELETE FROM app_documents WHERE collection = $1 AND (${predicate})`, values);
      return { acknowledged: true, deletedCount: result.rowCount };
    }
    const result = await this.pool.query(`WITH target AS (SELECT id FROM app_documents WHERE collection = $1 AND (${predicate}) LIMIT 1) DELETE FROM app_documents AS docs USING target WHERE docs.collection = $1 AND docs.id = target.id`, values);
    return { acknowledged: true, deletedCount: result.rowCount };
  }
}

module.exports = { PostgresDatabase };
