// A merchant's server for the webhooks: it keeps what it is sent and answers the status a test chose.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";

export async function startReceiver() {
  const calls: { body: string; signature: string }[] = [];
  let status = 200;
  const server = createServer(async (request, response) => {
    const body = await text(request).catch(() => null);
    // Cut short by the sender: not a call.
    if (body === null) return;
    calls.push({ body, signature: String(request.headers["x-gateway-signature"]) });
    response.writeHead(status).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}/hooks`,
    calls,
    answer: (next: number) => {
      status = next;
    },
    stop: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
