// How long ago a time was, and its date and time, as every extension words
// them (see shared/ago.js); a tooltip line gives both, "3 Nov 2026, 14:06
// (2 days ago)"
const shared = require("../shared/ago");

const ago = (iso, now) => shared.ago(iso, now);
const at = (iso, now) => `${shared.at(iso)} (${shared.ago(iso, now)})`;

module.exports = { ago, at, dateTime: shared.at };
