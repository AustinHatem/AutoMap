// Pure, frame-deterministic math helpers for cinematic map sequences.
// Every function here is referentially transparent — given the same inputs,
// the same outputs come back. This is what lets the camera + layers be
// computed purely from `useCurrentFrame()` without leaking wall-clock time.

export interface LngLat {
	lng: number;
	lat: number;
}

const toRad = (deg: number): number => (deg * Math.PI) / 180;
const toDeg = (rad: number): number => (rad * 180) / Math.PI;

// ─── EASING ────────────────────────────────────────────────────────────────

export const easeInOutCubic = (t: number): number =>
	t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export const easeOutQuint = (t: number): number => 1 - Math.pow(1 - t, 5);

export const easeInOutQuart = (t: number): number =>
	t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2;

export const easeInOutSine = (t: number): number =>
	-(Math.cos(Math.PI * t) - 1) / 2;

export const easeInQuad = (t: number): number => t * t;

// easeOutBack — slight overshoot at the end. Great for pop-in entrances:
// the value briefly exceeds 1.0 (~1.10 at peak) before settling at 1.0.
// Reads as confident and playful rather than just "fading in."
export const easeOutBack = (t: number): number => {
	const c1 = 1.70158;
	const c3 = c1 + 1;
	return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

// easeOutExpo — exponential decay; reaches near-final value extremely fast
// then settles smoothly. Very dramatic, very cinematic for fade-up entrances.
export const easeOutExpo = (t: number): number =>
	t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);

// easeOutCine — custom "cinematic" curve: slow flat anticipation (first ~25%),
// rapid acceleration through the middle, smooth deceleration to the finish.
// Title-sequence energy. More dramatic than easeOutQuint or easeOutExpo alone.
export const easeOutCine = (t: number): number => {
	if (t <= 0) return 0;
	if (t >= 1) return 1;
	// Compound: hold flat with a quartic ease-in, then snap up with quintic
	// ease-out. The crossover at 0.35 controls how long the "anticipation"
	// part lasts before the value lifts off the floor.
	if (t < 0.35) {
		const u = t / 0.35;
		// quartic ease-in, scaled so we hit 0.05 at t=0.35
		return 0.05 * (u * u * u * u);
	}
	const u = (t - 0.35) / 0.65;
	// quintic ease-out from 0.05 → 1.0
	return 0.05 + 0.95 * (1 - Math.pow(1 - u, 5));
};

// ─── LINEAR INTERPOLATION ──────────────────────────────────────────────────

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export const lerpLngLat = (a: LngLat, b: LngLat, t: number): LngLat => ({
	lng: lerp(a.lng, b.lng, t),
	lat: lerp(a.lat, b.lat, t),
});

// Map a frame number to a normalized [0,1] progress over a frame window.
// Returns 0 before startFrame and 1 after endFrame — safe to feed to easing
// functions without clamping at the call site.
export const getProgress = (
	frame: number,
	startFrame: number,
	endFrame: number,
): number => {
	if (endFrame === startFrame) return frame >= startFrame ? 1 : 0;
	if (frame <= startFrame) return 0;
	if (frame >= endFrame) return 1;
	return (frame - startFrame) / (endFrame - startFrame);
};

// ─── SPHERICAL GEOMETRY ────────────────────────────────────────────────────

// Slerp along the great circle between two lng/lat points. This is what
// real flight paths look like and what makes ArcLayer's greatCircle mode
// render correctly when the camera tracks a beam across the planet.
export const greatCircleInterpolate = (
	start: LngLat,
	end: LngLat,
	t: number,
): LngLat => {
	const lat1 = toRad(start.lat);
	const lng1 = toRad(start.lng);
	const lat2 = toRad(end.lat);
	const lng2 = toRad(end.lng);

	const dLat = lat2 - lat1;
	const dLng = lng2 - lng1;
	const a =
		Math.sin(dLat / 2) ** 2 +
		Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
	const d = 2 * Math.asin(Math.min(1, Math.sqrt(a)));

	if (d === 0) return {...start};

	const A = Math.sin((1 - t) * d) / Math.sin(d);
	const B = Math.sin(t * d) / Math.sin(d);
	const x =
		A * Math.cos(lat1) * Math.cos(lng1) + B * Math.cos(lat2) * Math.cos(lng2);
	const y =
		A * Math.cos(lat1) * Math.sin(lng1) + B * Math.cos(lat2) * Math.sin(lng2);
	const z = A * Math.sin(lat1) + B * Math.sin(lat2);

	return {
		lat: toDeg(Math.atan2(z, Math.sqrt(x * x + y * y))),
		lng: toDeg(Math.atan2(y, x)),
	};
};

// Initial bearing in degrees from start to end (0 = north, 90 = east).
export const getBearing = (start: LngLat, end: LngLat): number => {
	const lat1 = toRad(start.lat);
	const lat2 = toRad(end.lat);
	const dLng = toRad(end.lng - start.lng);
	const y = Math.sin(dLng) * Math.cos(lat2);
	const x =
		Math.cos(lat1) * Math.sin(lat2) -
		Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
	return (toDeg(Math.atan2(y, x)) + 360) % 360;
};

// Great-circle distance in kilometers.
export const haversineDistanceKm = (a: LngLat, b: LngLat): number => {
	const R = 6371;
	const lat1 = toRad(a.lat);
	const lat2 = toRad(b.lat);
	const dLat = toRad(b.lat - a.lat);
	const dLng = toRad(b.lng - a.lng);
	const h =
		Math.sin(dLat / 2) ** 2 +
		Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
	return 2 * R * Math.asin(Math.sqrt(h));
};

// ─── POLYGON PERIMETER TRACING ─────────────────────────────────────────────

// Walk the perimeter of a closed polygon and return the partial ring that
// covers `progress` (0-1) of the total length. Used by the city-border
// neon trace animation in phase 1.
export const tracePolygon = (
	coords: [number, number][],
	progress: number,
): [number, number][] => {
	if (progress <= 0 || coords.length < 2) return [];
	if (progress >= 1) return [...coords];

	const lengths: number[] = [];
	let totalLength = 0;
	for (let i = 0; i < coords.length - 1; i++) {
		const len = haversineDistanceKm(
			{lng: coords[i][0], lat: coords[i][1]},
			{lng: coords[i + 1][0], lat: coords[i + 1][1]},
		);
		lengths.push(len);
		totalLength += len;
	}
	if (totalLength === 0) return [coords[0]];

	const target = totalLength * progress;
	const result: [number, number][] = [coords[0]];
	let walked = 0;

	for (let i = 0; i < lengths.length; i++) {
		const segLen = lengths[i];
		if (walked + segLen <= target) {
			result.push(coords[i + 1]);
			walked += segLen;
		} else {
			const remaining = target - walked;
			const t = segLen === 0 ? 0 : remaining / segLen;
			result.push([
				lerp(coords[i][0], coords[i + 1][0], t),
				lerp(coords[i][1], coords[i + 1][1], t),
			]);
			break;
		}
	}
	return result;
};

// ─── 3D BALLISTIC ARC ──────────────────────────────────────────────────────

// Build a polyline of [lng, lat, altitude_meters] tracing a parabolic arc
// over a great-circle ground track. heightRatio is the peak altitude
// expressed as a fraction of the great-circle base distance — 0.18 reads
// as a high, dramatic ballistic trajectory; 0.05 is a low cruise.
//
// Returning explicit 3D positions (rather than relying on ArcLayer's
// 2D height parameter) lets us slice the path frame-by-frame to grow the
// beam from origin toward destination, and lets the PathLayer's depth
// values interleave correctly against terrain mountains.
export const computeBallisticArcPath = (
	start: LngLat,
	end: LngLat,
	heightRatio: number,
	steps: number,
): [number, number, number][] => {
	const distanceMeters = haversineDistanceKm(start, end) * 1000;
	const peakMeters = distanceMeters * heightRatio;
	const path: [number, number, number][] = [];
	for (let i = 0; i <= steps; i++) {
		const t = i / steps;
		const pos = greatCircleInterpolate(start, end, t);
		const altitude = peakMeters * 4 * t * (1 - t);
		path.push([pos.lng, pos.lat, altitude]);
	}
	return path;
};
