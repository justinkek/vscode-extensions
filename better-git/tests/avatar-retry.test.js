// Checks that an avatar GitHub couldn't be asked for, as with no network, is
// asked for again, while one GitHub doesn't have isn't. https is a stand-in.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();

// What the next request is answered with: an error, or a status
let next;
let asked = 0;
const https = {
	get(url, options, answer) {
		asked++;
		const request = new EventEmitter();
		request.destroy = () => request.emit("error", new Error("destroyed"));
		const reply = next;
		setImmediate(() => {
			if (reply instanceof Error) return request.emit("error", reply);
			const response = new EventEmitter();
			Object.assign(response, { statusCode: reply.status, headers: { "content-type": reply.type || "" }, resume() {} });
			answer(response);
			if (reply.body) response.emit("data", Buffer.from(reply.body));
			response.emit("end");
		});
		return request;
	},
};

(async () => {
	const { vscode } = fakeVscode();
	load(path.join(__dirname, ".."), vscode, { https });
	const { Avatars } = require("../blame");
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "avatar-retry."));
	const wait = async () => {
		await new Promise((r) => setTimeout(r, 30));
		await settle();
	};
	// Each window starts with nothing in memory
	const window = async (email, reply) => {
		next = reply;
		asked = 0;
		const landed = [];
		new Avatars(folder).get("Sam", email, () => landed.push(email));
		await wait();
		return [asked, landed.length];
	};
	check("with no network the avatar is asked for", await window("sam@example.com", new Error("ENOTFOUND")), [1, 0]);
	check("and asked for again by a later window, which gets it", await window("sam@example.com", { status: 200, type: "image/png", body: "png" }), [1, 1]);
	check("GitHub's server failing is asked again too", [await window("kim@example.com", { status: 503 }), await window("kim@example.com", { status: 503 })], [[1, 0], [1, 0]]);
	check("one GitHub doesn't have is asked for once", [await window("lee@example.com", { status: 404 }), await window("lee@example.com", { status: 404 })], [[1, 0], [0, 0]]);
	fs.rmSync(folder, { recursive: true, force: true });
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
