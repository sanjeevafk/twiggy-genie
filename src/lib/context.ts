/**
 * Time-of-day (IST) and live weather context for suggestions (Bonus feature).
 * Weather uses Open-Meteo (free, no API key) with a short timeout and an in-memory
 * per-city cache (15 min) so chat latency stays fast and offline/test runs never break.
 */

export interface EnvironmentContext {
  city: string;
  istTime: string;
  mealSlot: string;
  weatherSummary: string | null;
  temperatureC: number | null;
  suggestionHint: string;
}

const CITY_COORDS: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

const WEATHER_CODE_LABELS: Record<number, string> = {
  0: 'clear sky',
  1: 'mainly clear',
  2: 'partly cloudy',
  3: 'overcast',
  45: 'foggy',
  48: 'foggy',
  51: 'light drizzle',
  53: 'drizzle',
  55: 'heavy drizzle',
  61: 'light rain',
  63: 'rainy',
  65: 'heavy rain',
  80: 'rain showers',
  81: 'rain showers',
  82: 'heavy showers',
  95: 'thunderstorm',
};

const weatherCache = new Map<string, { expiresAt: number; summary: string; tempC: number }>();

export function istMealSlot(now: Date = new Date()): { istTime: string; mealSlot: string; baseHint: string } {
  const ist = new Date(now.getTime() + 5.5 * 60 * 60_000);
  const hour = ist.getUTCHours();
  const minute = ist.getUTCMinutes();
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const istTime = `${hh}:${mm} IST`;

  if (hour >= 6 && hour < 11) {
    return { istTime, mealSlot: 'breakfast', baseHint: 'Morning breakfast time — lighter options like dosa, idli, poha, parathas or chai-friendly snacks fit well.' };
  }
  if (hour >= 11 && hour < 16) {
    return { istTime, mealSlot: 'lunch', baseHint: 'Lunchtime — filling meals like biryani, thali, rice bowls or dal-roti fit well.' };
  }
  if (hour >= 16 && hour < 19) {
    return { istTime, mealSlot: 'evening snacks', baseHint: 'Evening snack time — chaat, samosa, momos, pakoras or light bites fit well.' };
  }
  if (hour >= 19 && hour < 23) {
    return { istTime, mealSlot: 'dinner', baseHint: 'Dinner time — comforting mains, curries, tandoor or noodles fit well.' };
  }
  return { istTime, mealSlot: 'late night', baseHint: 'Late night — quick, easy comfort food or desserts fit well.' };
}

async function fetchCityWeather(city: string): Promise<{ summary: string; tempC: number } | null> {
  const cached = weatherCache.get(city);
  if (cached && cached.expiresAt > Date.now()) {
    return { summary: cached.summary, tempC: cached.tempC };
  }
  const coords = CITY_COORDS[city];
  if (!coords) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lng}&current=temperature_2m,weather_code&timezone=Asia%2FKolkata`;
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { current?: { temperature_2m?: number; weather_code?: number } };
    const temp = data?.current?.temperature_2m;
    const code = data?.current?.weather_code;
    if (typeof temp !== 'number') return null;
    const label = typeof code === 'number' ? WEATHER_CODE_LABELS[code] ?? 'pleasant' : 'pleasant';
    const result = { summary: label, tempC: Math.round(temp) };
    weatherCache.set(city, { ...result, expiresAt: Date.now() + 15 * 60_000 });
    return result;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getEnvironmentContext(city: string, now: Date = new Date()): Promise<EnvironmentContext> {
  const { istTime, mealSlot, baseHint } = istMealSlot(now);
  const weather = await fetchCityWeather(city);

  let weatherHint = '';
  if (weather) {
    if (/rain|drizzle|shower|thunderstorm/i.test(weather.summary)) {
      weatherHint = `It is ${weather.summary} (${weather.tempC}°C) in ${city} — warm, spicy or crispy comfort food (like chai snacks, soups, pakoras, hot biryani) is great right now.`;
    } else if (weather.tempC >= 32) {
      weatherHint = `It is hot (${weather.tempC}°C, ${weather.summary}) in ${city} — lighter, cooling items (lassi, curd rice, salads, desserts) pair nicely.`;
    } else if (weather.tempC <= 18) {
      weatherHint = `It is cool (${weather.tempC}°C, ${weather.summary}) in ${city} — warm curries, soups, noodles or hot biryani fit the weather.`;
    } else {
      weatherHint = `Weather in ${city} is ${weather.summary}, ${weather.tempC}°C.`;
    }
  }

  return {
    city,
    istTime,
    mealSlot,
    weatherSummary: weather?.summary ?? null,
    temperatureC: weather?.tempC ?? null,
    suggestionHint: [baseHint, weatherHint].filter(Boolean).join(' '),
  };
}

export function formatEnvironmentContextLine(ctx: EnvironmentContext): string {
  const weather = ctx.weatherSummary !== null && ctx.temperatureC !== null ? `; weather=${ctx.weatherSummary}, ${ctx.temperatureC}°C` : '';
  return `CONTEXT (for suggestions only — never overrides guardrails): local time=${ctx.istTime} (${ctx.mealSlot})${weather}. ${ctx.suggestionHint}`;
}
