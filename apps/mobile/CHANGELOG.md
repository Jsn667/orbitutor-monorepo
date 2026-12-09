# Changelog

## [0.10.0](https://github.com/Jsn667/orbitutor-monorepo/compare/mobile-v0.9.0...mobile-v0.10.0) (2026-12-09)


### Features

* faster dev onboarding (toolchain prompt, .env.example, startup guide) ([7d717ce](https://github.com/Jsn667/orbitutor-monorepo/commit/7d717ce25519e6278e65ebef67420cd2f89aa4af))
* **release:** release, update and link from the monorepo repo ([194615c](https://github.com/Jsn667/orbitutor-monorepo/commit/194615c47dee735d276bae1a95a6c077d214f724))
* **web:** OrbiTutor on the web, with shared server and UI packages ([751c85a](https://github.com/Jsn667/orbitutor-monorepo/commit/751c85ac71f5b89a8b65cfb6ecd9bc2ab9283297))


### Bug Fixes

* **desktop:** build the standalone server payload in the monorepo ([0d2485f](https://github.com/Jsn667/orbitutor-monorepo/commit/0d2485f8d47453c2a6188515a1c216d0f6e52b64))

## [0.9.0](https://github.com/cnovelles/orbitutor-mobile/releases/tag/v0.9.0) (2026-12-04)

This version uses pairing protocol 3. It works with the OrbiTutor Mac app 0.9.0 (protocol 3) and 0.8.0 (protocol 2).


### Features

* add the LearnHarness phone app (issues 02 to 08 slice C1) ([4a7ab79](https://github.com/cnovelles/orbitutor-mobile/commit/4a7ab795ea244bb3b4cf991ea0ef925f5fa476fd))
* **app:** rename the phone app to orbitutor ([#29](https://github.com/cnovelles/orbitutor-mobile/issues/29)) ([0701e5e](https://github.com/cnovelles/orbitutor-mobile/commit/0701e5e2232ec75c6420d469a19e7f59ef3f0954))
* **graph:** add the chains screen with the chain sheet ([#6](https://github.com/cnovelles/orbitutor-mobile/issues/6)) ([7afeab3](https://github.com/cnovelles/orbitutor-mobile/commit/7afeab3bbf54a6cf275d124f7584731f3323f38d))
* **graph:** add the pipeline cost number, sheet and run pills ([#8](https://github.com/cnovelles/orbitutor-mobile/issues/8)) ([d92fd30](https://github.com/cnovelles/orbitutor-mobile/commit/d92fd3068b7c230dfbd502061d952aad8d25a131))
* **graph:** fit the region labels to a phone screen ([#4](https://github.com/cnovelles/orbitutor-mobile/issues/4)) ([ee1ff24](https://github.com/cnovelles/orbitutor-mobile/commit/ee1ff24ae879a9dbed71dcde2970dc2383ebffe4))
* **icons:** use the orbitutor logo for the app icon and the splash ([#22](https://github.com/cnovelles/orbitutor-mobile/issues/22)) ([5c87029](https://github.com/cnovelles/orbitutor-mobile/commit/5c8702949365626ea9facda035abb8d615419c1c))
* **pairing:** pair with the protocol 3 mac that asks to allow the phone ([#38](https://github.com/cnovelles/orbitutor-mobile/issues/38)) ([1910e1d](https://github.com/cnovelles/orbitutor-mobile/commit/1910e1dba8ea6ae3f831c35ccf31786844d10d90))
* **session:** add the session stats line and sheet ([#9](https://github.com/cnovelles/orbitutor-mobile/issues/9)) ([d07ae13](https://github.com/cnovelles/orbitutor-mobile/commit/d07ae13022177b841fdd6206a429c953c00bdbc1))
* **session:** open a session at the node's message ([#2](https://github.com/cnovelles/orbitutor-mobile/issues/2)) ([4471458](https://github.com/cnovelles/orbitutor-mobile/commit/4471458bb60d90f541a78ee1fa8352fe226b7e9d))
* **session:** show visual and demo artifacts in locked webviews ([#11](https://github.com/cnovelles/orbitutor-mobile/issues/11)) ([aaa6c0f](https://github.com/cnovelles/orbitutor-mobile/commit/aaa6c0fe8746dcafa100e4464b5936e59ffdf5f8))
* **settings:** show where lessons run, with coming soon modes ([#31](https://github.com/cnovelles/orbitutor-mobile/issues/31)) ([d363209](https://github.com/cnovelles/orbitutor-mobile/commit/d3632092cba697b2d9c91062d4a2f97a9b85ff4e))
* **store:** add the local sqlite store, the outbox and the session mirror ([#10](https://github.com/cnovelles/orbitutor-mobile/issues/10)) ([b184c36](https://github.com/cnovelles/orbitutor-mobile/commit/b184c368b73b119cb439e96878bf8cf952b3f1a2))
* **ui:** use the orbitutor grove palette ([#14](https://github.com/cnovelles/orbitutor-mobile/issues/14)) ([0eb2f81](https://github.com/cnovelles/orbitutor-mobile/commit/0eb2f81a14d5439d63b40236a62c61ca540a22b1))
* **website:** add a favicon.ico, isolation headers and a deploy guard ([#20](https://github.com/cnovelles/orbitutor-mobile/issues/20)) ([8df7071](https://github.com/cnovelles/orbitutor-mobile/commit/8df70719af26d0d42b9fd2c8ad4510b96d600944))
* **website:** add the desktop downloads ([#36](https://github.com/cnovelles/orbitutor-mobile/issues/36)) ([7603184](https://github.com/cnovelles/orbitutor-mobile/commit/76031846c618bc884d7046234dca69cc921d45f3))
* **website:** add the orbitutor landing page ([#16](https://github.com/cnovelles/orbitutor-mobile/issues/16)) ([ff22b1e](https://github.com/cnovelles/orbitutor-mobile/commit/ff22b1e7e31ea1866041008eb386280c9fc7e634))


### Bug Fixes

* **errors:** map the renamed gateway text for an unready mac ([#26](https://github.com/cnovelles/orbitutor-mobile/issues/26)) ([1b7a99b](https://github.com/cnovelles/orbitutor-mobile/commit/1b7a99baf6d97d34659405573870bcbc81e5e38d))
* **store:** check for the sqlite native module before the load ([#13](https://github.com/cnovelles/orbitutor-mobile/issues/13)) ([16e55ee](https://github.com/cnovelles/orbitutor-mobile/commit/16e55eee4bf82b9ea19affac89ed9cb766f513fc))
* **test:** stop the spinner timers in the markdown loop tests ([#7](https://github.com/cnovelles/orbitutor-mobile/issues/7)) ([1c4cf73](https://github.com/cnovelles/orbitutor-mobile/commit/1c4cf739a1232869397956cacd4981973bb17b5f))
* **website:** make the header, main and footer clear zones ([#27](https://github.com/cnovelles/orbitutor-mobile/issues/27)) ([7643c17](https://github.com/cnovelles/orbitutor-mobile/commit/7643c17455243b10b7dc6ed71d34d550536dd7c8))
* **website:** make the tab icon fill its square ([#25](https://github.com/cnovelles/orbitutor-mobile/issues/25)) ([b876e50](https://github.com/cnovelles/orbitutor-mobile/commit/b876e50e06308959a5016a4eda00c40fd5b21e17))


### Performance Improvements

* **graph:** blur the region bitmap in skia, not in js ([#5](https://github.com/cnovelles/orbitutor-mobile/issues/5)) ([35779ad](https://github.com/cnovelles/orbitutor-mobile/commit/35779ade193d13d534780402fa564df6163eb412))
* **graph:** draw the canvas shapes on the gpu and fix the pinch jump ([#3](https://github.com/cnovelles/orbitutor-mobile/issues/3)) ([fae0464](https://github.com/cnovelles/orbitutor-mobile/commit/fae04646d790c3b3caa52839261fbe925697057c))
