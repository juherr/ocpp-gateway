import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { InspectionLevel } from "../../src/config";
import { openInspection } from "../../src/inspection/inspection";
import { configureLogger } from "../../src/logger";
import { boot, connectWhenOpen, makeCsms, startGateway, waitFor } from "../helpers";

/** Frames a decode/encode round trip would alter, and frames the SDK refuses. */
const FRAMES = [
  boot("m1"),
  '[ 2 , "ws" , "Heartbeat" , { } ]',
  '[2,"dup","DataTransfer",{"vendorId":"a","vendorId":"b"}]',
  '[2,"num","DataTransfer",{"data":"x","vendorId":"v","n":1.0,"big":12345678901234567890}]',
  '[2,"esc","DataTransfer",{"vendorId":"\\u00e9\\/"}]',
  '[2,"vendor","X-Vendor-Action",{"z":1,"a":2}]',
  `[2,"${"x".repeat(60)}","Heartbeat",{}]`,
  '[2,42,"Heartbeat",{}]',
  '[2,"array","Heartbeat",[]]',
  '[6,"send","NotifyPeriodicEventStream",{}]',
  "{oops",
  "",
];
/** Never mirrored, whatever the inspection finds. */
const RESPONSES = ['[3,"unknown",{}]', '["3","string-type",{}]', '[4,"e","InternalError",""]'];

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  configureLogger({ logLevel: "error", sink: { stdout() {}, stderr() {} } });
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe.each<InspectionLevel | undefined>([undefined, "envelope", "payload"])(
  "relay with inspection %s",
  (level) => {
    it("forwards every frame byte for byte, both ways", async () => {
      const primary = makeCsms("primary", 0, { reply: () => undefined });
      const mirror = makeCsms("mirror", 0, { reply: () => "{mirror" });
      await Promise.all([primary, mirror].map(({ wss }) => once(wss, "listening")));
      const inspection = level && (await openInspection(level));
      const gateway = await startGateway(
        { default: { primary: primary.url(), secondaries: [mirror.url()] } },
        {},
        { inspection },
      );
      cleanups.push(
        () => primary.close(),
        () => mirror.close(),
        () => gateway.close(),
      );
      const lines: string[] = [];
      configureLogger({
        logLevel: "warn",
        sink: { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) },
      });

      const charger = await connectWhenOpen(`ws://127.0.0.1:${gateway.port}/CP-001`, "ocpp1.6");
      cleanups.push(() => charger.terminate());
      const received: string[] = [];
      charger.on("message", (data) => received.push(data.toString()));

      for (const frame of [...FRAMES, ...RESPONSES]) charger.send(frame);
      await waitFor(() => primary.received().length === FRAMES.length + RESPONSES.length);
      await waitFor(() => mirror.received().length === FRAMES.length);
      expect(primary.received()).toEqual([...FRAMES, ...RESPONSES]);
      expect(mirror.received()).toEqual(FRAMES);

      const link = primary.connections()[0].ws;
      for (const frame of [...FRAMES, ...RESPONSES]) link.send(frame);
      await waitFor(() => received.length === FRAMES.length + RESPONSES.length);
      // Nothing from the mirror, and no answer of the gateway's own.
      expect(received).toEqual([...FRAMES, ...RESPONSES]);
      expect(primary.received()).toHaveLength(FRAMES.length + RESPONSES.length);
      expect(charger.readyState).toBe(WebSocket.OPEN);

      const sources = new Set(
        lines
          .map((line) => JSON.parse(line) as { msg: string; source: string })
          .filter(({ msg }) => msg === "non-conforming OCPP frame")
          .map(({ source }) => source),
      );
      expect([...sources].sort()).toEqual(level ? ["charger", "primary", "secondary"] : []);
    });
  },
);
