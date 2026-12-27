/**
 * What PROTOCOL_INSPECTION costs, measured through the built gateway
 * (`npm run bench:inspection`), at each level:
 *
 * - round trip and throughput of a charger sending one frame at a time;
 * - round trip of another charger's Heartbeats meanwhile: inspection runs on
 *   the event loop every session shares, so this is what a large frame delays.
 *
 * The charger, the CSMS and the gateway are three processes, so only the
 * gateway's own work differs between the levels.
 */
import { fork, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

const LEVELS = ["off", "envelope", "payload"];
const SECONDS = 2;
/** Just under the default MAX_MESSAGE_BYTES (1 MiB). */
const LARGE = 1_000_000;
const HEARTBEAT = '[2,"h","Heartbeat",{}]';

if (process.argv[2] === "csms") {
  const csms = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  csms.on("connection", (ws) => {
    ws.on("message", (data) => {
      // The id is read without parsing: a large frame must not cost the CSMS more.
      const id = /^\[2,"(\w+)"/.exec(data.toString("utf8", 0, 40))[1];
      ws.send(`[3,"${id}",{"currentTime":"2026-01-01T00:00:00Z"}]`);
    });
  });
  csms.on("listening", () => process.send(csms.address().port));
} else {
  await main();
}

/** The largest frame `frameOf(n)` gives within `bytes`. */
function fill(bytes, frameOf) {
  const [one, two] = [frameOf(1).length, frameOf(2).length];
  let n = Math.floor((bytes - one) / (two - one));
  while (frameOf(n).length > bytes) n = Math.floor(n * 0.99);
  return frameOf(n);
}

function meterValues(n) {
  const sampledValue = [{ value: "230.1", measurand: "Voltage", phase: "L1", unit: "V" }];
  const meterValue = Array(n).fill({ timestamp: "2026-01-01T00:00:00Z", sampledValue });
  return JSON.stringify([2, "m", "MeterValues", { connectorId: 1, meterValue }]);
}

/** A hostile frame: many properties the schema does not know. */
function unknownProperties(n) {
  const payload = Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 0]));
  return JSON.stringify([2, "m", "Heartbeat", payload]);
}

async function main() {
  const frames = {
    "MeterValues, 1 value": meterValues(1),
    "MeterValues, 10 kB": fill(10_000, meterValues),
    "MeterValues, 1 MB": fill(LARGE, meterValues),
    "unknown properties, 1 MB": fill(LARGE, unknownProperties),
  };
  const dir = await mkdtemp(join(tmpdir(), "bench-inspection-"));
  const csms = fork(fileURLToPath(import.meta.url), ["csms"]);
  try {
    const [csmsPort] = await once(csms, "message");
    const routes = join(dir, "routes.json");
    await writeFile(
      routes,
      JSON.stringify({ default: { primary: `ws://127.0.0.1:${csmsPort}`, secondaries: [] } }),
    );
    const rows = [];
    for (const level of LEVELS) {
      const gateway = await startGateway(routes, level);
      try {
        // Not kept: the first level would otherwise pay for this script's own warm-up.
        await measure(gateway.port, meterValues(1));
        for (const [name, frame] of Object.entries(frames)) {
          rows.push({ frame: name, level, ...(await measure(gateway.port, frame)) });
        }
      } finally {
        gateway.process.kill();
      }
    }
    rows.sort(
      (a, b) => Object.keys(frames).indexOf(a.frame) - Object.keys(frames).indexOf(b.frame),
    );
    console.table(rows);
  } finally {
    csms.kill();
    await rm(dir, { recursive: true });
  }
}

async function startGateway(routes, level) {
  const port = await freePort();
  const gateway = spawn(process.execPath, [join(import.meta.dirname, "../dist/index.cjs")], {
    env: {
      ...process.env,
      PORT: String(port),
      ROUTES_FILE: routes,
      LOG_LEVEL: "error",
      PROTOCOL_INSPECTION: level,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(`http://127.0.0.1:${port}/`);
      return { port, process: gateway };
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  gateway.kill();
  throw new Error("the gateway did not start (npm run build first)");
}

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

async function connect(port, id) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/${id}`, "ocpp1.6");
  await once(ws, "open");
  return ws;
}

async function measure(port, frame) {
  const [sender, other] = await Promise.all([connect(port, "CP-001"), connect(port, "CP-002")]);
  // Warm up: the JIT, and the primary links.
  await Promise.all([roundTrips(sender, frame, 0.5), roundTrips(other, HEARTBEAT, 0.5)]);
  const [own, neighbour] = await Promise.all([
    roundTrips(sender, frame, SECONDS),
    roundTrips(other, HEARTBEAT, SECONDS, 5),
  ]);
  sender.close();
  other.close();
  return {
    "frames/s": Math.round(own.length / SECONDS),
    "p50 ms": percentile(own, 0.5),
    "p99 ms": percentile(own, 0.99),
    "other charger p50 ms": percentile(neighbour, 0.5),
    "other charger p99 ms": percentile(neighbour, 0.99),
  };
}

/** Round-trip times of `frame`, sent again `pauseMs` after each answer. */
async function roundTrips(ws, frame, seconds, pauseMs = 0) {
  const times = [];
  const end = performance.now() + seconds * 1000;
  while (performance.now() < end) {
    const start = performance.now();
    ws.send(frame);
    await once(ws, "message");
    times.push(performance.now() - start);
    if (pauseMs) await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
  return times;
}

function percentile(times, p) {
  const sorted = times.toSorted((a, b) => a - b);
  return Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))].toFixed(2));
}
