import {Config} from '@remotion/cli/config';

// ─── HEADLESS WEBGL RENDERING ──────────────────────────────────────────────
// 'angle' routes Chromium's WebGL through ANGLE, which translates to the
// host's native graphics API (Metal on macOS, D3D on Windows, Vulkan/GL on
// Linux). This gives Mapbox GL the hardware-accelerated context it needs
// for terrain meshes and atmosphere shaders to render at full fidelity.
//
// If you see GL_INVALID_OPERATION errors or a black canvas on a particular
// machine, switch to 'swangle' (software ANGLE / CPU rasterization) — slower
// but driver-agnostic. The render:swangle npm script exposes this.
Config.setChromiumOpenGlRenderer('angle');

// Map tiles + DEM raster + glyph fonts all load over HTTPS from Mapbox's CDN
// on every frame. Allow generous headroom for the slowest frame to settle.
Config.setDelayRenderTimeoutInMilliseconds(60_000);

// WebGL contexts are heavy on VRAM. Rendering concurrent frames in parallel
// puppeteer tabs reliably corrupts the output (texture bleed, blank frames).
// Force serial rendering.
Config.setConcurrency(1);

// JPEG is ~3x faster to encode than PNG. The composition has no transparency,
// so lossless is wasted. 95% quality is visually indistinguishable.
Config.setVideoImageFormat('jpeg');
Config.setJpegQuality(95);

// H.264 + yuv420p is the most universally compatible MP4 codec.
Config.setCodec('h264');
Config.setPixelFormat('yuv420p');

Config.setOverwriteOutput(true);

// mapbox-gl v3 ships as ESM with bare `.js` imports that Node ESM strict mode
// rejects. Loosening `fullySpecified` on .mjs/.js lets webpack resolve them.
Config.overrideWebpackConfig((config) => ({
	...config,
	module: {
		...config.module,
		rules: [
			...(config.module?.rules ?? []),
			{
				test: /\.m?js$/,
				resolve: {fullySpecified: false},
			},
		],
	},
}));
