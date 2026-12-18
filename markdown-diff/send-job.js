// The file a send's background job is started by: see shared/review/sends.js.
// upload is for a window that loaded its code before shared/upload-job.js
const { send } = require("../shared/review/send-job");
const { upload } = require("../shared/upload-job");

module.exports = { send, upload };
