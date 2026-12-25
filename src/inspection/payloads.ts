import type { Version } from "@open-ocpp-stack/ocpp-ts/model";
import type { Issue } from "./inspection";

type PayloadIssue = Pick<Issue, "reason" | "path" | "keyword" | "missing">;

/** Checks payloads against the OCPP schemas of the versions the gateway negotiates. */
export interface PayloadChecker {
  request(
    version: Version,
    action: string,
    sender: "station" | "csms",
    payload: unknown,
  ): PayloadIssue | undefined;
  response(version: Version, action: string, payload: unknown): PayloadIssue | undefined;
}

/** Loaded on demand: the schemas weigh more than the rest of the gateway. */
export async function loadPayloadChecker(): Promise<PayloadChecker> {
  const [{ authorizeAction, createValidator }, v16, v201] = await Promise.all([
    import("@open-ocpp-stack/ocpp-ts/validation"),
    import("@open-ocpp-stack/ocpp-ts/validation/v16"),
    import("@open-ocpp-stack/ocpp-ts/validation/v201"),
  ]);
  const validators = {
    "1.6": createValidator({ version: "1.6", schemas: v16.schemas }),
    "2.0.1": createValidator({ version: "2.0.1", schemas: v201.schemas }),
  };

  const validate = (
    version: Version,
    action: string,
    kind: "request" | "response",
    payload: unknown,
  ): PayloadIssue | undefined => {
    if (version !== "1.6" && version !== "2.0.1") return undefined;
    // OCPP-J allows `null` for an empty payload; the schemas only know `{}`.
    const result = validators[version].validate(action, kind, payload ?? {});
    if (result.ok) return undefined;
    const [first] = result.error.diagnostics;
    return {
      reason: first.category,
      path: first.instancePath,
      keyword: first.keyword,
      ...(first.missingProperty !== undefined && { missing: first.missingProperty }),
    };
  };

  return {
    request(version, action, sender, payload) {
      const receiver = sender === "station" ? "csms" : "station";
      const allowed = authorizeAction({ version, action, frame: "call", sender, receiver });
      if (!allowed.ok) return { reason: allowed.error.reason };
      return validate(version, action, "request", payload);
    },
    response(version, action, payload) {
      return validate(version, action, "response", payload);
    },
  };
}
