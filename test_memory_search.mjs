const { searchMemory } = await import("./agent/tools/memory_search.ts");

const result = await searchMemory({ query: "what is in memory", limit: 5 });
console.log(
  JSON.stringify({
    count: result.count,
    engine: result.engine,
    files: result.hits.map((hit) => hit.file),
  }),
);
