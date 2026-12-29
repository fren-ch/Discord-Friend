// A small in-memory stand-in for the MongoDB features the bot's storage uses.
const mongodb = require("mongodb");

const same = (a, b) => {
  if (a == null || b == null) return a == null && b == null;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return String(a) === String(b);
};
const read = (document, key) => key.split(".").reduce((value, part) => value?.[part], document);
const matches = (document, filter) => Object.entries(filter).every(([key, expected]) => {
  if (key === "$or") return expected.some((option) => matches(document, option));
  const value = read(document, key);
  if (Array.isArray(expected?.$in)) return expected.$in.some((option) => same(value, option));
  if (expected && Object.hasOwn(expected, "$ne")) return !same(value, expected.$ne);
  return same(value, expected);
});

function createCollection() {
  let documents = [];
  const update = (document, changes) => {
    for (const [key, value] of Object.entries(changes.$set || {})) {
      const path = key.split(".");
      const field = path.pop();
      path.reduce((target, part) => target[part], document)[field] = value;
    }
    for (const [key, { $each, $slice, $position }] of Object.entries(changes.$push || {})) {
      const list = [...(document[key] || [])];
      list.splice($position ?? list.length, 0, ...$each);
      document[key] = list.slice($slice);
    }
  };
  const remove = (filter, limit = Infinity) => {
    const before = documents.length;
    documents = documents.filter((document) => !(limit > 0 && matches(document, filter) && limit--));
    return { deletedCount: before - documents.length };
  };
  return {
    async createIndex() {},
    async insertOne(document) {
      const saved = { _id: new mongodb.ObjectId(), ...document };
      documents.push(saved);
      return { insertedId: saved._id };
    },
    async insertMany(list) { for (const document of list) await this.insertOne(document); },
    async findOne(filter) {
      const found = documents.find((document) => matches(document, filter));
      return found ? { ...found } : null;
    },
    find(filter) {
      let found = documents.filter((document) => matches(document, filter)).map((d) => ({ ...d }));
      return {
        sort(order) {
          found = found.sort((a, b) => {
            for (const [key, direction] of Object.entries(order)) {
              if (a[key] < b[key]) return -direction;
              if (a[key] > b[key]) return direction;
            }
            return 0;
          });
          return this;
        },
        async toArray() { return found; },
      };
    },
    async updateOne(filter, changes) {
      const found = documents.find((document) => matches(document, filter));
      if (found) update(found, changes);
      return { matchedCount: found ? 1 : 0 };
    },
    async findOneAndUpdate(filter, changes, { upsert } = {}) {
      let found = documents.find((document) => matches(document, filter));
      if (!found && upsert) documents.push(found = { _id: new mongodb.ObjectId(), ...filter });
      if (!found) return null;
      update(found, changes);
      return { ...found };
    },
    async updateMany(filter, changes) {
      const found = documents.filter((document) => matches(document, filter));
      found.forEach((document) => update(document, changes));
      return { matchedCount: found.length };
    },
    async deleteOne(filter) { return remove(filter, 1); },
    async deleteMany(filter) { return remove(filter); },
  };
}

// Call before loading any module that reads the database.
function installFakeMongo() {
  const collections = {};
  const collection = (name) => (collections[name] ||= createCollection());
  class MongoClient {
    async connect() {}
    async close() {}
    db() { return { collection }; }
  }
  // The package's own exports are read-only, so replace the loaded module.
  require.cache[require.resolve("mongodb")].exports = { ObjectId: mongodb.ObjectId, MongoClient };
  process.env.MONGODB_URI = "test";
  return { collection };
}

module.exports = { installFakeMongo };
