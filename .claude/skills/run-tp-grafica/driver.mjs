// Headless Chrome driver for Astillero orbital (app.html / piezas.html).
// Reads one command per line from stdin and runs them in order against one page. See SKILL.md for the command list.
//
//   node .claude/skills/run-tp-grafica/driver.mjs <<'EOF'
//   open app
//   wait 8000
//   shot hangar
//   EOF
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL ?? 'http://localhost:10001';
const OUT = path.resolve(process.env.OUT ?? path.join(here, 'out'));
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
fs.mkdirSync(OUT, { recursive: true });

// WebGL in headless Chrome needs the SwiftShader software rasteriser (no GPU in headless mode)
const browser = await chromium.launch({
	executablePath: CHROME,
	args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
// VIEWPORT=1920x1080 for a bigger page (default 1400x850)
const [VW, VH] = (process.env.VIEWPORT ?? '1400x850').split('x').map(Number);
const page = await (await browser.newContext({ viewport: { width: VW, height: VH } })).newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && errors.push(m.text()));
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

// Tweakpane row (`.tp-lblv`) whose label contains `label`
const row = (label) => page.locator('.tp-lblv', { hasText: label }).first();

const commands = {
	// open app | open piezas  (or any path)
	async open(target) {
		const file = target === 'app' || target === 'piezas' ? `${target}.html` : target;
		await page.goto(`${BASE}/${file}`);
	},
	async wait(ms) {
		await page.waitForTimeout(Number(ms));
	},
	// key Digit2 | key KeyT | key Space  (Playwright key names)
	async key(name) {
		await page.keyboard.press(name);
	},
	// down KeyW | up KeyW  (hold / release a key)
	async down(name) {
		await page.keyboard.down(name);
	},
	async up(name) {
		await page.keyboard.up(name);
	},
	// mouse 700 425  (move the pointer, viewport pixels)
	async mouse(x, y) {
		await page.mouse.move(Number(x), Number(y));
	},
	// click Generate  (a Tweakpane button by its title)
	async click(...title) {
		await page
			.getByRole('button', { name: title.join(' ') })
			.first()
			.click();
	},
	// toggle interior lights  (a Tweakpane checkbox by its label)
	async toggle(...label) {
		await row(label.join(' ')).locator('.tp-ckbv_w').click();
	},
	// select speed x4 | select shadows Off  (a Tweakpane list by its label, option by its visible text)
	async select(label, ...option) {
		await row(label)
			.locator('select')
			.selectOption({ label: option.join(' ') });
	},
	// shot name  → OUT/name.png
	async shot(name) {
		const file = path.join(OUT, `${name}.png`);
		await page.screenshot({ path: file });
		console.log('shot', file);
	},
	// diff a b  → OUT/a-vs-b.png: mean / max luminance drop from a to b (e.g. shadows Low vs Off)
	async diff(a, b) {
		const [A, B] = [a, b].map((n) => PNG.sync.read(fs.readFileSync(path.join(OUT, `${n}.png`))));
		const lum = (img, i) => 0.2126 * img.data[i * 4] + 0.7152 * img.data[i * 4 + 1] + 0.0722 * img.data[i * 4 + 2];
		let max = 0;
		let sum = 0;
		let over = 0;
		const out = new PNG({ width: A.width, height: A.height });
		for (let i = 0; i < A.width * A.height; i++) {
			const d = lum(B, i) - lum(A, i);
			const v = Math.max(0, d);
			max = Math.max(max, v);
			sum += v;
			if (v > 10) over++;
			out.data[i * 4] = out.data[i * 4 + 1] = out.data[i * 4 + 2] = Math.min(255, v * 4);
			out.data[i * 4 + 3] = 255;
		}
		const file = path.join(OUT, `${a}-vs-${b}.png`);
		fs.writeFileSync(file, PNG.sync.write(out));
		console.log(
			`diff ${a} ${b}: max ${max.toFixed(0)} mean ${(sum / (A.width * A.height)).toFixed(2)} px>10 ${over} → ${file}`
		);
	},
	// eval <js>  (runs in the page; module state of main.js is not reachable from here)
	async eval(...code) {
		console.log(await page.evaluate(code.join(' ')));
	},
	// status  → prints the Assembly → status monitor (e.g. "Raising · Wing L (1/5)")
	async status() {
		const field = row('status').locator('input, textarea').first();
		console.log('status:', await field.inputValue());
	},
	// fps [ms]  → frames rendered per second over `ms` (default 3000); SwiftShader is slow, see SKILL.md
	async fps(ms = '3000') {
		const frames = await page.evaluate(
			(duration) =>
				new Promise((resolve) => {
					let n = 0;
					const end = performance.now() + duration;
					const tick = () => (performance.now() < end ? (n++, requestAnimationFrame(tick)) : resolve(n));
					requestAnimationFrame(tick);
				}),
			Number(ms)
		);
		console.log(`fps: ${((frames * 1000) / Number(ms)).toFixed(1)}`);
	},
	async errors() {
		console.log(errors.length ? errors.join('\n') : 'no console errors');
	},
};

const lines = fs.readFileSync(0, 'utf8').split('\n');
try {
	for (const raw of lines) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const [name, ...args] = line.split(/\s+/);
		if (!commands[name]) throw new Error(`unknown command: ${name}`);
		await commands[name](...args);
	}
} finally {
	await browser.close();
}
