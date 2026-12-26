import type { LookupAddress } from "node:dns";
import { EventEmitter } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";
import type https from "node:https";
import type { AddressInfo, LookupFunction } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isDeliverableUrl,
  isPublicAddress,
  pinnedLookup,
  resolveTarget,
  sendWebhook,
  WebhookTargetError,
} from "./send";

const PUBLIC: LookupAddress = { address: "93.184.215.14", family: 4 };
const answers = (...addresses: string[]) =>
  vi.fn(async () =>
    addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))
  );

describe("isPublicAddress", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "100.100.100.200",
    "127.0.0.1",
    "127.9.9.9",
    "168.63.129.16",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.1",
    "192.168.1.1",
    "198.18.0.1",
    "203.0.113.9",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:10.0.0.1",
    "::ffff:93.184.215.14",
    "64:ff9b::a00:1",
    "fc00::1",
    "fd00:ec2::254",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "2001::1",
    "2001:db8::1",
    "2002:a00:1::",
    "not-an-ip",
    "",
  ])("refuses %s", (address) => expect(isPublicAddress(address)).toBe(false));

  it.each(["1.1.1.1", "93.184.215.14", "172.32.0.1", "2606:4700:4700::1111", "2a00:1450::1"])(
    "accepts %s",
    (address) => expect(isPublicAddress(address)).toBe(true)
  );
});

describe("isDeliverableUrl", () => {
  it("takes https, and http only for localhost outside production", () => {
    expect(isDeliverableUrl("https://shop.example/x", true)).toBe(true);
    expect(isDeliverableUrl("http://shop.example/x", false)).toBe(false);
    expect(isDeliverableUrl("http://localhost:4000/x", false)).toBe(true);
    expect(isDeliverableUrl("http://127.0.0.1:4000/x", false)).toBe(true);
    expect(isDeliverableUrl("http://localhost:4000/x", true)).toBe(false);
    expect(isDeliverableUrl("ftp://shop.example/x", false)).toBe(false);
    expect(isDeliverableUrl("https://user:pass@shop.example/x", false)).toBe(false);
    expect(isDeliverableUrl("not a url", false)).toBe(false);
  });
});

describe("resolveTarget", () => {
  const target = (url: string, resolve = answers("93.184.215.14"), production = true) =>
    resolveTarget(new URL(url), { production, resolve });

  it("answers the addresses of a public host", async () => {
    expect(await target("https://shop.example/")).toEqual([PUBLIC]);
  });

  it("refuses a name with any address that is not public", async () => {
    await expect(target("https://a.example/", answers("169.254.169.254"))).rejects.toThrow(
      WebhookTargetError
    );
    await expect(
      target("https://a.example/", answers("93.184.215.14", "10.0.0.1"))
    ).rejects.toThrow(/not a public address/);
    await expect(target("https://a.example/", answers())).rejects.toThrow(/no address/);
  });

  it("checks address literals, however they are written, without resolving", async () => {
    for (const host of [
      "10.0.0.1",
      "2130706433",
      "0x7f.1",
      "0177.0.0.1",
      "[::1]",
      "[::ffff:a00:1]",
    ]) {
      const resolve = answers("93.184.215.14");
      await expect(target(`https://${host}/`, resolve)).rejects.toThrow(WebhookTargetError);
      expect(resolve).not.toHaveBeenCalled();
    }
  });

  it("lets only the local names reach loopback, and only outside production", async () => {
    await expect(
      target("http://localhost:1/", answers("127.0.0.1", "::1"), false)
    ).resolves.toHaveLength(2);
    await expect(target("https://localhost/", answers("127.0.0.1"), true)).rejects.toThrow();
    await expect(target("https://a.example/", answers("127.0.0.1"), false)).rejects.toThrow();
    await expect(target("http://localhost:1/", answers("10.0.0.1"), false)).rejects.toThrow();
  });
});

describe("sendWebhook", () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
    server = undefined;
  });

  /** A receiver on this machine, reached as `http://127.0.0.1` (allowed outside production). */
  async function receiver(listener: RequestListener) {
    server = createServer(listener);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook?x=1`;
  }
  const request = (url: string, timeoutMs = 2_000) => ({
    url,
    headers: { "content-type": "application/json", "x-test": "1" },
    body: '{"name":"Caffè"}',
    timeoutMs,
  });

  it("POSTs the exact body and headers and answers the status", async () => {
    const seen: unknown[] = [];
    const url = await receiver(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      seen.push([req.method, req.url, req.headers["x-test"], Buffer.concat(chunks).toString()]);
      res.writeHead(204).end();
    });
    expect(await sendWebhook(request(url), { production: false })).toEqual({ status: 204 });
    expect(seen).toEqual([["POST", "/hook?x=1", "1", '{"name":"Caffè"}']]);
  });

  it("does not follow a redirect", async () => {
    let requests = 0;
    const url = await receiver((_req, res) => {
      requests++;
      res.writeHead(302, { location: "/elsewhere" }).end();
    });
    expect(await sendWebhook(request(url), { production: false })).toEqual({ status: 302 });
    expect(requests).toBe(1);
  });

  it("closes the connection without reading an endless body", async () => {
    let closed: () => void;
    const gone = new Promise<void>((resolve) => (closed = resolve));
    const url = await receiver((_req, res) => {
      res.writeHead(200);
      const timer = setInterval(() => res.write("x".repeat(64 * 1024)), 5);
      res.on("close", () => (clearInterval(timer), closed()));
    });
    expect(await sendWebhook(request(url), { production: false })).toEqual({ status: 200 });
    await gone;
  });

  it("refuses oversized response headers", async () => {
    const url = await receiver((_req, res) => {
      res.writeHead(200, { "x-big": "y".repeat(64 * 1024) }).end();
    });
    await expect(sendWebhook(request(url), { production: false })).rejects.toThrow();
  });

  it("times out an endpoint that never answers, and a name that never resolves", async () => {
    const url = await receiver(() => {});
    await expect(sendWebhook(request(url, 100), { production: false })).rejects.toMatchObject({
      name: expect.stringMatching(/^(TimeoutError|AbortError)$/),
    });
    await expect(
      sendWebhook(request("https://slow.example/", 100), {
        production: true,
        resolve: () => new Promise(() => {}),
      })
    ).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("connects only to the addresses it checked, though the name now resolves elsewhere", async () => {
    // DNS rebinding: public when checked, private when asked again.
    const resolve = vi
      .fn<() => Promise<LookupAddress[]>>()
      .mockResolvedValueOnce([PUBLIC])
      .mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);
    let options: https.RequestOptions = {};
    const fake = ((_url: URL, opts: https.RequestOptions, onResponse: (r: unknown) => void) => {
      options = opts;
      const response = Object.assign(new EventEmitter(), { statusCode: 200, destroy: () => {} });
      return Object.assign(new EventEmitter(), { end: () => onResponse(response) });
    }) as unknown as typeof https.request;
    const url = "https://shop.example/hook";
    await expect(
      sendWebhook(request(url), { production: true, resolve, request: fake })
    ).resolves.toEqual({ status: 200 });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(options.agent).toBe(false);

    const ask = (all: boolean) =>
      new Promise((done) =>
        (options.lookup as LookupFunction)("shop.example", { all }, (_e, address) => done(address))
      );
    expect(await ask(true)).toEqual([PUBLIC]);
    expect(await ask(false)).toBe(PUBLIC.address);
  });

  it("sends nothing to a private address or a refused URL", async () => {
    const fake = vi.fn() as unknown as typeof https.request;
    const deps = { production: true, request: fake, resolve: answers("10.0.0.1") };
    await expect(sendWebhook(request("https://a.example/"), deps)).rejects.toThrow(
      WebhookTargetError
    );
    await expect(sendWebhook(request("http://127.0.0.1/"), deps)).rejects.toThrow(/use https/);
    expect(fake).not.toHaveBeenCalled();
  });
});

describe("pinnedLookup", () => {
  it("ignores the name it is asked for", () => {
    const callback = vi.fn();
    pinnedLookup([PUBLIC])("evil.example", {}, callback);
    expect(callback).toHaveBeenCalledWith(null, PUBLIC.address, 4);
  });
});
