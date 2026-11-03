import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");

// Exercise functions from the shipped loader bundle without adding production exports.
function section(start, end, globals = {}) {
	const from = source.indexOf(start);
	assert.notEqual(from, -1, start);
	const to = source.indexOf(end, from);
	assert.notEqual(to, -1, end);
	const context = vm.createContext(globals);
	vm.runInContext(source.slice(from, to), context);
	return context;
}

test("background import keeps small originals and GIF animation; rejects unsupported and oversize inputs", () => {
	let result, reads = 0;
	const warnings = [];
	const uri = "data:image/png;base64,YQ==";
	const context = section("function readBackground(", "function createPalettePanel(", {
		disposed: false, console: { warn: (...args) => warnings.push(args) },
		FileReader: class {
			readAsDataURL() { reads++; this.result = uri; this.onload(); }
		}
	});
	context.readBackground({ type: "image/png", size: 100 }, value => result = value);
	assert.equal(result, uri);
	context.readBackground({ type: "image/gif", size: 5 * 1024 * 1024 }, value => result = value);
	assert.equal(reads, 2);
	context.readBackground({ type: "image/gif", size: 6 * 1024 * 1024 }, () => assert.fail("oversize GIF accepted"));
	context.readBackground({ type: "image/png", size: 21 * 1024 * 1024 }, () => assert.fail("oversize PNG accepted"));
	context.readBackground({ type: "image/svg+xml", size: 100 }, () => assert.fail("SVG accepted"));
	assert.equal(reads, 2);
	assert.equal(warnings.length, 3);
});

test("oversize background scales the whole image, preserves alpha, and fits the existing API limit", () => {
	const calls = [];
	let result;
	const original = "data:image/png;base64," + "A".repeat(8 * 1024 * 1024);
	const context = section("function readBackground(", "function createPalettePanel(", {
		disposed: false, console,
		FileReader: class { readAsDataURL() { this.result = original; this.onload(); } },
		Image: class {
			naturalWidth = 4000; naturalHeight = 2000;
			set src(value) { this.onload(); }
		},
		document: { createElement(tag) {
			assert.equal(tag, "canvas");
			return {
				getContext() { return { drawImage(...args) { calls.push(args.slice(1)); } }; },
				toDataURL(type) { assert.equal(type, "image/png"); return calls.length === 1 ? original : "data:image/png;base64,YQ=="; }
			};
		} }
	});
	context.readBackground({ type: "image/png", size: 6 * 1024 * 1024 }, value => result = value);
	assert.deepEqual(calls, [[0, 0, 1920, 960], [0, 0, 1440, 720]]);
	assert.equal(result, "data:image/png;base64,YQ==");
});

test("decode failure and disposal do not replace the saved background", () => {
	let reader;
	const context = section("function readBackground(", "function createPalettePanel(", {
		disposed: false, console: { warn() {} },
		FileReader: class { readAsDataURL() { reader = this; } },
		Image: class { set src(value) { this.onerror(); } }
	});
	context.readBackground({ type: "image/webp", size: 6 * 1024 * 1024 }, () => assert.fail("failed import applied"));
	reader.result = "data:image/webp;base64," + "A".repeat(8 * 1024 * 1024);
	reader.onload();
	context.disposed = true;
	reader.result = "data:image/webp;base64,YQ==";
	reader.onload();
});

test("skin stylesheet has its owner at creation and keeps local contrast rules", () => {
	let style;
	const document = {
		querySelector() { return null; },
		createElement() { return { dataset: {} }; },
		head: { appendChild(value) { style = value; } }
	};
	let exported;
	vm.runInNewContext(source, { btoa, document, window: { __ModuleLoader__: { load({ factory }) { exported = factory(); } } } });
	assert.equal(typeof exported.apply, "function");
	assert.equal(style.dataset.skinOwner, "denia");
	assert.match(style.textContent, /--denia-text-primary:#4B2A78/);
	assert.match(style.textContent, /corner-shape:round/);
});

test("message frames stay on substantial outer assistant output and clear stale tags", () => {
	function message(kind, { height = 40, text = "answer", reasoning = false, media = false } = {}) {
		const attrs = new Map([["data-chat-flow-kind", kind], ["data-denia-msg", ""]]);
		return {
			attrs, textContent: text,
			getAttribute(key) { return attrs.get(key); },
			setAttribute(key, value) { attrs.set(key, value); },
			removeAttribute(key) { attrs.delete(key); },
			getBoundingClientRect() { return { height }; },
			querySelector(selector) { return selector.includes("_details") ? reasoning : media; }
		};
	}
	const answer = message("assistant-step");
	const nested = message("assistant-step");
	const short = message("assistant-step", { height: 16 });
	const reasoning = message("assistant-step", { reasoning: true });
	const empty = message("assistant-step", { text: "" });
	const media = message("assistant-step", { text: "", media: true });
	const user = message("user");
	const outside = message("assistant-step");
	const messages = [answer, nested, short, reasoning, empty, media];
	const scope = {
		querySelectorAll(selector) { return selector.includes(":not") ? [user] : messages; },
		contains(node) { return node !== outside; }
	};
	for (const node of [...messages, user]) node.parentElement = scope;
	nested.parentElement = answer;
	let inChat = true;
	const root = {
		querySelector() { return inChat ? scope : null; },
		querySelectorAll() { return [...messages, user, outside]; }
	};
	const context = section("decorateMessageFrames = function()", "// Observer setup", {
		document: { getElementById() { return root; } }
	});
	context.decorateMessageFrames();
	for (const node of [answer, media]) assert.equal(node.attrs.has("data-denia-msg"), true);
	for (const node of [nested, short, reasoning, empty, user, outside]) assert.equal(node.attrs.has("data-denia-msg"), false);
	inChat = false;
	context.decorateMessageFrames();
	assert.equal(answer.attrs.has("data-denia-msg"), false);
});

test("a late settings response cannot recreate the palette after disposal", async () => {
	let respond, touched = false;
	const context = section("function loadPaletteSettings()", "function readBackground(", {
		disposed: true, PALETTE_SETTINGS_URL: "/api/dsh-denia/palette-settings", console,
		fetch: () => new Promise(resolve => respond = resolve),
		mergePaletteSettings() { touched = true; },
		applyPaletteSettings() { touched = true; },
		refreshPalettePanel() { touched = true; },
		localStorage: { getItem() { touched = true; return null; } }
	});
	context.loadPaletteSettings();
	respond({ ok: true, json: async () => ({ ok: true, settings: { contentWidth: 900 } }) });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(touched, false);
});

test("deferred decoration does not execute after disposal", () => {
	let callback;
	const context = section("var pendingTimers = []", "// --- Theme color sync", {
		setTimeout(fn) { callback = fn; return 1; }
	});
	context.safeTimeout(() => assert.fail("decoration resurrected"), 2000);
	assert.equal(context.pendingTimers.length, 1);
	context.disposed = true;
	callback();
	assert.equal(context.pendingTimers.length, 0);
});

test("stylesheet is recreated when the skin is enabled after disposal", () => {
	let installed = null, count = 0;
	const context = section("function ensureSkinStyle()", "\n\t\tensureSkinStyle();", {
		tagId: "denia-css", css: "body{}", SKIN_OWNER: "denia",
		document: {
			querySelector() { return installed; },
			createElement() { return { dataset: {} }; },
			head: { appendChild(style) { installed = style; count++; } }
		}
	});
	context.ensureSkinStyle();
	context.ensureSkinStyle();
	assert.equal(count, 1);
	installed = null;
	context.ensureSkinStyle();
	assert.equal(count, 2);
	assert.equal(installed.dataset.skinOwner, "denia");
});

test("disposal clears timers, observers, stylesheet and decoration tags, and flushes pending settings", () => {
	let cleanup, writes = 0, removed = false;
	const cancelled = [], disconnected = [], listeners = [];
	const tag = { dataset: { deniaMsg: "" } };
	const globals = {
		ctx: { effect(fn) { cleanup = fn(); } },
		body: { dataset: { dshDenia: "", deniaMsgFrame: "on", deniaDetails: "open" } },
		pendingTimers: [1, 2], composerMotionTimer: 3, msgFrameTimer: 4, detailsIntervalId: 5, paletteSaveTimer: 6,
		clearTimeout: id => cancelled.push(id), clearInterval: id => cancelled.push(id),
		writePaletteSettings() { writes++; },
		window: { removeEventListener: (...args) => listeners.push(args) },
		syncOnResize() {}, previous: new Map(), SKIN_OWNER: "denia", SKIN_TITLE: "skin", originalTitle: "DSH",
		document: { title: "skin", querySelectorAll(selector) {
			if (selector === "[data-skin-owner='denia']") return [{ remove() { removed = true; } }];
			assert.match(selector, /^\[data-denia-sidebar-footer\],/);
			return [tag];
		} }
	};
	for (const key of ["heroOverlay", "titlebarOverlay", "resizeObserver", "frameEl", "themeColorMeta"]) globals[key] = null;
	for (const key of ["observer", "themeColorObserver", "msgFrameObserver"]) globals[key] = { disconnect() { disconnected.push(key); } };
	const context = section("ctx.effect(function() {", "\n\t\t}\n\n\t\texports.apply", globals);
	cleanup();
	assert.equal(context.disposed, true);
	assert.deepEqual(cancelled.sort(), [1, 2, 3, 4, 5, 6]);
	assert.equal(disconnected.length, 3);
	assert.equal(listeners[0][0], "resize");
	assert.equal(writes, 1);
	assert.equal(removed, true);
	assert.deepEqual(tag.dataset, {});
	assert.deepEqual(globals.body.dataset, {});
	assert.equal(globals.document.title, "DSH");
});
