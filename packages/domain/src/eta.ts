import { DEFAULT_SIMULATOR_SPEED_KPH } from "@twiggy/contracts";

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface EtaBreakdown {
  distanceKmExact: number;
  distanceKm: number;
  prepMinutes: number;
  travelMinutes: number;
  etaMinutes: number;
}

const EARTH_RADIUS_KM = 6371;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function haversineDistanceKm(from: Coordinates, to: Coordinates): number {
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const a = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return EARTH_RADIUS_KM * 2 * Math.asin(Math.sqrt(clamp(a, 0, 1)));
}

export function calculateTravelMinutes(
  distanceKmExact: number,
  speedKph: number = DEFAULT_SIMULATOR_SPEED_KPH
): number {
  if (!Number.isFinite(distanceKmExact) || distanceKmExact < 0) {
    throw new Error(`Invalid distance: ${String(distanceKmExact)}`);
  }
  if (!Number.isFinite(speedKph) || speedKph <= 0) {
    throw new Error(`Invalid speedKph: ${String(speedKph)}`);
  }
  return Math.ceil((distanceKmExact / speedKph) * 60);
}

export function estimateDishETA(
  prepMinutes: number,
  restaurant: Coordinates,
  address: Coordinates,
  speedKph: number = DEFAULT_SIMULATOR_SPEED_KPH
): EtaBreakdown {
  const distanceKmExact = haversineDistanceKm(restaurant, address);
  const travelMinutes = calculateTravelMinutes(distanceKmExact, speedKph);
  const roundedPrep = Math.max(0, Math.round(prepMinutes));
  return {
    distanceKmExact,
    distanceKm: Number(distanceKmExact.toFixed(2)),
    prepMinutes: roundedPrep,
    travelMinutes,
    etaMinutes: roundedPrep + travelMinutes
  };
}

export function estimateCartETA(
  itemPrepMinutes: readonly number[],
  restaurant: Coordinates,
  address: Coordinates,
  speedKph: number = DEFAULT_SIMULATOR_SPEED_KPH
): EtaBreakdown {
  const distanceKmExact = haversineDistanceKm(restaurant, address);
  const travelMinutes = calculateTravelMinutes(distanceKmExact, speedKph);
  const maxPrep =
    itemPrepMinutes.length === 0
      ? 0
      : Math.max(...itemPrepMinutes.map((p) => Math.max(0, Math.round(p))));
  return {
    distanceKmExact,
    distanceKm: Number(distanceKmExact.toFixed(2)),
    prepMinutes: maxPrep,
    travelMinutes,
    etaMinutes: maxPrep + travelMinutes
  };
}
