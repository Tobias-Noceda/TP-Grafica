/**
 * Controls help overlay shared by app.html and piezas.html. Adds a "? Controls" button to `#top-left` (next to the
 * Back to menu link); `H` toggles it, Esc / the × / a click on the backdrop close it. It opens by itself on the first
 * visit (remembered under `storageKey` in localStorage).
 *
 * `sections`: `[{ heading, rows: [[keys, action], …] }]`. In `keys`, text between backticks becomes a `<kbd>`.
 * `onOpen` runs when it opens (the pages release held keys there). Returns `{ open(), close(), toggle(), isOpen }`.
 */
export function createHelp({ title = 'Controls', sections, storageKey, onOpen }) {
	injectStyles();

	const overlay = element('div', { id: 'help-overlay', role: 'dialog', 'aria-label': title });
	const panel = element('div', { id: 'help-panel' });
	const close = element('button', { id: 'help-close', type: 'button', 'aria-label': 'Close', tabindex: '-1' });
	close.textContent = '×';
	const heading = element('h2');
	heading.textContent = title;
	panel.append(close, heading);
	// One table for every section, so the key column lines up across them
	const table = element('table');
	for (const section of sections) {
		const th = element('th', { colspan: '2' });
		th.textContent = section.heading;
		table.insertRow().append(th);
		for (const [keys, action] of section.rows) {
			const row = table.insertRow();
			row.insertCell().append(...formatKeys(keys));
			row.insertCell().textContent = action;
		}
	}
	panel.append(table);
	const footer = element('p', { class: 'help-footer' });
	footer.append(...formatKeys('`H` or `Esc` to close'));
	panel.append(footer);
	overlay.append(panel);
	document.body.append(overlay);

	const button = element('a', { id: 'help-button', href: '#', role: 'button', tabindex: '-1' });
	button.textContent = '? Controls';
	(document.getElementById('top-left') ?? document.body).append(button);

	const help = {
		isOpen: false,
		open() {
			if (help.isOpen) return;
			help.isOpen = true;
			if (document.pointerLockElement) document.exitPointerLock();
			document.body.classList.add('help-open');
			onOpen?.();
		},
		close() {
			if (!help.isOpen) return;
			help.isOpen = false;
			document.body.classList.remove('help-open');
			remember();
		},
		toggle() {
			help.isOpen ? help.close() : help.open();
		},
	};

	button.addEventListener('click', (event) => {
		event.preventDefault();
		help.toggle();
	});
	close.addEventListener('click', () => help.close());
	overlay.addEventListener('click', (event) => event.target === overlay && help.close());
	// Capture phase: runs before the page's own key handlers, which check `isOpen`
	window.addEventListener(
		'keydown',
		(event) => {
			if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
			if (event.code === 'KeyH' && !event.repeat) help.toggle();
			else if (event.code === 'Escape') help.close();
		},
		true
	);

	if (!seen()) help.open();
	return help;

	function seen() {
		try {
			return localStorage.getItem(storageKey) !== null;
		} catch {
			return true; // storage blocked: do not pop up on every visit
		}
	}
	function remember() {
		try {
			localStorage.setItem(storageKey, '1');
		} catch {
			// storage blocked: nothing to remember
		}
	}
}

function element(tag, attributes = {}) {
	const node = document.createElement(tag);
	for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
	return node;
}

/** "`W` / `S` throttle" → [<kbd>W</kbd>, " / ", <kbd>S</kbd>, " throttle"] */
function formatKeys(text) {
	return text.split('`').map((part, i) => {
		if (i % 2 === 0) return document.createTextNode(part);
		const kbd = document.createElement('kbd');
		kbd.textContent = part;
		return kbd;
	});
}

function injectStyles() {
	if (document.getElementById('help-styles')) return;
	const style = element('style', { id: 'help-styles' });
	style.textContent = `
		#help-button {
			padding: 7px 14px;
			border-radius: 999px;
			border: 1px solid rgba(111, 232, 255, 0.45);
			background: rgba(0, 0, 0, 0.6);
			color: #dff6ff;
			font-size: 14px;
			text-decoration: none;
			transition: background 0.2s, box-shadow 0.2s;
		}
		#help-button:hover, body.help-open #help-button {
			background: rgba(111, 232, 255, 0.18);
			box-shadow: 0 0 16px rgba(111, 232, 255, 0.35);
		}
		#help-overlay {
			display: none;
			position: fixed;
			inset: 0;
			z-index: 20;
			align-items: center;
			justify-content: center;
			padding: 16px;
			background: rgba(2, 4, 8, 0.55);
		}
		body.help-open #help-overlay { display: flex; }
		#help-panel {
			position: relative;
			box-sizing: border-box;
			width: 100%;
			max-width: 640px;
			max-height: calc(100vh - 32px);
			overflow-y: auto;
			padding: 18px 26px 14px;
			border-radius: 14px;
			border: 1px solid rgba(111, 232, 255, 0.4);
			background: rgba(8, 12, 18, 0.92);
			box-shadow: 0 10px 40px rgba(0, 0, 0, 0.6);
			color: #dff6ff;
			font-family: system-ui, 'Segoe UI', Roboto, Arial, sans-serif;
			font-size: 14px;
			line-height: 1.4;
		}
		#help-panel h2 { margin: 0 0 6px; font-size: 20px; }
		#help-panel th {
			padding: 12px 0 4px;
			text-align: left;
			color: #6fe8ff;
			font-size: 12px;
			letter-spacing: 0.18em;
			text-transform: uppercase;
		}
		#help-panel table { width: 100%; border-collapse: collapse; }
		#help-panel td { padding: 3px 0; vertical-align: top; }
		#help-panel td:first-child { width: 1%; padding-right: 18px; white-space: nowrap; }
		#help-panel td:last-child { color: #b9cbd8; }
		#help-panel kbd {
			display: inline-block;
			min-width: 1.2em;
			padding: 1px 6px;
			border-radius: 5px;
			border: 1px solid rgba(111, 232, 255, 0.45);
			border-bottom-width: 2px;
			background: rgba(111, 232, 255, 0.08);
			font-family: ui-monospace, monospace;
			font-size: 12px;
			text-align: center;
		}
		#help-close {
			position: absolute;
			top: 10px;
			right: 12px;
			border: none;
			background: none;
			color: #b9cbd8;
			font-size: 24px;
			line-height: 1;
			cursor: pointer;
		}
		#help-close:hover { color: #6fe8ff; }
		#help-panel .help-footer { margin: 16px 0 0; color: #7f93a3; font-size: 12px; text-align: center; }
	`;
	document.head.append(style);
}
