/** City centres used for the address of accounts created without a specific street address. */
export const CITY_CENTRES: Record<string, { lat: number; lng: number; address: string }> = {
  bengaluru: { lat: 12.9716, lng: 77.5946, address: 'MG Road, Bengaluru' },
  bangalore: { lat: 12.9716, lng: 77.5946, address: 'MG Road, Bengaluru' },
  mumbai: { lat: 19.076, lng: 72.8777, address: 'Dadar, Mumbai' },
  delhi: { lat: 28.6139, lng: 77.209, address: 'Connaught Place, New Delhi' },
  'new delhi': { lat: 28.6139, lng: 77.209, address: 'Connaught Place, New Delhi' },
  hyderabad: { lat: 17.385, lng: 78.4867, address: 'Banjara Hills, Hyderabad' },
  chennai: { lat: 13.0827, lng: 80.2707, address: 'T. Nagar, Chennai' },
  pune: { lat: 18.5204, lng: 73.8567, address: 'Koregaon Park, Pune' },
};

export const SUPPORTED_CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;

/** Haversine great-circle distance in kilometres. */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export const RIDER_SPEED_KMH = 20;
export const HANDOVER_MINUTES = 5;

/** Travel time = distance at ~20 km/h plus 5 minutes of handover. Rounded up to whole minutes. */
export function travelMinutes(distanceKm: number): number {
  return Math.ceil((distanceKm / RIDER_SPEED_KMH) * 60) + HANDOVER_MINUTES;
}

/**
 * Delivery ETA is always computed on read: restaurant prep time + travel time from the
 * restaurant to the user's address. It is never stored on restaurants.
 */
export function etaMinutesFor(
  restaurant: { lat: number; lng: number; prepMinutes: number },
  user: { lat: number; lng: number },
): number {
  return restaurant.prepMinutes + travelMinutes(haversineKm(restaurant.lat, restaurant.lng, user.lat, user.lng));
}

export function roundCoord(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}
