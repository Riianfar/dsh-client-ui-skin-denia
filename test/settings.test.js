import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { apply, inject, name } from "../lib/index.js";

const routePath = "/api/dsh-denia/palette-settings";

function handler() {
	let route;
	const dispose = () => {};
	assert.equal(apply({ webServer: { register(value) { route = value; return dispose; } } }), dispose);
	assert.equal(route.kind, "exact");
	assert.equal(route.path, routePath);
	return route.handler;
}

async function request(handle, method, value, address = "127.0.0.1") {
	const req = new EventEmitter();
	req.method = method;
	req.socket = { remoteAddress: address };
	let status, headers, body;
	const res = {
		writeHead(code, values) { status = code; headers = values; },
		end(data) { body = data === undefined ? "" : String(data); }
	};
	const pending = handle(req, res);
	if (method === "PUT" && address === "127.0.0.1") {
		req.emit("data", Buffer.from(typeof value === "string" ? value : JSON.stringify(value)));
		req.emit("end");
	}
	await pending;
	return { status, headers, body };
}

test("plugin exports and registration disposer retain the host contract", () => {
	assert.equal(name, "@dsh-external/dsh-client-ui-skin-denia");
	assert.deepEqual(inject, ["webServer"]);
	handler();
});

test("duplicate installation warns, while other registration failures propagate", () => {
	const previous = console.warn;
	const warnings = [];
	console.warn = (...args) => warnings.push(args);
	try {
		const duplicate = new Error(`webserver: duplicate exact route "${routePath}"`);
		assert.doesNotThrow(() => apply({ webServer: { register() { throw duplicate; } } }));
		assert.equal(warnings.length, 1);
		const failure = new Error("webserver unavailable");
		assert.throws(() => apply({ webServer: { register() { throw failure; } } }), error => error === failure);
	} finally {
		console.warn = previous;
	}
});

test("settings use the active profile and preserve the API, limits and isolation", async () => {
	const root = mkdtempSync(join(tmpdir(), "denia-settings-test-"));
	const keys = ["DSH_HOME", "DSH_PROFILE", "DSH_PROFILE_DIR", "DSH_DESKTOP_PROFILE"];
	const previous = keys.map(key => process.env[key]);
	try {
		keys.forEach(key => delete process.env[key]);
		process.env.DSH_HOME = root;
		process.env.DSH_PROFILE = "desktop";
		process.env.DSH_DESKTOP_PROFILE = "legacy";
		const handle = handler();
		const settings = { contentWidth: 900, msgOpacity: 88, msgFrame: true, lightBackground: "data:image/png;base64,YQ==", darkBackground: null };
		const saved = await request(handle, "PUT", { settings: { ...settings, bubbleCount: 999, unexpected: "discard" } });
		assert.equal(saved.status, 200);
		assert.deepEqual(JSON.parse(saved.body), { ok: true, settings });
		const relative = join("data", "dsh-client-ui-skin-denia", "palette-settings.json");
		assert.deepEqual(JSON.parse(readFileSync(join(root, "profiles", "desktop", relative))), settings);
		assert.deepEqual(JSON.parse((await request(handle, "GET")).body), { ok: true, settings });
		process.env.DSH_PROFILE_DIR = join(root, "custom profile");
		assert.deepEqual(JSON.parse((await request(handle, "GET")).body).settings, {});
		assert.equal((await request(handle, "PUT", { settings })).status, 200);
		assert.deepEqual(JSON.parse(readFileSync(join(process.env.DSH_PROFILE_DIR, relative))), settings);
		delete process.env.DSH_PROFILE_DIR;
		delete process.env.DSH_PROFILE;
		assert.deepEqual(JSON.parse((await request(handle, "GET")).body).settings, {});
		assert.equal((await request(handle, "PUT", { settings })).status, 200);
		assert.deepEqual(JSON.parse(readFileSync(join(root, "profiles", "legacy", relative))), settings);
		assert.equal((await request(handle, "GET", undefined, "192.0.2.1")).status, 403);
		assert.equal((await request(handle, "POST")).status, 405);
		assert.equal((await request(handle, "PUT", "{")).status, 400);
		assert.equal((await request(handle, "PUT", { settings: [] })).status, 400);
		assert.deepEqual(JSON.parse((await request(handle, "GET")).body).settings, settings);
	} finally {
		keys.forEach((key, i) => previous[i] === undefined ? delete process.env[key] : process.env[key] = previous[i]);
		rmSync(root, { recursive: true, force: true });
	}
});
