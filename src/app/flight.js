import * as THREE from 'three';

import { HANGAR } from '../hangar/hangar.js';
import { RAMP, groundHeight } from '../hangar/platform.js';

/**
 * Flight model of the finished ship: it rolls off the platform ramp, drives on the hangar floor, takes off through the
 * opening and flies freely outside. No physics, only smoothed kinematics (frame-rate independent easing
 * `1 - exp(-k dt)`).
 *
 * Phases:
 * - `'idle'`   before `start()` and after `reset()`; `update` does nothing.
 * - `'ground'` wheels follow `groundHeight`. W/S set a target speed, A/D steer (right = negative yaw) once off the
 *              platform corridor; pitch follows the surface under the two gears (nose gear z = +2.6, main z = -2.6).
 * - `'air'`    entered when the nose gear crosses the hangar opening (z = +depth/2). Controls blend in over
 *              `airBlendTime`: mouse stick = pitch/yaw rates, A/D = roll with bank-to-turn coupling, W/S = throttle.
 *              Velocity is always the local +z axis times speed (no drift).
 *
 * Conventions (Y up, right handed, nose +z, pilot's left +x): positive rotation about x = nose down, negative rotation
 * about y = turn right, negative rotation about z = roll left. Soft bounds keep the ship near the hangar and a
 * keep-out box stops it from flying back through the hangar shell once it has escaped.
 */
export const FLIGHT = {
	maxDt: 0.1,
	wheelBase: 5.2, // nose gear to main gears
	halfBase: 2.6,
	ground: { accel: 4, min: -2, max: 10, speedK: 1.5, yawRate: 0.6, yawSpeedRef: 4, pitchK: 8 },
	air: { accel: 20, min: 0, max: 60 },
	airBlendTime: 1.5,
	startZ: 0, // behind it the platform deck ends
	rampClearance: 0.2, // back wheel this far past the ramp counts as off the ramp
	floorLimitX: 11,
	floorLimitZ: RAMP.endZ + 2.8, // once off the ramp the ship cannot go back behind this
	rates: { pitch: 1.2, yaw: 0.9, roll: 1.8, bank: 0.6, k: 6, blendYaw: 0.6 },
	bounds: { radius: 400, soft: 0.75, k: 1.5 },
	keepOut: {
		min: new THREE.Vector3(-26, -5, -29),
		max: new THREE.Vector3(26, 21, HANGAR.depth / 2 + 6),
		escapeZ: HANGAR.depth / 2 + 15,
		pushK: 4,
		turnK: 2,
	},
	retractZ: HANGAR.depth / 2 + 3,
	shadowRange: 60, // past this distance from the hangar centre the ship's shadows are not visible
	exhaust: { base: 0.5, gain: 1.0 },
};

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const HANGAR_CENTRE = new THREE.Vector3(0, HANGAR.height / 2, 0);
const AXES = { x: new THREE.Vector3(1, 0, 0), y: Y_AXIS, z: new THREE.Vector3(0, 0, 1) };
const ease = (k, dt) => 1 - Math.exp(-k * dt);
const clamp = THREE.MathUtils.clamp;

/** Quaternion whose +z axis points along `dir` (unit), keeping +y as close to world up as possible. */
function facing(dir, out) {
	const m = new THREE.Matrix4().lookAt(new THREE.Vector3(), dir.clone().negate(), Y_AXIS);
	return out.setFromRotationMatrix(m);
}

/**
 * Creates the flight controller for `fuselage`. `mountPoint` is where the ship goes back to on `reset()`, `exhaust`
 * the engine glow material whose `emissiveIntensity` follows the speed.
 */
export function createFlight({ fuselage, scene, mountPoint, exhaust }) {
	const F = FLIGHT;
	const baseGlow = exhaust ? exhaust.emissiveIntensity : 1;
	const pos = new THREE.Vector3();
	const q = new THREE.Quaternion();
	const euler = new THREE.Euler(0, 0, 0, 'YXZ');
	const rate = new THREE.Vector3(); // current local angular rates (pitch x, yaw y, roll z)
	const tmp = new THREE.Vector3();
	const tmpQ = new THREE.Quaternion();
	const dq = new THREE.Quaternion();

	let phase = 'idle';
	let yaw = 0;
	let pitch = 0;
	let speed = 0;
	let targetSpeed = 0;
	let airBlend = 0;
	let offRamp = false;
	let escaped = false;

	const forward = () => tmp.set(Math.sin(yaw), 0, Math.cos(yaw));

	function updateGround(dt, input) {
		const G = F.ground;
		const pBack = tmp.set(Math.sin(yaw) * -F.halfBase + pos.x, 0, Math.cos(yaw) * -F.halfBase + pos.z);
		const onCorridor = pBack.z < RAMP.endZ && Math.abs(pBack.x) < RAMP.width / 2;
		if (!offRamp && pBack.z > RAMP.endZ + F.rampClearance) offRamp = true;

		const steer = onCorridor ? 0 : input.steer;
		yaw += -steer * G.yawRate * clamp(speed / G.yawSpeedRef, -1, 1) * dt;

		// Wheel contact points and the body pitch they imply.
		const f = forward();
		const front = { x: pos.x + f.x * F.halfBase, z: pos.z + f.z * F.halfBase };
		const back = { x: pos.x - f.x * F.halfBase, z: pos.z - f.z * F.halfBase };
		const hF = groundHeight(front.x, front.z);
		const hB = groundHeight(back.x, back.z);
		pos.y = (hF + hB) / 2;
		pitch += (Math.atan2(hB - hF, F.wheelBase) - pitch) * ease(G.pitchK, dt);
		euler.set(pitch, yaw, 0, 'YXZ');
		q.setFromEuler(euler);

		pos.addScaledVector(forward(), speed * dt);

		// Limits: the platform back edge, then the floor area in front of the ramp.
		if (!offRamp) {
			if (pos.z < F.startZ) {
				pos.z = F.startZ;
				speed = targetSpeed = 0;
			}
		} else {
			pos.x = clamp(pos.x, -F.floorLimitX, F.floorLimitX);
			if (pos.z < F.floorLimitZ) {
				pos.z = F.floorLimitZ;
				speed = targetSpeed = 0;
			}
		}

		if (pos.z + forward().z * F.halfBase > HANGAR.depth / 2) {
			phase = 'air';
			airBlend = 0;
			rate.set(0, 0, 0);
		}
	}

	function updateAir(dt, input) {
		const R = F.rates;
		airBlend = Math.min(1, airBlend + dt / F.airBlendTime);
		const s = AXES.x.clone().applyQuaternion(q).y; // world height of the left wing: > 0 when banked right
		const target = tmp.set(
			-input.stick.y * R.pitch,
			-input.stick.x * R.yaw - s * R.bank - input.steer * R.blendYaw * (1 - airBlend),
			input.steer * R.roll * airBlend
		);
		rate.lerp(target, ease(R.k, dt));
		for (const axis of ['x', 'y', 'z']) {
			dq.setFromAxisAngle(AXES[axis], rate[axis] * dt);
			q.multiply(dq);
		}
		q.normalize();
		pos.addScaledVector(tmp.set(0, 0, 1).applyQuaternion(q), speed * dt);
		boundsAndKeepOut(dt);
	}

	function boundsAndKeepOut(dt) {
		const B = F.bounds;
		const d = pos.length();
		const soft = B.radius * B.soft;
		if (d > soft) {
			const k = (B.k * (d - soft)) / (B.radius - soft);
			const m = new THREE.Matrix4().lookAt(new THREE.Vector3(), pos, tmp.set(0, 1, 0).applyQuaternion(q));
			q.slerp(tmpQ.setFromRotationMatrix(m), ease(clamp(k, 0, 10), dt));
		}

		const K = F.keepOut;
		if (pos.z > K.escapeZ) escaped = true;
		if (!escaped) return;
		const { min, max } = K;
		if (pos.x <= min.x || pos.x >= max.x || pos.y <= min.y || pos.y >= max.y || pos.z <= min.z || pos.z >= max.z) {
			return;
		}
		// Inside the box: leave through the face of least penetration.
		const faces = [
			[pos.x - min.x, 'x', -1, min.x],
			[max.x - pos.x, 'x', 1, max.x],
			[pos.y - min.y, 'y', -1, min.y],
			[max.y - pos.y, 'y', 1, max.y],
			[pos.z - min.z, 'z', -1, min.z],
			[max.z - pos.z, 'z', 1, max.z],
		];
		const [, axis, sign, edge] = faces.reduce((a, b) => (b[0] < a[0] ? b : a));
		pos[axis] += (edge + sign * 0.5 - pos[axis]) * ease(K.pushK, dt);
		const normal = new THREE.Vector3();
		normal[axis] = sign;
		q.slerp(facing(normal, tmpQ), ease(K.turnK, dt));
	}

	function throttle(dt, input) {
		const G = F.ground;
		const A = F.air;
		const lerp = (a, b) => a + (b - a) * airBlend;
		const accel = lerp(G.accel, A.accel);
		const min = lerp(G.min, A.min);
		const max = lerp(G.max, A.max);
		targetSpeed = clamp(targetSpeed + input.throttle * accel * dt, min, max);
		speed += (targetSpeed - speed) * ease(G.speedK + airBlend, dt);
		if (exhaust)
			exhaust.emissiveIntensity = baseGlow * (F.exhaust.base + (Math.abs(speed) / A.max) * F.exhaust.gain);
	}

	return {
		/** Detaches the ship from the platform and enters the ground phase. */
		start() {
			scene.attach(fuselage);
			fuselage.updateMatrixWorld(true);
			fuselage.getWorldPosition(pos);
			yaw = pitch = speed = targetSpeed = airBlend = 0;
			offRamp = escaped = false;
			rate.set(0, 0, 0);
			q.identity();
			phase = 'ground';
		},

		/** `input = { throttle, steer, stick: { x, y } }` (see the module docs). */
		update(dt, input) {
			if (phase === 'idle') return;
			dt = Math.min(dt, F.maxDt);
			throttle(dt, input);
			if (phase === 'ground') updateGround(dt, input);
			else updateAir(dt, input);
			fuselage.position.copy(pos);
			fuselage.quaternion.copy(q);
		},

		/** Puts the ship back on the platform and clears all state. */
		reset() {
			mountPoint.add(fuselage);
			fuselage.position.set(0, 0, 0);
			fuselage.quaternion.identity();
			pos.set(0, 0, 0);
			q.identity();
			yaw = pitch = speed = targetSpeed = airBlend = 0;
			offRamp = escaped = false;
			rate.set(0, 0, 0);
			phase = 'idle';
			if (exhaust) exhaust.emissiveIntensity = baseGlow;
		},

		/** The gear may fold once the ship is airborne and clear of the opening. */
		canRetractGear() {
			return phase === 'air' && fuselage.position.z > F.retractZ;
		},

		get phase() {
			return phase;
		},
		get speed() {
			return speed;
		},
		/** True while the ship moves where it can still cast hangar shadows (use it to mark shadows dirty). */
		get moving() {
			if (phase === 'ground') return Math.abs(speed) > 0.01;
			return phase === 'air' && pos.distanceTo(HANGAR_CENTRE) < F.shadowRange;
		},
	};
}
