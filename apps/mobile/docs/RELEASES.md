# Versions and releases (OrbiTutor iPhone app)

Decision: D-021 in `docs/DECISIONS.md`. The desktop app has the same scheme in its own file: `apps/desktop/docs/fork-releases.md`. Both apps release from the monorepo `Jsn667/orbitutor-monorepo`; the desktop gets `v<version>` tags, the phone `mobile-v<version>` pre-releases.

## The version scheme

- The iPhone app has its own [semver](https://semver.org) line. The Mac app (the desktop fork) has a different line. The two apps do not share a number.
- The first version is `0.9.0` (the TestFlight beta). The app stays on `0.x` until the public launch. The launch release is `1.0.0`.
- The pairing protocol number (`PROTOCOL` in `src/lib/pairing.ts`) decides which phone and Mac versions work together. Raise it for each change that an older Mac or an older phone cannot read. Each release note gives the protocol number and the Mac versions that work with it.
- The tag is `mobile-v<version>`, for example `mobile-v0.9.0`. (Before the monorepo, the tags of the phone repo were `v<version>`. In the monorepo, `v<version>` tags start the desktop release.)

How the next version comes from the commits (Conventional Commits):

| Commit                         | Before 1.0.0 | From 1.0.0 |
| ------------------------------ | ------------ | ---------- |
| `fix:`                         | patch        | patch      |
| `feat:`                        | minor        | minor      |
| `feat!:` or `BREAKING CHANGE:` | minor        | major      |

## The two iOS numbers

| iOS key                                    | Source                                                                                          | Example |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------- | ------- |
| `CFBundleShortVersionString` (the version) | `version` in `app.json`. release-please changes it.                                             | `0.9.0` |
| `CFBundleVersion` (the build number)       | `buildNumber()` in `app.config.ts`: the number of commits on the branch, or `IOS_BUILD_NUMBER`. | `31`    |

- App Store Connect refuses an upload with a build number that it already has. Upload only builds of `master`, so that the number grows.
- To upload a second build of the same commit, set `IOS_BUILD_NUMBER` to a higher number for that build. A value that is not a positive whole number stops the build with a message.
- `ios/` is generated (`npx expo prebuild`), so a new version or build number reaches the Xcode project only after a prebuild.
- Settings shows both numbers at the bottom, for example "Version 0.9.0 (31)".

## How a release starts

1. Merge commits into `master`.
2. The `Release PR` workflow (`.github/workflows/release-please.yml`) keeps one release PR open. The PR changes `version` in `package.json` and `app.json` and adds the new section to `CHANGELOG.md`.
3. Read the release PR. Add the protocol number and the Mac versions that work with it to the new CHANGELOG section.
4. Merge the release PR. release-please then makes the tag and a GitHub release. It uploads nothing to App Store Connect.
5. Build and upload the iOS app from the tagged commit (the App Store plan, issue 23 in PR #17).

## How to upload a build to TestFlight

Uploads need the owner's yes. Build only from the tagged commit, in a clean checkout.

1. Run `npm ci`.
2. Run `npx expo prebuild --clean --platform ios --no-install`.
3. Run `LANG=en_US.UTF-8 pod install` in `ios/`. Without the UTF-8 setting, CocoaPods stops.
4. Run `xcodebuild archive` with the workspace `OrbiTutor.xcworkspace`, the scheme `OrbiTutor`, `-configuration Release` and `-destination generic/platform=iOS`.
5. Make an export options file with the method `app-store-connect`, the destination `upload`, the team ID, and `manageAppVersionAndBuildNumber` set to false.
6. Run `xcodebuild -exportArchive` with that file and `-allowProvisioningUpdates`. The owner must be signed in to Xcode.

The "Upload Symbols Failed" warnings are for prebuilt frameworks. They do not stop the upload.

## One-time setup

- In the repo settings, turn on "Allow GitHub Actions to create and approve pull requests" (Settings, Actions, General). Without it, the workflow cannot open the release PR. This is done (2026-11-30).

What a release cannot do by itself (checked 2026-11-30):

- Workflows get a read-only token by default. Only `release-please.yml` asks for write access, and its action is pinned to a commit SHA.
- A tag or a release that release-please makes starts no other workflow.
- The website deploy waits for the owner's approval in the GitHub environment `website`.
- The repos have no signing or App Store secrets. No workflow signs, notarizes or uploads an app.
- A workflow from an outside contributor's PR waits for the owner's approval and gets a read-only token. No workflow uses `pull_request_target`.

- A PR that release-please opens with the default `GITHUB_TOKEN` does not start the CI workflow. Run the checks locally before you merge the release PR, or start CI by hand.
