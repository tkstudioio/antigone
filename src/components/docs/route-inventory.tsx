import { ROUTES, type RouteAudience } from "@/lib/openapi/routes";

// The table of every HTTP route of the gateway, from the checked inventory
// (src/lib/openapi/routes.ts), so the docs list exactly what the code exports.

const AUDIENCE_LABEL: Record<RouteAudience, string> = {
  integrator: "Your server (API key)",
  public: "Public",
  "hosted-checkout": "Hosted checkout (buyer's browser)",
  "merchant-dashboard": "Merchant dashboard",
  admin: "Admin area",
  auth: "Login",
  chat: "Dispute chat",
  cron: "Scheduled jobs",
  docs: "Docs",
};

export function RouteInventory({ audiences }: { audiences?: RouteAudience[] }) {
  const routes = audiences ? ROUTES.filter((r) => audiences.includes(r.audience)) : ROUTES;
  return (
    <table>
      <thead>
        <tr>
          <th>Method</th>
          <th>Path</th>
          <th>Called by</th>
          <th>Auth</th>
          <th>What it does</th>
        </tr>
      </thead>
      <tbody>
        {routes.map((route) => (
          <tr key={`${route.method} ${route.path}`}>
            <td>
              <code>{route.method}</code>
            </td>
            <td>
              <code>{route.path}</code>
            </td>
            <td>{AUDIENCE_LABEL[route.audience]}</td>
            <td>{route.auth}</td>
            <td>{route.summary}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
