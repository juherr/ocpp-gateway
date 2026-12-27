import { hash } from "node:crypto";
import {
  type OcppFrame,
  boundText,
  decodeFrame,
  readFrameParts,
  versionOfSubprotocol,
} from "@open-ocpp-stack/ocpp-ts/wire";
import type { InspectionLevel } from "../config";
import { createLogger } from "../logger";
import { Correlator } from "../trace/correlator";
import type { Direction } from "../trace/record";
import type { FrameEncoding } from "../trace/session-tracer";
import { OCPP_MSG_CALL, OCPP_MSG_CALLRESULT } from "../types";
import { type InspectedVersion, type PayloadChecker, loadPayloadChecker } from "./payloads";

const log = createLogger("inspection");

/**
 * Distinct problems logged per session. A peer chooses what is wrong with its
 * frames, so without a bound it could fill the logs and this session's memory.
 */
export const MAX_REPORTED_ISSUES = 50;
/** Characters kept of a string read from a peer when it is logged. */
const MAX_LOGGED_CHARS = 128;
/** Ends the action of a signed CALL; the SDK refuses one without it. */
const SIGNED_SUFFIX = "-Signed";

/** The link a frame was received on. */
export interface InspectedLink {
  source: "charger" | "primary" | "secondary";
  /** The CSMS whose exchange with the charger this frame belongs to. */
  conversation: string;
  /** Conversations a CALL received here is offered to: each may answer it. */
  offeredTo: readonly string[];
  /** Credential-free URL of a secondary, to tell mirrors apart in the logs. */
  url?: string;
}

/** What is wrong with a frame. Never carries a payload value. */
export interface Issue {
  reason: string;
  messageType?: number;
  messageId?: string;
  action?: string;
  /** RFC 6901 pointer to the failing payload node, and the schema keyword it fails. */
  path?: string;
  keyword?: string;
  /** Property missing at `path`, named by the schema. */
  missing?: string;
}

/**
 * Inspects the frames of one session. Purely passive: nothing it finds is
 * answered, and a frame is only shown to it once forwarded or queued.
 */
export interface SessionInspection {
  /** Never throws. */
  observe(raw: string, encoding: FrameEncoding, link: InspectedLink): void;
  /** Log how many problems the session had; call once: later frames are ignored. */
  end(): void;
}

/** Opens the inspection of a session; `undefined`: its frames cannot be inspected. */
export interface Inspection {
  session(protocol: string, sessionLog: SessionLog): SessionInspection | undefined;
}

type SessionLog = Pick<ReturnType<typeof createLogger>, "info" | "warn">;

/**
 * Load what `level` needs. The SDK is only loaded here, so a gateway with
 * inspection off never loads it, nor the OCPP schemas unless payloads are checked.
 */
export async function openInspection(level: InspectionLevel): Promise<Inspection> {
  const payloads = level === "payload" ? await loadPayloadChecker() : undefined;
  log.info("protocol inspection enabled", { checks: level });
  return {
    session(protocol, sessionLog) {
      // `ocpp2.0` and a session without sub-protocol give none: never guessed.
      const version = versionOfSubprotocol(protocol);
      if (version !== "1.6" && version !== "2.0.1") {
        sessionLog.info("protocol inspection skipped: unsupported sub-protocol", {
          protocol: protocol || "none",
        });
        return undefined;
      }
      const issues = new IssueLog(sessionLog);
      return new FrameInspection(version, payloads, issues);
    },
  };
}

/** Logs each distinct problem of a session once, and counts them all. */
class IssueLog {
  private readonly seen = new Set<string>();
  private total = 0;
  private failed = false;

  constructor(private readonly log: SessionLog) {}

  add(link: InspectedLink, encoding: FrameEncoding, issue: Issue): void {
    this.total++;
    if (this.seen.size >= MAX_REPORTED_ISSUES) return;
    const { messageId, ...problem } = issue;
    // The whole problem, not the truncated fields logged: two long actions
    // sharing a prefix are two problems. Hashed, as a peer chooses its size.
    const key = hash("sha256", JSON.stringify([link.source, link.conversation, problem]));
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.log.warn("non-conforming OCPP frame", {
      source: link.source,
      url: link.url,
      ...problem,
      messageId: bounded(messageId),
      action: bounded(problem.action),
      path: bounded(problem.path),
      encoding: encoding === "text" ? undefined : encoding,
    });
  }

  /** A bug here or in the SDK, never the peer's doing: reported, once per session. */
  failure(err: unknown): void {
    if (this.failed) return;
    this.failed = true;
    log.error("protocol inspection failed", undefined, { report: true, cause: err });
  }

  end(): void {
    if (this.total === 0) return;
    this.log.info("non-conforming OCPP frames in session", {
      total: this.total,
      distinct: this.seen.size,
      ...(this.seen.size >= MAX_REPORTED_ISSUES && { distinctTruncated: true }),
    });
  }
}

const bounded = (text: string | undefined) => text && boundText(text, MAX_LOGGED_CHARS);

/** Checks each frame, decoded once; with `payloads`, its direction and payload too. */
class FrameInspection implements SessionInspection {
  private readonly correlator = new Correlator();
  private ended = false;

  constructor(
    private readonly version: InspectedVersion,
    private readonly payloads: PayloadChecker | undefined,
    private readonly issues: IssueLog,
  ) {}

  observe(raw: string, encoding: FrameEncoding, link: InspectedLink): void {
    // Forwarding a frame may have ended the session, whose summary is logged.
    if (this.ended) return;
    try {
      const issue = this.inspect(raw, link);
      if (issue) this.issues.add(link, encoding, issue);
    } catch (err) {
      this.issues.failure(err);
    }
  }

  private inspect(raw: string, link: InspectedLink): Issue | undefined {
    const decoded = decodeFrame(raw, { version: this.version });
    if (decoded.ok) return this.payloads && this.check(decoded.frame, link, this.payloads);
    const { messageType, messageId, action } = readFrameParts(decoded.value);
    return { reason: decoded.diagnostic.reason, messageType, messageId, action };
  }

  private check(
    frame: OcppFrame,
    { source, conversation, offeredTo }: InspectedLink,
    payloads: PayloadChecker,
  ): Issue | undefined {
    const direction: Direction = source === "charger" ? "cp-to-csms" : "csms-to-cp";
    const messageId = frame[1];
    if (frame[0] === OCPP_MSG_CALL) {
      const signed = frame.length === 5;
      const action = signed ? frame[3].slice(0, -SIGNED_SUFFIX.length) : frame[2];
      for (const offered of offeredTo) {
        // No trace here: the correlation only gives a response its action.
        this.correlator.call(offered, direction, messageId, { traceId: "", action });
      }
      // A signed CALL (2.0.1): its payload is a JWS, which the SDK does not open.
      if (signed) return undefined;
      const sender = source === "charger" ? "station" : "csms";
      const issue = payloads.request(this.version, action, sender, frame[3]);
      return issue && { ...issue, messageType: OCPP_MSG_CALL, messageId, action };
    }
    // A response consumes its CALL, even an error, which has no payload to check.
    const call = this.correlator.answer(conversation, direction, messageId);
    if (frame[0] !== OCPP_MSG_CALLRESULT || !call) return undefined;
    const issue = payloads.response(this.version, call.action, frame[2]);
    return issue && { ...issue, messageType: OCPP_MSG_CALLRESULT, messageId, action: call.action };
  }

  end(): void {
    this.ended = true;
    this.correlator.clear();
    this.issues.end();
  }
}
