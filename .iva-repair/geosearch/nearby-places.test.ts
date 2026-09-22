import assert from "node:assert/strict";
import test from "node:test";
import { distanceMeters, normalizePlaces, overpassQuery } from "../tools/nearby-places.ts";

await test("builds a bounded grocery query from numeric coordinates", () => {
  const query = overpassQuery(53.9, 27.56, 500, "grocery");
  assert.match(query, /around:500,53\.9,27\.56/u);
  assert.match(query, /supermarket/u);
  assert.match(query, /convenience/u);
});

await test("normalizes nodes and ways, then sorts by straight-line distance", () => {
  const places = normalizePlaces({ elements: [
    { lat: 53.905, lon: 27.56, tags: { name: "Дальний" } },
    { center: { lat: 53.9001, lon: 27.5601 }, tags: { shop: "supermarket", "addr:street": "Тестовая", "addr:housenumber": "7" } },
  ] }, 53.9, 27.56);
  assert.equal(places.length, 2);
  assert.equal(places[0].name, "supermarket");
  assert.equal(places[0].address, "Тестовая, 7");
  assert.match(places[0].mapUrl, /^https:\/\/www\.openstreetmap\.org\//u);
  assert.ok(places[0].distanceMeters < places[1].distanceMeters);
});

await test("distance is zero for identical coordinates", () => {
  assert.equal(distanceMeters(53.9, 27.56, 53.9, 27.56), 0);
});
