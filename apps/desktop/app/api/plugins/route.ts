import { withUser } from "@/src/server";
import { pluginTransport } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = withUser(function GET() { return pluginTransport.list(); });
export const POST = withUser(function POST(request: Request) { return pluginTransport.refresh(request); });
