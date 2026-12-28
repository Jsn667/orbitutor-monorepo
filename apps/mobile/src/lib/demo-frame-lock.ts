/**
 * Runs in every frame of a demo page before the first script of that frame
 * (D-031). The page rules (CSP) do not cover these functions, and the network
 * limit of modules/app-guards is a proxy, which has no effect on UDP. A child
 * frame has its own copies, so a lock in the document of the demo is not
 * enough. No imports: modules/app-guards/tests uses this file on macOS.
 */
const NAMES = [
	"RTCPeerConnection",
	"webkitRTCPeerConnection",
	"RTCDataChannel",
	"RTCRtpSender",
	"RTCRtpReceiver",
	"RTCRtpTransceiver",
	"RTCIceCandidate",
	"RTCSessionDescription",
	"WebTransport",
];

export const DEMO_FRAME_LOCK = `${JSON.stringify(NAMES)}.forEach(function (name) {
	try {
		Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });
	} catch (e) {}
});`;
