const path = require("path");

const siblingDir = (name) => path.join(__dirname, "..", name);

module.exports = { siblingDir };
