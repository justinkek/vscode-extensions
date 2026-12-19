const withoutComments = (vscode) => ({
	reviews: { watchers: new Set() },
	commentFilter: () => ({ resolved: true, unresolved: true }),
	showErrorMessage: (...args) => vscode.window.showErrorMessage(...args),
	onFilter: () => ({ dispose() {} }),
	usePages() {},
});

module.exports = { withoutComments };
