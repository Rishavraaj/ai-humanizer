import { eveChannel } from "eve/channels/eve";
import { httpBasic, localDev } from "eve/channels/auth";

// Self-hosted on Fly, not Vercel, so vercelOidc() has no issuer to verify
// against. The only caller is the Next.js backend (never a browser), so a
// shared Basic-auth secret is enough; see /Users/rishav/ai-humanizer/web
// for the client that sends it. Keep localDev() for `eve dev`.
export default eveChannel({
  auth: [
    httpBasic({ username: "eve", password: process.env.ROUTE_AUTH_BASIC_PASSWORD ?? "" }),
    localDev(),
  ],
});
