import type { Version } from "@open-ocpp-stack/ocpp-ts/model";
import {
  type OcppFrame,
  type WireObservation,
  boundText,
  createWireInspector,
  readFrameParts,
  versionOfSubprotocol,
} from "@open-ocpp-stack/ocpp-ts/wire";
import type { InspectionLevel } from "../config";
import { createLogger } from "../logger";
import { Correlator } from "../trace/correlator";
import type { Direction } from "../trace/record";
import type { FrameEncoding } from "../trace/session-tracer";
import { type PayloadChecker, loadPayloadChecker } from "./payloads";

const log = createLogger("inspection");

/**
 * Distinct problems logged per session. A peer chooses what is wrong with its
 * frames, so without a bound it could fill the logs and this session's memory.
 */
export const MAX_REPORTED_ISSUES = 50;
/** Characters kept of a string read from a peer when it is logged. */
const MAX_LOGGED_CHARS = 128;

/** The link a frame was received on. */
export interface InspectedLink {
  source: "charger" | "primary" | "secondary";
  /** The CSMS whose exchange with the charger this frame belongs to. */
  conversation: string;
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
  /**
   * Never throws. `conversations` are the CSMS a CALL of this frame was
   * offered to, each of which may answer it (payload level only).
   */
  observe(
    raw: string,
    encoding: FrameEncoding,
    link: InspectedLink,
    conversations: readonly string[],
  ): void;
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
      if (version === undefined) {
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
    const { reason, messageType, action, path, keyword, missing } = issue;
    const key = JSON.stringify([
      link.source,
      link.conversation,
      reason,
      messageType,
      bounded(action),
      bounded(path),
      keyword,
      missing,
    ]);
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.log.warn("non-conforming OCPP frame", {
      source: link.source,
      ...(link.url !== undefined && { url: link.url }),
      ...issue,
      ...(issue.messageId !== undefined && { messageId: bounded(issue.messageId) }),
      ...(action !== undefined && { action: bounded(action) }),
      ...(path !== undefined && { path: bounded(path) }),
      ...(encoding !== "text" && { encoding }),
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

/**
 * Checks frames with the SDK's passive inspector, which decodes each one once
 * and contains every failure; with `payloads`, their direction and payload too.
 */
class FrameInspection implements SessionInspection {
  private readonly correlator = new Correlator();
  /** Where the frame being observed comes from: `observe` notifies synchronously. */
  private link!: InspectedLink;
  private conversations: readonly string[] = [];
  private ended = false;
  private readonly inspector;

  constructor(
    private readonly version: Version,
    private readonly payloads: PayloadChecker | undefined,
    private readonly issues: IssueLog,
  ) {
    this.inspector = createWireInspector({
      capture: "decoded",
      onObservation: (observation) => this.onObservation(observation),
      onError: (err) => issues.failure(err),
    });
  }

  observe(
    raw: string,
    encoding: FrameEncoding,
    link: InspectedLink,
    conversations: readonly string[],
  ): void {
    // Forwarding a frame may have ended the session, whose summary is logged.
    if (this.ended) return;
    this.link = link;
    this.conversations = conversations;
    this.inspector.observe(raw, {
      direction: link.source === "charger" ? "station-to-csms" : "csms-to-station",
      version: this.version,
      encoding,
    });
  }

  private onObservation({ decoded, encoding = "text" }: WireObservation): void {
    if (decoded === undefined) return;
    if (!decoded.ok) {
      const { messageType, messageId, action } = readFrameParts(decoded.value);
      const { reason } = decoded.diagnostic;
      this.issues.add(this.link, encoding, { reason, messageType, messageId, action });
      return;
    }
    const issue = this.payloads && this.check(decoded.frame, this.payloads);
    if (issue) this.issues.add(this.link, encoding, issue);
  }

  private check(frame: OcppFrame, payloads: PayloadChecker): Issue | undefined {
    const { source, conversation } = this.link;
    const direction: Direction = source === "charger" ? "cp-to-csms" : "csms-to-cp";
    const messageId = frame[1];
    if (frame[0] === 2) {
      // A signed CALL (2.0.1): its payload is a JWS, which the SDK does not open.
      if (frame.length === 5) return undefined;
      const [, , action, payload] = frame;
      for (const offered of this.conversations) {
        // No trace here: the correlation only gives a response its action.
        this.correlator.call(offered, direction, messageId, { traceId: "", action });
      }
      const sender = source === "charger" ? "station" : "csms";
      const issue = payloads.request(this.version, action, sender, payload);
      return issue && { ...issue, messageType: 2, messageId, action };
    }
    // A response consumes its CALL, even an error, which has no payload to check.
    const call = this.correlator.answer(conversation, direction, messageId);
    if (frame[0] !== 3 || !call) return undefined;
    const issue = payloads.response(this.version, call.action, frame[2]);
    return issue && { ...issue, messageType: 3, messageId, action: call.action };
  }

  end(): void {
    this.ended = true;
    this.correlator.clear();
    this.issues.end();
  }
}
