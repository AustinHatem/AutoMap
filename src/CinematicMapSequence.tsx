import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
	AbsoluteFill,
	continueRender,
	delayRender,
	staticFile,
	useCurrentFrame,
} from 'remotion';
import {Map, Marker, useControl} from 'react-map-gl';
import type {MapRef} from 'react-map-gl';
import type {StyleSpecification} from 'mapbox-gl';
import {MapboxOverlay} from '@deck.gl/mapbox';
import type {MapboxOverlayProps} from '@deck.gl/mapbox';
import type {Layer} from '@deck.gl/core';
import 'mapbox-gl/dist/mapbox-gl.css';

import {
	easeInOutQuart,
	easeOutExpo,
	easeOutQuint,
	getProgress,
	lerp,
	type LngLat,
} from './utils/geoMath';

// Custom Mapbox Studio style (monochrome-dark-v1 derivative) exported into
// mapStyle/. Imported as JSON and passed to the <Map> as a parsed style object,
// which Mapbox GL handles equivalently to a hosted mapbox:// URL.
import mapStyleJson from '../mapStyle/style.json';

// Simplified national boundary for Colombia (GeoJSON Polygon, ~100 verts).
import colombiaBorder from './data/colombia.json';

const MAP_STYLE = mapStyleJson as unknown as StyleSpecification;

// Deck.gl GeoJsonLayer accepts a Feature or FeatureCollection. The narrow
// `unknown` cast keeps TypeScript out of GeoJSON spec validation gymnastics.
const COLOMBIA_FEATURE = colombiaBorder as unknown as GeoJSON.FeatureCollection;

// ─── DECK.GL INTERLEAVED OVERLAY ───────────────────────────────────────────
// Registers Deck.gl's layers as a Mapbox IControl so they render inside
// Mapbox's WebGL pass (correct depth-sorting with terrain & atmosphere).
function DeckGLOverlay(props: MapboxOverlayProps) {
	const overlay = useControl<MapboxOverlay>(() => new MapboxOverlay(props));
	overlay.setProps(props);
	return null;
}

// ─── CONFIG ────────────────────────────────────────────────────────────────

// Read from env. Set REMOTION_MAPBOX_TOKEN in .env (which is gitignored).
const MAPBOX_TOKEN = process.env.REMOTION_MAPBOX_TOKEN ?? '';

// Rough geographic center of South America (north-central Brazil) — keeps
// the whole continent in frame at mid zoom levels.
const SOUTH_AMERICA: LngLat = {lng: -60, lat: -15};

// Bogotá — close enough to the country centroid for a tight final framing.
const COLOMBIA: LngLat = {lng: -74.0721, lat: 4.711};

// Timeline boundaries (60fps, 16s composition = 960 frames total). Tighter
// pacing than v1 — each zoom completes in 2s instead of 3s so transitions
// feel punchy. The 8s Colombia hold is preserved per the established rule.
const P1_END = 120; // 0–2s     globe → South America zoom-in
const P2_END = 240; // 2–4s     hold + drift over South America
const P3_ZOOM_END = P2_END + 120; // 4–6s    zoom + tilt into Colombia
const HOLD_END = P3_ZOOM_END + 480; // 6–14s    long hold on Colombia (orbit drifts continuously)
const ZOOM_OUT_END = HOLD_END + 120; // 14–16s   pull back to show neighboring context

// "Colombia" label typed in below the portrait. Same geographic-anchoring
// + meter-scale + bearing-rotation behavior as the image.
const TEXT_LABEL = 'Colombia';
const TEXT_APPEAR_F = P3_ZOOM_END + 30; // 6.5s — just after the camera lands
const TEXT_TYPE_FRAMES = 36; // 0.6s typewriter — quicker reveal

// Glowing white border highlight. Fades in *with* the country name, so the
// title and outline announce themselves together. The 1s bloom is slightly
// longer than the typewriter so the glow keeps building briefly after the
// text finishes. Fades softly back out as the camera navigates away.
const HIGHLIGHT_START = TEXT_APPEAR_F; // 6.5s — synced with the label
const HIGHLIGHT_FULL = HIGHLIGHT_START + 60; // 7.5s
// Border bloom softly fades back out as the camera pulls away from Colombia.
const HIGHLIGHT_FADE_START = HOLD_END; // 14s — moment the zoom-out begins
const HIGHLIGHT_FADE_END = HOLD_END + 75; // 15.25s — gentle 1.25s decay

// Portrait appears once the border is fully blooming.
const CIRCLE_APPEAR_F = HIGHLIGHT_FULL; // frame 450 → 7.5s
const CIRCLE_GROW_FRAMES = 30; // 0.5s scale-in
// Overlay sizes are all anchored in METERS so they scale 1:1 with the map
// regardless of projection (globe vs mercator vs the transition between
// them). Each render we sample pxPerMeter from map.project() and convert.
const FONT_URL = staticFile('AirForce.ttf');

// ─── COUNTRY-LABEL AUTO-FIT ────────────────────────────────────────────────
// Given a country GeoJSON and a text label, compute:
//   • centerLng / centerLat — the bounding-box centroid (a reasonable
//     interior point for most non-pathological country shapes).
//   • fontSizeM — a font size in meters that makes the rendered label span
//     fitFraction of the country's bbox width.
// The char-width factor is the average glyph advance ratio (width per unit
// of font-size). For AirForce — a wide display sans — ~0.62 is close.
function computeCountryLabelFit(
	geojson: GeoJSON.FeatureCollection,
	label: string,
	fitFraction: number,
	charWidthFactor: number,
): {
	centerLng: number;
	centerLat: number;
	fontSizeM: number;
	bboxWidthM: number;
} {
	const geom = geojson.features[0].geometry;
	let coords: [number, number][] = [];
	if (geom.type === 'Polygon') {
		coords = geom.coordinates[0] as [number, number][];
	} else if (geom.type === 'MultiPolygon') {
		coords = geom.coordinates.flatMap((p) => p[0] as [number, number][]);
	}
	let minLng = Infinity;
	let maxLng = -Infinity;
	let minLat = Infinity;
	let maxLat = -Infinity;
	for (const [lng, lat] of coords) {
		if (lng < minLng) minLng = lng;
		if (lng > maxLng) maxLng = lng;
		if (lat < minLat) minLat = lat;
		if (lat > maxLat) maxLat = lat;
	}
	const centerLng = (minLng + maxLng) / 2;
	const centerLat = (minLat + maxLat) / 2;
	const widthDeg = maxLng - minLng;
	const bboxWidthM = widthDeg * 111_319 * Math.cos((centerLat * Math.PI) / 180);
	const targetTextWidthM = bboxWidthM * fitFraction;
	const fontSizeM = targetTextWidthM / (label.length * charWidthFactor);
	return {centerLng, centerLat, fontSizeM, bboxWidthM};
}

// ─── OVERLAY SIZING (proportional to country bbox) ─────────────────────────
// Both label and portrait are now sized as a *fraction of the country's bbox
// width* — so they scale automatically per country and never overpower the
// shape they're labeling.
const LABEL_BBOX_FRACTION = 0.32; // text reads at ~32% of country width
const PORTRAIT_BBOX_FRACTION = 0.17; // portrait diameter ~17% of country width

// Entrance animation — snappy cinematic fade-up. Items start hidden + offset
// BELOW their final position, then drift up + fade in. easeOutExpo gives the
// "title card lands" feel: instant lift-off, dramatic deceleration, confident
// settle. Tightened to 0.55s so the motion reads as decisive rather than
// drawn-out, with bigger slide distances for more visible drama.
const ENTRANCE_FRAMES = 33; // 0.55s
const LABEL_SLIDE_PX = 160; // screen-pixel slide distance for label
const PORTRAIT_SLIDE_PX = 130; // screen-pixel slide distance for portrait

const COUNTRY_LABEL_FIT = computeCountryLabelFit(
	COLOMBIA_FEATURE,
	'Colombia',
	LABEL_BBOX_FRACTION,
	0.62, // AirForce average char advance
);
const TEXT_FONT_M = COUNTRY_LABEL_FIT.fontSizeM;

const IMAGE_URL = staticFile('abby_2.jpg');
const IMAGE_DIAMETER_M = COUNTRY_LABEL_FIT.bboxWidthM * PORTRAIT_BBOX_FRACTION;
const IMAGE_OFFSET_M = 135_000; // ~135 km above the geo anchor

// Canvas native pixel dimensions used by the symbol-image rasterizers.
// These have to match what renderCountryLabelCanvas / loadCircularPortraitCanvas
// actually produce, because they're the denominator when we compute icon-size.
const LABEL_CANVAS_FONT_PX = 280;
const PORTRAIT_CANVAS_PX = 512;

// Empirical pxPerMeter for Mapbox globe projection at zoom 4.8 around
// Colombia latitude. Used only to derive icon-size — the actual rendering
// uses Mapbox's real projection per frame.
const REF_PX_PER_METER = 1.2e-3;
const REF_ZOOM = 4.8;

// Icon-size at the reference zoom, then projected down/up via 2^(Δzoom) to
// build the interpolate stops for Mapbox's `icon-size` expression.
const LABEL_ICON_SIZE_AT_REF =
	(TEXT_FONT_M * REF_PX_PER_METER) / LABEL_CANVAS_FONT_PX;
const PORTRAIT_ICON_SIZE_AT_REF =
	(IMAGE_DIAMETER_M * REF_PX_PER_METER) / PORTRAIT_CANVAS_PX;
const LABEL_ICON_SIZE_LOW = LABEL_ICON_SIZE_AT_REF / 2 ** (REF_ZOOM - 3);
const LABEL_ICON_SIZE_HIGH = LABEL_ICON_SIZE_AT_REF * 2 ** (5 - REF_ZOOM);
const PORTRAIT_ICON_SIZE_LOW = PORTRAIT_ICON_SIZE_AT_REF / 2 ** (REF_ZOOM - 3);
const PORTRAIT_ICON_SIZE_HIGH = PORTRAIT_ICON_SIZE_AT_REF * 2 ** (5 - REF_ZOOM);

// Fallback pxPerMeter used during the brief window before the map ref is
// available (first render). Calibrated to roughly match Mapbox globe at
// zoom 4.8, lat ~5°N — close enough that nothing pops on first paint.
const FALLBACK_PX_PER_METER = 1.2e-3;

// ─── OFFSCREEN CANVAS HELPERS ──────────────────────────────────────────────
// We render the label + portrait to canvases then register them as Mapbox
// icon images. Mapbox places symbol layers natively in the basemap's
// projection — same rendering path as the country border, so position +
// scale + rotation are all on Mapbox's timeline (no async lag vs viewState).

function renderCountryLabelCanvas(
	text: string,
	fontFamily: string,
	color = '#ffffff',
	fontPx = 280,
): HTMLCanvasElement {
	const canvas = document.createElement('canvas');
	const ctx = canvas.getContext('2d');
	if (!ctx) return canvas;
	const fontStyle = `${fontPx}px ${fontFamily}`;
	ctx.font = fontStyle;
	const metrics = ctx.measureText(text);
	const padX = Math.max(40, fontPx * 0.15);
	const padY = Math.max(40, fontPx * 0.25);
	canvas.width = Math.ceil(metrics.width + padX * 2);
	canvas.height = Math.ceil(fontPx + padY * 2);
	// Setting width/height clears canvas state — re-apply font.
	ctx.font = fontStyle;
	ctx.fillStyle = color;
	ctx.textBaseline = 'middle';
	ctx.textAlign = 'left';
	ctx.fillText(text, padX, canvas.height / 2);
	return canvas;
}

function loadCircularPortraitCanvas(
	url: string,
	size = 512,
	ringWidth = 14,
	ringColor = '#ffffff',
): Promise<HTMLCanvasElement> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		// NOTE: no `crossOrigin` — Remotion's dev server serves public/ from
		// the same origin as the Studio page, so the canvas isn't tainted.
		// Setting crossOrigin='anonymous' would *require* a CORS response
		// header that the dev server doesn't always send, causing the load
		// to silently fail and the portrait to never appear.
		img.onload = () => {
			const w = img.naturalWidth || img.width;
			const h = img.naturalHeight || img.height;
			if (!w || !h) {
				reject(new Error('Portrait image has zero dimensions'));
				return;
			}
			const canvas = document.createElement('canvas');
			canvas.width = size;
			canvas.height = size;
			const ctx = canvas.getContext('2d');
			if (!ctx) {
				resolve(canvas);
				return;
			}
			const inset = ringWidth / 2;
			ctx.save();
			ctx.beginPath();
			ctx.arc(size / 2, size / 2, size / 2 - inset, 0, Math.PI * 2);
			ctx.closePath();
			ctx.clip();

			// Cover-fit the source image into the circle.
			const scale = Math.max(size / w, size / h);
			const dw = w * scale;
			const dh = h * scale;
			ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
			ctx.restore();

			// White ring on top.
			ctx.beginPath();
			ctx.arc(size / 2, size / 2, size / 2 - inset, 0, Math.PI * 2);
			ctx.lineWidth = ringWidth;
			ctx.strokeStyle = ringColor;
			ctx.stroke();
			resolve(canvas);
		};
		img.onerror = (e) =>
			reject(
				new Error(
					`Failed to load portrait image at ${url}: ${
						(e as ErrorEvent).message ?? 'unknown error'
					}`,
				),
			);
		img.src = url;
	});
}

// ─── PER-FRAME ASYNC GATE ──────────────────────────────────────────────────
type PendingHandle = {
	handle: number;
	frame: number;
	timeoutId: ReturnType<typeof setTimeout>;
	resolved: boolean;
};

export const CinematicMapSequence: React.FC = () => {
	const frame = useCurrentFrame();
	const mapRef = useRef<MapRef>(null);

	// Mapbox loads tiles asynchronously; gate each frame on map `idle` so
	// Remotion never screenshots a half-loaded tile pyramid.
	const handleRef = useRef<PendingHandle | null>(null);

	if (handleRef.current === null || handleRef.current.frame !== frame) {
		const prev = handleRef.current;
		if (prev !== null) {
			clearTimeout(prev.timeoutId);
			if (!prev.resolved) {
				try {
					continueRender(prev.handle);
				} catch {
					/* already resolved */
				}
			}
		}
		const newHandle = delayRender(`map-frame-${frame}`);
		const newTimeoutId = setTimeout(() => {
			if (handleRef.current?.handle === newHandle && !handleRef.current.resolved) {
				try {
					continueRender(newHandle);
				} catch {
					/* noop */
				}
				handleRef.current.resolved = true;
			}
		}, 25_000);
		handleRef.current = {
			handle: newHandle,
			frame,
			timeoutId: newTimeoutId,
			resolved: false,
		};
	}

	// ─── DETERMINISTIC CAMERA RIG ─────────────────────────────────────────
	// One continuous parametric camera, *not* a switch between hard phases.
	// Each parameter has its own easing window; windows intentionally overlap
	// phase boundaries so motion blends rather than starts/stops. Velocity is
	// always non-zero across boundaries — that's the "cinematic flow" feel.
	const viewState = useMemo(() => {
		// BEARING — a constant, extremely slow linear drift across the
		// *entire* composition. No ramp-in or ramp-out: the globe is never
		// perfectly still, even on the "held" frames. ~3°/sec at 60fps
		// = 30° of total rotation across the 10s comp. Subtle enough to
		// feel atmospheric rather than spinning.
		const ORBIT_RATE_DEG_PER_FRAME = 3 / 60;
		const bearing = -8 + frame * ORBIT_RATE_DEG_PER_FRAME;

		// POSITION + ZOOM — three overlapping sine-eased interpolations,
		// composed via nested lerps. Each next phase begins slightly before
		// the previous one ends, so motion blends rather than starts/stops.
		//   1. globe → South America        (0 → P1_END)
		//   2. South America → Colombia     (P2_END-20 → P3_ZOOM_END)
		//   3. Colombia close → pulled back (HOLD_END → ZOOM_OUT_END)
		const zoomInP = easeInOutQuart(getProgress(frame, 0, P1_END));
		const zoomToColP = easeInOutQuart(
			getProgress(frame, P2_END - 20, P3_ZOOM_END),
		);
		const zoomOutP = easeInOutQuart(getProgress(frame, HOLD_END, ZOOM_OUT_END));

		// Stage 1: composed position/zoom after the globe → S.America move.
		const lng1 = lerp(-30, SOUTH_AMERICA.lng, zoomInP);
		const lat1 = lerp(10, SOUTH_AMERICA.lat, zoomInP);
		const zoom1 = lerp(0.6, 3.0, zoomInP);

		// Stage 2: composed after the S.America → Colombia move.
		// Cap zoom at 4.8 — Mapbox transitions from globe to mercator between
		// zoom 5 and 6, which visibly warps the geometry. Staying below 5
		// keeps the projection pure-globe through the close-up.
		const lng2 = lerp(lng1, COLOMBIA.lng, zoomToColP);
		const lat2 = lerp(lat1, COLOMBIA.lat, zoomToColP);
		const zoom2 = lerp(zoom1, 4.8, zoomToColP);
		const pitch2 = lerp(0, 28, zoomToColP);

		// Stage 3: pull back to a regional framing (zoom 3.4) and ease the
		// pitch down so the wider view doesn't show the horizon awkwardly.
		// Position stays locked on Colombia.
		return {
			longitude: lng2,
			latitude: lat2,
			zoom: lerp(zoom2, 3.4, zoomOutP),
			pitch: lerp(pitch2, 18, zoomOutP),
			bearing,
		};
	}, [frame]);

	// ─── DECK.GL LAYER STACKS ─────────────────────────────────────────────
	// Two separate overlays:
	//   • interleavedLayers — rendered inside Mapbox's WebGL pass via
	//     `interleaved` mode. Uses Mapbox's projection directly so geo-
	//     anchored shapes (like the country border) stay perfectly glued
	//     to the basemap, even under globe projection.
	//   • overlayLayers — rendered on a separate canvas on top of Mapbox.
	//     Guaranteed visible (never occluded by atmosphere/terrain), ideal
	//     for markers/HUD that must always be on top.

	// Interleaved overlay is empty in this composition. Kept as an extension
	// point for future shapes that need to render *inside* Mapbox's WebGL
	// pass (e.g. anything that should clip to terrain or sit behind labels).
	const interleavedLayers = useMemo<Layer[]>(() => [], []);

	// Non-interleaved overlay reserved for future Deck.gl shapes. Border is
	// rendered via Mapbox-native line layers (see handleMapLoad below) so
	// its projection matches the basemap exactly — including bearing.
	const overlayLayers = useMemo<Layer[]>(() => [], []);

	// ─── OVERLAY READINESS ────────────────────────────────────────────────
	// Label and portrait are now Mapbox-native symbol layers. Both depend on
	// async resources: the AirForce font has to load before we can rasterize
	// the label, and the portrait JPG has to decode before we can mask it.
	// We track each resource and only register the Mapbox layers once both
	// the map *and* the resources are ready.
	const [overlaySetup, setOverlaySetup] = useState<{
		mapReady: boolean;
		fontReady: boolean;
		portraitCanvas: HTMLCanvasElement | null;
	}>({mapReady: false, fontReady: false, portraitCanvas: null});

	const fontDelayRef = useRef<number | null>(null);
	const portraitDelayRef = useRef<number | null>(null);

	useEffect(() => {
		fontDelayRef.current = delayRender('airforce-font');
		let mounted = true;
		document.fonts.ready
			.then(() => {
				if (!mounted) return;
				if (fontDelayRef.current !== null) {
					try {
						continueRender(fontDelayRef.current);
					} catch {
						/* noop */
					}
					fontDelayRef.current = null;
				}
				setOverlaySetup((s) => ({...s, fontReady: true}));
			})
			.catch(() => {
				if (fontDelayRef.current !== null) {
					try {
						continueRender(fontDelayRef.current);
					} catch {
						/* noop */
					}
					fontDelayRef.current = null;
				}
			});
		return () => {
			mounted = false;
		};
	}, []);

	useEffect(() => {
		portraitDelayRef.current = delayRender('portrait-image');
		let mounted = true;
		loadCircularPortraitCanvas(IMAGE_URL)
			.then((canvas) => {
				if (!mounted) return;
				if (portraitDelayRef.current !== null) {
					try {
						continueRender(portraitDelayRef.current);
					} catch {
						/* noop */
					}
					portraitDelayRef.current = null;
				}
				setOverlaySetup((s) => ({...s, portraitCanvas: canvas}));
			})
			.catch((err) => {
				// Surface failures in the Studio console so we can see why
				// the portrait isn't showing instead of failing silently.
				// eslint-disable-next-line no-console
				console.error('[AutoMap] portrait load failed:', err);
				if (portraitDelayRef.current !== null) {
					try {
						continueRender(portraitDelayRef.current);
					} catch {
						/* noop */
					}
					portraitDelayRef.current = null;
				}
			});
		return () => {
			mounted = false;
		};
	}, []);

	// ─── MAPBOX LIFECYCLE ─────────────────────────────────────────────────
	// Fog/atmosphere is defined in mapStyle/style.json — no overrides needed.
	// On load we register the Colombia border as a Mapbox-native source +
	// three stacked line layers (halo / mid / core). Using Mapbox's own
	// rendering means the border uses the *same* projection as the basemap
	// — bearing, pitch, and zoom all match exactly. No drift, no missing
	// rotation, fully attached to the map like every other overlay.
	const handleMapLoad = useCallback(() => {
		const map = mapRef.current?.getMap();
		if (!map) return;

		if (!map.getSource('colombia-border-src')) {
			map.addSource('colombia-border-src', {
				type: 'geojson',
				data: COLOMBIA_FEATURE,
			});
		}

		const lineDefaults = {
			source: 'colombia-border-src',
			layout: {
				'line-cap': 'round' as const,
				'line-join': 'round' as const,
			},
		};

		// Deep Glow stack — five line layers with geometrically increasing
		// blur radii and decreasing opacity. The exponential falloff is what
		// gives After Effects' Deep Glow plugin its smooth, bloomed feel.
		// Order matters: outermost halo added first (rendered behind), core
		// added last (on top).
		const glowLayers: Array<{
			id: string;
			color: string;
			width: number;
			blur: number;
			baseOpacity: number;
		}> = [
			// Outermost — very wide, very blurred, very faint, slight cool
			// tint so the bloom reads on bright satellite imagery.
			{id: 'colombia-border-glow-5', color: '#dde9ff', width: 96, blur: 40, baseOpacity: 0.18},
			// Outer bloom.
			{id: 'colombia-border-glow-4', color: '#ffffff', width: 64, blur: 24, baseOpacity: 0.28},
			// Mid bloom.
			{id: 'colombia-border-glow-3', color: '#ffffff', width: 36, blur: 12, baseOpacity: 0.45},
			// Inner bloom.
			{id: 'colombia-border-glow-2', color: '#ffffff', width: 18, blur: 5, baseOpacity: 0.7},
			// Sharp readable core.
			{id: 'colombia-border-glow-1', color: '#ffffff', width: 5, blur: 0, baseOpacity: 1.0},
		];

		glowLayers.forEach((l) => {
			if (!map.getLayer(l.id)) {
				map.addLayer({
					id: l.id,
					type: 'line',
					...lineDefaults,
					paint: {
						'line-color': l.color,
						'line-width': l.width,
						'line-blur': l.blur,
						'line-opacity': 0,
					},
				});
			}
		});

		// Flag map-ready so the overlay-image registration effect can fire
		// (once the font + portrait are also ready).
		setOverlaySetup((s) => ({...s, mapReady: true}));
	}, []);

	// ─── REGISTER LABEL + PORTRAIT AS MAPBOX SYMBOLS ───────────────────────
	// Runs once when map + font + portrait are all ready. Renders the
	// AirForce label to a canvas, adds both as Mapbox images, then attaches
	// a symbol layer per overlay anchored at a real geographic point. Symbol
	// layers use Mapbox's projection natively — bearing/pitch/zoom are
	// applied with zero async lag versus the basemap.
	useEffect(() => {
		if (!overlaySetup.mapReady || !overlaySetup.fontReady) return;
		if (!overlaySetup.portraitCanvas) return;
		const map = mapRef.current?.getMap();
		if (!map) return;

		const canvasToImageData = (
			canvas: HTMLCanvasElement,
			label: string,
		): ImageData | null => {
			if (!canvas.width || !canvas.height) {
				// eslint-disable-next-line no-console
				console.error(`[AutoMap] ${label} canvas has zero dimensions`);
				return null;
			}
			try {
				const ctx = canvas.getContext('2d');
				if (!ctx) return null;
				return ctx.getImageData(0, 0, canvas.width, canvas.height);
			} catch (err) {
				// eslint-disable-next-line no-console
				console.error(
					`[AutoMap] ${label} getImageData failed (canvas tainted?):`,
					err,
				);
				return null;
			}
		};

		// Render label canvas (font is now loaded → Canvas2D can use it).
		if (!map.hasImage('colombia-label-img')) {
			const labelCanvas = renderCountryLabelCanvas(
				'Colombia',
				"'AirForce', sans-serif",
			);
			const data = canvasToImageData(labelCanvas, 'label');
			if (data) map.addImage('colombia-label-img', data);
		}

		if (!map.hasImage('colombia-portrait-img')) {
			const data = canvasToImageData(overlaySetup.portraitCanvas, 'portrait');
			if (data) map.addImage('colombia-portrait-img', data);
		}

		if (!map.getSource('colombia-overlay-src')) {
			map.addSource('colombia-overlay-src', {
				type: 'geojson',
				data: {
					type: 'FeatureCollection',
					features: [
						{
							type: 'Feature',
							properties: {kind: 'label'},
							geometry: {
								type: 'Point',
								coordinates: [
									COUNTRY_LABEL_FIT.centerLng,
									COUNTRY_LABEL_FIT.centerLat,
								],
							},
						},
						{
							type: 'Feature',
							properties: {kind: 'portrait'},
							// Portrait sits above the country centroid — a fixed
							// geographic offset means it stays attached to the
							// map at the same place even as the camera rotates.
							geometry: {
								type: 'Point',
								coordinates: [
									COUNTRY_LABEL_FIT.centerLng,
									COUNTRY_LABEL_FIT.centerLat + 2.6,
								],
							},
						},
					],
				},
			});
		}

		if (!map.getLayer('colombia-label-layer')) {
			map.addLayer({
				id: 'colombia-label-layer',
				type: 'symbol',
				source: 'colombia-overlay-src',
				filter: ['==', ['get', 'kind'], 'label'],
				layout: {
					'icon-image': 'colombia-label-img',
					// Exponential base-2 stops derived from country bbox:
					// LABEL_BBOX_FRACTION × bbox_width drives the on-screen
					// text width at the reference zoom.
					'icon-size': [
						'interpolate',
						['exponential', 2],
						['zoom'],
						3,
						LABEL_ICON_SIZE_LOW,
						5,
						LABEL_ICON_SIZE_HIGH,
					],
					'icon-rotation-alignment': 'map',
					'icon-pitch-alignment': 'map',
					'icon-allow-overlap': true,
					'icon-ignore-placement': true,
				},
				paint: {'icon-opacity': 0},
			});
		}

		if (!map.getLayer('colombia-portrait-layer')) {
			map.addLayer({
				id: 'colombia-portrait-layer',
				type: 'symbol',
				source: 'colombia-overlay-src',
				filter: ['==', ['get', 'kind'], 'portrait'],
				layout: {
					'icon-image': 'colombia-portrait-img',
					'icon-size': [
						'interpolate',
						['exponential', 2],
						['zoom'],
						3,
						PORTRAIT_ICON_SIZE_LOW,
						5,
						PORTRAIT_ICON_SIZE_HIGH,
					],
					'icon-rotation-alignment': 'map',
					'icon-pitch-alignment': 'map',
					'icon-allow-overlap': true,
					'icon-ignore-placement': true,
				},
				paint: {'icon-opacity': 0},
			});
		}
	}, [overlaySetup]);

	// Per-frame opacity + slide-up entrance for label + portrait. Both
	// overlays start hidden + offset BELOW their final position, then drift
	// up while fading in over ENTRANCE_FRAMES using easeOutCine (a flat
	// anticipation hold → sharp lift → smooth settle — the curve gives the
	// "title card lands" feel).
	const lastLabelOpRef = useRef<number>(-1);
	const lastPortraitOpRef = useRef<number>(-1);
	// IMPORTANT: initialize to a finite "impossible" value so the first
	// comparison fires. Using NaN here silently skips the first
	// setLayoutProperty call — the icon stays at its default [0,0] forever
	// and the slide-up never plays.
	const lastLabelOffsetRef = useRef<number>(Number.NEGATIVE_INFINITY);
	const lastPortraitOffsetRef = useRef<number>(Number.NEGATIVE_INFINITY);

	useEffect(() => {
		const map = mapRef.current?.getMap();
		if (!map) return;
		if (!map.getLayer('colombia-label-layer')) return;
		if (!map.getLayer('colombia-portrait-layer')) return;

		const fadeOut = easeOutQuint(
			getProgress(frame, HIGHLIGHT_FADE_START, HIGHLIGHT_FADE_END),
		);

		// ── Entrance progress per overlay ──
		const labelT = easeOutExpo(
			getProgress(frame, TEXT_APPEAR_F, TEXT_APPEAR_F + ENTRANCE_FRAMES),
		);
		const portraitT = easeOutExpo(
			getProgress(frame, CIRCLE_APPEAR_F, CIRCLE_APPEAR_F + ENTRANCE_FRAMES),
		);

		// ── Opacity: cinematic fade-in × global fade-out ──
		const labelP = frame >= TEXT_APPEAR_F ? labelT * (1 - fadeOut) : 0;
		const portraitP =
			frame >= CIRCLE_APPEAR_F ? portraitT * (1 - fadeOut) : 0;

		const round = (v: number) => Math.round(v * 1000) / 1000;
		const rl = round(labelP);
		const rp = round(portraitP);
		if (Math.abs(rl - lastLabelOpRef.current) >= 1e-3) {
			map.setPaintProperty('colombia-label-layer', 'icon-opacity', rl);
			lastLabelOpRef.current = rl;
		}
		if (Math.abs(rp - lastPortraitOpRef.current) >= 1e-3) {
			map.setPaintProperty('colombia-portrait-layer', 'icon-opacity', rp);
			lastPortraitOpRef.current = rp;
		}

		// ── Slide-up: icon-offset is multiplied by icon-size internally.
		// To get a consistent screen-pixel slide regardless of zoom, divide
		// the target pixel distance by the current effective icon-size at
		// this zoom. SLIDE_PX target → final icon-offset Y at this zoom. ──
		const labelIconNow =
			LABEL_ICON_SIZE_AT_REF * 2 ** (viewState.zoom - REF_ZOOM);
		const portraitIconNow =
			PORTRAIT_ICON_SIZE_AT_REF * 2 ** (viewState.zoom - REF_ZOOM);

		// Before the entrance starts, hold at full slide (below). During
		// entrance, ease up. After entrance, sit at 0.
		const labelSlide =
			frame < TEXT_APPEAR_F
				? LABEL_SLIDE_PX
				: (1 - labelT) * LABEL_SLIDE_PX;
		const portraitSlide =
			frame < CIRCLE_APPEAR_F
				? PORTRAIT_SLIDE_PX
				: (1 - portraitT) * PORTRAIT_SLIDE_PX;

		const labelOffsetY = labelSlide / Math.max(labelIconNow, 0.0001);
		const portraitOffsetY = portraitSlide / Math.max(portraitIconNow, 0.0001);

		if (Math.abs(labelOffsetY - lastLabelOffsetRef.current) > 0.5) {
			map.setLayoutProperty('colombia-label-layer', 'icon-offset', [
				0,
				labelOffsetY,
			]);
			lastLabelOffsetRef.current = labelOffsetY;
		}
		if (Math.abs(portraitOffsetY - lastPortraitOffsetRef.current) > 0.5) {
			map.setLayoutProperty('colombia-portrait-layer', 'icon-offset', [
				0,
				portraitOffsetY,
			]);
			lastPortraitOffsetRef.current = portraitOffsetY;
		}
	}, [frame, viewState.zoom]);

	// Base opacities baked into the layer config above; the per-frame
	// useEffect multiplies these by the fade-in progress. Order matches
	// glowLayers so indexing stays clear.
	const BORDER_LAYER_IDS = [
		'colombia-border-glow-5',
		'colombia-border-glow-4',
		'colombia-border-glow-3',
		'colombia-border-glow-2',
		'colombia-border-glow-1',
	];
	const BORDER_BASE_OPACITY = [0.18, 0.28, 0.45, 0.7, 1.0];

	// Per-frame fade-in for the Deep Glow stack. setPaintProperty only fires
	// when the rounded fade progress changes, to avoid re-rendering layers
	// every frame (which can interact with Mapbox's internal LOD logic).
	const lastBorderOpacityRef = useRef<number>(-1);
	useEffect(() => {
		const map = mapRef.current?.getMap();
		if (!map) return;
		if (!map.getLayer(BORDER_LAYER_IDS[0])) return;

		let progress = 0;
		if (frame >= HIGHLIGHT_START) {
			const fadeIn = easeOutQuint(
				getProgress(frame, HIGHLIGHT_START, HIGHLIGHT_FULL),
			);
			// easeOutQuint also for the fade-out — produces a quick initial
			// dim followed by a long soft tail, which reads as a "letting
			// go" feel as the camera pulls away.
			const fadeOut = easeOutQuint(
				getProgress(frame, HIGHLIGHT_FADE_START, HIGHLIGHT_FADE_END),
			);
			progress = fadeIn * (1 - fadeOut);
		}

		const rounded = Math.round(progress * 1000) / 1000;
		if (Math.abs(rounded - lastBorderOpacityRef.current) < 1e-3) return;
		lastBorderOpacityRef.current = rounded;

		BORDER_LAYER_IDS.forEach((id, i) => {
			map.setPaintProperty(
				id,
				'line-opacity',
				BORDER_BASE_OPACITY[i] * rounded,
			);
		});
	}, [frame]);

	const handleMapIdle = useCallback(() => {
		const pending = handleRef.current;
		if (pending !== null && !pending.resolved) {
			try {
				continueRender(pending.handle);
			} catch {
				/* noop */
			}
			clearTimeout(pending.timeoutId);
			pending.resolved = true;
		}
	}, []);

	return (
		<AbsoluteFill style={{background: '#000'}}>
			<Map
				ref={mapRef}
				mapboxAccessToken={MAPBOX_TOKEN}
				mapStyle={MAP_STYLE}
				projection={{name: 'globe'}}
				longitude={viewState.longitude}
				latitude={viewState.latitude}
				zoom={viewState.zoom}
				pitch={viewState.pitch}
				bearing={viewState.bearing}
				onLoad={handleMapLoad}
				onIdle={handleMapIdle}
				interactive={false}
				attributionControl={false}
				antialias
				style={{width: '100%', height: '100%'}}
			>
				{/* Border + any other geo-anchored shapes go in the interleaved
				    overlay so they use Mapbox's globe projection directly and
				    stay glued to the basemap. */}
				<DeckGLOverlay interleaved layers={interleavedLayers} />
				{/* Markers / HUD-style overlays go in a non-interleaved overlay
				    so they always render on top, never hidden by atmosphere. */}
				<DeckGLOverlay layers={overlayLayers} />

				{/* Label and portrait are now rendered as Mapbox symbol layers
				    (see the registration effect above) — they use Mapbox's
				    own projection, so they stay glued to the basemap with
				    zero async lag versus viewState. */}
			</Map>
			{/* @font-face for the AirForce file in public/. Inlined so the
			    font is registered as soon as the component mounts. */}
			<style>{`
				@font-face {
					font-family: 'AirForce';
					src: url('${FONT_URL}') format('truetype');
					font-display: block;
				}
			`}</style>
		</AbsoluteFill>
	);
};
