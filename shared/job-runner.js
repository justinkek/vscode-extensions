// The process one background job runs in (see background-jobs.js): its folder,
// then "run", or "recover" to clean up after a run that was killed.
const fs = require("fs");
const path = require("path");
const { readJson, writeJson, startOf, signalled: there } = require("./background-jobs");

const [dir, how, asNode] = process.argv.slice(2);
// What the job runs sees the window's own environment
if (asNode) process.env.ELECTRON_RUN_AS_NODE = asNode;
else delete process.env.ELECTRON_RUN_AS_NODE;
process.on("SIGHUP", () => {});
const at = (name) => path.join(dir, name);

// What the window wrote for this process alone
const stdin = async () => {
	let text = "";
	try {
		for await (const chunk of process.stdin.setEncoding("utf8")) text += chunk;
	} catch {}
	return text;
};

async function main() {
	const spec = readJson(at("job.json"));
	if (!spec) return;
	const { params } = readJson(at("params.json")) || {};
	writeJson(at("runner.json"), { pid: process.pid, how });
	// Noted while the job starts, which needn't wait for it
	const noted = startOf(process.pid).then((start) => fs.existsSync(dir) && writeJson(at("runner.json"), { pid: process.pid, start, how }));
	const secret = how === "run" ? await stdin() : "";
	const end = async (result) => {
		await noted;
		if (!fs.existsSync(dir)) return;
		if (spec.brief && !fs.readdirSync(dir).some((n) => n.startsWith("shared-")) && !there(spec.waiter.pid)) delete result.value;
		for (const name of fs.readdirSync(dir)) if (name.startsWith("file-")) fs.rmSync(at(name), { force: true });
		const text = JSON.stringify(result);
		writeJson(at("result.json"), secret ? JSON.parse(text.split(JSON.stringify(secret).slice(1, -1)).join("***")) : result);
		// What it was given is kept only to give back after a failure
		if (!result.error && !result.failed) fs.rmSync(at("params.json"), { force: true });
	};
	try {
		const job = require(spec.module)[spec.job];
		if (how === "recover") {
			// A text says what the cleanup did; { done } says the work itself had
			// finished when the job was stopped, and what it changed
			const said = job.recover ? await job.recover(params, readJson(at("state.json")) || {}) : "";
			if (said && said.done) return await end({ error: { message: `it was stopped just after its work was done. ${said.done}`, stopped: true } });
			return await end({ error: { message: `it stopped before it finished.${said ? ` ${said}` : ""}`, stopped: true } });
		}
		let state = {};
		const value = await job(params, {
			dir,
			secret,
			file: (name) => fs.readFileSync(at(`file-${name}`)),
			progress: (message) => writeJson(at("progress.json"), { message }),
			keep: (more) => writeJson(at("state.json"), (state = { ...state, ...more })),
		});
		await end({ value, failed: !!(job.failed && job.failed(value)), unseen: job.unseen && job.unseen(value, params) });
	} catch (err) {
		await end({ error: { ...err, message: err.message } });
	}
}
main();
