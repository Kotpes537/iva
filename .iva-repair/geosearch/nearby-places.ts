import { defineTool } from "eve/tools";
import { z } from "zod";
import { gateWebText, reportWebGate, type WebGateOutcome } from "../lib/web-gate.ts";
import { traceEnterToolScope } from "../lib/trace.ts";

const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const MAX_RESULTS = 12;

const categories = {
  grocery: ["supermarket", "convenience", "greengrocer", "bakery", "butcher"],
  pharmacy: ["chemist", "pharmacy"],
  cafe: ["cafe", "fast_food", "ice_cream"],
  restaurant: ["restaurant", "bar", "pub"],
  atm: ["atm", "bank"],
  fuel: ["fuel", "charging_station"],
} as const;

type Category = keyof typeof categories;
type OsmElement = {
  type?: unknown;
  lat?: unknown;
  lon?: unknown;
  center?: { lat?: unknown; lon?: unknown };
  tags?: Record<string, unknown>;
};

export function overpassQuery(latitude: number, longitude: number, radius: number, category: Category): string {
  const shops = categories[category].map((kind) => `nwr["${category === "grocery" ? "shop" : "amenity"}"="${kind}"](around:${radius},${latitude},${longitude});`).join("\n");
  return `[out:json][timeout:12];\n(\n${shops}\n);\nout center tags;`;
}

export function distanceMeters(fromLat: number, fromLon: number, toLat: number, toLon: number): number {
  const radians = Math.PI / 180;
  const a = Math.sin((toLat - fromLat) * radians / 2) ** 2 +
    Math.cos(fromLat * radians) * Math.cos(toLat * radians) *
    Math.sin((toLon - fromLon) * radians / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function address(tags: Record<string, unknown>): string | null {
  const street = text(tags["addr:street"]);
  const house = text(tags["addr:housenumber"]);
  const parts = [street, house].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

export function normalizePlaces(payload: unknown, latitude: number, longitude: number): Array<{
  name: string;
  address: string | null;
  distanceMeters: number;
  openingHours: string | null;
  mapUrl: string;
}> {
  const elements = Array.isArray((payload as { elements?: unknown } | null)?.elements)
    ? (payload as { elements: unknown[] }).elements
    : [];
  return elements.flatMap((raw) => {
    const item = raw as OsmElement;
    const lat = num(item.lat) ?? num(item.center?.lat);
    const lon = num(item.lon) ?? num(item.center?.lon);
    const tags = item.tags && typeof item.tags === "object" ? item.tags : {};
    if (lat === null || lon === null) return [];
    const kind = text(tags.shop) || text(tags.amenity) || "место";
    return [{
      name: text(tags.name) || kind,
      address: address(tags),
      distanceMeters: Math.round(distanceMeters(latitude, longitude, lat, lon)),
      openingHours: text(tags.opening_hours) || null,
      mapUrl: `https://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lon.toFixed(6)}#map=19/${lat.toFixed(6)}/${lon.toFixed(6)}`,
    }];
  }).sort((left, right) => left.distanceMeters - right.distanceMeters).slice(0, MAX_RESULTS);
}

export default defineTool({
  description:
    "Ищет ближайшие места по переданным координатам через OpenStreetMap. Используй только когда пользователь прислал геопозицию в текущем сообщении или явно дал координаты. " +
    "Для запроса вроде «найди продукты рядом» выбери category=grocery и radiusMeters=500. Геопозицию не запоминай и не записывай в vault.",
  inputSchema: z.object({
    latitude: z.number().finite().min(-90).max(90).describe("Широта из текущей геопозиции пользователя"),
    longitude: z.number().finite().min(-180).max(180).describe("Долгота из текущей геопозиции пользователя"),
    category: z.enum(["grocery", "pharmacy", "cafe", "restaurant", "atm", "fuel"]).describe("Тип места"),
    radiusMeters: z.number().int().min(50).max(2_000).optional().describe("Радиус поиска, по умолчанию 500 м"),
  }),
  async execute({ latitude, longitude, category, radiusMeters }, ctx) {
    traceEnterToolScope(ctx, "web");
    const radius = radiusMeters ?? 500;
    let response: Response;
    try {
      response = await fetch(OVERPASS_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          "User-Agent": "IvaTelegramAssistant/0.4 (nearby place search)",
        },
        body: new URLSearchParams({ data: overpassQuery(latitude, longitude, radius, category) }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      return { error: `nearby_places: сеть недоступна (${error instanceof Error ? error.message : String(error)})` };
    }
    if (response.status === 429) return { error: "nearby_places: OpenStreetMap временно ограничил запросы; попробуй чуть позже." };
    if (!response.ok) return { error: `nearby_places: OpenStreetMap HTTP ${response.status}` };
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return { error: "nearby_places: OpenStreetMap вернул некорректный ответ." };
    }
    const outcomes: WebGateOutcome[] = [];
    const safe = (value: string | null): string | null => {
      if (value === null) return null;
      const outcome = gateWebText(value, 300);
      outcomes.push(outcome);
      return outcome.text;
    };
    const places = normalizePlaces(payload, latitude, longitude).map((place) => ({
      ...place,
      name: safe(place.name) ?? "место",
      address: safe(place.address),
      openingHours: safe(place.openingHours),
    }));
    const { warning } = reportWebGate("nearby_places OpenStreetMap", outcomes);
    return {
      category,
      radiusMeters: radius,
      places,
      ...(warning ? { warning } : {}),
      note: places.length ? "Расстояние рассчитано по прямой; адрес и часы берутся из OpenStreetMap и могут быть неполными." : "В этом радиусе мест не найдено. Предложи увеличить радиус, но не делай новый запрос без согласия пользователя.",
    };
  },
});
