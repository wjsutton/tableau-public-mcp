# Releasing to npm

Pushing a version tag publishes the package via
`.github/workflows/publish.yml` (see "Workflow file" below; it has to be added
by someone with workflow permission, e.g. through the GitHub web UI). The workflow checks the tag matches
`package.json`, then runs `npm ci`, `npm audit --audit-level=high`, the build
and the tests before publishing with provenance.

## One-time setup

0. Create `.github/workflows/publish.yml` with the contents under "Workflow file".
1. On npmjs.com, create a **granular access token** with read and write
   permission on `@wjsutton/tableau-public-mcp-server`, and enable the option
   that lets it bypass 2FA for publishing.
2. In the GitHub repo, go to Settings, Secrets and variables, Actions, and add
   a repository secret named `NPM_TOKEN` containing that token.

## Each release

1. Bump `version` in `package.json` and merge the change to `main`.
2. Tag the merge commit and push the tag:

   ```bash
   git checkout main && git pull
   git tag v1.2.3
   git push origin v1.2.3
   ```

3. Watch the run under the repo's Actions tab. If the tag does not match
   `package.json`, the run fails before anything is published.

Published versions cannot be overwritten, so a failed or wrong release needs a
new version number.

## Workflow file

Save as `.github/workflows/publish.yml`:

```yaml
name: Publish to npm

# Publishes when a version tag is pushed, e.g.:
#   git tag v1.1.0 && git push origin v1.1.0
# Requires an `NPM_TOKEN` repository secret (npm granular access token with
# read and write access to this package, set to bypass 2FA for publishing).
on:
  push:
    tags:
      - "v*"

permissions:
  contents: read
  id-token: write # npm provenance

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 22
          registry-url: https://registry.npmjs.org

      - name: Check tag matches package.json version
        run: |
          PKG_VERSION="v$(node -p "require('./package.json').version")"
          if [ "$GITHUB_REF_NAME" != "$PKG_VERSION" ]; then
            echo "Tag $GITHUB_REF_NAME does not match package.json version $PKG_VERSION"
            exit 1
          fi

      - run: npm ci

      - run: npm audit --audit-level=high

      - run: npm run build

      - run: npm test

      - name: Publish
        run: npm publish --provenance --access public
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
```
