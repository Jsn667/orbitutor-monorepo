import { pluginTransport } from "#server/server/index.ts";

export function GET() { return pluginTransport.list(); }
export function POST(request: Request) { return pluginTransport.refresh(request); }
