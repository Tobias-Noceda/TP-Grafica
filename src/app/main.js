import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

import { createMaterials } from './materials.js';
import { buildHangar } from '../hangar/hangar.js';
import { buildPlatform } from '../hangar/platform.js';
import { buildPlanetLight, buildSpace } from '../scene/space.js';
import { buildFuselage } from '../parts/fuselage.js';
import { createLoadout, PART_KINDS } from './loadout.js';
import { createFloorLayout } from './layout.js';
import { createMenu } from './menu.js';
import { createCameras } from './cameras.js';
import { setupShadows } from './shadows.js';
import { buildCrane } from './crane.js';
import { createAssembly } from './assembly.js';
import { createFlight } from './flight.js';
import { createHelp } from '../ui/help.js';

let container, renderer, scene, cameras, renderPass, composer, bloomPass, space, fuselage, loadout, shadows, menu;
let crane, layout, assembly, platform, flight, hud;
let generate, reset, complete, togglePause, setInteriorLights;
let fireTimer = 0; // s left during which firing keeps re-rendering the shadows (minigun rotor turning)
let triggerHeld = false; // P held down: automatic fire
let nextShot = 0; // s until the next automatic shot
const FIRE_INTERVAL = 0.15; // s between shots while P is held (the minigun turns one barrel in 0.12 s)
// 'preview' (live edits), 'assembling' (sequence running or paused), 'flight' (assembled ship: ramp opens, then it
// drives off the platform and flies; P fires)
let mode = 'preview';
let paused = false;
const clock = new THREE.Clock();

// Ship configuration edited by the menu
const config = {
	wing: { variant: 'xwing', params: { ...PART_KINDS.wing.xwing.defaults } },
	weapon: { variant: 'machineGun', hardpoint: 'nose' },
	thruster: { variant: 'rearEngine', hardpoint: 'rear' },
	view: { camera: 0, shadows: 'low', lights: true },
	// Where the pieces are (preview only), sequence speed (x1, x2, x4) and a status line for the menu
	assembly: { layout: 'ship', speed: 1, status: 'Idle' },
};

// Toggle animations: `t` moves towards `target` in `duration` seconds and is applied with easing.
// Gear: 0 = retracted, 1 = deployed (T). Wings: 0 = closed, 1 = open in X (O); parked closed.
const gear = { t: 1, target: 1, duration: 2 };
const wingFold = { t: 0, target: 0, duration: 1.2 };
// Platform ramp: 0 = closed, 1 = open down to the floor. Opens when the assembly ends; the flight starts once it is down
const ramp = { t: 0, target: 0, duration: 3 };

// Flight controls (once the ramp is down): W/S throttle, A/D steer on the ground and roll in the air, the mouse aims.
// Camera 6 (first person) also walks with WASD, so the ship ignores them while it is active
const flightKeys = new Set();
const FLIGHT_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
const stick = { x: 0, y: 0 }; // mouse virtual stick, NDC: pointer offset from the screen centre
const STICK_DEADZONE = 0.08;
let flashTimer = 0; // s left showing the HUD flash message

// Arrow keys drive the crane in the horizontal plane: left/right along x (left = +x, as seen from the hangar camera),
// up/down along z (up = +z, towards the opening). No manual hoist: only the assembly raises and lowers the magnet
const CRANE_KEYS = {
	ArrowLeft: ['x', 1],
	ArrowRight: ['x', -1],
	ArrowUp: ['z', 1],
	ArrowDown: ['z', -1],
};
const craneKeys = new Set();

// Controls help (H): one row per control, keys between backticks (src/ui/help.js)
const APP_HELP = [
	{
		heading: 'Cameras',
		rows: [
			['`1` … `7`', '1 Hangar · 2 Ship · 3 Crane · 4 Pilot · 5 Chase · 6 Walk · 7 Magnet'],
			['`C`', 'Next camera'],
			['Drag · wheel', 'Orbit / look around (pilot, magnet) · zoom'],
			['Double-click', 'Look ahead again (pilot, magnet)'],
		],
	},
	{
		heading: 'Assembly',
		rows: [
			['Menu → Assembly', 'Generate starts the crane · Complete · Reset · speed'],
			['`Space`', 'Pause / resume the assembly'],
			['`←` `→` `↑` `↓`', 'Drive the crane (when the assembly is not running)'],
		],
	},
	{
		heading: 'Ship',
		rows: [
			['`O`', 'Open / close the wings (X-wing S-foils)'],
			['`T`', 'Landing gear up / down'],
			['`P`', 'Fire every gun, hold for automatic (after assembly)'],
		],
	},
	{
		heading: 'Flight (after assembly, once the ramp is down)',
		rows: [
			['`W` / `S`', 'Throttle up / down (brake, reverse on the ground)'],
			['`A` / `D`', 'Steer on the ground · roll in the air'],
			['Mouse', 'Aim the nose, once past the hangar opening'],
			['`T`', 'Gear: only outside the hangar'],
			['Menu → Reset', 'Bring the ship back to the platform'],
		],
	},
	{
		heading: 'Walk (camera 6)',
		rows: [
			['Click', 'Lock the mouse to look around'],
			['`W` `A` `S` `D` · `Shift`', 'Walk · run (WASD walks here instead of flying)'],
			['`Esc`', 'Release the mouse'],
		],
	},
];

/** Renderer (ACES tone mapping), scene, studio environment for reflections, shadows and the bloom post-processing chain. */
function setupThreeJs() {
	container = document.getElementById('container3D');

	renderer = new THREE.WebGLRenderer({ antialias: true });
	renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	renderer.toneMappingExposure = 1;
	container.appendChild(renderer.domElement);

	scene = new THREE.Scene();
	scene.background = new THREE.Color(0x000000);

	// Generic studio reflections so the metallic surfaces are not black where no light hits them
	const pmrem = new THREE.PMREMGenerator(renderer);
	scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;
	pmrem.dispose();

	shadows = setupShadows(renderer, scene, config.view.shadows);

	composer = new EffectComposer(renderer);
	// The camera is set once the cameras exist (they need the fuselage)
	renderPass = new RenderPass(scene, null);
	composer.addPass(renderPass);
	bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.55, 0.4, 1);
	composer.addPass(bloomPass);
	composer.addPass(new OutputPass());
}

/**
 * Builds the hangar, platform, fuselage, crane and space, then the loadout, floor layout, assembly sequence, cameras
 * and menu, and defines the app actions (live edits in preview, Generate, Complete, Reset, pause).
 */
function buildScene() {
	const materials = createMaterials(renderer);
	scene.add(buildHangar(materials));
	platform = buildPlatform(materials);
	scene.add(platform);

	fuselage = buildFuselage(materials);
	platform.userData.mountPoint.add(fuselage);

	// Only the ship casts; the platform deck and the hangar floor receive
	shadows.enableOn(platform);
	shadows.enableOn(scene.getObjectByName('floor'));
	shadows.addContactShadow(platform.userData.mountPoint);
	const shipShadows = () => shadows.enableOn(fuselage, { cast: true });

	// The crane does not cast: it would black out the ship under the spot light. Once it carries parts, moving them
	// must call shadows.markDirty().
	crane = buildCrane(materials);
	scene.add(crane);

	cameras = createCameras({ renderer, fuselage, crane, hint: document.getElementById('walk-hint') });
	renderPass.camera = cameras.active;
	flight = createFlight({
		fuselage,
		scene,
		mountPoint: platform.userData.mountPoint,
		exhaust: materials.exhaust,
	});
	hud = {
		root: document.getElementById('flight-hud'),
		stick: document.getElementById('flight-stick'),
		info: document.getElementById('flight-info'),
		flash: document.getElementById('flight-flash'),
	};
	renderer.domElement.addEventListener('pointermove', onPointerMove);
	renderer.domElement.addEventListener('pointerleave', () => (stick.x = stick.y = 0));

	cameras.onChange((index) => {
		renderPass.camera = cameras.active;
		config.view.camera = index;
		menu?.refresh();
	});

	// Parts are pieces: mounted on the ship, or laid on the floor for the crane (menu Assembly → pieces)
	loadout = createLoadout(fuselage, materials);
	layout = createFloorLayout(scene, materials, shadows);
	const applyLayout = () => {
		if (config.assembly.layout === 'floor') {
			// Wings park closed: their S-foil hardpoints would move away from the measured floor pose
			wingFold.t = wingFold.target = 0;
			loadout.setWingsOpen(0);
			layout.placeOnFloor(loadout.pieces(), loadout);
		} else {
			layout.placeOnShip(loadout.pieces(), loadout);
		}
		shipShadows();
		shadows.markDirty();
	};
	// Edits need the mounted ship (builders and wing hardpoint sockets live on it), so go back to it first and
	// restore the floor layout afterwards
	const edit = (change) => () => {
		if (mode !== 'preview') return;
		const onFloor = config.assembly.layout === 'floor';
		if (onFloor) layout.placeOnShip(loadout.pieces(), loadout);
		change();
		shipShadows();
		if (onFloor) applyLayout();
	};
	const equipWings = edit(() => loadout.equipWings(config.wing.variant, config.wing.params));
	const equipPart = (kind) =>
		edit(() => {
			try {
				loadout.equip(kind, config[kind].variant, config[kind].hardpoint);
			} catch (error) {
				console.warn(error.message);
			}
		});
	const equipWeapon = equipPart('weapon');
	const equipThruster = equipPart('thruster');
	equipWings();
	equipWeapon();
	equipThruster();

	// Generate / Reset: the sequence works on pieces laid on the floor and the loadout is rebuilt from `config`
	const buildAll = () => {
		loadout.equipWings(config.wing.variant, config.wing.params);
		for (const kind of ['weapon', 'thruster']) {
			try {
				loadout.equip(kind, config[kind].variant, config[kind].hardpoint);
			} catch (error) {
				console.warn(error.message);
			}
		}
	};
	generate = () => {
		if (mode === 'assembling' && assembly.phase !== 'idle') assembly.cancel();
		loadout.disposeAll();
		layout.clear();
		buildAll();
		wingFold.t = wingFold.target = 0;
		loadout.setWingsOpen(0);
		layout.placeOnFloor(loadout.pieces(), loadout);
		shipShadows();
		shadows.markDirty();
		paused = false;
		setMode('assembling');
		assembly.start(loadout.pieces());
	};
	// Back to the start: the ship rebuilt from the config on the platform, parts menu live
	reset = () => {
		if (assembly.phase === 'running') assembly.cancel();
		loadout.disposeAll();
		layout.clear();
		paused = false;
		config.assembly.layout = 'ship';
		wingFold.t = wingFold.target = 0;
		// The ship goes back on the deck, gear down, and the ramp closes
		flight.reset();
		flightKeys.clear();
		ramp.t = ramp.target = 0;
		platform.userData.setRamp(0);
		gear.t = gear.target = 1;
		fuselage.userData.setGearDeploy(1);
		showHud(false);
		buildAll();
		loadout.setWingsOpen(0);
		applyLayout();
		setMode('preview');
		menu?.refresh();
	};
	complete = () => {
		if (mode === 'assembling') assembly.complete();
	};
	togglePause = () => {
		if (mode !== 'assembling') return;
		paused = !paused;
		syncMenu();
	};
	assembly = createAssembly({
		crane,
		loadout,
		fuselage,
		layout,
		shadows,
		onDone: finishAssembly,
	});
	function finishAssembly() {
		paused = false;
		config.assembly.layout = 'ship';
		shipShadows();
		shadows.markDirty();
		setMode('flight');
		// The front of the platform turns into a ramp; the flight starts once it is down (see animate)
		ramp.target = 1;
		menu?.refresh();
	}

	// Dev server only: a handle for the headless test driver (SwiftShader runs at ~1 fps, too slow to watch the
	// crane park or to fly out of the hangar). Not in the production build.
	if (import.meta.env.DEV) {
		window.__astillero = {
			flight: () => ({
				phase: flight.phase,
				speed: flight.speed,
				position: fuselage.getWorldPosition(new THREE.Vector3()).toArray(),
				ramp: ramp.t,
				gear: gear.target,
			}),
			// Skips the crane's parking: mounts what is left and ends the sequence now
			finishAssembly: () => {
				if (mode !== 'assembling') return;
				assembly.complete();
				assembly.cancel();
				finishAssembly();
			},
			// Moves the ship forward along its path as if driven for `seconds` (60 fps steps)
			drive: (seconds, input = { throttle: 1, steer: 0, stick: { x: 0, y: 0 } }) => {
				for (let i = 0; i < seconds * 60; i++) flight.update(1 / 60, input);
				shadows.markDirty();
				return window.__astillero.flight();
			},
			// Frames camera 1 (hangar orbital) from `position` towards `target` (used to capture public/landing.jpg)
			frame: ({ position, target, fov }) => {
				const { camera, controls } = cameras.list[0];
				cameras.set(0);
				camera.position.set(...position);
				controls.target.set(...target);
				if (fov) camera.fov = fov;
				camera.updateProjectionMatrix();
				controls.update();
			},
		};
	}

	menu = createMenu(config, {
		onGenerate: generate,
		onTogglePause: togglePause,
		onComplete: complete,
		onReset: reset,
		onWingChange: equipWings,
		onWingToggle: () => toggleWings(),
		onLayoutChange: (value) => {
			config.assembly.layout = value;
			if (mode === 'preview') applyLayout();
		},
		onWeaponChange: equipWeapon,
		onThrusterChange: equipThruster,
		cameraOptions: Object.fromEntries(cameras.list.map(({ label }, i) => [`${i + 1}. ${label}`, i])),
		onCameraChange: (index) => cameras.set(index),
		onShadowsChange: (level) => shadows.setQuality(level),
		onLightsChange: (on) => setInteriorLights(on),
	});

	syncMenu();
	space = buildSpace();
	scene.add(space.group);
	scene.background = space.background;
	const planetLight = buildPlanetLight();
	scene.add(planetLight, planetLight.target);

	// Interior lights: the hangar point lights, the ceiling shadow spot and the glow of the warm lamp meshes. The
	// hemisphere and planet lights stay on, so the hangar is still visible, lit from the opening.
	const interiorLights = scene.getObjectByName('interior-lights');
	const lampGlow = materials.lampWarm.emissiveIntensity;
	setInteriorLights = (on) => {
		interiorLights.visible = on;
		shadows.light.visible = on;
		materials.lampWarm.emissiveIntensity = on ? lampGlow : 0;
		shadows.markDirty();
	};

	// Once every texture has loaded, the ship materials get a reflection map of this hangar
	let captured = false;
	THREE.DefaultLoadingManager.onLoad = () => {
		if (captured) return;
		captured = true;
		captureReflections(materials);
	};
}

/**
 * Static reflection map: a `CubeCamera` above the platform renders the hangar once (without the ship and the crane),
 * prefiltered with PMREM, and set as the `envMap` of the ship's metals, the canopy glass and the polished hangar floor,
 * so they reflect the actual hangar (lamps, walls, the opening and the sky) instead of the generic studio environment
 * (`scene.environment`, kept for everything else). Static, as the brief allows: it does not follow the ship, the crane
 * or the interior lights toggle. The matte paint keeps the studio one: an env map also lights rough surfaces, and the
 * warm, darker hangar turned the white hull tan.
 */
function captureReflections(materials) {
	const target = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType });
	const cubeCamera = new THREE.CubeCamera(0.1, 5000, target);
	cubeCamera.position.set(0, 3, 0);

	const hidden = [fuselage, crane].filter((object) => object.visible);
	hidden.forEach((object) => (object.visible = false));
	scene.add(cubeCamera);
	cubeCamera.update(renderer, scene);
	scene.remove(cubeCamera);
	hidden.forEach((object) => (object.visible = true));

	const pmrem = new THREE.PMREMGenerator(renderer);
	const envMap = pmrem.fromCubemap(target.texture).texture;
	pmrem.dispose();
	target.dispose();

	for (const name of ['chrome', 'gunMetal', 'glass', 'floor']) {
		materials[name].envMap = envMap;
		materials[name].needsUpdate = true;
	}
}

/** Pushes the app mode and pause state to the menu (folder visibility, button titles). */
function syncMenu() {
	menu?.setMode({ mode, paused });
}

/** Switches the app mode: 'preview' (live edits), 'assembling' (sequence running or paused) or 'flight' (assembled). */
function setMode(next) {
	mode = next;
	syncMenu();
}

/** Keeps every camera, the renderer and the post-processing chain at the container size. */
function onResize() {
	const width = container.offsetWidth;
	const height = container.offsetHeight;

	cameras.resize(width, height);

	renderer.setSize(width, height);
	composer.setSize(width, height);
	bloomPass.resolution.set(width, height);
}

/**
 * Keyboard: arrows drive the crane, SPACE pauses the assembly, WASD fly the ship (flight only), P fires (held:
 * automatic; flight only), T gear (locked up inside the hangar in flight), O wings, C / 1-7 cameras.
 */
function onKeyDown(event) {
	// Typing in a menu field must not switch cameras or toggle parts; nothing reaches the scene behind the help
	if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
	if (help.isOpen) return;
	if (event.code in CRANE_KEYS) {
		event.preventDefault();
		craneKeys.add(event.code);
		updateCraneInput();
	}
	if (event.code === 'Space') {
		event.preventDefault();
		togglePause?.();
	}
	if (FLIGHT_KEYS.includes(event.code)) flightKeys.add(event.code);
	if (event.code === 'KeyT') toggleGear();
	if (event.code === 'KeyO') toggleWings();
	if (event.code === 'KeyP' && !event.repeat) {
		// First shot right away, then one every FIRE_INTERVAL until the key is released (see animate)
		triggerHeld = true;
		nextShot = FIRE_INTERVAL;
		fireGuns();
	}
	if (event.code === 'KeyC') cameras.next();
	const digit = /^Digit([1-7])$/.exec(event.code);
	if (digit) cameras.set(Number(digit[1]) - 1);
}

/** Forgets every held key (window blur, help opened): the crane stops, the trigger and the flight controls release. */
function releaseKeys() {
	craneKeys.clear();
	triggerHeld = false;
	flightKeys.clear();
	updateCraneInput();
}

/** Releases a crane arrow key. */
function onKeyUp(event) {
	if (event.code === 'KeyP') triggerHeld = false;
	flightKeys.delete(event.code);
	if (craneKeys.delete(event.code)) updateCraneInput();
}

/** Turns the arrow keys held down into the crane's horizontal input (opposite keys cancel out). */
function updateCraneInput() {
	const input = { x: 0, z: 0 };
	for (const code of craneKeys) {
		const [axis, sign] = CRANE_KEYS[code];
		input[axis] += sign;
	}
	crane.userData.setInput(input);
}

/** Mouse virtual stick: pointer offset from the screen centre in NDC, released while a button drags a camera. */
function onPointerMove(event) {
	if (event.buttons) {
		stick.x = stick.y = 0;
		return;
	}
	const rect = renderer.domElement.getBoundingClientRect();
	const shape = (v) => {
		const magnitude = Math.max(0, Math.min(1, (Math.abs(v) - STICK_DEADZONE) / (1 - STICK_DEADZONE)));
		return Math.sign(v) * magnitude * magnitude;
	};
	stick.x = shape(((event.clientX - rect.left) / rect.width) * 2 - 1);
	stick.y = shape(-(((event.clientY - rect.top) / rect.height) * 2 - 1));
}

/** In flight the gear cannot be raised until the ship is out of the hangar (lowering it is always allowed). */
function toggleGear() {
	if (mode === 'flight' && gear.target === 1 && !flight.canRetractGear()) {
		flash('Gear locked inside the hangar');
		return;
	}
	toggle(gear);
}

/** Shows a short message in the middle of the flight HUD. */
function flash(text) {
	if (!hud.flash) return;
	hud.flash.textContent = text;
	hud.flash.style.opacity = 1;
	flashTimer = 1.6;
}

function showHud(visible) {
	if (hud.root) hud.root.style.display = visible ? 'block' : 'none';
}

/** Feeds the flight controller and refreshes the HUD (speed, phase, gear, stick dot). */
function updateFlight(dt) {
	// The flight starts once the ramp is fully down, from the chase camera
	if (mode === 'flight' && ramp.t === 1 && flight.phase === 'idle') {
		flight.start();
		cameras.set(4);
		showHud(true);
	}
	if (flight.phase === 'idle') return;

	// First person walks with WASD and has its own hint: the ship and its HUD wait
	const walking = cameras.activeId === 'walk';
	showHud(!walking);
	const key = (code) => (!walking && flightKeys.has(code) ? 1 : 0);
	const air = flight.phase === 'air';
	flight.update(dt, {
		throttle: key('KeyW') - key('KeyS'),
		steer: key('KeyD') - key('KeyA'),
		stick: air && !walking ? stick : { x: 0, y: 0 },
	});
	if (flight.moving) shadows.markDirty();

	if (hud.info) {
		const gearState = gear.target === 1 ? (flight.canRetractGear() ? 'down (T to raise)' : 'down, locked') : 'up';
		hud.info.textContent =
			`${Math.abs(flight.speed).toFixed(1)} m/s · ${air ? 'flight' : 'taxi'} · gear ${gearState}` +
			`  |  W/S throttle · A/D ${air ? 'roll' : 'steer'} · ${air ? 'mouse aim · ' : ''}P fire`;
	}
	if (hud.stick) {
		const visible = air ? 1 : 0;
		hud.stick.style.opacity = visible;
		hud.stick.style.transform = `translate(${stick.x * 120}px, ${-stick.y * 120}px)`;
	}
	if (flashTimer > 0) {
		flashTimer -= dt;
		if (flashTimer <= 0 && hud.flash) hud.flash.style.opacity = 0;
	}
}

// Wings stay closed while the pieces are on the floor
function toggleWings() {
	if ((mode === 'preview' && config.assembly.layout !== 'floor') || mode === 'flight') toggle(wingFold);
}

/** Fires every mounted gun (spark at the muzzle; the minigun also turns by one barrel). Only in flight mode. */
function fireGuns() {
	if (mode !== 'flight') return;
	for (const piece of loadout.pieces()) if (piece.kind === 'weapon') piece.part.userData.fire?.();
	fireTimer = 0.3;
}

/** Flips a toggle animation's target between 0 and 1. */
function toggle(state) {
	state.target = 1 - state.target;
}

/** Moves a toggle animation towards its target in `duration` seconds and applies it with smoothstep easing. */
function stepToggle(state, dt, apply) {
	if (state.t === state.target) return;
	const step = dt / state.duration;
	state.t = state.target > state.t ? Math.min(state.t + step, state.target) : Math.max(state.t - step, state.target);
	apply(THREE.MathUtils.smoothstep(state.t, 0, 1));
}

/**
 * Frame loop. The crane and the assembly get the speed-scaled, pause-aware dt while a sequence runs; cameras, gear,
 * wings, space and rendering always use the real dt. Shadows are re-rendered only when marked dirty.
 */
function animate() {
	requestAnimationFrame(animate);
	const dt = clock.getDelta();

	const phase = assembly.phase;
	const simDt = phase === 'running' ? (paused ? 0 : dt * config.assembly.speed) : dt;
	crane.userData.update(simDt);
	if (phase === 'running' || phase === 'resetting') assembly.update(simDt);
	config.assembly.status = assembly.status() + (mode === 'assembling' && paused ? ' (paused)' : '');
	cameras.update(dt);
	space.update(dt);
	// Moving casters re-render the shadow map; idle frames skip the shadow pass
	stepToggle(gear, dt, (t) => {
		fuselage.userData.setGearDeploy(t);
		shadows.markDirty();
	});
	stepToggle(wingFold, dt, (t) => {
		loadout.setWingsOpen(t);
		shadows.markDirty();
	});
	stepToggle(ramp, dt, (t) => {
		platform.userData.setRamp(t);
		shadows.markDirty();
	});
	updateFlight(dt);
	// Automatic fire while P is held, then gun sparks and minigun rotor steps
	if (triggerHeld && mode === 'flight') {
		nextShot -= dt;
		if (nextShot <= 0) {
			nextShot += FIRE_INTERVAL;
			fireGuns();
		}
	}
	for (const piece of loadout.pieces()) if (piece.kind === 'weapon') piece.part.userData.update?.(dt);
	if (fireTimer > 0) {
		fireTimer -= dt;
		shadows.markDirty();
	}
	shadows.render();
	composer.render(dt);
}

setupThreeJs();
buildScene();
window.addEventListener('resize', onResize);
window.addEventListener('keydown', onKeyDown);
window.addEventListener('keyup', onKeyUp);
window.addEventListener('blur', releaseKeys);
const help = createHelp({
	title: 'Controls',
	sections: APP_HELP,
	storageKey: 'astillero-help-app',
	onOpen: releaseKeys,
});
onResize();
animate();
