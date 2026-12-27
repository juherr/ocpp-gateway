import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type InspectedLink,
  MAX_REPORTED_ISSUES,
  openInspection,
} from "../../src/inspection/inspection";

const CHARGER: InspectedLink = {
  source: "charger",
  conversation: "primary",
  offeredTo: ["primary", "secondary-0"],
};
const PRIMARY: InspectedLink = {
  source: "primary",
  conversation: "primary",
  offeredTo: ["primary"],
};
const MIRROR: InspectedLink = {
  source: "secondary",
  conversation: "secondary-0",
  offeredTo: [],
  url: "ws://mirror.example.com",
};

afterEach(() => vi.restoreAllMocks());

async function open(level: "envelope" | "payload", protocol = "ocpp1.6") {
  const log = { info: vi.fn(), warn: vi.fn() };
  const session = (await openInspection(level)).session(protocol, log);
  return { session: session!, log, issues: () => log.warn.mock.calls.map(([, fields]) => fields) };
}

const BOOT = '[2,"m1","BootNotification",{"chargePointVendor":"V","chargePointModel":"M"}]';
const BOOT_CONF =
  '[3,"m1",{"status":"Accepted","currentTime":"2026-01-01T00:00:00Z","interval":300}]';

describe.each(["envelope", "payload"] as const)("protocol inspection, %s level", (level) => {
  it("stays silent on conforming frames", async () => {
    const { session, log } = await open(level);
    session.observe(BOOT, "text", CHARGER);
    session.observe(BOOT_CONF, "text", PRIMARY);
    session.observe('[2,"m2","Heartbeat",null]', "text", CHARGER);
    session.end();
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
  });

  it.each([
    ["not JSON", "{oops", { reason: "invalid-json" }],
    ["a numeric id", '[2,7,"Heartbeat",{}]', { reason: "invalid-message-id", messageType: 2 }],
    [
      "a CALLERROR without details",
      '[4,"m1","InternalError",""]',
      { reason: "invalid-arity", messageType: 4, messageId: "m1" },
    ],
  ])("logs %s", async (_name, raw, expected) => {
    const { session, issues } = await open(level);
    session.observe(raw, "text", CHARGER);
    expect(issues()).toEqual([expect.objectContaining({ source: "charger", ...expected })]);
  });

  it("ignores a frame observed after the end", async () => {
    const { session, issues } = await open(level);
    session.end();
    session.observe("not json", "text", CHARGER);
    expect(issues()).toEqual([]);
  });

  it("names what is readable in a refused frame", async () => {
    const { session, issues } = await open(level);
    session.observe(`[2,"${"x".repeat(500)}","Heartbeat",{}]`, "text", CHARGER);
    expect(issues()).toEqual([
      expect.objectContaining({ reason: "invalid-message-id", action: "Heartbeat" }),
    ]);
    expect(issues()[0].messageId.length).toBeLessThan(200);
  });

  it("logs a repeated problem once, and counts it when the session ends", async () => {
    const { session, log } = await open(level);
    for (let i = 0; i < 5; i++) session.observe(`[2,${i},"Heartbeat",{}]`, "text", CHARGER);
    session.observe("{oops", "text", MIRROR);
    session.end();
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.warn.mock.lastCall![1]).toMatchObject({ url: MIRROR.url });
    expect(log.info.mock.lastCall![1]).toEqual({ total: 6, distinct: 2 });
  });

  it.each(["ocpp2.0", ""])("does not guess the version of sub-protocol %j", async (protocol) => {
    const { session, log } = await open(level, protocol);
    expect(session).toBeUndefined();
    expect(log.info).toHaveBeenCalledOnce();
  });
});

describe("payload level", () => {
  it("checks a request against its schema, without logging any value", async () => {
    const { session, issues } = await open("payload");
    session.observe('[2,"m1","Authorize",{"idTag":"SECRET-TAG-LONGER-THAN-20"}]', "text", CHARGER);
    expect(issues()).toEqual([
      {
        source: "charger",
        reason: "value",
        messageType: 2,
        messageId: "m1",
        action: "Authorize",
        path: "/idTag",
        keyword: "maxLength",
      },
    ]);
  });

  it("checks each CSMS's response against the CALL it answers", async () => {
    const { session, issues } = await open("payload");
    session.observe(BOOT, "text", CHARGER);
    session.observe(BOOT_CONF, "text", PRIMARY);
    session.observe('[3,"m1",{"status":"Accepted"}]', "text", MIRROR);
    expect(issues()).toEqual([
      expect.objectContaining({
        source: "secondary",
        action: "BootNotification",
        messageType: 3,
        keyword: "required",
        path: "",
        missing: "currentTime",
      }),
    ]);
  });

  it("refuses an action sent the wrong way, or unknown", async () => {
    const { session, issues } = await open("payload");
    session.observe('[2,"m1","RemoteStopTransaction",{"transactionId":1}]', "text", CHARGER);
    session.observe('[2,"m2","Nope",{}]', "text", PRIMARY);
    expect(issues().map((i) => i.reason)).toEqual(["direction-not-allowed", "unknown-action"]);
  });

  it("checks OCPP 2.0.1 against its own schemas", async () => {
    const { session, issues } = await open("payload", "ocpp2.0.1");
    session.observe(
      '[2,"m1","BootNotification",{"reason":"PowerUp","chargingStation":{"model":"M","vendorName":"V"}}]',
      "text",
      CHARGER,
    );
    expect(issues()).toEqual([]);
    session.observe(BOOT, "text", CHARGER);
    expect(issues()).toHaveLength(1);
  });

  it("checks the response to a signed CALL, not its signed payload", async () => {
    const { session, issues } = await open("payload", "ocpp2.0.1");
    session.observe(
      '[2,"m1",{},"Heartbeat-Signed",{"payload":"e30","protected":"e30","signature":"c2ln"}]',
      "text",
      CHARGER,
    );
    session.observe('[3,"m1",{"currentTime":"2026-01-01T00:00:00Z"}]', "text", PRIMARY);
    expect(issues()).toEqual([]);
    session.observe('[3,"m1",{}]', "text", MIRROR);
    expect(issues()).toEqual([
      expect.objectContaining({ action: "Heartbeat", messageType: 3, missing: "currentTime" }),
    ]);
  });

  it("tells long actions apart past what it logs of them", async () => {
    const { session, issues } = await open("payload");
    const prefix = "A".repeat(500);
    for (const action of [`${prefix}1`, `${prefix}2`, `${prefix}1`]) {
      session.observe(`[2,"m","${action}",{}]`, "text", CHARGER);
    }
    expect(issues()).toHaveLength(2);
    expect(issues()[0].action.length).toBeLessThan(200);
  });

  it("bounds what a hostile peer can have logged", async () => {
    const { session, log } = await open("payload");
    for (let i = 0; i < 500; i++) {
      session.observe(`[2,"m","${"A".repeat(20)}${i}${"B".repeat(5000)}",{}]`, "text", CHARGER);
    }
    session.end();
    expect(log.warn).toHaveBeenCalledTimes(MAX_REPORTED_ISSUES);
    expect(JSON.stringify(log.warn.mock.calls[0]).length).toBeLessThan(500);
    expect(log.info.mock.lastCall![1]).toMatchObject({ total: 500, distinctTruncated: true });
  });
});
