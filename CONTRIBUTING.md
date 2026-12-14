# Contributing

Setting up the extension locally is covered in the [README](README.md#development). This page covers what happens to a change after that: how to title a pull request, how it is merged, and how it becomes a release on the Chrome Web Store.

## Pull request titles

The title of a pull request must follow [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<optional scope>): <description>
```

The version number is computed from these titles, so the type matters:

| Title starts with | Example | Effect on the next release |
|---|---|---|
| `fix:` | `fix: handle problems without a slug` | Patch: 1.10.2 → 1.10.3 |
| `feat:` | `feat: add a topic index to the README` | Minor: 1.10.2 → 1.11.0 |
| `feat!:`, `fix!:` (any type with `!`) | `feat!: change the folder layout` | Major: 1.10.2 → 2.0.0 |
| `docs:`, `chore:`, `ci:`, `test:`, `refactor:`, `perf:`, `build:`, `style:`, `revert:` | `docs: explain the release process` | No release on its own |

The type is lowercase, followed by a colon and one space.

The **PR title** check runs on every pull request and fails when the title does not match. Its summary also tells you which release the title leads to. Fix the title and the check runs again; no new commit is needed.

Use `fix` or `feat` only when users of the extension get something different. A change to the tests, the workflows or the documentation is not a `fix`, even when it fixes something for developers.

## Commits

Commits inside a pull request do not have to follow the convention. The check lists the ones that do not as a warning, as a reminder to squash.

## Merging (maintainers)

- **Squash and merge** is the default. The pull request title becomes the commit on `main`, which is what the check validated.
- **Create a merge commit** only when every commit of the pull request follows the convention and is worth keeping, for example to keep the commits of another author as they are. Commits that do not follow the convention are ignored when the version is computed.

## Releasing (maintainers)

Nobody edits the version by hand.

1. Each push to `main` runs the **Release** workflow. [release-please](https://github.com/googleapis/release-please) opens a pull request named `chore(main): release X.Y.Z`, or updates it if it is already open. It contains the new `version` in `manifest.json` and the new section of `CHANGELOG.md`.
2. That pull request stays open and collects changes as they are merged. No release pull request exists while `main` only has changes that do not cause a release.
3. To release, merge the release pull request. The workflow then:
   1. creates the tag `vX.Y.Z` and the GitHub release;
   2. runs the tests on that tag;
   3. builds the package and checks it (see below);
   4. attaches the zip to the GitHub release;
   5. uploads it to the Chrome Web Store and submits it for review.
4. The new version is live once Google has reviewed it. The workflow ends when the submission is accepted for review, not when it is published.

### What goes in the package

The package is the committed files of the tag, minus the paths marked `export-ignore` in [.gitattributes](.gitattributes) (tests, workflows, documentation), plus an `environment.js` generated from the OAuth secrets. A new file or folder ships by default; add it to `.gitattributes` if it must not.

Before zipping, the build fails if `manifest.json` does not carry the version of the tag, or if a file referenced by the manifest, by an `import`, or by `popup.html` is missing. The same build runs in CI on every pull request, with placeholder credentials.

### If the publish job fails

The tag and the GitHub release already exist at that point, so do not create them again. Fix the cause, then run the **Release** workflow by hand (**Actions → Release → Run workflow**) with mode `publish` and the tag, for example `v1.10.3`.

The Chrome Web Store refuses a package whose version is not higher than the one already uploaded. If a broken version was uploaded, merge the fix and release the next version.

## Release setup (maintainers, once)

### Repository settings

- **Settings → Actions → General → Workflow permissions:** tick *Allow GitHub Actions to create and approve pull requests*. Without it, release-please cannot open the release pull request.
- **Settings → General → Pull Requests:** for *Allow squash merging*, set the default commit message to *Pull request title*. Otherwise a pull request with a single commit is squashed under that commit's message, not under the checked title.

### Secrets

Add these under **Settings → Secrets and variables → Actions**:

| Secret | Value |
|---|---|
| `OAUTH_CLIENT_ID` | Client ID of the production GitHub OAuth app |
| `OAUTH_CLIENT_SECRET` | Client secret of the same app |
| `CWS_SERVICE_ACCOUNT_JSON` | Full content of the service account JSON key (see below) |
| `CWS_PUBLISHER_ID` | Publisher ID, shown in the Developer Dashboard under **Publisher → Settings** |
| `CWS_EXTENSION_ID` | The 32-character ID of the extension |

### Chrome Web Store service account

1. In a Google Cloud project, enable the **Chrome Web Store API**.
2. Create a service account (**IAM & Admin → Service Accounts**). It needs no role.
3. Create a JSON key for it and paste the whole file into `CWS_SERVICE_ACCOUNT_JSON`.
4. In the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole/), open the **Account** section and add the service account's email address. A publisher can have one service account.

Google's own instructions are in [Use the Chrome Web Store API](https://developer.chrome.com/docs/webstore/using-api) and [Service accounts](https://developer.chrome.com/docs/webstore/service-accounts).

### Check the setup

Run the **Release** workflow by hand with mode `check-credentials`. It signs in with the service account and reads the status of the extension. It uploads nothing and changes nothing in the store.
