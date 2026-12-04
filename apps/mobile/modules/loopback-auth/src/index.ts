/** JS types of the local Expo module "LoopbackAuth" (ios/LoopbackAuthModule.swift). */
export interface NativeLoopbackAuth {
	/** Starts the return address on 127.0.0.1 and gives its port. It replaces an older one. */
	start(state: string, returnURL: string): Promise<number>;
	stop(): void;
	/** All values except `signed` are standard base64. */
	verifyRS256(signed: string, signature: string, modulus: string, exponent: string): boolean;
	addListener(
		event: "loopbackAuthCallback",
		listener: (event: { url: string }) => void,
	): { remove(): void };
}
