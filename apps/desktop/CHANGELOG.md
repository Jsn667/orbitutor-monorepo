# Changelog

## [0.10.0](https://github.com/Jsn667/orbitutor-monorepo/compare/v0.9.0...v0.10.0) (2026-12-22)


### Features

* **core:** add the provisional recommended-models table for hosted onboarding ([b45ef58](https://github.com/Jsn667/orbitutor-monorepo/commit/b45ef58e688f62a9cc05438dec86f514926c4e57))
* **core:** reattach the turn stream at once on the drain's reconnect event ([8e6f2da](https://github.com/Jsn667/orbitutor-monorepo/commit/8e6f2dacf10ad1a2852c0ffb5c211af53202c26c))
* **desktop:** add Better Auth tables and user foreign keys ([fa1d634](https://github.com/Jsn667/orbitutor-monorepo/commit/fa1d6348ab1c03e862e0169e4f45175a974f1142))
* **desktop:** add envelope encryption for hosted per-user secrets ([dcc1fdd](https://github.com/Jsn667/orbitutor-monorepo/commit/dcc1fddf04c253383e1ec30531bfec0d7e8cdb15))
* **desktop:** add hosted account export and deletion ([d61da58](https://github.com/Jsn667/orbitutor-monorepo/commit/d61da58c4b9f3d228f080c1e339ca7c89efbd6bf))
* **desktop:** add hosted dev database, migrations runner and dev:hosted ([6680825](https://github.com/Jsn667/orbitutor-monorepo/commit/6680825ea1a041ae53460943b02edba1625d04e9))
* **desktop:** add hosted Postgres adapters for graph, settings, themes and prompts ([226e971](https://github.com/Jsn667/orbitutor-monorepo/commit/226e971453c5acfec3a77a3e5e0e5da85342ab3f))
* **desktop:** add hosted Postgres chat, job and plugin record stores ([2fd9c4a](https://github.com/Jsn667/orbitutor-monorepo/commit/2fd9c4af7276011283e4455606784b3b78d7774c))
* **desktop:** add hosted presigned uploads and notes import by upload id ([f5be496](https://github.com/Jsn667/orbitutor-monorepo/commit/f5be49601375d3ba9cf9c59b52666e10da8583f7))
* **desktop:** add hosted-mode user context and delegating stores ([7e5983e](https://github.com/Jsn667/orbitutor-monorepo/commit/7e5983ec1784e9e03a65d02b73dc0a126171268b))
* **desktop:** add per-user leases and fly-replay ownership for hosted mode ([d22db0e](https://github.com/Jsn667/orbitutor-monorepo/commit/d22db0e206cd3a5abb7147e53d23b98720d86f2c))
* **desktop:** add the hosted blob store over S3 with a local filesystem driver ([e13ce6e](https://github.com/Jsn667/orbitutor-monorepo/commit/e13ce6e9f2c2f50116c14e463c764af016f2b967))
* **desktop:** add the hosted per-user write-behind queue ([faf566e](https://github.com/Jsn667/orbitutor-monorepo/commit/faf566e2a00589d7b884854b19b0ebf43f422df6))
* **desktop:** add the hosted Postgres auth store with envelope-encrypted secrets ([c64e1b6](https://github.com/Jsn667/orbitutor-monorepo/commit/c64e1b673ef53032c5c4013cb5422d5bffe1a30b))
* **desktop:** allow the practice steps route on the phone gateway ([9eb8da5](https://github.com/Jsn667/orbitutor-monorepo/commit/9eb8da542ad47d505a65b76d54624a35872e1c07))
* **desktop:** boot hosted mode in one place and order each user's load and unload ([585d2ef](https://github.com/Jsn667/orbitutor-monorepo/commit/585d2ef3b0f1267c28fc0bcd440eaf582af5105a))
* **desktop:** confine hosted file tools to the user's scratch dir ([1b294d5](https://github.com/Jsn667/orbitutor-monorepo/commit/1b294d51f2a3aee9b8bfa8674e5f62d6bc0d597b))
* **desktop:** define the shared hosted Postgres adapter contracts ([a0bd7f7](https://github.com/Jsn667/orbitutor-monorepo/commit/a0bd7f79d8ed5e56dbcc51bccd1cc63ea56c2426))
* **desktop:** drain on SIGTERM, evict idle users and add hosted healthz ([a93fa70](https://github.com/Jsn667/orbitutor-monorepo/commit/a93fa70719b7e2e5b74fb1fd99e3d0402f3ab701))
* **desktop:** gate out-of-v1 capabilities in hosted mode ([151a5cf](https://github.com/Jsn667/orbitutor-monorepo/commit/151a5cf6369add411f9c2d178b13ffb197cde85b))
* **desktop:** give hosted plugins the real graph format stamp and move hydrate into PgAdapterModule ([f12158c](https://github.com/Jsn667/orbitutor-monorepo/commit/f12158c53e01648349e5892cdea6512057b39752))
* **desktop:** hide out-of-v1 settings in the web app ([8675f3d](https://github.com/Jsn667/orbitutor-monorepo/commit/8675f3d5342cfeb48d0df5622f66339e990a8c7f))
* **desktop:** hosted account menu and phone-width sidebar drawer ([d37ad25](https://github.com/Jsn667/orbitutor-monorepo/commit/d37ad25454b5e112005bdbc32de86593d8c65c20))
* **desktop:** hosted onboarding replaces the setup gate in the web app ([77da83a](https://github.com/Jsn667/orbitutor-monorepo/commit/77da83a8e0d9d23de0c9e1ee61f5df380261ee79))
* **desktop:** isolate in-process registries per user in hosted mode ([6873e31](https://github.com/Jsn667/orbitutor-monorepo/commit/6873e31f6215158e7da8663caafae39603cee6a6))
* **desktop:** mount a shared @orbitutor/server route in the spike ([5e4fc30](https://github.com/Jsn667/orbitutor-monorepo/commit/5e4fc30b299e37bf149ea424f8801146f7391502))
* **desktop:** pair an iphone on windows and linux ([354d510](https://github.com/Jsn667/orbitutor-monorepo/commit/354d51069f3f6100dea4dcc8db55ce49c28a4ce2))
* **desktop:** per-user model keys and an SSRF-hardened custom endpoint in hosted mode ([f2dda78](https://github.com/Jsn667/orbitutor-monorepo/commit/f2dda7868f05e54905a60b7d2c09299aec23fc3e))
* **desktop:** reopen the events channel at once on the drain's reconnect event ([28d7217](https://github.com/Jsn667/orbitutor-monorepo/commit/28d72170eff67d45997938c753b78a0328d70618))
* **desktop:** restyle the hosted sign-in page ([ea5fd4c](https://github.com/Jsn667/orbitutor-monorepo/commit/ea5fd4cf3b2d376e3c5b51ed265a465b4203d16f))
* **desktop:** retry busy 503s automatically in the hosted client ([1fb91c2](https://github.com/Jsn667/orbitutor-monorepo/commit/1fb91c2f9a575831348de3d970b46777caf01f50))
* **desktop:** reuse the hosted lifecycle for account deletion and resume purges at boot ([2d9d52c](https://github.com/Jsn667/orbitutor-monorepo/commit/2d9d52cc32e22efa7db9153c80b9d6ce919734e8))
* **desktop:** run hosted demo checks in a sandboxed, network-isolated Chromium ([2773966](https://github.com/Jsn667/orbitutor-monorepo/commit/27739667dafdfddfead9b854209b8e6858266eef))
* **desktop:** send a reconnect event before the drain closes an SSE stream ([4d571ee](https://github.com/Jsn667/orbitutor-monorepo/commit/4d571ee9212525f008b83130ea5035f2a41b4f9e))
* **desktop:** serve hosted pages, SSE and turns as the signed-in user ([f888ea6](https://github.com/Jsn667/orbitutor-monorepo/commit/f888ea671163cc283ba49aa91d4d4ff9096e2f4f))
* **desktop:** sign in with Better Auth in hosted mode ([114a319](https://github.com/Jsn667/orbitutor-monorepo/commit/114a319340ccbc521271ecab2268b5d92085725a))
* **desktop:** upload attachments and notes imports from the hosted browser ([ef87c9d](https://github.com/Jsn667/orbitutor-monorepo/commit/ef87c9d2412a93c7f7ea492797303d4d7ca1994e))
* **desktop:** wrap the activity routes with withUser ([81c35a0](https://github.com/Jsn667/orbitutor-monorepo/commit/81c35a03b52427ed1cf4bf5c314e48fa99f576c3))
* **desktop:** wrap the chat routes with withUser ([b2704d3](https://github.com/Jsn667/orbitutor-monorepo/commit/b2704d362916c10d45a3bded0ca700eaee74bd25))
* **desktop:** wrap the events, jobs and search routes with withUser ([eae706b](https://github.com/Jsn667/orbitutor-monorepo/commit/eae706bc819682b623fdb5f8879880f88ec5373b))
* **desktop:** wrap the graph routes with withUser ([592b0a2](https://github.com/Jsn667/orbitutor-monorepo/commit/592b0a2458c907915d00e1126853794101ad3299))
* **desktop:** wrap the hosted app in HostedProvider and render /sign-in bare ([4353ecf](https://github.com/Jsn667/orbitutor-monorepo/commit/4353ecf1f253453a9aec430d0c14edc6a12f8cf9))
* **desktop:** wrap the key, model and provider routes with withUser ([fdf0f76](https://github.com/Jsn667/orbitutor-monorepo/commit/fdf0f7647fdf0865dae10a01683a8a1e6f20b0eb))
* **desktop:** wrap the plugin routes with withUser ([7707869](https://github.com/Jsn667/orbitutor-monorepo/commit/770786907f71f0953f012602b39ed86053adc3c6))
* **desktop:** wrap the settings and theme routes with withUser ([432d0e1](https://github.com/Jsn667/orbitutor-monorepo/commit/432d0e11d2e0be95aceb2f9c83251788b0a33758))
* faster dev onboarding (toolchain prompt, .env.example, startup guide) ([7d717ce](https://github.com/Jsn667/orbitutor-monorepo/commit/7d717ce25519e6278e65ebef67420cd2f89aa4af))
* port the old desktop and phone repos into the monorepo ([629a42d](https://github.com/Jsn667/orbitutor-monorepo/commit/629a42daee34cee5f8ef02dbcecd6b399e93385b))
* **release:** release, update and link from the monorepo repo ([194615c](https://github.com/Jsn667/orbitutor-monorepo/commit/194615c47dee735d276bae1a95a6c077d214f724))
* **server:** add the review ledger store and the practice steps route ([bd5e602](https://github.com/Jsn667/orbitutor-monorepo/commit/bd5e602322bf893a46dc4982326fcc1b50ace8f6))
* **server:** configureAppInfo, the app identity each app passes at boot ([4835bd6](https://github.com/Jsn667/orbitutor-monorepo/commit/4835bd6600075ec224cae2f61f0982b2b86487e6))
* step completion and the strength ring (slice L1) ([af0c25f](https://github.com/Jsn667/orbitutor-monorepo/commit/af0c25f7330751d1fb89a5fc7aecc260c57af0ac))
* **ui:** add the onboarding wizard for the desktop and the web app ([1b9e8b4](https://github.com/Jsn667/orbitutor-monorepo/commit/1b9e8b470fbb7825f50db1f81471e47bc0899d83))
* **ui:** onboarding wizard for the desktop and the web app (L7) ([ad6eff9](https://github.com/Jsn667/orbitutor-monorepo/commit/ad6eff9c3d3296a37eb8cf89299f7e0c26d70674))
* **ui:** serve the shared static files from packages/ui/public ([c6456fa](https://github.com/Jsn667/orbitutor-monorepo/commit/c6456fa671bd9b368ba7c9bad91952aebddbcfed))
* **web:** OrbiTutor on the web, with shared server and UI packages ([751c85a](https://github.com/Jsn667/orbitutor-monorepo/commit/751c85ac71f5b89a8b65cfb6ecd9bc2ab9283297))


### Bug Fixes

* **desktop:** answer 404 for another user's chat in the coverage extract route ([6a3cc03](https://github.com/Jsn667/orbitutor-monorepo/commit/6a3cc03e34397b0e7f2a80867035907b19d9dfe4))
* **desktop:** answer 404 for foreign ids before validating the request ([ec7df0d](https://github.com/Jsn667/orbitutor-monorepo/commit/ec7df0d42d125cebf97bbcae676f9b0706264877))
* **desktop:** answer a keyless dictation token request with 409 in hosted mode ([5e7b890](https://github.com/Jsn667/orbitutor-monorepo/commit/5e7b89099d9061d06c3b3413824dbff90ae589ef))
* **desktop:** answer pages a machine cannot serve with 503 and Retry-After ([ffa6ec7](https://github.com/Jsn667/orbitutor-monorepo/commit/ffa6ec7f3041aba5a05ac994c6383fb0bd0104a2))
* **desktop:** build the standalone server payload in the monorepo ([0d2485f](https://github.com/Jsn667/orbitutor-monorepo/commit/0d2485f8d47453c2a6188515a1c216d0f6e52b64))
* **desktop:** default the drain's kill timeout to 300 s, matching fly.toml ([caae66e](https://github.com/Jsn667/orbitutor-monorepo/commit/caae66e4934dee73535dad0946c4e987c0049884))
* **desktop:** drop an unknown eslint rule from withUser ([e17b885](https://github.com/Jsn667/orbitutor-monorepo/commit/e17b8854caf6488de3bfd6696022df222705076e))
* **desktop:** end a hosted turn stream only after its flush is confirmed ([6bee88f](https://github.com/Jsn667/orbitutor-monorepo/commit/6bee88f9dcafbe3aa8084d909517602a039ba328))
* **desktop:** give the hosted sign-in redirect an absolute Location ([caf370b](https://github.com/Jsn667/orbitutor-monorepo/commit/caf370bce7eef238d80f7f8c96a576dcde347019))
* **desktop:** keep draining when a second SIGTERM arrives ([385bf42](https://github.com/Jsn667/orbitutor-monorepo/commit/385bf4213ebb7c750fd9d48678870a8a14a642e7))
* **desktop:** keep each route handler's type through withUser ([f7e766f](https://github.com/Jsn667/orbitutor-monorepo/commit/f7e766f4308d5b197d5ddc23166b952de4ea7ecd))
* **desktop:** keep plugin enable/disable state across machines ([b91fd76](https://github.com/Jsn667/orbitutor-monorepo/commit/b91fd76b6e409753bdb949e02665455ef5aad052))
* **desktop:** keep the plugin API reference and path pins current ([27ff318](https://github.com/Jsn667/orbitutor-monorepo/commit/27ff3188c9614df5585dd67a2750a4640caaf8f0))
* **desktop:** let the SIGTERM drain finish under dev:hosted and check it in the smoke ([d9d16a0](https://github.com/Jsn667/orbitutor-monorepo/commit/d9d16a0d84a14938b62f8c7fbd1a4401e4a338f0))
* **desktop:** make the sign-in buttons plain forms that work before hydration ([702ffcf](https://github.com/Jsn667/orbitutor-monorepo/commit/702ffcf8a85558eb1ac13db0ed4e4fb565da673c))
* **desktop:** omit the machine's plugins path from the hosted plugin catalog ([400441b](https://github.com/Jsn667/orbitutor-monorepo/commit/400441b976b6a5c1ad09e1a6885bbff0d6893630))
* **desktop:** only the Electron shell counts as the desktop IPC parent ([d1499a7](https://github.com/Jsn667/orbitutor-monorepo/commit/d1499a7a14afc5aca7c648e9f81f72381ea36a49))
* **desktop:** open the events channel at once, not at the first ping ([ba3d06c](https://github.com/Jsn667/orbitutor-monorepo/commit/ba3d06c8158bf61f924156b59b14c885416d94a2))
* **desktop:** open the events channel at once, not at the first ping ([00f7cbb](https://github.com/Jsn667/orbitutor-monorepo/commit/00f7cbb1b876de05da55657f63c6f735e9938f32))
* **desktop:** re-point the runtime smokes to the monorepo layout ([26df8a1](https://github.com/Jsn667/orbitutor-monorepo/commit/26df8a1db2dc3464fa93935d045f41766831be46))
* **desktop:** refuse tampered and expired fs-driver upload URLs like S3 ([8fe6a87](https://github.com/Jsn667/orbitutor-monorepo/commit/8fe6a87f4b4862c08c55dab81a71201b4021f1d0))
* **desktop:** use one neutral message for every busy 503 ([a15c7d7](https://github.com/Jsn667/orbitutor-monorepo/commit/a15c7d7e6a49ef6d29c8d1dbdd52d2f419844a30))
* **ui:** import the practice code from the core barrel ([d41e772](https://github.com/Jsn667/orbitutor-monorepo/commit/d41e7721ccd411f1c046d0fd9a211d205c5ebd55))


### Performance Improvements

* **desktop:** faster plan label smoke in the standalone jobs ([1c015e9](https://github.com/Jsn667/orbitutor-monorepo/commit/1c015e946c59af34867cd734f0822996aa408c19))
* **desktop:** faster plan label smoke in the standalone jobs ([ae31872](https://github.com/Jsn667/orbitutor-monorepo/commit/ae31872a1bd731e35adc0a54f5e9e271507bdc5d))
* **desktop:** faster plugin setup and plan label smoke ([8753e62](https://github.com/Jsn667/orbitutor-monorepo/commit/8753e625fe7e8ea6f0447f5842c0effd85d68553))

## [0.9.0](https://github.com/cnovelles/orbitutor/compare/v0.8.0...v0.9.0) (2026-12-04)


### Features

* **desktop:** turn on automatic updates from the orbitutor releases ([#19](https://github.com/cnovelles/orbitutor/issues/19)) ([e418fea](https://github.com/cnovelles/orbitutor/commit/e418fea588d2911484e7c0679935373097d47a92))
* **release:** sign and notarize the mac installers by hand ([#13](https://github.com/cnovelles/orbitutor/issues/13)) ([81ec12e](https://github.com/cnovelles/orbitutor/commit/81ec12e90bd8f5529824d26186922c401dbcc7e2))


### Bug Fixes

* **phone-access:** harden the phone gateway (review items 3 to 7) ([#15](https://github.com/cnovelles/orbitutor/issues/15)) ([6c2782e](https://github.com/cnovelles/orbitutor/commit/6c2782e2f86e3b2a8acdbe10f81dbf34f3d194b8))
* **release:** limit helper entitlements and keep tests out of the payload ([#14](https://github.com/cnovelles/orbitutor/issues/14)) ([7c94f16](https://github.com/cnovelles/orbitutor/commit/7c94f161adeeba2e2964d45d9c19db285b284241))

## [0.8.0](https://github.com/cnovelles/learnharness/compare/v0.7.0...v0.8.0) (2026-12-01)


### Features

* **chats:** add problemCount to the session list summary ([596efb8](https://github.com/cnovelles/learnharness/commit/596efb8b91ae9ec1a98b5d9b60bcae7c1613fb0e))
* **desktop:** add a sandbox launcher on throwaway data ([#4](https://github.com/cnovelles/learnharness/issues/4)) ([bc57d9d](https://github.com/cnovelles/learnharness/commit/bc57d9d3476978d50099a8ecb5831793b9afc763))
* **desktop:** copy the learnharness data folder on the first orbitutor start ([#9](https://github.com/cnovelles/learnharness/issues/9)) ([9154991](https://github.com/cnovelles/learnharness/commit/9154991485deaa2eb2121e1585db34231833a2b9))
* **desktop:** turn off the upstream startup notices ([c5dd344](https://github.com/cnovelles/learnharness/commit/c5dd344a71858ddb93073c9778c37ee103027876))
* **icons:** use the orbitutor logo for the app icon and the sidebar mark ([#5](https://github.com/cnovelles/learnharness/issues/5)) ([8b7321e](https://github.com/cnovelles/learnharness/commit/8b7321ee75fb8a9fcaebf789083a33c71ac6a1c7))
* **phone-access:** allow the phone to read image snapshots ([819b6c7](https://github.com/cnovelles/learnharness/commit/819b6c71f5cea49a163e7ad3259d88b9ab1b16f0))
* **phone-access:** let the phone change folders through checked writes ([4b39942](https://github.com/cnovelles/learnharness/commit/4b39942cedc5694479b1631037fd7e4ceb4c8fe9))
* **rebrand:** add the learnharness to orbitutor rename script ([#8](https://github.com/cnovelles/learnharness/issues/8)) ([a3bfdf1](https://github.com/cnovelles/learnharness/commit/a3bfdf148d00837238318b870bfd8cd28506d9fd))
* **themes:** add the orbitutor grove theme and make it the default ([#2](https://github.com/cnovelles/learnharness/issues/2)) ([77326c3](https://github.com/cnovelles/learnharness/commit/77326c3bdf94d0abf42df051a17f6dc3be4436bd))


### Bug Fixes

* **phone-access:** restore the lazy app version and the quit cleanup ([791b471](https://github.com/cnovelles/learnharness/commit/791b47136d4390b0fa7bd63b49e7a1df5f653df5))
* **phone-access:** run checked writes one at a time and check the phone again ([84d5d0e](https://github.com/cnovelles/learnharness/commit/84d5d0e157a75916d62197fec6bd4b74c572f6cd))
* **rebrand:** keep the old name in the changelog ([#12](https://github.com/cnovelles/learnharness/issues/12)) ([3038f9f](https://github.com/cnovelles/learnharness/commit/3038f9fc51625d4e1c900280657e178e26c5342b))
* **sandbox:** check both real data folders before and after a run ([0344808](https://github.com/cnovelles/learnharness/commit/03448084ba9bc1f87829ee9b333fce83f9b6d2ca))
