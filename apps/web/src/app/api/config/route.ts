export function GET() {
  return Response.json({ apiUrl: process.env["HASS_API_URL"] ?? "http://127.0.0.1:4000" });
}
