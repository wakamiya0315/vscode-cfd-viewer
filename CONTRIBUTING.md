# Contributing

## Building and testing

```bash
npm install
npm run build        # bundles out/extension.js and out/webview.js
npm test             # reader tests (VTK files written by VTK itself, synthetic OpenFOAM cases)
npm run package      # builds cfd-viewer-<version>.vsix
```

Press F5 in VS Code to start an Extension Development Host. Other tools:

- `node scripts/inspect.mjs <file or case>` prints what the readers see.
- `npm run preview` serves the webview in a normal browser at `http://localhost:5178/?path=<file or case>`.
- `node scripts/vscode-smoke.mjs <out dir> <file or case>...` opens the data in a separate VS Code instance (throwaway
  profile), turns on arrows and streamlines, and saves a screenshot and a CSV of each through the extension.
- `test/fixtures/make_fixtures.py` (needs `pyvista`) rewrites the VTK test files and the values VTK reads from them.

## Releasing

1. Raise `version` in `package.json` (`npm version <x.y.z> --no-git-tag-version`) and add a `## <x.y.z>` section to
   `CHANGELOG.md`.
2. Commit, push, then tag and push the tag: `git tag v<x.y.z> && git push origin v<x.y.z>`.

The [Release workflow](.github/workflows/release.yml) then runs the tests, publishes the VSIX to the VS Code
Marketplace and creates the GitHub release with the VSIX and the CHANGELOG section. It signs in to the Marketplace
through the publisher's Trusted Publishing policy (OIDC), so the repository holds no Marketplace token.
