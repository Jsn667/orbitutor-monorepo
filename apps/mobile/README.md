# OrbiTutor for iPhone

OrbiTutor is an AI tutor that starts from what you already understand. It plans a path to your goal and teaches it one step at a time.

This repository has the iPhone app. The app pairs with the [OrbiTutor desktop app](https://github.com/cnovelles/orbitutor), which runs the lessons. You can read, answer and practice on your phone, and explore your knowledge graph.

The app is in beta. See [orbitutor.com](https://orbitutor.com) for the desktop download.

## Run it

You need a Mac with Xcode 26.4 or later, and the Node version in [`.nvmrc`](.nvmrc).

The app uses code from the desktop repository, so the two folders must be next to each other:

```bash
git clone -b mobile/phone-access https://github.com/cnovelles/orbitutor.git
git clone https://github.com/cnovelles/orbitutor-mobile.git
(cd orbitutor && npm ci)
cd orbitutor-mobile
npm ci
npm run ios
```

The last command builds the app and opens it in the iOS Simulator. Expo Go does not work, because the app has its own native code.

To install the app on an iPhone and pair it, see the [setup guide](docs/SETUP.md).

## Check a change

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
```

## Documentation

- [Setup](docs/SETUP.md): the desktop app, the iPhone app and the pairing
- [Transport security](docs/TRANSPORT-SECURITY.md): how the phone and the computer connect
- [Decisions](docs/DECISIONS.md): the big technical decisions and their reasons
- [Releases](docs/RELEASES.md) and the [changelog](CHANGELOG.md)

## License

This app is a work based on [LearnHarness](https://github.com/amosblomqvist/learnharness) by Amos Blomqvist. It uses LearnHarness code (`src/lib/shared.ts` imports the shared core through `@orbitutor/core`, in `packages/core` of this monorepo), and the desktop app in `apps/desktop` has changes for phone access.

The license is the GNU Affero General Public License, version 3 only ([AGPL-3.0](LICENSE)), the same as LearnHarness.
