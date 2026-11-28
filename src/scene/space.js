import * as THREE from 'three';
import { ImprovedNoise } from 'three/examples/jsm/math/ImprovedNoise.js';

// Seen through the hangar opening (+z), low and to the left like in the reference art.
// Looking towards +z, screen-left is +x.
const PLANET = {
	radius: 700,
	position: new THREE.Vector3(520, -380, 950),
	rotationSpeed: 0.004, // rad/s
};

const STARS_RADIUS = 3000;

// Direction from the planet towards its sun, in world space
const SUN_DIRECTION = new THREE.Vector3(-0.7, 0.45, -0.55).normalize();

/**
 * Builds everything outside the hangar: sky panorama, starfield, gas giant and its atmosphere.
 * Returns the group, the `background` texture (set it as `scene.background`) and an `update(dt)` function for the slow
 * planet rotation.
 */
export function buildSpace() {
	const space = new THREE.Group();
	space.name = 'space';

	space.add(buildStarfield(6000, 1.2, 0.7));
	space.add(buildStarfield(600, 2.4, 1.0));

	const planet = buildPlanet();
	space.add(planet);

	return {
		group: space,
		background: generateSkyTexture(),
		update(dt) {
			planet.userData.surface.rotation.y += PLANET.rotationSpeed * dt;
		},
	};
}

// Planet light: tinted with the gas giant's warm bands, low intensity because the walls do not block it
const PLANET_LIGHT = { color: 0xc8b8e8, intensity: 0.25, elevation: THREE.MathUtils.degToRad(32), distance: 40 };

/**
 * Exterior light reflected by the planet: a `DirectionalLight` coming in through the hangar opening. It keeps the
 * planet's horizontal heading (+x, +z) but is raised above the horizon: the real planet sits below the hangar and
 * would only light the ceiling from underneath, never the floor or the ship. Casts no shadows (the ceiling spot does).
 * Returns the light; its target is at the origin (the platform) and must be added to the scene too.
 */
export function buildPlanetLight() {
	const { color, intensity, elevation, distance } = PLANET_LIGHT;
	const heading = new THREE.Vector3(PLANET.position.x, 0, PLANET.position.z).normalize();
	const direction = heading.multiplyScalar(Math.cos(elevation)).setY(Math.sin(elevation));

	const light = new THREE.DirectionalLight(color, intensity);
	light.name = 'planet-light';
	light.position.copy(direction.multiplyScalar(distance));
	light.target.position.set(0, 0, 0);
	return light;
}

/**
 * One star layer: `count` points spread uniformly on a radius-3000 sphere, with a fixed screen size (no size
 * attenuation) and slightly varied colours.
 */
function buildStarfield(count, size, brightness) {
	const positions = new Float32Array(count * 3);
	const colors = new Float32Array(count * 3);
	const direction = new THREE.Vector3();
	const color = new THREE.Color();

	for (let i = 0; i < count; i++) {
		direction.randomDirection().multiplyScalar(STARS_RADIUS);
		direction.toArray(positions, i * 3);

		// Mostly white stars with a few bluish and warm ones
		const hue = Math.random() < 0.5 ? 0.6 : 0.1;
		color.setHSL(hue, Math.random() * 0.35, brightness * (0.45 + Math.random() * 0.55));
		color.toArray(colors, i * 3);
	}

	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
	geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));

	const material = new THREE.PointsMaterial({
		size,
		sizeAttenuation: false,
		vertexColors: true,
		depthWrite: false,
	});

	const stars = new THREE.Points(geometry, material);
	stars.name = 'stars';
	return stars;
}

/** Gas giant: sphere with the generated equirectangular texture and its own sun direction, plus the additive fresnel atmosphere shell. */
function buildPlanet() {
	const planet = new THREE.Group();
	planet.name = 'planet';
	planet.position.copy(PLANET.position);
	// Tilt the rotation axis so the bands cross the opening diagonally
	planet.rotation.set(0.35, 0, 0.45);

	const surface = new THREE.Mesh(
		new THREE.SphereGeometry(PLANET.radius, 128, 64),
		new THREE.ShaderMaterial({
			uniforms: {
				map: { value: generateGasGiantTexture(2048, 1024) },
				sunDirection: { value: SUN_DIRECTION },
				rimColor: { value: new THREE.Color(0x58d6ff) },
			},
			vertexShader: SURFACE_VERTEX,
			fragmentShader: SURFACE_FRAGMENT,
		})
	);
	planet.add(surface);

	const atmosphere = new THREE.Mesh(
		new THREE.SphereGeometry(PLANET.radius * 1.035, 128, 64),
		new THREE.ShaderMaterial({
			uniforms: {
				sunDirection: { value: SUN_DIRECTION },
				glowColor: { value: new THREE.Color(0x4fd0ff) },
			},
			vertexShader: ATMOSPHERE_VERTEX,
			fragmentShader: ATMOSPHERE_FRAGMENT,
			side: THREE.BackSide,
			blending: THREE.AdditiveBlending,
			transparent: true,
			depthWrite: false,
		})
	);
	planet.add(atmosphere);

	planet.userData.surface = surface;
	return planet;
}

// Sky panorama: a faint Milky Way band (tilted great circle), nebula clouds and a dense field of faint stars
const SKY = {
	size: [4096, 2048], // star layer: one texel ≈ 1.8 px on screen at the default fov
	cloudSize: [1024, 512], // clouds are smooth, so they are computed small and upscaled
	bandNormal: new THREE.Vector3(0.35, 0.85, -0.4).normalize(),
	bandWidth: 0.22,
	stars: 9000,
};

/**
 * Background sky as an equirectangular panorama (`EquirectangularReflectionMapping`), the "skybox" of the scene.
 *
 * - Clouds and the Milky Way band are 3D noise sampled on the unit sphere (like the planet), so there is no seam. They
 *   are computed on a small canvas and upscaled with smoothing.
 * - Thousands of faint 1-texel stars are scattered uniformly on the sphere (not per pixel, which would crowd the
 *   poles), denser inside the band.
 * - The brighter `THREE.Points` stars stay in front of it for crisp points at any resolution.
 */
function generateSkyTexture() {
	const noise = new ImprovedNoise();
	const fbm = (x, y, z, octaves) => {
		let sum = 0;
		let amplitude = 0.5;
		let frequency = 1;
		for (let o = 0; o < octaves; o++) {
			sum += amplitude * noise.noise(x * frequency, y * frequency, z * frequency);
			frequency *= 2;
			amplitude *= 0.5;
		}
		return sum;
	};

	// Clouds and band on the small canvas
	const [cloudW, cloudH] = SKY.cloudSize;
	const clouds = document.createElement('canvas');
	clouds.width = cloudW;
	clouds.height = cloudH;
	const cloudContext = clouds.getContext('2d');
	const cloudImage = cloudContext.createImageData(cloudW, cloudH);

	const deep = new THREE.Color(0x03040b);
	const nebulaBlue = new THREE.Color(0x2a4f8f);
	const nebulaViolet = new THREE.Color(0x6a3088);
	const bandColor = new THREE.Color(0xa8a2c4);
	const nebula = new THREE.Color();
	const color = new THREE.Color();
	const direction = new THREE.Vector3();

	for (let py = 0; py < cloudH; py++) {
		const theta = ((py + 0.5) / cloudH) * Math.PI;
		const y = Math.cos(theta);
		const ring = Math.sin(theta);
		for (let px = 0; px < cloudW; px++) {
			const phi = ((px + 0.5) / cloudW) * Math.PI * 2;
			direction.set(ring * Math.cos(phi), y, ring * Math.sin(phi));
			const { x, z } = direction;

			const density = THREE.MathUtils.clamp(fbm(x * 2.2 + 7, y * 2.2, z * 2.2, 4) * 1.8 + 0.1, 0, 1);
			const hue = THREE.MathUtils.clamp(fbm(x * 1.3, y * 1.3 + 4, z * 1.3, 2) + 0.5, 0, 1);
			const across = direction.dot(SKY.bandNormal) / SKY.bandWidth;
			const band = Math.exp(-across * across) * THREE.MathUtils.clamp(0.55 + fbm(x * 6, y * 6, z * 6, 3), 0, 1);

			nebula.copy(nebulaBlue).lerp(nebulaViolet, hue);
			color
				.copy(deep)
				.lerp(nebula, density * 0.7)
				.lerp(bandColor, band * 0.45);

			const offset = (py * cloudW + px) * 4;
			cloudImage.data[offset] = color.r * 255;
			cloudImage.data[offset + 1] = color.g * 255;
			cloudImage.data[offset + 2] = color.b * 255;
			cloudImage.data[offset + 3] = 255;
		}
	}
	cloudContext.putImageData(cloudImage, 0, 0);

	// Full-size canvas: upscaled clouds, then the stars
	const [width, height] = SKY.size;
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	context.imageSmoothingEnabled = true;
	context.imageSmoothingQuality = 'high';
	context.drawImage(clouds, 0, 0, width, height);
	const image = context.getImageData(0, 0, width, height);
	const data = image.data;

	for (let i = 0; i < SKY.stars; i++) {
		direction.randomDirection();
		const inBand = Math.exp(-((direction.dot(SKY.bandNormal) / SKY.bandWidth) ** 2));
		if (Math.random() > 0.35 + 0.65 * inBand) continue;
		const u = (Math.atan2(direction.z, direction.x) / (Math.PI * 2) + 1) % 1;
		const v = Math.acos(direction.y) / Math.PI;
		const offset = (Math.min(height - 1, Math.floor(v * height)) * width + Math.floor(u * width)) * 4;
		const level = 70 + Math.random() * 130;
		const warm = Math.random() < 0.3;
		data[offset] = Math.max(data[offset], level);
		data[offset + 1] = Math.max(data[offset + 1], warm ? level * 0.92 : level);
		data[offset + 2] = Math.max(data[offset + 2], warm ? level * 0.8 : level);
	}
	context.putImageData(image, 0, 0);

	const texture = new THREE.CanvasTexture(canvas);
	texture.mapping = THREE.EquirectangularReflectionMapping;
	texture.colorSpace = THREE.SRGBColorSpace;
	return texture;
}

/**
 * Equirectangular gas giant texture: latitude bands distorted by domain-warped 3D Perlin noise,
 * mapped to a purple / magenta / gold palette. Noise is sampled on the unit sphere so the seam is continuous.
 */
function generateGasGiantTexture(width, height) {
	const noise = new ImprovedNoise();
	const fbm = (x, y, z, octaves) => {
		let sum = 0;
		let amplitude = 0.5;
		let frequency = 1;
		for (let o = 0; o < octaves; o++) {
			sum += amplitude * noise.noise(x * frequency, y * frequency, z * frequency);
			frequency *= 2;
			amplitude *= 0.5;
		}
		return sum;
	};

	const palette = [
		[0.0, new THREE.Color(0x0e0620)],
		[0.35, new THREE.Color(0x3a1a63)],
		[0.6, new THREE.Color(0x7a3a8c)],
		[0.78, new THREE.Color(0xb25a78)],
		[0.9, new THREE.Color(0xe0964e)],
		[1.0, new THREE.Color(0xf4d9a4)],
	];
	const sample = new THREE.Color();
	const ramp = (t) => {
		for (let i = 1; i < palette.length; i++) {
			const [t1, c1] = palette[i];
			if (t <= t1) {
				const [t0, c0] = palette[i - 1];
				return sample.copy(c0).lerp(c1, (t - t0) / (t1 - t0));
			}
		}
		return sample.copy(palette[palette.length - 1][1]);
	};

	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	const image = context.createImageData(width, height);

	for (let py = 0; py < height; py++) {
		const theta = ((py + 0.5) / height) * Math.PI;
		const y = Math.cos(theta);
		const ring = Math.sin(theta);

		for (let px = 0; px < width; px++) {
			const phi = ((px + 0.5) / width) * Math.PI * 2;
			const x = ring * Math.cos(phi);
			const z = ring * Math.sin(phi);

			const warp = fbm(x * 1.8 + 3.1, y * 1.8, z * 1.8, 3);
			const turbulence = fbm(x * 3.5, y * 9 + warp * 2.5, z * 3.5, 4);
			const band = y * 6 + warp * 2.2 + turbulence * 1.4;
			const detail = fbm(x * 12, y * 24, z * 12, 2) * 0.12;
			const t = THREE.MathUtils.clamp(0.5 + 0.5 * Math.sin(band * 2.4) + detail, 0, 1);

			const color = ramp(t);
			const offset = (py * width + px) * 4;
			image.data[offset] = color.r * 255;
			image.data[offset + 1] = color.g * 255;
			image.data[offset + 2] = color.b * 255;
			image.data[offset + 3] = 255;
		}
	}
	context.putImageData(image, 0, 0);

	const texture = new THREE.CanvasTexture(canvas);
	texture.colorSpace = THREE.SRGBColorSpace;
	texture.anisotropy = 8;
	return texture;
}

const SURFACE_VERTEX = /* glsl */ `
	varying vec2 vUv;
	varying vec3 vWorldNormal;
	varying vec3 vViewDirection;

	void main() {
		vUv = uv;
		vec4 worldPosition = modelMatrix * vec4(position, 1.0);
		vWorldNormal = normalize(mat3(modelMatrix) * normal);
		vViewDirection = normalize(cameraPosition - worldPosition.xyz);
		gl_Position = projectionMatrix * viewMatrix * worldPosition;
	}
`;

const SURFACE_FRAGMENT = /* glsl */ `
	uniform sampler2D map;
	uniform vec3 sunDirection;
	uniform vec3 rimColor;

	varying vec2 vUv;
	varying vec3 vWorldNormal;
	varying vec3 vViewDirection;

	void main() {
		vec3 normal = normalize(vWorldNormal);
		vec3 albedo = texture2D(map, vUv).rgb;

		float sunAngle = dot(normal, sunDirection);
		float daylight = smoothstep(-0.15, 0.5, sunAngle);
		float fresnel = pow(1.0 - max(dot(normal, normalize(vViewDirection)), 0.0), 6.0);

		vec3 color = albedo * (0.02 + 0.85 * daylight);
		color += rimColor * fresnel * daylight * 0.8;

		gl_FragColor = vec4(color, 1.0);

		#include <tonemapping_fragment>
		#include <colorspace_fragment>
	}
`;

const ATMOSPHERE_VERTEX = /* glsl */ `
	varying vec3 vWorldNormal;
	varying vec3 vViewDirection;

	void main() {
		vec4 worldPosition = modelMatrix * vec4(position, 1.0);
		vWorldNormal = normalize(mat3(modelMatrix) * normal);
		vViewDirection = normalize(cameraPosition - worldPosition.xyz);
		gl_Position = projectionMatrix * viewMatrix * worldPosition;
	}
`;

const ATMOSPHERE_FRAGMENT = /* glsl */ `
	uniform vec3 sunDirection;
	uniform vec3 glowColor;

	varying vec3 vWorldNormal;
	varying vec3 vViewDirection;

	void main() {
		// Back faces of a slightly larger shell. limb goes from 0 at the shell silhouette to ~0.26 where the view ray
		// grazes the planet surface (sqrt(1 - (1 / 1.035)^2)), so the glow is brightest at the planet and fades outwards
		vec3 normal = normalize(vWorldNormal);
		float limb = dot(-normal, normalize(vViewDirection));
		float halo = pow(clamp(limb / 0.26, 0.0, 1.0), 3.0);
		float daylight = smoothstep(-0.3, 0.6, dot(normal, sunDirection));

		gl_FragColor = vec4(glowColor * halo * (0.15 + 1.8 * daylight), 1.0);

		#include <tonemapping_fragment>
		#include <colorspace_fragment>
	}
`;
