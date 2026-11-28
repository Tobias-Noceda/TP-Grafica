import * as THREE from 'three';

// PBR texture sets from Poly Haven (CC0). Real-world size of one texture repetition, in metres.
const TEXTURE_SETS = {
	floorTiles: { path: 'textures/concrete_tiles_02/concrete_tiles_02', tileSize: 5.5 },
	metalPlate: { path: 'textures/metal_plate_02/metal_plate_02', tileSize: 2 },
	// Ship hull: worn painted panels. The diffuse is a desaturated, brightened copy of the original blue paint so the
	// hull colours (off-white, red) come from the material tint. Real size 2.5 m, shown smaller so seams show on the hull.
	hullPanel: { path: 'textures/blue_metal_plate/blue_metal_plate', tileSize: 1.2 },
};

/**
 * Loads a Poly Haven texture set: diffuse, OpenGL normal map and ARM (AO / roughness / metalness packed in RGB).
 */
function loadTextureSet(loader, { path }, maxAnisotropy) {
	const load = (suffix, colorSpace) => loadTexture(loader, `${path}_${suffix}_1k.jpg`, colorSpace, maxAnisotropy);
	const arm = load('arm', THREE.NoColorSpace);
	return {
		map: load('diff', THREE.SRGBColorSpace),
		normalMap: load('nor_gl', THREE.NoColorSpace),
		aoMap: arm,
		roughnessMap: arm,
		metalnessMap: arm,
	};
}

/** One repeating texture of a set. */
function loadTexture(loader, url, colorSpace, maxAnisotropy) {
	const texture = loader.load(url);
	texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
	texture.anisotropy = maxAnisotropy;
	texture.colorSpace = colorSpace;
	return texture;
}

/**
 * Ship hull maps: colour and normal only. The set's roughness (≈ 0.3) is too glossy for the matte hull (D-003), so the
 * materials keep a scalar roughness.
 */
function loadHullMaps(loader, { path }, maxAnisotropy) {
	return {
		map: loadTexture(loader, `${path}_diff_1k.jpg`, THREE.SRGBColorSpace, maxAnisotropy),
		normalMap: loadTexture(loader, `${path}_nor_gl_1k.jpg`, THREE.NoColorSpace, maxAnisotropy),
	};
}

/**
 * Builds the shared material library used by the hangar.
 * Textured materials expect world-scale UVs (see `setBoxProjectedUVs`), with `tileSize` metres per repetition.
 */
export function createMaterials(renderer) {
	const loader = new THREE.TextureLoader();
	const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
	const floorTiles = loadTextureSet(loader, TEXTURE_SETS.floorTiles, maxAnisotropy);
	const metalPlate = loadTextureSet(loader, TEXTURE_SETS.metalPlate, maxAnisotropy);
	const hullMaps = loadHullMaps(loader, TEXTURE_SETS.hullPanel, maxAnisotropy);

	return {
		tileSizes: {
			floor: TEXTURE_SETS.floorTiles.tileSize,
			metal: TEXTURE_SETS.metalPlate.tileSize,
			// Ship meshes with these materials need metric UVs (`uvTileSize` in the sweeps, `setBoxProjectedUVs`)
			hull: TEXTURE_SETS.hullPanel.tileSize,
		},

		// Polished floor: low roughness so the lamps leave long reflections like in the reference
		floor: new THREE.MeshStandardMaterial({
			...floorTiles,
			color: 0x6f747b,
			roughness: 0.3,
			metalness: 0.2,
			envMapIntensity: 1.0,
		}),

		wall: new THREE.MeshStandardMaterial({
			...metalPlate,
			color: 0x8c99a8,
			roughness: 1,
			metalness: 1,
			envMapIntensity: 0.9,
		}),

		darkMetal: new THREE.MeshStandardMaterial({
			...metalPlate,
			color: 0x4f5965,
			roughness: 0.9,
			metalness: 1,
			envMapIntensity: 0.7,
		}),

		trim: new THREE.MeshStandardMaterial({
			color: 0xd99a1e,
			roughness: 0.45,
			metalness: 0.4,
		}),

		rubber: new THREE.MeshStandardMaterial({
			color: 0x141414,
			roughness: 0.65,
			metalness: 0,
		}),

		// Ship: painted hull with colour and normal maps; metals untextured
		// Matte paint: the hull faces are flat, so a glossy finish reflects the lamps and environment on a whole face.
		// Off-white rather than white: under the shadow spot a brighter albedo goes past the bloom threshold and burns.
		hullPaint: new THREE.MeshStandardMaterial({
			...hullMaps,
			color: 0xaeaca6,
			roughness: 0.9,
			metalness: 0,
			envMapIntensity: 0.25,
		}),

		hullRed: new THREE.MeshStandardMaterial({
			...hullMaps,
			color: 0x96201a,
			roughness: 0.9,
			metalness: 0,
			envMapIntensity: 0.25,
		}),

		hullDark: new THREE.MeshStandardMaterial({
			color: 0x2b2f35,
			roughness: 0.6,
			metalness: 0.7,
		}),

		chrome: new THREE.MeshStandardMaterial({
			color: 0xb4b8be,
			roughness: 0.35,
			metalness: 1,
			envMapIntensity: 0.7,
		}),

		gunMetal: new THREE.MeshStandardMaterial({
			color: 0x3a3e44,
			roughness: 0.4,
			metalness: 0.85,
		}),

		flightSuit: new THREE.MeshStandardMaterial({
			color: 0xd9622b,
			roughness: 0.85,
			metalness: 0,
		}),

		glass: new THREE.MeshStandardMaterial({
			color: 0x9fc4e0,
			// The studio environment map has very bright panels; keep its reflection faint on the flat canopy faces
			roughness: 0.1,
			metalness: 0,
			transparent: true,
			opacity: 0.3,
			depthWrite: false,
			side: THREE.DoubleSide,
			envMapIntensity: 0.35,
		}),

		// Cockpit instrument panel: canvas texture, its screens and lamps also drive the emissive glow
		dashboard: createDashboardMaterial(maxAnisotropy),

		lampWarm: new THREE.MeshStandardMaterial({
			color: 0x000000,
			emissive: 0xffc68a,
			emissiveIntensity: 6,
		}),

		lampCool: new THREE.MeshStandardMaterial({
			color: 0x000000,
			emissive: 0x6fe8ff,
			emissiveIntensity: 4,
		}),

		// Engine throat glow (exhaust zone of the thrusters), picked up by the bloom pass
		exhaust: new THREE.MeshStandardMaterial({
			color: 0x000000,
			emissive: 0xff4a1c,
			emissiveIntensity: 4.5,
		}),
	};
}

// Dashboard texture size (px) and the face it covers (m), so the drawing keeps the panel's aspect
const DASH = { width: 1024, height: 410 };

/**
 * Instrument panel drawn on a canvas: dark bezel, a radar and a bar-graph screen, two round gauges, a row of switches
 * and a status lamp. The same texture is the colour map and, dimmed, the emissive map, so the screens glow while the
 * bezel stays dark.
 */
function createDashboardMaterial(maxAnisotropy) {
	const canvas = document.createElement('canvas');
	canvas.width = DASH.width;
	canvas.height = DASH.height;
	const ctx = canvas.getContext('2d');
	const { width: W, height: H } = DASH;

	// Bezel: dark panel with a lighter inset border and screw heads
	ctx.fillStyle = '#1c2026';
	ctx.fillRect(0, 0, W, H);
	ctx.strokeStyle = '#3a414b';
	ctx.lineWidth = 10;
	ctx.strokeRect(12, 12, W - 24, H - 24);
	ctx.fillStyle = '#59616c';
	for (const [x, y] of [
		[30, 30],
		[W - 30, 30],
		[30, H - 30],
		[W - 30, H - 30],
	]) {
		ctx.beginPath();
		ctx.arc(x, y, 7, 0, Math.PI * 2);
		ctx.fill();
	}

	const screen = (x, y, w, h) => {
		ctx.fillStyle = '#04151c';
		ctx.fillRect(x, y, w, h);
		ctx.strokeStyle = '#0a3a48';
		ctx.lineWidth = 4;
		ctx.strokeRect(x, y, w, h);
	};

	// Left screen: radar with range rings, a sweep wedge and contacts
	screen(60, 60, 300, 230);
	const rx = 210;
	const ry = 175;
	ctx.strokeStyle = '#2fd2ff';
	ctx.lineWidth = 2;
	for (const r of [35, 70, 100]) {
		ctx.beginPath();
		ctx.arc(rx, ry, r, 0, Math.PI * 2);
		ctx.stroke();
	}
	ctx.beginPath();
	ctx.moveTo(rx - 105, ry);
	ctx.lineTo(rx + 105, ry);
	ctx.moveTo(rx, ry - 105);
	ctx.lineTo(rx, ry + 105);
	ctx.stroke();
	const sweep = ctx.createRadialGradient(rx, ry, 0, rx, ry, 100);
	sweep.addColorStop(0, 'rgba(111, 232, 255, 0.7)');
	sweep.addColorStop(1, 'rgba(111, 232, 255, 0.1)');
	ctx.fillStyle = sweep;
	ctx.beginPath();
	ctx.moveTo(rx, ry);
	ctx.arc(rx, ry, 100, -Math.PI / 2, -Math.PI / 6);
	ctx.closePath();
	ctx.fill();
	ctx.fillStyle = '#ffb347';
	for (const [dx, dy] of [
		[40, -55],
		[-60, 20],
		[25, 50],
	]) {
		ctx.fillRect(rx + dx - 4, ry + dy - 4, 8, 8);
	}

	// Right screen: bar graph and a status readout
	screen(W - 360, 60, 300, 230);
	const bars = [0.8, 0.55, 0.95, 0.4, 0.7, 0.6];
	bars.forEach((level, i) => {
		const h = 140 * level;
		ctx.fillStyle = level > 0.9 ? '#ff7a4d' : '#6fe8ff';
		ctx.fillRect(W - 335 + i * 45, 230 - h, 30, h);
	});
	ctx.fillStyle = '#6fe8ff';
	ctx.font = 'bold 26px monospace';
	ctx.fillText('SYS OK', W - 335, 270);

	// Centre: two round gauges with needles
	const gauge = (x, y, value) => {
		ctx.fillStyle = '#0b0d10';
		ctx.beginPath();
		ctx.arc(x, y, 62, 0, Math.PI * 2);
		ctx.fill();
		ctx.strokeStyle = '#c9ced6';
		ctx.lineWidth = 4;
		ctx.stroke();
		ctx.lineWidth = 3;
		for (let k = 0; k <= 8; k++) {
			const a = Math.PI * (0.75 + (1.5 * k) / 8);
			ctx.beginPath();
			ctx.moveTo(x + Math.cos(a) * 48, y + Math.sin(a) * 48);
			ctx.lineTo(x + Math.cos(a) * 58, y + Math.sin(a) * 58);
			ctx.stroke();
		}
		const a = Math.PI * (0.75 + 1.5 * value);
		ctx.strokeStyle = '#ff9a3c';
		ctx.lineWidth = 5;
		ctx.beginPath();
		ctx.moveTo(x, y);
		ctx.lineTo(x + Math.cos(a) * 50, y + Math.sin(a) * 50);
		ctx.stroke();
	};
	gauge(W / 2 - 75, 130, 0.65);
	gauge(W / 2 + 75, 130, 0.35);

	// Bottom: row of switches and the warm status lamp
	const colours = ['#6fe8ff', '#6fe8ff', '#ff5a3c', '#6fe8ff', '#7dff8a', '#6fe8ff', '#ff5a3c', '#7dff8a'];
	colours.forEach((colour, i) => {
		const x = 120 + i * 85;
		ctx.fillStyle = '#2b3038';
		ctx.fillRect(x, 320, 50, 50);
		ctx.fillStyle = colour;
		ctx.fillRect(x + 12, 330, 26, 12);
	});
	ctx.fillStyle = '#ffc68a';
	ctx.beginPath();
	ctx.arc(W / 2, 250, 16, 0, Math.PI * 2);
	ctx.fill();

	const texture = new THREE.CanvasTexture(canvas);
	texture.colorSpace = THREE.SRGBColorSpace;
	texture.anisotropy = maxAnisotropy;

	return new THREE.MeshStandardMaterial({
		map: texture,
		emissiveMap: texture,
		emissive: 0xffffff,
		emissiveIntensity: 0.9,
		roughness: 0.5,
		metalness: 0.2,
	});
}
